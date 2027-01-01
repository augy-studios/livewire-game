// A small stand-in for Supabase, kept in memory, for tests and local play. It
// answers only the table and function calls that main-site/api makes, and
// copies what migrations/001_uwuneon_schema.sql does. Never deployed.

import { randomUUID } from "node:crypto";
import { createServer } from "node:http";

export const FAKE_SERVICE_KEY = "fake-service-key";

function createTables() {
  return {
    uwuneon_runs: [],
    uwuneon_plays: [],
    uwuneon_replays: [],
    uwuneon_rate_limits: [],
  };
}

function nameKey(row) {
  return row.name.toLowerCase();
}

// Sorts rows by a list of [column, direction], direction 1 up or -1 down.
function sortRows(rows, order) {
  return rows.slice().sort((first, second) => {
    for (const [column, direction] of order) {
      if (first[column] < second[column]) {
        return -direction;
      }
      if (first[column] > second[column]) {
        return direction;
      }
    }
    return 0;
  });
}

// The first row of each group, after sorting. Like "distinct on".
function firstOfEach(rows, groupKey, order) {
  const groups = new Map();
  for (const row of sortRows(rows, order)) {
    if (!groups.has(groupKey(row))) {
      groups.set(groupKey(row), row);
    }
  }
  return [...groups.values()];
}

const BEST_ORDER = [["score", -1], ["named_at", 1], ["name", 1]];
const TOTAL_ORDER = [["total_score", -1], ["level_count", 1], ["last_named_at", 1], ["name", 1]];
const LEVEL_ORDER = [["level", -1], ["named_at", 1], ["name", 1]];

function namedPlays(tables) {
  return tables.uwuneon_plays.filter((play) => play.name !== null && play.is_ranked);
}

const VIEWS = {
  uwuneon_leaderboard_best(tables) {
    return firstOfEach(namedPlays(tables), nameKey, [["score", -1], ["named_at", 1]]);
  },
  uwuneon_leaderboard_total(tables) {
    const totals = new Map();
    for (const play of sortRows(namedPlays(tables), [["named_at", 1]])) {
      let total = totals.get(nameKey(play));
      if (total === undefined) {
        total = { total_score: 0, level_count: 0 };
        totals.set(nameKey(play), total);
      }
      total.name = play.name;
      total.last_named_at = play.named_at;
      total.total_score += play.score;
      total.level_count += 1;
    }
    return [...totals.values()];
  },
  uwuneon_leaderboard_level(tables) {
    const groupKey = (play) => `${play.difficulty} ${nameKey(play)}`;
    return firstOfEach(namedPlays(tables), groupKey, [["level", -1], ["named_at", 1]]);
  },
};

/* ---- the database functions ---- */

function secondsAgo(time) {
  return (Date.now() - Date.parse(time)) / 1000;
}

function findPosition(rows, name) {
  const index = rows.findIndex((row) => row.name.toLowerCase() === name.toLowerCase());
  if (index < 0) {
    return { position: null, row: null };
  }
  return { position: index + 1, row: rows[index] };
}

function findStanding(tables, name, difficulty) {
  const best = findPosition(sortRows(VIEWS.uwuneon_leaderboard_best(tables), BEST_ORDER), name);
  const total = findPosition(sortRows(VIEWS.uwuneon_leaderboard_total(tables), TOTAL_ORDER), name);
  const levelRows = VIEWS.uwuneon_leaderboard_level(tables).filter((row) => row.difficulty === difficulty);
  const top = findPosition(sortRows(levelRows, LEVEL_ORDER), name);
  let topLevel = null;
  if (top.row !== null) {
    topLevel = top.row.level;
  }
  return {
    best_score: best.row.score,
    best_rank: best.position,
    total_score: total.row.total_score,
    level_count: total.row.level_count,
    total_rank: total.position,
    top_level: topLevel,
    top_level_rank: top.position,
  };
}

// Whether two named levels were being played at the same moment.
function doOverlap(first, second) {
  const firstStart = Date.parse(first.started_at);
  const secondStart = Date.parse(second.started_at);
  return (
    secondStart < firstStart + first.duration_milliseconds && secondStart + second.duration_milliseconds > firstStart
  );
}

