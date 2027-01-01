// What the line above the board says about a puzzle. The solo game and races
// both use it.

import { countUntilUnlocked, isLocked } from "./rules.js";

// What a locked pair is waiting for, or "" if nothing is locked.
export function describeLock(state) {
  const { mix, counterLocks } = state.puzzle;
  if (mix !== null && isLocked(state, mix.purple)) {
    return "Join red and blue at the two-coloured shape to unlock purple.";
  }
  for (const { pairIndex } of counterLocks) {
    const neededCount = countUntilUnlocked(state, pairIndex);
    if (neededCount === 1) {
      return "Join 1 more pair to unlock the numbered one.";
    }
    if (neededCount > 1) {
      return `Join ${neededCount} more pairs to unlock the numbered one.`;
    }
  }
  return "";
}

// What is special about a puzzle, for when it opens.
export function describePuzzle(state) {
  const { openings, portals } = state.puzzle;
  const lockText = describeLock(state);
  if (openings.size > 0) {
    return `Walled symbols only open at the gaps. ${lockText}`.trim();
  }
  if (lockText !== "") {
    return lockText;
  }
  if (portals.length > 0) {
    return "Into one portal, out of the other.";
  }
  return "Join each pair. No crossing.";
}
