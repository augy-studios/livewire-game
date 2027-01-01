// Draws a game on a canvas as neon tubes on a dark field. It only draws:
// taking touches and keys is board.js's job.

import { countUntilUnlocked, isFeederPair, isJoined, isLocked } from "./rules.js";
import { SYMBOLS, symbolMiddle, traceSymbol } from "./symbols.js";

export const HINT_MILLISECONDS = 3500; // how long a hint shows
export const GLOW_MILLISECONDS = 1100; // how long a solved board flashes

const PORTAL_COLOURS = ["#bff5ee", "#ffd7a3"]; // for a portal no wire goes through
const LOCKED_COLOUR = "#a8b5b2";
const WALL_RADIUS = 0.45; // of a directional symbol, in steps
const OPENING_HALF_ANGLE = 0.46; // half the gap in its wall, in radians
const LARGEST_STEP = 76; // pixels between two dots, at most

const FIELD_COLOURS = {
  plain: { background: "#0e2f2c", dark: "#070d0d", grid: "rgba(191, 245, 238, 0.32)", dots: "rgba(191, 245, 238, 0.75)", lockedFill: "#1b2827" },
  highContrast: { background: "#000000", dark: "#000000", grid: "#8a8a8a", dots: "#ffffff", lockedFill: "#000000" },
};

// A glow is many faint strokes on top of each other, each narrower. That
// costs a phone far less than a blur.
const WIRE_GLOW_WIDTHS = [4.6, 4, 3.4, 2.8, 2.3, 1.8, 1.4];
const SYMBOL_GLOW_SIZES = [1.5, 1.4, 1.3, 1.2, 1.1];

export class BoardPainter {
  constructor(canvas) {
    this.canvas = canvas;
    this.canvasContext = canvas.getContext("2d");
    this.width = 1;
    this.height = 1;
    this.step = 1; // pixels between two dots
    this.offsetX = 0;
    this.offsetY = 0;
    this.isHighContrast = false;
    this.isMotionReduced = false;
  }

  get colours() {
    if (this.isHighContrast) {
      return FIELD_COLOURS.highContrast;
    }
    return FIELD_COLOURS.plain;
  }

  // Fits the canvas to its box and the puzzle to the canvas.
  fit(state) {
    const box = this.canvas.parentElement.getBoundingClientRect();
    const pixelRatio = window.devicePixelRatio || 1;
    this.width = Math.max(1, box.width);
    this.height = Math.max(1, box.height);
    this.canvas.width = Math.round(this.width * pixelRatio);
    this.canvas.height = Math.round(this.height * pixelRatio);
    this.canvasContext.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    if (state === null) {
      return;
    }

    const { positions, neighbours } = state.puzzle;
    const usedPositions = positions.filter((position, dot) => neighbours[dot].length > 0);
    const allX = usedPositions.map((position) => position[0]);
    const allY = usedPositions.map((position) => position[1]);
    const left = Math.min(...allX);
    const right = Math.max(...allX);
    const top = Math.min(...allY);
    const bottom = Math.max(...allY);
    this.step = Math.min(this.width / (right - left + 1.15), this.height / (bottom - top + 1.15), LARGEST_STEP);
    this.offsetX = (this.width - this.step * (left + right)) / 2;
    this.offsetY = (this.height - this.step * (top + bottom)) / 2;
  }

  // Where a dot is on the canvas.
  dotPoint(state, dot) {
    const [pointX, pointY] = state.puzzle.positions[dot];
    return [this.offsetX + pointX * this.step, this.offsetY + pointY * this.step];
  }

  // Draws everything. `marks` holds what is not part of the game itself:
  //   hint          { pairIndex, dots } to show dashed, or null
  //   activePair    the wire being drawn, or -1
  //   cursorDot     where the keyboard is, or -1
  //   isCursorHeld  whether the keyboard has hold of a wire
  //   glow          0 to 1, the flash of a solved board
  //   leavingWires  wires on their way off the board, a list of
  //                 { pairIndex, dots, wasJoined, progress }, where progress
  //                 is 0 to 1 and the first dot is the last to go
  //   time          for what moves, in milliseconds
  draw(state, marks) {
    const { canvasContext } = this;
    canvasContext.globalAlpha = 1;
    canvasContext.fillStyle = this.colours.background;
    canvasContext.fillRect(0, 0, this.width, this.height);
    if (state === null) {
      return;
    }
    canvasContext.lineCap = "round";
    canvasContext.lineJoin = "round";

    this.drawGrid(state);
    this.drawPortals(state, marks);
    if (marks.hint !== null) {
      this.drawHint(state, marks.hint);
    }
    for (const leavingWire of marks.leavingWires) {
      this.drawLeavingWire(state, leavingWire);
    }
    state.wires.forEach((wire, pairIndex) => {
      if (wire.length >= 2) {
        this.drawWire(state, pairIndex, marks.glow);
      }
    });
    for (const [dot, pairIndex] of state.pairOfSymbol) {
      this.drawSymbolAt(state, dot, pairIndex, marks);
    }
    if (marks.cursorDot >= 0) {
      this.drawCursor(state, marks);
    }
  }

