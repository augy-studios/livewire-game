// The solo game: choosing a level, playing it, and its result.
//
// Each difficulty is its own endless run of levels, and this browser
// remembers how far each has got. Online, the server deals the seed and
// starts its clock, and the level is ranked. Offline, the page deals the
// seed itself: the level still counts, but is not ranked. A pasted seed is
// only for fun, and moves nothing on.

import { apiClient } from "./api-client.js";
import { Board } from "./board.js";
import { askTwice, disarmButtons } from "./confirm-button.js";
import { celebrate } from "./confetti.js";
import {
  copyText,
  createElement,
  currentView,
  findById,
  formatNumber,
  formatTime,
  markChosen,
  openDialogs,
  showMessage,
  showView,
} from "./interface.js";
import { LevelPlay } from "./level-play.js";
import { countWaitingLevels, isLevelWaiting, nameLevel, outcomeOfLevel, queueLevel, sendWaitingLevels } from "./level-queue.js";
import { REPLAY_VERSION } from "./replay-format.js";
import { DIFFICULTIES, REACH, TIME_LIMITS, isLevel, isLocked, joinedCount, scoreGame } from "./rules.js";
import { createSeed, parseSeed } from "./seed.js";
import { getSettings, saveSettings, vibrate } from "./settings.js";
import { readJson, removeText, writeJson } from "./storage.js";

const PROGRESS_KEY = "uwuneon.progress";
const SAVED_LEVEL_KEY = "uwuneon.levelInPlay";
const PAUSE_BEFORE_RESULT = 700; // when a level ends unsolved

let board = null;
let replayPlayer = null;
let level = null; // the LevelPlay on the board
let details = null; // where that level came from: see beginLevel
let finished = null; // the level whose result is on show

/* ---- progress ---- */

export function nextLevelFor(difficulty) {
  const savedLevel = readJson(PROGRESS_KEY, {})[difficulty];
  if (isLevel(savedLevel)) {
    return savedLevel;
  }
  return 1;
}

function setNextLevel(difficulty, nextLevel) {
  const progress = readJson(PROGRESS_KEY, {});
  progress[difficulty] = nextLevel;
  writeJson(PROGRESS_KEY, progress);
}

/* ---- the home view ---- */

function renderHome() {
  const settings = getSettings();
  markChosen(findById("homeDifficulty"), "difficulty", settings.difficulty);
  markChosen(findById("homeTimeLimit"), "timeLimit", settings.timeLimitSeconds);
  findById("playButtonLabel").textContent = `Play level ${nextLevelFor(settings.difficulty)}`;
  findById("resumeButton").hidden = readJson(SAVED_LEVEL_KEY, null) === null;

  const waitingCount = countWaitingLevels();
  const waitingNote = findById("waitingNote");
  waitingNote.hidden = waitingCount === 0;
  if (waitingCount === 1) {
    waitingNote.textContent = "1 solved level is waiting for a connection.";
  } else {
    waitingNote.textContent = `${waitingCount} solved levels are waiting for a connection.`;
  }
}

export function goHome() {
  replayPlayer.close();
  renderHome();
  showView("homeView");
}

/* ---- starting a level ---- */

// Asks the server for the next level. Returns what beginLevel needs, with no
// run if the level has to be dealt here instead.
async function dealNextLevel() {
  const { difficulty, timeLimitSeconds } = getSettings();
  let levelNumber = nextLevelFor(difficulty);
  let seed = null;
  let runId = null;

  try {
    await sendWaitingLevels();
    const answer = await startRunAtRightLevel(difficulty, levelNumber, timeLimitSeconds);
    seed = parseSeed(answer.seed);
    levelNumber = seed.level;
    runId = answer.runId;
  } catch {
    // Offline, or the server is not well: the level is dealt here.
    seed = createSeed(difficulty, levelNumber);
  }
  return { seed, timeLimitSeconds, runId, isPasted: false };
}

// The server keeps its own count of this browser's levels. If the two
// differ, its count is used from then on.
async function startRunAtRightLevel(difficulty, levelNumber, timeLimitSeconds) {
  try {
    return await apiClient.startRun(difficulty, levelNumber, timeLimitSeconds);
  } catch (error) {
    const isCountDifferent = error.code === "levelAhead" || error.code === "levelDone";
    if (!isCountDifferent || !isLevel(error.details.nextLevel) || countWaitingLevels() > 0) {
      throw error;
    }
    setNextLevel(difficulty, error.details.nextLevel);
    return apiClient.startRun(difficulty, error.details.nextLevel, timeLimitSeconds);
  }
}

