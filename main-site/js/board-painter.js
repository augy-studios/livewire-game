// Draws a game on a canvas as neon tubes on a dark field. It only draws:
// taking touches and keys is board.js's job.

import { isFeederPair, isJoined, isLocked } from "./rules.js";
import { SYMBOLS, traceSymbol } from "./symbols.js";

export const HINT_MILLISECONDS = 3500; // how long a hint shows
export const GLOW_MILLISECONDS = 1100; // how long a solved board flashes

const PORTAL_COLOURS = ["#bff5ee", "#ffd7a3"]; // for a portal no wire goes through
const LOCKED_COLOUR = "#a8b5b2";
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
  // carries it.
  traceWire(state, dots) {
    const { canvasContext } = this;
    canvasContext.beginPath();
    dots.forEach((dot, index) => {
      const point = this.dotPoint(state, dot);
      const cameThroughPortal = index > 0 && state.portalExits.get(dot) === dots[index - 1];
      if (index === 0 || cameThroughPortal) {
        canvasContext.moveTo(...point);
      } else {
        canvasContext.lineTo(...point);
      }
    });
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
    const { canvasContext, wireWidth } = this;
    const wire = state.wires[pairIndex];
    const { colour } = SYMBOLS[state.symbols[pairIndex]];
    canvasContext.strokeStyle = colour;
    this.traceWire(state, wire);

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
    for (const dot of wire) {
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
    if (!isJoined(state, pairIndex)) {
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
    canvasContext.arc(pointX, pointY, this.step * 0.46, 0, Math.PI * 2);
    canvasContext.stroke();
    canvasContext.setLineDash([]);
  }
}
