import { AttachmentBuilder } from "discord.js";
import { deleteFromCdn, isCdnEnabled, uploadToCdn } from "./cdnStorage.js";
import { deleteLocalImage, readLocalImage, writeLocalImage } from "./localImageStorage.js";

/**
 * Taille maximale acceptee pour une image telechargee depuis un attachment Discord (photo de
 * catalogue, banniere de facture, piece jointe de candidature) — evite qu'un envoi (volontaire
 * ou non) de fichier volumineux ne sature la memoire ou le stockage. Reellement garantie au
 * telechargement par `downloadImageBytes`, pas seulement pre-verifiee sur `attachment.size`.
 */
export const MAX_UPLOAD_SIZE_BYTES = 8 * 1024 * 1024;

/**
 * Libelle de la limite en Mo, pour les messages utilisateur — derive de `MAX_UPLOAD_SIZE_BYTES`
 * plutot que redit en dur a chaque endroit qui l'affiche, pour que changer la constante suffise
 * a mettre a jour tous les messages sans risque d'en oublier un.
 */
export const MAX_UPLOAD_SIZE_MB = MAX_UPLOAD_SIZE_BYTES / (1024 * 1024);
/** Message affiche a l'utilisateur quand une image depasse `MAX_UPLOAD_SIZE_BYTES`. */
export const IMAGE_TOO_LARGE_MESSAGE = `Cette image dépasse ${MAX_UPLOAD_SIZE_MB} Mo, réessaie avec un fichier plus léger.`;
/** Variante courte, pour une liste de fichiers rejetes (ex: candidature). */
export const IMAGE_TOO_LARGE_SHORT = `dépasse ${MAX_UPLOAD_SIZE_MB} Mo`;

/**
 * Types acceptes pour tout upload d'image dans le bot (photo d'article, banniere, piece jointe
 * de candidature). Les GIF sont volontairement exclus (anime, souvent lourd, pas d'usage
 * legitime ici).
 */
const IMAGE_EXTENSION_REGEX = /\.(png|jpe?g|webp)$/i;
const ACCEPTED_IMAGE_CONTENT_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);

/**
 * Verifie qu'un attachment Discord est bien une image acceptee — seul type de fichier accepte
 * par le bot, quel que soit l'endroit (photo d'article, banniere, piece jointe de candidature),
 * GIF exclus. Le `contentType` fourni par Discord (quand connu) est plus fiable qu'une
 * extension de nom de fichier (qui peut mentir), d'ou la priorite ; repli sur l'extension s'il
 * est absent. Le type MIME est compare hors de tout parametre (`;charset=...` etc., autorise
 * par le standard) : une comparaison stricte sur la chaine brute laisserait passer un GIF dont
 * le contentType serait decore d'un tel parametre.
 */
export function isImageAttachment(attachment: { contentType?: string | null; name?: string | null }): boolean {
  if (attachment.contentType) {
    const baseType = attachment.contentType.split(";")[0].trim().toLowerCase();
    return ACCEPTED_IMAGE_CONTENT_TYPES.has(baseType);
  }
  return IMAGE_EXTENSION_REGEX.test(attachment.name ?? "");
}

/** Content-Type a envoyer au CDN pour cet attachment — celui de Discord si connu, sinon devine depuis l'extension. */
function resolveContentType(attachment: { contentType?: string | null; name?: string | null }): string {
  if (attachment.contentType) return attachment.contentType;
  const name = (attachment.name ?? "").toLowerCase();
  if (name.endsWith(".png")) return "image/png";
  if (name.endsWith(".jpg") || name.endsWith(".jpeg")) return "image/jpeg";
  if (name.endsWith(".webp")) return "image/webp";
  return "application/octet-stream";
}