export async function playNextLevel() {
  const buttons = [findById("playButton"), findById("nextButton")];
  for (const button of buttons) {
    button.disabled = true;
  }
  const dealt = await dealNextLevel();
  for (const button of buttons) {
    button.disabled = false;
  }
  beginLevel({ ...dealt, playId: crypto.randomUUID(), startedAt: new Date().toISOString(), log: [], elapsedMilliseconds: 0 });
}

export function playPastedSeed(seed) {
  beginLevel({
    seed,
    timeLimitSeconds: getSettings().timeLimitSeconds,
    runId: null,
    isPasted: true,
    playId: crypto.randomUUID(),
    startedAt: new Date().toISOString(),
    log: [],
    elapsedMilliseconds: 0,
  });
}

// Puts a level on the board. `newDetails`:
//   seed, timeLimitSeconds
//   runId         the server's start of this level, or null if not ranked
//   isPasted      whether the player chose the seed
//   playId        this play's own id
//   startedAt     when, as an ISO time
//   log, elapsedMilliseconds   how far it had got, after a reload
function beginLevel(newDetails) {
  if (level !== null) {
    level.pause();
  }
  replayPlayer.close();
  details = newDetails;
  showView("playView");
  level = new LevelPlay({
    setup: { seed: details.seed, timeLimitSeconds: details.timeLimitSeconds },
    board,
    savedLog: details.log,
    savedMilliseconds: details.elapsedMilliseconds,
    onEvents: onLevelEvents,
    onTick: renderClock,
    onOver: onLevelOver,
  });

  const { seed } = details;
  findById("playTitle").textContent = `${DIFFICULTIES[seed.difficulty].label}, level ${seed.level}`;
  findById("rankedNote").textContent = describeRanking(details);
  setCaption(openingCaption());
  level.resume();
  renderPlay();
  renderPaused();
  saveLevel();
}

function describeRanking({ runId, isPasted }) {
  if (isPasted) {
    return "Pasted seed, not ranked";
  }
  if (runId === null) {
    return "Offline, not ranked";
  }
  return "Ranked";
}

// Picks a level up from where it was before a reload, paused.
function resumeSavedLevel() {
  const saved = readJson(SAVED_LEVEL_KEY, null);
  if (saved === null) {
    return;
  }
  const seed = parseSeed(saved.seed);
  const isUsable = seed !== null && Array.isArray(saved.log) && TIME_LIMITS[saved.timeLimitSeconds] !== undefined;
  if (!isUsable) {
    removeText(SAVED_LEVEL_KEY);
    renderHome();
    return;
  }
  beginLevel({ ...saved, seed });
}

function saveLevel() {
  if (level === null || level.isOver) {
    return;
  }
  writeJson(SAVED_LEVEL_KEY, {
    ...details,
    seed: details.seed.text,
    log: level.log,
    elapsedMilliseconds: level.currentTime(),
  });
}

/* ---- while playing ---- */

function setCaption(text) {
  const caption = findById("playCaption");
  if (caption.textContent !== text) {
    caption.textContent = text;
  }
}

function mixCaption() {
  const { mix } = level.state.puzzle;
  if (mix !== null && isLocked(level.state, mix.purple)) {
    return "Join red and blue at the two-coloured shape to unlock purple.";
  }
  return "";
}

function openingCaption() {
  if (level.state.puzzle.mix !== null) {
    return mixCaption();
  }
  if (level.state.puzzle.portals.length > 0) {
    return "Into one portal, out of the other.";
  }
  return "Join each pair. No crossing.";
}

function onLevelEvents(events) {
  const [firstEvent] = events;
  if (firstEvent.type === "hint") {
    if (firstEvent.kind === "cutBack") {
      setCaption("A wire went wrong. It is cut back to where it was right.");
    } else {
      setCaption("Try this one next.");
    }
  } else {
    setCaption(mixCaption());
  }

  if (events.some((event) => event.type === "joined")) {
    vibrate(25);
  } else if (firstEvent.type === "moved") {
    vibrate(6);
  }
  disarmButtons();
  renderPlay();

  // Saved after every stroke, not at every dot of one.
  const lastKind = level.log[level.log.length - 1][1];
  if (lastKind !== REACH && level.state.heldPair === null) {
    saveLevel();
  }
}

