// A race: up to eight players play the same seeds at the same time, each on
// their own device and board. This file is the whole of the race logic. It has
// no page code: the race screen reads session.view and listens for events.
//
// One device hosts. It alone decides what happens and sends every guest a full
// snapshot on each change and 20 times a second. Guests send what they did. A
// guest's score is never trusted: the host plays its log through rules.js and
// works the score out again.

import {
  Guest,
  Host,
  PROTOCOL_VERSION,
  STATUS_MESSAGES,
  SYSTEM_CLOCK,
  generateCode,
  isValidCode,
  normaliseCode,
} from "./peer-connection.js";
import { LONGEST_NAME, MOST_PLAYERS, MOST_ROUNDS, REPLAY_VERSION, cleanLog, cleanReplay, cleanText, packLog, unpackLog } from "./replay-format.js";
import {
  CLOCK_SLACK_MILLISECONDS,
  HIGHEST_LEVEL,
  isDifficulty,
  isLevel,
  isRaceLength,
  isTimeLimit,
  joinedCount,
  playLog,
  puzzleForSeed,
  raceTotal,
  scoreGame,
} from "./rules.js";
import { createSeed, parseSeed } from "./seed.js";

export const COUNTDOWN_MILLISECONDS = 3000;
// A limited round closes this long after its time ran out.
export const ROUND_GRACE_MILLISECONDS = 8000;
export const SNAPSHOT_MILLISECONDS = 50; // 20 a second
export const PING_MILLISECONDS = 1000;
// A guest that hears nothing for this long says so.
export const STALE_MILLISECONDS = 2000;
// Silence for this long means the other end has gone.
export const SILENT_MILLISECONDS = 6000;
export const HELLO_WAIT_MILLISECONDS = 10000;
export const REJOIN_WINDOW_MILLISECONDS = 120000;
const REJOIN_DELAYS_MILLISECONDS = [1500, 3000, 5000];

export const DEFAULT_OPTIONS = { difficulty: "easy", level: 1, timeLimitSeconds: 120, raceLength: 3 };

const PHASES = ["lobby", "countdown", "playing", "roundOver", "finished"];
const OUTCOMES = ["solved", "gaveUp", "timeUp"];
const CLIENT_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;
const LARGEST_SCORE = 10000000;
const LARGEST_TIME = 24 * 60 * 60 * 1000;
const MOST_PAIRS = 64;
const LONGEST_PACKED_LOG = 80000;

const STALE_MESSAGE = "The connection looks slow.";
const FULL_MESSAGE = "This game is full.";
const LOST_HOST_MESSAGE = "Could not reach the host. Check the code and try again.";
const GOODBYE_MESSAGES = {
  left: "Host left the game.",
  removed: "The host removed you from the game.",
  replaced: "This game was opened in another tab or window.",
  version: "The host is on a different version. Reload both devices.",
};

/* ---- checking values from another device ---- */

// A whole number held between two limits, or the fallback.
function clampWhole(value, lowest, highest, fallback = lowest) {
  if (!Number.isInteger(value)) {
    return fallback;
  }
  return Math.min(highest, Math.max(lowest, value));
}

// Keeps each option that is allowed, and the old value for the rest.
function mergeOptions(current, changes) {
  const merged = { ...current };
  if (changes === null || typeof changes !== "object") {
    return merged;
  }
  if (isDifficulty(changes.difficulty)) {
    merged.difficulty = changes.difficulty;
  }
  if (isLevel(changes.level)) {
    merged.level = changes.level;
  }
  if (isTimeLimit(changes.timeLimitSeconds)) {
    merged.timeLimitSeconds = changes.timeLimitSeconds;
  }
  if (isRaceLength(changes.raceLength)) {
    merged.raceLength = changes.raceLength;
  }
  return merged;
}

// One player from a snapshot, or null.
function cleanPlayer(player) {
  if (player === null || typeof player !== "object" || !Number.isInteger(player.id) || player.id < 1) {
    return null;
  }
  let outcome = null;
  if (OUTCOMES.includes(player.outcome)) {
    outcome = player.outcome;
  }
  let finishedInMilliseconds = null;
  if (Number.isInteger(player.finishedInMilliseconds)) {
    finishedInMilliseconds = clampWhole(player.finishedInMilliseconds, 0, LARGEST_TIME);
  }
  return {
    id: player.id,
    name: cleanText(player.name, LONGEST_NAME) || "Player",
    isHost: player.isHost === true,
    isConnected: player.isConnected === true,
    isWaiting: player.isWaiting === true,
    joinedCount: clampWhole(player.joinedCount, 0, MOST_PAIRS),
    pairCount: clampWhole(player.pairCount, 0, MOST_PAIRS),
    score: clampWhole(player.score, 0, LARGEST_SCORE),
    totalScore: clampWhole(player.totalScore, 0, LARGEST_SCORE * MOST_ROUNDS),
    outcome,
    finishedInMilliseconds,
    roundsWon: clampWhole(player.roundsWon, 0, MOST_ROUNDS),
  };
}

