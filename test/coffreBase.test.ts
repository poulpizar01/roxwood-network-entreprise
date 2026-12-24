import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { Collection, type Client, type Message } from "discord.js";

/**
 * Coffres sur une vraie base, ignore sans TEST_DATABASE_URL (base JETABLE, migrations appliquees : tout y est efface).
 * docker run -d --rm -p 127.0.0.1:55439:5432 -e POSTGRES_PASSWORD=essai postgres:16-alpine
 */
const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;
const base = { skip: url ? false : "TEST_DATABASE_URL absent" };

const GUILDE = "900000000000000001";
const JOB = "essai";
const COMMUN = "900000000000000010";

const { prisma } = await import("../src/db/prisma.js");
const config = await import("../src/services/guildConfigService.js");
const { createSubscription, removeSubscription } = await import("../src/services/webhookSubscriptionService.js");
const { envoyerCoffres } = await import("../src/services/coffreEnvoi.js");
const { rattraperTousLesSalons } = await import("../src/services/monitoringReplayService.js");
const { buildMonitoringPanelEmbed } = await import("../src/services/panelService.js");
const { purgeOldSafeLogs } = await import("../src/services/retentionService.js");
const { ingestMonitoringMessage, traiterMessageSuivi } = await import("../src/services/monitoringService.js");

let numero = 1_000_000_000_000_000_000n;
type Cadre = { description?: string; champs?: Record<string, string>; timestamp?: string | null };
/** Message de webhook tel que discord.js le donne, reduit a ce que le bot lit. */
export function message(channelId: string, cadres: Cadre[], extra: Record<string, unknown> = {}): Message<true> {
  const id = String((numero += 1000n));
  return {
    id, guildId: GUILDE, channelId, webhookId: "1", content: "", createdAt: new Date("2026-12-24T10:00:00Z"), createdTimestamp: Date.parse("2026-12-24T10:00:00Z"),
    embeds: cadres.map((c) => ({ description: c.description ?? null, timestamp: c.timestamp ?? null, fields: Object.entries(c.champs ?? {}).map(([name, value]) => ({ name, value })) })),
    ...extra,
  } as unknown as Message<true>;
}

before(async () => {
  if (!url) return;
  await prisma.$executeRawUnsafe('TRUNCATE "GuildConfig", "MonitoringCursor", "MonitoringSafeLog" CASCADE');
  await config.setMonitoringJobId(GUILDE, JOB);
  await config.setMonitoringChannel(GUILDE, "SAFE", COMMUN, "1");
});
after(() => prisma.$disconnect());

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Recu = { sentAt: string; payload: any };
/** Faux site : `statut` se change en cours de test (0 : connexion coupee). */
async function fauxSite(type: "monitoring.storage" | "monitoring.sale" = "monitoring.storage") {
  const site = { statut: 200, recus: [] as Recu[], essais: 0, url: "", fermer: async () => {} };
  const serveur = createServer((req, res) => {
    const morceaux: Buffer[] = [];
    req.on("data", (m) => morceaux.push(m)).on("end", () => {
      site.essais++;
      if (site.statut === 0) return void req.socket.destroy();
      if (site.statut < 300) site.recus.push(JSON.parse(Buffer.concat(morceaux).toString()));
      res.writeHead(site.statut).end();
    });
  });
  await new Promise<void>((ok) => serveur.listen(0, "127.0.0.1", ok));
  serveur.unref();
  site.url = `http://127.0.0.1:${(serveur.address() as AddressInfo).port}/`;
  const { subscription } = await createSubscription(GUILDE, type, site.url);
  site.fermer = async () => { await removeSubscription(GUILDE, subscription.id); serveur.close(); serveur.closeAllConnections(); };
  return site;
}
/** Attend que `condition` soit vraie (l'envoi se fait a cote de la lecture). */
async function jusqua(condition: () => boolean, quoi: string) {
  for (let i = 0; i < 200; i++) { if (condition()) return; await new Promise((r) => setTimeout(r, 25)); }
  assert.fail(`jamais arrive : ${quoi}`);
}
const depot = (n: number, coffre: string, position: string, plus: Record<string, string> = {}) =>
  ({ description: `dépot de ${n}x Eau dans le coffre de l'entreprise (Essai) (${coffre})`, champs: { jobId: JOB, itemId: "water", targetPosition: position, playerDiscord: "900000000000000077", ...plus } });

