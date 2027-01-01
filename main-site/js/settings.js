// The player's settings, kept in this browser, and the dialog that changes
// them.

import { apiClient } from "./api-client.js";
import { findById, markChosen, openDialog } from "./interface.js";
import { isDifficulty, isTimeLimit } from "./rules.js";
import { readJson, writeJson } from "./storage.js";

const SETTINGS_KEY = "uwuneon.settings";

const DEFAULT_SETTINGS = {
  name: "", // the name on the leaderboard, or "" for none
  addsLevelsAutomatically: true, // once there is a name
  difficulty: "easy",
  timeLimitSeconds: 0,
  playsReplayAtEnd: true,
  asksBeforeHint: false,
  hasVibration: true,
  hasHighContrast: false,
};

let currentSettings = null;

// Stored settings, with anything missing or damaged set to its default.
function loadSettings() {
  const saved = readJson(SETTINGS_KEY, {});
  const settings = { ...DEFAULT_SETTINGS };
  for (const [name, defaultValue] of Object.entries(DEFAULT_SETTINGS)) {
    if (typeof saved[name] === typeof defaultValue) {
      settings[name] = saved[name];
    }
  }
  if (!isDifficulty(settings.difficulty)) {
    settings.difficulty = DEFAULT_SETTINGS.difficulty;
  }
  if (!isTimeLimit(settings.timeLimitSeconds)) {
    settings.timeLimitSeconds = DEFAULT_SETTINGS.timeLimitSeconds;
  }
  return settings;
}

export function getSettings() {
  if (currentSettings === null) {
    currentSettings = loadSettings();
  }
  return currentSettings;
}

// Changes some settings and keeps the rest. "uwuneon:settings" tells the
// page, which redraws whatever depends on them.
export function saveSettings(changes) {
  currentSettings = { ...getSettings(), ...changes };
  writeJson(SETTINGS_KEY, currentSettings);
  document.dispatchEvent(new CustomEvent("uwuneon:settings"));
}

export function vibrate(milliseconds) {
  if (getSettings().hasVibration && typeof navigator.vibrate === "function") {
    navigator.vibrate(milliseconds);
  }
}

/* ---- the dialog ---- */

function renderSettings() {
  const settings = getSettings();
  const hasName = settings.name !== "";

  if (hasName) {
    findById("savedName").textContent = `Saved name: ${settings.name}`;
  } else {
    findById("savedName").textContent = "No name saved yet.";
  }
  findById("clearNameButton").hidden = !hasName;

  for (const switchButton of document.querySelectorAll("#settingsDialog [data-setting]")) {
    const isOn = settings[switchButton.dataset.setting];
    switchButton.setAttribute("aria-checked", String(isOn));
  }
  markChosen(findById("settingsDifficulty"), "difficulty", settings.difficulty);
  markChosen(findById("settingsTimeLimit"), "timeLimit", settings.timeLimitSeconds);
}

// The server cleans and checks a name, the same way it does for a level.
async function onNameSubmitted(event) {
  event.preventDefault();
  const input = findById("nameInput");
  const note = findById("nameNote");
  const name = input.value.trim();
  if (name === "") {
    note.textContent = "Enter a name.";
    input.focus();
    return;
  }

  findById("saveNameButton").disabled = true;
  note.textContent = "Checking.";
  try {
    const answer = await apiClient.checkName(name);
    saveSettings({ name: answer.name });
    input.value = "";
    note.textContent = "Saved.";
  } catch (error) {
    note.textContent = error.message;
  }
  findById("saveNameButton").disabled = false;
}

export function openSettings() {
  findById("nameNote").textContent = "";
  renderSettings();
  openDialog("settingsDialog");
}

export function initSettings() {
  findById("settingsButton").addEventListener("click", openSettings);
  findById("nameForm").addEventListener("submit", onNameSubmitted);
  findById("clearNameButton").addEventListener("click", () => {
    saveSettings({ name: "" });
    findById("nameNote").textContent = "Name cleared.";
  });
  for (const switchButton of document.querySelectorAll("#settingsDialog [data-setting]")) {
    switchButton.addEventListener("click", () => {
      const name = switchButton.dataset.setting;
      saveSettings({ [name]: !getSettings()[name] });
    });
  }
  findById("settingsDifficulty").addEventListener("click", (event) => {
    const button = event.target.closest("[data-difficulty]");
    if (button !== null) {
      saveSettings({ difficulty: button.dataset.difficulty });
    }
  });
  findById("settingsTimeLimit").addEventListener("click", (event) => {
    const button = event.target.closest("[data-time-limit]");
    if (button !== null) {
      saveSettings({ timeLimitSeconds: Number(button.dataset.timeLimit) });
    }
  });
  document.addEventListener("uwuneon:settings", renderSettings);
  renderSettings();
}
