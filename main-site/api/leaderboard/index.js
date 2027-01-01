// GET /api/leaderboard?board=best|total|level&difficulty=easy|medium|hard
//   best (default) -> { board, entries: [{ rank, name, score }] }
//   total          -> { board, entries: [{ rank, name, totalScore, levelCount }] }
//   level          -> { board, difficulty, entries: [{ rank, name, level }] }
// Public, one row per name, cached briefly at the edge.

import { HttpError, endpoint } from "../_lib/http.js";
import { callDatabase } from "../_lib/supabase.js";
import { isDifficulty } from "../../js/rules.js";

const MOST_ENTRIES = 100;

// The orders here match the ones uwuneon_standing ranks by.
async function bestEntries() {
  const rows = await callDatabase(
    `uwuneon_leaderboard_best?select=name,score&order=score.desc,named_at.asc,name.asc&limit=${MOST_ENTRIES}`
  );
  return rows.map((row, index) => ({ rank: index + 1, name: row.name, score: row.score }));
}

async function totalEntries() {
  const rows = await callDatabase(
    "uwuneon_leaderboard_total?select=name,total_score,level_count" +
      `&order=total_score.desc,level_count.asc,last_named_at.asc,name.asc&limit=${MOST_ENTRIES}`
  );
  return rows.map((row, index) => ({
    rank: index + 1,
    name: row.name,
    totalScore: row.total_score,
    levelCount: row.level_count,
  }));
}

async function levelEntries(difficulty) {
  const rows = await callDatabase(
    `uwuneon_leaderboard_level?select=name,level&difficulty=eq.${difficulty}` +
      `&order=level.desc,named_at.asc,name.asc&limit=${MOST_ENTRIES}`
  );
  return rows.map((row, index) => ({ rank: index + 1, name: row.name, level: row.level }));
}

async function readBoard(board, difficulty) {
  if (board === "best") {
    return { board, entries: await bestEntries() };
  }
  if (board === "total") {
    return { board, entries: await totalEntries() };
  }
  if (board === "level") {
    if (!isDifficulty(difficulty)) {
      throw new HttpError(400, "badDifficulty", "Difficulty is easy, medium or hard.");
    }
    return { board, difficulty, entries: await levelEntries(difficulty) };
  }
  throw new HttpError(400, "badBoard", "Board is best, total or level.");
}

export default endpoint("GET", async ({ request, response }) => {
  let { board, difficulty } = request.query;
  if (board === undefined) {
    board = "best";
  }
  if (difficulty === undefined) {
    difficulty = "easy";
  }
  const reply = await readBoard(board, difficulty);
  response.setHeader("Cache-Control", "public, max-age=0, s-maxage=30, stale-while-revalidate=60");
  return reply;
});
