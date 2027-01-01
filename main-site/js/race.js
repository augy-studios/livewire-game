// The race screen: hosting or joining, the lobby, each level on this
// device's own board, the standings, and the replay at the end.
//
// race-session.js runs the race and talks to the other devices. This file
// shows its view and tells it what happened on this board.

import { Board } from "./board.js";
import { describePuzzle } from "./captions.js";
import { celebrate } from "./confetti.js";
import { askTwice } from "./confirm-button.js";
import {
  createElement,
  currentView,
  findById,
  formatNumber,
  formatTime,
  markChosen,
  openDialogs,
  shareLink,
  showView,
} from "./interface.js";
import { LevelPlay } from "./level-play.js";
import { isValidCode, normaliseCode } from "./peer-connection.js";
import { createQrSvg } from "./qr-code.js";
import { createGuestSession, createHostSession } from "./race-session.js";
import { DIFFICULTIES, TIME_LIMITS, isLevel, joinedCount, scoreGame } from "./rules.js";
import { parseSeed } from "./seed.js";
import { getSettings, vibrate } from "./settings.js";

const CLIENT_ID_KEY = "uwuneon.raceClientId";

let board = null;
let replayPlayer = null;
let session = null;
let roundPlay = null; // this device's LevelPlay for the current round
let roundSeed = null; // the seed it was made for
let shownReplay = null;
let wakeLock = null;

/* ---- joining and leaving ---- */

// An id for this tab, so a reload or a dropped connection gets its place
// back. Kept for the tab only, so two tabs are two players.
function getRaceClientId() {
  try {
    const savedId = sessionStorage.getItem(CLIENT_ID_KEY);
    if (savedId !== null) {
      return savedId;
    }
    const newId = crypto.randomUUID();
    sessionStorage.setItem(CLIENT_ID_KEY, newId);
    return newId;
  } catch {
    return crypto.randomUUID();
  }
}

function readPlayerName() {
  const name = findById("raceNameInput").value.trim();
  if (name === "") {
    return "Player";
  }
  return name;
}

function openRacePage() {
  replayPlayer.close();
  if (session === null) {
    const nameInput = findById("raceNameInput");
    if (nameInput.value === "") {
      nameInput.value = getSettings().name;
    }
    findById("raceChoosePanel").hidden = false;
    findById("raceRoom").hidden = true;
  } else if (shownReplay !== null) {
    openReplay(session.view);
  }
  showView("raceView");
}

// A join link fills the code in and joins at once.
export function openRaceInvitation(code) {
  openRacePage();
  findById("raceCodeInput").value = normaliseCode(code);
  if (isValidCode(code)) {
    joinRace(code);
  } else {
    showStatus("That join link is not right. Ask for it again.");
  }
}

function hostRace() {
  const settings = getSettings();
  session = createHostSession({ name: readPlayerName(), clientId: getRaceClientId() });
  session.setOptions({ difficulty: settings.difficulty });
  beginSession();
  renderInvitation();
}

function joinRace(code) {
  session = createGuestSession({ name: readPlayerName(), clientId: getRaceClientId(), code });
  beginSession();
}

function beginSession() {
  const startedSession = session;
  startedSession.addEventListener("status", ({ detail }) => {
    if (session === startedSession) {
      onSessionStatus(detail);
    }
  });
  startedSession.addEventListener("change", ({ detail }) => {
    if (session === startedSession) {
      renderRace(detail.view);
    }
  });
  findById("raceChoosePanel").hidden = true;
  showStatus("Connecting.");
  renderRace(startedSession.view);
  startedSession.start();
  keepScreenOn();
}

function leaveRace() {
  // The board lets go of its wire first, while there is a race to tell.
  stopRound();
  const leftSession = session;
  session = null;
  shownReplay = null;
  replayPlayer.close();
  if (leftSession !== null) {
    leftSession.leave();
  }
  letScreenSleep();
  findById("raceStatusCard").hidden = true;
  openRacePage();
}

function isRaceUnderWay() {
  return session !== null && ["countdown", "playing", "roundOver"].includes(session.view.phase);
}

// Leaving the middle of a race asks first.
function onLeavePressed() {
  if (isRaceUnderWay()) {
    askTwice(findById("leaveRaceButton"), "Sure?", leaveRace);
  } else {
    leaveRace();
  }
}

