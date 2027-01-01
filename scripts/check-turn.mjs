// Checks the relay rules of docs/CFTURN-p2p-spec.md.
// Run: node scripts/check-turn.mjs
//
// 1. No file the browser loads holds a relay address or a password.
// 2. main-site/api/turn.js answers correctly, with Cloudflare faked.

import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";

import handler from "../main-site/api/turn.js";

const SITE_FOLDER = fileURLToPath(new URL("../main-site", import.meta.url));
const BROWSER_EXTENSIONS = new Set([".js", ".mjs", ".html", ".json", ".webmanifest", ".xml"]);

// What must never appear in a browser file.
const FORBIDDEN = [
  { label: "a relay address", pattern: /\bturns?:[^\s?]/i },
  { label: "a written-in password", pattern: /\bcredential["']?\s*:\s*["'`]/ },
  { label: "a written-in user name", pattern: /\busername["']?\s*:\s*["'`]/ },
  { label: "a Cloudflare key name", pattern: /CF_TURN_/ },
  { label: "the Cloudflare key address", pattern: /rtc\.live\.cloudflare\.com/ },
];

/* ---- the browser files ---- */

// Every file under main-site, leaving out the server functions.
function browserFiles(folder) {
  const files = [];
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "api" && entry.name !== "node_modules") {
        files.push(...browserFiles(path));
      }
    } else if (BROWSER_EXTENSIONS.has(extname(entry.name))) {
      files.push(path);
    }
  }
  return files;
}

function checkBrowserFiles() {
  const files = browserFiles(SITE_FOLDER);
  const problems = [];
  for (const path of files) {
    const text = readFileSync(path, "utf8");
    for (const { label, pattern } of FORBIDDEN) {
      if (pattern.test(text)) {
        problems.push(`${path} holds ${label}`);
      }
    }
  }
  assert.deepEqual(problems, []);
  assert.ok(files.some((path) => path.endsWith("peerjs.min.js")), "the PeerJS copy was checked");
  console.log(`check-turn: ${files.length} browser files hold no relay address or password`);
}

/* ---- the function ---- */

// A stand-in for Vercel's response object.
function createResponse() {
  return {
    statusCode: null,
    body: null,
    headers: {},
    setHeader(name, value) {
      this.headers[name] = value;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
    end() {
      return this;
    },
  };
}

// Calls the function with a same-site POST unless told otherwise.
async function call({ method = "POST", headers = {} } = {}) {
  const request = {
    method,
    headers: { origin: "https://neon.uwuapps.org", host: "neon.uwuapps.org", ...headers },
  };
  const response = createResponse();
  await handler(request, response);
  return response;
}

const FAKE_SERVERS = [{ urls: ["turn:relay.example:3478"], username: "someone", credential: "secret" }];
const calls = [];

function answerWith(isOk, body) {
  globalThis.fetch = async (url, options) => {
    calls.push({ url, options });
    return { ok: isOk, json: async () => body };
  };
}

function setEnvironment() {
  process.env.CF_TURN_KEY_ID = "key-id";
  process.env.CF_TURN_API_TOKEN = "api-token";
  delete process.env.TURN_ALLOWED_ORIGINS;
  delete process.env.TURN_DISABLED;
}

async function checkFunction() {
  setEnvironment();
  answerWith(true, { iceServers: FAKE_SERVERS });

  let response = await call();
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.body, { iceServers: FAKE_SERVERS, ttl: 14400 });
  assert.equal(response.headers["Cache-Control"], "no-store");
  assert.equal(response.headers.Vary, "Origin");
  assert.equal(response.headers["Access-Control-Allow-Origin"], undefined);
  assert.equal(calls[0].url, "https://rtc.live.cloudflare.com/v1/turn/keys/key-id/credentials/generate-ice-servers");
  assert.equal(calls[0].options.headers.Authorization, "Bearer api-token");
  assert.deepEqual(JSON.parse(calls[0].options.body), { ttl: 14400 });
  assert.ok(!JSON.stringify(response.body).includes("api-token"));

  // Behind Vercel's proxy the public host is in x-forwarded-host.
  response = await call({ headers: { host: "internal", "x-forwarded-host": "neon.uwuapps.org" } });
  assert.equal(response.statusCode, 200);

  // Other websites, and requests with no origin, are refused.
  for (const origin of ["https://evil.example", "", "null"]) {
    response = await call({ headers: { origin } });
    assert.equal(response.statusCode, 403, `origin ${origin}`);
  }

  response = await call({ method: "GET" });
  assert.equal(response.statusCode, 405);
  assert.equal(response.headers.Allow, "POST");

  // Extra origins: exact matches only, with the cross-site headers.
  process.env.TURN_ALLOWED_ORIGINS = "https://app.example, https://game.example";
  response = await call({ headers: { origin: "https://game.example" } });
  assert.equal(response.statusCode, 200);
  assert.equal(response.headers["Access-Control-Allow-Origin"], "https://game.example");
  response = await call({ method: "OPTIONS", headers: { origin: "https://app.example" } });
  assert.equal(response.statusCode, 204);
  assert.equal(response.headers["Access-Control-Allow-Methods"], "POST");
  response = await call({ headers: { origin: "https://app.example.evil.example" } });
  assert.equal(response.statusCode, 403);

  // Switched off or not set up.
  for (const name of ["CF_TURN_KEY_ID", "CF_TURN_API_TOKEN"]) {
    setEnvironment();
    delete process.env[name];
    response = await call();
    assert.equal(response.statusCode, 503, `without ${name}`);
  }
  setEnvironment();
  process.env.TURN_DISABLED = "1";
  response = await call();
  assert.equal(response.statusCode, 503);

  // Cloudflare refusing, unreachable, or talking nonsense.
  setEnvironment();
  answerWith(false, {});
  response = await call();
  assert.equal(response.statusCode, 502);
  globalThis.fetch = async () => {
    throw new Error("offline");
  };
  response = await call();
  assert.equal(response.statusCode, 502);
  answerWith(true, null);
  response = await call();
  assert.equal(response.statusCode, 502);

  console.log("check-turn: /api/turn answers 200, 204, 403, 405, 502 and 503 as it should");
}

checkBrowserFiles();
await checkFunction();
