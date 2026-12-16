// Curseur de rattrapage des salons de monitoring : ordre, avancement, echecs, limite d'age, arret apres echecs repetes.
// Coeur pur (src/services/monitoringCursorCore.ts) : ni base ni Discord. Lancer : npm test
import test from "node:test";
import assert from "node:assert/strict";
import { AttenteRattrapage, FileParCle, SuiviSalon, comparerIds, rattraper, type Issue } from "../src/services/monitoringCursorCore.js";

const JOUR = 24 * 3600 * 1000;
const MAINTENANT = 1_800_000_000_000;
const msg = (id: number, ageMs = 1000) => ({ id: String(id), createdTimestamp: MAINTENANT - ageMs });

test("comparerIds compare en nombres, pas en texte", () => {
  assert.equal(comparerIds("99", "100"), -1);
  assert.equal(comparerIds("1180000000000000000", "999999999999999999"), 1);
  assert.equal(comparerIds("5", "5"), 0);
});

test("SuiviSalon : le curseur n'avance que vers l'avant, et un ignore avance aussi", () => {
  const s = new SuiviSalon(10n);
  assert.equal(s.enregistrer("12", "ok"), 12n);
  assert.equal(s.enregistrer("11", "ok"), null, "un message plus ancien ne fait pas reculer le curseur");
  assert.equal(s.enregistrer("12", "ok"), null);
  assert.equal(s.enregistrer("13", "ignore"), 13n);
  assert.equal(s.position, 13n);
  assert.equal(s.dejaCouvert("13"), true);
  assert.equal(s.dejaCouvert("14"), false);
});

test("SuiviSalon : apres un echec, le curseur ne depasse plus le message en suspens", () => {
  const s = new SuiviSalon(10n);
  assert.equal(s.enregistrer("11", "ok"), 11n);
  assert.equal(s.enregistrer("12", "echec"), null);
  assert.equal(s.enregistrer("13", "ok"), null, "13 est livre mais le curseur doit rester avant 12");
  assert.equal(s.position, 11n);
});

test("FileParCle : meme cle dans l'ordre d'arrivee (le lent d'abord), cles differentes en parallele, un echec ne bloque pas", async () => {
  const f = new FileParCle();
  const ordre: string[] = [];
  const attendre = (ms: number) => new Promise(r => setTimeout(r, ms));
  const a = f.enfiler("salon1", async () => { await attendre(40); ordre.push("A"); });
  const b = f.enfiler("salon1", async () => { ordre.push("B"); });
  const autre = f.enfiler("salon2", async () => { ordre.push("autre"); });
  const rate = f.enfiler("salon1", async () => { throw new Error("boum"); });
  const c = f.enfiler("salon1", async () => { ordre.push("C"); });
  await assert.rejects(rate, /boum/);
  await Promise.all([a, b, autre, c]);
  assert.deepEqual(ordre.filter(x => x !== "autre"), ["A", "B", "C"]);
  assert.ok(ordre.indexOf("autre") < ordre.indexOf("A"), "un autre salon n'attend pas");
});

function monter(messages: ReturnType<typeof msg>[], issues: Record<string, Issue> = {}, curseur = 100n) {
  const suivi = new SuiviSalon(curseur);
  const traites: string[] = [];
  const ecrits: bigint[] = [];
  const options = {
    suivi, maintenant: MAINTENANT, ageMaxMs: 3 * JOUR, echecsMax: 3,
    // pages de 2 messages, apres un identifiant, dans le desordre pour verifier le tri
    page: async (apres: string) => messages.filter(m => comparerIds(m.id, apres) > 0).sort((a, b) => comparerIds(b.id, a.id)).slice(-2),
    traiter: async (m: { id: string }) => { traites.push(m.id); return issues[m.id] ?? "ok"; },
    persister: async (id: bigint) => { ecrits.push(id); },
  };
  return { suivi, traites, ecrits, options };
}

test("rattraper : rejoue du plus ancien au plus recent, sur plusieurs pages, et avance le curseur", async () => {
  const { suivi, traites, ecrits, options } = monter([msg(101), msg(102), msg(103), msg(104), msg(105)]);
  const bilan = await rattraper(options);
  assert.deepEqual(traites, ["101", "102", "103", "104", "105"]);
  assert.deepEqual(ecrits, [101n, 102n, 103n, 104n, 105n]);
  assert.equal(suivi.position, 105n);
  assert.deepEqual(bilan, { traites: 5, tropAnciens: 0, echecs: 0, interrompu: false });
});

