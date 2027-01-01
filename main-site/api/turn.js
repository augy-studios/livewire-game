// POST /api/turn with {} answers { iceServers, ttl }: short-lived Cloudflare
// relay passwords for a guest whose direct path failed. Only `iceServers`
// leaves this function. The Cloudflare API token never does.
//
// Answers pages on the same site, plus any origin listed in
// TURN_ALLOWED_ORIGINS. That check stops other websites, not scripts: the
// Vercel Firewall rate limit on this path is the real guard. When this
// fails, the page carries on with direct connections only.
//
// See docs/CFTURN-p2p-spec.md.

const LIFETIME_SECONDS = 4 * 60 * 60; // longer than the longest session
const UPSTREAM_TIMEOUT_MILLISECONDS = 8000;

function cloudflareUrl(keyId) {
  return `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(keyId)}/credentials/generate-ice-servers`;
}

// The other sites allowed to ask, from the environment.
function extraOrigins() {
  const listed = process.env.TURN_ALLOWED_ORIGINS || "";
  return listed
    .split(",")
    .map((origin) => origin.trim())
    .filter((origin) => origin !== "");
}

function hostOfOrigin(origin) {
  try {
    return new URL(origin).host;
  } catch {
    return "";
  }
}

// Same site always, other origins only if listed.
function checkOrigin(request) {
  const origin = request.headers.origin || "";
  const host = request.headers["x-forwarded-host"] || request.headers.host || "";
  if (host !== "" && hostOfOrigin(origin) === host) {
    return { isAllowed: true, isOtherSite: false, origin };
  }
  if (origin !== "" && extraOrigins().includes(origin)) {
    return { isAllowed: true, isOtherSite: true, origin };
  }
  return { isAllowed: false, isOtherSite: true, origin };
}

// Asks Cloudflare for passwords. Returns the server list, or null.
async function fetchIceServers(keyId, apiToken) {
  try {
    const answer = await fetch(cloudflareUrl(keyId), {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ ttl: LIFETIME_SECONDS }),
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MILLISECONDS),
    });
    if (!answer.ok) {
      return null;
    }
    const data = await answer.json();
    if (!Array.isArray(data.iceServers)) {
      return [];
    }
    return data.iceServers;
  } catch {
    return null;
  }
}

export default async function handler(request, response) {
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("Vary", "Origin");

  const check = checkOrigin(request);
  if (!check.isAllowed) {
    return response.status(403).json({ error: "forbidden" });
  }

  // Cross-site headers are only for the listed origins.
  if (check.isOtherSite) {
    response.setHeader("Access-Control-Allow-Origin", check.origin);
    if (request.method === "OPTIONS") {
      response.setHeader("Access-Control-Allow-Methods", "POST");
      response.setHeader("Access-Control-Allow-Headers", "Content-Type");
      response.setHeader("Access-Control-Max-Age", "86400");
      return response.status(204).end();
    }
  }
  if (request.method !== "POST") {
    response.setHeader("Allow", "POST");
    return response.status(405).json({ error: "method" });
  }

  const { CF_TURN_KEY_ID, CF_TURN_API_TOKEN, TURN_DISABLED } = process.env;
  if (TURN_DISABLED || !CF_TURN_KEY_ID || !CF_TURN_API_TOKEN) {
    return response.status(503).json({ error: "unavailable" });
  }

  const iceServers = await fetchIceServers(CF_TURN_KEY_ID, CF_TURN_API_TOKEN);
  if (iceServers === null) {
    return response.status(502).json({ error: "upstream" });
  }
  return response.status(200).json({ iceServers, ttl: LIFETIME_SECONDS });
}