test("coffres supplémentaires : deux salons lus en même temps, même sans entreprise définie", base, async () => {
  const [a, b] = ["900000000000000021", "900000000000000022"];
  await config.addExtraSafeChannels(GUILDE, [a, b], "1");
  await config.addExtraSafeChannels(GUILDE, [a], "1"); // deja la : sans effet
  await config.setMonitoringJobId(GUILDE, null);
  const lus = await Promise.all([
    ingestMonitoringMessage(message(a, [{ description: "Jean Test a déposé 3x Eau" }])),
    ingestMonitoringMessage(message(b, [{ description: "Jean Test a retiré 2x Pain" }])),
    ingestMonitoringMessage(message("900000000000000099", [{ description: "Jean Test a retiré 2x Pain" }])),
    ingestMonitoringMessage(message(COMMUN, [{ description: "dépot de 1x Eau dans le coffre de l'entreprise (1)", champs: { jobId: JOB } }])),
  ]);
  assert.deepEqual(lus, [true, true, false, false]);
  assert.equal(await prisma.monitoringSafeLog.count({ where: { guildId: GUILDE } }), 2);
  await config.setMonitoringJobId(GUILDE, JOB);

  await config.removeExtraSafeChannel(GUILDE, b);
  assert.equal(await ingestMonitoringMessage(message(b, [{ description: "Jean Test a déposé 3x Eau" }])), false);
});

