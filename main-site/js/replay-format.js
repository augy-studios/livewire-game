// The replay format, shared by the API that stores replays and the page that
// plays them. A replay is what happened, never what it scored: every score is
// worked out again from the logs by rules.js.
//
// {
//   version: 1,
//   kind: "solo" or "race",
//   timeLimitSeconds: 0, 30, 60 or 120,
//   players: ["Augy", "Ben"],
//   rounds: [{ seed: "M12-BXK4-M9TR", logs: [log for each player] }],
//   startedAt: an ISO time, or null
// }
//
// Online, a replay is stored by the API and shared as the short /r/<id>.
// Offline, the whole game travels in a longer link instead.

import { ENTRY_LENGTHS, MOST_LOG_ENTRIES, PICK_UP, REACH, TAKE_OFF, isTimeLimit } from "./rules.js";
import { parseSeed } from "./seed.js";

export const REPLAY_VERSION = 1;
export const MOST_PLAYERS = 8;
export const MOST_ROUNDS = 10;
export const LONGEST_NAME = 20;
const LARGEST_PLACE = 127; // no board has this many dots

// Removes control characters, tidies spaces, and cuts the text to length.
export function cleanText(value, longest) {
  if (typeof value !== "string") {
    return "";
  }
  const tidied = value.normalize("NFKC").replace(/\p{C}/gu, "").replace(/\s+/gu, " ").trim();
  return Array.from(tidied).slice(0, longest).join("").trim();
}

// A log checked for shape, or null. Whether its moves are legal is for
// rules.js when it plays them.
export function cleanLog(log) {
  if (!Array.isArray(log) || log.length > MOST_LOG_ENTRIES) {
    return null;
  }
  const cleaned = [];
  let previousTime = 0;
  for (const entry of log) {
    if (!Array.isArray(entry) || ENTRY_LENGTHS[entry[1]] !== entry.length) {
      return null;
    }
    const isAllWhole = entry.every((value) => Number.isInteger(value) && value >= 0);
    const places = entry.slice(2);
    if (!isAllWhole || entry[0] < previousTime || places.some((place) => place > LARGEST_PLACE)) {
      return null;
    }
    previousTime = entry[0];
    cleaned.push(entry.slice());
  }
  return cleaned;
}

// A replay from anywhere (a link, the API, a race's host) made safe to use,
// or null if it is not one.
export function cleanReplay(value) {
  if (value === null || typeof value !== "object" || value.version !== REPLAY_VERSION) {
    return null;
  }
  const isKnownKind = value.kind === "solo" || value.kind === "race";
  if (!isKnownKind || !isTimeLimit(value.timeLimitSeconds)) {
    return null;
  }
  const hasPlayers = Array.isArray(value.players) && value.players.length >= 1 && value.players.length <= MOST_PLAYERS;
  const hasRounds = Array.isArray(value.rounds) && value.rounds.length >= 1 && value.rounds.length <= MOST_ROUNDS;
  if (!hasPlayers || !hasRounds) {
    return null;
  }
  if (value.kind === "solo" && (value.players.length !== 1 || value.rounds.length !== 1)) {
    return null;
  }

  const players = value.players.map((name, index) => {
    const cleanedName = cleanText(name, LONGEST_NAME);
    if (cleanedName === "") {
      return `Player ${index + 1}`;
    }
    return cleanedName;
  });

  const rounds = [];
  for (const round of value.rounds) {
    if (round === null || typeof round !== "object") {
      return null;
    }
    const seed = parseSeed(round.seed);
    if (seed === null || !Array.isArray(round.logs) || round.logs.length !== players.length) {
      return null;
    }
    const logs = round.logs.map(cleanLog);
    if (logs.includes(null)) {
      return null;
    }
    rounds.push({ seed: seed.text, logs });
  }

  let startedAt = null;
  if (typeof value.startedAt === "string" && !Number.isNaN(Date.parse(value.startedAt))) {
    startedAt = new Date(value.startedAt).toISOString();
  }
  return { version: REPLAY_VERSION, kind: value.kind, timeLimitSeconds: value.timeLimitSeconds, players, rounds, startedAt };
}

