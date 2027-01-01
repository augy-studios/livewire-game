// The update prompt bar, per docs/update-bar-spec.md. A new service worker
// downloads, installs and waits. Only a person pressing Reload promotes it,
// and nothing here reloads on a timer.

const SERVICE_WORKER_URL = "/sw.js";

const COPY = {
  label: "Update",
  ready: "A new version of uwuNeon is ready.",
  reload: "Reload",
  later: "Not now",
};

let registration = null;
let waitingWorker = null;
let isReloading = false;
let isReloadAccepted = false;
let isDismissed = false; // for this page view only, never saved

function createButton(text, className, attribute, onPress) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = className;
  button.setAttribute(attribute, "");
  button.textContent = text;
  button.addEventListener("click", onPress);
  return button;
}

// The only place anything asks the new worker to take over. The reload
// happens when the browser says it has, not here.
function acceptUpdate() {
  if (waitingWorker) {
    isReloadAccepted = true;
    waitingWorker.postMessage("skip-waiting");
  }
}

function dismissUpdate() {
  isDismissed = true;
  drawBar();
}

function createBar() {
  const bar = document.createElement("div");
  bar.className = "update-notice";
  bar.setAttribute("role", "status");
  bar.setAttribute("aria-label", COPY.label);

  const inner = document.createElement("div");
  inner.className = "update-notice-inner";
  const sentence = document.createElement("p");
  sentence.textContent = COPY.ready;
  inner.append(
    sentence,
    createButton(COPY.reload, "btn btn-primary", "data-sw-update", acceptUpdate),
    createButton(COPY.later, "btn btn-quiet", "data-sw-later", dismissUpdate),
  );
  bar.append(inner);
  return bar;
}

// Shows or removes the bar to match what is known.
function drawBar() {
  const existing = document.querySelector(".update-notice");
  if (!waitingWorker || isDismissed) {
    if (existing) {
      existing.remove();
    }
    return;
  }
  if (!existing) {
    document.body.prepend(createBar());
  }
}

function offerUpdate(worker) {
  waitingWorker = worker;
  drawBar();
}

// `installed` with no controller is a first visit, with nothing to update.
function watchInstalling(installing) {
  installing.addEventListener("statechange", () => {
    if (installing.state === "installed" && navigator.serviceWorker.controller) {
      offerUpdate(registration.waiting || installing);
    }
  });
}

function watchForUpdate() {
  // A worker that was already waiting when the page opened.
  if (registration.waiting && navigator.serviceWorker.controller) {
    offerUpdate(registration.waiting);
  }
  registration.addEventListener("updatefound", () => {
    if (registration.installing) {
      watchInstalling(registration.installing);
    }
  });
}

async function registerWorker() {
  // Reloading once the new worker has taken over is what brings the page back
  // on the new version. One flag stops a reload loop. A page that opened with
  // no worker reloads only if Reload was pressed on it.
  const hadController = navigator.serviceWorker.controller !== null;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (isReloading || (!hadController && !isReloadAccepted)) {
      return;
    }
    isReloading = true;
    window.location.reload();
  });

  try {
    registration = await navigator.serviceWorker.register(SERVICE_WORKER_URL);
  } catch (cause) {
    // Private browsing and plain http land here. The page carries on.
    console.warn("service worker registration failed:", cause);
    return;
  }
  watchForUpdate();
}

export function initUpdateBar() {
  if (!("serviceWorker" in navigator)) {
    return;
  }
  // On load, so that filling the cache does not slow the page's own fetches.
  if (document.readyState === "complete") {
    registerWorker();
  } else {
    window.addEventListener("load", registerWorker, { once: true });
  }
}
