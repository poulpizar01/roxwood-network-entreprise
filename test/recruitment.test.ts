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
  assert.equal(field.value.length, 1024);
});

test("ENT-1 : 1000 `*` échappés restent sous 1024 sans `\\` orphelin, et le total de l'embed reste sous 6000", () => {
  const [embed] = buildRecruitmentEmbed(
    { channelId: "c1", openerId: "u1" },
    { status: "PENDING", recruiterId: null, attachments: [], answers: Array.from({ length: 8 }, (_, i) => ({ question: `Q${i}`, answer: "*".repeat(1000) })) }
  );
  const fields = embed.data.fields ?? [];
  assert.ok(fields.every((f) => f.value.length <= 1024));
  assert.ok(fields.some((f) => f.value.includes("réponses suivantes tronquées")));
  const total = (embed.data.title?.length ?? 0) + (embed.data.footer?.text.length ?? 0) + fields.reduce((n, f) => n + f.name.length + f.value.length, 0);
  assert.ok(total <= 6000);
  assert.ok(!/(^|[^\\])(\\\\)*\\$/.test(fields[4].value));
});
