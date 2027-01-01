// Seeds: a short code that decides a level, so the same code always gives
// the same puzzle. Written "M12-BXK4-M9TR": the difficulty (E, M or H), the
// level number, then eight characters that are the seed proper.
//
// Pure, so the API uses this file too.

import { DIFFICULTIES, isDifficulty, isLevel } from "./rules.js";

// No vowels, and no 0 O 1 I: a seed read aloud cannot be misheard and cannot
// spell a word.
export const SEED_ALPHABET = "BCDFGHJKLMNPQRSTVWXYZ23456789";
export const SEED_CODE_LENGTH = 8;

// Hard levels can have directional symbols and counter locks. They came later,
// so a seed that can have them starts its code with an A, which no older seed
// has. Older seeds keep the puzzles they always had.
const NEW_NODES_MARK = "A";

function buildSeed(difficulty, level, code) {
  const letter = DIFFICULTIES[difficulty].letter;
  return {
    difficulty,
    level,
    code,
    canHaveNewNodes: code.startsWith(NEW_NODES_MARK),
    text: `${letter}${level}-${code.slice(0, 4)}-${code.slice(4)}`,
  };
}

function isSeedCode(text, difficulty) {
  let randomPart = text;
  if (difficulty === "hard" && text.startsWith(NEW_NODES_MARK)) {
    randomPart = text.slice(1);
  }
  return text.length === SEED_CODE_LENGTH && [...randomPart].every((character) => SEED_ALPHABET.includes(character));
}

function difficultyForLetter(letter) {
  const found = Object.values(DIFFICULTIES).find((difficulty) => difficulty.letter === letter);
  if (found === undefined) {
    return null;
  }
  return found.id;
}

function browserRandomByte() {
  return globalThis.crypto.getRandomValues(new Uint8Array(1))[0];
}

// A new random seed. `nextByte` gives a random number from 0 to 255; the
// server passes its own. Bytes at or above the limit are thrown away, as they
// would make some characters likelier than others. `canHaveNewNodes` is false
// only for a browser still on a version that does not know them.
export function createSeed(difficulty, level, nextByte = browserRandomByte, canHaveNewNodes = true) {
  const limit = 256 - (256 % SEED_ALPHABET.length);
  let code = "";
  if (difficulty === "hard" && canHaveNewNodes) {
    code = NEW_NODES_MARK;
  }
  while (code.length < SEED_CODE_LENGTH) {
    const byte = nextByte();
    if (byte < limit) {
      code += SEED_ALPHABET[byte % SEED_ALPHABET.length];
    }
  }
  return buildSeed(difficulty, level, code);
}

// Reads whatever was typed or pasted, forgiving about case, spaces and
// dashes. Returns null if it is not a seed.
export function parseSeed(input) {
  if (typeof input !== "string") {
    return null;
  }
  const characters = input.toUpperCase().replace(/[^A-Z0-9]/g, "");
  // The code is always the last eight characters, so the level's digits and
  // a code that starts with a digit never run together.
  const match = characters.match(/^([A-Z])([1-9][0-9]{0,4})([A-Z0-9]{8})$/);
  if (match === null) {
    return null;
  }
  const difficulty = difficultyForLetter(match[1]);
  const level = Number(match[2]);
  const code = match[3];
  if (!isDifficulty(difficulty) || !isLevel(level) || !isSeedCode(code, difficulty)) {
    return null;
  }
  return buildSeed(difficulty, level, code);
}
