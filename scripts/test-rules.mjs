// Tests the shared game engine: seeds, puzzles, playing, undo, scoring, the
// server's check, and replay links. Run with: node scripts/test-rules.mjs

import assert from "node:assert/strict";
import { canConnect, findSolutions, listDrawingOrder } from "../main-site/js/puzzle.js";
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

  for (const pairIndex of listDrawingOrder(state.puzzle)) {
    const wire = state.puzzle.solution[pairIndex];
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
  }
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
    const twists = [`portals ${puzzle.portals.length}`, `mix ${puzzle.mix !== null}`, `diagonal ${puzzle.isDiagonal}`];
    twists.push(`directional ${puzzle.openings.size > 0}`, `counter ${puzzle.counterLocks.length}`);
    twistsSeen.add(twists.join(", "));
    if (difficulty !== "hard") {
      assert.equal(puzzle.openings.size + puzzle.counterLocks.length, 0, "the new nodes are only in Hard");
    }

    // The server agrees with the page, and a link gives the same log back.
    const check = rules.checkFinishedLevel(setup, log, state.endedAt, state.endedAt);
    assert.equal(check.reason, null);
    assert.deepEqual(check.result, rules.scoreGame(state));
    assert.deepEqual(replayFormat.unpackLog(replayFormat.packLog(log)), log);
    levelCount++;
  }
}

// Finds a Hard game with something in its puzzle.
function findHardGame(isWanted) {
  for (let attempt = 0; attempt < 400; attempt++) {
    const setup = { seed: createSeed("hard", 1 + (attempt % 40)), timeLimitSeconds: 0 };
    if (isWanted(rules.createGame(setup).puzzle)) {
      return setup;
    }
  }
  throw new Error("no such Hard level in 400 tries");
}

// A directional symbol takes a wire through its openings and nowhere else,
// whether the wire leaves it or arrives.
{
  const setup = findHardGame((puzzle) => puzzle.openings.size > 0);
  const { puzzle, pairOfSymbol } = rules.createGame(setup);
  let refusedCount = 0;
  for (const [symbol, openings] of puzzle.openings) {
    for (const neighbour of puzzle.neighbours[symbol]) {
      assert.equal(canConnect(puzzle, neighbour, symbol), canConnect(puzzle, symbol, neighbour));
      if (pairOfSymbol.has(neighbour)) {
        continue;
      }
      const game = rules.createGame(setup);
      rules.applyEntry(game, [1, rules.PICK_UP, pairOfSymbol.get(symbol), symbol]);
      const events = rules.applyEntry(game, [2, rules.REACH, neighbour]);
      if (!openings.includes(neighbour)) {
        assert.equal(events, null, "a wall lets nothing out");
        refusedCount++;
      } else if (canConnect(puzzle, symbol, neighbour)) {
        assert.notEqual(events, null, "an opening lets a wire out");
      }
    }
  }
  assert.ok(refusedCount > 0);
}

// A counter lock counts down, opens, and closes again when a wire it counted
// comes off. Undo gives it back.
{
  const setup = findHardGame((puzzle) => puzzle.counterLocks.length > 0 && puzzle.mix === null);
  const { state, log } = solveByHand(setup);
  const { pairIndex, neededCount } = state.puzzle.counterLocks[0];
  const game = rules.createGame(setup);
  const [firstSymbol] = state.puzzle.pairs[pairIndex];
  assert.equal(rules.countUntilUnlocked(game, pairIndex), neededCount);
  assert.equal(rules.applyEntry(game, [1, rules.PICK_UP, pairIndex, firstSymbol]), null, "locked at first");

  // The locked pair is drawn last, so all but the last dot joins the others.
  for (const entry of log.slice(0, -1)) {
    assert.notEqual(rules.applyEntry(game, entry), null);
  }
  let time = state.endedAt + 1;
  rules.applyEntry(game, [time, rules.LET_GO]);
  assert.equal(rules.isLocked(game, pairIndex), false);
  assert.ok(game.wires[pairIndex].length > 1);

  // Takes others off until the count is one short.
  const wireBefore = game.wires[pairIndex].slice();
  const otherPairs = state.puzzle.pairs.map((pair, index) => index).filter((index) => index !== pairIndex);
  for (const otherPair of otherPairs.slice(0, otherPairs.length - neededCount + 1)) {
    assert.ok(game.wires[pairIndex].length > 1, "open while enough are joined");
    time++;
    rules.applyEntry(game, [time, rules.TAKE_OFF, otherPair, state.puzzle.pairs[otherPair][0]]);
  }
  assert.equal(rules.countUntilUnlocked(game, pairIndex), 1);
  assert.equal(game.wires[pairIndex].length, 0, "its wire came off when it locked");
  rules.applyEntry(game, [time + 1, rules.UNDO]);
  assert.deepEqual(game.wires[pairIndex], wireBefore);
}

// Hints alone never point at a locked pair, and always lead to the answer.
for (let attempt = 0; attempt < 30; attempt++) {
  const game = rules.createGame(findHardGame((puzzle) => puzzle.counterLocks.length > 0));
  let time = 1;
  while (game.phase === "playing") {
    const [hint] = rules.applyEntry(game, [time, rules.HINT]);
    assert.equal(rules.isLocked(game, hint.pairIndex), false, "a hint shows a pair that can be joined");
    const wire = game.puzzle.solution[hint.pairIndex];
    rules.applyEntry(game, [time, rules.PICK_UP, hint.pairIndex, wire[0]]);
    for (const dot of wire.slice(1)) {
      rules.applyEntry(game, [time, rules.REACH, dot]);
    }
    rules.applyEntry(game, [time, rules.LET_GO]);
    time++;
    assert.ok(time < 100);
  }
  assert.equal(game.outcome, "solved");
}

// Hard seeds from before the new nodes never have them. A new one says so.
for (let attempt = 0; attempt < 40; attempt++) {
  const olderSeed = createSeed("hard", 1 + attempt, undefined, false);
  assert.equal(olderSeed.canHaveNewNodes, false);
  const { puzzle } = rules.createGame({ seed: olderSeed, timeLimitSeconds: 0 });
  assert.equal(puzzle.openings.size + puzzle.counterLocks.length, 0);
  assert.equal(createSeed("hard", 1 + attempt).canHaveNewNodes, true);
}
assert.equal(parseSeed("M3-AXK4-M9TR"), null, "only a Hard code starts with an A");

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
