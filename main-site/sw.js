// Service worker for uwuNeon: lets the game open and play offline.
//
// RAISE VERSION WITH EVERY RELEASE. The browser only sees an update when this
// file changes, so a forgotten number means nobody gets the new files.
//
//   the game's page  the saved copy, so that it always matches the saved
//                    scripts. /join and /r/<id> are the same page
//   /api/            left alone: scores and races need the network
//   other origins    left alone
//   not GET          left alone
//   everything else  the saved copy first, then the network
//
// A new worker waits. It takes over only when the person presses Reload on the
// update bar (js/update-bar.js), which posts "skip-waiting".

const VERSION = "v3";
const CACHE_PREFIX = "uwuneon-";
const OLD_CACHE_PREFIX = "livewire-offline";
const CACHE_NAME = CACHE_PREFIX + VERSION;

// "/index.html" is not listed: cleanUrls redirects it to "/".
const PRECACHE = [
  "/",
  "/manifest.json",
  "/favicon.ico",
  "/NNG-192.png",
  "/NNG-512.png",
  "/fonts/jua-latin.woff2",
  "/vendor/peerjs/peerjs.min.js",

  "/css/liquid-glass.css",
  "/css/theme.css",
  "/css/style.css",

  "/js/random.js",
  "/js/puzzle.js",
  "/js/rules.js",
  "/js/seed.js",
  "/js/replay-format.js",
  "/js/glass.js",
  "/js/glass-page.js",
  "/js/glass-blobs.js",
  "/js/theme.js",
  "/js/icons.js",
  "/js/update-bar.js",
  "/js/confetti.js",
  "/js/interface.js",
  "/js/storage.js",
  "/js/settings.js",
  "/js/api-client.js",
  "/js/board.js",
  "/js/symbols.js",
  "/js/game.js",
  "/js/captions.js",
  "/js/level-queue.js",
  "/js/replay-player.js",
  "/js/leaderboard.js",
  "/js/race.js",
  "/js/race-session.js",
  "/js/peer-connection.js",
  "/js/qr-code.js",
  "/js/app.js",
  "/js/board-painter.js",
  "/js/confirm-button.js",
  "/js/home-demo.js",
  "/js/level-play.js",
  "/js/replay-steps.js",
  "/js/theme-dialog.js",
];

// Downloads everything, skipping the browser's own HTTP cache so that no old
// file gets into the new cache. One failure fails the install, and the old
// version carries on.
async function fillCache() {
  const cache = await caches.open(CACHE_NAME);
  const requests = PRECACHE.map((path) => new Request(path, { cache: "reload" }));
  await cache.addAll(requests);
}

function isOldCache(name) {
  if (name === CACHE_NAME) {
    return false;
  }
  return name.startsWith(CACHE_PREFIX) || name.startsWith(OLD_CACHE_PREFIX);
}

// Other apps may share this origin while developing, so only ours are removed.
async function deleteOldCaches() {
  const names = await caches.keys();
  const oldNames = names.filter(isOldCache);
  await Promise.all(oldNames.map((name) => caches.delete(name)));
}

self.addEventListener("install", (event) => {
  event.waitUntil(fillCache());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(deleteOldCaches());
});

async function takeOverNow() {
  await self.skipWaiting();
  await self.clients.claim();
}

self.addEventListener("message", (event) => {
  let type = event.data;
  if (event.data && event.data.type) {
    type = event.data.type;
  }
  if (type === "skip-waiting") {
    event.waitUntil(takeOverNow());
  }
});

// The game is one page at several addresses. Any other page is the network's.
function isGamePage(path) {
  return path === "/" || path === "/join" || path.startsWith("/r/");
}

// The saved page goes with the saved scripts. A newer page from the network
// could ask them for things they do not have.
async function answerNavigation(request) {
  const cache = await caches.open(CACHE_NAME);
  const saved = await cache.match("/");
  if (saved) {
    return saved;
  }
  return fetch(request);
}

// Only whole, ordinary, successful answers are worth keeping.
function isWorthKeeping(response) {
  return response.status === 200 && response.type === "basic" && !response.redirected;
}

async function answerAsset(request) {
  const cache = await caches.open(CACHE_NAME);
  const saved = await cache.match(request, { ignoreSearch: true });
  if (saved) {
    return saved;
  }
  const response = await fetch(request);
  if (isWorthKeeping(response)) {
    await cache.put(request, response.clone());
  }
  return response;
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET" || request.headers.has("range")) {
    return;
  }
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith("/api/")) {
    return;
  }
  if (request.mode === "navigate") {
    if (isGamePage(url.pathname)) {
      event.respondWith(answerNavigation(request));
    }
  } else {
    event.respondWith(answerAsset(request));
  }
});