function renderPlay() {
  const { state } = level;
  findById("playScore").textContent = formatNumber(scoreGame(state).score);
  findById("playJoined").textContent = `${joinedCount(state)}/${state.wires.length}`;
  const canPlay = level.isRunning;
  findById("undoButton").disabled = !canPlay || state.history.length === 0;
  findById("clearButton").disabled = !canPlay || state.wires.every((wire) => wire.length === 0);
  findById("hintButton").disabled = !canPlay;
  findById("giveUpButton").disabled = !canPlay;
  renderClock();
}

function renderClock() {
  const remaining = level.remainingMilliseconds();
  const clock = findById("playTime");
  if (remaining === null) {
    findById("playTimeLabel").textContent = "Time";
    clock.textContent = formatTime(level.currentTime());
    clock.classList.remove("is-short");
    return;
  }
  findById("playTimeLabel").textContent = "Time left";
  // Rounded up, so the clock reads 0:00 only once the time is gone.
  clock.textContent = formatTime(Math.ceil(remaining / 1000) * 1000);
  clock.classList.toggle("is-short", remaining <= 10000);
}

/* ---- pausing ---- */

function renderPaused() {
  const isPaused = !level.isRunning && !level.isOver;
  findById("pausedCover").hidden = !isPaused;
  findById("playBoard").classList.toggle("is-hidden", isPaused);
  findById("pauseButton").disabled = isPaused;
}

// Stops the clock and hides the board, so a pause is not thinking time.
export function pauseLevel() {
  if (level === null || !level.isRunning) {
    return;
  }
  level.pause();
  saveLevel();
  renderPlay();
  renderPaused();
}

function continueLevel() {
  level.resume();
  renderPlay();
  renderPaused();
}

/* ---- hints ---- */

function onHintPressed() {
  if (getSettings().asksBeforeHint) {
    askTwice(findById("hintButton"), "Use one?", () => level.hint());
  } else {
    level.hint();
  }
}

/* ---- the end of a level ---- */

async function onLevelOver() {
  const endedLevel = level;
  const isSolved = endedLevel.state.outcome === "solved";
  removeText(SAVED_LEVEL_KEY);
  renderPlay();
  finished = {
    ...details,
    state: endedLevel.state,
    result: scoreGame(endedLevel.state),
    replay: makeReplay(endedLevel),
    isSolved,
    countsAsProgress: isSolved && !details.isPasted,
  };

  if (finished.countsAsProgress) {
    setNextLevel(details.seed.difficulty, details.seed.level + 1);
    sendFinishedLevel(endedLevel);
  }
  if (isSolved) {
    vibrate([40, 40, 80]);
    setCaption("Lit up!");
    celebrate();
    await board.celebrate();
  } else {
    await new Promise((resolve) => {
      setTimeout(resolve, PAUSE_BEFORE_RESULT);
    });
  }
  // The player may have gone elsewhere in the meantime.
  if (level === endedLevel && currentView() === "playView") {
    showResult();
  }
}

function playerName() {
  const { name } = getSettings();
  if (name === "") {
    return "Player";
  }
  return name;
}

function makeReplay(endedLevel) {
  return {
    version: REPLAY_VERSION,
    kind: "solo",
    timeLimitSeconds: details.timeLimitSeconds,
    players: [playerName()],
    rounds: [{ seed: details.seed.text, logs: [endedLevel.log] }],
    startedAt: details.startedAt,
  };
}

function sendFinishedLevel(endedLevel) {
  const play = {
    playId: details.playId,
    runId: details.runId,
    seed: details.seed.text,
    log: endedLevel.log,
    durationMilliseconds: endedLevel.state.endedAt,
    timeLimitSeconds: details.timeLimitSeconds,
  };
  const settings = getSettings();
  if (details.runId !== null && settings.name !== "" && settings.addsLevelsAutomatically) {
    play.name = settings.name;
  }
  queueLevel(play);
}

/* ---- the result view ---- */

function resultTitle() {
  if (finished.isSolved) {
    return `Level ${finished.seed.level} solved`;
  }
  if (finished.state.outcome === "timeUp") {
    return "Time's up";
  }
  return "Not solved this time";
}

