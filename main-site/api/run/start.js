// POST /api/run/start  { clientKey, difficulty, level, timeLimitSeconds, knowsNewNodes }
//   -> { runId, seed, expiresInMilliseconds }
// Deals a ranked level: the server picks the seed and starts the clock. Only
// the next level of this browser's chain can be dealt.

import { randomInt } from "node:crypto";
import { HttpError, endpoint, limitRate, readClientKey } from "../_lib/http.js";
import { highestLevel, levelRefusal } from "../_lib/plays.js";
import { callDatabase, callFunction } from "../_lib/supabase.js";
import { RUN_LIFETIME_MILLISECONDS, isDifficulty, isLevel, isTimeLimit } from "../../js/rules.js";
import { createSeed } from "../../js/seed.js";

const PRUNE_ONE_IN = 50;

// Now and then, clears out old runs. A failure here must not spoil the deal.
async function pruneSometimes() {
  if (randomInt(PRUNE_ONE_IN) !== 0) {
    return;
  }
  try {
    await callFunction("uwuneon_prune", {});
  } catch (error) {
    console.warn("prune failed:", error.message);
  }
}

export default endpoint("POST", async ({ request, body }) => {
  const clientKey = readClientKey(body.clientKey);
  const { difficulty, level, timeLimitSeconds } = body;
  if (!isDifficulty(difficulty)) {
    throw new HttpError(400, "badDifficulty", "Difficulty is easy, medium or hard.");
  }
  if (!isLevel(level)) {
    throw new HttpError(400, "badLevel", "That is not a level number.");
  }
  if (!isTimeLimit(timeLimitSeconds)) {
    throw new HttpError(400, "badTimeLimit", "That is not a time limit.");
  }
  await limitRate(request, "runStart", 60, 60);

  const highest = await highestLevel(clientKey, difficulty);
  if (level <= highest) {
    throw levelRefusal("levelDone", highest + 1);
  }
  if (level > highest + 1) {
    throw levelRefusal("levelAhead", highest + 1);
  }

  // A page from before directional symbols and counter locks cannot play them.
  const canHaveNewNodes = body.knowsNewNodes === true;
  const seed = createSeed(difficulty, level, () => randomInt(256), canHaveNewNodes);
  const rows = await callDatabase("uwuneon_runs", {
    method: "POST",
    prefer: "return=representation",
    body: {
      client_key: clientKey,
      difficulty,
      level,
      seed: seed.text,
      time_limit_seconds: timeLimitSeconds,
    },
  });
  await pruneSometimes();

  return { runId: rows[0].id, seed: seed.text, expiresInMilliseconds: RUN_LIFETIME_MILLISECONDS };
});