  drawGrid(state) {
    const { canvasContext } = this;
    canvasContext.strokeStyle = this.colours.grid;
    canvasContext.lineWidth = Math.max(1.5, this.step * 0.045);
    canvasContext.beginPath();
    state.puzzle.neighbours.forEach((nextTo, dot) => {
      for (const neighbour of nextTo) {
        if (neighbour > dot) {
          canvasContext.moveTo(...this.dotPoint(state, dot));
          canvasContext.lineTo(...this.dotPoint(state, neighbour));
        }
      }
    });
    canvasContext.stroke();

    canvasContext.fillStyle = this.colours.dots;
    state.puzzle.neighbours.forEach((nextTo, dot) => {
      if (nextTo.length > 0) {
        this.fillSmallDiamond(...this.dotPoint(state, dot), this.step * 0.07);
      }
    });
  }

  fillSmallDiamond(pointX, pointY, size) {
    const { canvasContext } = this;
    canvasContext.beginPath();
    canvasContext.moveTo(pointX, pointY - size);
    canvasContext.lineTo(pointX + size, pointY);
    canvasContext.lineTo(pointX, pointY + size);
    canvasContext.lineTo(pointX - size, pointY);
    canvasContext.closePath();
    canvasContext.fill();
  }

  // Portals are three wavering rings. The second set's have three corners, so
  // it is plain which two go together.
  drawPortals(state, marks) {
    state.puzzle.portals.forEach((portalPair, setIndex) => {
      for (const dot of portalPair) {
        const pairIndex = state.wires.findIndex((wire) => wire.includes(dot));
        let colour = PORTAL_COLOURS[setIndex];
        if (pairIndex >= 0) {
          colour = SYMBOLS[state.symbols[pairIndex]].colour;
        } else if (this.isHighContrast) {
          colour = "#ffffff";
        }
        for (let ring = 0; ring < 3; ring++) {
          this.drawPortalRing(this.dotPoint(state, dot), setIndex, ring, colour, marks.time);
        }
      }
    });
    this.canvasContext.globalAlpha = 1;
  }

  drawPortalRing([centreX, centreY], setIndex, ring, colour, time) {
    const { canvasContext } = this;
    const pointCount = 32;
    let phase = time / 900;
    if (this.isMotionReduced) {
      phase = 0;
    }
    let spinDirection = 2;
    if (ring % 2 === 1) {
      spinDirection = -2;
    }

    canvasContext.strokeStyle = colour;
    canvasContext.globalAlpha = 0.95 - ring * 0.25;
    if (this.isHighContrast) {
      canvasContext.globalAlpha = 1;
    }
    canvasContext.lineWidth = Math.max(1.25, this.step * 0.04);
    canvasContext.beginPath();
    for (let point = 0; point <= pointCount; point++) {
      const angle = (point / pointCount) * Math.PI * 2;
      let waver = 0.05 * Math.sin(angle * 8 + phase * spinDirection + ring);
      if (setIndex === 1) {
        waver = 0.16 * Math.sin(angle * 3 + Math.sin(phase) * 0.5);
      }
      const radius = this.step * (0.24 + ring * 0.08) * (1 + waver);
      const pointX = centreX + Math.cos(angle) * radius;
      const pointY = centreY + Math.sin(angle) * radius;
      if (point === 0) {
        canvasContext.moveTo(pointX, pointY);
      } else {
        canvasContext.lineTo(pointX, pointY);
      }
    }
    canvasContext.stroke();
  }