function cleanPlayers(players) {
  if (!Array.isArray(players) || players.length < 1 || players.length > MOST_PLAYERS) {
    return null;
  }
  const cleaned = players.map(cleanPlayer);
  if (cleaned.includes(null)) {
    return null;
  }
  const ids = new Set(cleaned.map((player) => player.id));
  if (ids.size !== cleaned.length) {
    return null;
  }
  return cleaned;
}

// A host's "state" message made safe to show, or null.
function cleanSnapshot(message) {
  const players = cleanPlayers(message.players);
  if (players === null || !PHASES.includes(message.phase) || !Array.isArray(message.standings)) {
    return null;
  }
  if (!players.some((player) => player.id === message.you)) {
    return null;
  }
  let seed = null;
  if (message.seed !== null) {
    const parsed = parseSeed(message.seed);
    if (parsed === null) {
      return null;
    }
    seed = parsed.text;
  }
  const ids = players.map((player) => player.id);
  const standings = [...new Set(message.standings)].filter((id) => ids.includes(id));
  return {
    phase: message.phase,
    options: mergeOptions(DEFAULT_OPTIONS, message.options),
    roundIndex: clampWhole(message.roundIndex, 0, MOST_ROUNDS - 1),
    seed,
    startsInMilliseconds: clampWhole(message.startsInMilliseconds, 0, COUNTDOWN_MILLISECONDS),
    players,
    standings,
  };
}

/* ---- the replay on the wire ----
   Logs are packed to text, as a whole race as lists would be very large. */

function packReplay(replay) {
  const rounds = replay.rounds.map((round) => ({ seed: round.seed, logs: round.logs.map(packLog) }));
  return { ...replay, rounds };
}

function unpackWireLog(text) {
  if (typeof text !== "string" || text.length > LONGEST_PACKED_LOG) {
    return null;
  }
  return unpackLog(text);
}

function unpackReplay(packed) {
  if (packed === null || typeof packed !== "object" || !Array.isArray(packed.rounds) || packed.rounds.length > MOST_ROUNDS) {
    return null;
  }
  const rounds = packed.rounds.map((round) => {
    if (round === null || typeof round !== "object" || !Array.isArray(round.logs) || round.logs.length > MOST_PLAYERS) {
      return null;
    }
    return { seed: round.seed, logs: round.logs.map(unpackWireLog) };
  });
  return cleanReplay({ ...packed, rounds });
}

/* ---- the view ---- */

// What the race screen draws. The same shape on the host and on a guest.
function buildView(snapshot, youId, replay) {
  const players = snapshot.players.map((player) => ({ ...player, isYou: player.id === youId }));
  return {
    phase: snapshot.phase,
    options: { ...snapshot.options },
    roundIndex: snapshot.roundIndex,
    seed: snapshot.seed,
    startsInMilliseconds: snapshot.startsInMilliseconds,
    players,
    standings: snapshot.standings.slice(),
    replay,
  };
}

function emptySnapshot() {
  return {
    phase: "lobby",
    options: { ...DEFAULT_OPTIONS },
    roundIndex: 0,
    seed: null,
    startsInMilliseconds: 0,
    players: [],
    standings: [],
  };
}

/* ---- shared by both ends ---- */

// Events: "status" { status, message, isRelayed } and "change" { view }.
class RaceSession extends EventTarget {
  constructor({ name, clientId, clock = SYSTEM_CLOCK, connectionOptions = {} }) {
    super();
    if (typeof clientId !== "string" || !CLIENT_ID_PATTERN.test(clientId)) {
      throw new Error("clientId must be 8 to 64 letters, digits, dashes or underscores");
    }
    this.name = cleanText(name, LONGEST_NAME) || "Player";
    this.clientId = clientId;
    this.clock = clock;
    this.connectionOptions = connectionOptions;
    this.view = buildView(emptySnapshot(), 0, null);
    this.viewText = JSON.stringify(this.view);
    this.status = { status: "idle", message: "", isRelayed: false };
    this.timer = null;
    this.isOver = false; // left, or turned away for good
  }

  emit(name, detail) {
    this.dispatchEvent(new CustomEvent(name, { detail }));
  }

  // Reports a status, once for each change.
  setStatus(status, message = STATUS_MESSAGES[status], isRelayed = false) {
    const last = this.status;
    if (last.status === status && last.message === message && last.isRelayed === isRelayed) {
      return;
    }
    this.status = { status, message, isRelayed };
    this.emit("status", { ...this.status });
  }

  // Replaces the view and says so, if anything in it is different.
  showSnapshot(snapshot, youId, replay) {
    const view = buildView(snapshot, youId, replay);
    const viewText = JSON.stringify({ ...view, replay: null });
    if (viewText === this.viewText && replay === this.view.replay) {
      return;
    }
    this.view = view;
    this.viewText = viewText;
    this.emit("change", { view });
  }

