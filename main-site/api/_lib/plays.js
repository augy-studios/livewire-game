// Database work shared by more than one endpoint: how far a browser's chain
// of levels has got, and putting a recorded level under a name.

import { HttpError } from "./http.js";
import { callDatabase, callFunction } from "./supabase.js";

// The highest level this browser has finished in a difficulty, or 0.
export async function highestLevel(clientKey, difficulty) {
  const rows = await callDatabase(
    `uwuneon_plays?select=level&client_key=eq.${clientKey}&difficulty=eq.${difficulty}&order=level.desc&limit=1`
  );
  if (rows.length === 0) {
    return 0;
  }
  return rows[0].level;
}

// The refusal for a level that is not the next one in the chain.
export function levelRefusal(code, nextLevel) {
  if (code === "levelDone") {
    return new HttpError(409, "levelDone", "This browser has already finished that level.", { nextLevel });
  }
  return new HttpError(409, "levelAhead", "Finish the levels before that one first.", { nextLevel });
}

function standingFromRow(row) {
  return {
    name: row.name,
    score: row.score,
    bestScore: row.best_score,
    bestRank: row.best_rank,
    totalScore: row.total_score,
    levelCount: row.level_count,
    totalRank: row.total_rank,
    topLevel: row.top_level,
    topLevelRank: row.top_level_rank,
  };
}

// Names a recorded level and returns the name's standing. With `isRetry`, a
// level already named is not an error: the first reply was lost on the way.
export async function namePlay({ playId, clientKey, name, isRetry = false }) {
  const rows = await callFunction("uwuneon_name", { p_id: playId, p_client_key: clientKey, p_name: name });
  const row = rows[0];
  if (row.status === "ok" || (row.status === "alreadyNamed" && isRetry)) {
    return standingFromRow(row);
  }
  if (row.status === "alreadyNamed") {
    throw new HttpError(409, "alreadyNamed", `That level is already on the leaderboard as ${row.name}.`);
  }
  if (row.status === "unranked") {
    throw new HttpError(409, "unranked", "A level played offline does not go on the leaderboard.");
  }
  if (row.status === "overlap") {
    throw new HttpError(409, "overlap", "That level was played at the same time as another under this name.");
  }
  throw new HttpError(404, "playNotFound", "That level has not been recorded from this browser.");
}