// A phone that goes to sleep drops out of the race.
async function keepScreenOn() {
  if (!("wakeLock" in navigator) || document.hidden) {
    return;
  }
  try {
    wakeLock = await navigator.wakeLock.request("screen");
  } catch {
    wakeLock = null;
  }
}

function letScreenSleep() {
  if (wakeLock !== null) {
    wakeLock.release();
    wakeLock = null;
  }
}

/* ---- the connection's status ---- */

function showStatus(text) {
  findById("raceStatusCard").hidden = false;
  findById("raceStatus").textContent = text;
  findById("leaveRaceButton").hidden = session === null;
}

function onSessionStatus({ status, message, isRelayed }) {
  let text = message;
  if (status === "connected" && isRelayed) {
    text = `${message} Going through a relay.`;
  }
  showStatus(text);
}

/* ---- the invitation ---- */

function makeJoinLink() {
  return `${location.origin}/join?id=${session.code}`;
}

function renderInvitation() {
  findById("raceCode").textContent = session.code;
  findById("raceQrCode").innerHTML = createQrSvg(makeJoinLink());
}

/* ---- drawing the race ---- */

function renderRace(view) {
  const isHost = session.role === "host";
  const isInLobby = view.phase === "lobby";
  const isFinished = view.phase === "finished";
  const hasArrived = view.players.length > 0;

  const room = findById("raceRoom");
  room.hidden = !hasArrived;
  room.classList.toggle("is-finished", isFinished);
  if (view.phase !== drawnPhase) {
    drawnPhase = view.phase;
    window.scrollTo(0, 0);
  }
  findById("raceInvite").hidden = !isHost || !isInLobby;
  findById("raceOptions").hidden = !isInLobby;
  findById("racePlay").hidden = isInLobby || isFinished;
  renderOptions(view, isHost);
  renderPlayers(view, isHost);
  renderRaceButtons(view, isHost);
  followRound(view);

  if (isFinished && view.replay !== null) {
    if (shownReplay !== view.replay) {
      openReplay(view);
      celebrateWinner(view);
    }
  } else if (shownReplay !== null) {
    shownReplay = null;
    replayPlayer.close();
  }
}

// The choices for the race. Guests see them too, but only the host can
// change them.
function renderOptions(view, isHost) {
  const { options } = view;
  const groups = [
    [findById("raceDifficulty"), "difficulty", options.difficulty],
    [findById("raceLength"), "raceLength", options.raceLength],
    [findById("raceTimeLimit"), "timeLimit", options.timeLimitSeconds],
  ];
  for (const [group, dataName, value] of groups) {
    markChosen(group, dataName, value);
    for (const button of group.querySelectorAll("button")) {
      button.disabled = !isHost;
    }
  }

  const levelInput = findById("raceLevelInput");
  levelInput.disabled = !isHost;
  if (document.activeElement !== levelInput) {
    levelInput.value = String(options.level);
  }

  const connectedCount = view.players.filter((player) => player.isConnected).length;
  const startButton = findById("startRaceButton");
  startButton.hidden = !isHost;
  startButton.disabled = connectedCount < 2;
  const note = findById("raceOptionsNote");
  if (!isHost) {
    note.textContent = "The host picks these and starts the race.";
  } else if (connectedCount < 2) {
    note.textContent = "Waiting for at least one more player.";
  } else {
    note.textContent = "";
  }
}

// What a player's row says under the name.
function describePlayer(view, player) {
  if (player.isWaiting) {
    return "Joins the next race";
  }
  if (!player.isConnected) {
    return "Away";
  }
  if (view.phase === "lobby") {
    if (player.isHost) {
      return "Host";
    }
    return "Ready";
  }
  if (view.phase === "finished") {
    if (player.roundsWon === 1) {
      return "Won 1 level";
    }
    return `Won ${player.roundsWon} levels`;
  }
  if (player.outcome === "solved") {
    return `Solved in ${formatTime(player.finishedInMilliseconds)} for ${formatNumber(player.score)}`;
  }
  if (player.outcome === "gaveUp") {
    return "Gave up";
  }
  if (player.outcome === "timeUp") {
    return "Ran out of time";
  }
  return `${player.joinedCount} of ${player.pairCount} joined`;
}

