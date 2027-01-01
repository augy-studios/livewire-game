// The board on the page: a canvas that shows a game and turns touches, mouse
// drags and key presses into moves. It never changes the game itself. It
// calls `playEntry(kind, ...values)`, and whoever owns the game decides.
//
// With no `playEntry` the board only shows, as in a replay.

import { LET_GO, PICK_UP, REACH, TAKE_OFF, UNDO, isLocked, pairAtDot } from "./rules.js";
import { BoardPainter, GLOW_MILLISECONDS, HINT_MILLISECONDS } from "./board-painter.js";
import { DIAGONAL_ROW_HEIGHT, canConnect } from "./puzzle.js";
import { prefersReducedMotion } from "./interface.js";
import { getSettings, vibrate } from "./settings.js";

const PRESS_REACH = 0.71; // how near a press must be to a dot, in steps
const DRAG_REACH = 0.45; // and a drag
// How long a wire takes to clear: a start, and more for each dot, up to a most.
const CLEARING_START_MILLISECONDS = 180;
const CLEARING_MILLISECONDS_PER_DOT = 28;
const LONGEST_CLEARING_MILLISECONDS = 520;
const TOUCH_VIBRATION_MILLISECONDS = 15;
const FRAME_MILLISECONDS = 32; // moving parts are drawn 30 times a second

const ARROW_DIRECTIONS = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

export class Board {
  // `host` is the element the canvas goes into.
  constructor(host, label) {
    this.canvas = document.createElement("canvas");
    this.canvas.setAttribute("role", "img");
    this.canvas.setAttribute("aria-label", label);
    host.append(this.canvas);

    this.painter = new BoardPainter(this.canvas);
    this.state = null;
    this.playEntry = null;
    this.drag = null; // the finger or mouse button that is down
    this.cursorDot = -1;
    this.isKeyboardUsed = false;
    this.hint = null;
    this.glowStartedAt = null;
    this.leavingWires = []; // wires being cleared, still to be drawn
    this.wiresSeen = []; // every wire as it was after the last change
    this.needsDrawing = true;
    this.lastDrawnAt = 0;
    this.frameRequest = 0;

    this.listenForPointers();
    new ResizeObserver(() => this.refit()).observe(host);
  }

  // Shows a game. Leave out `playEntry` for one that is only watched.
  show(state, playEntry = null) {
    this.state = state;
    this.playEntry = playEntry;
    this.drag = null;
    this.hint = null;
    this.glowStartedAt = null;
    this.isKeyboardUsed = false;
    this.cursorDot = state.puzzle.pairs[0][0];
    this.forgetRemovals();
    if (playEntry === null) {
      this.canvas.classList.add("is-watched");
    } else {
      this.canvas.classList.remove("is-watched");
    }
    this.refit();
    this.start();
  }

  // Swaps in a later or earlier moment of the same puzzle, for replays.
  showMoment(state) {
    if (state !== this.state) {
      this.state = state;
      this.forgetRemovals();
    }
    this.needsDrawing = true;
    this.start();
  }

  /* ---- wires being cleared ---- */

  forgetRemovals() {
    this.leavingWires = [];
    this.rememberWires();
  }

  rememberWires() {
    this.wiresSeen = this.state.wires.map((wire) => wire.slice());
  }

