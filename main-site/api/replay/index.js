// GET /api/replay?id=<id> -> { replay, isVerified }
// A stored replay. It never changes, so the edge keeps it for a day.

import { HttpError, endpoint } from "../_lib/http.js";
import { callDatabase } from "../_lib/supabase.js";

export default endpoint("GET", async ({ request, response }) => {
  const { id } = request.query;
  if (typeof id !== "string" || !/^[A-Za-z0-9]{8}$/.test(id)) {
    throw new HttpError(400, "badId", "That replay link is not right.");
  }
  const rows = await callDatabase(`uwuneon_replays?select=body,is_verified&id=eq.${id}&limit=1`);
  if (rows.length === 0) {
    throw new HttpError(404, "replayNotFound", "There is no replay at that link.");
  }
  response.setHeader("Cache-Control", "public, max-age=3600, s-maxage=86400, immutable");
  return { replay: rows[0].body, isVerified: rows[0].is_verified };
});
