// POST /api/replay/create  { replay, playId?, clientKey? } -> { id }
// Stores a replay (js/replay-format.js) for the short link /r/<id>.
//
// A solo replay with the same seed, log and time limit as a level this
// browser recorded is marked verified, and has one id however often it is
// asked for. Anything else is stored as sent, unverified.

import { randomInt } from "node:crypto";
import { HttpError, endpoint, limitRate, readClientKey, readUuid } from "../_lib/http.js";
import { cleanName } from "../_lib/names.js";
import { UpstreamError, callDatabase } from "../_lib/supabase.js";
import { cleanReplay } from "../../js/replay-format.js";

const ID_ALPHABET = "23456789abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ";
const ID_LENGTH = 8;
const MOST_REPLAY_BYTES = 256 * 1024;
const MOST_BODY_BYTES = MOST_REPLAY_BYTES + 4 * 1024;
const STORE_ATTEMPTS = 3;

function createReplayId() {
  let id = "";
  while (id.length < ID_LENGTH) {
    id += ID_ALPHABET[randomInt(ID_ALPHABET.length)];
  }
  return id;
}

// A player's name if the word filter allows it, or "Player 1" and so on.
function safeName(name, index) {
  try {
    return cleanName(name);
  } catch (error) {
    if (error instanceof HttpError) {
      return `Player ${index + 1}`;
    }
    throw error;
  }
}

// Whether the replay is exactly a level this browser recorded.
async function matchesPlay(replay, playId, clientKey) {
  const rows = await callDatabase(
    `uwuneon_plays?select=seed,log,time_limit_seconds&id=eq.${playId}&client_key=eq.${clientKey}&limit=1`
  );
  if (rows.length === 0) {
    return false;
  }
  const play = rows[0];
  const round = replay.rounds[0];
  return (
    play.seed === round.seed &&
    play.time_limit_seconds === replay.timeLimitSeconds &&
    JSON.stringify(play.log) === JSON.stringify(round.logs[0])
  );
}

async function replayIdForPlay(playId) {
  const rows = await callDatabase(`uwuneon_replays?select=id&play_id=eq.${playId}&limit=1`);
  if (rows.length === 0) {
    return null;
  }
  return rows[0].id;
}

// Saves a replay under a new id. A clash of ids, or the same level stored by
// another request just now, comes back as a 409 and is dealt with.
async function storeReplay(replay, playId) {
  for (let attempt = 0; attempt < STORE_ATTEMPTS; attempt++) {
    const id = createReplayId();
    try {
      await callDatabase("uwuneon_replays", {
        method: "POST",
        body: { id, is_verified: playId !== null, play_id: playId, body: replay },
      });
      return id;
    } catch (error) {
      if (!(error instanceof UpstreamError) || error.status !== 409) {
        throw error;
      }
      if (playId !== null) {
        const storedId = await replayIdForPlay(playId);
        if (storedId !== null) {
          return storedId;
        }
      }
    }
  }
  throw new HttpError(503, "busy", "Could not store the replay. Try again.");
}

async function handleCreate({ request, body }) {
  const replay = cleanReplay(body.replay);
  if (replay === null) {
    throw new HttpError(400, "badReplay", "That is not a replay.");
  }
  replay.players = replay.players.map(safeName);
  if (Buffer.byteLength(JSON.stringify(replay)) > MOST_REPLAY_BYTES) {
    throw new HttpError(413, "tooBig", "That game is too long to store. Share the long link instead.");
  }
  await limitRate(request, "replayCreate", 20, 60);

  let verifiedPlayId = null;
  if (body.playId !== undefined && body.playId !== null && replay.kind === "solo") {
    const playId = readUuid(body.playId, "badPlayId");
    const clientKey = readClientKey(body.clientKey);
    if (await matchesPlay(replay, playId, clientKey)) {
      const storedId = await replayIdForPlay(playId);
      if (storedId !== null) {
        return { id: storedId };
      }
      verifiedPlayId = playId;
    }
  }

  return { id: await storeReplay(replay, verifiedPlayId) };
}

export default endpoint("POST", handleCreate, { mostBytes: MOST_BODY_BYTES });
