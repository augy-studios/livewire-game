// Tests every endpoint on the local server with its in-memory database.
// Run with: node scripts/test-api.mjs

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import * as rules from "../main-site/js/rules.js";
import { listDrawingOrder } from "../main-site/js/puzzle.js";
import { parseSeed } from "../main-site/js/seed.js";
import { startLocalServer } from "./local-server.mjs";

// Always the in-memory database, whatever this computer is set up for.
delete process.env.SUPABASE_URL;
delete process.env.SUPABASE_SERVICE_KEY;

// The reasons for refused plays are expected here, so they are only counted.
let warningCount = 0;
console.warn = () => {
  warningCount++;
};

const site = await startLocalServer({ port: 0 });
const database = site.database;

// A log that solves a level by drawing its solution, one dot at a time.
function solveByHand(seedText, timeLimitSeconds = 0, millisecondsPerDot = 120) {
  const state = rules.createGame({ seed: parseSeed(seedText), timeLimitSeconds });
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
      if (state.portalExits.get(dot) !== wire[index]) {
        play(rules.REACH, dot);
      }
    });
    if (state.phase === "playing") {
      play(rules.LET_GO);
    }
  }
  return { log, durationMilliseconds: state.endedAt, score: rules.scoreGame(state).score };
}

/* ---- calling the server ---- */

let callerCount = 0;

// Each call comes from a new address unless one is given, so that the rate
// limit does not get in the way.
async function call(path, { method = "POST", body, headers = {}, text } = {}) {
  callerCount++;
  const request = {
    method,
    redirect: "manual",
    headers: { "x-forwarded-for": `test-${callerCount}`, ...headers },
  };
  if (body !== undefined || text !== undefined) {
    request.headers["Content-Type"] = "application/json";
    request.body = text;
    if (body !== undefined) {
      request.body = JSON.stringify(body);
    }
  }
  const response = await fetch(site.url + path, request);
  const content = await response.text();
  let data = null;
  if (String(response.headers.get("content-type")).startsWith("application/json")) {
    data = JSON.parse(content);
  }
  return { status: response.status, data, headers: response.headers, content };
}

async function expectError(promise, status, code) {
  const reply = await promise;
  assert.equal(reply.status, status, reply.content);
  assert.equal(reply.data.error, code, reply.content);
  assert.equal(typeof reply.data.message, "string");
  return reply.data;
}

async function expectOk(promise) {
  const reply = await promise;
  assert.equal(reply.status, 200, reply.content);
  return reply.data;
}

function newClientKey() {
  return randomUUID().replaceAll("-", "");
}

function startRun(clientKey, level, { difficulty = "easy", timeLimitSeconds = 0, knowsNewNodes } = {}) {
  return call("/api/run/start", { body: { clientKey, difficulty, level, timeLimitSeconds, knowsNewNodes } });
}

// Makes a run look as if it was dealt this long ago.
function ageRun(runId, milliseconds) {
  const run = database.uwuneon_runs.find((row) => row.id === runId);
  run.created_at = new Date(Date.parse(run.created_at) - milliseconds).toISOString();
}

// The body that records a solved seed. `runId` null means played offline.
function playBody(clientKey, seed, runId, extra = {}) {
  const solved = solveByHand(seed, extra.timeLimitSeconds);
  return {
    clientKey,
    playId: randomUUID(),
    runId,
    seed,
    log: solved.log,
    durationMilliseconds: solved.durationMilliseconds,
    timeLimitSeconds: 0,
    ...extra,
  };
}

function record(body) {
  return call("/api/play/record", { body });
}

// Deals a level, solves it and records it. Returns the body sent and reply.
async function playRanked(clientKey, level, extra = {}, agoMilliseconds = 0) {
  const run = await expectOk(startRun(clientKey, level, extra));
  ageRun(run.runId, agoMilliseconds);
  const body = playBody(clientKey, run.seed, run.runId, extra);
  delete body.difficulty;
  const reply = await expectOk(record(body));
  return { body, reply };
}

