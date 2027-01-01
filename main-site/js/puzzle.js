// Making puzzles. The same logic as the Live Wire minigame in SGBus Timings.
//
// How a puzzle is made: a random path through every dot is cut into wires,
// with a few dots left out between them (the holes and bites), so it can
// always be solved. Then a solver looks for any other way to join the pairs,
// and takes out a stretch of grid that way needs, until only one is left.
//
// Pure: no page, no storage, no clock. The browser and the API both use this
// file, so they always agree on what a seed looks like.
//
// Words used here:
//   dot        a place on the board, known by its number
//   pair       the two symbols that one wire has to join
//   wire       a list of dots, from one symbol to the other
//   portals    sets of two dots that are joined through the air
//   mix        red and blue wires that meet and unlock a purple one
//   openings   the only ways into a directional symbol
//   counter lock   a pair that opens once enough other pairs are joined

import { pickRandomItem } from "./random.js";

/* ---- board plans ---- */

// What a board can be. Square boards have columns and rows, and a board in
// two parts has two lots of rows. Diagonal boards are grids of triangles with
// an uneven edge. Then: how many wires, the most dots left out, the fewest
// dots in a wire (symbols counted), how many sets of portals, and whether
// there is a mix.
export const STARTER_PLAN = {
  columns: 5,
  rowsInEachPart: [5],
  wireCount: 4,
  mostGaps: 1,
  fewestDotsInWire: 4,
  portalSets: 0,
  hasMix: false,
};

export const SQUARE_PLANS = {
  medium: {
    plain: { columns: 6, rowsInEachPart: [7], wireCount: 5, mostGaps: 5, fewestDotsInWire: 4, portalSets: 0, hasMix: false },
    portals: { columns: 6, rowsInEachPart: [7], wireCount: 5, mostGaps: 5, fewestDotsInWire: 4, portalSets: 1, hasMix: false },
    mix: { columns: 6, rowsInEachPart: [7], wireCount: 6, mostGaps: 5, fewestDotsInWire: 4, portalSets: 0, hasMix: true },
  },
  large: {
    portals: { columns: 7, rowsInEachPart: [9], wireCount: 8, mostGaps: 7, fewestDotsInWire: 4, portalSets: 1, hasMix: false },
    twoPortals: { columns: 7, rowsInEachPart: [9], wireCount: 8, mostGaps: 5, fewestDotsInWire: 4, portalSets: 2, hasMix: false },
    twoParts: { columns: 7, rowsInEachPart: [4, 4], wireCount: 7, mostGaps: 3, fewestDotsInWire: 4, portalSets: 2, hasMix: false },
    mix: { columns: 7, rowsInEachPart: [9], wireCount: 8, mostGaps: 7, fewestDotsInWire: 4, portalSets: 0, hasMix: true },
  },
};

export const DIAGONAL_PLANS = {
  medium: {
    plain: { rowCount: 6, dotsInRow: [3, 6], dotsOnBoard: [25, 29], wireCount: 5, mostGaps: 2, fewestDotsInWire: 3, portalSets: 0, hasMix: false },
    portals: { rowCount: 6, dotsInRow: [3, 6], dotsOnBoard: [25, 29], wireCount: 4, mostGaps: 2, fewestDotsInWire: 3, portalSets: 1, hasMix: false },
    mix: { rowCount: 6, dotsInRow: [3, 6], dotsOnBoard: [25, 29], wireCount: 5, mostGaps: 2, fewestDotsInWire: 3, portalSets: 0, hasMix: true },
  },
  large: {
    portals: { rowCount: 7, dotsInRow: [3, 7], dotsOnBoard: [33, 39], wireCount: 6, mostGaps: 3, fewestDotsInWire: 3, portalSets: 1, hasMix: false },
    twoPortals: { rowCount: 7, dotsInRow: [3, 7], dotsOnBoard: [33, 39], wireCount: 6, mostGaps: 2, fewestDotsInWire: 3, portalSets: 2, hasMix: false },
    mix: { rowCount: 7, dotsInRow: [3, 7], dotsOnBoard: [33, 39], wireCount: 7, mostGaps: 3, fewestDotsInWire: 3, portalSets: 0, hasMix: true },
  },
};