/* ---- packing a log into a link ----
   Each entry is a byte for what happened (with the pair, if it has one), a
   byte for the dot, if it has one, and the milliseconds since the entry
   before. The milliseconds are split into groups of seven bits, and the top
   bit of a byte says whether another group follows. */

const KIND_STEP = 16; // the kind is the low part of the first byte

function bytesToText(bytes) {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function textToBytes(text) {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) {
    return null;
  }
  try {
    const binary = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
    return Uint8Array.from(binary, (character) => character.charCodeAt(0));
  } catch {
    return null;
  }
}

export function packLog(log) {
  const bytes = [];
  let previousTime = 0;
  for (const [time, kind, firstValue, secondValue] of log) {
    if (kind === PICK_UP || kind === TAKE_OFF) {
      bytes.push(kind + KIND_STEP * firstValue, secondValue);
    } else if (kind === REACH) {
      bytes.push(kind, firstValue);
    } else {
      bytes.push(kind);
    }

    let remaining = time - previousTime;
    previousTime = time;
    while (remaining >= 128) {
      bytes.push((remaining % 128) + 128);
      remaining = Math.floor(remaining / 128);
    }
    bytes.push(remaining);
  }
  return bytesToText(bytes);
}

// The log a packed text stands for, or null if it is damaged.
export function unpackLog(text) {
  const bytes = textToBytes(text);
  if (bytes === null) {
    return null;
  }
  const log = [];
  let time = 0;
  let position = 0;

  while (position < bytes.length) {
    const kind = bytes[position] % KIND_STEP;
    const pairIndex = Math.floor(bytes[position] / KIND_STEP);
    position++;
    if (ENTRY_LENGTHS[kind] === undefined) {
      return null;
    }

    const values = [];
    if (kind === PICK_UP || kind === TAKE_OFF) {
      values.push(pairIndex);
    }
    if (kind === PICK_UP || kind === TAKE_OFF || kind === REACH) {
      values.push(bytes[position]);
      position++;
    }

    let groupSize = 1;
    let isLastGroup = false;
    while (!isLastGroup) {
      if (position >= bytes.length || groupSize > 2 ** 35) {
        return null;
      }
      const byte = bytes[position];
      position++;
      time += (byte % 128) * groupSize;
      groupSize *= 128;
      isLastGroup = byte < 128;
    }
    log.push([time, kind, ...values]);
  }
  return log;
}

/* ---- links ---- */

export function shortReplayLink(origin, replayId) {
  return `${origin}/r/${replayId}`;
}

// A link that holds the whole game, for when the API cannot be reached.
export function longReplayLink(origin, replay) {
  const packedRounds = replay.rounds.map((round) => round.logs.map(packLog).join("."));
  const parameters = new URLSearchParams({
    watch: packedRounds.join("~"),
    seeds: replay.rounds.map((round) => round.seed).join("~"),
    kind: replay.kind,
    limit: String(replay.timeLimitSeconds),
    names: replay.players.map((name) => name.replace(/~/g, " ")).join("~"),
  });
  return `${origin}/?${parameters}`;
}

// Reads a long link's parameters. Returns null if this is not a replay link,
// { isDamaged: true } if it is a broken one, or { isDamaged: false, replay }.
export function readLongReplayLink(parameters) {
  if (!parameters.has("watch") || !parameters.has("seeds")) {
    return null;
  }
  const seeds = parameters.get("seeds").split("~");
  const packedRounds = parameters.get("watch").split("~");
  const rounds = seeds.map((seed, index) => {
    let packedLogs = "";
    if (index < packedRounds.length) {
      packedLogs = packedRounds[index];
    }
    return { seed, logs: packedLogs.split(".").map(unpackLog) };
  });

  let names = ["Player"];
  if (parameters.has("names")) {
    names = parameters.get("names").split("~");
  }
  const replay = cleanReplay({
    version: REPLAY_VERSION,
    kind: parameters.get("kind"),
    timeLimitSeconds: Number(parameters.get("limit")),
    players: names,
    rounds,
    startedAt: null,
  });
  if (replay === null) {
    return { isDamaged: true };
  }
  return { isDamaged: false, replay };
}