  // Makes a line through dots the current path, broken where a portal
  // carries it. `stepsShown` stops it part of the way along. Returns the dots
  // it got to, and the point where it ends.
  traceWire(state, dots, stepsShown = Infinity) {
    const { canvasContext } = this;
    const reachedDots = [];
    let stepsLeft = stepsShown;
    let endPoint = this.dotPoint(state, dots[0]);
    canvasContext.beginPath();

    for (let index = 0; index < dots.length; index++) {
      const dot = dots[index];
      const point = this.dotPoint(state, dot);
      const cameThroughPortal = index > 0 && state.portalExits.get(dot) === dots[index - 1];
      if (index === 0 || cameThroughPortal) {
        canvasContext.moveTo(...point);
      } else if (stepsLeft >= 1) {
        canvasContext.lineTo(...point);
        stepsLeft--;
      } else {
        endPoint = [
          endPoint[0] + (point[0] - endPoint[0]) * stepsLeft,
          endPoint[1] + (point[1] - endPoint[1]) * stepsLeft,
        ];
        canvasContext.lineTo(...endPoint);
        break;
      }
      endPoint = point;
      reachedDots.push(dot);
    }
    return { reachedDots, endPoint };
  }

  get wireWidth() {
    return Math.max(3, this.step * 0.11);
  }

  drawHint(state, hint) {
    const { canvasContext } = this;
    this.traceWire(state, hint.dots);
    canvasContext.setLineDash([this.step * 0.14, this.step * 0.2]);
    canvasContext.strokeStyle = SYMBOLS[state.symbols[hint.pairIndex]].colour;
    canvasContext.lineWidth = this.wireWidth;
    canvasContext.stroke();
    canvasContext.setLineDash([]);
  }

  drawWire(state, pairIndex, glow) {
    const { colour } = SYMBOLS[state.symbols[pairIndex]];
    const { reachedDots } = this.traceWire(state, state.wires[pairIndex]);
    this.strokeWire(state, reachedDots, colour, glow);
  }

  // A wire being cleared: what is left of it, with a spark where it burns
  // back towards its first dot.
  drawLeavingWire(state, { pairIndex, dots, progress }) {
    const { colour } = SYMBOLS[state.symbols[pairIndex]];
    const stepCount = dots.filter((dot, index) => index > 0 && state.portalExits.get(dot) !== dots[index - 1]).length;
    const { reachedDots, endPoint } = this.traceWire(state, dots, stepCount * (1 - progress));
    this.strokeWire(state, reachedDots, colour, 0);
    this.canvasContext.fillStyle = "#ffffff";
    this.fillSmallDiamond(...endPoint, this.wireWidth * 1.1);
  }

  // Strokes the current path as a lit wire, with a diamond on each dot.
  strokeWire(state, dots, colour, glow) {
    const { canvasContext, wireWidth } = this;
    canvasContext.strokeStyle = colour;

    if (!this.isHighContrast) {
      for (const glowWidth of WIRE_GLOW_WIDTHS) {
        canvasContext.globalAlpha = 0.075 * (1 + glow);
        canvasContext.lineWidth = wireWidth * glowWidth;
        canvasContext.stroke();
      }
    }
    canvasContext.globalAlpha = 1;
    canvasContext.lineWidth = wireWidth * (1 + 0.25 * glow);
    canvasContext.stroke();

    // A bright core makes it read as a lit tube.
    if (!this.isHighContrast) {
      canvasContext.strokeStyle = "rgba(255, 255, 255, 0.55)";
      canvasContext.lineWidth = wireWidth * 0.3;
      canvasContext.stroke();
    }
    canvasContext.fillStyle = colour;
    for (const dot of dots) {
      this.fillSmallDiamond(...this.dotPoint(state, dot), wireWidth * 1.15);
    }
  }

  // Strokes the current path as a neon tube.
  strokeAsTube(colour, lineWidth) {
    const { canvasContext } = this;
    canvasContext.strokeStyle = colour;
    if (!this.isHighContrast) {
      for (const glowWidth of WIRE_GLOW_WIDTHS) {
        canvasContext.globalAlpha = 0.07;
        canvasContext.lineWidth = lineWidth * glowWidth * 1.8;
        canvasContext.stroke();
      }
    }
    canvasContext.globalAlpha = 1;
    canvasContext.lineWidth = lineWidth;
    canvasContext.stroke();
  }