// Directional symbols and counter locks, for Hard only. `directionalSymbols`
// is the most a board gets, and `counterLocks` how many locked pairs.
const NEW_SQUARE = { ...SQUARE_PLANS.large.portals, portalSets: 0 };
const NEW_DIAGONAL = { ...DIAGONAL_PLANS.large.portals, portalSets: 0 };
export const NEW_NODE_PLANS = {
  square: {
    directional: { ...NEW_SQUARE, directionalSymbols: 7, counterLocks: 0 },
    counter: { ...NEW_SQUARE, directionalSymbols: 0, counterLocks: 1 },
    directionalCounter: { ...NEW_SQUARE, directionalSymbols: 5, counterLocks: 1 },
    directionalPortals: { ...SQUARE_PLANS.large.portals, directionalSymbols: 5, counterLocks: 0 },
    mixCounter: { ...SQUARE_PLANS.large.mix, directionalSymbols: 0, counterLocks: 1 },
  },
  diagonal: {
    directional: { ...NEW_DIAGONAL, directionalSymbols: 6, counterLocks: 0 },
    counter: { ...NEW_DIAGONAL, directionalSymbols: 0, counterLocks: 1 },
    directionalCounter: { ...NEW_DIAGONAL, directionalSymbols: 4, counterLocks: 1 },
    directionalPortals: { ...DIAGONAL_PLANS.large.portals, directionalSymbols: 4, counterLocks: 0 },
    mixCounter: { ...DIAGONAL_PLANS.large.mix, directionalSymbols: 0, counterLocks: 1 },
  },
};
const NEW_NODE_CHANCE = 1 / 3;
const NEW_NODE_SHARES = { directional: 3, counter: 3, directionalCounter: 2, directionalPortals: 1, mixCounter: 1 };
// How often a directional symbol has a second opening, which leads nowhere.
const FALSE_OPENING_CHANCE = 0.35;
// A board of directional symbols has at least this many that block some way in.
const FEWEST_DIRECTIONAL = 3;

// How often a board is diagonal, and how often each twist comes up.
const DIAGONAL_CHANCE = 0.3;
const TWIST_SHARES = {
  medium: { plain: 4, portals: 3, mix: 3 },
  large: { portals: 7, twoPortals: 3, twoParts: 4, mix: 6 },
};

// A diagonal board is never wider than this, so its dots stay apart on a phone.
const WIDEST_DIAGONAL = 6;
// The two portals of a set are at least this many steps apart.
const PORTAL_DISTANCE = 4;
// The solver gives a puzzle up after this many steps, and another is made.
const MOST_SOLVER_STEPS = 8000;
// The distance between two rows of a diagonal board, in steps.
export const DIAGONAL_ROW_HEIGHT = Math.sqrt(3) / 2;

// Each twist takes up its share of a line, and a random point picks one.
function pickTwist(plans, shares, random) {
  const twistNames = Object.keys(plans);
  let totalShares = 0;
  for (const twistName of twistNames) {
    totalShares += shares[twistName];
  }

  let remaining = random() * totalShares;
  for (const twistName of twistNames) {
    remaining -= shares[twistName];
    if (remaining < 0) {
      return plans[twistName];
    }
  }
  return plans[twistNames[0]];
}

// The plan for a board of one size: "small", "medium" or "large". With
// `canHaveNewNodes`, one board in three has directional symbols, a counter
// lock, or both.
export function choosePlan(size, random, canHaveNewNodes = false) {
  if (size === "small") {
    return STARTER_PLAN;
  }
  if (canHaveNewNodes && random() < NEW_NODE_CHANCE) {
    if (random() < DIAGONAL_CHANCE) {
      return pickTwist(NEW_NODE_PLANS.diagonal, NEW_NODE_SHARES, random);
    }
    return pickTwist(NEW_NODE_PLANS.square, NEW_NODE_SHARES, random);
  }

  let plans = SQUARE_PLANS[size];
  if (random() < DIAGONAL_CHANCE) {
    plans = DIAGONAL_PLANS[size];
  }
  return pickTwist(plans, TWIST_SHARES[size], random);
}

/* ---- small helpers ---- */

// One number for the stretch of grid between two dots, whichever way round.
function edgeKey(firstDot, secondDot) {
  if (firstDot < secondDot) {
    return firstDot * 1000 + secondDot;
  }
  return secondDot * 1000 + firstDot;
}

function reversedCopy(list) {
  return list.slice().reverse();
}

function lastItem(list) {
  return list[list.length - 1];
}

// The list as it is, or backwards, at the toss of a coin.
function maybeReversed(list, random) {
  if (random() < 0.5) {
    return list;
  }
  return reversedCopy(list);
}

// Whether the second dot is fewer than `steps` steps from the first.
function isWithinSteps(neighbours, firstDot, secondDot, steps) {
  let frontier = [firstDot];
  const visited = new Set(frontier);

  for (let step = 0; step < steps; step++) {
    if (frontier.includes(secondDot)) {
      return true;
    }
    const nextFrontier = [];
    for (const dot of frontier) {
      for (const neighbour of neighbours[dot]) {
        if (!visited.has(neighbour)) {
          visited.add(neighbour);
          nextFrontier.push(neighbour);
        }
      }
    }
    frontier = nextFrontier;
  }
  return false;
}

