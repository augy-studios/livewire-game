// Talks to Supabase's REST interface. Server only: SUPABASE_SERVICE_KEY gets
// past row level security and must never reach a browser.

const TIMEOUT_MILLISECONDS = 8000;

// The database said no, or did not answer properly.
export class UpstreamError extends Error {
  constructor(status, text) {
    super(`supabase ${status}: ${text.slice(0, 200)}`);
    this.name = "UpstreamError";
    this.status = status;
  }
}

export function isConfigured() {
  return Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_KEY);
}

// One request to /rest/v1/. Returns the parsed reply, or null if it is empty.
export async function callDatabase(path, { method = "GET", body, prefer } = {}) {
  const serviceKey = process.env.SUPABASE_SERVICE_KEY;
  const headers = {
    apikey: serviceKey,
    Authorization: `Bearer ${serviceKey}`,
    "Content-Type": "application/json",
  };
  if (prefer !== undefined) {
    headers.Prefer = prefer;
  }
  const request = { method, headers, signal: AbortSignal.timeout(TIMEOUT_MILLISECONDS) };
  if (body !== undefined) {
    request.body = JSON.stringify(body);
  }

  const response = await fetch(`${process.env.SUPABASE_URL}/rest/v1/${path}`, request);
  const text = await response.text();
  if (!response.ok) {
    throw new UpstreamError(response.status, text);
  }
  if (text === "") {
    return null;
  }
  return JSON.parse(text);
}

// Calls one of the database functions.
export function callFunction(functionName, functionArguments) {
  return callDatabase(`rpc/${functionName}`, { method: "POST", body: functionArguments });
}
