// Checks main-site/sw.js:
//   - every js, css, font, vendor and icon file of the site is precached
//   - every precached file exists
//   - installing never calls skipWaiting, and activating never claims pages
// Run with: node scripts/check-service-worker.mjs

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import virtualMachine from "node:vm";

const SITE_FOLDER = join(dirname(fileURLToPath(import.meta.url)), "..", "main-site");
const NOT_PRECACHED = ["/sw.js", "/404.css", "/NNG-main.png", "/templateicon1.png"];

// Every file under a folder.
function listFiles(folder) {
  const files = [];
  for (const name of readdirSync(folder)) {
    const path = join(folder, name);
    if (statSync(path).isDirectory()) {
      files.push(...listFiles(path));
    } else {
      files.push(path);
    }
  }
  return files;
}

// Whether the game needs this file to work offline.
function belongsInPrecache(url) {
  // api/ runs on the server.
  if (url.startsWith("/api/") || url.startsWith("/node_modules/") || NOT_PRECACHED.includes(url)) {
    return false;
  }
  if (url.startsWith("/fonts/") || url.startsWith("/vendor/")) {
    return url.endsWith(".js") || url.endsWith(".css") || url.endsWith(".woff2");
  }
  const isRootIcon = /^\/[^/]+\.(ico|png|svg)$/.test(url);
  return url.endsWith(".js") || url.endsWith(".css") || isRootIcon;
}

// Runs sw.js against stand-ins, fires install and activate, and notes what it did.
async function runServiceWorker(source) {
  const handlers = new Map();
  const result = { precache: [], calls: [] };
  const cache = {
    async addAll(requests) {
      result.precache.push(...requests.map((request) => request.url));
    },
    async add(request) {
      result.precache.push(request.url);
    },
    async put(request) {
      result.precache.push(request.url || request);
    },
    async match() {
      return undefined;
    },
  };
  const context = {
    self: {
      location: { origin: "https://example.invalid" },
      addEventListener(type, handler) {
        handlers.set(type, handler);
      },
      async skipWaiting() {
        result.calls.push("skipWaiting");
      },
      clients: {
        async claim() {
          result.calls.push("claim");
        },
      },
    },
    caches: {
      async open() {
        return cache;
      },
      async keys() {
        return [];
      },
      async delete() {
        return true;
      },
    },
    Request: class {
      constructor(url) {
        this.url = url;
      }
    },
    async fetch() {
      return { ok: true, status: 200, clone: () => ({}) };
    },
    URL,
    console,
    setTimeout,
    clearTimeout,
    AbortController,
  };
  virtualMachine.createContext(context);
  virtualMachine.runInContext(source, context);

  for (const type of ["install", "activate"]) {
    const waits = [];
    const handler = handlers.get(type);
    if (handler) {
      handler({ waitUntil: (promise) => waits.push(promise) });
      await Promise.all(waits);
    }
  }
  return result;
}

async function main() {
  const source = readFileSync(join(SITE_FOLDER, "sw.js"), "utf8");
  const { precache, calls } = await runServiceWorker(source);
  const problems = [];

  if (calls.includes("skipWaiting")) {
    problems.push("install or activate calls skipWaiting");
  }
  if (calls.includes("claim")) {
    problems.push("install or activate calls clients.claim");
  }
  if (precache.length === 0) {
    problems.push("install precaches nothing");
  }
  for (const url of precache) {
    let file = url;
    if (url === "/") {
      file = "/index.html";
    }
    if (!existsSync(join(SITE_FOLDER, file))) {
      problems.push(`precached but missing: ${url}`);
    }
  }
  for (const path of listFiles(SITE_FOLDER)) {
    const url = "/" + relative(SITE_FOLDER, path).split("\\").join("/");
    if (belongsInPrecache(url) && !precache.includes(url)) {
      problems.push(`not precached: ${url}`);
    }
  }

  if (problems.length > 0) {
    console.error(problems.join("\n"));
    console.error(`${problems.length} service worker problem(s).`);
    process.exitCode = 1;
    return;
  }
  console.log(`Service worker is fine: ${precache.length} files precached.`);
}

await main();
