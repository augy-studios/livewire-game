// The rules of uwuNeon. Shared by the solo game, races, replays and the API,
// so a score the server checks was made under the rules the page plays by.
//
// Pure: no page, no storage, no clock. Scores use whole numbers only, so the
// browser and the server agree to the point.
//
// A game is its setup (a seed and a time limit) and a log of what the player
// did. Everything else is worked out by playing the log back through
// applyEntry(). Changing anything here that affects a puzzle or a score means
// games finished on the old version can no longer be checked.

import { PuzzleMaker, canConnect, choosePlan } from "./puzzle.js";
import { createRandomFromText, shuffleList } from "./random.js";

/* ---- difficulties, levels and time limits ---- */

export const DIFFICULTIES = {
  easy: { id: "easy", letter: "E", label: "Easy", scorePercent: 100 },
  medium: { id: "medium", letter: "M", label: "Medium", scorePercent: 150 },
  hard: { id: "hard", letter: "H", label: "Hard", scorePercent: 200 },
};
export const DIFFICULTY_IDS = Object.keys(DIFFICULTIES);
export const HIGHEST_LEVEL = 99999;

// Seconds for a level, and what each limit does to the score. 0 is no limit.
export const TIME_LIMITS = {
  0: { label: "None", scorePercent: 100 },
  120: { label: "2 min", scorePercent: 115 },
  60: { label: "1 min", scorePercent: 130 },
  30: { label: "30 sec", scorePercent: 150 },
};

// What solving a board of each size pays, and the time within which it pays
// its whole time bonus. The same numbers as the SGBus minigame.
export const BOARD_SIZES = {
  small: { solvePoints: 50, parMilliseconds: 6000 },
  medium: { solvePoints: 100, parMilliseconds: 12000 },
  large: { solvePoints: 150, parMilliseconds: 20000 },
};

export function isDifficulty(value) {
  return DIFFICULTY_IDS.includes(value);
}

export function isTimeLimit(value) {
  return Number.isInteger(value) && TIME_LIMITS[value] !== undefined;
}

export function isLevel(value) {
  return Number.isInteger(value) && value >= 1 && value <= HIGHEST_LEVEL;
}

// The size of board a level has. Every difficulty is an endless run of
// levels, and bigger boards come up more often further along.
export function boardSizeForLevel(difficulty, level) {
  if (difficulty === "hard") {
    return "large";
  }
  if (difficulty === "medium") {
    const isLargeEarly = level > 10 && level <= 30 && level % 4 === 0;
    const isLargeLate = level > 30 && level % 2 === 0;
    if (isLargeEarly || isLargeLate) {
      return "large";
    }
    return "medium";
  }
  const isMediumEarly = level > 5 && level <= 15 && level % 3 === 0;
  const isMediumLate = level > 15 && level % 3 !== 1;
  if (isMediumEarly || isMediumLate) {
    return "medium";
  }
  return "small";
}

/* ---- the puzzle for a seed ---- */

// The eight symbols by number. A mix always uses the first three: a red
// circle and a blue square that make a purple triangle.
export const SYMBOL_COUNT = 8;
const FIRST_FREE_SYMBOL = 3;

// Puzzles already made, as a race or a replay asks for the same one often.
const madePuzzles = new Map();
const MOST_KEPT_PUZZLES = 40;

// The puzzle and the symbol of each pair for a seed. Do not change what it
// returns: it is shared between games.
export function puzzleForSeed(seed) {
  if (madePuzzles.has(seed.text)) {
    return madePuzzles.get(seed.text);
  }

  const boardSize = boardSizeForLevel(seed.difficulty, seed.level);
  const puzzleRandom = createRandomFromText(`puzzle|${seed.text}`);
  const puzzle = new PuzzleMaker(choosePlan(boardSize, puzzleRandom, seed.canHaveNewNodes), puzzleRandom).finish();
  const symbols = chooseSymbols(puzzle, createRandomFromText(`symbols|${seed.text}`));

  if (madePuzzles.size >= MOST_KEPT_PUZZLES) {
    madePuzzles.clear();
  }
  const made = { boardSize, puzzle, symbols };
  madePuzzles.set(seed.text, made);
  return made;
}