test("jeu d'essai : chaque log arrive au site dans le format commun, avec une suite sans trou par coffre", base, async () => {
  const site = await fauxSite();
  const { logs } = JSON.parse(readFileSync(new URL("./donnees/logs-coffres.json", import.meta.url), "utf8")) as
    { logs: { salon: string; message: { texte?: string; description?: string; champs?: Record<string, string>; horodatage: string | null }; attendu: { etat: string } }[] };
  const supplementaire = "900000000000000023";
  await config.addExtraSafeChannels(GUILDE, [supplementaire], "1");
  for (const { salon, message: m } of logs) {
    const champs = salon === "entreprise" ? { ...m.champs, jobId: JOB } : m.champs;
    await ingestMonitoringMessage(message(salon === "entreprise" ? COMMUN : supplementaire, [{ description: m.description ?? m.texte, champs, timestamp: m.horodatage }]));
  }
  await jusqua(() => site.recus.length === logs.length, "tous les logs");
  const attendus = logs.map((l) => JSON.stringify(l.attendu)).sort();
  const suites = new Map<string, number[]>();
  const lus = site.recus.map(({ payload: { mouvement: m, ...brut } }) => {
    assert.equal(m.version, 1);
    assert.deepEqual([m.messageId, m.embedIndex], [brut.messageId, brut.embedIndex]);
    assert.equal(m.dateSource, brut.logTimestamp ? "log" : "message");
    assert.equal(m.date, brut.logTimestamp ? new Date(brut.logTimestamp).toISOString() : "2026-12-24T10:00:00.000Z");
    if (m.etat === "armurerie") assert.equal(m.suite, null);
    else {
      const cle = m.coffre.type === "supplementaire" ? m.salonId : m.coffre.numero ?? m.coffre.position;
      suites.set(cle, [...(suites.get(cle) ?? []), m.suite]);
    }
    const { etat, coffre, objet, sens, quantite, auteur } = m;
    return JSON.stringify(cles({ etat, coffre, objet, sens, quantite, auteur }));
  });
  assert.deepEqual(lus.sort(), attendus.map((a) => JSON.stringify(cles(JSON.parse(a)))).sort());
  for (const [cle, suite] of suites) if (/^\d+$/.test(cle)) assert.deepEqual(suite, suite.map((_, i) => suite[0] + i), `suite du coffre ${cle}`);
  await site.fermer();
});
/** Objet aux cles triees, recursivement (jsonb ne garde pas leur ordre). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function cles(o: any): any {
  return o && typeof o === "object" ? Object.fromEntries(Object.keys(o).sort().map((k) => [k, cles(o[k])])) : o;
}

test("doublons : un message et un rang comptent une fois, deux messages identiques comptent deux fois", base, async () => {
  const site = await fauxSite();
  const cadre = depot(2, "501", "5, 0, 1");
  const m = message(COMMUN, [cadre, cadre]);
  await Promise.all([ingestMonitoringMessage(m), ingestMonitoringMessage(m), traiterMessageSuivi(m, true), ingestMonitoringMessage(message(COMMUN, [cadre]))]);
  await jusqua(() => site.recus.length >= 3, "trois mouvements");
  await envoyerCoffres(GUILDE);
  assert.deepEqual(site.recus.map((r) => r.payload.mouvement.suite), [1, 2, 3]);
  assert.equal(site.recus[2].payload.parsed.stockAfter, 6);
  await site.fermer();
});

test("identité : le coffre connu par sa position reçoit son numéro et garde ses mouvements, un coffre déplacé reste le même", base, async () => {
  const ancien = await prisma.monitoringSafe.create({ data: { guildId: GUILDE, positionKey: "6, 0, 1", movements: { create: { itemId: "water", quantity: 40 } } } });
  await ingestMonitoringMessage(message(COMMUN, [depot(2, "601", "6, 0, 1")]));
  const repris = await prisma.monitoringSafe.findUniqueOrThrow({ where: { id: ancien.id }, include: { movements: true } });
  assert.deepEqual([repris.numero, repris.suite, repris.movements.length], ["601", 1, 2]);

  // deplace la ou un ancien coffre sans numero est connu : ses mouvements sont repris
  await prisma.monitoringSafe.create({ data: { guildId: GUILDE, positionKey: "6, 0, 2", movements: { create: { itemId: "bread", quantity: 5 } } } });
  await ingestMonitoringMessage(message(COMMUN, [depot(1, "601", "6, 0, 2")]));
  const deplace = await prisma.monitoringSafe.findUniqueOrThrow({ where: { id: ancien.id }, include: { movements: true } });
  assert.deepEqual([deplace.positionKey, deplace.suite, deplace.movements.length], ["6, 0, 2", 2, 4]);

  // un autre numero a la meme position est un autre coffre
  await ingestMonitoringMessage(message(COMMUN, [depot(1, "602", "6, 0, 2")]));
  const autre = await prisma.monitoringSafe.findFirstOrThrow({ where: { guildId: GUILDE, numero: "602" } });
  assert.deepEqual([autre.positionKey, autre.suite], ["6, 0, 2", 1]);
  assert.equal((await prisma.monitoringSafe.findUniqueOrThrow({ where: { id: ancien.id } })).suite, 2);
});

test("site en panne : rien n'est perdu, tout repart dans l'ordre avec une heure d'envoi neuve", base, async () => {
  const site = await fauxSite();
  for (const statut of [0, 503, 401, 404, 400]) {
    site.statut = statut;
    await ingestMonitoringMessage(message(COMMUN, [depot(statut + 1, "701", "7, 0, 1")]));
    await envoyerCoffres(GUILDE);
  }
  assert.ok(site.essais >= 5);
  assert.equal(site.recus.length, 0);
  assert.equal(await prisma.webhookDeliveryAttempt.count({ where: { eventType: "monitoring.storage" } }), 0);
  site.statut = 200;
  const reprise = Date.now();
  await envoyerCoffres(GUILDE);
  assert.deepEqual(site.recus.map((r) => r.payload.mouvement.quantite), [1, 504, 402, 405, 401]);
  assert.ok(site.recus.every((r) => Date.parse(r.sentAt) >= reprise));
  await envoyerCoffres(GUILDE);
  assert.equal(site.recus.length, 5);
  await site.fermer();
});

test("deux sites : la panne de l'un ne retient pas l'autre, et un abonnement neuf ne reçoit rien d'avant lui", base, async () => {
  const [a, b] = [await fauxSite(), await fauxSite()];
  b.statut = 503;
  await ingestMonitoringMessage(message(COMMUN, [depot(1, "801", "8, 0, 1")]));
  await jusqua(() => a.recus.length === 1, "le site en marche");
  const c = await fauxSite();
  await envoyerCoffres(GUILDE);
  assert.deepEqual([b.recus.length, c.recus.length], [0, 0]);
  b.statut = 200;
  await envoyerCoffres(GUILDE);
  assert.deepEqual([a.recus.length, b.recus.length, c.recus.length], [1, 1, 0]);
  for (const s of [a, b, c]) await s.fermer();
});

test("logs inconnus : transmis et marqués ; une autre entreprise est ignorée", base, async () => {
  const site = await fauxSite();
  const { jobId: _, ...sansJob } = depot(1, "901", "9, 0, 1").champs;
  await ingestMonitoringMessage(message(COMMUN, [
    { description: "phrase jamais vue\0 (901)", champs: { jobId: JOB, targetPosition: "9, 0, 1" } },
    { ...depot(1, "901", "9, 0, 1"), champs: sansJob },
    { ...depot(1, "901", "9, 0, 1"), champs: { ...sansJob, jobId: "autre" } },
    { description: "", champs: { jobId: JOB } },
  ]));
  await ingestMonitoringMessage(message(COMMUN, [], { content: "texte sans cadre" }));
  assert.equal(await ingestMonitoringMessage(message(COMMUN, [], { content: "message d'un membre", webhookId: null })), false);
  await jusqua(() => site.recus.length >= 4, "quatre logs");
  await envoyerCoffres(GUILDE);
  assert.deepEqual(site.recus.map(({ payload: { mouvement: m } }) => [m.etat, m.objet, m.embedIndex, m.suite]),
    [["inconnu", null, 0, 1], ["inconnu", null, 1, 2], ["inconnu", null, 3, null], ["inconnu", null, 0, null]]);
  assert.equal(site.recus[3].payload.description, "texte sans cadre");
  await site.fermer();
});

test("armurerie : mêmes champs, corps figé en cas de panne, laissée au direct par la relecture", base, async () => {
  const site = await fauxSite();
  const champs = { jobId: JOB, playerDiscord: "900000000000000077", playerName: "Jean", armes: "1x Pistolet" };
  const cadre = { description: "dépôt de l'équipement", champs };
  const m = message(COMMUN, [cadre]);
  await ingestMonitoringMessage(m);
  await ingestMonitoringMessage(m);
  await traiterMessageSuivi(m, true);
  await traiterMessageSuivi(message(COMMUN, [cadre]), true); // vu seulement a la relecture : jamais envoye
  await envoyerCoffres(GUILDE);
  assert.equal(site.recus.length, 1);
  const { mouvement, ...brut } = site.recus[0].payload;
  assert.deepEqual(brut, { ...champs, description: cadre.description, messageId: m.id, embedIndex: 0, parsed: null });
  assert.equal(mouvement.etat, "armurerie");

  const recent = { createdAt: new Date(), createdTimestamp: Date.now() };
  // relu juste avant d'arriver en direct, curseur deja au-dela : le direct l'envoie quand meme, une seule fois
  await config.setMonitoringChannel(GUILDE, "SAFE", COMMUN, "1");
  for (const timestamp of [null, new Date().toISOString()]) {
    const croise = message(COMMUN, [{ ...cadre, timestamp }], recent);
    const avant = site.recus.length;
    await rattraperTousLesSalons(fauxDiscord({ [COMMUN]: [croise] }));
    assert.equal(await curseur(COMMUN), BigInt(croise.id));
    assert.equal(site.recus.length, avant);
    await ingestMonitoringMessage(croise);
    await ingestMonitoringMessage(croise);
    assert.equal(site.recus.length, avant + 1);
  }

  site.statut = 503;
  await ingestMonitoringMessage(message(COMMUN, [cadre]));
  await envoyerCoffres(GUILDE);
  assert.equal(await prisma.webhookDeliveryAttempt.count({ where: { eventType: "monitoring.storage" } }), 1);
  await site.fermer();
});

/** Faux Discord : les messages de chaque salon ; un salon absent est introuvable. */
function fauxDiscord(salons: Record<string, Message<true>[]>) {
  const lire = (id: string, { after = "0", limit }: { after?: string; limit: number }) => {
    const tries = [...salons[id]].sort((x, y) => (BigInt(x.id) < BigInt(y.id) ? -1 : 1));
    const page = after === "0" ? tries.slice(-limit) : tries.filter((m) => BigInt(m.id) > BigInt(after)).slice(0, limit);
    return new Collection(page.map((m) => [m.id, m]));
  };
  return { user: {}, channels: { fetch: async (id: string) => salons[id] ? {
    isDMBased: () => false, isTextBased: () => true, permissionsFor: () => ({ has: () => true }), messages: { fetch: async (o: { after?: string; limit: number }) => lire(id, o) },
  } : null } } as unknown as Client<true>;
}
const curseur = async (channelId: string) => (await prisma.monitoringCursor.findUnique({ where: { guildId_channelId: { guildId: GUILDE, channelId } } }))?.lastMessageId;