/* ---- empty boards ----
   positions   where each dot is, one step apart
   neighbours  the dots next to each dot
   plainPaths  for each part of the board, a simple path through every dot */

// A board of squares, in one part, or in two with a row's gap between.
function buildSquareBoard(plan) {
  const { columns, rowsInEachPart } = plan;
  const positions = [];
  const neighbours = [];
  const plainPaths = [];
  let topRow = 0;

  for (const rowCount of rowsInEachPart) {
    const firstDot = positions.length;
    const path = [];

    for (let row = 0; row < rowCount; row++) {
      for (let column = 0; column < columns; column++) {
        const dot = firstDot + row * columns + column;
        const nextTo = [];
        if (row > 0) {
          nextTo.push(dot - columns);
        }
        if (column + 1 < columns) {
          nextTo.push(dot + 1);
        }
        if (row + 1 < rowCount) {
          nextTo.push(dot + columns);
        }
        if (column > 0) {
          nextTo.push(dot - 1);
        }
        positions.push([column, topRow + row]);
        neighbours.push(nextTo);

        // To and fro: every other row runs right to left.
        let pathColumn = column;
        if (row % 2 === 1) {
          pathColumn = columns - 1 - column;
        }
        path.push(firstDot + row * columns + pathColumn);
      }
    }

    plainPaths.push(path);
    topRow += rowCount + 1;
  }

  return { positions, neighbours, plainPaths, isDiagonal: false, isSideways: false };
}

// The left and right end of every row of a diagonal board, in half steps.
// Each row is half a step off the last. At one end, by turns, it is only
// that half step, so a to and fro path can turn there. The other end goes
// where it likes, which gives the board its uneven edge.
function chooseRowSpans(plan, random) {
  const [fewestInRow, mostInRow] = plan.dotsInRow;
  const firstRowDots = fewestInRow - 1 + Math.floor(random() * (mostInRow - fewestInRow + 1));
  const rowSpans = [[0, 2 * firstRowDots]];

  // The coin for the turning side is tossed after the first row is chosen.
  let side = 1;
  if (random() < 0.5) {
    side = 0;
  }

  for (let row = 1; row < plan.rowCount; row++) {
    let turningStep = 1;
    if (random() < 0.5) {
      turningStep = -1;
    }
    const freeStep = [-3, -1, 1, 3][Math.floor(random() * 4)];
    const [previousLeft, previousRight] = rowSpans[row - 1];
    if ((row + side) % 2 === 1) {
      rowSpans.push([previousLeft + turningStep, previousRight + freeStep]);
    } else {
      rowSpans.push([previousLeft + freeStep, previousRight + turningStep]);
    }
  }
  return { rowSpans, side };
}

// A board of triangles with an uneven edge. Half of them go in columns
// instead of rows. Tries again until the board is a good size.
function buildDiagonalBoard(plan, random) {
  const [fewestInRow, mostInRow] = plan.dotsInRow;
  const [fewestDots, mostDots] = plan.dotsOnBoard;

  for (;;) {
    const { rowSpans, side } = chooseRowSpans(plan, random);
    const leftEdge = Math.min(...rowSpans.map((span) => span[0]));
    const rightEdge = Math.max(...rowSpans.map((span) => span[1]));
    const rowLengths = rowSpans.map(([left, right]) => (right - left) / 2 + 1);
    const dotCount = rowLengths.reduce((total, length) => total + length, 0);

    const isTooWide = rightEdge - leftEdge > WIDEST_DIAGONAL * 2;
    const isWrongSize = dotCount < fewestDots || dotCount > mostDots;
    const hasBadRow = rowLengths.some((length) => length < fewestInRow || length > mostInRow);
    if (isTooWide || isWrongSize || hasBadRow) {
      continue;
    }

    const isSideways = random() < 0.5;
    return placeDiagonalDots(rowSpans, leftEdge, side, isSideways);
  }
}

