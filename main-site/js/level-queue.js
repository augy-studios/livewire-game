// Solved levels on their way to the server, kept in this browser until they
// arrive, so a dropped connection loses nothing.
//
// Levels go in the order they were solved, because the server counts them in
// order. A level played offline goes too. It is not ranked, but it keeps the
// count whole, so the next level played online can be.

import { apiClient } from "./api-client.js";
import { readJson, writeJson } from "./storage.js";

const QUEUE_KEY = "uwuneon.waitingLevels";
const LONGEST_QUEUE = 200;

// What became of each level sent since the page was opened, by play id:
// { answer } from the server, or { refusal: message }.
const outcomes = new Map();
let sendingPromise = null;

function readQueue() {
  const queue = readJson(QUEUE_KEY, []);
  if (!Array.isArray(queue)) {
    return [];
  }
  return queue;
}

export function countWaitingLevels() {
  return readQueue().length;
}

export function isLevelWaiting(playId) {
  return readQueue().some((play) => play.playId === playId);
}

export function outcomeOfLevel(playId) {
  if (outcomes.has(playId)) {
    return outcomes.get(playId);
  }
  return null;
}

function setOutcome(playId, outcome) {
  outcomes.set(playId, outcome);
  document.dispatchEvent(new CustomEvent("uwuneon:recorded", { detail: playId }));
}

// Adds a solved level and starts sending. `play` is what /api/play/record
// takes, without the client key.
export function queueLevel(play) {
  const queue = readQueue();
  queue.push(play);
  writeJson(QUEUE_KEY, queue.slice(-LONGEST_QUEUE));
  sendWaitingLevels();
}

// Puts a name on a level. One that cannot be sent yet keeps the name with it
// until it can.
export async function nameLevel(playId, name) {
  await sendWaitingLevels();
  const queue = readQueue();
  const waitingPlay = queue.find((play) => play.playId === playId);
  if (waitingPlay !== undefined) {
    waitingPlay.name = name;
    writeJson(QUEUE_KEY, queue);
    return;
  }
  const standing = await apiClient.addToLeaderboard(playId, name);
  setOutcome(playId, { answer: { isRanked: true, ...standing } });
}

// Sends everything waiting, one at a time. Returns whether all of it went.
// Calls made while it is sending share the same round.
export function sendWaitingLevels() {
  if (sendingPromise === null) {
    sendingPromise = sendAll().finally(() => {
      sendingPromise = null;
    });
  }
  return sendingPromise;
}

async function sendAll() {
  let queue = readQueue();
  while (queue.length > 0) {
    const play = queue[0];
    const isSettled = await sendOne(play);
    if (!isSettled) {
      return false;
    }
    queue = readQueue().filter((waitingPlay) => waitingPlay.playId !== play.playId);
    writeJson(QUEUE_KEY, queue);
    document.dispatchEvent(new CustomEvent("uwuneon:recorded", { detail: play.playId }));
  }
  return true;
}

// Codes that mean the server no longer has the start of a level. The level
// can still count as an unranked one.
const LOST_RUN_CODES = ["expired", "runNotFound", "runUsed", "mismatch"];
// Codes that mean the name was refused, and nothing was recorded.
const NAME_ERROR_CODES = ["emptyName", "badName", "rudeName"];

// Sends one level. Returns false if it should wait and be tried again.
async function sendOne(play) {
  try {
    const answer = await apiClient.recordPlay(play);
    setOutcome(play.playId, { answer });
    return true;
  } catch (error) {
    if (error.canRetry) {
      return false;
    }
    if (play.runId !== null && LOST_RUN_CODES.includes(error.code)) {
      return sendOne({ ...play, runId: null, name: undefined });
    }
    if (NAME_ERROR_CODES.includes(error.code) && play.name !== undefined) {
      const isSettled = await sendOne({ ...play, name: undefined });
      const outcome = outcomeOfLevel(play.playId);
      if (isSettled && outcome.answer !== undefined) {
        outcome.answer.nameRefused = error.message;
      }
      return isSettled;
    }
    setOutcome(play.playId, { refusal: error.message });
    return true;
  }
}

export function initLevelQueue() {
  window.addEventListener("online", sendWaitingLevels);
  sendWaitingLevels();
}
