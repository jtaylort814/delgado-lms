import { test } from "node:test";
import assert from "node:assert/strict";
import jsQR from "jsqr";
import { PNG } from "pngjs";
import { authenticatorUri, authenticatorQr } from "../../server/mfa-qr.js";

const secret = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".repeat(2);
const account = "test+pilot@example.invalid";
function decode(dataUrl) {
  assert.match(dataUrl, /^data:image\/png;base64,/);
  const image = PNG.sync.read(Buffer.from(dataUrl.split(",")[1], "base64"));
  const result = jsQR(new Uint8ClampedArray(image.data), image.width, image.height);
  assert.ok(result, "The QR image must be independently decodable");
  return result.data;
}

test("Delgado enrollment QR carries the Cognito key and interoperable TOTP parameters", async () => {
  const decoded = decode(await authenticatorQr(secret, account));
  const uri = new URL(decoded);
  assert.equal(uri.protocol, "otpauth:");
  assert.equal(uri.hostname, "totp");
  assert.equal(decodeURIComponent(uri.pathname), "/Delgado LMS:test+pilot@example.invalid");
  assert.equal(uri.searchParams.get("issuer"), "Delgado LMS");
  assert.equal(uri.searchParams.get("secret"), secret);
  assert.equal(uri.searchParams.get("algorithm"), "SHA1");
  assert.equal(uri.searchParams.get("digits"), "6");
  assert.equal(uri.searchParams.get("period"), "30");
  assert.equal(decoded, authenticatorUri(secret, account));
});

test("QRs use the particular account and secret without URL parameter injection", async () => {
  const a = decode(await authenticatorQr(secret, "test+one&issuer=other@example.invalid"));
  const b = decode(await authenticatorQr("A".repeat(64), "test+two@example.invalid"));
  assert.notEqual(a, b);
  assert.equal(new URL(a).searchParams.getAll("issuer").length, 1);
  assert.equal(new URL(b).searchParams.get("secret"), "A".repeat(64));
});

test("invalid secret fails without disclosure", async () => {
  await assert.rejects(authenticatorQr("private-invalid-key", account),
    error => error.message === "Invalid authenticator setup key.");
});