function offlineSeed(difficulty, level) {
  return `${rules.DIFFICULTIES[difficulty].letter}${level}-BXK4-M9TR`;
}

const HOUR = 60 * 60 * 1000;

/* ---- the checks every endpoint shares ---- */

async function testRequestChecks() {
  await expectError(call("/api/run/start", { method: "GET" }), 405, "methodNotAllowed");
  await expectError(call("/api/run/start", { body: {}, headers: { Origin: "https://evil.example" } }), 403, "forbidden");
  await expectError(call("/api/run/start", { text: "{nonsense" }), 400, "badJson");
  await expectError(call("/api/run/start", { text: "[1]" }), 400, "badJson");
  await expectError(call("/api/run/start", { body: { filler: "x".repeat(5000) } }), 413, "tooBig");
  await expectError(call("/api/run/start", { body: { clientKey: "short" } }), 400, "badClientKey");
  await expectOk(call("/api/leaderboard/name", { body: { name: "Same" }, headers: { Origin: site.url } }));

  const realUrl = process.env.SUPABASE_URL;
  process.env.SUPABASE_URL = "";
  await expectError(startRun(newClientKey(), 1), 503, "notConfigured");
  process.env.SUPABASE_URL = realUrl;
}

async function testRunStart() {
  const clientKey = newClientKey();
  const run = await expectOk(startRun(clientKey, 1, { difficulty: "hard", timeLimitSeconds: 60 }));
  assert.equal(parseSeed(run.seed).difficulty, "hard");
  assert.equal(parseSeed(run.seed).level, 1);
  assert.equal(parseSeed(run.seed).canHaveNewNodes, false, "an older page gets puzzles it can draw");
  const newerRun = await expectOk(startRun(clientKey, 1, { difficulty: "hard", knowsNewNodes: true }));
  assert.equal(parseSeed(newerRun.seed).canHaveNewNodes, true);
  assert.equal(run.expiresInMilliseconds, rules.RUN_LIFETIME_MILLISECONDS);
  const ahead = await expectError(startRun(clientKey, 2), 409, "levelAhead");
  assert.equal(ahead.nextLevel, 1);
  await expectError(startRun(clientKey, 1, { difficulty: "silly" }), 400, "badDifficulty");
  await expectError(startRun(clientKey, 0), 400, "badLevel");
  await expectError(startRun(clientKey, 1, { timeLimitSeconds: 7 }), 400, "badTimeLimit");
}

async function testRankedPlay() {
  const clientKey = newClientKey();
  const { body, reply } = await playRanked(clientKey, 1);
  assert.deepEqual(reply, { playId: body.playId, score: solveByHand(body.seed).score, isRanked: true });

  // Sent again: the first result, whatever else is in it.
  assert.deepEqual(await expectOk(record(body)), reply);
  assert.deepEqual(await expectOk(record({ ...body, log: [] })), reply);
  await expectError(record({ ...body, clientKey: newClientKey() }), 409, "notYours");

  const done = await expectError(startRun(clientKey, 1), 409, "levelDone");
  assert.equal(done.nextLevel, 2);
  await expectError(record({ ...body, playId: randomUUID() }), 409, "runUsed");

  // Two runs for one level: only one of them can be recorded.
  const first = await expectOk(startRun(clientKey, 2));
  const second = await expectOk(startRun(clientKey, 2));
  await expectOk(record(playBody(clientKey, first.seed, first.runId)));
  const late = await expectError(record(playBody(clientKey, second.seed, second.runId)), 409, "levelDone");
  assert.equal(late.nextLevel, 3);
}

