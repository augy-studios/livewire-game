// Calls to the API. The game itself runs in the page. Only ranked levels,
// the leaderboard and short replay links need a connection.

import { readText, writeText } from "./storage.js";

const CLIENT_KEY_NAME = "uwuneon.clientKey";
const USUAL_TIMEOUT = 15000;
// Short, so a slow connection falls back to an unranked level instead of
// keeping somebody waiting at the play button.
const START_TIMEOUT = 5000;

// An error with a message that can be shown to the player as it is.
export class ApiError extends Error {
  constructor(status, code, message, details = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }

  // Whether trying again later could work.
  get canRetry() {
    return this.status === 0 || this.status === 429 || this.status >= 500;
  }
}

// A random key that ties this browser's requests to its own levels. It says
// nothing about the player, and is never shown.
export function getClientKey() {
  const savedKey = readText(CLIENT_KEY_NAME);
  if (savedKey !== null && /^[a-f0-9]{48}$/.test(savedKey)) {
    return savedKey;
  }
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  const newKey = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  writeText(CLIENT_KEY_NAME, newKey);
  return newKey;
}

async function readAnswer(response) {
  try {
    return await response.json();
  } catch {
    // An error page from the host instead of an answer from the API.
    return {};
  }
}

async function sendRequest(method, path, body = null, timeout = USUAL_TIMEOUT) {
  const requestOptions = { method, signal: AbortSignal.timeout(timeout) };
  if (body !== null) {
    requestOptions.headers = { "Content-Type": "application/json" };
    requestOptions.body = JSON.stringify(body);
  }

  let response;
  try {
    response = await fetch(path, requestOptions);
  } catch {
    throw new ApiError(0, "offline", "This needs a connection.");
  }
  const answer = await readAnswer(response);
  if (!response.ok) {
    let code = "server";
    let message = "That did not go through. Try again in a moment.";
    if (typeof answer.error === "string") {
      code = answer.error;
    }
    if (typeof answer.message === "string") {
      message = answer.message;
    }
    throw new ApiError(response.status, code, message, answer);
  }
  return answer;
}

export const apiClient = {
  startRun(difficulty, level, timeLimitSeconds) {
    // An older version of this page does not say this, and is dealt a puzzle
    // it can draw.
    const body = { clientKey: getClientKey(), difficulty, level, timeLimitSeconds, knowsNewNodes: true };
    return sendRequest("POST", "/api/run/start", body, START_TIMEOUT);
  },

  recordPlay(play) {
    return sendRequest("POST", "/api/play/record", { clientKey: getClientKey(), ...play });
  },

  addToLeaderboard(playId, name) {
    return sendRequest("POST", "/api/leaderboard/submit", { clientKey: getClientKey(), playId, name });
  },

  checkName(name) {
    return sendRequest("POST", "/api/leaderboard/name", { name });
  },

  readLeaderboard(board, difficulty) {
    const query = new URLSearchParams({ board, difficulty });
    return sendRequest("GET", `/api/leaderboard?${query}`);
  },

  storeReplay(replay, playId) {
    const body = { replay };
    if (playId !== null) {
      body.playId = playId;
      body.clientKey = getClientKey();
    }
    return sendRequest("POST", "/api/replay/create", body);
  },

  readReplay(replayId) {
    return sendRequest("GET", `/api/replay?${new URLSearchParams({ id: replayId })}`);
  },
};