// A symbol number for every pair, no two the same.
function chooseSymbols(puzzle, random) {
  const allSymbols = Array.from({ length: SYMBOL_COUNT }, (unused, index) => index);
  let freeSymbols = shuffleList(random, allSymbols);
  if (puzzle.mix === null) {
    return puzzle.pairs.map((pair, pairIndex) => freeSymbols[pairIndex]);
  }

  freeSymbols = freeSymbols.filter((symbol) => symbol >= FIRST_FREE_SYMBOL);
  const symbols = [];
  puzzle.pairs.forEach((pair, pairIndex) => {
    if (pairIndex === puzzle.mix.red) {
      symbols.push(0);
    } else if (pairIndex === puzzle.mix.blue) {
      symbols.push(1);
    } else if (pairIndex === puzzle.mix.purple) {
      symbols.push(2);
    } else {
      symbols.push(freeSymbols.shift());
    }
  });
  return symbols;
}

/* ---- the log ----
   One entry for each thing the player did. The first number is always the
   game's own time in milliseconds, which stops while the game is paused.

     [time, PICK_UP, pair, dot]   took hold of a wire at a dot
     [time, REACH, dot]           took the held wire on, or back, to a dot
     [time, LET_GO]               let go of the held wire
     [time, TAKE_OFF, pair, dot]  tapped a symbol to take its wire off
     [time, UNDO]                 took back the last stroke, tap or hint
     [time, CLEAR]                took every wire off
     [time, HINT]                 asked for a hint
     [time, GIVE_UP]              ended the level unsolved
     [time, TIME_UP]              the time limit ran out */

export const PICK_UP = 0;
export const REACH = 1;
export const LET_GO = 2;
export const TAKE_OFF = 3;
export const UNDO = 4;
export const CLEAR = 5;
export const HINT = 6;
export const GIVE_UP = 7;
export const TIME_UP = 8;

// How many numbers each kind of entry has.
export const ENTRY_LENGTHS = {
  [PICK_UP]: 4,
  [REACH]: 3,
  [LET_GO]: 2,
  [TAKE_OFF]: 4,
  [UNDO]: 2,
  [CLEAR]: 2,
  [HINT]: 2,
  [GIVE_UP]: 2,
  [TIME_UP]: 2,
};
export const MOST_LOG_ENTRIES = 6000;

/* ---- a game ---- */

// setup: { seed, timeLimitSeconds }
export function createGame(setup) {
  const { boardSize, puzzle, symbols } = puzzleForSeed(setup.seed);

  // Which pair each symbol belongs to. Where the three wires of a mix meet,
  // the symbol is purple's.
  const pairOfSymbol = new Map();
  puzzle.pairs.forEach(([firstSymbol, secondSymbol], pairIndex) => {
    pairOfSymbol.set(firstSymbol, pairIndex);
    if (!isFeederPair(puzzle, pairIndex)) {
      pairOfSymbol.set(secondSymbol, pairIndex);
    }
  });

  const portalExits = new Map();
  for (const [firstPortal, secondPortal] of puzzle.portals) {
    portalExits.set(firstPortal, secondPortal);
    portalExits.set(secondPortal, firstPortal);
  }

  return {
    setup,
    boardSize,
    puzzle,
    symbols,
    pairOfSymbol,
    portalExits,
    wires: puzzle.pairs.map(() => []),
    heldPair: null, // the wire in hand, if any
    history: [], // the wires as they were before each stroke, for undo
    wirePoints: puzzle.pairs.map(() => null), // set the first time each is joined
    lastJoinTime: 0,
    lastTime: 0,
    hintCount: 0,
    undoCount: 0,
    strokeCount: 0,
    reachCount: 0,
    phase: "playing", // or "over"
    outcome: null, // "solved", "gaveUp" or "timeUp"
    endedAt: null,
  };
}

// Whether a wire is a mix's red or blue, which ends at purple's first symbol.
export function isFeederPair(puzzle, pairIndex) {
  if (puzzle.mix === null) {
    return false;
  }
  return pairIndex === puzzle.mix.red || pairIndex === puzzle.mix.blue;
}