// Gives every dot of a diagonal board its number, place and neighbours.
function placeDiagonalDots(rowSpans, leftEdge, side, isSideways) {
  const positions = [];
  const path = [];
  const dotAtPlace = new Map();

  rowSpans.forEach(([left, right], row) => {
    const dotsInThisRow = [];
    for (let halfStep = left; halfStep <= right; halfStep += 2) {
      const dot = positions.length;
      dotAtPlace.set(row * 100 + halfStep - leftEdge, dot);
      dotsInThisRow.push(dot);
      const along = (halfStep - leftEdge) / 2;
      const across = row * DIAGONAL_ROW_HEIGHT;
      if (isSideways) {
        positions.push([across, along]);
      } else {
        positions.push([along, across]);
      }
    }
    if ((row + 1 + side) % 2 === 1) {
      dotsInThisRow.reverse();
    }
    path.push(...dotsInThisRow);
  });

  // The six ways to a neighbour, as half steps along and rows across.
  const directions = [[-1, -1], [1, -1], [2, 0], [1, 1], [-1, 1], [-2, 0]];
  const neighbours = [];
  rowSpans.forEach(([left, right], row) => {
    for (let halfStep = left; halfStep <= right; halfStep += 2) {
      const nextTo = [];
      for (const [alongStep, rowStep] of directions) {
        const place = halfStep + alongStep - leftEdge;
        if (place < 0) {
          continue;
        }
        const neighbour = dotAtPlace.get((row + rowStep) * 100 + place);
        if (neighbour !== undefined) {
          nextTo.push(neighbour);
        }
      }
      neighbours.push(nextTo);
    }
  });

  return { positions, neighbours, plainPaths: [path], isDiagonal: true, isSideways };
}

/* ---- ways in ---- */

// Whether a wire can go between two dots: the grid joins them, and neither is
// a directional symbol with no opening on that side.
export function canConnect(puzzle, firstDot, secondDot) {
  if (!puzzle.neighbours[firstDot].includes(secondDot)) {
    return false;
  }
  const firstOpenings = puzzle.openings.get(firstDot);
  const secondOpenings = puzzle.openings.get(secondDot);
  const canLeave = firstOpenings === undefined || firstOpenings.includes(secondDot);
  const canEnter = secondOpenings === undefined || secondOpenings.includes(firstDot);
  return canLeave && canEnter;
}

// The pairs in an order they can be drawn in: whatever is locked comes after
// what unlocks it.
export function listDrawingOrder(puzzle) {
  const counterPairs = puzzle.counterLocks.map((lock) => lock.pairIndex);
  function lateness(pairIndex) {
    if (counterPairs.includes(pairIndex)) {
      return 2;
    }
    if (puzzle.mix !== null && puzzle.mix.purple === pairIndex) {
      return 1;
    }
    return 0;
  }
  const order = puzzle.pairs.map((pair, pairIndex) => pairIndex);
  return order.sort((first, second) => lateness(first) - lateness(second));
}

/* ---- the solver ---- */

// Every way to join all the pairs with no two wires on one dot, up to
// `mostAnswers` of them. Returns null if it takes too many steps.
export function findSolutions(puzzle, mostAnswers) {
  const { pairs, portals } = puzzle;
  // With directional symbols, only the ways their openings leave.
  let { neighbours } = puzzle;
  if (puzzle.openings.size > 0) {
    neighbours = puzzle.neighbours.map((nextTo, dot) => nextTo.filter((neighbour) => canConnect(puzzle, dot, neighbour)));
  }
  const dotCount = neighbours.length;
  const pairCount = pairs.length;
  const isUsed = new Uint8Array(dotCount);
  const lastVisit = new Int32Array(dotCount);
  const waitingDots = new Int32Array(dotCount * 2);

  // Where each portal leads, or -1 for an ordinary dot.
  const portalExit = new Int32Array(dotCount).fill(-1);
  for (const [firstPortal, secondPortal] of portals) {
    portalExit[firstPortal] = secondPortal;
    portalExit[secondPortal] = firstPortal;
  }
  for (const [firstSymbol, secondSymbol] of pairs) {
    isUsed[firstSymbol] = 1;
    isUsed[secondSymbol] = 1;
  }

  let visitNumber = 0;
  let stepCount = 0;
  const solutions = [];
  const wires = pairs.map(([firstSymbol]) => [firstSymbol]);

  // Whether this pair could still be joined if it had the board to itself.
  function canReachTwin(pairIndex, startDot) {
    const twin = pairs[pairIndex][1];
    let waitingCount = 0;
    visitNumber++;
    lastVisit[startDot] = visitNumber;
    waitingDots[waitingCount++] = startDot;

    while (waitingCount > 0) {
      const dot = waitingDots[--waitingCount];
      for (const neighbour of neighbours[dot]) {
        if (neighbour === twin) {
          return true;
        }
        if (isUsed[neighbour] || lastVisit[neighbour] === visitNumber) {
          continue;
        }
        lastVisit[neighbour] = visitNumber;
        waitingDots[waitingCount++] = neighbour;
      }
      const exit = portalExit[dot];
      if (exit >= 0 && dot !== startDot && !isUsed[exit] && lastVisit[exit] !== visitNumber) {
        lastVisit[exit] = visitNumber;
        waitingDots[waitingCount++] = exit;
      }
    }
    return false;
  }

  // Whether every pair still open can be joined on its own.
  function canFinishFrom(currentPair) {
    for (let pairIndex = currentPair; pairIndex < pairCount; pairIndex++) {
      let startDot = pairs[pairIndex][0];
      if (pairIndex === currentPair) {
        startDot = lastItem(wires[pairIndex]);
      }
      if (!canReachTwin(pairIndex, startDot)) {
        return false;
      }
    }
    return true;
  }

  // Takes the current pair's wire one dot further, every way there is.
  function extendWire(pairIndex) {
    if (solutions.length >= mostAnswers || stepCount > MOST_SOLVER_STEPS) {
      return;
    }
    stepCount++;
    if (!canFinishFrom(pairIndex)) {
      return;
    }

    const wire = wires[pairIndex];
    const wireEnd = lastItem(wire);
    for (const neighbour of neighbours[wireEnd]) {
      if (neighbour === pairs[pairIndex][1]) {
        // Joined: on to the next pair, or that was the last one.
        wire.push(neighbour);
        if (pairIndex + 1 === pairCount) {
          solutions.push(wires.map((finishedWire) => finishedWire.slice()));
        } else {
          extendWire(pairIndex + 1);
        }
        wire.pop();
      } else if (!isUsed[neighbour]) {
        const exit = portalExit[neighbour];
        const isPortal = exit >= 0;
        if (isPortal && isUsed[exit]) {
          continue;
        }
        isUsed[neighbour] = 1;
        wire.push(neighbour);
        if (isPortal) {
          isUsed[exit] = 1;
          wire.push(exit);
        }
        extendWire(pairIndex);
        if (isPortal) {
          isUsed[exit] = 0;
          wire.pop();
        }
        isUsed[neighbour] = 0;
        wire.pop();
      }
    }
  }

  extendWire(0);
  if (stepCount > MOST_SOLVER_STEPS) {
    return null;
  }
  return solutions;
}