function makePlayerRow(view, player, place, canRemove) {
  const row = createElement("li", "race-player");
  row.classList.toggle("is-you", player.isYou);
  row.classList.toggle("is-away", !player.isConnected);

  let placeText = "";
  let scoreText = "";
  if (view.phase !== "lobby") {
    placeText = String(place);
    scoreText = formatNumber(player.totalScore);
  }
  let name = player.name;
  if (player.isYou) {
    name = `${player.name} (you)`;
  }
  row.append(
    createElement("span", "race-player-place", placeText),
    createElement("span", "race-player-name", name),
    createElement("span", "race-player-score", scoreText),
    createElement("span", "race-player-note", describePlayer(view, player))
  );

  if (view.phase === "playing" && player.pairCount > 0) {
    const bar = createElement("span", "race-player-bar");
    const fill = createElement("span");
    fill.style.width = `${(player.joinedCount / player.pairCount) * 100}%`;
    bar.append(fill);
    row.append(bar);
  }
  if (canRemove) {
    const removeButton = createElement("button", "text-button", "Remove");
    removeButton.type = "button";
    removeButton.dataset.removePlayer = String(player.id);
    removeButton.setAttribute("aria-label", `Remove ${player.name}`);
    row.append(removeButton);
  }
  return row;
}

let drawnPhase = null;
let drawnPlayers = ""; // so a row is only replaced when it says something new

function renderPlayers(view, isHost) {
  let orderedPlayers = view.players;
  if (view.phase !== "lobby") {
    const ranked = view.standings.map((id) => view.players.find((player) => player.id === id));
    const others = view.players.filter((player) => !view.standings.includes(player.id));
    orderedPlayers = [...ranked, ...others];
  }

  const signature = JSON.stringify([view.phase, orderedPlayers]);
  if (signature === drawnPlayers) {
    return;
  }
  drawnPlayers = signature;
  const rows = orderedPlayers.map((player, index) => {
    const canRemove = isHost && view.phase === "lobby" && !player.isYou;
    return makePlayerRow(view, player, index + 1, canRemove);
  });
  findById("racePlayers").replaceChildren(...rows);

  const title = findById("racePlayersTitle");
  if (view.phase === "lobby") {
    title.textContent = `Players (${view.players.length} of 8)`;
  } else if (view.phase === "finished") {
    title.textContent = `${orderedPlayers[0].name} wins`;
  } else {
    title.textContent = "Standings";
  }
}

function renderRaceButtons(view, isHost) {
  const isRoundOver = view.phase === "roundOver";
  const isLastRound = view.roundIndex + 1 >= view.options.raceLength;
  findById("nextRoundButton").hidden = !isHost || !isRoundOver || isLastRound;
  findById("endRaceButton").hidden = !isHost || !["playing", "roundOver"].includes(view.phase);
  findById("raceAgainButton").hidden = !isHost || view.phase !== "finished";

  const note = findById("raceNextNote");
  note.textContent = "";
  if (isRoundOver && !isHost) {
    note.textContent = "Waiting for the host to go on.";
  } else if (view.phase === "finished" && !isHost) {
    note.textContent = "The host can start another race.";
  }
}

/* ---- the level on this board ---- */

function findOwnPlayer(view) {
  return view.players.find((player) => player.isYou);
}

// Keeps this device's board in step with the race: a countdown, a new level,
// or the end of one.
function followRound(view) {
  const countdown = findById("raceCountdown");
  countdown.hidden = view.phase !== "countdown";
  if (view.phase === "lobby" || view.phase === "finished") {
    stopRound();
    return;
  }

  const levelNumber = view.options.level + view.roundIndex;
  findById("raceRoundTitle").textContent =
    `Level ${view.roundIndex + 1} of ${view.options.raceLength} (${DIFFICULTIES[view.options.difficulty].label} ${levelNumber})`;

  if (view.phase === "countdown") {
    stopRound();
    board.canvas.style.visibility = "hidden";
    countdown.textContent = String(Math.max(1, Math.ceil(view.startsInMilliseconds / 1000)));
    setRaceCaption("Get ready.");
    renderRaceTools();
    return;
  }
  board.canvas.style.visibility = "visible";

  if (view.phase === "roundOver") {
    if (roundPlay !== null && roundPlay.isRunning) {
      roundPlay.pause();
    }
    setRaceCaption("Everyone is done.");
    renderRaceTools();
    return;
  }

  const ownPlayer = findOwnPlayer(view);
  const shouldPlay = ownPlayer !== undefined && !ownPlayer.isWaiting && ownPlayer.outcome === null;
  if (view.seed !== roundSeed && shouldPlay) {
    startRound(view);
  } else if (ownPlayer !== undefined && ownPlayer.isWaiting) {
    setRaceCaption("This race has started. You are in the next one.");
  }
}