/**
 * Stocke une image a l'endroit approprie selon l'environnement (voir `isCdnEnabled`) : sur le
 * CDN en production (l'appelant ne garde que l'URL renvoyee), sur disque local en dev (voir
 * `localImageStorage.ts`) — jamais en base, pour ne jamais faire dependre le schema Postgres
 * (partage entre dev et prod) d'un besoin propre au dev local. L'appelant n'a jamais a savoir
 * lequel des deux a ete utilise : en mode CDN, `url` est la valeur a persister ; en mode disque
 * local, rien de plus a garder que le `filename` deja connu (voir `resolveImageDisplay` pour la
 * relecture, avec la meme `key`).
 *
 * @param key - chemin deterministe (ex: `catalog-items/<id>`), utilise a la fois comme chemin
 *   CDN et comme chemin sur le disque local — voir `uploadToCdn` pour pourquoi c'est a
 *   l'appelant de le choisir plutot qu'un id genere.
 */
export async function storeImage(
  key: string,
  data: Buffer,
  attachment: { contentType?: string | null; name?: string | null }
): Promise<{ url: string | null }> {
  if (isCdnEnabled()) {
    const url = await uploadToCdn(key, data, resolveContentType(attachment));
    return { url };
  }
  await writeLocalImage(key, data);
  return { url: null };
}

/**
 * Supprime une image precedemment stockee (retrait d'une banniere, suppression d'un article,
 * purge de retention...) — sur le CDN en production (voir `deleteFromCdn`), sur disque local en
 * dev (voir `deleteLocalImage`). Retourne `false` si le CDN n'a pas confirme la suppression
 * (les appelants qui s'en moquent peuvent ignorer la valeur).
 */
export async function deleteStoredImage(key: string): Promise<boolean> {
  if (isCdnEnabled()) return await deleteFromCdn(key);
  await deleteLocalImage(key);
  return true;
}

/**
 * Delai maximum accorde au telechargement d'un attachment Discord (photo de catalogue,
 * banniere, piece jointe de candidature) avant d'abandonner — `fetch` n'a pas de timeout par
 * defaut, un CDN qui accepte la connexion sans jamais repondre bloquerait sinon l'interaction
 * indefiniment (jusqu'a expiration du token, ~15 min), sans retour utile pour l'utilisateur.
 */
export const FETCH_TIMEOUT_MS = 10_000;

/** Levee par `downloadImageBytes` quand l'image telechargee depasse `MAX_UPLOAD_SIZE_BYTES`. */
export class ImageTooLargeError extends Error {
  constructor() {
    super(`Image au-dela de la limite de ${MAX_UPLOAD_SIZE_BYTES} octets`);
    this.name = "ImageTooLargeError";
  }
}

/** Levee par `downloadImageBytes` quand les octets ne sont pas un png, jpg ou webp (signature). */
export class InvalidImageError extends Error {
  constructor() {
    super("Les octets ne correspondent pas a un png, jpg ou webp");
    this.name = "InvalidImageError";
  }
}

/** Verifie la signature des octets : PNG (89 50 4E 47), JPEG (FF D8 FF) ou WEBP (RIFF....WEBP). */
export function hasValidImageSignature(data: Uint8Array): boolean {
  const at = (i: number) => data[i];
  const png = data.length >= 4 && at(0) === 0x89 && at(1) === 0x50 && at(2) === 0x4e && at(3) === 0x47;
  const jpeg = data.length >= 3 && at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff;
  const webp =
    data.length >= 12 &&
    Buffer.from(data.subarray(0, 4)).toString("latin1") === "RIFF" &&
    Buffer.from(data.subarray(8, 12)).toString("latin1") === "WEBP";
  return png || jpeg || webp;
}

/** Petit semaphore : au plus `DOWNLOAD_CONCURRENCY` telechargements d'images en memoire en meme temps. */
const DOWNLOAD_CONCURRENCY = 2;
let activeDownloads = 0;
const downloadWaiters: Array<() => void> = [];

async function acquireDownloadSlot(): Promise<void> {
  if (activeDownloads < DOWNLOAD_CONCURRENCY) {
    activeDownloads++;
    return;
  }
  // Le creneau est transmis directement au suivant par releaseDownloadSlot (compteur inchange).
  await new Promise<void>((resolve) => downloadWaiters.push(resolve));
}

function releaseDownloadSlot(): void {
  const next = downloadWaiters.shift();
  if (next) next();
  else activeDownloads--;
}

