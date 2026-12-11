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