  // A symbol is an outline until its wire is joined, then it lights up.
  drawSymbolAt(state, dot, pairIndex, marks) {
    const { canvasContext } = this;
    const [pointX, pointY] = this.dotPoint(state, dot);
    const lineWidth = Math.max(2, this.step * 0.05);
    let radius = this.step * 0.31;

    const neededCount = countUntilUnlocked(state, pairIndex);
    if (neededCount > 0) {
      this.drawWall(state, dot, LOCKED_COLOUR, false);
      this.drawCounterLock(pointX, pointY, radius, lineWidth, SYMBOLS[state.symbols[pairIndex]].shape, neededCount);
      return;
    }
    if (isLocked(state, pairIndex)) {
      if (dot === state.puzzle.pairs[pairIndex][0]) {
        this.drawMeetingPoint(state, pointX, pointY, radius, lineWidth);
      } else {
        this.drawPadlock(pointX, pointY, radius, lineWidth);
      }
      return;
    }

    radius *= 1 + 0.06 * marks.glow;
    if (marks.activePair === pairIndex) {
      radius *= 1.12;
    }
    const isHinted = marks.hint !== null && marks.hint.pairIndex === pairIndex;
    if (isHinted && !this.isMotionReduced) {
      radius *= 1.1 + 0.08 * Math.sin(marks.time / 130);
    }

    const { shape, colour } = SYMBOLS[state.symbols[pairIndex]];
    // The symbol a wire is clearing towards stays lit until it gets there.
    const isWireArriving = marks.leavingWires.some(
      (leavingWire) => leavingWire.wasJoined && leavingWire.pairIndex === pairIndex && leavingWire.dots[0] === dot
    );
    const isLit = isJoined(state, pairIndex) || isWireArriving;
    this.drawWall(state, dot, colour, isLit);
    if (!isLit) {
      traceSymbol(canvasContext, shape, pointX, pointY, radius);
      this.strokeAsTube(colour, lineWidth);
      return;
    }

    canvasContext.fillStyle = colour;
    if (!this.isHighContrast) {
      for (const glowSize of SYMBOL_GLOW_SIZES) {
        canvasContext.globalAlpha = 0.085 * (1 + marks.glow);
        traceSymbol(canvasContext, shape, pointX, pointY, radius * glowSize);
        canvasContext.fill();
      }
    }
    canvasContext.globalAlpha = 1;
    traceSymbol(canvasContext, shape, pointX, pointY, radius);
    canvasContext.fill();
    canvasContext.fillStyle = "#ffffff";
    this.fillSmallDiamond(pointX, pointY, this.step * 0.1);
  }

  // The wall of a directional symbol: a ring with a gap for each way in, and an
  // arrow in the gap while there is no wire.
  drawWall(state, dot, colour, isLit) {
    const openings = state.puzzle.openings.get(dot);
    if (openings === undefined) {
      return;
    }
    const { canvasContext } = this;
    const [pointX, pointY] = this.dotPoint(state, dot);
    const wallRadius = this.step * WALL_RADIUS;
    const openingAngles = openings.map((opening) => {
      const [openingX, openingY] = this.dotPoint(state, opening);
      return Math.atan2(openingY - pointY, openingX - pointX);
    });
    openingAngles.sort((first, second) => first - second);

    // One arc from the end of each gap to the start of the next, round again
    // to the first.
    canvasContext.globalAlpha = 1;
    canvasContext.lineCap = "butt";
    openingAngles.forEach((angle, index) => {
      let nextAngle = openingAngles[0] + Math.PI * 2;
      if (index + 1 < openingAngles.length) {
        nextAngle = openingAngles[index + 1];
      }
      canvasContext.beginPath();
      canvasContext.arc(pointX, pointY, wallRadius, angle + OPENING_HALF_ANGLE, nextAngle - OPENING_HALF_ANGLE);
      // A dark edge keeps the grid from running into the wall.
      canvasContext.strokeStyle = this.colours.background;
      canvasContext.lineWidth = Math.max(5, this.step * 0.13);
      canvasContext.stroke();
      canvasContext.strokeStyle = colour;
      canvasContext.lineWidth = Math.max(2.5, this.step * 0.065);
      canvasContext.stroke();
    });
    canvasContext.lineCap = "round";

    if (!isLit) {
      for (const angle of openingAngles) {
        this.drawOpeningArrow(pointX, pointY, angle, colour);
      }
    }
  }

  // A small arrowhead in a gap, pointing in.
  drawOpeningArrow(pointX, pointY, angle, colour) {
    const { canvasContext, step } = this;
    canvasContext.save();
    canvasContext.translate(pointX, pointY);
    canvasContext.rotate(angle);
    canvasContext.beginPath();
    canvasContext.moveTo(step * 0.4, 0);
    canvasContext.lineTo(step * 0.53, -step * 0.1);
    canvasContext.lineTo(step * 0.53, step * 0.1);
    canvasContext.closePath();
    canvasContext.fillStyle = colour;
    canvasContext.fill();
    canvasContext.restore();
  }