// The symbol a wire has to get to, given the symbol it starts from.
function twinSymbol(state, pairIndex, startDot) {
  const [firstSymbol, secondSymbol] = state.puzzle.pairs[pairIndex];
  if (startDot === firstSymbol) {
    return secondSymbol;
  }
  return firstSymbol;
}

export function isJoined(state, pairIndex) {
  const wire = state.wires[pairIndex];
  if (wire.length < 2) {
    return false;
  }
  return twinSymbol(state, pairIndex, wire[0]) === wire[wire.length - 1];
}

export function joinedCount(state) {
  let count = 0;
  for (let pairIndex = 0; pairIndex < state.wires.length; pairIndex++) {
    if (isJoined(state, pairIndex)) {
      count++;
    }
  }
  return count;
}

// How many more pairs have to be joined before a counter lock opens. 0 for a
// pair that is open, or has no such lock.
export function countUntilUnlocked(state, pairIndex) {
  const lock = state.puzzle.counterLocks.find((counterLock) => counterLock.pairIndex === pairIndex);
  if (lock === undefined) {
    return 0;
  }
  let joinedOthers = joinedCount(state);
  if (isJoined(state, pairIndex)) {
    joinedOthers--;
  }
  return Math.max(0, lock.neededCount - joinedOthers);
}

// Whether a pair cannot be joined yet: a mix's purple, still waiting for red
// and blue, or a counter lock that has not counted down.
export function isLocked(state, pairIndex) {
  const { mix } = state.puzzle;
  if (mix !== null && pairIndex === mix.purple) {
    return !(isJoined(state, mix.red) && isJoined(state, mix.blue));
  }
  return countUntilUnlocked(state, pairIndex) > 0;
}

// The pair a dot belongs to: its symbol's, or the wire that runs over it.
// -1 for an empty dot.
export function pairAtDot(state, dot) {
  if (state.pairOfSymbol.has(dot)) {
    return state.pairOfSymbol.get(dot);
  }
  return state.wires.findIndex((wire) => wire.includes(dot));
}

/* ---- changing wires ---- */

function copyWires(wires) {
  return wires.map((wire) => wire.slice());
}

function haveWiresChanged(firstWires, secondWires) {
  return JSON.stringify(firstWires) !== JSON.stringify(secondWires);
}

// A wire comes off whenever its pair is locked again. One coming off can lock
// another, so this looks again until nothing changes.
function removeLockedWires(state) {
  let hasChanged = true;
  while (hasChanged) {
    hasChanged = false;
    state.wires.forEach((wire, pairIndex) => {
      if (wire.length > 0 && isLocked(state, pairIndex)) {
        state.wires[pairIndex] = [];
        hasChanged = true;
      }
    });
  }
}

// Keeps a wire up to one of its dots. It is never left half way through a
// portal, with the other side gone.
function shortenWire(state, pairIndex, lastKeptIndex) {
  const wire = state.wires[pairIndex];
  let keptIndex = lastKeptIndex;
  const exit = state.portalExits.get(wire[keptIndex]);
  if (exit !== undefined && wire[keptIndex + 1] === exit) {
    keptIndex++;
  }
  wire.length = keptIndex + 1;
}

// Cuts any other wire on this dot just before it. Symbols are left alone, as
// three wires of a mix share one.
function cutOtherWires(state, dot, keptPair) {
  if (state.pairOfSymbol.has(dot)) {
    return;
  }
  state.wires.forEach((wire, pairIndex) => {
    if (pairIndex === keptPair) {
      return;
    }
    const cutIndex = wire.indexOf(dot);
    if (cutIndex < 0) {
      return;
    }
    wire.length = cutIndex;
    if (cutIndex > 0) {
      const newEnd = wire[cutIndex - 1];
      const exit = state.portalExits.get(newEnd);
      if (exit !== undefined && wire[cutIndex - 2] !== exit) {
        wire.length = cutIndex - 1;
      }
    }
    if (wire.length < 2) {
      wire.length = 0;
    }
  });
}

