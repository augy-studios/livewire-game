// Checks qr-code.js draws the same squares as the encoder it was rewritten
// from. Run: node scripts/test-qr-code.mjs [path to the original qr.js]
//
// The expected result is recorded below, so the test works without the
// original. When the original is there, every text is compared with it too.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { createQrMatrix, createQrSvg } from "../main-site/js/qr-code.js";

const ORIGINAL_PATH = process.argv[2] || "/home/user/augy-studios/colorsort-game/main-site/js/qr.js";
const RECORDED = "667cfbaf1f52e419f27c93359e8afd2932c238f5b88b0cb0425991554d230dbb";

// The same made-up numbers on every run.
function createNumbers(seed) {
  let state = seed;
  return (limit) => {
    state = (state * 48271) % 2147483647;
    return state % limit;
  };
}

// Join links, every length up to just past the limit, and odd characters.
function buildTexts() {
  const next = createNumbers(12345);
  const characters = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 :/?=&.-_%é€漢";
  const texts = ["https://neon.uwuapps.org/join?id=BCDFGH", "http://localhost:3000/join?id=XY2345"];
  for (let length = 0; length <= 200; length++) {
    let text = "";
    for (let position = 0; position < length; position++) {
      text += characters[next(characters.length - 3)];
    }
    texts.push(text);
  }
  for (let count = 0; count < 300; count++) {
    let text = "";
    const length = next(70);
    for (let position = 0; position < length; position++) {
      text += characters[next(characters.length)];
    }
    texts.push(text);
  }
  return texts;
}

function describeMatrix(code) {
  if (code === null) {
    return "too long";
  }
  assert.equal(code.modules.length, code.size);
  return code.modules.map((row) => row.join("")).join("/");
}

let original = null;
if (existsSync(ORIGINAL_PATH)) {
  original = await import(pathToFileURL(ORIGINAL_PATH).href);
}

const hash = createHash("sha256");
const versions = new Set();
const texts = buildTexts();
for (const text of texts) {
  const code = createQrMatrix(text);
  const drawn = describeMatrix(code);
  hash.update(drawn);
  if (code !== null) {
    versions.add((code.size - 17) / 4);
  }
  if (original !== null) {
    assert.equal(drawn, describeMatrix(original.encodeQr(text)), `differs for ${JSON.stringify(text)}`);
  }
}

assert.equal(versions.size, 9, "every version from 1 to 9 is covered");
assert.equal(createQrSvg("a".repeat(500)), "");
assert.match(createQrSvg("hello"), /^<svg viewBox="0 0 29 29"/);
assert.equal(hash.digest("hex"), RECORDED);

let against = "the recorded result";
if (original !== null) {
  against = "the original and the recorded result";
}
console.log(`qr-code: ${texts.length} texts match ${against}`);
