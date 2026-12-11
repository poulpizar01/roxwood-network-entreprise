import test from "node:test";
import assert from "node:assert/strict";
import { parseQuantity } from "../src/services/orderService.js";

test("parseQuantity accepte les entiers 1-10000, espaces tolérés", () => {
  assert.equal(parseQuantity("3"), 3);
  assert.equal(parseQuantity(" 1 000 "), 1000);
  assert.equal(parseQuantity(""), 1);
  assert.equal(parseQuantity("10000"), 10000);
});

test("parseQuantity refuse le reste au lieu de le convertir", () => {
  for (const raw of ["1.000", "2,5", "trois", "0", "-1", "10001", "99999999999"]) {
    assert.equal(parseQuantity(raw), null, raw);
  }
});

import { chunkLines, countUnweightedItems, formatItemLines, formatMoney, formatWeight } from "../src/services/orderService.js";

test("formatMoney et formatWeight : format fr-FR unique", () => {
  assert.equal(formatMoney(1500).replace(/\s/g, " "), "1 500 $");
  assert.equal(formatWeight(500), "0,5 kg");
  assert.equal(formatWeight(20), "0,02 kg");
  assert.equal(formatWeight(120000).replace(/\s/g, " "), "120 kg");
});

test("chunkLines borne chaque champ à 1024 caractères", () => {
  const lines = Array.from({ length: 40 }, (_, i) => `ligne ${i} ${"x".repeat(60)}`);
  const chunks = chunkLines(lines);
  assert.ok(chunks.length > 1);
  assert.ok(chunks.every((c) => c.length <= 1024));
  assert.equal(chunks.join("\n"), lines.join("\n"));
  assert.ok(chunkLines(["y".repeat(5000)])[0].length <= 1024);
});

test("formatItemLines affiche les réponses du client, countUnweightedItems compte les lignes sans poids", () => {
  const text = formatItemLines({ name: "Salle", quantity: 1, unitPrice: 100, answers: [{ question: "Date", answer: "12/12" }] });
  assert.match(text, /\n> Date : 12\/12$/);
  assert.equal(countUnweightedItems({ items: [{ weightGrams: null }, { weightGrams: 5 }] }), 1);
});

import { computeDiscountAmount, computeGrandTotal, computeTotal, computeTotalWeightGrams } from "../src/services/orderService.js";

test("sous-total, réduction arrondie et total final", () => {
  const order = { items: [{ unitPrice: 100, quantity: 3 }, { unitPrice: 33, quantity: 1 }], deliveryFee: 50, discountPercent: 10 };
  assert.equal(computeTotal(order), 333);
  assert.equal(computeDiscountAmount(order), 33); // 33,3 arrondi
  assert.equal(computeGrandTotal(order), 333 + 50 - 33);
  assert.equal(computeTotal({ items: [] }), 0);
  assert.equal(computeGrandTotal({ items: [], deliveryFee: 0, discountPercent: 0 }), 0);
});

test("poids total : lignes sans poids ignorées, null si aucune n'en a", () => {
  assert.equal(computeTotalWeightGrams({ items: [{ weightGrams: 500, quantity: 3 }, { weightGrams: null, quantity: 9 }] }), 1500);
  assert.equal(computeTotalWeightGrams({ items: [{ weightGrams: null, quantity: 2 }] }), null);
  assert.equal(computeTotalWeightGrams({ items: [] }), null);
});

test("trucksNeeded arrondit au camion supérieur", async () => {
  const { trucksNeeded } = await import("../src/services/orderService.js");
  assert.equal(trucksNeeded(1000, 1000), 1);
  assert.equal(trucksNeeded(1001, 1000), 2);
  assert.equal(trucksNeeded(1, 50000), 1);
});