const FUNCTIONS = {
  uwuneon_hit(tables, { p_bucket, p_window_seconds, p_most_hits }) {
    let limit = tables.uwuneon_rate_limits.find((row) => row.bucket === p_bucket);
    if (limit === undefined) {
      limit = { bucket: p_bucket, window_start: new Date().toISOString(), hit_count: 0 };
      tables.uwuneon_rate_limits.push(limit);
    }
    if (secondsAgo(limit.window_start) > p_window_seconds) {
      limit.window_start = new Date().toISOString();
      limit.hit_count = 0;
    }
    limit.hit_count += 1;
    return limit.hit_count <= p_most_hits;
  },

  uwuneon_record(tables, input) {
    const answer = (status, score = null, isRanked = null) => [{ status, score, is_ranked: isRanked }];
    const existing = tables.uwuneon_plays.find((play) => play.id === input.p_id);
    if (existing !== undefined) {
      if (existing.client_key !== input.p_client_key) {
        return answer("notYours");
      }
      return answer("duplicate", existing.score, existing.is_ranked);
    }

    let run = null;
    if (input.p_run_id !== null) {
      run = tables.uwuneon_runs.find((row) => row.id === input.p_run_id && row.client_key === input.p_client_key);
      if (run === undefined) {
        return answer("runNotFound");
      }
      if (run.used) {
        return answer("runUsed");
      }
      if (secondsAgo(run.created_at) * 1000 > input.p_lifetime_milliseconds) {
        return answer("expired");
      }
      const isSame =
        run.seed === input.p_seed &&
        run.time_limit_seconds === input.p_time_limit_seconds &&
        run.difficulty === input.p_difficulty &&
        run.level === input.p_level;
      if (!isSame) {
        return answer("mismatch");
      }
    }

    const chain = tables.uwuneon_plays.filter(
      (play) => play.client_key === input.p_client_key && play.difficulty === input.p_difficulty
    );
    const highest = Math.max(0, ...chain.map((play) => play.level));
    if (input.p_level <= highest) {
      return answer("levelDone");
    }
    if (input.p_level > highest + 1) {
      return answer("levelAhead");
    }

    let startedAt = null;
    if (run !== null) {
      run.used = true;
      startedAt = run.created_at;
    }
    const isRanked = run !== null;
    tables.uwuneon_plays.push({
      id: input.p_id,
      client_key: input.p_client_key,
      difficulty: input.p_difficulty,
      level: input.p_level,
      seed: input.p_seed,
      time_limit_seconds: input.p_time_limit_seconds,
      run_id: input.p_run_id,
      is_ranked: isRanked,
      score: input.p_score,
      duration_milliseconds: input.p_duration_milliseconds,
      log: input.p_log,
      started_at: startedAt,
      name: null,
      named_at: null,
      created_at: new Date().toISOString(),
    });
    return answer("ok", input.p_score, isRanked);
  },

  uwuneon_name(tables, { p_id, p_client_key, p_name }) {
    const play = tables.uwuneon_plays.find((row) => row.id === p_id && row.client_key === p_client_key);
    if (play === undefined) {
      return [{ status: "notFound" }];
    }
    if (!play.is_ranked) {
      return [{ status: "unranked" }];
    }
    let status = "ok";
    if (play.name !== null) {
      status = "alreadyNamed";
    } else {
      const isOverlapping = namedPlays(tables).some(
        (other) => nameKey(other) === p_name.toLowerCase() && other.id !== p_id && doOverlap(play, other)
      );
      if (isOverlapping) {
        return [{ status: "overlap" }];
      }
      play.name = p_name;
      play.named_at = new Date().toISOString();
    }
    const standing = findStanding(tables, play.name, play.difficulty);
    return [{ status, name: play.name, score: play.score, ...standing }];
  },

  uwuneon_prune(tables) {
    const isOld = (time) => secondsAgo(time) > 24 * 60 * 60;
    tables.uwuneon_runs = tables.uwuneon_runs.filter((run) => run.used || !isOld(run.created_at));
    tables.uwuneon_rate_limits = tables.uwuneon_rate_limits.filter((row) => !isOld(row.window_start));
    return null;
  },
};