// Takes a wire on, or back, to the next dot. Returns whether it went.
function moveWireTo(state, pairIndex, dot) {
  const { puzzle, wires } = state;
  const wire = wires[pairIndex];
  const wireEnd = wire[wire.length - 1];
  if (wire.length === 0 || dot === wireEnd) {
    return false;
  }

  // Back along itself.
  const earlierIndex = wire.indexOf(dot);
  if (earlierIndex >= 0) {
    const lengthBefore = wire.length;
    shortenWire(state, pairIndex, earlierIndex);
    removeLockedWires(state);
    return wire.length !== lengthBefore;
  }

  if (isJoined(state, pairIndex) || !canConnect(puzzle, wireEnd, dot)) {
    return false;
  }
  const isSymbol = state.pairOfSymbol.has(dot);
  if (isSymbol && twinSymbol(state, pairIndex, wire[0]) !== dot) {
    return false;
  }
  // Purple cannot cut red or blue: it would lock itself.
  const isPurple = puzzle.mix !== null && pairIndex === puzzle.mix.purple;
  if (isPurple && !isSymbol) {
    const wouldCutFeeder = wires.some((otherWire, otherPair) => isFeederPair(puzzle, otherPair) && otherWire.includes(dot));
    if (wouldCutFeeder) {
      return false;
    }
  }

  const wiresBefore = copyWires(wires);
  cutOtherWires(state, dot, pairIndex);
  wire.push(dot);
  const exit = state.portalExits.get(dot);
  if (exit !== undefined) {
    cutOtherWires(state, exit, pairIndex);
    wire.push(exit);
  }
  removeLockedWires(state);
  // Nor can a wire cut one that its own counter lock needs.
  if (state.wires[pairIndex].length === 0) {
    state.wires = wiresBefore;
    return false;
  }
  return true;
}

// How many dots of a wire follow the solution, from whichever symbol it
// starts at, and the solution in that direction.
export function compareWithSolution(state, pairIndex) {
  const wire = state.wires[pairIndex];
  let solutionWire = state.puzzle.solution[pairIndex];
  if (wire.length > 0 && solutionWire[0] !== wire[0]) {
    solutionWire = solutionWire.slice().reverse();
  }
  let correctCount = 0;
  while (correctCount < wire.length && wire[correctCount] === solutionWire[correctCount]) {
    correctCount++;
  }
  return { correctCount, solutionWire };
}

/* ---- scoring ----
   The score grows as the puzzle fills in. Every wire joined pays for its
   dots, more for a quick one and more the further along the puzzle is. What
   a wire pays is fixed the first time it is joined, so taking it off and
   putting it back earns nothing extra. Solving pays the board's points and
   up to twice that again for time. Each hint takes a quarter off. Then the
   difficulty, the level and the time limit scale all of it. Undo is free. */

export const POINTS_PER_DOT = 5;
export const MOST_SPEED_PERCENT = 50; // extra for a wire joined quickly
export const QUICK_WIRE_MILLISECONDS = 2000;
export const SLOW_WIRE_MILLISECONDS = 15000;
export const MOST_PROGRESS_PERCENT = 50; // extra for the last wires
export const MOST_TIME_BONUS_PERCENT = 200;
export const HINT_PERCENT = 25;
export const LOWEST_HINT_PERCENT = 25;
export const MOST_LEVEL_PERCENT = 100; // extra, one more for each level

function speedPercent(milliseconds) {
  const counted = Math.min(SLOW_WIRE_MILLISECONDS, Math.max(QUICK_WIRE_MILLISECONDS, milliseconds));
  const timeLeft = SLOW_WIRE_MILLISECONDS - counted;
  return 100 + Math.floor((MOST_SPEED_PERCENT * timeLeft) / (SLOW_WIRE_MILLISECONDS - QUICK_WIRE_MILLISECONDS));
}

// Sets what a wire pays, the first time it is joined.
function rewardJoinedWire(state, pairIndex, time) {
  if (state.wirePoints[pairIndex] !== null) {
    return;
  }
  const joinedBefore = joinedCount(state) - 1;
  const progressPercent = 100 + Math.floor((MOST_PROGRESS_PERCENT * joinedBefore) / state.puzzle.pairs.length);
  const dotPoints = state.puzzle.solution[pairIndex].length * POINTS_PER_DOT;
  const quickPoints = Math.floor((dotPoints * speedPercent(time - state.lastJoinTime)) / 100);
  state.wirePoints[pairIndex] = Math.floor((quickPoints * progressPercent) / 100);
  state.lastJoinTime = time;
}

