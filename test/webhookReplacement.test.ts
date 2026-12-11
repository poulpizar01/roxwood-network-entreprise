// Remplacement des relances en attente (WEB-8) : un nouvel etat d'un objet purge ses relances, pas celles des autres. Lancer : npm test
import test from "node:test";
import assert from "node:assert/strict";
import { staleRetriesWhere } from "../src/services/webhookDispatcher.js";

test("un objet cible abonnement, type et objet", () => {
  assert.deepEqual(staleRetriesWhere("sub1", "order.updated", "o1"), { subscriptionId: "sub1", eventType: "order.updated", objectId: "o1" });
});

test("sans objet (monitoring.*, custom), rien n'est supprime", () => {
  assert.equal(staleRetriesWhere("sub1", "monitoring.sale", null), null);
});