// Each line of the score, leaving out the ones that changed nothing.
function listScoreLines() {
  const { result } = finished;
  const lines = [["Wires", formatNumber(result.wirePoints)]];
  if (finished.isSolved) {
    lines.push(["Solved", `+${formatNumber(result.solvePoints)}`]);
    lines.push(["Time bonus", `+${formatNumber(result.timeBonusPoints)}`]);
  }
  const multipliers = [
    ["Hints", result.percents.hints],
    ["Difficulty", result.percents.difficulty],
    ["Level", result.percents.level],
    ["Time limit", result.percents.timeLimit],
  ];
  for (const [label, percent] of multipliers) {
    if (percent !== 100) {
      lines.push([label, `x${percent / 100}`]);
    }
  }
  return lines;
}

function makeDefinitionRows(lines) {
  return lines.map(([label, value]) => {
    const row = createElement("div", "detail-row");
    row.append(createElement("dt", "", label), createElement("dd", "", value));
    return row;
  });
}

function showResult() {
  const { seed, state, result } = finished;
  showView("resultView");
  findById("resultTitle").textContent = resultTitle();
  findById("resultLevel").textContent = `${DIFFICULTIES[seed.difficulty].label}, level ${seed.level}`;
  findById("resultScore").textContent = formatNumber(result.score);
  findById("resultScoreLines").replaceChildren(...makeDefinitionRows(listScoreLines()));
  findById("resultStats").replaceChildren(
    ...makeDefinitionRows([
      ["Time", formatTime(state.endedAt)],
      ["Hints", String(state.hintCount)],
      ["Undos", String(state.undoCount)],
    ])
  );
  findById("resultSeed").textContent = seed.text;

  const nextLabel = findById("nextButtonLabel");
  if (finished.countsAsProgress) {
    nextLabel.textContent = `Play level ${seed.level + 1}`;
  } else if (finished.isPasted) {
    nextLabel.textContent = `Play level ${nextLevelFor(getSettings().difficulty)}`;
  } else {
    nextLabel.textContent = "Try again";
  }

  renderRecordStatus();
  let playId = null;
  if (finished.countsAsProgress) {
    playId = finished.playId;
  }
  replayPlayer.open(findById("resultReplaySlot"), finished.replay, { playId, isAutomatic: getSettings().playsReplayAtEnd });
  findById("nextButton").focus({ preventScroll: true });
}

// Says where the level stands on the leaderboard, and offers to add it.
function renderRecordStatus() {
  const status = findById("recordStatus");
  const form = findById("addNameForm");
  form.hidden = true;
  if (finished === null) {
    return;
  }
  if (!finished.isSolved) {
    status.textContent = "Only solved levels are ranked.";
    return;
  }
  if (finished.isPasted) {
    status.textContent = "Pasted seeds are not ranked.";
    return;
  }
  if (finished.runId === null) {
    status.textContent = "Played offline, so not ranked. It still counts towards your levels.";
    return;
  }

  const outcome = outcomeOfLevel(finished.playId);
  if (isLevelWaiting(finished.playId) && outcome === null) {
    status.textContent = "Sending your score.";
    if (navigator.onLine === false) {
      status.textContent = "Your score goes up once you are back online.";
    }
    return;
  }
  if (outcome === null) {
    status.textContent = "";
    return;
  }
  if (outcome.refusal !== undefined) {
    status.textContent = `Not ranked. ${outcome.refusal}`;
    return;
  }
  renderStanding(status, form, outcome.answer);
}

function renderStanding(status, form, answer) {
  if (answer.isRanked === false) {
    status.textContent = "It took too long to reach the server, so it is not ranked. It still counts towards your levels.";
    return;
  }
  if (answer.name !== undefined) {
    status.textContent =
      `On the leaderboard as ${answer.name}. ` +
      `Best level: rank ${answer.bestRank}. Total points: rank ${answer.totalRank}. Top level: rank ${answer.topLevelRank}.`;
    return;
  }
  form.hidden = false;
  const nameInput = findById("addNameInput");
  if (nameInput.value === "") {
    nameInput.value = getSettings().name;
  }
  status.textContent = "Add this score to the leaderboard:";
  if (answer.nameRefused !== undefined) {
    status.textContent = "That name was refused. Pick another:";
  }
}

async function onNameAdded(event) {
  event.preventDefault();
  const name = findById("addNameInput").value.trim();
  const note = findById("addNameNote");
  if (name === "") {
    note.textContent = "Enter a name.";
    return;
  }
  findById("addNameButton").disabled = true;
  note.textContent = "Adding.";
  try {
    await nameLevel(finished.playId, name);
    note.textContent = "";
    saveSettings({ name });
    finished.replay.players[0] = name; // so a shared replay has it too
  } catch (error) {
    note.textContent = error.message;
  }
  findById("addNameButton").disabled = false;
  renderRecordStatus();
}