// Everything that scales a game's points, as percentages.
export function scorePercents(state) {
  const { seed, timeLimitSeconds } = state.setup;
  return {
    hints: Math.max(LOWEST_HINT_PERCENT, 100 - HINT_PERCENT * state.hintCount),
    difficulty: DIFFICULTIES[seed.difficulty].scorePercent,
    level: 100 + Math.min(MOST_LEVEL_PERCENT, seed.level - 1),
    timeLimit: TIME_LIMITS[timeLimitSeconds].scorePercent,
  };
}

function scalePoints(state, points) {
  const percents = scorePercents(state);
  let scaled = points;
  for (const percent of [percents.hints, percents.difficulty, percents.level, percents.timeLimit]) {
    scaled = Math.floor((scaled * percent) / 100);
  }
  return scaled;
}

// The score so far, and how it is made up. The same function gives the final
// score once the game is over.
export function scoreGame(state) {
  let wirePoints = 0;
  for (let pairIndex = 0; pairIndex < state.wires.length; pairIndex++) {
    if (isJoined(state, pairIndex) && state.wirePoints[pairIndex] !== null) {
      wirePoints += state.wirePoints[pairIndex];
    }
  }

  let solvePoints = 0;
  let timeBonusPoints = 0;
  if (state.outcome === "solved") {
    const size = BOARD_SIZES[state.boardSize];
    const countedTime = Math.max(size.parMilliseconds, state.endedAt);
    const timeBonusPercent = Math.floor((MOST_TIME_BONUS_PERCENT * size.parMilliseconds) / countedTime);
    solvePoints = size.solvePoints;
    timeBonusPoints = Math.floor((size.solvePoints * timeBonusPercent) / 100);
  }

  return {
    score: scalePoints(state, wirePoints + solvePoints + timeBonusPoints),
    wirePoints,
    solvePoints,
    timeBonusPoints,
    percents: scorePercents(state),
  };
}

/* ---- playing ----
   Each function below handles one kind of log entry. It returns a list of
   what happened, or null if the entry is not allowed now. */

function isWholeNumberBelow(value, limit) {
  return Number.isInteger(value) && value >= 0 && value < limit;
}

function pickUpWire(state, pairIndex, dot) {
  const isKnownPlace = isWholeNumberBelow(pairIndex, state.wires.length) && isWholeNumberBelow(dot, state.puzzle.positions.length);
  if (state.heldPair !== null || !isKnownPlace || isLocked(state, pairIndex)) {
    return null;
  }
  const isOwnSymbol = state.pairOfSymbol.get(dot) === pairIndex;
  const isOnWire = state.wires[pairIndex].includes(dot);
  if (!isOwnSymbol && (!isOnWire || state.pairOfSymbol.has(dot))) {
    return null;
  }

  state.history.push(copyWires(state.wires));
  // A symbol starts its wire again. A dot along a wire takes it up from there.
  if (isOwnSymbol) {
    state.wires[pairIndex] = [dot];
  } else {
    shortenWire(state, pairIndex, state.wires[pairIndex].indexOf(dot));
  }
  removeLockedWires(state);
  state.heldPair = pairIndex;
  state.strokeCount++;
  return [{ type: "pickedUp", pairIndex }];
}

function reachDot(state, dot, time) {
  if (state.heldPair === null || !isWholeNumberBelow(dot, state.puzzle.positions.length)) {
    return null;
  }
  const pairIndex = state.heldPair;
  const lengthsBefore = state.wires.map((wire) => wire.length);
  if (!moveWireTo(state, pairIndex, dot)) {
    return null;
  }
  state.reachCount++;

  const events = [{ type: "moved", pairIndex, dot }];
  state.wires.forEach((wire, otherPair) => {
    if (otherPair !== pairIndex && wire.length < lengthsBefore[otherPair]) {
      events.push({ type: "cut", pairIndex: otherPair });
    }
  });
  if (isJoined(state, pairIndex)) {
    rewardJoinedWire(state, pairIndex, time);
    events.push({ type: "joined", pairIndex });
    if (joinedCount(state) === state.wires.length) {
      endGame(state, "solved", time);
      events.push({ type: "over", outcome: "solved" });
    }
  }
  return events;
}

