import test from "node:test";
import assert from "node:assert/strict";
import { isOwnAbsenceRequest, parseFrenchDate, validateAbsenceRange } from "../src/services/absenceService.js";

const now = new Date("2026-06-15T10:00:00Z");
const d = (s: string) => parseFrenchDate(s)!;

test("validateAbsenceRange : passé, inversion, durée > 1 an", () => {
  assert.equal(validateAbsenceRange(d("15/06/2026"), d("20/06/2026"), now), null);
  assert.match(validateAbsenceRange(d("14/06/2026"), d("20/06/2026"), now)!, /passé/);
  assert.match(validateAbsenceRange(d("20/06/2026"), d("18/06/2026"), now)!, /avant/);
  assert.equal(validateAbsenceRange(d("15/06/2026"), d("15/06/2027"), now), null);
  assert.match(validateAbsenceRange(d("15/06/2026"), d("16/06/2027"), now)!, /un an/);
});

test("validateAbsenceRange : le jour courant se calcule à Paris", () => {
  const lateUtc = new Date("2026-06-15T23:30:00Z"); // 16/06 01:30 à Paris
  assert.match(validateAbsenceRange(d("15/06/2026"), d("16/06/2026"), lateUtc)!, /passé/);
});

test("isOwnAbsenceRequest", () => {
  assert.equal(isOwnAbsenceRequest("1", "1"), true);
  assert.equal(isOwnAbsenceRequest("1", "2"), false);
});
