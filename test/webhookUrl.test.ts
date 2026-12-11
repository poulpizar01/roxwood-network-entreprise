import { test } from "node:test";
import assert from "node:assert/strict";
import { checkWebhookUrl } from "../src/services/webhookSubscriptionService.js";
import { joinLinesWithin } from "../src/services/panelService.js";
import { describeSubscription } from "../src/services/webhookDispatcher.js";

test("checkWebhookUrl accepte une URL https publique", () => {
  assert.equal(checkWebhookUrl("https://monsite.fr/hook"), null);
  assert.equal(checkWebhookUrl("https://8.8.8.8/x"), null);
});

test("checkWebhookUrl refuse invalide, http, interne et privé", () => {
  for (const u of [
    "monsite.fr", "http://monsite.fr", "https://localhost/x", "https://db:5432", "https://127.0.0.1/", "https://10.1.2.3/",
    "https://172.20.0.1/", "https://192.168.1.1/", "https://169.254.169.254/", "https://2130706433/", "https://[::1]/",
    "https://[fd00::1]/", "https://[fe80::1]/", "https://[::ffff:7f00:1]/", "https://app.internal/",
  ]) assert.notEqual(checkWebhookUrl(u), null, u);
});

test("joinLinesWithin tronque sous la limite", () => {
  const lines = Array.from({ length: 40 }, (_, i) => `ligne ${i} ${"x".repeat(50)}`);
  const out = joinLinesWithin(lines, 1024);
  assert.ok(out.length <= 1024);
  assert.match(out, /… et \d+ autre\(s\)$/);
  assert.equal(joinLinesWithin(["a", "b"]), "a\nb");
});

test("describeSubscription affiche des libellés français", () => {
  assert.equal(describeSubscription({ eventType: "monitoring.duty", label: null }), "Prise de service (Monitoring)");
  assert.equal(describeSubscription({ eventType: "custom", label: "Ventes" }), "Ventes");
});