test("coupure : tout ce qui suit l'ajout du salon est relu une fois, même vieux et sans heure ; rien d'avant", base, async () => {
  const site = await fauxSite();
  const salon = "900000000000000024";
  const vieux = { createdAt: new Date("2026-10-01T10:00:00Z"), createdTimestamp: Date.parse("2026-10-01T10:00:00Z") };
  const log = (n: number) => message(salon, [{ description: `Jean Test a déposé ${n}x Eau` }], vieux);
  const avant = log(1);
  await config.addExtraSafeChannels(GUILDE, [salon], String((numero += 1000n)));
  const pendant = Array.from({ length: 230 }, (_, i) => log(i + 2));
  const discord = fauxDiscord({ [salon]: [avant, ...pendant], [COMMUN]: [] });
  await ingestMonitoringMessage(pendant[229]); // recu en direct avant la relecture : ne doit pas masquer les autres
  await rattraperTousLesSalons(discord);
  await envoyerCoffres(GUILDE);
  await rattraperTousLesSalons(discord);
  await envoyerCoffres(GUILDE);
  assert.deepEqual(site.recus.map((r) => r.payload.mouvement.quantite).sort((x, y) => x - y), pendant.map((_, i) => i + 2));
  assert.deepEqual(site.recus.map((r) => r.payload.mouvement.suite), pendant.map((_, i) => i + 1));
  assert.equal(site.recus[1].payload.mouvement.date, "2026-10-01T10:00:00.000Z");
  assert.equal(await curseur(salon), BigInt(pendant[229].id));

  // salon illisible : un message en direct n'avance pas le curseur, ce qui manque est relu au retour
  await rattraperTousLesSalons(fauxDiscord({ [COMMUN]: [] }));
  const [manque, direct] = [log(500), log(501)];
  await ingestMonitoringMessage(direct);
  assert.equal(await curseur(salon), BigInt(pendant[229].id));
  await rattraperTousLesSalons(fauxDiscord({ [salon]: [avant, ...pendant, manque, direct], [COMMUN]: [] }));
  await envoyerCoffres(GUILDE);
  assert.deepEqual(site.recus.slice(230).map((r) => r.payload.mouvement.quantite), [501, 500]);
  assert.equal(await curseur(salon), BigInt(direct.id));
  await site.fermer();
});

