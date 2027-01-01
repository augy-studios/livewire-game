// The leaderboard dialog: best level, total points, and top level. One row
// for each name.

import { apiClient } from "./api-client.js";
import { createElement, findById, formatNumber, markChosen, openDialog } from "./interface.js";
import { DIFFICULTIES } from "./rules.js";
import { getSettings } from "./settings.js";

const BOARD_NOTES = {
  best: "Each name's best score for one level.",
  total: "All of a name's ranked levels added up.",
  level: "The furthest level each name has solved.",
};

let shownBoard = "best";
let shownDifficulty = "easy";
let latestRequest = 0; // so a slow answer never replaces a newer one

// What the right-hand side of a row says.
function describeEntry(entry) {
  if (shownBoard === "best") {
    return formatNumber(entry.score);
  }
  if (shownBoard === "total") {
    let levelWord = "levels";
    if (entry.levelCount === 1) {
      levelWord = "level";
    }
    return `${formatNumber(entry.totalScore)} over ${entry.levelCount} ${levelWord}`;
  }
  return `Level ${entry.level}`;
}

function renderEntries(entries) {
  const list = findById("leaderboardList");
  const ownName = getSettings().name.toLowerCase();
  const rows = entries.map((entry) => {
    const row = createElement("li", "leaderboard-row");
    if (ownName !== "" && entry.name.toLowerCase() === ownName) {
      row.classList.add("is-own");
    }
    row.append(
      createElement("span", "leaderboard-rank", String(entry.rank)),
      createElement("span", "leaderboard-name", entry.name),
      createElement("span", "leaderboard-score", describeEntry(entry))
    );
    return row;
  });
  list.replaceChildren(...rows);
}

async function loadBoard() {
  markChosen(findById("leaderboardTabs"), "board", shownBoard);
  markChosen(findById("leaderboardDifficulty"), "difficulty", shownDifficulty);
  findById("leaderboardDifficulty").hidden = shownBoard !== "level";

  const note = findById("leaderboardNote");
  latestRequest++;
  const requestNumber = latestRequest;
  note.textContent = "Loading.";
  renderEntries([]);

  try {
    const answer = await apiClient.readLeaderboard(shownBoard, shownDifficulty);
    if (requestNumber !== latestRequest) {
      return;
    }
    renderEntries(answer.entries);
    note.textContent = BOARD_NOTES[shownBoard];
    if (answer.entries.length === 0) {
      note.textContent = "Nobody here yet. Be the first.";
      if (shownBoard === "level") {
        note.textContent = `Nobody on ${DIFFICULTIES[shownDifficulty].label} yet. Be the first.`;
      }
    }
  } catch (error) {
    if (requestNumber === latestRequest) {
      note.textContent = error.message;
    }
  }
}

export function openLeaderboard() {
  shownDifficulty = getSettings().difficulty;
  openDialog("leaderboardDialog");
  loadBoard();
}

export function initLeaderboard() {
  findById("leaderboardButton").addEventListener("click", openLeaderboard);
  findById("leaderboardTabs").addEventListener("click", (event) => {
    const button = event.target.closest("[data-board]");
    if (button !== null) {
      shownBoard = button.dataset.board;
      loadBoard();
    }
  });
  findById("leaderboardDifficulty").addEventListener("click", (event) => {
    const button = event.target.closest("[data-difficulty]");
    if (button !== null) {
      shownDifficulty = button.dataset.difficulty;
      loadBoard();
    }
  });
}