/* ---- cutting a path into wires ---- */

// A random path through every dot of a part of the board: the plain path,
// shuffled by "backbites". An end reaches over to a neighbour, and the path
// from there turns round.
function shufflePath(neighbours, plainPath, random) {
  const path = plainPath.slice();
  const dotCount = path.length;
  const lastIndex = dotCount - 1;
  const indexOfDot = new Map(path.map((dot, index) => [dot, index]));

  function reverseStretch(fromIndex, toIndex) {
    let low = fromIndex;
    let high = toIndex;
    while (low < high) {
      const heldDot = path[low];
      path[low] = path[high];
      path[high] = heldDot;
      indexOfDot.set(path[low], low);
      indexOfDot.set(path[high], high);
      low++;
      high--;
    }
  }

  for (let round = 0; round < dotCount * 12; round++) {
    const isFromStart = random() < 0.5;
    let endDot = path[lastIndex];
    if (isFromStart) {
      endDot = path[0];
    }
    const reachedDot = pickRandomItem(random, neighbours[endDot]);
    const reachedIndex = indexOfDot.get(reachedDot);
    if (isFromStart) {
      if (reachedIndex > 1) {
        reverseStretch(0, reachedIndex - 1);
      }
    } else if (reachedIndex < lastIndex - 1) {
      reverseStretch(reachedIndex + 1, lastIndex);
    }
  }
  return path;
}

// Cuts the paths into pieces at random, leaving a few dots out here and
// there between them: holes, and bites out of the edge.
function cutPathsIntoPieces(plan, paths, random) {
  const pieceCount = plan.wireCount + plan.portalSets;
  const dotCount = paths.reduce((total, path) => total + path.length, 0);
  const pieces = [];
  let gapsLeft = Math.floor(random() * (plan.mostGaps + 1));
  let piecesLeft = pieceCount;

  paths.forEach((path, partIndex) => {
    const isLastPath = partIndex === paths.length - 1;
    let piecesHere = Math.round((pieceCount * path.length) / dotCount);
    let gapsHere = Math.floor(gapsLeft / 2);
    if (isLastPath) {
      piecesHere = piecesLeft;
      gapsHere = gapsLeft;
    }
    piecesLeft -= piecesHere;
    gapsLeft -= gapsHere;

    // The dots left out before each piece, up to three together.
    const skippedBefore = Array(piecesHere + 1).fill(0);
    let gapsToPlace = gapsHere;
    while (gapsToPlace > 0) {
      const run = Math.min(gapsToPlace, 1 + Math.floor(random() * 3));
      skippedBefore[Math.floor(random() * (piecesHere + 1))] += run;
      gapsToPlace -= run;
    }

    // Every piece gets the fewest dots it may have, then the rest at random.
    const pieceLengths = Array(piecesHere).fill(plan.fewestDotsInWire);
    let spareDots = path.length - gapsHere - piecesHere * plan.fewestDotsInWire;
    while (spareDots > 0) {
      pieceLengths[Math.floor(random() * piecesHere)]++;
      spareDots--;
    }

    let position = 0;
    for (let pieceIndex = 0; pieceIndex < piecesHere; pieceIndex++) {
      position += skippedBefore[pieceIndex];
      pieces.push({ partIndex, dots: path.slice(position, position + pieceLengths[pieceIndex]) });
      position += pieceLengths[pieceIndex];
    }
  });
  return pieces;
}

