// Theme system: 7 brand colour swatches, plus light, dark or time-based mode.
// A new visitor gets light and classic, whatever their system prefers.
// Once they pick something, it is kept.
//
// The script in the <head> of every page repeats a little of this, so that the
// saved theme is there before the first paint. Change both together.

const APP_KEY = "uwuneon";

export const COLOR_THEMES = [
  { id: "classic", label: "Classic", hex: "#ccffcc" },
  { id: "not-green-1", label: "Not green 1", hex: "#ffcccc" },
  { id: "not-green-2", label: "Not green 2", hex: "#ccccff" },
  { id: "not-green-3", label: "Not green 3", hex: "#ffffcc" },
  { id: "not-green-4", label: "Not green 4", hex: "#ffccff" },
  { id: "not-green-5", label: "Not green 5", hex: "#ccffff" },
  { id: "really-light-green", label: "Really really light green", hex: "#ffffff" },
];

const STORAGE_KEY_COLOR = `${APP_KEY}.colorTheme`;
const STORAGE_KEY_MODE = `${APP_KEY}.mode`;

// The preference is what the person chose and can be "time". The mode is what
// the page is in, and is only ever "light" or "dark".
export const MODE_PREFERENCES = ["light", "dark", "time"];

// The daylight window for time-based mode. Also written in the <head> script.
export const LIGHT_FROM_HOUR = 9;
export const LIGHT_UNTIL_HOUR = 18;

// Storage can be blocked. The choice then lasts only for this page view.
const unsavedChoices = new Map();

function readChoice(key) {
  if (unsavedChoices.has(key)) {
    return unsavedChoices.get(key);
  }
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function saveChoice(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    unsavedChoices.set(key, value);
  }
}

// "#ccffcc" becomes "204, 255, 204", for rgba() in CSS.
function hexToRgbText(hex) {
  const red = parseInt(hex.slice(1, 3), 16);
  const green = parseInt(hex.slice(3, 5), 16);
  const blue = parseInt(hex.slice(5, 7), 16);
  return `${red}, ${green}, ${blue}`;
}

export function getStoredColorTheme() {
  return readChoice(STORAGE_KEY_COLOR) || "classic";
}

export function getModePreference() {
  const saved = readChoice(STORAGE_KEY_MODE);
  if (MODE_PREFERENCES.includes(saved)) {
    return saved;
  }
  return "light";
}

export function isDaylightHours(now = new Date()) {
  const hour = now.getHours();
  return hour >= LIGHT_FROM_HOUR && hour < LIGHT_UNTIL_HOUR;
}

// Turns a preference into "light" or "dark".
export function resolveMode(preference) {
  if (preference === "time") {
    if (isDaylightHours()) {
      return "light";
    }
    return "dark";
  }
  if (preference === "dark") {
    return "dark";
  }
  return "light";
}

// The mode the page is in right now.
export function getStoredMode() {
  return resolveMode(getModePreference());
}

export function applyColorTheme(id) {
  const theme = COLOR_THEMES.find((candidate) => candidate.id === id) || COLOR_THEMES[0];
  const root = document.documentElement;
  root.setAttribute("data-color-theme", theme.id);
  root.style.setProperty("--brand", theme.hex);
  root.style.setProperty("--brand-rgb", hexToRgbText(theme.hex));
  saveChoice(STORAGE_KEY_COLOR, theme.id);
  const themeColorTag = document.querySelector('meta[name="theme-color"]');
  if (themeColorTag) {
    themeColorTag.setAttribute("content", theme.hex);
  }
  return theme;
}

// Takes a preference, saves it and puts the page in the matching mode.
export function applyMode(preference) {
  let chosen = "light";
  if (MODE_PREFERENCES.includes(preference)) {
    chosen = preference;
  }
  const mode = resolveMode(chosen);
  document.documentElement.setAttribute("data-mode", mode);
  document.documentElement.setAttribute("data-mode-preference", chosen);
  saveChoice(STORAGE_KEY_MODE, chosen);
  scheduleModeCheck();
  return mode;
}

/* ---- keeping time-based mode right while the page stays open ---- */

let modeTimer = null;
let isWatchingVisibility = false;

// How long until the next 09:00 or 18:00, whichever comes first.
function millisecondsUntilNextChange(now = new Date()) {
  const next = new Date(now);
  next.setMinutes(0, 0, 0);

  const hour = now.getHours();
  if (hour < LIGHT_FROM_HOUR) {
    next.setHours(LIGHT_FROM_HOUR);
  } else if (hour < LIGHT_UNTIL_HOUR) {
    next.setHours(LIGHT_UNTIL_HOUR);
  } else {
    next.setDate(next.getDate() + 1);
    next.setHours(LIGHT_FROM_HOUR);
  }

  // A second of slack, so a timer that fires early does not loop.
  return Math.max(1000, next.getTime() - now.getTime() + 1000);
}

// A sleeping device fires timers late, so also check on coming back to the tab.
function watchVisibility() {
  if (isWatchingVisibility) {
    return;
  }
  isWatchingVisibility = true;
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      refreshTimeMode();
    }
  });
}

function scheduleModeCheck() {
  if (modeTimer !== null) {
    clearTimeout(modeTimer);
    modeTimer = null;
  }
  if (getModePreference() !== "time") {
    return;
  }
  modeTimer = setTimeout(() => {
    modeTimer = null;
    refreshTimeMode();
  }, millisecondsUntilNextChange());
  watchVisibility();
}

// Switches mode if the clock has moved past a boundary, and announces it with
// the "uwu:modechange" event.
export function refreshTimeMode() {
  if (getModePreference() !== "time") {
    return;
  }
  const mode = resolveMode("time");
  if (mode !== document.documentElement.getAttribute("data-mode")) {
    document.documentElement.setAttribute("data-mode", mode);
    document.dispatchEvent(new CustomEvent("uwu:modechange", { detail: { mode, preference: "time" } }));
  }
  scheduleModeCheck();
}

export function initTheme() {
  applyColorTheme(getStoredColorTheme());
  // The preference, not the mode, or a saved "time" would become "dark".
  applyMode(getModePreference());
}
