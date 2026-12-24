/**
 * Coeur PUR (ni base, ni Discord) du curseur de rattrapage des salons de monitoring, pour pouvoir le tester
 * sans rien lancer (test/monitoringCursorCore.test.ts). Persistance : `monitoringCursorService.ts`.
 *
 * Regle d'or : le curseur n'avance qu'APRES l'acquittement du site, jamais avant. Un crash entre l'envoi et
 * l'ecriture du curseur rejoue le message (doublon que le site ecarte) ; l'inverse le perdrait sans trace.
 */

/**
 * Sort du traitement d'un message :
 * - "ok"     : tout ce qu'il fallait envoyer a ete acquitte par le site ;
 * - "ignore" : rien a envoyer (autre metier, pas d'embed, trop ancien) ;
 * - "echec"  : une erreur, ou un envoi non acquitte (mis en file de relance, aucun abonnement) : le curseur reste avant lui.
 */
export type Issue = "ok" | "ignore" | "echec";

/** Compare deux identifiants Discord en NOMBRES (negatif si a < b) : en texte, "99" depasserait "100". */
export function comparerIds(a: string, b: string): number {
  const x = BigInt(a);
  const y = BigInt(b);
  return x < y ? -1 : x > y ? 1 : 0;
}

/**
 * Position du curseur d'un salon, en memoire. `0n` = jamais rien traite.
 * Apres un echec, le curseur ne bouge plus jusqu'au prochain rattrapage : les messages suivants sont quand meme
 * traites et envoyes (ils ne sont pas retardes), mais le curseur ne peut pas depasser le message reste en suspens
 * — au rattrapage suivant ils seront rejoues, le site les ecarte.
 */
export class SuiviSalon {
  private bloque = false;

  constructor(private curseur: bigint) {}

  get position(): bigint {
    return this.curseur;
  }

  /** Le curseur est deja au-dela de ce message : il a ete traite (rattrapage et direct peuvent le voir tous deux). */
  dejaCouvert(id: string): boolean {
    return BigInt(id) <= this.curseur;
  }

  /** Apres traitement : la nouvelle position a ecrire en base, ou null si le curseur ne bouge pas. */
  enregistrer(id: string, issue: Issue): bigint | null {
    if (issue === "echec") {
      this.bloque = true;
      return null;
    }
    const n = BigInt(id);
    if (this.bloque || n <= this.curseur) return null;
    this.curseur = n;
    return n;
  }
}

/**
 * « Rattrapage en attente » : tant qu'un salon n'a pas ete relu apres le demarrage ou une coupure, un message en
 * direct est envoye mais n'ecrit pas le curseur (sinon il le poserait au-dela de messages encore a rattraper).
 * `generation` evite qu'un rattrapage commence avant une nouvelle coupure ne leve l'attente de celle-ci.
 */
export class AttenteRattrapage {
  private generation = 0;
  private globale = true; // levee des la construction : au demarrage, rien n'est encore rattrape
  private faits = new Set<string>();

  /** Leve l'attente (demarrage, coupure, debut de passe) ; renvoie la generation a repasser a salonFait/passeFinie. */
  lever(): number {
    this.generation++;
    this.globale = true;
    this.faits.clear();
    return this.generation;
  }

  salonFait(channelId: string, generation: number): void {
    if (generation === this.generation) this.faits.add(channelId);
  }

  passeFinie(generation: number): void {
    if (generation === this.generation) this.globale = false;
  }

  enAttente(channelId: string): boolean {
    return this.globale && !this.faits.has(channelId);
  }
}

/**
 * File d'attente par cle (le salon) : les taches d'une meme cle s'executent une a une, dans l'ordre d'arrivee.
 * Sans elle, deux messages traites en parallele peuvent finir dans le desordre et le curseur sauterait un message
 * encore en cours. Une tache qui echoue ne bloque pas la suivante.
 */
export class FileParCle {
  private fins = new Map<string, Promise<unknown>>();

  enfiler<T>(cle: string, tache: () => Promise<T>): Promise<T> {
    const precedente = this.fins.get(cle) ?? Promise.resolve();
    const courante = precedente.then(tache);
    const fin = courante.catch(() => undefined);
    this.fins.set(cle, fin);
    void fin.then(() => {
      if (this.fins.get(cle) === fin) this.fins.delete(cle);
    });
    return courante;
  }
}

export type OptionsRattrapage<M extends { id: string; createdTimestamp: number }> = {
  suivi: SuiviSalon;
  /** Messages posterieurs a cet identifiant (une page, ordre quelconque) ; vide = fini. */
  page: (apresId: string) => Promise<M[]>;
  traiter: (message: M) => Promise<Issue>;
  /** Ecrit la nouvelle position du curseur en base. */
  persister: (id: bigint) => Promise<void>;
  maintenant: number;
  /** Plus vieux que ca : saute, le site daterait mal ce qu'on lui renverrait. */
  ageMaxMs: number;
  /** Nombre d'echecs consecutifs qui arrete le rattrapage (site en panne : inutile de s'acharner message par message). */
  echecsMax: number;
};

export type BilanRattrapage = { traites: number; tropAnciens: number; echecs: number; interrompu: boolean };

/** Rejoue, du plus ancien au plus recent, ce qui suit le curseur. */
export async function rattraper<M extends { id: string; createdTimestamp: number }>(o: OptionsRattrapage<M>): Promise<BilanRattrapage> {
  const bilan: BilanRattrapage = { traites: 0, tropAnciens: 0, echecs: 0, interrompu: false };
  // la page suivante se demande APRES le dernier message vu, pas apres le curseur (qui reste en arriere apres un echec)
  let dernierVu = o.suivi.position.toString();
  let echecsDeSuite = 0;

  for (;;) {
    const messages = (await o.page(dernierVu)).sort((a, b) => comparerIds(a.id, b.id));
    if (messages.length === 0) return bilan;

    for (const message of messages) {
      dernierVu = message.id;
      if (o.suivi.dejaCouvert(message.id)) continue;

      let issue: Issue;
      if (o.maintenant - message.createdTimestamp > o.ageMaxMs) {
        bilan.tropAnciens++;
        issue = "ignore";
      } else {
        issue = await o.traiter(message);
        bilan.traites++;
      }

      const nouvelle = o.suivi.enregistrer(message.id, issue);
      if (nouvelle !== null) await o.persister(nouvelle);

      if (issue === "echec") {
        bilan.echecs++;
        echecsDeSuite++;
        if (echecsDeSuite >= o.echecsMax) {
          bilan.interrompu = true;
          return bilan;
        }
      } else {
        echecsDeSuite = 0;
      }
    }
  }
}
