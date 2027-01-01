// Turns a level's log into steps a person can follow. A whole stroke, from
// picking a wire up to letting go, is one step, and so is each tap, undo and
// hint. Every step has a caption, and is marked if it went wrong.

import {
  CLEAR,
  HINT,
  LET_GO,
  PICK_UP,
  REACH,
  TAKE_OFF,
  UNDO,
  applyEntry,
  compareWithSolution,
  createGame,
  isJoined,
  scoreGame,
} from "./rules.js";
import { SYMBOLS } from "./symbols.js";

function symbolName(state, pairIndex) {
  return SYMBOLS[state.symbols[pairIndex]].name;
}

// Describes a finished stroke, and says whether it left the answer.
function describeStroke(state, pairIndex, cutPairs) {
  const name = symbolName(state, pairIndex);
  const wire = state.wires[pairIndex];
  if (wire.length < 2) {
    return { caption: `Took the ${name} wire back.`, mark: "plain" };
  }
  let caption = `Drew the ${name} wire.`;
  if (isJoined(state, pairIndex)) {
    caption = `Joined the ${name}.`;
  }
  if (cutPairs.size > 0) {
    const cutNames = [...cutPairs].map((cutPair) => symbolName(state, cutPair));
    caption += ` That cut the ${cutNames.join(" and the ")}.`;
  }
  if (compareWithSolution(state, pairIndex).correctCount < wire.length) {
    return { caption: `${caption} This is not its way.`, mark: "wrong" };
  }
  return { caption, mark: "plain" };
}

function describeHint(state, event) {
  if (event.kind === "cutBack") {
    return "Used a hint. It cut back what was wrong.";
  }
  return `Used a hint. It showed the ${symbolName(state, event.pairIndex)}.`;
}

function describeEnding(state) {
  if (state.outcome === "solved") {
    return `Solved for ${scoreGame(state).score} points.`;
  }
  if (state.outcome === "timeUp") {
    return "Time ran out.";
  }
  return "Gave up here.";
}

// Returns a list of steps:
//   endIndex   how many log entries have been played when the step is done
//   caption    what happened
//   mark       "plain", "wrong", "hint", "undo" or "end"
export function buildReplaySteps(setup, log) {
  const state = createGame(setup);
  const steps = [];
  let strokePair = -1;
  let cutPairs = new Set();

  function finishStroke(endIndex) {
    steps.push({ endIndex, ...describeStroke(state, strokePair, cutPairs) });
    strokePair = -1;
    cutPairs = new Set();
  }

  log.forEach((entry, index) => {
    const events = applyEntry(state, entry);
    if (events === null) {
      return;
    }
    const kind = entry[1];
    const endIndex = index + 1;

    if (kind === PICK_UP) {
      strokePair = entry[2];
    } else if (kind === REACH) {
      for (const event of events) {
        if (event.type === "cut") {
          cutPairs.add(event.pairIndex);
        }
      }
    } else if (kind === LET_GO) {
      finishStroke(endIndex);
    } else if (kind === TAKE_OFF) {
      steps.push({ endIndex, caption: `Took the ${symbolName(state, entry[2])} wire off.`, mark: "undo" });
    } else if (kind === UNDO) {
      steps.push({ endIndex, caption: "Undo.", mark: "undo" });
    } else if (kind === CLEAR) {
      steps.push({ endIndex, caption: "Cleared the board.", mark: "undo" });
    } else if (kind === HINT) {
      steps.push({ endIndex, caption: describeHint(state, events[0]), mark: "hint" });
    }

    if (state.phase === "over") {
      if (strokePair >= 0) {
        finishStroke(endIndex);
        const lastStep = steps[steps.length - 1];
        lastStep.caption = `${lastStep.caption} ${describeEnding(state)}`;
        lastStep.mark = "end";
      } else {
        steps.push({ endIndex, caption: describeEnding(state), mark: "end" });
      }
    }
  });
  return steps;
}
