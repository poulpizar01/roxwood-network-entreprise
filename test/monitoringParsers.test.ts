import test from "node:test";
import assert from "node:assert/strict";
import { estMessageWebhook, parseInvoice, parseSale } from "../src/services/monitoringParsers.js";

test("seuls les messages de webhook sont acceptés", () => {
  assert.equal(estMessageWebhook({ webhookId: "123" }), true);
  assert.equal(estMessageWebhook({ webhookId: null }), false);
  assert.equal(estMessageWebhook({}), false);
});

test("facture : formats actuels et nouveaux", () => {
  const f = (m: string, t: string) => `paiement d'une facture de ${m} (taxes ${t}%) par Jean Dupont`;
  assert.deepEqual(parseInvoice(f("1500", "7")), { amount: 1500, taxPercent: 7, payerName: "Jean Dupont" });
  assert.equal(parseInvoice(f("1 500", "7"))?.amount, 1500);
  assert.equal(parseInvoice(f("1\u00a0500", "7"))?.amount, 1500);
  assert.equal(parseInvoice(f("1,500", "7"))?.amount, 1500);
  assert.equal(parseInvoice(f("1 234 567", "7"))?.amount, 1234567);
  assert.equal(parseInvoice(f("200", "7.5"))?.taxPercent, 7.5);
  assert.equal(parseInvoice(f("200", "7,5"))?.taxPercent, 7.5);
  assert.equal(parseInvoice(f("12.50", "7")), null);
  assert.equal(parseInvoice("paiement d'une facture d'entreprise de 90 (taxes 5%) par X")?.amount, 90);
});

test("vente : formats actuels et nouveaux", () => {
  assert.deepEqual(parseSale("Vente de 3x Pétrole pour 450$ par Jean D. 200$ pour la société"), {
    quantity: 3, itemLabel: "Pétrole", totalPrice: 450, sellerName: "Jean D", companyShare: 200,
  });
  const r = parseSale("Vente de 3x Pétrole pour 1 450$ par Jean D. 1,200$ pour la société");
  assert.equal(r?.totalPrice, 1450);
  assert.equal(r?.companyShare, 1200);
});

import { parseRecruitment, parseShift } from "../src/services/monitoringParsers.js";
import { parseSafe } from "../src/services/coffreLecture.js";

test("service : prise et fin, reste refusé", () => {
  assert.deepEqual(parseShift("prise de service (Oil RoxWood)"), { direction: "in" });
  assert.deepEqual(parseShift("Fin de service (Oil RoxWood)"), { direction: "out" });
  assert.equal(parseShift("autre chose"), null);
});

test("recrutement : embauche, renvoi, changement de grade", () => {
  assert.deepEqual(parseRecruitment("Recrutement de X dans l'entreprise Y"), { action: "hired" });
  assert.deepEqual(parseRecruitment("X a été renvoyé de l'entreprise Y"), { action: "fired" });
  assert.deepEqual(parseRecruitment("Modification du grade de X: Chef"), { action: "grade_change", grade: "Chef" });
  assert.equal(parseRecruitment("rien"), null);
});

test("coffre : dépôt et retrait, reste refusé", () => {
  assert.deepEqual(parseSafe("a retiré 5x Pétrole du coffre de l'entreprise"), { direction: "out", quantity: 5, itemLabel: "Pétrole" });
  assert.deepEqual(parseSafe("dépôt de 2x Bois dans le coffre de l'entreprise"), { direction: "in", quantity: 2, itemLabel: "Bois" });
  assert.deepEqual(parseSafe("dépot de 2x Bois dans le coffre de l'entreprise (Entreprise A) (13705)"), { direction: "in", quantity: 2, itemLabel: "Bois" });
  assert.equal(parseSafe("a retiré x du coffre"), null);
});
