import test from "node:test";
import assert from "node:assert/strict";
import { describeInteractionError } from "../src/events/interactionCreate.js";
import { formatItemLines } from "../src/services/orderService.js";

test("describeInteractionError : 50013 et 50001 donnent une piste, le salon est nommé s'il est connu", () => {
  for (const code of [50013, 50001]) {
    assert.match(describeInteractionError({ code }), /permission nécessaire dans ce salon \(voir les permissions du rôle du bot\)/);
    assert.match(describeInteractionError({ code }, "123"), /dans le salon <#123>/);
  }
});

test("describeInteractionError : toute autre erreur reste générique", () => {
  assert.equal(describeInteractionError(new Error("x"), "123"), "Une erreur est survenue.");
  assert.equal(describeInteractionError({ code: 10008 }, null, "Autre"), "Autre");
  assert.equal(describeInteractionError(null), "Une erreur est survenue.");
});

test("formatItemLines échappe le markdown des réponses du client", () => {
  const text = formatItemLines({ name: "Salle", quantity: 1, unitPrice: 1, answers: [{ question: "Q", answer: "**gras** [x](http://y)" }] });
  assert.ok(text.includes("\\*\\*gras\\*\\*"));
  assert.ok(text.includes("\\[x\\]"));
});
