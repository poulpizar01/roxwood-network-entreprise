// Lien de feuille (WEB-2) : seuls les liens docs.google.com sont acceptes. Lancer : npm test
import test from "node:test";
import assert from "node:assert/strict";
import { parseGoogleSheetUrl, isGoogleSheetHost } from "../src/services/sheetSyncService.js";

test("un lien Google Sheets est normalise en export CSV", () => {
  assert.equal(parseGoogleSheetUrl("https://docs.google.com/spreadsheets/d/abc_1-2/edit#gid=42"), "https://docs.google.com/spreadsheets/d/abc_1-2/export?format=csv&gid=42");
});

test("une adresse quelconque est refusee", () => {
  for (const u of ["http://169.254.169.254/", "http://docs.google.com/spreadsheets/d/abc", "https://evil.test/spreadsheets/d/abc", "https://evil.test/?https://docs.google.com/spreadsheets/d/abc"]) {
    assert.throws(() => parseGoogleSheetUrl(u));
  }
});

test("hotes autorises", () => {
  assert.ok(isGoogleSheetHost(new URL("https://docs.google.com/x")));
  assert.ok(isGoogleSheetHost(new URL("https://doc-0g.googleusercontent.com/x")));
  assert.ok(!isGoogleSheetHost(new URL("https://googleusercontent.com.evil.test/x")));
  assert.ok(!isGoogleSheetHost(new URL("http://docs.google.com/x")));
});

test("parseCsv gère guillemets, virgules et retours à la ligne dans une cellule", async () => {
  const { parseCsv } = await import("../src/services/sheetSyncService.js");
  assert.deepEqual(parseCsv('a,b\n"x, y","il a dit ""oui"""\n"multi\nligne",z\n'), [
    ["a", "b"],
    ["x, y", 'il a dit "oui"'],
    ["multi\nligne", "z"],
  ]);
});