// The end of a stroke. A wire that went nowhere comes off, and a stroke that
// changed nothing leaves nothing to undo.
function letGoOfWire(state) {
  if (state.heldPair === null) {
    return null;
  }
  const pairIndex = state.heldPair;
  state.heldPair = null;
  if (state.wires[pairIndex].length < 2) {
    state.wires[pairIndex] = [];
  }
  const wiresBefore = state.history[state.history.length - 1];
  if (!haveWiresChanged(wiresBefore, state.wires)) {
    state.history.pop();
  }
  return [{ type: "letGo", pairIndex }];
}

// A symbol's wire taken off. Where a mix's three wires meet, and purple has
// none of its own, red's and blue's come off.
function takeOffWire(state, pairIndex, dot) {
  const isKnownPair = isWholeNumberBelow(pairIndex, state.wires.length);
  if (state.heldPair !== null || !isKnownPair) {
    return null;
  }
  let pairsToClear = [pairIndex];
  if (state.wires[pairIndex].length < 2) {
    pairsToClear = [];
    state.wires.forEach((wire, otherPair) => {
      if (wire.includes(dot)) {
        pairsToClear.push(otherPair);
      }
    });
  }
  if (pairsToClear.length === 0) {
    return null;
  }

  state.history.push(copyWires(state.wires));
  for (const clearedPair of pairsToClear) {
    state.wires[clearedPair] = [];
  }
  removeLockedWires(state);
  return [{ type: "tookOff", pairIndex }];
}

function undoLastChange(state) {
  if (state.heldPair !== null || state.history.length === 0) {
    return null;
  }
  state.wires = state.history.pop();
  state.undoCount++;
  return [{ type: "undone" }];
}

function clearAllWires(state) {
  const isEmpty = state.wires.every((wire) => wire.length === 0);
  if (state.heldPair !== null || isEmpty) {
    return null;
  }
  state.history.push(copyWires(state.wires));
  state.wires = state.wires.map(() => []);
  return [{ type: "cleared" }];
}

// A hint cuts back every wire that has gone wrong. With none wrong, it shows
// where to start, or carry on, the next one.
function giveHint(state) {
  if (state.heldPair !== null) {
    return null;
  }
  state.hintCount++;

  const wrongPairs = [];
  state.wires.forEach((wire, pairIndex) => {
    if (wire.length > 0 && compareWithSolution(state, pairIndex).correctCount < wire.length) {
      wrongPairs.push(pairIndex);
    }
  });

  if (wrongPairs.length > 0) {
    state.history.push(copyWires(state.wires));
    for (const pairIndex of wrongPairs) {
      const { correctCount } = compareWithSolution(state, pairIndex);
      shortenWire(state, pairIndex, correctCount - 1);
      if (state.wires[pairIndex].length < 2) {
        state.wires[pairIndex] = [];
      }
    }
    removeLockedWires(state);
    return [{ type: "hint", kind: "cutBack", pairsCut: wrongPairs }];
  }

  const nextPair = state.wires.findIndex((wire, pairIndex) => !isJoined(state, pairIndex) && !isLocked(state, pairIndex));
  const startIndex = Math.max(0, state.wires[nextPair].length - 1);
  const { solutionWire } = compareWithSolution(state, nextPair);
  return [{ type: "hint", kind: "showNext", pairIndex: nextPair, dots: solutionWire.slice(startIndex, startIndex + 4) }];
}

function endGame(state, outcome, time) {
  state.phase = "over";
  state.outcome = outcome;
  state.endedAt = time;
  state.heldPair = null;
}

function giveUpGame(state, time) {
  endGame(state, "gaveUp", time);
  return [{ type: "over", outcome: "gaveUp" }];
}

function runOutOfTime(state, time) {
  const limit = state.setup.timeLimitSeconds * 1000;
  if (limit === 0 || time < limit) {
    return null;
  }
  endGame(state, "timeUp", time);
  return [{ type: "over", outcome: "timeUp" }];
}