test("rattraper : un echec fige le curseur ; les messages suivants sont quand meme traites", async () => {
  const { suivi, traites, ecrits, options } = monter([msg(101), msg(102), msg(103), msg(104)], { "102": "echec" });
  const bilan = await rattraper(options);
  assert.deepEqual(traites, ["101", "102", "103", "104"]);
  assert.deepEqual(ecrits, [101n], "le curseur s'arrete avant le message en echec");
  assert.equal(suivi.position, 101n);
  assert.equal(bilan.echecs, 1);
  assert.equal(bilan.interrompu, false);
});

test("rattraper : s'arrete apres 3 echecs consecutifs (site en panne), curseur intact", async () => {
  const issues: Record<string, Issue> = { "101": "echec", "102": "echec", "103": "echec" };
  const { suivi, traites, ecrits, options } = monter([msg(101), msg(102), msg(103), msg(104), msg(105)], issues);
  const bilan = await rattraper(options);
  assert.deepEqual(traites, ["101", "102", "103"], "104 et 105 ne sont meme pas tentes");
  assert.deepEqual(ecrits, []);
  assert.equal(suivi.position, 100n);
  assert.equal(bilan.interrompu, true);
});

test("rattraper : un succes entre deux echecs remet le compte a zero", async () => {
  const issues: Record<string, Issue> = { "101": "echec", "102": "echec", "103": "ok", "104": "echec", "105": "echec" };
  const { traites, options } = monter([msg(101), msg(102), msg(103), msg(104), msg(105)], issues);
  const bilan = await rattraper(options);
  assert.equal(traites.length, 5);
  assert.equal(bilan.interrompu, false);
});

test("rattraper : un message de plus de 3 jours est saute sans etre envoye, le curseur le depasse", async () => {
  const { suivi, traites, ecrits, options } = monter([msg(101, 5 * JOUR), msg(102, 4 * JOUR), msg(103, 2 * JOUR)]);
  const bilan = await rattraper(options);
  assert.deepEqual(traites, ["103"]);
  assert.deepEqual(ecrits, [101n, 102n, 103n]);
  assert.equal(suivi.position, 103n);
  assert.deepEqual(bilan, { traites: 1, tropAnciens: 2, echecs: 0, interrompu: false });
});

test("rattraper : un ignore (autre metier, sans embed) avance le curseur sans rien envoyer de plus", async () => {
  const { suivi, options } = monter([msg(101), msg(102)], { "101": "ignore" });
  await rattraper(options);
  assert.equal(suivi.position, 102n);
});

test("rattraper : un message deja couvert par le curseur (vu en direct pendant le rattrapage) n'est pas rejoue", async () => {
  const { suivi, traites, options } = monter([msg(101), msg(102), msg(103)]);
  suivi.enregistrer("102", "ok");   // le direct a traite 102 entre-temps
  await rattraper(options);
  assert.deepEqual(traites, ["103"]);
});

test("AttenteRattrapage : en attente au demarrage, levee par salon puis globalement, relevee par une coupure", () => {
  const a = new AttenteRattrapage();
  assert.equal(a.enAttente("s1"), true, "au demarrage, le direct n'ecrit pas le curseur");
  const g = a.lever();
  a.salonFait("s1", g);
  assert.equal(a.enAttente("s1"), false);
  assert.equal(a.enAttente("s2"), true);
  a.passeFinie(g);
  assert.equal(a.enAttente("s2"), false);
  a.lever(); // coupure
  assert.equal(a.enAttente("s1"), true);
});

test("AttenteRattrapage : une passe commencee avant une coupure ne leve pas l'attente de la suivante", () => {
  const a = new AttenteRattrapage();
  const ancienne = a.lever();
  a.lever(); // seconde coupure pendant la passe
  a.salonFait("s1", ancienne);
  a.passeFinie(ancienne);
  assert.equal(a.enAttente("s1"), true);
});

test("SuiviSalon neuf : un echec passe ne bloque pas le curseur du rattrapage suivant", () => {
  const vieux = new SuiviSalon(10n);
  vieux.enregistrer("11", "echec");
  const neuf = new SuiviSalon(10n); // position relue en base
  assert.equal(neuf.enregistrer("11", "ok"), 11n);
});