// Joins pieces two by two through portals: each set makes two pieces one
// wire, across the gap where the board is in two parts. Returns null if two
// portals would be too close to be any use.
function joinPiecesByPortals(plan, pieces, partCount, neighbours, random) {
  let freePieces = pieces;
  const portals = [];
  const wires = [];

  for (let set = 0; set < plan.portalSets; set++) {
    const firstPiece = pickRandomItem(random, freePieces);
    freePieces = freePieces.filter((piece) => piece !== firstPiece);

    const possiblePartners = freePieces.filter((piece) => partCount < 2 || piece.partIndex !== firstPiece.partIndex);
    if (possiblePartners.length === 0) {
      return null;
    }
    const secondPiece = pickRandomItem(random, possiblePartners);
    freePieces = freePieces.filter((piece) => piece !== secondPiece);

    const firstDots = maybeReversed(firstPiece.dots, random);
    const secondDots = maybeReversed(secondPiece.dots, random);
    const portalPair = [lastItem(firstDots), secondDots[0]];
    if (isWithinSteps(neighbours, portalPair[0], portalPair[1], PORTAL_DISTANCE)) {
      return null;
    }
    portals.push(portalPair);
    wires.push([...firstDots, ...secondDots]);
  }
  return { freePieces, portals, wires };
}

// Every way to make a mix: a purple piece, and at one end of it the ends of
// two others, which become red and blue.
function listMixChoices(pieces, neighbours) {
  const choices = [];
  for (const purplePiece of pieces) {
    for (const purpleDots of [purplePiece.dots, reversedCopy(purplePiece.dots)]) {
      const meetingDot = purpleDots[0];
      const arms = [];
      for (const piece of pieces) {
        if (piece === purplePiece) {
          continue;
        }
        for (const armDots of [piece.dots, reversedCopy(piece.dots)]) {
          const endsNextToMeeting = neighbours[meetingDot].includes(lastItem(armDots));
          const startsNextToMeeting = neighbours[meetingDot].includes(armDots[0]);
          if (endsNextToMeeting && !startsNextToMeeting) {
            arms.push({ piece, dots: armDots });
          }
        }
      }
      for (const redArm of arms) {
        for (const blueArm of arms) {
          if (redArm.piece !== blueArm.piece) {
            choices.push({ purplePiece, purpleDots, redArm, blueArm });
          }
        }
      }
    }
  }
  return choices;
}

// How many times a wire passes next to itself. Each of those shortcuts has to
// lose its stretch of grid, so the fewer the better.
function countShortcuts(wires, neighbours) {
  let shortcutCount = 0;
  for (const wire of wires) {
    const indexOfDot = new Map(wire.map((dot, index) => [dot, index]));
    for (const [dot, index] of indexOfDot) {
      for (const neighbour of neighbours[dot]) {
        if (indexOfDot.get(neighbour) > index + 1) {
          shortcutCount++;
        }
      }
    }
  }
  return shortcutCount;
}

// The paths made into a full set of wires, or null if this cut will not do.
function cutIntoWires(plan, paths, neighbours, random) {
  const pieces = cutPathsIntoPieces(plan, paths, random);
  const joined = joinPiecesByPortals(plan, pieces, paths.length, neighbours, random);
  if (joined === null) {
    return null;
  }
  let { freePieces } = joined;
  const { portals, wires } = joined;

  let mix = null;
  if (plan.hasMix) {
    const choices = listMixChoices(freePieces, neighbours);
    if (choices.length === 0) {
      return null;
    }
    const choice = pickRandomItem(random, choices);
    const meetingDot = choice.purpleDots[0];
    const takenPieces = [choice.purplePiece, choice.redArm.piece, choice.blueArm.piece];
    freePieces = freePieces.filter((piece) => !takenPieces.includes(piece));
    mix = { red: wires.length, blue: wires.length + 1, purple: wires.length + 2 };
    wires.push([...choice.redArm.dots, meetingDot]);
    wires.push([...choice.blueArm.dots, meetingDot]);
    wires.push(choice.purpleDots);
  }

  for (const piece of freePieces) {
    wires.push(piece.dots);
  }

  // Two symbols side by side would make a pair with nothing to solve.
  if (wires.some((wire) => neighbours[wire[0]].includes(lastItem(wire)))) {
    return null;
  }
  return { wires, portals, mix, shortcutCount: countShortcuts(wires, neighbours) };
}

