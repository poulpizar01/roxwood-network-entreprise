import test from "node:test";
import assert from "node:assert/strict";
import { guildsDueForPurge } from "../src/services/guildPurgeService.js";

const now = new Date("2026-12-31T12:00:00Z");
const jours = (n: number) => new Date(now.getTime() - n * 86_400_000);

test("guildsDueForPurge ne retient que les départs de plus de 30 jours", () => {
  const rows = [
    { guildId: "a", leftAt: jours(31) },
    { guildId: "b", leftAt: jours(30) },
    { guildId: "c", leftAt: jours(1) },
    { guildId: "d", leftAt: null },
  ];
  assert.deepEqual(guildsDueForPurge(rows, now), ["a"]);
});
