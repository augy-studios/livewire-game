// The instant replay: plays a finished game back on its own board, by itself,
// with pause, a step back or forward, a timeline to drag, and four speeds.
//
// There is one player on the page. It moves to wherever it is wanted: under
// a level's result, under a race's, or on the page a shared link opens.

import { apiClient } from "./api-client.js";
import { Board } from "./board.js";
import { setIcon } from "./icons.js";
import { createElement, currentView, findById, formatNumber, formatTime, markChosen, openDialogs, shareLink } from "./interface.js";
import { longReplayLink, readLongReplayLink, shortReplayLink } from "./replay-format.js";
import { buildReplaySteps } from "./replay-steps.js";
import { HINT, LET_GO, PICK_UP, REACH, applyEntry, joinedCount, playLog, scoreGame } from "./rules.js";
import { parseSeed } from "./seed.js";
import { readText, writeText } from "./storage.js";

const SPEEDS = [0.5, 1, 2, 4];
const SPEED_KEY = "uwuneon.replaySpeed";

// A replay keeps the player's own pace, except that a long think is cut
// short, and a quick tap is held for long enough to be seen.
const LONGEST_WAIT = 1200;
const SHORTEST_WAIT_BETWEEN_STEPS = 350;

/* ---- links ---- */

const madeLinks = new WeakMap(); // replay -> its link, so it is made once

// A short link if the server can store the replay, or else a long one that
// holds the whole game.
export async function makeReplayLink(replay, playId) {
  if (madeLinks.has(replay)) {
    return madeLinks.get(replay);
  }
  try {
    const answer = await apiClient.storeReplay(replay, playId);
    const link = shortReplayLink(location.origin, answer.id);
    madeLinks.set(replay, link);
    return link;
  } catch {
    return longReplayLink(location.origin, replay);
  }
}

// What the page's address asks to watch: null for nothing, { replayId } for
// a short link, { replay } for a long one, or { isDamaged: true }.
export function replayFromAddress() {
  const shortLinkMatch = location.pathname.match(/^\/r\/([A-Za-z0-9]{8})\/?$/);
  if (shortLinkMatch !== null) {
    return { replayId: shortLinkMatch[1] };
  }
  return readLongReplayLink(new URLSearchParams(location.search));
}

/* ---- the player ---- */

export class ReplayPlayer {
  constructor() {
    this.panel = findById("replayPanel");
    this.board = new Board(findById("replayBoard"), "The replay's board.");
    this.replay = null;
    this.playId = null;
    this.roundIndex = 0;
    this.playerIndex = 0;
    this.setup = null;
    this.log = [];
    this.steps = [];
    this.state = null;
    this.position = 0; // how many log entries have been played
    this.timer = 0;
    this.isPlaying = false;
    this.speed = this.readSavedSpeed();
    this.listen();
  }

  readSavedSpeed() {
    const savedSpeed = Number(readText(SPEED_KEY));
    if (SPEEDS.includes(savedSpeed)) {
      return savedSpeed;
    }
    return 1;
  }

  listen() {
    findById("replayPlayButton").addEventListener("click", () => this.togglePlaying());
    findById("replayBackButton").addEventListener("click", () => this.stepBack());
    findById("replayForwardButton").addEventListener("click", () => this.stepForward());
    findById("replaySlowerButton").addEventListener("click", () => this.changeSpeed(-1));
    findById("replayFasterButton").addEventListener("click", () => this.changeSpeed(1));
    findById("replayTimeline").addEventListener("input", (event) => {
      this.pause();
      this.moveTo(Number(event.target.value));
    });
    findById("replayShareButton").addEventListener("click", () => this.share());
    findById("replayRounds").addEventListener("click", (event) => {
      const button = event.target.closest("[data-round]");
      if (button !== null) {
        this.choose(Number(button.dataset.round), this.playerIndex);
      }
    });
    findById("replayPlayers").addEventListener("click", (event) => {
      const button = event.target.closest("[data-player]");
      if (button !== null) {
        this.choose(this.roundIndex, Number(button.dataset.player));
      }
    });
    document.addEventListener("keydown", (event) => this.onKey(event));
    document.addEventListener("uwuneon:view", () => this.pause());
    document.addEventListener("uwuneon:settings", () => this.board.refit());
  }