// Plays one log entry. Returns what happened as a list of events, or null,
// with nothing changed, if the entry is not allowed.
export function applyEntry(state, entry) {
  if (state.phase !== "playing" || !Array.isArray(entry)) {
    return null;
  }
  const [time, kind, firstValue, secondValue] = entry;
  const isInOrder = Number.isInteger(time) && time >= state.lastTime;
  if (!isInOrder || ENTRY_LENGTHS[kind] !== entry.length) {
    return null;
  }
  const limit = state.setup.timeLimitSeconds * 1000;
  if (limit > 0 && time >= limit && kind !== TIME_UP) {
    return null;
  }

  let events = null;
  switch (kind) {
    case PICK_UP:
      events = pickUpWire(state, firstValue, secondValue);
      break;
    case REACH:
      events = reachDot(state, firstValue, time);
      break;
    case LET_GO:
      events = letGoOfWire(state);
      break;
    case TAKE_OFF:
      events = takeOffWire(state, firstValue, secondValue);
      break;
    case UNDO:
      events = undoLastChange(state);
      break;
    case CLEAR:
      events = clearAllWires(state);
      break;
    case HINT:
      events = giveHint(state);
      break;
    case GIVE_UP:
      events = giveUpGame(state, time);
      break;
    case TIME_UP:
      events = runOutOfTime(state, time);
      break;
    default:
      break;
  }
  if (events !== null) {
    state.lastTime = time;
  }
  return events;
}

// A game with a whole log played into it. Entries that are not allowed are
// skipped, and counted in `skippedCount`.
export function playLog(setup, log) {
  const state = createGame(setup);
  let skippedCount = 0;
  for (const entry of log) {
    if (applyEntry(state, entry) === null) {
      skippedCount++;
    }
  }
  return { state, skippedCount };
}

/* ---- races ---- */

// How many levels a race can have, and how its length scales the totals.
export const RACE_LENGTHS = {
  1: { scorePercent: 100 },
  3: { scorePercent: 110 },
  5: { scorePercent: 125 },
  10: { scorePercent: 150 },
};

export function isRaceLength(value) {
  return Number.isInteger(value) && RACE_LENGTHS[value] !== undefined;
}

export function raceTotal(roundScores, raceLength) {
  const sum = roundScores.reduce((total, score) => total + score, 0);
  return Math.floor((sum * RACE_LENGTHS[raceLength].scorePercent) / 100);
}

/* ---- checking a finished level, on the server ----
   This limits cheating, it cannot rule it out: the puzzle is made in the
   browser, so a script can solve it. What a script cannot do is claim a score
   its moves do not add up to, play faster than a hand, or play for longer
   than the server has known about the level. */

// A level can be sent for this long after it was started.
export const RUN_LIFETIME_MILLISECONDS = 6 * 60 * 60 * 1000;
// Allows for two clocks that differ a little, and for a slow request.
export const CLOCK_SLACK_MILLISECONDS = 15000;
// No hand is faster than this, on average, over a whole level.
export const FASTEST_MILLISECONDS_PER_DOT = 25;
export const FASTEST_MILLISECONDS_PER_STROKE = 120;

// Returns { reason } when a log is not a solved level played by hand, or
// { reason: null, state, result } with the score the server worked out.
// `elapsedMilliseconds` is the time the server saw pass since the start.
export function checkFinishedLevel(setup, log, durationMilliseconds, elapsedMilliseconds) {
  if (!Array.isArray(log) || log.length === 0 || log.length > MOST_LOG_ENTRIES) {
    return { reason: "badLog" };
  }
  const { state, skippedCount } = playLog(setup, log);
  if (skippedCount > 0) {
    return { reason: "badMove" };
  }
  if (state.outcome !== "solved") {
    return { reason: "notSolved" };
  }
  if (state.endedAt !== durationMilliseconds) {
    return { reason: "badDuration" };
  }
  if (durationMilliseconds > elapsedMilliseconds + CLOCK_SLACK_MILLISECONDS) {
    return { reason: "tooLong" };
  }
  const fastestTime =
    state.reachCount * FASTEST_MILLISECONDS_PER_DOT + state.strokeCount * FASTEST_MILLISECONDS_PER_STROKE;
  if (durationMilliseconds < fastestTime) {
    return { reason: "tooFast" };
  }
  return { reason: null, state, result: scoreGame(state) };
}