  // A symbol behind a counter lock: grey, with how many more pairs it needs.
  drawCounterLock(pointX, pointY, radius, lineWidth, shape, neededCount) {
    const { canvasContext } = this;
    traceSymbol(canvasContext, shape, pointX, pointY, radius);
    canvasContext.fillStyle = this.colours.lockedFill;
    canvasContext.fill();
    canvasContext.strokeStyle = LOCKED_COLOUR;
    canvasContext.lineWidth = lineWidth;
    canvasContext.stroke();

    canvasContext.fillStyle = "#ffffff";
    canvasContext.font = `${Math.round(radius * 1.1)}px Jua, sans-serif`;
    canvasContext.textAlign = "center";
    canvasContext.textBaseline = "middle";
    canvasContext.fillText(String(neededCount), pointX, pointY + symbolMiddle(shape, radius) + radius * 0.06);
  }

  // Where a mix's three wires meet, until red and blue get there: half of
  // red's circle, half of blue's square, each filled in once its wire comes,
  // round a grey triangle for what they will make.
  drawMeetingPoint(state, pointX, pointY, radius, lineWidth) {
    const { canvasContext } = this;
    const { mix } = state.puzzle;
    state.puzzle.pairs.forEach((pair, pairIndex) => {
      if (!isFeederPair(state.puzzle, pairIndex)) {
        return;
      }
      const { colour } = SYMBOLS[state.symbols[pairIndex]];
      canvasContext.beginPath();
      if (pairIndex === mix.red) {
        canvasContext.arc(pointX, pointY, radius, Math.PI, Math.PI * 2);
      } else {
        canvasContext.moveTo(pointX - radius, pointY);
        canvasContext.lineTo(pointX - radius, pointY + radius);
        canvasContext.lineTo(pointX + radius, pointY + radius);
        canvasContext.lineTo(pointX + radius, pointY);
      }
      if (isJoined(state, pairIndex)) {
        canvasContext.fillStyle = colour;
        canvasContext.fill();
      }
      this.strokeAsTube(colour, lineWidth);
    });
    traceSymbol(canvasContext, "triangle", pointX, pointY, radius * 0.55);
    canvasContext.fillStyle = LOCKED_COLOUR;
    canvasContext.fill();
    canvasContext.strokeStyle = this.colours.dark;
    canvasContext.lineWidth = lineWidth * 0.8;
    canvasContext.stroke();
  }

  // Purple's other symbol until it is unlocked: a grey triangle with a lock.
  drawPadlock(pointX, pointY, radius, lineWidth) {
    const { canvasContext } = this;
    traceSymbol(canvasContext, "triangle", pointX, pointY, radius);
    canvasContext.fillStyle = this.colours.lockedFill;
    canvasContext.fill();
    canvasContext.strokeStyle = LOCKED_COLOUR;
    canvasContext.lineWidth = lineWidth;
    canvasContext.stroke();

    // The body, the shackle above it, and the keyhole.
    canvasContext.lineWidth = lineWidth * 0.8;
    canvasContext.beginPath();
    canvasContext.rect(pointX - radius * 0.28, pointY, radius * 0.56, radius * 0.42);
    canvasContext.moveTo(pointX - radius * 0.17, pointY);
    canvasContext.lineTo(pointX - radius * 0.17, pointY - radius * 0.16);
    canvasContext.arc(pointX, pointY - radius * 0.16, radius * 0.17, Math.PI, Math.PI * 2);
    canvasContext.lineTo(pointX + radius * 0.17, pointY);
    canvasContext.moveTo(pointX, pointY + radius * 0.15);
    canvasContext.lineTo(pointX, pointY + radius * 0.27);
    canvasContext.stroke();
  }

  // The keyboard's place: a dashed ring, or a whole one while it has a wire.
  drawCursor(state, marks) {
    const { canvasContext } = this;
    const [pointX, pointY] = this.dotPoint(state, marks.cursorDot);
    canvasContext.strokeStyle = "#ffffff";
    canvasContext.lineWidth = 2.5;
    if (!marks.isCursorHeld) {
      canvasContext.setLineDash([5, 4]);
    }
    canvasContext.beginPath();
    canvasContext.arc(pointX, pointY, this.step * 0.52, 0, Math.PI * 2);
    canvasContext.stroke();
    canvasContext.setLineDash([]);
  }
}