async function testRunRefusals() {
  const clientKey = newClientKey();
  const run = await expectOk(startRun(clientKey, 1));
  const good = playBody(clientKey, run.seed, run.runId);

  await expectError(record({ ...good, runId: randomUUID() }), 404, "runNotFound");
  await expectError(record({ ...good, clientKey: newClientKey() }), 404, "runNotFound");
  await expectError(record(playBody(clientKey, offlineSeed("easy", 1), run.runId)), 409, "mismatch");
  await expectError(record({ ...good, timeLimitSeconds: 120 }), 409, "mismatch");
  await expectError(record({ ...good, seed: "nonsense" }), 400, "badSeed");
  await expectError(record({ ...good, playId: "nonsense" }), 400, "badPlayId");
  await expectError(record({ ...good, runId: "nonsense" }), 400, "badRunId");
  await expectError(record({ ...good, timeLimitSeconds: 7 }), 400, "badTimeLimit");
  await expectError(record({ ...good, durationMilliseconds: 1.5 }), 400, "badDuration");

  const warningsBefore = warningCount;
  const fast = solveByHand(run.seed, 0, 5);
  await expectError(record({ ...good, log: fast.log, durationMilliseconds: fast.durationMilliseconds }), 422, "implausible");
  await expectError(record({ ...good, log: "nonsense" }), 422, "implausible");
  await expectError(record({ ...good, log: good.log.slice(0, -1) }), 422, "implausible");
  await expectError(record({ ...good, durationMilliseconds: good.durationMilliseconds + 1 }), 422, "implausible");
  assert.equal(warningCount, warningsBefore + 4);

  // Longer than the server has known about the level, until time has passed.
  const slow = solveByHand(run.seed, 0, 5000);
  const slowBody = { ...good, log: slow.log, durationMilliseconds: slow.durationMilliseconds };
  await expectError(record(slowBody), 422, "implausible");
  ageRun(run.runId, slow.durationMilliseconds);
  await expectOk(record(slowBody));

  const old = await expectOk(startRun(clientKey, 2));
  ageRun(old.runId, 7 * HOUR);
  await expectError(record(playBody(clientKey, old.seed, old.runId)), 410, "expired");
}

async function testUnrankedFiller() {
  const clientKey = newClientKey();
  const ahead = await expectError(record(playBody(clientKey, offlineSeed("medium", 2), null)), 409, "levelAhead");
  assert.equal(ahead.nextLevel, 1);

  const body = playBody(clientKey, offlineSeed("medium", 1), null, { name: "Offliner" });
  const reply = await expectOk(record(body));
  assert.equal(reply.isRanked, false);
  assert.equal(reply.nameRefused, "unranked");
  assert.equal(reply.name, undefined);
  await expectError(record(playBody(clientKey, offlineSeed("medium", 1), null)), 409, "levelDone");
  await expectError(
    call("/api/leaderboard/submit", { body: { clientKey, playId: body.playId, name: "Offliner" } }),
    409,
    "unranked"
  );

  // The chain goes on from the filler.
  await playRanked(clientKey, 2, { difficulty: "medium" });
}

function submit(clientKey, playId, name) {
  return call("/api/leaderboard/submit", { body: { clientKey, playId, name } });
}

