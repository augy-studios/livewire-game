// Small helpers for the page: finding elements, switching views, opening
// dialogs, short messages, copying and sharing.

export function findById(id) {
  return document.getElementById(id);
}

export function prefersReducedMotion() {
  return matchMedia("(prefers-reduced-motion: reduce)").matches;
}

// Milliseconds as minutes and seconds, such as 1:05.
export function formatTime(milliseconds) {
  const totalSeconds = Math.floor(milliseconds / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = String(totalSeconds % 60).padStart(2, "0");
  return `${minutes}:${seconds}`;
}

export function formatNumber(value) {
  return value.toLocaleString("en");
}

// A new element with a class and text. Text always goes in as text, never as
// HTML, so a player's name can hold anything.
export function createElement(tagName, className = "", text = "") {
  const element = document.createElement(tagName);
  if (className !== "") {
    element.className = className;
  }
  element.textContent = text;
  return element;
}

// Marks one button of a group as chosen: the one whose data attribute has
// this value.
export function markChosen(group, dataName, value) {
  for (const button of group.querySelectorAll("button")) {
    const isChosen = button.dataset[dataName] === String(value);
    button.classList.toggle("active", isChosen);
    button.setAttribute("aria-pressed", String(isChosen));
  }
}

/* ---- views ----
   The page shows one view at a time. "uwuneon:view" tells anything that
   cares, such as a level's clock, which pauses while it is out of sight. */

const VIEW_IDS = ["homeView", "playView", "resultView", "watchView", "raceView"];
let shownView = "homeView";

export function currentView() {
  return shownView;
}

export function showView(viewId) {
  for (const id of VIEW_IDS) {
    findById(id).hidden = id !== viewId;
  }
  const hasChanged = shownView !== viewId;
  shownView = viewId;
  document.body.dataset.view = viewId;
  if (hasChanged) {
    window.scrollTo(0, 0);
    document.dispatchEvent(new CustomEvent("uwuneon:view", { detail: viewId }));
  }
}

/* ---- dialogs ----
   Focus goes into a dialog when it opens, and back where it was when it
   closes. */

const focusBeforeDialog = new Map();

export function openDialogs() {
  return [...document.querySelectorAll(".modal-backdrop:not(.hidden)")];
}

export function openDialog(id) {
  const backdrop = findById(id);
  focusBeforeDialog.set(id, document.activeElement);
  backdrop.classList.remove("hidden");
  document.body.classList.add("modal-open");
  const firstControl = backdrop.querySelector("button, input");
  if (firstControl !== null) {
    firstControl.focus({ preventScroll: true });
  }
  document.dispatchEvent(new CustomEvent("uwuneon:dialog"));
}

export function closeDialog(id) {
  findById(id).classList.add("hidden");
  if (openDialogs().length === 0) {
    document.body.classList.remove("modal-open");
  }
  const previousFocus = focusBeforeDialog.get(id);
  focusBeforeDialog.delete(id);
  if (previousFocus instanceof HTMLElement) {
    previousFocus.focus({ preventScroll: true });
  }
}

// Every dialog closes by its own button, by a press outside it, and by
// Escape. Tab stays inside the one on top.
export function initDialogs() {
  for (const backdrop of document.querySelectorAll(".modal-backdrop")) {
    backdrop.addEventListener("click", (event) => {
      const isCloseButton = event.target.closest("[data-close-dialog]") !== null;
      if (event.target === backdrop || isCloseButton) {
        closeDialog(backdrop.id);
      }
    });
  }
  document.addEventListener("keydown", (event) => {
    const topDialog = openDialogs().pop();
    if (topDialog === undefined) {
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      closeDialog(topDialog.id);
    } else if (event.key === "Tab") {
      keepFocusInside(topDialog, event);
    }
  });
}

function keepFocusInside(dialog, event) {
  const controls = [...dialog.querySelectorAll("button, input, select, a[href]")].filter(
    (control) => !control.disabled && control.offsetParent !== null
  );
  if (controls.length === 0) {
    return;
  }
  const firstControl = controls[0];
  const lastControl = controls[controls.length - 1];
  if (event.shiftKey && document.activeElement === firstControl) {
    event.preventDefault();
    lastControl.focus();
  } else if (!event.shiftKey && document.activeElement === lastControl) {
    event.preventDefault();
    firstControl.focus();
  }
}

/* ---- short messages ---- */

let messageTimer = 0;

export function showMessage(text) {
  const toast = findById("toast");
  toast.textContent = text;
  toast.hidden = false;
  clearTimeout(messageTimer);
  messageTimer = setTimeout(() => {
    toast.hidden = true;
  }, 3200);
}

/* ---- copying and sharing ---- */

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

// Opens the phone's own share sheet where there is one, and copies the link
// everywhere else.
export async function shareLink(link, title) {
  const isTouchDevice = matchMedia("(pointer: coarse)").matches;
  if (isTouchDevice && typeof navigator.share === "function") {
    try {
      await navigator.share({ title, url: link });
      return;
    } catch (error) {
      if (error.name === "AbortError") {
        return;
      }
    }
  }
  if (await copyText(link)) {
    showMessage("Link copied.");
  } else {
    window.prompt("Copy this link:", link);
  }
}