/* ---- directional symbols and counter locks ---- */

// Gives some symbols walls, with an opening where the answer goes in, and
// now and then a second one that leads nowhere. A mix's meeting point is left
// alone, as three wires go in there.
function addOpenings(puzzle, mostSymbols, random) {
  const choices = [];
  puzzle.solution.forEach((wire, pairIndex) => {
    const isInMix = puzzle.mix !== null && Object.values(puzzle.mix).includes(pairIndex);
    if (!isInMix) {
      choices.push({ symbol: wire[0], wayIn: wire[1] });
      choices.push({ symbol: lastItem(wire), wayIn: wire[wire.length - 2] });
    }
  });
  // A wall only matters where there are other ways in.
  let worthwhile = choices.filter(({ symbol }) => puzzle.neighbours[symbol].length >= 3);
  const allSymbols = new Set(puzzle.pairs.flat());

  while (worthwhile.length > 0 && puzzle.openings.size < mostSymbols) {
    const choice = pickRandomItem(random, worthwhile);
    worthwhile = worthwhile.filter((other) => other !== choice);
    const openings = [choice.wayIn];
    const falseWaysIn = puzzle.neighbours[choice.symbol].filter((dot) => dot !== choice.wayIn && !allSymbols.has(dot));
    if (random() < FALSE_OPENING_CHANCE && falseWaysIn.length > 0) {
      openings.push(pickRandomItem(random, falseWaysIn));
    }
    puzzle.openings.set(choice.symbol, openings);
  }
}

// Once the grid is final: no opening onto a stretch that was taken out, and no
// walls that block nothing.
function tidyOpenings(puzzle) {
  for (const [symbol, openings] of puzzle.openings) {
    const nextTo = puzzle.neighbours[symbol];
    const openingsLeft = openings.filter((dot) => nextTo.includes(dot));
    if (openingsLeft.length === nextTo.length) {
      puzzle.openings.delete(symbol);
    } else {
      puzzle.openings.set(symbol, openingsLeft);
    }
  }
}

// Locks a pair until at least half of the others, but not all, are joined.
function addCounterLocks(puzzle, lockCount, random) {
  let freePairs = puzzle.pairs.map((pair, pairIndex) => pairIndex);
  if (puzzle.mix !== null) {
    freePairs = freePairs.filter((pairIndex) => !Object.values(puzzle.mix).includes(pairIndex));
  }
  const fewestNeeded = Math.ceil(puzzle.pairs.length / 2);
  const mostNeeded = puzzle.pairs.length - 2;

  for (let lockNumber = 0; lockNumber < lockCount; lockNumber++) {
    const pairIndex = pickRandomItem(random, freePairs);
    freePairs = freePairs.filter((freePair) => freePair !== pairIndex);
    const neededCount = fewestNeeded + Math.floor(random() * (mostNeeded - fewestNeeded + 1));
    puzzle.counterLocks.push({ pairIndex, neededCount });
  }
}

/* ---- the puzzle maker ---- */

// Makes a puzzle one try at a time, so a slow phone never stops for long:
// call tryOnce() until it returns true, then read `puzzle`. Of a few tries,
// it keeps the one that lost the least of its grid. A diagonal board gets
// fewer tries, or its wires come out too straight.
//
// A finished puzzle has:
//   positions     where each dot is
//   neighbours    the dots each dot is joined to (a dot left out has none)
//   pairs         the two symbols of each wire
//   portals       sets of two dots
//   mix           null, or which wires are { red, blue, purple }. Red and
//                 blue both end at purple's first symbol
//   openings      for each directional symbol, the dots it can be entered
//                 from
//   counterLocks  locked pairs, each { pairIndex, neededCount }: how many
//                 other pairs have to be joined first
//   solution      its one answer, a list of wires
//   removedCount  how many stretches of grid were taken out
//   isDiagonal, isSideways
export class PuzzleMaker {
  constructor(plan, random) {
    const isDiagonal = plan.rowCount !== undefined;
    this.plan = plan;
    this.random = random;
    this.squareBoard = null;
    this.triesWanted = 6;
    this.cutsInTry = 12;
    if (!isDiagonal) {
      this.squareBoard = buildSquareBoard(plan);
      this.triesWanted = 12;
      this.cutsInTry = 40;
    }
    this.puzzle = null;
    this.triesMade = 0;
  }

  get isDone() {
    return this.triesMade >= this.triesWanted && this.puzzle !== null;
  }