  // Call this after every log entry. The game takes a wire off at once. This
  // starts drawing each one that has gone as it clears, back to the symbol
  // that was tapped, or else to where it was drawn from.
  followEntry([, kind, , tappedDot]) {
    if (kind === UNDO) {
      this.leavingWires = this.leavingWires.filter(({ pairIndex }) => this.state.wires[pairIndex].length < 2);
    }
    this.state.wires.forEach((wire, pairIndex) => {
      const wireBefore = this.wiresSeen[pairIndex];
      const isDrawnBack = kind === REACH && pairIndex === this.state.heldPair;
      if (wireBefore.length < 2 || wire.length >= 2 || isDrawnBack || this.painter.isMotionReduced) {
        return;
      }
      const lastDot = wireBefore[wireBefore.length - 1];
      const wasJoined = this.state.puzzle.pairs[pairIndex].includes(wireBefore[0]) && this.state.puzzle.pairs[pairIndex].includes(lastDot);
      const dots = wireBefore.slice();
      if ((kind === TAKE_OFF || kind === PICK_UP) && lastDot === tappedDot) {
        dots.reverse();
      }
      const duration = Math.min(
        LONGEST_CLEARING_MILLISECONDS,
        CLEARING_START_MILLISECONDS + CLEARING_MILLISECONDS_PER_DOT * dots.length
      );
      this.leavingWires.push({ pairIndex, dots, wasJoined, startedAt: performance.now(), duration });
    });
    this.rememberWires();
    this.needsDrawing = true;
  }

  // How far along each one is, slow at both ends. Drops those that are done.
  currentLeavingWires(time) {
    this.leavingWires = this.leavingWires.filter(({ startedAt, duration }) => time < startedAt + duration);
    return this.leavingWires.map((leavingWire) => {
      const timeShare = Math.max(0, (time - leavingWire.startedAt) / leavingWire.duration);
      return { ...leavingWire, progress: 0.5 - 0.5 * Math.cos(timeShare * Math.PI) };
    });
  }

  refit() {
    this.painter.isHighContrast = getSettings().hasHighContrast || matchMedia("(prefers-contrast: more)").matches;
    this.painter.isMotionReduced = prefersReducedMotion();
    this.painter.fit(this.state);
    this.drawNow(performance.now());
  }

  refresh() {
    this.needsDrawing = true;
  }

  showHint(hint) {
    this.hint = { ...hint, until: performance.now() + HINT_MILLISECONDS };
    this.needsDrawing = true;
  }

  clearHint() {
    this.hint = null;
    this.needsDrawing = true;
  }

  // The flash of a solved board. Resolves when it is over.
  celebrate() {
    this.glowStartedAt = performance.now();
    this.hint = null;
    this.needsDrawing = true;
    return new Promise((resolve) => {
      setTimeout(resolve, GLOW_MILLISECONDS);
    });
  }

  /* ---- drawing loop ---- */

  start() {
    if (this.frameRequest === 0) {
      this.frameRequest = requestAnimationFrame((time) => this.onFrame(time));
    }
  }

  stop() {
    cancelAnimationFrame(this.frameRequest);
    this.frameRequest = 0;
  }

  onFrame(time) {
    this.frameRequest = requestAnimationFrame((nextTime) => this.onFrame(nextTime));
    // A board that is not on screen has nothing to draw.
    if (this.state === null || this.canvas.offsetParent === null) {
      return;
    }
    if (this.hint !== null && time > this.hint.until) {
      this.hint = null;
      this.needsDrawing = true;
    }
    const hasMovingParts = this.state.puzzle.portals.length > 0 || this.hint !== null || this.glowStartedAt !== null;
    const isFrameDue = time - this.lastDrawnAt > FRAME_MILLISECONDS && !this.painter.isMotionReduced;
    // A clearing wire is quick, so it is drawn on every frame.
    if (this.needsDrawing || this.leavingWires.length > 0 || (hasMovingParts && isFrameDue)) {
      this.drawNow(time);
    }
  }

  drawNow(time) {
    this.needsDrawing = false;
    this.lastDrawnAt = time;

    let activePair = -1;
    if (this.drag !== null) {
      activePair = this.drag.pairIndex;
    } else if (this.state !== null && this.state.heldPair !== null) {
      activePair = this.state.heldPair;
    }
    let cursorDot = -1;
    if (this.isKeyboardUsed && this.canPlay()) {
      cursorDot = this.cursorDot;
    }
    this.painter.draw(this.state, {
      hint: this.hint,
      activePair,
      cursorDot,
      isCursorHeld: this.state !== null && this.state.heldPair !== null,
      glow: this.glowStrength(time),
      leavingWires: this.currentLeavingWires(time),
      time,
    });
  }