test("ventes : refusées par un site en panne, elles repartent à la passe suivante sans s'empiler", base, async () => {
  const salon = "900000000000000030";
  const site = await fauxSite("monitoring.sale");
  await config.setMonitoringChannel(GUILDE, "SALE", salon, "1");
  const maintenant = { createdAt: new Date(), createdTimestamp: Date.now() };
  const vente = () => message(salon, [{ description: "vente", champs: { jobId: JOB }, timestamp: new Date().toISOString() }], maintenant);
  const premiere = vente();
  await rattraperTousLesSalons(fauxDiscord({ [salon]: [premiere], [COMMUN]: [] })); // depart
  const m = vente();
  const discord = fauxDiscord({ [salon]: [premiere, m], [COMMUN]: [] });
  site.statut = 503;
  await rattraperTousLesSalons(discord);
  await rattraperTousLesSalons(discord);
  assert.deepEqual([site.essais, await prisma.webhookDeliveryAttempt.count({ where: { eventType: "monitoring.sale" } })], [2, 0]);
  site.statut = 200;
  await rattraperTousLesSalons(discord);
  await rattraperTousLesSalons(discord);
  assert.deepEqual(site.recus.map((r) => r.payload.messageId), [m.id]);
  assert.equal(await prisma.monitoringEvent.count({ where: { guildId: GUILDE, type: "SALE" } }), 1);
  await site.fermer();
});