  // Runs tick() again and again until the timer is stopped.
  startTicking(milliseconds) {
    this.stopTicking();
    const runTick = () => {
      this.timer = this.clock.setTimeout(runTick, milliseconds);
      this.tick();
    };
    this.timer = this.clock.setTimeout(runTick, milliseconds);
  }

  stopTicking() {
    this.clock.clearTimeout(this.timer);
    this.timer = null;
  }
}

/* ---- host ---- */

// One player's place in the room.
function createSeat(id, clientId, name) {
  return {
    id,
    clientId,
    name,
    isHost: false,
    linkId: null,
    isConnected: true,
    isWaiting: false, // joined mid race, plays from the next one
    lastHeard: 0,
    replayLinkId: null, // the link the replay was last sent on
    ...freshRaceRecord(),
    ...freshRoundRecord(),
  };
}

function freshRaceRecord() {
  return { roundScores: [], roundLogs: [], totalTime: 0, roundsWon: 0 };
}

function freshRoundRecord() {
  return {
    joinedCount: 0,
    score: 0,
    outcome: null,
    isOutcomeFromLeaving: false, // undone if they come back in time
    finishedInMilliseconds: null,
    log: [],
  };
}

// Ends a seat's round with nothing: they left, ran out, or sent a bad log.
function forfeitRound(seat, outcome) {
  Object.assign(seat, freshRoundRecord());
  seat.outcome = outcome;
}

function sumOf(numbers) {
  return numbers.reduce((total, number) => total + number, 0);
}

// Whether one round result beats another: more points, then less time.
function compareRoundResults(first, second) {
  if (first.score !== second.score) {
    return second.score - first.score;
  }
  return timeForRanking(first) - timeForRanking(second);
}

function timeForRanking(seat) {
  if (seat.finishedInMilliseconds === null) {
    return LARGEST_TIME;
  }
  return seat.finishedInMilliseconds;
}

export class HostSession extends RaceSession {
  constructor({ code, HostConnection = Host, ...options }) {
    super(options);
    this.role = "host";
    this.HostConnection = HostConnection;
    if (isValidCode(code)) {
      this.code = normaliseCode(code);
    } else {
      this.code = generateCode();
    }
    this.connection = null;
    this.hasRetriedCode = false;
    this.raceOptions = { ...DEFAULT_OPTIONS };
    this.phase = "lobby";
    this.roundIndex = 0;
    this.seed = null; // the parsed seed of this round
    this.pairCount = 0;
    this.roundSeeds = []; // of the rounds that have closed
    this.roundStartsAt = 0;
    this.startedAt = null;
    this.replay = null;
    this.packedReplay = null;
    this.bannedClientIds = new Set();
    this.unseatedLinks = new Map(); // link id to when it connected
    this.nextPlayerId = 2;

    const hostSeat = createSeat(1, this.clientId, this.name);
    hostSeat.isHost = true;
    this.seats = [hostSeat];
    this.refreshView();
  }

  /* ---- starting and stopping ---- */

  async start() {
    this.isOver = false;
    this.startTicking(SNAPSHOT_MILLISECONDS);
    await this.openRoom();
  }

  // Registers the code with the broker.
  async openRoom() {
    const connection = new this.HostConnection({
      ...this.connectionOptions,
      maxGuests: MOST_PLAYERS - 1,
      clock: this.clock,
    });
    this.connection = connection;
    connection.addEventListener("status", ({ detail }) => {
      if (this.connection === connection) {
        this.onConnectionStatus(detail);
      }
    });
    connection.addEventListener("join", ({ detail }) => {
      if (this.connection === connection) {
        this.unseatedLinks.set(detail.guestId, this.clock.now());
      }
    });
    connection.addEventListener("leave", ({ detail }) => {
      if (this.connection === connection) {
        this.onLinkGone(detail.guestId);
      }
    });
    connection.addEventListener("message", ({ detail }) => {
      if (this.connection === connection) {
        this.onMessage(detail.guestId, detail.message);
      }
    });

    try {
      await connection.start(this.code);
    } catch {
      this.setStatus("error", STATUS_MESSAGES.notLoaded);
    }
  }

  onConnectionStatus(detail) {
    // Another tab holds the code, or the broker has not let go of it yet:
    // one fresh code, then give up.
    if (detail.isCodeTaken && !this.hasRetriedCode) {
      this.hasRetriedCode = true;
      const old = this.connection;
      this.connection = null;
      old.close();
      this.code = generateCode();
      this.openRoom();
      return;
    }
    if (detail.status === "waiting") {
      this.hasRetriedCode = false;
    }
    this.setStatus(detail.status, detail.message, detail.isRelayed);
  }