/* ---- seeds ---- */

function onSeedSubmitted(event) {
  event.preventDefault();
  const input = findById("seedInput");
  const note = findById("seedNote");
  const seed = parseSeed(input.value);
  if (seed === null) {
    note.textContent = "That is not a seed. One looks like M12-BXK4-M9TR.";
    input.focus();
    return;
  }
  note.textContent = "";
  input.value = "";
  playPastedSeed(seed);
}

async function copyShownSeed() {
  if (await copyText(finished.seed.text)) {
    showMessage("Seed copied.");
  } else {
    showMessage("Could not copy. Select the seed instead.");
  }
}

/* ---- wiring ---- */

// The board's own keys, and U, H and P. Left alone while a dialog is open or
// another control has the key.
function onKeyDown(event) {
  const isPlaying = currentView() === "playView" && level !== null && !level.isOver;
  if (!isPlaying || openDialogs().length > 0 || event.ctrlKey || event.metaKey || event.altKey) {
    return;
  }
  const isOnButton = event.target instanceof Element && event.target.closest("button, input") !== null;
  if (isOnButton && (event.key === " " || event.key === "Enter")) {
    return;
  }
  const key = event.key.toLowerCase();
  if (key === "p") {
    if (level.isRunning) {
      pauseLevel();
    } else {
      continueLevel();
    }
  } else if (key === "u" && level.isRunning) {
    level.undo();
  } else if (key === "h" && level.isRunning) {
    onHintPressed();
  } else if (!level.isRunning || !board.onKey(event)) {
    return;
  }
  event.preventDefault();
}

function onDifficultyPicked(event) {
  const button = event.target.closest("[data-difficulty]");
  if (button !== null) {
    saveSettings({ difficulty: button.dataset.difficulty });
  }
}

function onTimeLimitPicked(event) {
  const button = event.target.closest("[data-time-limit]");
  if (button !== null) {
    saveSettings({ timeLimitSeconds: Number(button.dataset.timeLimit) });
  }
}

function onViewChanged() {
  if (currentView() !== "playView") {
    pauseLevel();
  }
}

export function initGame(sharedReplayPlayer) {
  replayPlayer = sharedReplayPlayer;
  board = new Board(
    findById("playBoard"),
    "The board. Drag from a symbol to its twin, or use the arrow keys, with Shift to lean the other way on a diagonal board, and Space to pick a wire up."
  );

  findById("homeDifficulty").addEventListener("click", onDifficultyPicked);
  findById("homeTimeLimit").addEventListener("click", onTimeLimitPicked);
  findById("playButton").addEventListener("click", playNextLevel);
  findById("resumeButton").addEventListener("click", resumeSavedLevel);
  findById("seedForm").addEventListener("submit", onSeedSubmitted);

  findById("undoButton").addEventListener("click", () => level.undo());
  findById("clearButton").addEventListener("click", () => level.clear());
  findById("hintButton").addEventListener("click", onHintPressed);
  findById("giveUpButton").addEventListener("click", () => {
    askTwice(findById("giveUpButton"), "Sure?", () => level.giveUp());
  });
  findById("pauseButton").addEventListener("click", pauseLevel);
  findById("continueButton").addEventListener("click", continueLevel);

  findById("nextButton").addEventListener("click", playNextLevel);
  findById("sameSeedButton").addEventListener("click", () => playPastedSeed(finished.seed));
  findById("copySeedButton").addEventListener("click", copyShownSeed);
  findById("addNameForm").addEventListener("submit", onNameAdded);
  for (const button of document.querySelectorAll("[data-go-home]")) {
    button.addEventListener("click", goHome);
  }

  document.addEventListener("keydown", onKeyDown);
  document.addEventListener("uwuneon:view", onViewChanged);
  document.addEventListener("uwuneon:dialog", pauseLevel);
  document.addEventListener("uwuneon:settings", () => {
    renderHome();
    board.refit();
  });
  document.addEventListener("uwuneon:recorded", () => {
    renderHome();
    renderRecordStatus();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      pauseLevel();
    }
  });
  window.addEventListener("pagehide", pauseLevel);
  renderHome();
}
