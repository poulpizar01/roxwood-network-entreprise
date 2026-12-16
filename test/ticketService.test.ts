import test from "node:test";
import assert from "node:assert/strict";
import { choisirOuvreur } from "../src/services/ticketService.js";

test("choisirOuvreur écarte bots et gestionnaires, garde l'ordre", () => {
  const c = (id: string, bot = false, gestionnaire = false) => ({ id, bot, gestionnaire });
  assert.deepEqual(choisirOuvreur([c("staff", false, true), c("tt", true), c("a"), c("b")]), { id: "a", ambigu: true });
  assert.deepEqual(choisirOuvreur([c("staff", false, true), c("a")]), { id: "a", ambigu: false });
  assert.deepEqual(choisirOuvreur([c("staff", false, true)]), { id: null, ambigu: false });
});
