import test from "node:test";
import assert from "node:assert/strict";
import { PermissionFlagsBits } from "discord.js";
import { MAX_DB_INT, checkAssignableRole, parseBoundedInt, parseTruckCapacityKg } from "../src/services/guildConfigService.js";
import { buildMonitoringPanelRows, packCatalogFields } from "../src/services/panelService.js";

test("parseBoundedInt : chiffres seuls, espaces tolérés, borné", () => {
  assert.equal(parseBoundedInt("42"), 42);
  assert.equal(parseBoundedInt(" 1 000 "), 1000);
  assert.equal(parseBoundedInt("0"), 0);
  assert.equal(parseBoundedInt(String(MAX_DB_INT)), MAX_DB_INT);
  assert.equal(parseBoundedInt("3000000000"), null);
  for (const bad of ["0x10", "1,5", "1.5", "-3", "1e3", "", "abc"]) assert.equal(parseBoundedInt(bad), null, bad);
  assert.equal(parseBoundedInt("101", 100), null);
});

test("parseTruckCapacityKg : virgule ou point, au moins 1 g", () => {
  assert.equal(parseTruckCapacityKg("1,5"), 1.5);
  assert.equal(parseTruckCapacityKg("2.25"), 2.25);
  assert.equal(parseTruckCapacityKg("0,001"), 0.001);
  assert.equal(parseTruckCapacityKg("0,0004"), null);
  assert.equal(parseTruckCapacityKg("0"), null);
  assert.equal(parseTruckCapacityKg("0x10"), null);
  assert.equal(parseTruckCapacityKg("99999999999"), null);
});

const ctx = { guildId: "g", actorHighestPosition: 5, actorIsOwner: false, botHighestPosition: 8 };
const role = (over: Partial<{ id: string; managed: boolean; permissions: bigint; position: number }> = {}) => ({
  id: "r", managed: false, permissions: 0n, position: 3, ...over,
});

test("checkAssignableRole accepte un rôle ordinaire sous l'acteur et sous le bot", () => {
  assert.deepEqual(checkAssignableRole(role(), ctx), { ok: true });
});

test("checkAssignableRole refuse @everyone, managed, et chaque permission sensible", () => {
  assert.equal(checkAssignableRole(role({ id: "g" }), ctx).ok, false);
  assert.equal(checkAssignableRole(role({ managed: true }), ctx).ok, false);
  for (const flag of [
    PermissionFlagsBits.Administrator, PermissionFlagsBits.ManageGuild, PermissionFlagsBits.ManageRoles,
    PermissionFlagsBits.ManageChannels, PermissionFlagsBits.ManageWebhooks, PermissionFlagsBits.BanMembers,
    PermissionFlagsBits.KickMembers,
  ]) {
    assert.equal(checkAssignableRole(role({ permissions: flag }), ctx).ok, false);
  }
  assert.equal(checkAssignableRole(role({ permissions: PermissionFlagsBits.SendMessages }), ctx).ok, true);
});

test("checkAssignableRole : rôle >= celui de l'acteur refusé sauf propriétaire ; au-dessus du bot signalé", () => {
  assert.equal(checkAssignableRole(role({ position: 5 }), ctx).ok, false);
  assert.equal(checkAssignableRole(role({ position: 9 }), ctx).ok, false);
  assert.equal(checkAssignableRole(role({ position: 6 }), { ...ctx, actorIsOwner: true }).ok, true);
  const warned = checkAssignableRole(role({ position: 6 }), { ...ctx, actorIsOwner: true, botHighestPosition: 4 });
  assert.equal(warned.ok && Boolean(warned.warning), true);
});

test("packCatalogFields : champs <= 1024, au plus 4, « … et N autres » au-delà", () => {
  const few = packCatalogFields(["a", "b"]);
  assert.deepEqual(few, ["a\n\nb"]);
  const many = packCatalogFields(Array.from({ length: 25 }, (_, i) => `**Article ${i}** ${"x".repeat(250)}`));
  assert.ok(many.length <= 4);
  assert.ok(many.every((f) => f.length <= 1024));
  assert.match(many[many.length - 1], /… et \d+ autre\(s\) article\(s\)\./);
  assert.ok(packCatalogFields(["y".repeat(5000)])[0].length <= 300);
});

test("isPanelAdmin : vrai seulement si un rôle du membre est désigné", async () => {
  const { isPanelAdmin } = await import("../src/services/guildConfigService.js");
  const config = { panelAdminRoleIds: ["r1", "r2"] } as Parameters<typeof isPanelAdmin>[0];
  assert.equal(isPanelAdmin(config, ["x", "r2"]), true);
  assert.equal(isPanelAdmin(config, ["x"]), false);
  assert.equal(isPanelAdmin({ panelAdminRoleIds: [] } as Parameters<typeof isPanelAdmin>[0], ["r1"]), false);
  assert.equal(isPanelAdmin(null, ["r1"]), false);
});

test("panneau Monitoring : 5 rangées de 5 boutons au plus (limite Discord), identifiants uniques", () => {
  const rows = buildMonitoringPanelRows(null).map((r) => r.toJSON().components);
  assert.ok(rows.length <= 5 && rows.every((r) => r.length <= 5));
  const ids = rows.flat().map((b) => (b as { custom_id: string }).custom_id);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ids.includes("panel:monitoring:add-extra-safe") && ids.includes("panel:monitoring:remove-extra-safe"));
});