  // Shows a replay inside `slot`, and plays it if asked to. `playId` is the
  // recorded level it belongs to, or null. `playerIndex` is whose board of a
  // race to start with.
  open(slot, replay, { playId = null, playerIndex = 0, isAutomatic = true } = {}) {
    slot.append(this.panel);
    this.panel.hidden = false;
    this.replay = replay;
    this.playId = playId;
    this.renderChoices();
    this.choose(0, playerIndex, isAutomatic);
  }

  close() {
    this.pause();
    this.board.stop();
    this.panel.hidden = true;
    this.replay = null;
  }

  // A race has a board for every round and player. Shows one of them.
  choose(roundIndex, playerIndex, isAutomatic = true) {
    this.pause();
    this.roundIndex = roundIndex;
    this.playerIndex = playerIndex;
    const round = this.replay.rounds[roundIndex];
    this.setup = { seed: parseSeed(round.seed), timeLimitSeconds: this.replay.timeLimitSeconds };
    this.log = round.logs[playerIndex];
    this.steps = buildReplaySteps(this.setup, this.log);
    this.state = playLog(this.setup, []).state;
    this.position = 0;
    this.board.show(this.state);

    markChosen(findById("replayRounds"), "round", roundIndex);
    markChosen(findById("replayPlayers"), "player", playerIndex);
    findById("replayTimeline").max = String(this.log.length);
    this.renderTimelineMarks();
    this.render();
    if (isAutomatic && this.log.length > 0) {
      this.play();
    }
  }

  renderChoices() {
    const isRace = this.replay.kind === "race";
    const rounds = findById("replayRounds");
    const players = findById("replayPlayers");
    rounds.hidden = !isRace || this.replay.rounds.length < 2;
    players.hidden = !isRace;

    const roundButtons = this.replay.rounds.map((round, roundIndex) => {
      const button = createElement("button", "choice", `Level ${roundIndex + 1}`);
      button.type = "button";
      button.dataset.round = String(roundIndex);
      return button;
    });
    const playerButtons = this.replay.players.map((name, playerIndex) => {
      const button = createElement("button", "choice", name);
      button.type = "button";
      button.dataset.player = String(playerIndex);
      return button;
    });
    rounds.replaceChildren(...roundButtons);
    players.replaceChildren(...playerButtons);
  }

  // A tick on the timeline for every step, coloured where it went wrong.
  renderTimelineMarks() {
    const marks = this.steps.map((step) => {
      const mark = createElement("span", `timeline-mark is-${step.mark}`);
      mark.style.left = `${(step.endIndex / Math.max(1, this.log.length)) * 100}%`;
      return mark;
    });
    findById("replayTimelineMarks").replaceChildren(...marks);
  }

  /* ---- playing ---- */

  togglePlaying() {
    if (this.isPlaying) {
      this.pause();
      return;
    }
    if (this.position >= this.log.length) {
      this.moveTo(0);
    }
    this.play();
  }

  play() {
    this.isPlaying = true;
    this.renderControls();
    this.scheduleNextEntry();
  }

  pause() {
    this.isPlaying = false;
    clearTimeout(this.timer);
    this.renderControls();
  }

  scheduleNextEntry() {
    clearTimeout(this.timer);
    if (this.position >= this.log.length) {
      this.pause();
      return;
    }
    const entry = this.log[this.position];
    let previousTime = 0;
    if (this.position > 0) {
      previousTime = this.log[this.position - 1][0];
    }
    let wait = Math.min(LONGEST_WAIT, entry[0] - previousTime);
    const isInsideStroke = entry[1] === REACH || entry[1] === LET_GO;
    if (!isInsideStroke) {
      wait = Math.max(SHORTEST_WAIT_BETWEEN_STEPS, wait);
    }
    this.timer = setTimeout(() => {
      this.moveTo(this.position + 1);
      this.scheduleNextEntry();
    }, wait / this.speed);
  }