  // Two soft flashes, then dark again.
  glowStrength(time) {
    if (this.glowStartedAt === null) {
      return 0;
    }
    const progress = (time - this.glowStartedAt) / GLOW_MILLISECONDS;
    if (progress >= 1) {
      this.glowStartedAt = null;
      return 0;
    }
    if (this.painter.isMotionReduced) {
      return 1;
    }
    return 0.5 - 0.5 * Math.cos(progress * Math.PI * 4);
  }

  /* ---- shared by pointer and keyboard ---- */

  canPlay() {
    return this.state !== null && this.playEntry !== null && this.state.phase === "playing";
  }

  play(kind, ...values) {
    const events = this.playEntry(kind, ...values);
    this.needsDrawing = true;
    return events !== null;
  }

  wireEnd(pairIndex) {
    const wire = this.state.wires[pairIndex];
    return wire[wire.length - 1];
  }

  // Lets go of whatever is held, as when the game is paused.
  release() {
    if (this.canPlay() && this.state.heldPair !== null) {
      this.play(LET_GO);
    }
    this.drag = null;
    this.needsDrawing = true;
  }

  /* ---- finger and mouse ---- */

  listenForPointers() {
    this.canvas.addEventListener("pointerdown", (event) => this.onPointerDown(event));
    this.canvas.addEventListener("pointermove", (event) => this.onPointerMove(event));
    this.canvas.addEventListener("pointerup", (event) => this.onPointerEnd(event, true));
    this.canvas.addEventListener("pointercancel", (event) => this.onPointerEnd(event, false));
  }

  pointOnCanvas(event) {
    const box = this.canvas.getBoundingClientRect();
    return [event.clientX - box.left, event.clientY - box.top];
  }

  // The nearest dot to a point, or -1 if none is close enough to mean it.
  nearestDot(pointerX, pointerY, reachInSteps) {
    let nearest = -1;
    let shortestDistance = this.painter.step * reachInSteps;
    this.state.puzzle.neighbours.forEach((nextTo, dot) => {
      if (nextTo.length === 0) {
        return;
      }
      const [dotX, dotY] = this.painter.dotPoint(this.state, dot);
      const distance = Math.hypot(pointerX - dotX, pointerY - dotY);
      if (distance <= shortestDistance) {
        nearest = dot;
        shortestDistance = distance;
      }
    });
    return nearest;
  }

  onPointerDown(event) {
    if (!this.canPlay()) {
      return;
    }
    // Every touch is felt, on a symbol or not. A mouse has nothing to feel.
    if (event.pointerType !== "mouse") {
      vibrate(TOUCH_VIBRATION_MILLISECONDS);
    }
    if (this.drag !== null || event.button > 0) {
      return;
    }
    const [pointerX, pointerY] = this.pointOnCanvas(event);
    const dot = this.nearestDot(pointerX, pointerY, PRESS_REACH);
    if (dot < 0) {
      return;
    }
    this.release();
    const pairIndex = pairAtDot(this.state, dot);
    if (pairIndex < 0) {
      return;
    }
    try {
      this.canvas.setPointerCapture(event.pointerId);
    } catch {
      // The drag is still followed while it stays on the board.
    }
    this.isKeyboardUsed = false;
    this.drag = { pointerId: event.pointerId, pairIndex, lastDot: dot, hasMoved: false, pointerX, pointerY };
    this.needsDrawing = true;
  }

