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
