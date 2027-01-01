// Leaderboard display names. All the checks are here, on the server.

import { HttpError } from "./http.js";

const LONGEST_NAME = 20;

// Letters and numbers of any script, each with at most two marks (so Indic
// names work but stacked marks do not), spaces, hyphens and underscores.
const ALLOWED_NAME = /^(?:[\p{L}\p{N}]\p{M}{0,2}|[ _-])+$/u;

// Refused anywhere in a name, even with spaces between the letters. Only long
// or clear words, so ordinary ones do not trip it.
const REFUSED_ANYWHERE = [
  "fuck", "fck", "shit", "cunt", "bitch", "nigger", "nigga", "faggot", "asshole", "bastard",
  "wanker", "whore", "pussy", "penis", "vagina", "porn", "retard", "twat", "dildo", "blowjob",
  "motherf", "hitler", "cocksuck", "jerkoff",
  // Singlish, Hokkien and Malay.
  "lanjiao", "lanjio", "chibai", "cheebye", "cheebai", "pukimak", "kanina", "kannina", "nabeh",
  "knnbccb",
  // Chinese.
  "操你", "肏", "屄", "屌", "妈的", "他妈", "傻逼", "傻屄", "煞笔", "贱人", "婊子", "鸡巴", "狗日",
  "草泥马", "王八蛋", "日你", "干你", "你妈", "去死", "滚蛋", "强奸",
];

// Refused only as a whole word, as each is also part of harmless words.
const REFUSED_WORDS = new Set([
  "ass", "cock", "dick", "rape", "rapist", "fag", "slut", "tits", "cum", "sex", "nazi", "pedo",
  "knn", "ccb", "cb", "puki", "kkb", "wtf", "stfu",
]);

// Numbers often used in place of letters.
const NUMBER_LETTERS = { 0: "o", 1: "i", 3: "e", 4: "a", 5: "s", 7: "t", 8: "b", 9: "g" };

function replaceNumbers(text) {
  return text.replace(/[013-5789]/g, (digit) => NUMBER_LETTERS[digit]);
}

function isRude(name) {
  const lowered = name.toLowerCase();
  const squashed = replaceNumbers(lowered.replace(/[\s_-]+/g, ""));
  if (REFUSED_ANYWHERE.some((word) => squashed.includes(word))) {
    return true;
  }
  const words = lowered.split(/[\s_-]+/).map(replaceNumbers);
  return words.some((word) => REFUSED_WORDS.has(word));
}

// The name tidied and cut to length, or a 400 saying what is wrong with it.
export function cleanName(value) {
  let name = "";
  if (typeof value === "string") {
    name = value.normalize("NFKC").replace(/\s+/gu, " ").trim();
  }
  name = Array.from(name).slice(0, LONGEST_NAME).join("").trim();

  if (name === "") {
    throw new HttpError(400, "emptyName", "Enter a name.");
  }
  if (!ALLOWED_NAME.test(name) || !/[\p{L}\p{N}]/u.test(name)) {
    throw new HttpError(400, "badName", "Use letters, numbers, spaces, hyphens and underscores only.");
  }
  if (isRude(name)) {
    throw new HttpError(400, "rudeName", "Pick a different name.");
  }
  return name;
}