  // A quick finger skips dots, so this follows the line it took.
  onPointerMove(event) {
    if (this.drag === null || event.pointerId !== this.drag.pointerId || !this.canPlay()) {
      return;
    }
    const [pointerX, pointerY] = this.pointOnCanvas(event);
    const { pointerX: startX, pointerY: startY } = this.drag;
    const distance = Math.hypot(pointerX - startX, pointerY - startY);
    const pointCount = Math.max(1, Math.ceil(distance / (this.painter.step * 0.25)));

    for (let point = 1; point <= pointCount; point++) {
      if (this.drag === null || !this.canPlay()) {
        return;
      }
      const pointX = startX + ((pointerX - startX) * point) / pointCount;
      const pointY = startY + ((pointerY - startY) * point) / pointCount;
      const dot = this.nearestDot(pointX, pointY, DRAG_REACH);
      if (dot >= 0 && dot !== this.drag.lastDot) {
        this.dragTo(dot, pointX, pointY);
      }
    }
    if (this.drag !== null) {
      this.drag.pointerX = pointerX;
      this.drag.pointerY = pointerY;
    }
  }

  // The drag has come to another dot.
  dragTo(dot, pointerX, pointerY) {
    const { pairIndex, lastDot } = this.drag;
    if (isLocked(this.state, pairIndex)) {
      this.drag.hasMoved = true;
      return;
    }
    if (!this.drag.hasMoved) {
      this.drag.hasMoved = true;
      this.play(PICK_UP, pairIndex, lastDot);
    }
    this.drag.lastDot = dot;
    if (this.state.heldPair === null) {
      return;
    }
    const wasTaken = this.play(REACH, dot);
    if (!wasTaken && !this.state.wires[pairIndex].includes(dot)) {
      this.cutCorner(pairIndex, dot, pointerX, pointerY);
    }
    if (this.state.phase !== "playing") {
      this.drag = null;
    }
  }

  // A finger often cuts a corner, across a square or over two triangles. The
  // wire then goes round by whichever dot between was passed nearer.
  cutCorner(pairIndex, dot, pointerX, pointerY) {
    const { positions, neighbours } = this.state.puzzle;
    const wireEnd = this.wireEnd(pairIndex);
    const stepsApart = Math.hypot(positions[wireEnd][0] - positions[dot][0], positions[wireEnd][1] - positions[dot][1]);
    if (stepsApart <= 1.1 || stepsApart >= 1.8) {
      return;
    }

    let bestDot = -1;
    let shortestDistance = Infinity;
    for (const between of neighbours[wireEnd]) {
      const isOtherSymbol = this.state.pairOfSymbol.has(between) && this.state.pairOfSymbol.get(between) !== pairIndex;
      const { puzzle } = this.state;
      const leadsOn = canConnect(puzzle, wireEnd, between) && canConnect(puzzle, between, dot);
      if (!leadsOn || isOtherSymbol || this.state.portalExits.has(between)) {
        continue;
      }
      const [betweenX, betweenY] = this.painter.dotPoint(this.state, between);
      const distance = Math.hypot(betweenX - pointerX, betweenY - pointerY);
      if (distance < shortestDistance) {
        bestDot = between;
        shortestDistance = distance;
      }
    }
    if (bestDot >= 0 && this.play(REACH, bestDot) && this.state.phase === "playing") {
      this.play(REACH, dot);
    }
  }

  // A drag ends its stroke. A tap on a symbol takes its wire off.
  onPointerEnd(event, isLifted) {
    if (this.drag === null || event.pointerId !== this.drag.pointerId) {
      return;
    }
    const { pairIndex, lastDot, hasMoved } = this.drag;
    this.drag = null;
    this.needsDrawing = true;
    if (!this.canPlay()) {
      return;
    }
    if (this.state.heldPair !== null) {
      this.play(LET_GO);
    } else if (isLifted && !hasMoved && this.state.pairOfSymbol.has(lastDot)) {
      this.play(TAKE_OFF, pairIndex, lastDot);
    }
  }

  /* ---- keyboard ----
     Arrows move, Space or Enter picks a wire up and puts it down, and
     Backspace takes one off. Returns whether the key was used. */

