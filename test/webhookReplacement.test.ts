// Remplacement des relances en attente (WEB-8) : un nouvel etat d'un objet purge ses relances, pas celles des autres. Lancer : npm test
import test from "node:test";
import assert from "node:assert/strict";
import { GenerationsEnvoi, staleRetriesWhere } from "../src/services/webhookDispatcher.js";

test("un objet cible abonnement, type et objet", () => {
  assert.deepEqual(staleRetriesWhere("sub1", "order.updated", "o1"), { subscriptionId: "sub1", eventType: "order.updated", objectId: "o1" });
});

test("sans objet (monitoring.*, custom), rien n'est supprime", () => {
  assert.equal(staleRetriesWhere("sub1", "monitoring.sale", null), null);
});

test("un envoi plus ancien encore en vol n'est plus la derniere generation de sa cle", () => {
  const g = new GenerationsEnvoi();
  const v1 = g.demarrer("k");
  const v2 = g.demarrer("k");
  assert.equal(g.estDerniere("k", v1), false);
  assert.equal(g.estDerniere("k", v2), true);
  assert.equal(g.estDerniere("autre", v1), false);
});

test("une relance n'est obsolete que si un envoi de sa cle a commence apres sa creation", () => {
  const g = new GenerationsEnvoi();
  g.demarrer("k", 1000);
  assert.equal(g.commenceApres("k", 1000), false);
  assert.equal(g.commenceApres("k", 999), true);
  assert.equal(g.commenceApres("autre", 0), false);
});