async function testNamesAndBoards() {
  const ann = newClientKey();

  // A rude name fails before anything is recorded.
  const run = await expectOk(startRun(ann, 1));
  const body = playBody(ann, run.seed, run.runId, { name: "sh1t head" });
  await expectError(record(body), 400, "rudeName");
  assert.equal(database.uwuneon_plays.some((play) => play.id === body.playId), false);

  // Named while recording.
  const named = await expectOk(record({ ...body, name: "  Ann  " }));
  assert.equal(named.name, "Ann");
  assert.equal(named.isRanked, true);
  assert.equal(named.bestScore, named.score);
  assert.equal(named.totalScore, named.score);
  assert.equal(named.levelCount, 1);
  assert.equal(named.topLevel, 1);
  assert.deepEqual(await expectOk(record({ ...body, name: "Ann" })), named);
  await expectError(submit(ann, body.playId, "Ann"), 409, "alreadyNamed");

  // Named afterwards, under another spelling. Played an hour earlier.
  const second = await playRanked(ann, 2, {}, HOUR);
  await expectError(submit(newClientKey(), second.body.playId, "ann"), 404, "playNotFound");
  await expectError(submit(ann, second.body.playId, "<b>"), 400, "badName");
  const standing = await expectOk(submit(ann, second.body.playId, "ANN"));
  assert.equal(standing.name, "ANN");
  assert.equal(standing.totalScore, named.score + second.reply.score);
  assert.equal(standing.levelCount, 2);
  assert.equal(standing.topLevel, 2);
  assert.equal(standing.bestScore, Math.max(named.score, second.reply.score));
  assert.deepEqual(Object.keys(standing).sort(), [
    "bestRank", "bestScore", "levelCount", "name", "score", "topLevel", "topLevelRank", "totalRank", "totalScore",
  ]);

  // Two levels played at the same time cannot share a name.
  const ben = await playRanked(newClientKey(), 1, {}, 2 * HOUR);
  const twin = await playRanked(newClientKey(), 1, {}, 2 * HOUR);
  await expectOk(submit(ben.body.clientKey, ben.body.playId, "Ben"));
  await expectError(submit(twin.body.clientKey, twin.body.playId, "ben"), 409, "overlap");
  await expectOk(submit(twin.body.clientKey, twin.body.playId, "Bea"));

  const best = await expectOk(call("/api/leaderboard", { method: "GET" }));
  assert.equal(best.board, "best");
  assert.deepEqual(best.entries.map((entry) => entry.name.toLowerCase()).sort(), ["ann", "bea", "ben"]);
  assert.deepEqual(Object.keys(best.entries[0]), ["rank", "name", "score"]);

  const total = await expectOk(call("/api/leaderboard?board=total", { method: "GET" }));
  assert.deepEqual(total.entries[0], { rank: 1, name: "ANN", totalScore: standing.totalScore, levelCount: 2 });
  assert.equal(standing.totalRank, 1);

  const levelReply = await call("/api/leaderboard?board=level&difficulty=easy", { method: "GET" });
  assert.equal(levelReply.data.difficulty, "easy");
  assert.deepEqual(levelReply.data.entries[0], { rank: 1, name: "ANN", level: 2 });
  assert.equal(standing.topLevelRank, 1);
  assert.equal(levelReply.headers.get("cache-control"), "public, max-age=0, s-maxage=30, stale-while-revalidate=60");
  const hard = await expectOk(call("/api/leaderboard?board=level&difficulty=hard", { method: "GET" }));
  assert.deepEqual(hard.entries, []);

  await expectError(call("/api/leaderboard?board=worst", { method: "GET" }), 400, "badBoard");
  await expectError(call("/api/leaderboard?board=level&difficulty=silly", { method: "GET" }), 400, "badDifficulty");
}

async function testNameCheck() {
  const check = (name) => call("/api/leaderboard/name", { body: { name } });
  assert.deepEqual(await expectOk(check("  Ｆｏｘ   Cub ")), { name: "Fox Cub" });
  assert.equal((await expectOk(check("a".repeat(40)))).name.length, 20);
  assert.equal((await expectOk(check("Cassie Dickson"))).name, "Cassie Dickson");
  await expectError(check(""), 400, "emptyName");
  await expectError(check("___"), 400, "badName");
  await expectError(check("f u c k"), 400, "rudeName");
  await expectError(check("ass"), 400, "rudeName");
}

function createReplay(body) {
  return call("/api/replay/create", { body });
}

function soloReplay(seed, log, players = ["Ann"]) {
  return { version: 1, kind: "solo", timeLimitSeconds: 0, players, rounds: [{ seed, logs: [log] }], startedAt: null };
}

