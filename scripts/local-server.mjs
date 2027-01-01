// Serves main-site on this computer the way Vercel would: static files with
// clean URLs, the rewrites from vercel.json, and the functions in api/. With
// no SUPABASE_URL set it uses an in-memory database that forgets on exit.
// Run with: node scripts/local-server.mjs [port]

import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { FAKE_SERVICE_KEY, startFakeSupabase } from "./fake-supabase.mjs";

const SITE_FOLDER = resolve(fileURLToPath(new URL("../main-site", import.meta.url)));
const DEFAULT_PORT = 4173;
const MOST_BODY_BYTES = 5 * 1024 * 1024;

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg",
  ".wav": "audio/wav",
};

async function isFile(path) {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

/* ---- the functions in api/ ---- */

// The handler file for an /api/ path, or null. Names starting with "_" or
// "." are not endpoints.
async function findHandlerFile(pathname) {
  const parts = pathname.split("/").filter((part) => part !== "");
  const isPlain = parts.every((part) => /^[A-Za-z0-9-]+$/.test(part));
  if (!isPlain) {
    return null;
  }
  const base = join(SITE_FOLDER, ...parts);
  for (const candidate of [`${base}.js`, join(base, "index.js")]) {
    if (await isFile(candidate)) {
      return candidate;
    }
  }
  return null;
}

async function readText(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size <= MOST_BODY_BYTES) {
      chunks.push(chunk);
    }
  }
  return Buffer.concat(chunks).toString("utf8");
}

// Gives request and response the extras Vercel adds.
async function addVercelHelpers(request, response, url) {
  request.query = Object.fromEntries(url.searchParams);
  const text = await readText(request);
  const contentType = String(request.headers["content-type"]);
  Object.defineProperty(request, "body", {
    configurable: true,
    // Parsed when first read, and throws on bad JSON, as on Vercel.
    get() {
      if (text === "") {
        return undefined;
      }
      if (contentType.startsWith("application/json")) {
        return JSON.parse(text);
      }
      return text;
    },
  });

  response.status = (code) => {
    response.statusCode = code;
    return response;
  };
  response.json = (data) => {
    response.setHeader("Content-Type", "application/json; charset=utf-8");
    response.end(JSON.stringify(data));
    return response;
  };
  response.send = (data) => {
    if (typeof data === "object" && !Buffer.isBuffer(data)) {
      return response.json(data);
    }
    response.end(data);
    return response;
  };
}

async function runFunction(request, response, url) {
  const file = await findHandlerFile(url.pathname);
  if (file === null) {
    response.writeHead(404, { "Content-Type": "text/plain" });
    response.end("No such function.");
    return;
  }
  const handlerModule = await import(pathToFileURL(file).href);
  await addVercelHelpers(request, response, url);
  await handlerModule.default(request, response);
}

/* ---- static files ---- */

function redirect(response, location) {
  response.writeHead(308, { Location: location });
  response.end();
}

async function sendFile(response, path, status, pathname) {
  const headers = { "Content-Type": "application/octet-stream" };
  const type = MIME_TYPES[extname(path).toLowerCase()];
  if (type !== undefined) {
    headers["Content-Type"] = type;
  }
  if (pathname === "/sw.js") {
    headers["Cache-Control"] = "no-cache";
  }
  const content = await readFile(path);
  response.writeHead(status, headers);
  response.end(content);
}

// The file a path stands for, or null. Nothing outside main-site, no hidden
// files except .well-known, and no function source.
async function findStaticFile(pathname) {
  const parts = pathname.split("/").filter((part) => part !== "");
  const isHidden = parts.some((part) => part.startsWith(".") && part !== ".well-known");
  if (isHidden || parts[0] === "api") {
    return null;
  }
  let path = resolve(SITE_FOLDER, ...parts);
  if (path !== SITE_FOLDER && !path.startsWith(SITE_FOLDER + sep)) {
    return null;
  }
  if (parts.length === 0) {
    path = join(SITE_FOLDER, "index.html");
  }
  // cleanUrls: /name serves name.html.
  for (const candidate of [path, `${path}.html`]) {
    if (await isFile(candidate)) {
      return candidate;
    }
  }
  return null;
}

async function serveStatic(response, url) {
  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    pathname = "/404";
  }

  // cleanUrls: .html addresses move to the clean one.
  if (pathname.endsWith(".html")) {
    let clean = url.pathname.slice(0, -".html".length);
    if (clean.endsWith("/index")) {
      clean = clean.slice(0, -"index".length);
    }
    redirect(response, clean + url.search);
    return;
  }

  // The rewrites in vercel.json.
  if (pathname === "/join" || /^\/r\/[A-Za-z0-9]{8}$/.test(pathname)) {
    pathname = "/";
  }

  const file = await findStaticFile(pathname);
  if (file !== null) {
    await sendFile(response, file, 200, pathname);
    return;
  }
  const notFoundPage = join(SITE_FOLDER, "404.html");
  if (await isFile(notFoundPage)) {
    await sendFile(response, notFoundPage, 404, pathname);
    return;
  }
  response.writeHead(404, { "Content-Type": "text/plain" });
  response.end("Not found.");
}

async function handleRequest(request, response) {
  try {
    const url = new URL(`http://localhost${request.url}`);
    if (url.pathname.startsWith("/api/")) {
      await runFunction(request, response, url);
    } else {
      await serveStatic(response, url);
    }
  } catch (error) {
    console.error(error);
    if (!response.headersSent) {
      response.writeHead(500, { "Content-Type": "text/plain" });
    }
    response.end("Server error.");
  }
}

/* ---- starting and stopping ---- */

// Starts the site. Port 0 picks a free one. Returns { url, port, database,
// stop }; `database` holds the fake tables, or null with a real Supabase.
export async function startLocalServer({ port = DEFAULT_PORT } = {}) {
  let database = null;
  let fake = null;
  if (!process.env.SUPABASE_URL) {
    fake = await startFakeSupabase();
    database = fake.tables;
    process.env.SUPABASE_URL = fake.url;
    process.env.SUPABASE_SERVICE_KEY = FAKE_SERVICE_KEY;
  }

  const server = createServer(handleRequest);
  await new Promise((resolveListening, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolveListening);
  });
  const actualPort = server.address().port;

  async function stop() {
    server.closeAllConnections();
    await new Promise((resolveClosed) => server.close(resolveClosed));
    if (fake !== null) {
      await fake.stop();
      delete process.env.SUPABASE_URL;
      delete process.env.SUPABASE_SERVICE_KEY;
    }
  }
  return { url: `http://localhost:${actualPort}`, port: actualPort, database, stop };
}

// Run from the command line.
if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let port = DEFAULT_PORT;
  if (process.argv[2] !== undefined) {
    port = Number(process.argv[2]);
  }
  const site = await startLocalServer({ port });
  console.log(`uwuNeon is at ${site.url}`);
  if (site.database !== null) {
    console.log("Using the in-memory database.");
  }
}