  // Ends the session for everyone.
  leave() {
    this.isOver = true;
    this.stopTicking();
    const connection = this.connection;
    this.connection = null;
    if (connection !== null) {
      connection.send({ type: "bye", reason: "left" });
      connection.close({ isLingering: true });
    }
    this.setStatus("idle");
  }

  /* ---- players ---- */

  seatById(id) {
    return this.seats.find((seat) => seat.id === id);
  }

  seatByLink(linkId) {
    return this.seats.find((seat) => seat.linkId === linkId);
  }

  racingSeats() {
    return this.seats.filter((seat) => !seat.isWaiting);
  }

  isRaceRunning() {
    return this.phase === "countdown" || this.phase === "playing" || this.phase === "roundOver";
  }

  // A name nobody else has, with a number added if need be.
  freeName(wanted) {
    const taken = new Set(this.seats.map((seat) => seat.name.toLowerCase()));
    let name = wanted;
    let number = 2;
    while (taken.has(name.toLowerCase())) {
      const ending = ` ${number}`;
      const start = Array.from(wanted).slice(0, LONGEST_NAME - ending.length).join("").trim();
      name = start + ending;
      number++;
    }
    return name;
  }

  // Tells a guest why, then closes their link.
  turnAway(linkId, message) {
    this.connection.send(message, linkId);
    this.connection.drop(linkId, { isFlushing: true });
  }

  onHello(linkId, message) {
    if (message.protocolVersion !== PROTOCOL_VERSION) {
      this.unseatedLinks.delete(linkId);
      this.turnAway(linkId, { type: "bye", reason: "version" });
      return;
    }
    if (typeof message.clientId !== "string" || !CLIENT_ID_PATTERN.test(message.clientId)) {
      return;
    }
    this.unseatedLinks.delete(linkId);
    if (this.bannedClientIds.has(message.clientId)) {
      this.turnAway(linkId, { type: "bye", reason: "removed" });
      return;
    }

    // The host's own seat can never be taken over.
    let seat = this.seats.find((other) => !other.isHost && other.clientId === message.clientId);
    if (seat) {
      this.returnToSeat(seat, linkId);
    } else if (this.seats.length >= MOST_PLAYERS) {
      this.turnAway(linkId, { type: "full" });
      return;
    } else {
      const name = this.freeName(cleanText(message.name, LONGEST_NAME) || "Player");
      seat = createSeat(this.nextPlayerId, message.clientId, name);
      this.nextPlayerId++;
      seat.linkId = linkId;
      seat.isWaiting = this.phase !== "lobby";
      this.seats.push(seat);
    }
    seat.lastHeard = this.clock.now();
    this.publish();
  }

  // A guest that comes back gets its seat, and may carry on with the round.
  returnToSeat(seat, linkId) {
    if (seat.linkId !== null && seat.linkId !== linkId) {
      this.connection.drop(seat.linkId);
    }
    seat.linkId = linkId;
    seat.isConnected = true;
    if (this.phase === "playing" || this.phase === "countdown") {
      if (seat.isOutcomeFromLeaving) {
        Object.assign(seat, freshRoundRecord());
      }
    }
  }

  onLinkGone(linkId) {
    this.unseatedLinks.delete(linkId);
    const seat = this.seatByLink(linkId);
    if (seat) {
      this.playerGone(seat);
    }
  }

  // Mid race a seat is kept for them. Otherwise it is freed.
  playerGone(seat) {
    seat.linkId = null;
    seat.isConnected = false;
    const isInRaceRecord = !seat.isWaiting && (this.isRaceRunning() || this.phase === "finished");
    if (!isInRaceRecord) {
      this.seats.splice(this.seats.indexOf(seat), 1);
    } else if ((this.phase === "countdown" || this.phase === "playing") && seat.outcome === null) {
      forfeitRound(seat, "gaveUp");
      seat.isOutcomeFromLeaving = true;
    }
    this.closeRoundIfDone();
    this.publish();
  }

  removePlayer(id) {
    const seat = this.seatById(id);
    if (!seat || seat.isHost) {
      return false;
    }
    this.bannedClientIds.add(seat.clientId);
    if (seat.linkId !== null && this.connection !== null) {
      this.turnAway(seat.linkId, { type: "bye", reason: "removed" });
    }
    this.seats.splice(this.seats.indexOf(seat), 1);
    this.closeRoundIfDone();
    this.publish();
    return true;
  }

  /* ---- messages from guests ---- */

  onMessage(linkId, message) {
    if (message.type === "hello") {
      this.onHello(linkId, message);
      return;
    }
    const seat = this.seatByLink(linkId);
    if (!seat) {
      return;
    }
    seat.lastHeard = this.clock.now();
    if (message.type === "progress") {
      this.takeProgress(seat, message);
    } else if (message.type === "finish") {
      this.takeFinish(seat, message);
    } else if (message.type === "bye") {
      this.connection.drop(linkId);
      this.playerGone(seat);
    }
  }

