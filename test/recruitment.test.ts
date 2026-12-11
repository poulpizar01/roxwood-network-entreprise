// Parcours de candidature (ACC-7, ENT-1, ENT-2). Lancer : npm test
import test from "node:test";
import assert from "node:assert/strict";
import { canSubmitApplication } from "../src/services/recruitmentService.js";
import { addQuestion } from "../src/services/recruitmentQuestionService.js";
import { buildRecruitmentEmbed, safeAttachmentName } from "../src/services/recruitmentLogService.js";

test("seul le candidat remplit sa candidature", () => {
  assert.equal(canSubmitApplication("u1", "u1"), true);
  assert.equal(canSubmitApplication("u1", "staff"), false);
  assert.equal(canSubmitApplication(null, "u1"), false);
});

test("nom de pièce jointe : caractères hors [A-Za-z0-9_.-] remplacés", () => {
  assert.equal(safeAttachmentName("ma photo (1).png"), "ma_photo__1_.png");
  assert.equal(safeAttachmentName("ok-1_a.png"), "ok-1_a.png");
});

test("un intitule de plus de 45 caracteres est refuse", async () => {
  await assert.rejects(addQuestion("g1", "x".repeat(46), "SHORT"), /45 caractères/);
});

test("le recap tronque les reponses deja en base au-dela de 1000 caracteres", () => {
  const [embed] = buildRecruitmentEmbed(
    { channelId: "c", openerId: "u" },
    { status: "PENDING", recruiterId: null, answers: [{ question: "Motivation", answer: "a".repeat(1500) }], attachments: [] }
  );
  const field = embed.data.fields!.find((f) => f.name === "Motivation")!;
  assert.equal(field.value.length, 1000);
});
