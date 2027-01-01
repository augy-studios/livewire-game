// Tests the shared game engine: seeds, puzzles, playing, undo, scoring, the
// server's check, and replay links. Run with: node scripts/test-rules.mjs

import assert from "node:assert/strict";
import { findSolutions } from "../main-site/js/puzzle.js";
import * as rules from "../main-site/js/rules.js";
import * as replayFormat from "../main-site/js/replay-format.js";
import { createSeed, parseSeed } from "../main-site/js/seed.js";

// A log that solves a level by drawing its solution, one dot at a time.
function solveByHand(setup, millisecondsPerDot = 120) {
  const state = rules.createGame(setup);
  const log = [];
  let time = 400;

  function play(...entry) {
    const fullEntry = [time, ...entry];
    assert.notEqual(rules.applyEntry(state, fullEntry), null, `refused: ${fullEntry}`);
    log.push(fullEntry);
    time += millisecondsPerDot;
  }

  state.puzzle.solution.forEach((wire, pairIndex) => {
    play(rules.PICK_UP, pairIndex, wire[0]);
    wire.slice(1).forEach((dot, index) => {
      // A portal's far side is reached by itself.
      if (state.portalExits.get(dot) !== wire[index]) {
        play(rules.REACH, dot);
      }
    });
    if (state.phase === "playing") {
      play(rules.LET_GO);
    }
  });
  return { state, log };
}

const difficulties = ["easy", "medium", "hard"];
let levelCount = 0;
const twistsSeen = new Set();

for (const difficulty of difficulties) {
  for (let level = 1; level <= 40; level++) {
    const seed = createSeed(difficulty, level);
    assert.deepEqual(parseSeed(seed.text.toLowerCase().replaceAll("-", " ")), seed);
    const setup = { seed, timeLimitSeconds: 0 };
    const { state, log } = solveByHand(setup);
    const { puzzle } = state;

    assert.equal(state.outcome, "solved");
    assert.equal(findSolutions(puzzle, 2).length, 1, "a puzzle has exactly one answer");
    const dotsOnGrid = puzzle.neighbours.filter((nextTo) => nextTo.length > 0).length;
    assert.equal(new Set(puzzle.solution.flat()).size, dotsOnGrid, "the answer fills the grid");
    assert.equal(new Set(state.symbols).size, puzzle.pairs.length, "every pair has its own symbol");
    twistsSeen.add(`portals ${puzzle.portals.length}, mix ${puzzle.mix !== null}, diagonal ${puzzle.isDiagonal}`);

    // The server agrees with the page, and a link gives the same log back.
    const check = rules.checkFinishedLevel(setup, log, state.endedAt, state.endedAt);
    assert.equal(check.reason, null);
    assert.deepEqual(check.result, rules.scoreGame(state));
    assert.deepEqual(replayFormat.unpackLog(replayFormat.packLog(log)), log);
    levelCount++;
  }
}

// Undo is unlimited and gives back every earlier board.
{
  const setup = { seed: parseSeed("M3-BXK4-M9TR"), timeLimitSeconds: 0 };
  const { state, log } = solveByHand(setup);
  const unfinishedLog = log.slice(0, -1);
  const unfinished = rules.playLog(setup, unfinishedLog).state;
  let time = state.endedAt + 1;
  rules.applyEntry(unfinished, [time, rules.LET_GO]);
  let undoCount = 0;
  while (rules.applyEntry(unfinished, [time, rules.UNDO]) !== null) {
    undoCount++;
    time++;
  }
  assert.equal(undoCount, state.puzzle.pairs.length);
  assert.ok(unfinished.wires.every((wire) => wire.length === 0));
  assert.equal(rules.scoreGame(unfinished).score, 0);
}

// Hints, harder levels and time limits change the score the right way.
{
  const seed = parseSeed("H20-BXK4-M9TR");
  const plain = solveByHand({ seed, timeLimitSeconds: 0 }, 60);
  const limited = solveByHand({ seed, timeLimitSeconds: 30 }, 60);
  const slow = solveByHand({ seed, timeLimitSeconds: 0 }, 900);
  assert.ok(rules.scoreGame(limited.state).score > rules.scoreGame(plain.state).score);
  assert.ok(rules.scoreGame(slow.state).score < rules.scoreGame(plain.state).score);

  const hinted = rules.playLog({ seed, timeLimitSeconds: 0 }, [[1, rules.HINT], ...plain.log]).state;
  assert.equal(hinted.outcome, "solved");
  assert.ok(rules.scoreGame(hinted).score < rules.scoreGame(plain.state).score);
}

// The server refuses what a hand could not have done.
{
  const setup = { seed: parseSeed("M3-BXK4-M9TR"), timeLimitSeconds: 0 };
  const { state, log } = solveByHand(setup);
  const fast = solveByHand(setup, 5);
  assert.equal(rules.checkFinishedLevel(setup, fast.log, fast.state.endedAt, 60000).reason, "tooFast");
  assert.equal(rules.checkFinishedLevel(setup, log, state.endedAt + 1, 60000).reason, "badDuration");
  assert.equal(rules.checkFinishedLevel(setup, log.slice(0, -1), 1, 60000).reason, "notSolved");
  const slow = solveByHand(setup, 2000);
  assert.equal(rules.checkFinishedLevel(setup, slow.log, slow.state.endedAt, 1000).reason, "tooLong");
  assert.equal(rules.checkFinishedLevel(setup, [...log, log[0]], state.endedAt, 60000).reason, "badMove");
  assert.equal(rules.checkFinishedLevel(setup, "nonsense", 1, 1).reason, "badLog");
}

// Time runs out only once it has, and nothing can be played after it.
{
  const game = rules.createGame({ seed: parseSeed("E1-BXK4-M9TR"), timeLimitSeconds: 30 });
  assert.equal(rules.applyEntry(game, [29999, rules.TIME_UP]), null);
  assert.equal(rules.applyEntry(game, [30000, rules.HINT]), null);
  assert.notEqual(rules.applyEntry(game, [30000, rules.TIME_UP]), null);
  assert.equal(game.outcome, "timeUp");
}

// Links: whole races survive, and damaged ones are noticed.
{
  const first = solveByHand({ seed: parseSeed("E1-BXK4-M9TR"), timeLimitSeconds: 0 });
  const replay = {
    version: 1,
    kind: "race",
    timeLimitSeconds: 0,
    players: ["Ann", "Ben"],
    rounds: [{ seed: "E1-BXK4-M9TR", logs: [first.log, []] }],
    startedAt: null,
  };
  const link = new URL(replayFormat.longReplayLink("https://neon.uwuapps.org", replay));
  assert.deepEqual(replayFormat.readLongReplayLink(link.searchParams), { isDamaged: false, replay });
  link.searchParams.set("seeds", "nonsense");
  assert.equal(replayFormat.readLongReplayLink(link.searchParams).isDamaged, true);
  assert.equal(replayFormat.readLongReplayLink(new URLSearchParams("id=ABC")), null);
  for (const nonsense of [null, 5, {}, { version: 1 }, { ...replay, rounds: [null] }, { ...replay, timeLimitSeconds: 7 }]) {
    assert.equal(replayFormat.cleanReplay(nonsense), null);
  }
}

console.log(`All good: ${levelCount} levels solved and checked, ${twistsSeen.size} kinds of board seen.`);