function startRound(view) {
  stopRound();
  roundSeed = view.seed;
  const startedSession = session;
  roundPlay = new LevelPlay({
    setup: { seed: parseSeed(view.seed), timeLimitSeconds: view.options.timeLimitSeconds },
    board,
    onEvents: onRoundEvents,
    onTick: renderRaceClock,
    onOver: () => onRoundPlayed(startedSession),
  });
  setRaceCaption(describePuzzle(roundPlay.state));
  roundPlay.resume();
  renderRaceTools();
}

function stopRound() {
  if (roundPlay !== null) {
    roundPlay.pause();
  }
  roundPlay = null;
  roundSeed = null;
}

function onRoundEvents(events) {
  if (events.some((event) => event.type === "joined")) {
    vibrate(25);
  }
  renderRaceTools();
  const { state } = roundPlay;
  session.reportProgress({ joinedCount: joinedCount(state), score: scoreGame(state).score });
}

// This device is done with the level. The others may not be.
function onRoundPlayed(startedSession) {
  const { state, log } = roundPlay;
  renderRaceTools();
  if (state.outcome === "solved") {
    setRaceCaption("Solved. Waiting for the others.");
    board.celebrate();
    vibrate([40, 40, 80]);
  } else if (state.outcome === "timeUp") {
    setRaceCaption("Time's up. Waiting for the others.");
  } else {
    setRaceCaption("You gave up. Waiting for the others.");
  }
  startedSession.finishRound(log, roundSeed);
}

function setRaceCaption(text) {
  const caption = findById("raceCaption");
  if (caption.textContent !== text) {
    caption.textContent = text;
  }
}

function renderRaceTools() {
  const isRunning = roundPlay !== null && roundPlay.isRunning;
  for (const id of ["raceClearButton", "raceHintButton", "raceGiveUpButton"]) {
    findById(id).disabled = !isRunning;
  }
  findById("raceUndoButton").disabled = !isRunning || roundPlay.state.history.length === 0;
  if (roundPlay !== null) {
    const { state } = roundPlay;
    findById("raceScore").textContent = formatNumber(scoreGame(state).score);
    findById("raceJoined").textContent = `${joinedCount(state)}/${state.wires.length}`;
    renderRaceClock();
  }
}

function renderRaceClock() {
  const remaining = roundPlay.remainingMilliseconds();
  const clock = findById("raceTime");
  if (remaining === null) {
    findById("raceTimeLabel").textContent = "Time";
    clock.textContent = formatTime(roundPlay.currentTime());
    clock.classList.remove("is-short");
  } else {
    findById("raceTimeLabel").textContent = "Time left";
    clock.textContent = formatTime(Math.ceil(remaining / 1000) * 1000);
    clock.classList.toggle("is-short", remaining <= 10000);
  }
}

/* ---- the end ---- */

function openReplay(view) {
  shownReplay = view.replay;
  const ownPlayer = findOwnPlayer(view);
  let playerIndex = 0;
  if (ownPlayer !== undefined) {
    playerIndex = Math.max(0, view.replay.players.indexOf(ownPlayer.name));
  }
  replayPlayer.open(findById("raceReplaySlot"), view.replay, {
    playerIndex,
    isAutomatic: getSettings().playsReplayAtEnd && currentView() === "raceView",
  });
}

function celebrateWinner(view) {
  const ownPlayer = findOwnPlayer(view);
  if (ownPlayer !== undefined && view.standings[0] === ownPlayer.id) {
    celebrate();
  }
}

/* ---- wiring ---- */

