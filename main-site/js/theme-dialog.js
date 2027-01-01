// The theme dialog: light, dark or by the time of day, and the brand colour.
// theme.js does the work; this draws the choices and listens.

import { createElement, findById, openDialog } from "./interface.js";
import { COLOR_THEMES, applyColorTheme, applyMode, getModePreference, getStoredColorTheme, getStoredMode } from "./theme.js";

function renderThemeChoices() {
  const chosenTheme = getStoredColorTheme();
  for (const swatch of document.querySelectorAll("#swatchGrid .swatch")) {
    const isChosen = swatch.dataset.themeId === chosenTheme;
    swatch.classList.toggle("active", isChosen);
    swatch.setAttribute("aria-pressed", String(isChosen));
  }

  const preference = getModePreference();
  for (const button of document.querySelectorAll("#modeToggle [data-mode-choice]")) {
    const isChosen = button.dataset.modeChoice === preference;
    button.classList.toggle("active", isChosen);
    button.setAttribute("aria-pressed", String(isChosen));
  }

  const note = findById("modeNote");
  note.hidden = preference !== "time";
  note.textContent = `Light from 9am to 6pm, dark the rest of the day. It is ${getStoredMode()} now.`;
}

function makeSwatch(theme) {
  const swatch = createElement("button", "swatch");
  swatch.type = "button";
  swatch.dataset.themeId = theme.id;
  swatch.style.setProperty("--swatch-color", theme.hex);
  swatch.append(createElement("span", "swatch-dot"), createElement("span", "swatch-label", theme.label));
  return swatch;
}

export function initThemeDialog() {
  const grid = findById("swatchGrid");
  grid.replaceChildren(...COLOR_THEMES.map(makeSwatch));
  grid.addEventListener("click", (event) => {
    const swatch = event.target.closest("[data-theme-id]");
    if (swatch !== null) {
      applyColorTheme(swatch.dataset.themeId);
      renderThemeChoices();
    }
  });
  findById("modeToggle").addEventListener("click", (event) => {
    const button = event.target.closest("[data-mode-choice]");
    if (button !== null) {
      applyMode(button.dataset.modeChoice);
      renderThemeChoices();
    }
  });
  findById("themeButton").addEventListener("click", () => {
    renderThemeChoices();
    openDialog("themeDialog");
  });
  document.addEventListener("uwu:modechange", renderThemeChoices);
}
