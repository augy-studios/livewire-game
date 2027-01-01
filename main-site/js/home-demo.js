// The board at the top of the home page, which draws itself: a random puzzle
// solved one wire at a time, then another.

import { Board } from "./board.js";
import { currentView, findById, prefersReducedMotion } from "./interface.js";
import { listDrawingOrder } from "./puzzle.js";
import { LET_GO, PICK_UP, REACH, applyEntry, createGame } from "./rules.js";
import { createSeed } from "./seed.js";

const DOT_MILLISECONDS = 110;
const WIRE_MILLISECONDS = 420;
const SOLVED_MILLISECONDS = 2600;

let board = null;
let state = null;
let entries = []; // what is left to draw
let timer = 0;

// Every move that draws the solution, in order.
function listSolutionEntries(game) {
  const moves = [];
  for (const pairIndex of listDrawingOrder(game.puzzle)) {
    const wire = game.puzzle.solution[pairIndex];
    moves.push([PICK_UP, pairIndex, wire[0]]);
    for (let index = 1; index < wire.length; index++) {
      // The far side of a portal comes by itself.
      if (game.portalExits.get(wire[index]) !== wire[index - 1]) {
        moves.push([REACH, wire[index]]);
      }
    }
    moves.push([LET_GO]);
  }
  return moves;
}

function showNewPuzzle() {
  const difficulty = "medium";
  const earlyLevel = 1 + Math.floor(Math.random() * 10);
  state = createGame({ seed: createSeed(difficulty, earlyLevel), timeLimitSeconds: 0 });
  entries = listSolutionEntries(state);
  board.show(state);
}

function drawNextMove() {
  if (currentView() !== "homeView" || document.hidden) {
    timer = setTimeout(drawNextMove, 500);
    return;
  }
  if (state.phase === "over") {
    showNewPuzzle();
    timer = setTimeout(drawNextMove, WIRE_MILLISECONDS);
    return;
  }

  const move = entries.shift();
  applyEntry(state, [0, ...move]);
  board.refresh();
  let wait = DOT_MILLISECONDS;
  if (move[0] === LET_GO) {
    wait = WIRE_MILLISECONDS;
  }
  if (state.phase === "over") {
    board.celebrate();
    wait = SOLVED_MILLISECONDS;
  }
  timer = setTimeout(drawNextMove, wait);
}

export function initHomeDemo() {
  board = new Board(findById("homeBoard"), "A puzzle solving itself.");
  showNewPuzzle();
  // Without motion, the finished puzzle stands still.
  if (prefersReducedMotion()) {
    for (const move of entries) {
      applyEntry(state, [0, ...move]);
    }
    board.refresh();
    return;
  }
  clearTimeout(timer);
  timer = setTimeout(drawNextMove, WIRE_MILLISECONDS);
}