function onRaceKey(event) {
  const isPlaying = currentView() === "raceView" && roundPlay !== null && roundPlay.isRunning;
  const isOnControl = event.target instanceof Element && event.target.closest("button, input") !== null;
  if (!isPlaying || openDialogs().length > 0 || event.ctrlKey || event.metaKey || event.altKey) {
    return;
  }
  if (isOnControl && (event.key === " " || event.key === "Enter")) {
    return;
  }
  const key = event.key.toLowerCase();
  if (key === "u") {
    roundPlay.undo();
  } else if (key === "h") {
    roundPlay.hint();
  } else if (!board.onKey(event)) {
    return;
  }
  event.preventDefault();
}

function onRaceCodeSubmitted(event) {
  event.preventDefault();
  const code = findById("raceCodeInput").value;
  if (isValidCode(code)) {
    joinRace(code);
  } else {
    showStatus("A join code is 6 letters and numbers.");
  }
}

// One handler for every group of choices in the lobby.
function onOptionPicked(event) {
  const button = event.target.closest("button");
  if (button === null || session === null || session.role !== "host") {
    return;
  }
  const { difficulty, raceLength, timeLimit } = button.dataset;
  if (difficulty !== undefined) {
    session.setOptions({ difficulty });
  } else if (raceLength !== undefined) {
    session.setOptions({ raceLength: Number(raceLength) });
  } else if (timeLimit !== undefined && TIME_LIMITS[timeLimit] !== undefined) {
    session.setOptions({ timeLimitSeconds: Number(timeLimit) });
  }
}

function onLevelTyped() {
  const level = Number(findById("raceLevelInput").value);
  if (isLevel(level) && session !== null && session.role === "host") {
    session.setOptions({ level });
  }
}

export function initRace(sharedReplayPlayer) {
  replayPlayer = sharedReplayPlayer;
  board = new Board(findById("raceBoard"), "Your board in the race. Drag from a symbol to its twin, or use the arrow keys and Space.");

  findById("openRaceButton").addEventListener("click", openRacePage);
  findById("hostRaceButton").addEventListener("click", hostRace);
  findById("joinRaceForm").addEventListener("submit", onRaceCodeSubmitted);
  findById("leaveRaceButton").addEventListener("click", onLeavePressed);
  findById("copyRaceLinkButton").addEventListener("click", () => shareLink(makeJoinLink(), "Join my uwuNeon race"));

  for (const id of ["raceDifficulty", "raceLength", "raceTimeLimit"]) {
    findById(id).addEventListener("click", onOptionPicked);
  }
  findById("raceLevelInput").addEventListener("input", onLevelTyped);
  findById("startRaceButton").addEventListener("click", () => session.startRace());
  findById("nextRoundButton").addEventListener("click", () => session.nextRound());
  findById("raceAgainButton").addEventListener("click", () => session.playAgain());
  findById("endRaceButton").addEventListener("click", () => {
    askTwice(findById("endRaceButton"), "End it for everyone?", () => session.endRace());
  });
  findById("racePlayers").addEventListener("click", (event) => {
    const button = event.target.closest("[data-remove-player]");
    if (button !== null) {
      session.removePlayer(Number(button.dataset.removePlayer));
    }
  });

  findById("raceUndoButton").addEventListener("click", () => roundPlay.undo());
  findById("raceClearButton").addEventListener("click", () => roundPlay.clear());
  findById("raceHintButton").addEventListener("click", () => roundPlay.hint());
  findById("raceGiveUpButton").addEventListener("click", () => {
    askTwice(findById("raceGiveUpButton"), "Sure?", () => roundPlay.giveUp());
  });

  document.addEventListener("keydown", onRaceKey);
  document.addEventListener("uwuneon:settings", () => board.refit());
  document.addEventListener("visibilitychange", () => {
    if (document.hidden || session === null) {
      return;
    }
    keepScreenOn();
    if (session.role === "guest") {
      session.reconnectNow();
    }
  });
  // A guest who reloads gets their place back, so only the host says goodbye.
  window.addEventListener("pagehide", () => {
    if (session !== null && session.role === "host") {
      session.leave();
    }
  });
  window.addEventListener("beforeunload", (event) => {
    if (isRaceUnderWay()) {
      event.preventDefault();
    }
  });
}
