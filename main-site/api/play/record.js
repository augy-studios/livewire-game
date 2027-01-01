// POST /api/play/record
//   { clientKey, playId, runId or null, seed, log, durationMilliseconds,
//     timeLimitSeconds, name? }
//   -> { playId, score, isRanked, ...standing if named, nameRefused?, message? }
//
// Takes a solved level. The server plays the log back with js/rules.js and
// works out the score itself. With a runId the level was dealt by the server
// and is ranked. Without one it was played offline: it only fills the chain.
//
// A rude or broken name fails the whole request before anything is recorded,
// so the level can be sent again without it.

import { HttpError, endpoint, limitRate, readClientKey, readUuid } from "../_lib/http.js";
import { cleanName } from "../_lib/names.js";
import { levelRefusal, highestLevel, namePlay } from "../_lib/plays.js";
import { callDatabase, callFunction } from "../_lib/supabase.js";
import { cleanLog } from "../../js/replay-format.js";
import { RUN_LIFETIME_MILLISECONDS, checkFinishedLevel, isTimeLimit } from "../../js/rules.js";
import { parseSeed } from "../../js/seed.js";

const MOST_BODY_BYTES = 200 * 1024;
const LONGEST_DURATION = 2147483647; // the largest number the database keeps

const REFUSALS = {
  notYours: [409, "That level belongs to another browser."],
  runNotFound: [404, "That level is not one this browser started."],
  runUsed: [409, "That level has already been recorded."],
  expired: [410, "That level was started too long ago."],
  mismatch: [409, "That level is not the one the server dealt."],
  implausible: [422, "That level's moves do not add up, so it was not recorded."],
};

function refuse(code) {
  const [status, message] = REFUSALS[code];
  return new HttpError(status, code, message);
}

// A level already sent, or null.
async function findPlay(playId) {
  const rows = await callDatabase(`uwuneon_plays?select=client_key,score,is_ranked&id=eq.${playId}&limit=1`);
  if (rows.length === 0) {
    return null;
  }
  return rows[0];
}

// The milliseconds since the server dealt this run, after checking that the
// run is this browser's and matches what was played. Whether the run is used
// up is left to uwuneon_record, which spots a resend first.
async function elapsedSinceStart({ runId, clientKey, seed, timeLimitSeconds }) {
  const rows = await callDatabase(
    `uwuneon_runs?select=seed,time_limit_seconds,created_at&id=eq.${runId}&client_key=eq.${clientKey}&limit=1`
  );
  if (rows.length === 0) {
    throw refuse("runNotFound");
  }
  const run = rows[0];
  if (run.seed !== seed.text || run.time_limit_seconds !== timeLimitSeconds) {
    throw refuse("mismatch");
  }
  const elapsed = Date.now() - Date.parse(run.created_at);
  if (elapsed > RUN_LIFETIME_MILLISECONDS) {
    throw refuse("expired");
  }
  return elapsed;
}

// Checks a new level against the rules and stores it. Returns { score, isRanked }.
async function recordPlay({ body, playId, clientKey, runId }) {
  const seed = parseSeed(body.seed);
  if (seed === null) {
    throw new HttpError(400, "badSeed", "That is not a seed.");
  }
  const { timeLimitSeconds, durationMilliseconds } = body;
  if (!isTimeLimit(timeLimitSeconds)) {
    throw new HttpError(400, "badTimeLimit", "That is not a time limit.");
  }
  const isWholeDuration = Number.isInteger(durationMilliseconds);
  if (!isWholeDuration || durationMilliseconds < 0 || durationMilliseconds > LONGEST_DURATION) {
    throw new HttpError(400, "badDuration", "That is not a duration.");
  }

  // An offline level has no server clock to be held to.
  let elapsed = Infinity;
  if (runId !== null) {
    elapsed = await elapsedSinceStart({ runId, clientKey, seed, timeLimitSeconds });
  }

  let reason = "badLog";
  let check = null;
  const log = cleanLog(body.log);
  if (log !== null) {
    check = checkFinishedLevel({ seed, timeLimitSeconds }, log, durationMilliseconds, elapsed);
    reason = check.reason;
  }
  if (reason !== null) {
    // The reason stays here: telling the sender would help them try again.
    console.warn(`implausible play ${playId}: ${reason}`);
    throw refuse("implausible");
  }

  const rows = await callFunction("uwuneon_record", {
    p_id: playId,
    p_client_key: clientKey,
    p_difficulty: seed.difficulty,
    p_level: seed.level,
    p_seed: seed.text,
    p_time_limit_seconds: timeLimitSeconds,
    p_run_id: runId,
    p_score: check.result.score,
    p_duration_milliseconds: durationMilliseconds,
    p_log: log,
    p_lifetime_milliseconds: RUN_LIFETIME_MILLISECONDS,
  });
  const row = rows[0];
  if (row.status === "levelDone" || row.status === "levelAhead") {
    const highest = await highestLevel(clientKey, seed.difficulty);
    throw levelRefusal(row.status, highest + 1);
  }
  if (row.status !== "ok" && row.status !== "duplicate") {
    throw refuse(row.status);
  }
  return { score: row.score, isRanked: row.is_ranked };
}

async function handleRecord({ request, body }) {
  const clientKey = readClientKey(body.clientKey);
  const playId = readUuid(body.playId, "badPlayId");
  let runId = null;
  if (body.runId !== null && body.runId !== undefined) {
    runId = readUuid(body.runId, "badRunId");
  }
  let name = null;
  if (body.name !== null && body.name !== undefined && body.name !== "") {
    name = cleanName(body.name);
  }
  await limitRate(request, "playRecord", 120, 60);

  // Sent twice: the first result stands.
  const existing = await findPlay(playId);
  let recorded;
  if (existing === null) {
    recorded = await recordPlay({ body, playId, clientKey, runId });
  } else if (existing.client_key === clientKey) {
    recorded = { score: existing.score, isRanked: existing.is_ranked };
  } else {
    throw refuse("notYours");
  }

  const reply = { playId, score: recorded.score, isRanked: recorded.isRanked };
  if (name === null) {
    return reply;
  }
  try {
    const standing = await namePlay({ playId, clientKey, name, isRetry: existing !== null });
    return { ...reply, ...standing };
  } catch (error) {
    // The level is recorded either way. Only the name did not go on.
    if (error instanceof HttpError) {
      return { ...reply, nameRefused: error.code, message: error.message };
    }
    throw error;
  }
}

export default endpoint("POST", handleRecord, { mostBytes: MOST_BODY_BYTES });
