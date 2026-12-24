import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import type { Message } from "discord.js";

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
const { ingestMonitoringMessage } = await import("../src/services/monitoringService.js");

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
  await prisma.$executeRawUnsafe('TRUNCATE "GuildConfig", "MonitoringCursor" CASCADE');
  await config.setMonitoringJobId(GUILDE, JOB);
  await config.setMonitoringChannel(GUILDE, "SAFE", COMMUN);
});
after(() => prisma.$disconnect());

test("coffres supplémentaires : deux salons lus en même temps, même sans entreprise définie", base, async () => {
  const [a, b] = ["900000000000000021", "900000000000000022"];
  await config.addExtraSafeChannels(GUILDE, [a, b]);
  await config.addExtraSafeChannels(GUILDE, [a]); // deja la : sans effet
  await config.setMonitoringJobId(GUILDE, null);
  const lus = await Promise.all([
    ingestMonitoringMessage(message(a, [{ description: "Jean Test a déposé 3x Eau" }])),
    ingestMonitoringMessage(message(b, [{ description: "Jean Test a retiré 2x Pain" }])),
    ingestMonitoringMessage(message("900000000000000099", [{ description: "Jean Test a retiré 2x Pain" }])),
    ingestMonitoringMessage(message(COMMUN, [{ description: "dépot de 1x Eau dans le coffre de l'entreprise (1)", champs: { jobId: JOB } }])),
  ]);
  assert.deepEqual(lus, [true, true, false, false]);
  assert.equal(await prisma.monitoringEvent.count({ where: { guildId: GUILDE, type: "SAFE" } }), 2);
  await config.setMonitoringJobId(GUILDE, JOB);

  await config.removeExtraSafeChannel(GUILDE, b);
  assert.equal(await ingestMonitoringMessage(message(b, [{ description: "Jean Test a déposé 3x Eau" }])), false);
});