  // Whether a player may still report on this round.
  isStillPlaying(seat, seedText) {
    return this.phase === "playing" && seedText === this.seed.text && !seat.isWaiting && seat.outcome === null;
  }

  // Live numbers are only for show. The log decides the real score.
  takeProgress(seat, message) {
    if (!this.isStillPlaying(seat, message.seed)) {
      return;
    }
    seat.joinedCount = clampWhole(message.joinedCount, 0, this.pairCount, seat.joinedCount);
    seat.score = clampWhole(message.score, 0, LARGEST_SCORE, seat.score);
  }

  // The finished log of one player, checked by playing it through.
  takeFinish(seat, message) {
    if (!this.isStillPlaying(seat, message.seed)) {
      return;
    }
    const result = this.checkLog(message.log);
    if (result === null) {
      forfeitRound(seat, "gaveUp");
    } else {
      seat.log = result.log;
      seat.outcome = result.state.outcome;
      seat.joinedCount = joinedCount(result.state);
      seat.score = scoreGame(result.state).score;
      seat.finishedInMilliseconds = null;
      if (result.state.outcome === "solved") {
        seat.finishedInMilliseconds = result.state.endedAt;
      }
    }
    this.closeRoundIfDone();
    this.publish();
  }

  // Returns { log, state } for an honest finished game, or null.
  checkLog(log) {
    const cleaned = cleanLog(log);
    if (cleaned === null) {
      return null;
    }
    const setup = { seed: this.seed, timeLimitSeconds: this.raceOptions.timeLimitSeconds };
    const { state, skippedCount } = playLog(setup, cleaned);
    const elapsed = this.clock.now() - this.roundStartsAt;
    const isTooLong = state.lastTime > elapsed + CLOCK_SLACK_MILLISECONDS;
    if (skippedCount > 0 || isTooLong || state.outcome === null) {
      return null;
    }
    return { log: cleaned, state };
  }

  /* ---- the host's own game, by the same path as a guest's ---- */

  reportProgress({ joinedCount: joined, score }) {
    if (this.seed === null) {
      return;
    }
    this.takeProgress(this.seats[0], { seed: this.seed.text, joinedCount: joined, score });
    this.refreshView();
  }

  // seedText is optional: a log for an earlier round is then ignored.
  finishRound(log, seedText = null) {
    if (this.seed === null) {
      return;
    }
    let seed = seedText;
    if (seed === null) {
      seed = this.seed.text;
    }
    this.takeFinish(this.seats[0], { seed, log });
  }

  /* ---- running the race ---- */

  setOptions(changes) {
    if (this.phase !== "lobby") {
      return false;
    }
    this.raceOptions = mergeOptions(this.raceOptions, changes);
    this.publish();
    return true;
  }

  startRace() {
    const connectedCount = this.seats.filter((seat) => seat.isConnected).length;
    if (this.phase !== "lobby" || connectedCount < 2) {
      return false;
    }
    this.clearRaceRecords();
    this.startedAt = new Date(this.clock.now()).toISOString();
    this.startRound(0);
    return true;
  }

  nextRound() {
    if (this.phase !== "roundOver") {
      return false;
    }
    this.startRound(this.roundIndex + 1);
    return true;
  }

  // A new seed, and the countdown to it.
  startRound(roundIndex) {
    const level = Math.min(HIGHEST_LEVEL, this.raceOptions.level + roundIndex);
    this.roundIndex = roundIndex;
    this.seed = createSeed(this.raceOptions.difficulty, level);
    this.pairCount = puzzleForSeed(this.seed).puzzle.pairs.length;
    this.phase = "countdown";
    this.roundStartsAt = this.clock.now() + COUNTDOWN_MILLISECONDS;
    for (const seat of this.seats) {
      Object.assign(seat, freshRoundRecord());
      if (!seat.isConnected && !seat.isWaiting) {
        forfeitRound(seat, "gaveUp");
        seat.isOutcomeFromLeaving = true;
      }
    }
    this.publish();
  }

  closeRoundIfDone() {
    if (this.phase !== "playing") {
      return;
    }
    const isWaitingForSomeone = this.racingSeats().some((seat) => seat.isConnected && seat.outcome === null);
    if (!isWaitingForSomeone) {
      this.closeRound("gaveUp");
    }
  }