  // Shows the game after this many log entries.
  moveTo(position) {
    const isNextEntry = position === this.position + 1;
    if (isNextEntry) {
      const entry = this.log[this.position];
      const events = applyEntry(this.state, entry);
      if (events !== null) {
        this.board.followEntry(entry);
      }
      const isPointingHint = entry[1] === HINT && events !== null && events[0].kind === "showNext";
      if (isPointingHint) {
        this.board.showHint({ pairIndex: events[0].pairIndex, dots: events[0].dots });
      } else if (entry[1] === PICK_UP) {
        this.board.clearHint();
      }
    } else {
      this.state = playLog(this.setup, this.log.slice(0, position)).state;
      this.board.clearHint();
    }
    this.position = position;
    this.board.showMoment(this.state);
    this.render();
  }

  stepForward() {
    this.pause();
    const nextStep = this.steps.find((step) => step.endIndex > this.position);
    if (nextStep !== undefined) {
      this.moveTo(nextStep.endIndex);
    }
  }

  stepBack() {
    this.pause();
    const earlierSteps = this.steps.filter((step) => step.endIndex < this.position);
    if (earlierSteps.length === 0) {
      this.moveTo(0);
    } else {
      this.moveTo(earlierSteps[earlierSteps.length - 1].endIndex);
    }
  }

  changeSpeed(change) {
    const speedIndex = SPEEDS.indexOf(this.speed) + change;
    if (speedIndex < 0 || speedIndex >= SPEEDS.length) {
      return;
    }
    this.speed = SPEEDS[speedIndex];
    writeText(SPEED_KEY, String(this.speed));
    this.renderControls();
    if (this.isPlaying) {
      this.scheduleNextEntry();
    }
  }

  async share() {
    const button = findById("replayShareButton");
    button.disabled = true;
    const link = await makeReplayLink(this.replay, this.playId);
    button.disabled = false;
    await shareLink(link, "uwuNeon replay");
  }

  onKey(event) {
    const isTyping = event.target instanceof Element && event.target.closest("input, select, textarea, button") !== null;
    const isOnScreen = this.replay !== null && this.panel.offsetParent !== null;
    if (!isOnScreen || isTyping || openDialogs().length > 0 || currentView() === "playView") {
      return;
    }
    if (event.key === " ") {
      this.togglePlaying();
    } else if (event.key === "ArrowLeft") {
      this.stepBack();
    } else if (event.key === "ArrowRight") {
      this.stepForward();
    } else {
      return;
    }
    event.preventDefault();
  }

  /* ---- showing ---- */

  currentCaption() {
    if (this.log.length === 0) {
      return "Nothing was drawn here.";
    }
    if (this.position === 0) {
      return "The start of the level.";
    }
    const step = this.steps.find((candidate) => candidate.endIndex >= this.position);
    if (step === undefined) {
      return "";
    }
    // Part way through a stroke, its caption would give the end away.
    if (step.endIndex > this.position) {
      return "Drawing.";
    }
    return step.caption;
  }

  render() {
    const caption = this.currentCaption();
    const stepsDone = this.steps.filter((step) => step.endIndex <= this.position).length;
    findById("replayCaption").textContent = caption;
    findById("replayStep").textContent = `Step ${stepsDone} of ${this.steps.length}`;
    findById("replayTime").textContent = formatTime(this.state.lastTime);
    findById("replayScore").textContent = `${formatNumber(scoreGame(this.state).score)} points`;
    findById("replayJoined").textContent = `${joinedCount(this.state)} of ${this.state.wires.length} joined`;
    const timeline = findById("replayTimeline");
    timeline.value = String(this.position);
    timeline.setAttribute("aria-valuetext", `Step ${stepsDone} of ${this.steps.length}. ${caption}`);
    this.renderControls();
  }

  renderControls() {
    const playButton = findById("replayPlayButton");
    if (this.isPlaying) {
      setIcon(playButton.querySelector("[data-icon]"), "pause");
      playButton.setAttribute("aria-label", "Pause");
    } else {
      setIcon(playButton.querySelector("[data-icon]"), "play");
      playButton.setAttribute("aria-label", "Play");
    }
    playButton.disabled = this.log.length === 0;
    findById("replayBackButton").disabled = this.position === 0;
    findById("replayForwardButton").disabled = this.position >= this.log.length;
    findById("replaySpeed").textContent = `${this.speed}x`;
    findById("replaySlowerButton").disabled = this.speed === SPEEDS[0];
    findById("replayFasterButton").disabled = this.speed === SPEEDS[SPEEDS.length - 1];
  }
}