  // The best of many random cuts: the one with the fewest shortcuts.
  chooseBestCut(board) {
    let bestCut = null;
    let paths = null;
    for (let cutNumber = 0; cutNumber < this.cutsInTry; cutNumber++) {
      if (cutNumber % 8 === 0) {
        paths = board.plainPaths.map((plainPath) => shufflePath(board.neighbours, plainPath, this.random));
      }
      const cut = cutIntoWires(this.plan, paths, board.neighbours, this.random);
      if (cut !== null && (bestCut === null || cut.shortcutCount < bestCut.shortcutCount)) {
        bestCut = cut;
      }
    }
    return bestCut;
  }

  // One try. Returns true once there is a puzzle and enough tries were made.
  tryOnce() {
    if (this.isDone) {
      return true;
    }
    this.triesMade++;

    let board = this.squareBoard;
    if (board === null) {
      board = buildDiagonalBoard(this.plan, this.random);
    }
    const cut = this.chooseBestCut(board);
    if (cut === null) {
      return this.isDone;
    }
    if (this.puzzle !== null && cut.shortcutCount >= this.puzzle.removedCount) {
      return this.isDone;
    }

    const puzzle = buildPuzzleFromCut(board, cut);
    const { directionalSymbols = 0, counterLocks = 0 } = this.plan;
    if (directionalSymbols > 0) {
      addOpenings(puzzle, directionalSymbols, this.random);
    }
    let mostRemovals = Infinity;
    if (this.puzzle !== null) {
      mostRemovals = this.puzzle.removedCount;
    }
    if (!removeOtherSolutions(puzzle, mostRemovals)) {
      return this.isDone;
    }
    tidyOpenings(puzzle);
    if (directionalSymbols > 0 && puzzle.openings.size < FEWEST_DIRECTIONAL) {
      return this.isDone;
    }
    if (counterLocks > 0) {
      addCounterLocks(puzzle, counterLocks, this.random);
    }
    this.puzzle = puzzle;
    return this.isDone;
  }

  // Every try in one go, for the server and for tests.
  finish() {
    while (!this.isDone) {
      this.tryOnce();
    }
    return this.puzzle;
  }
}

// A puzzle from a board and its wires, before any grid is taken out.
function buildPuzzleFromCut(board, cut) {
  const dotsInUse = new Set(cut.wires.flat());
  const neighbours = board.neighbours.map((nextTo, dot) => {
    if (!dotsInUse.has(dot)) {
      return [];
    }
    return nextTo.filter((neighbour) => dotsInUse.has(neighbour));
  });

  return {
    positions: board.positions,
    isDiagonal: board.isDiagonal,
    isSideways: board.isSideways,
    portals: cut.portals,
    mix: cut.mix,
    openings: new Map(),
    counterLocks: [],
    solution: cut.wires,
    removedCount: 0,
    neighbours,
    pairs: cut.wires.map((wire) => [wire[0], lastItem(wire)]),
  };
}

// While the solver finds another answer, takes out the stretch of grid that
// most of the other answers need and the real one does not. Returns false if
// that cannot be done, or costs `mostRemovals` stretches or more.
function removeOtherSolutions(puzzle, mostRemovals) {
  const solutionEdges = new Set();
  for (const wire of puzzle.solution) {
    for (let index = 1; index < wire.length; index++) {
      solutionEdges.add(edgeKey(wire[index - 1], wire[index]));
    }
  }

  for (;;) {
    const answers = findSolutions(puzzle, 6);
    if (answers === null) {
      return false;
    }

    const timesNeeded = new Map();
    for (const answer of answers) {
      for (const wire of answer) {
        for (let index = 1; index < wire.length; index++) {
          const edge = edgeKey(wire[index - 1], wire[index]);
          const isOnGrid = puzzle.neighbours[wire[index - 1]].includes(wire[index]);
          if (!solutionEdges.has(edge) && isOnGrid) {
            let count = 0;
            if (timesNeeded.has(edge)) {
              count = timesNeeded.get(edge);
            }
            timesNeeded.set(edge, count + 1);
          }
        }
      }
    }

    // Nothing to take out: either this is the only answer, or another one
    // runs along the real wires' own stretches and the puzzle is no good.
    if (timesNeeded.size === 0) {
      return answers.length === 1;
    }

    let mostNeededEdge = null;
    let highestCount = 0;
    for (const [edge, count] of timesNeeded) {
      if (count > highestCount) {
        mostNeededEdge = edge;
        highestCount = count;
      }
    }
    const firstDot = Math.floor(mostNeededEdge / 1000);
    const secondDot = mostNeededEdge % 1000;
    puzzle.neighbours[firstDot] = puzzle.neighbours[firstDot].filter((dot) => dot !== secondDot);
    puzzle.neighbours[secondDot] = puzzle.neighbours[secondDot].filter((dot) => dot !== firstDot);
    puzzle.removedCount++;
    if (puzzle.removedCount >= mostRemovals) {
      return false;
    }
  }
}