  // Adds the round to everyone's record. Anyone still playing gets
  // `unfinishedOutcome` and no points.
  closeRound(unfinishedOutcome) {
    const seats = this.racingSeats();
    let roundLength = Math.max(0, this.clock.now() - this.roundStartsAt);
    const limit = this.raceOptions.timeLimitSeconds * 1000;
    if (limit > 0) {
      roundLength = Math.min(roundLength, limit);
    }
    for (const seat of seats) {
      if (seat.outcome === null) {
        forfeitRound(seat, unfinishedOutcome);
      }
      seat.roundScores[this.roundIndex] = seat.score;
      seat.roundLogs[this.roundIndex] = seat.log;
      if (seat.finishedInMilliseconds === null) {
        seat.totalTime += roundLength;
      } else {
        seat.totalTime += seat.finishedInMilliseconds;
      }
    }

    const best = seats.slice().sort(compareRoundResults)[0];
    for (const seat of seats) {
      if (best.score > 0 && compareRoundResults(seat, best) === 0) {
        seat.roundsWon++;
      }
    }
    this.roundSeeds[this.roundIndex] = this.seed.text;

    if (this.roundIndex + 1 >= this.raceOptions.raceLength) {
      this.finishRace();
    } else {
      this.phase = "roundOver";
    }
  }

  finishRace() {
    this.phase = "finished";
    const seats = this.racingSeats();
    const rounds = this.roundSeeds.map((seed, roundIndex) => {
      return { seed, logs: seats.map((seat) => seat.roundLogs[roundIndex] || []) };
    });
    this.replay = cleanReplay({
      version: REPLAY_VERSION,
      kind: "race",
      timeLimitSeconds: this.raceOptions.timeLimitSeconds,
      players: seats.map((seat) => seat.name),
      rounds,
      startedAt: this.startedAt,
    });
    this.packedReplay = null;
    if (this.replay !== null) {
      this.packedReplay = packReplay(this.replay);
    }
  }

  // Ends the race now, with the rounds played so far.
  endRace() {
    if (!this.isRaceRunning()) {
      return false;
    }
    if (this.phase === "playing") {
      this.closeRound("gaveUp");
    }
    if (this.roundSeeds.length === 0) {
      this.returnToLobby(); // ended before a single round was played
      return true;
    }
    if (this.phase !== "finished") {
      this.finishRace();
    }
    this.publish();
    return true;
  }

  playAgain() {
    if (this.phase !== "finished") {
      return false;
    }
    this.returnToLobby();
    return true;
  }

  returnToLobby() {
    this.phase = "lobby";
    this.roundIndex = 0;
    this.seed = null;
    this.pairCount = 0;
    this.seats = this.seats.filter((seat) => seat.isConnected);
    this.clearRaceRecords();
    this.publish();
  }

  clearRaceRecords() {
    this.roundSeeds = [];
    this.replay = null;
    this.packedReplay = null;
    for (const seat of this.seats) {
      Object.assign(seat, freshRaceRecord(), freshRoundRecord());
      seat.isWaiting = false;
      seat.replayLinkId = null;
    }
  }

  /* ---- snapshots ---- */

  // Before the race ends, a plain sum. At the end, scaled by the race length.
  totalScore(seat) {
    if (this.phase === "finished") {
      return raceTotal(seat.roundScores, this.raceOptions.raceLength);
    }
    return sumOf(seat.roundScores);
  }

  // Player ids, best first: total, then rounds won, then total time.
  standings() {
    const ranked = this.racingSeats().sort((first, second) => {
      const byTotal = this.totalScore(second) - this.totalScore(first);
      if (byTotal !== 0) {
        return byTotal;
      }
      if (first.roundsWon !== second.roundsWon) {
        return second.roundsWon - first.roundsWon;
      }
      if (first.totalTime !== second.totalTime) {
        return first.totalTime - second.totalTime;
      }
      return first.id - second.id;
    });
    return ranked.map((seat) => seat.id);
  }

  playerOfSeat(seat) {
    let pairCount = this.pairCount;
    if (seat.isWaiting) {
      pairCount = 0;
    }
    return {
      id: seat.id,
      name: seat.name,
      isHost: seat.isHost,
      isConnected: seat.isConnected,
      isWaiting: seat.isWaiting,
      joinedCount: seat.joinedCount,
      pairCount,
      score: seat.score,
      totalScore: this.totalScore(seat),
      outcome: seat.outcome,
      finishedInMilliseconds: seat.finishedInMilliseconds,
      roundsWon: seat.roundsWon,
    };
  }

  // Everything a guest needs. Clocks are sent as time left, never as times,
  // since two devices' clocks need not agree.
  snapshot() {
    let seed = null;
    if (this.seed !== null) {
      seed = this.seed.text;
    }
    let startsInMilliseconds = 0;
    if (this.phase === "countdown") {
      startsInMilliseconds = Math.max(0, Math.round(this.roundStartsAt - this.clock.now()));
    }
    return {
      phase: this.phase,
      options: { ...this.raceOptions },
      roundIndex: this.roundIndex,
      seed,
      startsInMilliseconds,
      players: this.seats.map((seat) => this.playerOfSeat(seat)),
      standings: this.standings(),
    };
  }

  // Sends each seated guest the state. The replay goes once on each link.
  broadcast(snapshot) {
    if (this.connection === null) {
      return;
    }
    for (const seat of this.seats) {
      if (seat.linkId === null) {
        continue;
      }
      const message = { type: "state", you: seat.id, ...snapshot };
      if (this.phase === "finished" && seat.replayLinkId !== seat.linkId) {
        message.replay = this.packedReplay;
        seat.replayLinkId = seat.linkId;
      }
      this.connection.send(message, seat.linkId);
    }
  }

