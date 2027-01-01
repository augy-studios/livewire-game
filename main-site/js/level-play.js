// One level being played on a board: its game, its log and its clock. The
// solo game and races both use this, so a level plays the same in each.
//
// The clock is the level's own. It stops while the level is paused, and
// everything the player does is logged in its milliseconds.

import { CLEAR, GIVE_UP, HINT, TIME_UP, UNDO, applyEntry, createGame } from "./rules.js";

const TICK_MILLISECONDS = 100;

export class LevelPlay {
  // setup            { seed, timeLimitSeconds }
  // board            the Board to play on
  // savedLog, savedMilliseconds   a level carried on after a reload
  // onEvents(events)  something happened, a list from rules.js
  // onTick()          the clock moved
  // onOver()          the level is over
  constructor({ setup, board, savedLog = [], savedMilliseconds = 0, onEvents, onTick, onOver }) {
    this.setup = setup;
    this.board = board;
    this.onEvents = onEvents;
    this.onTick = onTick;
    this.onOver = onOver;
    this.state = createGame(setup);
    this.log = [];
    for (const entry of savedLog) {
      if (applyEntry(this.state, entry) !== null) {
        this.log.push(entry);
      }
    }
    this.elapsedMilliseconds = Math.max(savedMilliseconds, this.state.lastTime);
    this.runningSince = null;
    this.ticker = null;
    board.show(this.state, (kind, ...values) => this.play(kind, ...values));
  }

  get isRunning() {
    return this.runningSince !== null;
  }

  get isOver() {
    return this.state.phase === "over";
  }

  get limitMilliseconds() {
    return this.setup.timeLimitSeconds * 1000;
  }

  // The level's own time now, in whole milliseconds.
  currentTime() {
    let time = this.elapsedMilliseconds;
    if (this.isRunning) {
      time += performance.now() - this.runningSince;
    }
    return Math.max(this.state.lastTime, Math.round(time));
  }

  // What is left of a time limit, or null if there is none.
  remainingMilliseconds() {
    if (this.limitMilliseconds === 0) {
      return null;
    }
    return Math.max(0, this.limitMilliseconds - this.currentTime());
  }

  resume() {
    if (this.isRunning || this.isOver) {
      return;
    }
    this.runningSince = performance.now();
    this.ticker = setInterval(() => this.tick(), TICK_MILLISECONDS);
    this.onTick();
  }

  pause() {
    if (!this.isRunning) {
      return;
    }
    this.board.release();
    this.elapsedMilliseconds = this.currentTime();
    this.stopClock();
  }

  stopClock() {
    this.runningSince = null;
    clearInterval(this.ticker);
  }

  tick() {
    const isTimeUp = this.limitMilliseconds > 0 && this.currentTime() >= this.limitMilliseconds;
    if (isTimeUp) {
      this.play(TIME_UP);
      return;
    }
    this.onTick();
  }

  // Plays and logs one entry. Returns what happened, or null if it is not
  // allowed now.
  play(kind, ...values) {
    if (!this.isRunning) {
      return null;
    }
    const entry = [this.currentTime(), kind, ...values];
    const events = applyEntry(this.state, entry);
    if (events === null) {
      return null;
    }
    this.log.push(entry);
    this.board.followEntry(entry);
    this.board.clearHint();
    this.onEvents(events);
    if (this.isOver) {
      this.elapsedMilliseconds = this.state.endedAt;
      this.stopClock();
      this.onOver();
    }
    return events;
  }

  // The buttons. Each lets go of a wire still in hand first.
  playAfterRelease(kind) {
    this.board.release();
    return this.play(kind);
  }

  undo() {
    return this.playAfterRelease(UNDO);
  }

  clear() {
    return this.playAfterRelease(CLEAR);
  }

  giveUp() {
    return this.playAfterRelease(GIVE_UP);
  }

  hint() {
    const events = this.playAfterRelease(HINT);
    if (events !== null && events[0].kind === "showNext") {
      this.board.showHint({ pairIndex: events[0].pairIndex, dots: events[0].dots });
    }
    return events;
  }
}