/* ---- the REST calls ---- */

// Rows of a table or view, filtered, ordered, cut and trimmed as asked.
function selectRows(rows, parameters) {
  let found = rows;
  for (const [column, condition] of parameters) {
    if (column === "select" || column === "order" || column === "limit") {
      continue;
    }
    if (!condition.startsWith("eq.")) {
      throw new Error(`the fake database only knows eq, not ${condition}`);
    }
    found = found.filter((row) => String(row[column]) === condition.slice(3));
  }
  if (parameters.has("order")) {
    const order = parameters
      .get("order")
      .split(",")
      .map((part) => {
        const [column, direction] = part.split(".");
        if (direction === "desc") {
          return [column, -1];
        }
        return [column, 1];
      });
    found = sortRows(found, order);
  }
  if (parameters.has("limit")) {
    found = found.slice(0, Number(parameters.get("limit")));
  }
  const columns = parameters.get("select").split(",");
  return found.map((row) => Object.fromEntries(columns.map((column) => [column, row[column]])));
}

// Adds a row with the table's defaults. Returns null on a clash, as the
// database's unique keys would.
function insertRow(tables, tableName, values) {
  const row = { ...values, created_at: new Date().toISOString() };
  if (tableName === "uwuneon_runs") {
    row.id = randomUUID();
    row.used = false;
  } else if (tableName === "uwuneon_replays") {
    const isTaken = tables.uwuneon_replays.some(
      (replay) => replay.id === row.id || (row.play_id !== null && replay.play_id === row.play_id)
    );
    if (isTaken) {
      return null;
    }
  } else {
    throw new Error(`the fake database cannot insert into ${tableName}`);
  }
  tables[tableName].push(row);
  return row;
}

// Answers one call. Returns { status, data }.
function answerCall(tables, method, url, body, prefer) {
  const path = url.pathname.replace("/rest/v1/", "");
  if (method === "POST" && path.startsWith("rpc/")) {
    const databaseFunction = FUNCTIONS[path.slice(4)];
    if (databaseFunction === undefined) {
      return { status: 404, data: { message: "no such function" } };
    }
    return { status: 200, data: databaseFunction(tables, body) };
  }
  if (method === "GET" && VIEWS[path] !== undefined) {
    return { status: 200, data: selectRows(VIEWS[path](tables), url.searchParams) };
  }
  if (tables[path] === undefined) {
    return { status: 404, data: { message: "no such table" } };
  }
  if (method === "GET") {
    return { status: 200, data: selectRows(tables[path], url.searchParams) };
  }
  if (method === "POST") {
    const row = insertRow(tables, path, body);
    if (row === null) {
      return { status: 409, data: { message: "duplicate key" } };
    }
    if (prefer === "return=representation") {
      return { status: 201, data: [row] };
    }
    return { status: 201, data: null };
  }
  return { status: 405, data: { message: "not in the fake database" } };
}

async function readText(request) {
  const chunks = [];
  for await (const chunk of request) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

// Starts the fake on a free port. `tables` can be read and changed by tests,
// for instance to make a run look older.
export async function startFakeSupabase() {
  const tables = createTables();
  const server = createServer(async (request, response) => {
    let reply = { status: 401, data: { message: "bad key" } };
    try {
      const text = await readText(request);
      let body = null;
      if (text !== "") {
        body = JSON.parse(text);
      }
      if (request.headers.apikey === FAKE_SERVICE_KEY) {
        const url = new URL(request.url, "http://localhost");
        reply = answerCall(tables, request.method, url, body, request.headers.prefer);
      }
    } catch (error) {
      console.error(error);
      reply = { status: 500, data: { message: error.message } };
    }
    response.writeHead(reply.status, { "Content-Type": "application/json" });
    if (reply.data === null) {
      response.end();
    } else {
      response.end(JSON.stringify(reply.data));
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));

  function stop() {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  }
  return { url: `http://127.0.0.1:${server.address().port}`, tables, stop };
}