  refreshView(snapshot = this.snapshot()) {
    this.showSnapshot(snapshot, 1, this.replay);
  }

  // Something changed: tell the guests and the race screen.
  publish() {
    const snapshot = this.snapshot();
    this.broadcast(snapshot);
    this.refreshView(snapshot);
  }

  /* ---- the clock ---- */

  tick() {
    this.dropSilentGuests();
    this.moveRoundAlong();
    this.publish();
  }

  // A device that vanished can take a long time to close its link.
  dropSilentGuests() {
    const now = this.clock.now();
    for (const seat of this.seats.slice()) {
      if (seat.linkId !== null && now - seat.lastHeard > SILENT_MILLISECONDS) {
        this.connection.drop(seat.linkId);
        this.playerGone(seat);
      }
    }
    for (const [linkId, joinedAt] of this.unseatedLinks) {
      if (now - joinedAt > HELLO_WAIT_MILLISECONDS) {
        this.unseatedLinks.delete(linkId);
        this.connection.drop(linkId);
      }
    }
  }

  moveRoundAlong() {
    const now = this.clock.now();
    if (this.phase === "countdown" && now >= this.roundStartsAt) {
      this.phase = "playing";
      this.closeRoundIfDone();
    }
    const limit = this.raceOptions.timeLimitSeconds * 1000;
    if (this.phase === "playing" && limit > 0 && now >= this.roundStartsAt + limit + ROUND_GRACE_MILLISECONDS) {
      this.closeRound("timeUp");
    }
  }
}

/* ---- guest ---- */

export class GuestSession extends RaceSession {
  constructor({ code, forceRelay = false, GuestConnection = Guest, ...options }) {
    super(options);
    this.role = "guest";
    this.GuestConnection = GuestConnection;
    this.code = normaliseCode(code);
    this.forceRelay = forceRelay;
    this.connection = null;
    this.snapshotShown = emptySnapshot();
    this.youId = 0;
    this.replay = null;
    this.lastHeard = 0;
    this.rejoin = null; // { since, attempts, timer } while the host is lost
    this.myProgress = null; // { seed, joinedCount, score }
    this.myFinish = null; // { seed, log }
    this.needsResend = false;
  }

  async start() {
    if (!isValidCode(this.code)) {
      this.setStatus("error", "A code is 6 characters.");
      return;
    }
    this.isOver = false;
    this.startTicking(PING_MILLISECONDS);
    await this.connect();
  }

  // Makes one connection to the host.
  async connect() {
    const connection = new this.GuestConnection({ ...this.connectionOptions, clock: this.clock });
    this.connection = connection;
    connection.addEventListener("status", ({ detail }) => {
      if (this.connection === connection) {
        this.onConnectionStatus(detail);
      }
    });
    connection.addEventListener("message", ({ detail }) => {
      if (this.connection === connection) {
        this.onMessage(detail.message);
      }
    });

    try {
      await connection.connect(this.code, { clientId: this.clientId }, { forceRelay: this.forceRelay });
    } catch {
      if (this.connection !== connection) {
        return;
      }
      if (this.rejoin !== null) {
        this.scheduleRejoin();
      } else {
        this.setStatus("error", STATUS_MESSAGES.notLoaded);
      }
    }
  }

  onConnectionStatus(detail) {
    const { status, message, isRelayed } = detail;
    if (status === "connected") {
      this.rejoin = null;
      this.lastHeard = this.clock.now();
      this.needsResend = true;
      this.setStatus(status, message, isRelayed);
      this.connection.send({
        type: "hello",
        name: this.name,
        clientId: this.clientId,
        protocolVersion: PROTOCOL_VERSION,
      });
    } else if (status === "dropped") {
      this.startRejoin();
    } else if (status === "error" || status === "unreachable") {
      // While rejoining, the host may just not be back yet.
      if (this.rejoin !== null) {
        this.scheduleRejoin();
      } else {
        this.setStatus(status, message, isRelayed);
      }
    } else if (status === "connecting" && this.rejoin === null) {
      this.setStatus(status, message, isRelayed);
    }
  }

  /* ---- coming back after a drop ---- */

  startRejoin() {
    if (this.rejoin === null) {
      this.rejoin = { since: this.clock.now(), attempts: 0, timer: null };
    }
    this.closeConnection();
    this.setStatus("dropped");
    this.scheduleRejoin();
  }

