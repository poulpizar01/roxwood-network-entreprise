// Signature des octets d'image (png, jpg, webp) et types acceptes. Lancer : npm test
import test from "node:test";
import assert from "node:assert/strict";
import { hasValidImageSignature, isImageAttachment } from "../src/utils/imageAttachment.js";

test("signatures png, jpeg, webp acceptées", () => {
  assert.ok(hasValidImageSignature(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d])));
  assert.ok(hasValidImageSignature(Buffer.from([0xff, 0xd8, 0xff, 0xe0])));
  assert.ok(hasValidImageSignature(Buffer.concat([Buffer.from("RIFF"), Buffer.from([1, 2, 3, 4]), Buffer.from("WEBPVP8 ")])));
});

test("svg, gif, riff non webp, vide et tronqué refusés", () => {
  assert.equal(hasValidImageSignature(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>")), false);
  assert.equal(hasValidImageSignature(Buffer.from("GIF89a....")), false);
  assert.equal(hasValidImageSignature(Buffer.from("RIFF\0\0\0\0WAVEfmt ")), false);
  assert.equal(hasValidImageSignature(Buffer.alloc(0)), false);
  assert.equal(hasValidImageSignature(Buffer.from([0x89, 0x50])), false);
});

test("seuls image/png, jpeg, webp passent le contrôle de type", () => {
  assert.equal(isImageAttachment({ contentType: "image/png; charset=x" }), true);
  assert.equal(isImageAttachment({ contentType: "image/svg+xml" }), false);
  assert.equal(isImageAttachment({ contentType: "image/heic" }), false);
  assert.equal(isImageAttachment({ contentType: null, name: "a.webp" }), true);
  assert.equal(isImageAttachment({ contentType: null, name: "a.svg" }), false);
});