  onKey(event) {
    if (this.drag !== null || !this.canPlay()) {
      return false;
    }
    const direction = ARROW_DIRECTIONS[event.key];
    if (direction !== undefined) {
      this.isKeyboardUsed = true;
      this.needsDrawing = true;
      if (this.state.heldPair === null) {
        this.moveCursor(direction, event.shiftKey);
      } else {
        this.moveHeldWire(direction, event.shiftKey);
      }
      return true;
    }
    if (event.key === " " || event.key === "Enter") {
      if (!event.repeat) {
        this.pickUpOrPutDown();
      }
      return true;
    }
    if (event.key === "Backspace") {
      this.takeOffAtCursor();
      return true;
    }
    return false;
  }

  // On a diagonal board the next row's dots lie between this row's, so an
  // arrow across the rows leans to one side, and Shift leans the other way.
  leansFor(direction, isShiftHeld) {
    const { isDiagonal, isSideways } = this.state.puzzle;
    let crossesRows = direction[1] !== 0;
    if (isSideways) {
      crossesRows = direction[0] !== 0;
    }
    if (!isDiagonal || !crossesRows) {
      return { crossesRows: false, leans: [0] };
    }
    if (isShiftHeld) {
      return { crossesRows: true, leans: [-1, 1] };
    }
    return { crossesRows: true, leans: [1, -1] };
  }

  moveHeldWire(direction, isShiftHeld) {
    const pairIndex = this.state.heldPair;
    const { positions } = this.state.puzzle;
    const [startX, startY] = positions[this.wireEnd(pairIndex)];
    const { crossesRows, leans } = this.leansFor(direction, isShiftHeld);
    let stepLength = 1;
    if (crossesRows) {
      stepLength = DIAGONAL_ROW_HEIGHT;
    }

    for (const lean of leans) {
      let targetX = startX + direction[0] * stepLength;
      let targetY = startY + direction[1] * stepLength;
      if (direction[0] === 0) {
        targetX += lean / 2;
      } else {
        targetY += lean / 2;
      }
      const dot = positions.findIndex(([dotX, dotY]) => Math.hypot(dotX - targetX, dotY - targetY) < 0.1);
      if (dot >= 0 && this.play(REACH, dot)) {
        this.cursorDot = this.wireEnd(pairIndex);
        return;
      }
    }
  }

  // The next dot that way, over any gap: along the cursor's own line, or in
  // the nearest line across.
  moveCursor(direction, isShiftHeld) {
    const { positions, neighbours } = this.state.puzzle;
    const { crossesRows, leans } = this.leansFor(direction, isShiftHeld);
    let alongAxis = 0;
    if (direction[0] === 0) {
      alongAxis = 1;
    }
    const acrossAxis = 1 - alongAxis;
    const here = positions[this.cursorDot];
    let bestDot = this.cursorDot;
    let lowestCost = Infinity;

    positions.forEach((position, dot) => {
      const along = (position[alongAxis] - here[alongAxis]) * direction[alongAxis];
      const across = position[acrossAxis] - here[acrossAxis];
      const isOffLine = !crossesRows && Math.abs(across) > 0.1;
      if (neighbours[dot].length === 0 || along < 0.1 || isOffLine) {
        return;
      }
      const cost = along * 100 + Math.abs(across - leans[0] / 2);
      if (cost < lowestCost) {
        bestDot = dot;
        lowestCost = cost;
      }
    });
    this.cursorDot = bestDot;
  }

  pickUpOrPutDown() {
    this.isKeyboardUsed = true;
    this.needsDrawing = true;
    if (this.state.heldPair !== null) {
      this.play(LET_GO);
      return;
    }
    const pairIndex = pairAtDot(this.state, this.cursorDot);
    if (pairIndex >= 0 && this.play(PICK_UP, pairIndex, this.cursorDot)) {
      this.cursorDot = this.wireEnd(pairIndex);
    }
  }

  takeOffAtCursor() {
    this.isKeyboardUsed = true;
    if (this.state.heldPair !== null) {
      this.play(LET_GO);
    }
    const pairIndex = pairAtDot(this.state, this.cursorDot);
    if (pairIndex >= 0) {
      this.play(TAKE_OFF, pairIndex, this.cursorDot);
    }
  }
}
