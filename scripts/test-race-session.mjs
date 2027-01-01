// Runs whole races with a host and several guests, with no network and no
// real time. PeerJS is faked by links in memory, and the clock only moves
// when the test says so. Run: node scripts/test-race-session.mjs

import assert from "node:assert/strict";

import { Guest, Host, PEER_PREFIX } from "../main-site/js/peer-connection.js";
import { createGuestSession, createHostSession } from "../main-site/js/race-session.js";
import { cleanReplay } from "../main-site/js/replay-format.js";
import {
  GIVE_UP,
  LET_GO,
  PICK_UP,
  REACH,
  TIME_UP,
  applyEntry,
  createGame,
  playLog,
  raceTotal,
  scoreGame,
} from "../main-site/js/rules.js";
import { parseSeed } from "../main-site/js/seed.js";

/* ---- a clock that only moves when told ---- */

function createClock() {
  let now = 1_700_000_000_000;
  let nextTimer = 1;
  const timers = new Map();

  function earliestDue(limit) {
    let found = null;
    for (const [id, timer] of timers) {
      if (timer.at <= limit && (found === null || timer.at < found.at)) {
        found = { id, ...timer };
      }
    }
    return found;
  }

  return {
    now: () => now,
    setTimeout(action, milliseconds) {
      const id = nextTimer++;
      timers.set(id, { at: now + milliseconds, action });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    // Moves time on, running each timer as it falls due.
    async advance(milliseconds) {
      const end = now + milliseconds;
      await settle();
      let timer = earliestDue(end);
      while (timer !== null) {
        timers.delete(timer.id);
        now = timer.at;
        timer.action();
        await settle();
        timer = earliestDue(end);
      }
      now = end;
    },
  };
}

function settle() {
  return new Promise((resolve) => setImmediate(resolve));
}

/* ---- a fake PeerJS ---- */

class Emitter {
  constructor() {
    this.listeners = new Map();
  }
  on(name, action) {
    if (!this.listeners.has(name)) {
      this.listeners.set(name, []);
    }
    this.listeners.get(name).push(action);
  }
  once(name, action) {
    let isUsed = false;
    this.on(name, (value) => {
      if (!isUsed) {
        isUsed = true;
        action(value);
      }
    });
  }
  fire(name, value) {
    for (const action of [...(this.listeners.get(name) || [])]) {
      action(value);
    }
  }
}

function createNetwork(clock) {
  const peers = new Map();
  let nextId = 1;
  const network = {
    peers,
    isDirectBlocked: false, // true: only a relay can carry a link
    isRelayBlocked: false,
    links: [],
    options: [], // every options object a Peer was made with
  };

  // One end of a link. `other` is the far end.
  class Link extends Emitter {
    constructor(peerId, metadata, isRelayed) {
      super();
      this.peer = peerId;
      this.metadata = metadata;
      this.open = false;
      this.isClosed = false;
      this.isDead = false; // the device vanished: nothing arrives, no "close"
      this.other = null;
      this.received = [];
      let candidateType = "srflx";
      if (isRelayed) {
        candidateType = "relay";
      }
      const statistics = new Map([
        ["transport", { type: "transport", selectedCandidatePairId: "pair" }],
        ["pair", { localCandidateId: "local", remoteCandidateId: "remote" }],
        ["local", { candidateType }],
        ["remote", { candidateType: "srflx" }],
      ]);
      this.peerConnection = { getStats: async () => statistics };
    }
    send(message) {
      const copy = structuredClone(message);
      clock.setTimeout(() => {
        if (!this.isDead && !this.other.isDead && !this.other.isClosed) {
          this.other.received.push(copy);
          this.other.fire("data", copy);
        }
      }, 5);
    }
    close(options) {
      if (this.isClosed) {
        return;
      }
      if (options && options.flush) {
        clock.setTimeout(() => {
          if (!this.isDead) {
            this.other.finish();
          }
        }, 6);
        return;
      }
      this.finish();
      clock.setTimeout(() => {
        if (!this.isDead) {
          this.other.finish();
        }
      }, 5);
    }
    finish() {
      if (!this.isClosed) {
        this.isClosed = true;
        this.open = false;
        this.fire("close");
      }
    }
  }

  network.PeerClass = class FakePeer extends Emitter {
    constructor(idOrOptions, options) {
      super();
      let id = idOrOptions;
      let chosen = options;
      if (typeof idOrOptions !== "string") {
        id = `random-${nextId++}`;
        chosen = idOrOptions;
      }
      network.options.push(chosen);
      this.id = id;
      this.destroyed = false;
      this.disconnected = false;
      this.ownLinks = [];
      this.hasRelay = chosen.config.iceServers.some((server) => String(server.urls).startsWith("turn:"));
      clock.setTimeout(() => {
        if (this.destroyed) {
          return;
        }
        if (peers.has(id)) {
          this.fire("error", { type: "unavailable-id" });
          return;
        }
        peers.set(id, this);
        this.fire("open", id);
      }, 10);
    }
    connect(targetId, options) {
      const target = peers.get(targetId);
      const isRelayed = network.isDirectBlocked && this.hasRelay;
      const near = new Link(targetId, options.metadata, isRelayed);
      const far = new Link(this.id, options.metadata, isRelayed);
      near.other = far;
      far.other = near;
      const isPathOpen = !network.isDirectBlocked || (this.hasRelay && !network.isRelayBlocked);
      clock.setTimeout(() => {
        if (this.destroyed || near.isClosed) {
          return;
        }
        if (!target || target.destroyed) {
          this.fire("error", { type: "peer-unavailable" });
          return;
        }
        if (!isPathOpen) {
          return;
        }
        network.links.push(near);
        this.ownLinks.push(near);
        target.ownLinks.push(far);
        target.fire("connection", far);
        near.open = true;
        far.open = true;
        far.fire("open");
        near.fire("open");
      }, 20);
      return near;
    }
    reconnect() {
      this.disconnected = false;
      peers.set(this.id, this);
      this.fire("open", this.id);
    }
    destroy() {
      this.destroyed = true;
      if (peers.get(this.id) === this) {
        peers.delete(this.id);
      }
      for (const link of this.ownLinks) {
        link.close();
      }
    }
  };
  return network;
}

/* ---- a room full of players ---- */

const RELAY_SERVERS = [{ urls: "turn:fake.example:3478" }];

// A clock, a network, and ways to add players to it.
function createWorld() {
  const clock = createClock();
  const network = createNetwork(clock);
  const world = { clock, network, relayFetches: 0, isRelayOffered: true, nextClient: 1 };

  class FakeHost extends Host {
    constructor(options) {
      super({ ...options, PeerClass: network.PeerClass });
    }
  }
  class FakeGuest extends Guest {
    constructor(options) {
      super({
        ...options,
        PeerClass: network.PeerClass,
        fetchRelayServers: async () => {
          world.relayFetches++;
          if (world.isRelayOffered) {
            return RELAY_SERVERS;
          }
          return null;
        },
      });
    }
  }

  function record(session) {
    session.statuses = [];
    session.changes = 0;
    session.addEventListener("status", ({ detail }) => session.statuses.push(detail));
    session.addEventListener("change", () => session.changes++);
    return session;
  }

  function newClientId() {
    return `client-${String(world.nextClient++).padStart(6, "0")}`;
  }

  world.host = async (name = "Ann", extra = {}) => {
    const session = record(createHostSession({ name, clientId: newClientId(), clock, HostConnection: FakeHost, ...extra }));
    await session.start();
    await clock.advance(100);
    return session;
  };
  world.guest = async (host, name, extra = {}) => {
    const session = record(
      createGuestSession({ name, clientId: newClientId(), code: host.code, clock, GuestConnection: FakeGuest, ...extra }),
    );
    await session.start();
    await clock.advance(200);
    return session;
  };
  return world;
}

// A host with this many guests in the lobby.
async function createRoom(guestCount, options = null) {
  const world = createWorld();
  const host = await world.host();
  const guests = [];
  for (let number = 1; number <= guestCount; number++) {
    guests.push(await world.guest(host, `Guest ${number}`));
  }
  if (options !== null) {
    host.setOptions(options);
    await world.clock.advance(100);
  }
  return { world, clock: world.clock, host, guests };
}

const playerNamed = (session, name) => session.view.players.find((player) => player.name === name);
const mine = (session) => session.view.players.find((player) => player.isYou);
const lastStatus = (session) => session.statuses[session.statuses.length - 1];

/* ---- playing a level ---- */

// An honest log that solves the session's current seed, `step` milliseconds
// between moves.
function solveLog(session, step = 100) {
  const setup = { seed: parseSeed(session.view.seed), timeLimitSeconds: session.view.options.timeLimitSeconds };
  const state = createGame(setup);
  const { puzzle } = state;
  const log = [];
  let time = 0;
  const play = (kind, ...values) => {
    const entry = [time + step, kind, ...values];
    if (applyEntry(state, entry) !== null) {
      time += step;
      log.push(entry);
    }
  };
  const order = puzzle.pairs.map((pair, pairIndex) => pairIndex);
  if (puzzle.mix !== null) {
    order.sort((first, second) => Number(first === puzzle.mix.purple) - Number(second === puzzle.mix.purple));
  }
  for (const pairIndex of order) {
    const [start, ...rest] = puzzle.solution[pairIndex];
    play(PICK_UP, pairIndex, start);
    for (const dot of rest) {
      play(REACH, dot);
    }
    play(LET_GO);
  }
  assert.equal(state.outcome, "solved", "the test solver solves the level");
  return log;
}

function scoreOf(session, log) {
  const setup = { seed: parseSeed(session.view.seed), timeLimitSeconds: session.view.options.timeLimitSeconds };
  return scoreGame(playLog(setup, log).state).score;
}

// Starts the race and waits out the countdown.
async function startRace(clock, host) {
  assert.equal(host.startRace(), true);
  await clock.advance(3100);
  assert.equal(host.view.phase, "playing");
}

/* ---- the tests ---- */

const tests = [];
function test(name, run) {
  tests.push({ name, run });
}

test("lobby: joining, names, options and statuses", async () => {
  const world = createWorld();
  const host = await world.host("Ann");
  assert.match(host.code, /^[BCDFGHJKLMNPQRSTVWXYZ2-9]{6}$/);
  assert.ok(world.network.peers.has(PEER_PREFIX + host.code));
  assert.equal(lastStatus(host).status, "waiting");
  assert.equal(host.startRace(), false, "one player cannot start");

  const first = await world.guest(host, "ann");
  const second = await world.guest(host, "  Ann \u0000 ");
  assert.deepEqual(host.view.players.map((player) => player.name), ["Ann", "ann 2", "Ann 3"]);
  assert.equal(lastStatus(host).status, "connected");
  assert.equal(lastStatus(first).status, "connected");
  assert.equal(lastStatus(first).isRelayed, false);
  assert.equal(world.relayFetches, 0, "a direct connection asks for no relay");
  assert.deepEqual(first.view.players.map((player) => player.isYou), [false, true, false]);
  assert.deepEqual(first.view.standings, [1, 2, 3]);
  assert.equal(first.view.seed, null);
  assert.equal(first.view.replay, null);
  assert.equal(second.role, "guest");
  assert.equal(host.role, "host");

  assert.equal(host.setOptions({ difficulty: "hard", level: 7, timeLimitSeconds: 60, raceLength: 5 }), true);
  host.setOptions({ difficulty: "silly", level: -1, timeLimitSeconds: 45, raceLength: 2 });
  await world.clock.advance(100);
  assert.deepEqual(first.view.options, { difficulty: "hard", level: 7, timeLimitSeconds: 60, raceLength: 5 });
  assert.equal(first.setOptions, undefined, "only the host has the controls");

  const changesBefore = first.changes;
  await world.clock.advance(2000);
  assert.equal(first.changes, changesBefore, "an unchanged view reports no change");
  for (const options of world.network.options) {
    assert.ok(options.config.iceServers.every((server) => server.urls.startsWith("stun:")));
  }

  // Leaving the lobby frees the seat, and the code stays good.
  second.leave();
  await world.clock.advance(200);
  assert.equal(host.view.players.length, 2);
  assert.equal(lastStatus(second).status, "idle");
  assert.equal(first.view.players.length, 2);
});

test("a whole race of three rounds, checked and replayed", async () => {
  const { clock, host, guests } = await createRoom(2, { timeLimitSeconds: 60, raceLength: 3, difficulty: "medium" });
  const [ben, cat] = guests;
  const everyone = [host, ben, cat];
  const expected = { host: [], ben: [], cat: [] };
  const seeds = new Set();

  assert.equal(host.startRace(), true);
  assert.equal(host.startRace(), false);
  await clock.advance(100);
  assert.equal(ben.view.phase, "countdown");
  assert.ok(ben.view.startsInMilliseconds > 2500 && ben.view.startsInMilliseconds < 3000);
  assert.ok(parseSeed(ben.view.seed), "the seed shows with the countdown");
  ben.finishRound([[0, GIVE_UP]]); // too soon: ignored
  await clock.advance(3000);

  for (let round = 0; round < 3; round++) {
    assert.equal(ben.view.phase, "playing");
    assert.equal(ben.view.roundIndex, round);
    assert.equal(ben.view.seed, host.view.seed);
    assert.equal(cat.view.seed, host.view.seed);
    assert.equal(parseSeed(host.view.seed).level, 1 + round);
    seeds.add(host.view.seed);
    assert.ok(mine(ben).pairCount > 0);
    await clock.advance(20000);

    ben.reportProgress({ joinedCount: 999, score: 50 });
    host.reportProgress({ joinedCount: 1, score: 20 });
    await clock.advance(100);
    assert.equal(playerNamed(cat, "Guest 1").joinedCount, mine(ben).pairCount, "progress is clamped");
    assert.equal(playerNamed(cat, "Ann").score, 20);

    const benLog = solveLog(ben, 100);
    const hostLog = solveLog(host, 400);
    const catLog = [[15000, GIVE_UP]];
    expected.ben.push(scoreOf(ben, benLog));
    expected.host.push(scoreOf(host, hostLog));
    expected.cat.push(scoreOf(cat, catLog));
    ben.finishRound(benLog);
    await clock.advance(100);
    assert.equal(mine(ben).outcome, "solved");
    assert.equal(mine(ben).score, expected.ben[round], "the host worked out the score");
    assert.equal(mine(ben).finishedInMilliseconds, benLog[benLog.length - 1][0]);
    host.finishRound(hostLog, host.view.seed);
    cat.finishRound(catLog);
    await clock.advance(100);

    if (round < 2) {
      assert.equal(cat.view.phase, "roundOver");
      assert.equal(mine(cat).outcome, "gaveUp");
      assert.equal(playerNamed(cat, "Guest 1").roundsWon, round + 1);
      const plainSum = expected.ben.reduce((total, score) => total + score, 0);
      assert.equal(playerNamed(cat, "Guest 1").totalScore, plainSum);
      assert.equal(host.nextRound(), true);
      await clock.advance(3200);
    }
  }

  assert.equal(seeds.size, 3);
  assert.equal(host.nextRound(), false);
  for (const session of everyone) {
    assert.equal(session.view.phase, "finished");
    assert.deepEqual(session.view.standings, [2, 1, 3]);
    assert.equal(playerNamed(session, "Guest 1").totalScore, raceTotal(expected.ben, 3));
    assert.equal(playerNamed(session, "Ann").totalScore, raceTotal(expected.host, 3));
    const { replay } = session.view;
    assert.deepEqual(cleanReplay(replay), replay);
    assert.equal(replay.kind, "race");
    assert.deepEqual(replay.players, ["Ann", "Guest 1", "Guest 2"]);
    assert.equal(replay.rounds.length, 3);
    assert.deepEqual(replay, host.view.replay);
  }

  // The replay travels once, not 20 times a second.
  const link = ben.connection.link;
  const withReplay = link.received.filter((message) => message.replay);
  assert.equal(withReplay.length, 1);

  assert.equal(host.playAgain(), true);
  await clock.advance(100);
  assert.equal(ben.view.phase, "lobby");
  assert.equal(ben.view.replay, null);
  assert.equal(ben.view.seed, null);
  assert.equal(ben.view.players.length, 3);
  assert.equal(mine(ben).totalScore, 0);
});

test("cheating logs score nothing", async () => {
  const { clock, host, guests } = await createRoom(5, { timeLimitSeconds: 0, raceLength: 1 });
  const [skipping, tooLong, garbage, unfinished, flooder] = guests;
  await startRace(clock, host);
  await clock.advance(5000);

  skipping.finishRound([[10, REACH, 3], ...solveLog(skipping, 100).map(([time, ...rest]) => [time + 10, ...rest])]);
  // Honest moves, but claiming far more time than the round has lasted.
  tooLong.finishRound(solveLog(tooLong, 5000));
  garbage.connection.send({ type: "finish", seed: garbage.view.seed, log: "solved, honest" });
  unfinished.finishRound(solveLog(unfinished).slice(0, 3));
  // A score claimed in a progress message is only for show.
  flooder.reportProgress({ joinedCount: 2, score: 1e12 });
  flooder.connection.send({ type: "progress", seed: flooder.view.seed, joinedCount: "all", score: {} });
  await clock.advance(200);

  for (const name of ["Guest 1", "Guest 2", "Guest 3", "Guest 4"]) {
    assert.equal(playerNamed(host, name).outcome, "gaveUp", name);
    assert.equal(playerNamed(host, name).score, 0, name);
  }
  assert.equal(playerNamed(host, "Guest 5").score, 10000000);

  // A second log changes nothing.
  skipping.connection.send({ type: "finish", seed: host.view.seed, log: solveLog(host) });
  await clock.advance(200);
  assert.equal(playerNamed(host, "Guest 1").score, 0);

  flooder.finishRound([[100, GIVE_UP]]);
  host.finishRound(solveLog(host));
  await clock.advance(200);
  assert.equal(host.view.phase, "finished");
  assert.equal(playerNamed(host, "Guest 5").totalScore, 0);
  assert.equal(host.view.standings[0], 1);
});

test("a limited round closes 8 seconds after its time, or on a time up log", async () => {
  const { clock, host, guests } = await createRoom(2, { timeLimitSeconds: 30, raceLength: 3 });
  await startRace(clock, host);
  await clock.advance(30000);
  guests[0].finishRound([[30000, TIME_UP]]);
  await clock.advance(7500);
  assert.equal(host.view.phase, "playing");
  assert.equal(mine(guests[0]).outcome, "timeUp");
  await clock.advance(700);
  assert.equal(host.view.phase, "roundOver");
  assert.deepEqual(guests[1].view.players.map((player) => player.outcome), ["timeUp", "timeUp", "timeUp"]);
  assert.deepEqual(host.view.players.map((player) => player.roundsWon), [0, 0, 0], "no points, no winner");
});

test("a silent drop: rejoin takes the seat back and carries on", async () => {
  const { clock, host, guests } = await createRoom(2, { timeLimitSeconds: 0, raceLength: 3 });
  const [ben, cat] = guests;
  await startRace(clock, host);
  ben.reportProgress({ joinedCount: 1, score: 30 });
  await clock.advance(1000);
  const seed = ben.view.seed;

  ben.connection.link.isDead = true;
  await clock.advance(2500);
  assert.equal(lastStatus(ben).message, "The connection looks slow.");
  await clock.advance(4200);
  assert.equal(playerNamed(host, "Guest 1").isConnected, false);
  assert.equal(playerNamed(host, "Guest 1").outcome, "gaveUp");
  assert.equal(host.view.phase, "playing");
  await clock.advance(3000);

  assert.equal(lastStatus(ben).status, "connected", "back by itself");
  assert.ok(ben.statuses.some((status) => status.status === "dropped"));
  assert.equal(host.view.players.length, 3, "the same seat");
  assert.equal(mine(ben).isConnected, true);
  assert.equal(mine(ben).outcome, null);
  assert.equal(mine(ben).score, 30, "progress is sent again");
  assert.equal(ben.view.seed, seed);

  // Finished while cut off: sent after the reconnect.
  ben.connection.link.close();
  await clock.advance(100);
  const log = solveLog(ben);
  ben.finishRound(log);
  await clock.advance(3000);
  assert.equal(mine(ben).outcome, "solved");
  assert.equal(playerNamed(host, "Guest 1").score, scoreOf(host, log));

  // Away when the round ends: counted as given up, and still in the race.
  cat.connection.link.close();
  await clock.advance(20);
  host.finishRound([[500, GIVE_UP]]);
  await clock.advance(20);
  assert.equal(host.view.phase, "roundOver");
  assert.equal(playerNamed(host, "Guest 2").outcome, "gaveUp");
  assert.equal(host.nextRound(), true);
  await clock.advance(5000);
  assert.equal(mine(cat).isConnected, true);
  assert.equal(mine(cat).outcome, null, "back in time for the next round");
});

test("leaving mid race, and joining mid race", async () => {
  const { world, clock, host, guests } = await createRoom(2, { timeLimitSeconds: 0, raceLength: 1 });
  const [ben, cat] = guests;
  await startRace(clock, host);
  ben.leave();
  await clock.advance(200);
  assert.equal(playerNamed(host, "Guest 1").outcome, "gaveUp");
  assert.equal(playerNamed(host, "Guest 1").isConnected, false);

  const dot = await world.guest(host, "Dot");
  assert.equal(mine(dot).isWaiting, true);
  assert.equal(mine(dot).pairCount, 0);
  assert.equal(dot.view.phase, "playing");
  assert.ok(!dot.view.standings.includes(mine(dot).id));
  dot.finishRound(solveLog(dot));
  await clock.advance(100);
  assert.equal(mine(dot).outcome, null, "a waiting player cannot finish");

  host.finishRound(solveLog(host));
  cat.finishRound(solveLog(cat));
  await clock.advance(200);
  assert.equal(host.view.phase, "finished", "the waiting player holds nothing up");
  assert.deepEqual(host.view.replay.players, ["Ann", "Guest 1", "Guest 2"]);
  assert.deepEqual(host.view.replay.rounds[0].logs[1], []);

  assert.equal(host.playAgain(), true);
  await clock.advance(100);
  assert.deepEqual(host.view.players.map((player) => player.name), ["Ann", "Guest 2", "Dot"]);
  assert.equal(mine(dot).isWaiting, false);
});

test("ending a race early, and removing a player", async () => {
  const { clock, host, guests } = await createRoom(2, { raceLength: 10 });
  const [ben, cat] = guests;
  assert.equal(host.endRace(), false);
  host.startRace();
  await clock.advance(500);
  assert.equal(host.endRace(), true, "in the first countdown");
  await clock.advance(100);
  assert.equal(ben.view.phase, "lobby");

  await startRace(clock, host);
  host.finishRound(solveLog(host));
  await clock.advance(100);
  assert.equal(host.removePlayer(1), false, "never the host");
  assert.equal(host.removePlayer(mine(cat).id), true);
  await clock.advance(200);
  assert.equal(host.view.players.length, 2);
  assert.equal(lastStatus(cat).message, "The host removed you from the game.");

  assert.equal(host.endRace(), true);
  await clock.advance(100);
  assert.equal(ben.view.phase, "finished");
  assert.equal(mine(ben).outcome, "gaveUp");
  assert.equal(ben.view.replay.rounds.length, 1);
  assert.deepEqual(ben.view.replay.players, ["Ann", "Guest 1"]);

  const back = createGuestSession({
    name: "Cat",
    clientId: cat.clientId,
    code: host.code,
    clock,
    GuestConnection: cat.GuestConnection,
  });
  await back.start();
  await clock.advance(500);
  assert.equal(back.status.message, "The host removed you from the game.");
  assert.equal(host.view.players.length, 2);
});

test("a full room", async () => {
  const { world, clock, host, guests } = await createRoom(7);
  assert.equal(host.view.players.length, 8);
  const ninth = await world.guest(host, "Late");
  await clock.advance(2000);
  assert.equal(lastStatus(ninth).status, "error");
  assert.equal(lastStatus(ninth).message, "This game is full.");
  await clock.advance(60000);
  assert.equal(host.view.players.length, 8, "and it does not keep trying");

  // Mid race a seat is held for someone away, so the room is still full.
  await startRace(clock, host);
  guests[0].leave();
  await clock.advance(200);
  const tenth = await world.guest(host, "Later");
  await clock.advance(2000);
  assert.equal(lastStatus(tenth).message, "This game is full.");
});

test("the same client twice: the new one takes the seat", async () => {
  const { world, clock, host, guests } = await createRoom(1);
  const again = await world.guest(host, "Guest 1", { clientId: guests[0].clientId });
  await clock.advance(20000);
  assert.equal(host.view.players.length, 2);
  assert.equal(lastStatus(again).status, "connected");
  assert.equal(lastStatus(guests[0]).message, "This game was opened in another tab or window.");

  const impostor = await world.guest(host, "Sneaky", { clientId: host.clientId });
  assert.equal(impostor.view.players.length, 3, "the host's seat is never taken over");
  assert.equal(mine(impostor).isHost, false);
});

test("bad messages are ignored on both ends", async () => {
  const { world, clock, host, guests } = await createRoom(1);
  const [ben] = guests;
  const peer = new world.network.PeerClass({ config: { iceServers: [] } });
  await clock.advance(50);
  const link = peer.connect(PEER_PREFIX + host.code, { metadata: null });
  await clock.advance(50);
  const nonsense = [
    null,
    5,
    "hello",
    {},
    { type: 7 },
    { type: "state" },
    { type: "finish", seed: "x", log: [] },
    { type: "hello" },
    { type: "hello", protocolVersion: 1, clientId: 12 },
    { type: "hello", protocolVersion: 1, clientId: "x".repeat(500) },
    { type: "constructor" },
  ];
  for (const message of nonsense) {
    link.send(message);
  }
  await clock.advance(100);
  assert.equal(host.view.players.length, 2);
  await clock.advance(11000);
  assert.equal(link.isClosed, true, "a link that never says hello is dropped");

  const hostLink = ben.connection.link.other;
  const good = ben.connection.link.received.filter((message) => message.type === "state").pop();
  const before = JSON.stringify(ben.view);
  const bad = [
    { type: "state" },
    { ...good, players: [null] },
    { ...good, players: "many" },
    { ...good, phase: "party" },
    { ...good, you: 99 },
    { ...good, seed: "not a seed" },
    { ...good, standings: null },
    { ...good, players: [good.players[0], good.players[0]] },
    { type: "unknown" },
  ];
  for (const message of bad) {
    hostLink.send(message);
    await clock.advance(5);
  }
  assert.equal(JSON.stringify(ben.view), before);

  // Wild values are clamped, and a broken replay is left out.
  ben.takeState({
    ...good,
    phase: "finished",
    options: { level: 1e9 },
    startsInMilliseconds: -5,
    players: [good.players[0], { ...good.players[1], score: "lots", name: "x".repeat(99) }],
    standings: [2, 2, 77],
    replay: { rounds: [null] },
  });
  assert.equal(ben.view.options.level, 1);
  assert.equal(mine(ben).score, 0);
  assert.equal(mine(ben).name.length, 20);
  assert.deepEqual(ben.view.standings, [2]);
  assert.equal(ben.view.replay, null);

  const old = world.network.links.length;
  const stranger = new world.network.PeerClass({ config: { iceServers: [] } });
  await clock.advance(50);
  const oldLink = stranger.connect(PEER_PREFIX + host.code, { metadata: {} });
  await clock.advance(50);
  oldLink.send({ type: "hello", protocolVersion: 99, clientId: "client-old-version" });
  await clock.advance(100);
  assert.ok(oldLink.received.some((message) => message.type === "bye" && message.reason === "version"));
  assert.equal(world.network.links.length, old + 1);
});

test("the host leaves, or vanishes", async () => {
  const { clock, host, guests } = await createRoom(2);
  host.leave();
  await clock.advance(2000);
  for (const guest of guests) {
    assert.equal(lastStatus(guest).message, "Host left the game.");
  }
  await clock.advance(60000);
  assert.equal(lastStatus(guests[0]).message, "Host left the game.");

  const second = await createRoom(1);
  const [lonely] = second.guests;
  second.host.stopTicking();
  second.host.connection.peer.destroy();
  await second.clock.advance(100);
  assert.equal(lastStatus(lonely).status, "dropped");
  assert.equal(lastStatus(lonely).message, "The connection dropped. Reconnecting.");
  await second.clock.advance(100000);
  assert.equal(lastStatus(lonely).status, "dropped", "still trying");
  await second.clock.advance(60000);
  assert.equal(lastStatus(lonely).message, "Could not reach the host. Check the code and try again.");
});

test("the relay fallback, and the messages when there is no path", async () => {
  const world = createWorld();
  const host = await world.host();
  world.network.isDirectBlocked = true;

  const ben = await world.guest(host, "Ben");
  await world.clock.advance(14000);
  assert.equal(lastStatus(ben).message, "Connecting.");
  await world.clock.advance(2000);
  assert.equal(lastStatus(ben).status, "connected");
  assert.equal(lastStatus(ben).isRelayed, true);
  assert.deepEqual(
    ben.statuses.map((status) => status.message),
    ["Connecting.", "Trying another route...", "Connected.", "Connected via relay."],
  );
  assert.equal(world.relayFetches, 1, "fetched once, ahead of time");

  world.isRelayOffered = false;
  const cat = await world.guest(host, "Cat");
  await world.clock.advance(20000);
  assert.equal(lastStatus(cat).status, "unreachable");
  assert.match(lastStatus(cat).message, /hotspot/);
  assert.ok(!cat.statuses.slice(0, -1).some((status) => status.status === "unreachable"));

  world.isRelayOffered = true;
  world.network.isRelayBlocked = true;
  const dot = await world.guest(host, "Dot");
  await world.clock.advance(34000);
  assert.equal(lastStatus(dot).message, "Trying another route...");
  await world.clock.advance(2000);
  assert.equal(lastStatus(dot).status, "unreachable");

  world.network.isDirectBlocked = false;
  const wrongCode = host.code.split("").reverse().join("").replace(/^./, "B");
  const lost = await world.guest({ code: wrongCode }, "Eve");
  assert.equal(lastStatus(lost).message, "Nobody is hosting with that code. Check it and try again.");
  const short = await world.guest({ code: "AB" }, "Fay");
  assert.equal(lastStatus(short).message, "A code is 6 characters.");
});

test("a taken code moves to a fresh one, and the broker is rejoined", async () => {
  const world = createWorld();
  const first = await world.host("Ann", { code: "BCDFGH" });
  const second = await world.host("Bob", { code: "bcd-fgh" });
  await world.clock.advance(200);
  assert.equal(first.code, "BCDFGH");
  assert.notEqual(second.code, "BCDFGH");
  assert.equal(lastStatus(second).status, "waiting");

  const ben = await world.guest(first, "Ben");
  const { peer } = first.connection;
  peer.disconnected = true;
  world.network.peers.delete(peer.id);
  peer.fire("error", { type: "network" });
  peer.fire("disconnected");
  assert.equal(lastStatus(first).status, "connected", "open links do not need the broker");
  await world.clock.advance(2000);
  assert.equal(peer.disconnected, false);
  assert.equal(lastStatus(ben).status, "connected");

  assert.throws(() => createHostSession({ name: "x", clientId: "no" }));
});

/* ---- running them ---- */

let failedCount = 0;
for (const { name, run } of tests) {
  try {
    await run();
    console.log(`ok   ${name}`);
  } catch (error) {
    failedCount++;
    console.log(`FAIL ${name}`);
    console.log(error);
  }
}
console.log(`race-session: ${tests.length - failedCount} of ${tests.length} passed`);
process.exit(Math.min(1, failedCount));
