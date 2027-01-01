// What every endpoint shares: the checks on a request, the rate limit, and
// one shape for every error, { error, message }.

import { createHash } from "node:crypto";
import { UpstreamError, callFunction, isConfigured } from "./supabase.js";

const SMALL_BODY_BYTES = 4 * 1024;

// An error with the status and code to answer with. `extra` is added to the
// reply as it is.
export class HttpError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

// The secret random id a browser makes once and keeps.
export function readClientKey(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{16,64}$/.test(value)) {
    throw new HttpError(400, "badClientKey", "This browser's key is not right.");
  }
  return value;
}

export function readUuid(value, code) {
  const pattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (typeof value !== "string" || !pattern.test(value)) {
    throw new HttpError(400, code, "That id is not right.");
  }
  return value.toLowerCase();
}

// A browser sends Origin with a POST. Another website's page is turned away.
function isSameOrigin(request) {
  const origin = request.headers.origin;
  if (origin === undefined) {
    return true;
  }
  let host = request.headers["x-forwarded-host"];
  if (host === undefined) {
    host = request.headers.host;
  }
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

// The request's JSON body as an object, refused if it is too big.
function readBody(request, mostBytes) {
  const tooBig = new HttpError(413, "tooBig", "That is too much to send.");
  if (Number(request.headers["content-length"]) > mostBytes) {
    throw tooBig;
  }
  let body;
  try {
    // Vercel parses the body when it is first read, and throws if it cannot.
    body = request.body;
    if (typeof body === "string") {
      body = JSON.parse(body);
    }
  } catch {
    throw new HttpError(400, "badJson", "That request could not be read.");
  }
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw new HttpError(400, "badJson", "That request could not be read.");
  }
  if (Buffer.byteLength(JSON.stringify(body)) > mostBytes) {
    throw tooBig;
  }
  return body;
}

// The caller's address, scrambled so it is not stored as it is.
function callerHash(request) {
  let address = "unknown";
  const forwarded = request.headers["x-forwarded-for"];
  if (typeof forwarded === "string") {
    address = forwarded.split(",")[0].trim();
  } else if (request.socket !== undefined) {
    address = String(request.socket.remoteAddress);
  }
  return createHash("sha256").update(address).digest("hex").slice(0, 32);
}

// Refuses a caller who has used one endpoint too often just now.
export async function limitRate(request, action, mostHits, windowSeconds) {
  const isAllowed = await callFunction("uwuneon_hit", {
    p_bucket: `${action}:${callerHash(request)}`,
    p_window_seconds: windowSeconds,
    p_most_hits: mostHits,
  });
  if (isAllowed !== true) {
    throw new HttpError(429, "tooMany", "Too many tries. Wait a minute.");
  }
}

function sendError(response, error) {
  if (error instanceof HttpError) {
    response.status(error.status).json({ error: error.code, message: error.message, ...error.extra });
    return;
  }
  console.error(error);
  if (error instanceof UpstreamError || error.name === "TimeoutError") {
    response.status(502).json({ error: "upstream", message: "The server could not reach its database." });
    return;
  }
  response.status(500).json({ error: "server", message: "Something went wrong on the server." });
}

// Wraps a handler with the checks. The handler returns the reply to send.
export function endpoint(method, handler, { mostBytes = SMALL_BODY_BYTES } = {}) {
  return async function handle(request, response) {
    if (method !== "GET") {
      response.setHeader("Cache-Control", "no-store");
    }
    try {
      if (request.method !== method) {
        response.setHeader("Allow", method);
        throw new HttpError(405, "methodNotAllowed", `Use ${method}.`);
      }
      if (!isSameOrigin(request)) {
        throw new HttpError(403, "forbidden", "That request came from another site.");
      }
      if (!isConfigured()) {
        throw new HttpError(503, "notConfigured", "The server is not set up yet.");
      }
      let body = {};
      if (method !== "GET") {
        body = readBody(request, mostBytes);
      }
      const reply = await handler({ request, response, body });
      response.status(200).json(reply);
    } catch (error) {
      sendError(response, error);
    }
  };
}