/**
 * Telecharge les octets d'une image (attachment Discord) en garantissant qu'ils ne depassent
 * jamais `MAX_UPLOAD_SIZE_BYTES` : rejet immediat sur l'en-tete `Content-Length` quand il est
 * present, puis comptage au fil de la lecture du flux avec interruption des le depassement —
 * jamais de corps entier surdimensionne bufferise en memoire. `attachment.size` (renseigne par
 * Discord) permet deja un pre-rejet cote appelant sans appel reseau, mais ne couvre ni un `size`
 * absent ni un corps plus gros qu'annonce : ce controle-ci est la garantie reelle.
 *
 * @throws ImageTooLargeError si la limite est depassee
 * @throws InvalidImageError si les octets ne sont pas un png, jpg ou webp
 * @throws Error si la reponse HTTP n'est pas exploitable
 */
export async function downloadImageBytes(url: string): Promise<Buffer> {
  await acquireDownloadSlot();
  try {
    const data = await fetchImageBytes(url);
    if (!hasValidImageSignature(data)) throw new InvalidImageError();
    return data;
  } finally {
    releaseDownloadSlot();
  }
}

async function fetchImageBytes(url: string): Promise<Buffer> {
  const response = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`Telechargement de l'image echoue (HTTP ${response.status})`);

  const declaredLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_UPLOAD_SIZE_BYTES) {
    throw new ImageTooLargeError();
  }

  if (!response.body) {
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.byteLength > MAX_UPLOAD_SIZE_BYTES) throw new ImageTooLargeError();
    return buffer;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_UPLOAD_SIZE_BYTES) {
      await reader.cancel();
      throw new ImageTooLargeError();
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

/**
 * Construit une piece jointe Discord a partir d'octets (releus sur disque local en dev, voir
 * `readLocalImage`) et l'URL `attachment://` a donner a `EmbedBuilder.setImage`/`setThumbnail`
 * pour l'afficher — le fichier doit etre inclus dans le `files` du meme message que l'embed
 * pour que la reference resolve. Uploader a nouveau les octets a chaque envoi (plutot que de
 * reutiliser une URL CDN Discord) evite toute dependance a la duree de vie d'un message
 * anterieur, qui pourrait avoir ete supprime.
 */
export function buildImageAttachment(data: Buffer, filename: string): { attachment: AttachmentBuilder; url: string } {
  return {
    attachment: new AttachmentBuilder(data, { name: filename }),
    url: `attachment://${filename}`,
  };
}

/**
 * Determine comment afficher une image deja stockee (voir `storeImage`), quel que soit le mode
 * dans lequel elle a ete enregistree : si une URL CDN existe, elle est directement utilisable
 * par `embed.setImage`, sans aucun fichier a joindre au message. Sinon (dev local), relit les
 * octets sur disque (voir `readLocalImage`) et reconstruit une piece jointe Discord fraiche —
 * l'appelant doit alors inclure `attachment` dans le `files` du meme message. Centralise ici
 * pour ne pas dupliquer ce choix a chaque endroit qui affiche une image (confirmation
 * d'article, facture, recap de candidature). Retourne `null` si aucune image n'est configuree.
 *
 * @param key - meme cle que celle passee a `storeImage` au moment de l'enregistrement, pour
 *   retrouver le fichier sur disque en mode dev local (ignoree en mode CDN).
 * @param attachmentName - nom a donner a la piece jointe Discord reconstruite (mode dev local
 *   uniquement) ; par defaut `stored.filename`, a surcharger quand plusieurs images d'un meme
 *   message pourraient sinon partager le meme nom (voir `finalizeRecruitmentAttachments`).
 */
export async function resolveImageDisplay(
  stored: { url: string | null; filename: string | null },
  key: string,
  attachmentName?: string
): Promise<{ url: string; attachment: AttachmentBuilder | null } | null> {
  if (stored.url) return { url: stored.url, attachment: null };
  if (!stored.filename) return null;
  const data = await readLocalImage(key);
  if (!data) return null;
  const built = buildImageAttachment(data, attachmentName ?? stored.filename);
  return { url: built.url, attachment: built.attachment };
}