  // Tries again after a short wait, for two minutes in all.
  scheduleRejoin() {
    const rejoin = this.rejoin;
    this.clock.clearTimeout(rejoin.timer);
    this.closeConnection();
    if (this.clock.now() - rejoin.since > REJOIN_WINDOW_MILLISECONDS) {
      this.stopForGood(LOST_HOST_MESSAGE);
      return;
    }
    const delayIndex = Math.min(rejoin.attempts, REJOIN_DELAYS_MILLISECONDS.length - 1);
    rejoin.attempts++;
    rejoin.timer = this.clock.setTimeout(() => {
      if (this.rejoin === rejoin) {
        this.connect();
      }
    }, REJOIN_DELAYS_MILLISECONDS[delayIndex]);
  }

  // For the page to call when it comes back to the front.
  reconnectNow() {
    if (this.rejoin !== null && this.connection === null && !this.isOver) {
      this.clock.clearTimeout(this.rejoin.timer);
      this.connect();
    }
  }

  closeConnection() {
    const connection = this.connection;
    this.connection = null;
    if (connection !== null) {
      connection.close();
    }
  }

  stopTimers() {
    this.stopTicking();
    if (this.rejoin !== null) {
      this.clock.clearTimeout(this.rejoin.timer);
      this.rejoin = null;
    }
  }

  // Turned away, or the host is gone: no more retries.
  stopForGood(message) {
    this.isOver = true;
    this.stopTimers();
    this.closeConnection();
    this.setStatus("error", message);
  }

  leave() {
    this.isOver = true;
    this.stopTimers();
    const connection = this.connection;
    this.connection = null;
    if (connection !== null) {
      connection.leave();
    }
    this.setStatus("idle");
  }

  tick() {
    if (this.connection === null || this.connection.status !== "connected") {
      return;
    }
    this.connection.send({ type: "ping" });
    const quiet = this.clock.now() - this.lastHeard;
    if (quiet > SILENT_MILLISECONDS) {
      this.startRejoin();
    } else if (quiet > STALE_MILLISECONDS) {
      this.setStatus("connected", STALE_MESSAGE, this.status.isRelayed);
    }
  }

  /* ---- messages from the host ---- */

  onMessage(message) {
    this.lastHeard = this.clock.now();
    if (message.type === "state") {
      this.takeState(message);
    } else if (message.type === "full") {
      this.stopForGood(FULL_MESSAGE);
    } else if (message.type === "bye") {
      let reason = "left";
      if (Object.hasOwn(GOODBYE_MESSAGES, message.reason)) {
        reason = message.reason;
      }
      this.stopForGood(GOODBYE_MESSAGES[reason]);
    }
  }

  takeState(message) {
    const snapshot = cleanSnapshot(message);
    if (snapshot === null) {
      return;
    }
    if (this.status.message === STALE_MESSAGE) {
      let text = STATUS_MESSAGES.connected;
      if (this.status.isRelayed) {
        text = STATUS_MESSAGES.connectedByRelay;
      }
      this.setStatus("connected", text, this.status.isRelayed);
    }
    this.youId = message.you;
    this.snapshotShown = snapshot;
    if (snapshot.phase !== "finished") {
      this.replay = null;
    } else if (message.replay) {
      this.replay = unpackReplay(message.replay);
    }
    if (this.needsResend) {
      this.needsResend = false;
      this.resendMine();
    }
    this.showSnapshot(snapshot, this.youId, this.replay);
  }

  /* ---- this device's own game ---- */

  // After a reconnect, sends what the host may have missed or undone.
  resendMine() {
    const snapshot = this.snapshotShown;
    const ownPlayer = snapshot.players.find((player) => player.id === this.youId);
    if (snapshot.phase !== "playing" || ownPlayer.outcome !== null) {
      return;
    }
    if (this.myFinish !== null && this.myFinish.seed === snapshot.seed) {
      this.connection.send({ type: "finish", ...this.myFinish });
    } else if (this.myProgress !== null && this.myProgress.seed === snapshot.seed) {
      this.connection.send({ type: "progress", ...this.myProgress });
    }
  }

  reportProgress({ joinedCount: joined, score }) {
    const seed = this.snapshotShown.seed;
    if (this.snapshotShown.phase !== "playing") {
      return;
    }
    this.myProgress = { seed, joinedCount: joined, score };
    if (this.connection !== null) {
      this.connection.send({ type: "progress", ...this.myProgress });
    }
  }

  // Kept until the round is over, so it can be sent after a reconnect.
  // seedText is optional: a log for an earlier round is then ignored.
  finishRound(log, seedText = null) {
    const seed = this.snapshotShown.seed;
    if (this.snapshotShown.phase !== "playing" || (seedText !== null && seedText !== seed)) {
      return;
    }
    const cleaned = cleanLog(log);
    if (cleaned === null) {
      return;
    }
    this.myFinish = { seed, log: cleaned };
    if (this.connection !== null) {
      this.connection.send({ type: "finish", ...this.myFinish });
    }
  }
}

/* ---- making a session ---- */

export function createHostSession(options) {
  return new HostSession(options);
}

export function createGuestSession(options) {
  return new GuestSession(options);
}