test("purge du journal : jamais un log qu'un site n'a pas encore accepté", base, async () => {
  const site = await fauxSite();
  site.statut = 503;
  await ingestMonitoringMessage(message(COMMUN, [depot(1, "951", "9, 5, 1")]));
  await envoyerCoffres(GUILDE);
  await prisma.monitoringSafeLog.updateMany({ data: { createdAt: new Date("2026-01-01") } });
  await purgeOldSafeLogs();
  assert.equal(await prisma.monitoringSafeLog.count(), 1);
  site.statut = 200;
  await envoyerCoffres(GUILDE);
  assert.equal(site.recus.length, 1);
  await purgeOldSafeLogs();
  assert.equal(await prisma.monitoringSafeLog.count(), 0);
  await site.fermer();
});

test("panneau : salon supprimé ou illisible en tête, logs en attente par site", base, async () => {
  const site = await fauxSite();
  const [supprime, illisible, bon] = ["900000000000000041", "900000000000000042", "900000000000000043"];
  await config.addExtraSafeChannels(GUILDE, [bon, supprime, illisible], "1");
  site.statut = 503;
  await ingestMonitoringMessage(message(bon, [{ description: "Jean Test a déposé 3x Eau" }]));
  await envoyerCoffres(GUILDE);
  const salon = (ok: boolean) => ({ isDMBased: () => false, permissionsFor: () => ({ has: () => ok }) });
  const discord = { user: {}, channels: { cache: new Map([[bon, salon(true)], [illisible, salon(false)], [COMMUN, salon(true)]]) } } as unknown as Client;
  const champs = Object.fromEntries((await buildMonitoringPanelEmbed(discord, GUILDE)).data.fields!.map((c) => [c.name, c.value]));
  const lignes = champs["Coffres supplémentaires"].split("\n");
  assert.match(lignes.find((l) => l.includes(supprime))!, /salon supprimé/);
  assert.match(lignes.find((l) => l.includes(illisible))!, /donnez au bot/);
  assert.match(lignes.at(-1)!, new RegExp(`${bon}.*dernier log lu <t:\\d+:R>`));
  assert.match(champs["Coffres d'entreprise"], /aucun log lu/);
  assert.match(champs["Envoi des coffres aux sites"], /1 log\(s\) en attente/);
  site.statut = 200;
  await envoyerCoffres(GUILDE);
  assert.match((await buildMonitoringPanelEmbed(discord, GUILDE)).data.fields!.find((c) => c.name.startsWith("Envoi"))!.value, /à jour/);
  await site.fermer();
});
