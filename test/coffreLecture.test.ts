import test from "node:test";
import assert from "node:assert/strict";
import { lireLogCoffre } from "../src/services/coffreLecture.js";

const ent = (texte: string, champs = {}) => lireLogCoffre({ salon: "entreprise", texte, champs });
const sup = (texte: string) => lireLogCoffre({ salon: "supplementaire", texte });
const numero = (texte: string, champs = {}) => { const c = ent(texte, champs).coffre; return c?.type === "entreprise" ? c.numero : undefined; };

test("numéro du coffre : la dernière parenthèse, jamais le nom de l'entreprise ni la quantité", () => {
  assert.equal(numero("a retiré 1x Kit du coffre de l'entreprise (Garage (Nord)) (13967)"), "13967");
  assert.equal(numero("a retiré 1x Kit du coffre de l'entreprise (Garage 24)"), null);
  assert.equal(numero("a retiré 1x Kit du coffre de l'entreprise (404)", { jobName: "404" }), null);
  assert.equal(numero("a retiré 1x Kit du coffre de l'entreprise (404) (13967)", { jobName: "404" }), "13967");
  assert.equal(numero("a retiré 1x Kit du coffre de l'entreprise (13967)", { jobName: "Entreprise A" }), "13967");
});

test("objet : parenthèses, apostrophes et mots du log gardés dans le nom", () => {
  assert.equal(ent("dépot de 3x Clé du coffre dans le coffre de l'entreprise (A) (1)").objet?.nom, "Clé du coffre");
  assert.equal(ent("a retiré 3x Bouteille (vide) du coffre de l’entreprise (A) (1)").objet?.nom, "Bouteille (vide)");
  assert.equal(sup("Jean a Marca a déposé 2x Pot").auteur.personnage, "Jean a Marca");
  assert.deepEqual(sup("Jean D a déposé 1x SNS Pico (abcdefghij)").objet, { nom: "SNS Pico (abcdefghij)", cle: null, serie: null });
});

test("série : du texte, sinon du champ itemUniqueId", () => {
  assert.deepEqual(ent("a retiré 1x Pistolet du coffre de l'entreprise (A) (1)", { itemId: "weapon_x", itemUniqueId: "9XT4BN60RD" }).objet, { nom: "Pistolet", cle: "weapon_x", serie: "9XT4BN60RD" });
});

test("mise en forme Discord, espaces et accents décomposés sans effet", () => {
  const attendu = sup("Jean D a déposé 7x Bidon d'essence");
  assert.equal(attendu.etat, "reconnu");
  assert.deepEqual(sup("**Jean D** a déposé `7x`  Bidon d'essence\n"), attendu);
  assert.deepEqual(sup("Jean D a déposé 7x Bidon d'essence".normalize("NFD")), attendu);
  assert.deepEqual(sup("Jean D\u00a0a déposé 7x\u00a0Bidon d'essence"), attendu);
});

test("quantité : milliers acceptés, zéro et démesuré refusés", () => {
  assert.equal(sup("Jean D a déposé 1 500x Bois").quantite, 1500);
  for (const q of ["0", "99999999999", "1.5", "-3"]) assert.equal(sup(`Jean D a déposé ${q}x Bois`).etat, "inconnu", q);
});

test("doute : log inconnu, jamais un mouvement deviné", () => {
  for (const t of ["", "Jean D a déposé 7x Bois, 3x Fer", "Jean D a déposé 7x Bois\nJean D a retiré 2x Fer", "a retiré 5x Bois", "Jean D a regardé 2x Bois"]) {
    const m = sup(t);
    assert.deepEqual([m.etat, m.coffre, m.objet, m.sens, m.quantite], ["inconnu", { type: "supplementaire" }, null, null, null], t);
  }
  const m = ent("phrase nouvelle (A) (13967)", { targetPosition: "1, 2, 3", playerDiscord: "pas un id", playerName: "joueur" });
  assert.deepEqual(m, { etat: "inconnu", coffre: { type: "entreprise", numero: "13967", position: "1, 2, 3" }, objet: null, sens: null, quantite: null, auteur: { discordId: null, personnage: "joueur" } });
});

test("texte démesuré : lu sans bloquer le bot", () => {
  const debut = Date.now();
  for (const t of ["a ".repeat(3000), "a retiré 1x " + "du coffre de l'entreprise (".repeat(300), "1 ".repeat(3000)]) { ent(t); sup(t); }
  assert.ok(Date.now() - debut < 1000);
});