async function testReplays() {
  const clientKey = newClientKey();
  const { body } = await playRanked(clientKey, 1);
  const replay = soloReplay(body.seed, body.log);

  const first = await expectOk(createReplay({ replay, playId: body.playId, clientKey }));
  assert.match(first.id, /^[A-Za-z0-9]{8}$/);
  const again = await expectOk(createReplay({ replay, playId: body.playId, clientKey }));
  assert.equal(again.id, first.id);

  const stored = await call(`/api/replay?id=${first.id}`, { method: "GET" });
  assert.equal(stored.data.isVerified, true);
  assert.deepEqual(stored.data.replay, replay);
  assert.match(stored.headers.get("cache-control"), /immutable/);

  async function isVerified(sent) {
    const { id } = await expectOk(createReplay(sent));
    return (await expectOk(call(`/api/replay?id=${id}`, { method: "GET" }))).isVerified;
  }
  const changedLog = [...body.log, [body.durationMilliseconds, rules.UNDO]];
  assert.equal(await isVerified({ replay: soloReplay(body.seed, changedLog), playId: body.playId, clientKey }), false);
  assert.equal(await isVerified({ replay: { ...replay, timeLimitSeconds: 60 }, playId: body.playId, clientKey }), false);
  assert.equal(await isVerified({ replay, playId: body.playId, clientKey: newClientKey() }), false);
  assert.equal(await isVerified({ replay }), false);

  const race = {
    version: 1,
    kind: "race",
    timeLimitSeconds: 0,
    players: ["Ann", "shit"],
    rounds: [{ seed: body.seed, logs: [body.log, []] }],
    startedAt: null,
  };
  const raceId = (await expectOk(createReplay({ replay: race }))).id;
  const raceStored = await expectOk(call(`/api/replay?id=${raceId}`, { method: "GET" }));
  assert.deepEqual(raceStored.replay.players, ["Ann", "Player 2"]);

  await expectError(createReplay({ replay: { version: 2 } }), 400, "badReplay");
  const longLog = Array.from({ length: 6000 }, () => [1000000, rules.PICK_UP, 100, 100]);
  const huge = { ...race, players: Array(8).fill("Ann"), rounds: Array(2).fill({ seed: body.seed, logs: Array(8).fill(longLog) }) };
  await expectError(createReplay({ replay: huge }), 413, "tooBig");
  await expectError(call("/api/replay?id=abc", { method: "GET" }), 400, "badId");
  await expectError(call("/api/replay?id=zzzzzzzz", { method: "GET" }), 404, "replayNotFound");
}

async function testRateLimit() {
  const headers = { "x-forwarded-for": "busy-caller" };
  const body = { clientKey: newClientKey(), difficulty: "easy", level: 1, timeLimitSeconds: 0 };
  for (let count = 0; count < 60; count++) {
    await expectOk(call("/api/run/start", { body, headers }));
  }
  await expectError(call("/api/run/start", { body, headers }), 429, "tooMany");
  await expectOk(call("/api/run/start", { body }));
}

async function testStaticFiles() {
  const get = (path) => call(path, { method: "GET" });
  const home = await get("/");
  assert.equal(home.status, 200);
  assert.match(home.headers.get("content-type"), /text\/html/);
  assert.equal((await get("/join?code=ABCD")).content, home.content);
  assert.equal((await get("/r/abcd2345")).content, home.content);
  assert.equal((await get("/r/short")).status, 404);
  assert.equal((await get("/index.html")).headers.get("location"), "/");
  assert.equal((await get("/404.html")).headers.get("location"), "/404");
  assert.equal((await get("/404")).status, 200);
  assert.match((await get("/js/rules.js")).headers.get("content-type"), /javascript/);
  assert.equal((await get("/sw.js")).headers.get("cache-control"), "no-cache");
  assert.equal((await get("/.env.example")).status, 404);
  assert.equal((await get("/%2e%2e%2fREADME.md")).status, 404);
  assert.equal((await get("/api/_lib/http")).status, 404);
}

const tests = [
  testRequestChecks,
  testRunStart,
  testRankedPlay,
  testRunRefusals,
  testUnrankedFiller,
  testNamesAndBoards,
  testNameCheck,
  testReplays,
  testRateLimit,
  testStaticFiles,
];

try {
  for (const test of tests) {
    await test();
    console.log(`passed: ${test.name}`);
  }
  console.log("All good.");
} finally {
  await site.stop();
}
