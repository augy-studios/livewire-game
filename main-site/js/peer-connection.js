// Two devices find each other with a short code and then talk directly over a
// WebRTC data channel. PeerJS's free broker introduces them. One device is the
// Host, and each of the others is a Guest.
//
// A guest first tries a direct path (STUN only). If that cannot reach the host,
// it asks /api/turn for short-lived relay servers and tries once more. No relay
// address or password is written here: they only arrive while the page runs.
//
// See docs/STUN-p2p-spec.md and docs/CFTURN-p2p-spec.md.

export const PEER_PREFIX = "uwuneon-";
export const CODE_ALPHABET = "BCDFGHJKLMNPQRSTVWXYZ23456789";
export const CODE_LENGTH = 6;
export const PROTOCOL_VERSION = 2;
export const CONNECT_TIMEOUT_MILLISECONDS = 15000;
// Setting up a relay adds a little time.
export const RELAY_TIMEOUT_MILLISECONDS = 20000;

// Served from this site, so it updates with the app.
const PEERJS_URL = "/vendor/peerjs/peerjs.min.js";
// Always passed to PeerJS, so that its own default server list is never used.
const STUN_SERVERS = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun.cloudflare.com:3478" },
];
const RELAY_ENDPOINT = "/api/turn";
const RELAY_FETCH_TIMEOUT_MILLISECONDS = 5000;
// Relay passwords are reused until this long before they run out.
const RELAY_RENEW_EARLY_SECONDS = 10 * 60;
// A slow direct attempt fetches the relay list early, ready for the retry.
const RELAY_PREFETCH_MILLISECONDS = 5000;
// sessionStorage: the code that last needed the relay.
const RELAY_MEMORY_KEY = "uwuneon.relayCode";
// How long a closing link is given to send its last message.
const LINGER_MILLISECONDS = 1000;
const FIRST_BROKER_DELAY_MILLISECONDS = 1000;
const LONGEST_BROKER_DELAY_MILLISECONDS = 30000;

// The real clock. Tests pass their own with the same three functions.
export const SYSTEM_CLOCK = {
  now() {
    return Date.now();
  },
  setTimeout(action, milliseconds) {
    return globalThis.setTimeout(action, milliseconds);
  },
  clearTimeout(timer) {
    globalThis.clearTimeout(timer);
  },
};

// The sentence to show for each status.
export const STATUS_MESSAGES = {
  idle: "",
  connecting: "Connecting.",
  tryingRelay: "Trying another route...",
  waiting: "Waiting for players. Joining works best on the same wifi, or on a hotspot from this device.",
  connected: "Connected.",
  connectedByRelay: "Connected via relay.",
  dropped: "The connection dropped. Reconnecting.",
  unreachable:
    "Could not reach the other device. Try joining the same wifi, or turn on a hotspot on one and join it from the other. Check the code is still the one on screen.",
  notLoaded: "Could not load pairing. Check your connection.",
};

const BROKER_ERRORS = new Set(["network", "server-error", "socket-error", "socket-closed", "disconnected"]);

/* ---- codes ---- */

export function generateCode() {
  // Bytes at or above this would make some characters likelier than others.
  const limit = 256 - (256 % CODE_ALPHABET.length);
  let code = "";
  while (code.length < CODE_LENGTH) {
    const [byte] = crypto.getRandomValues(new Uint8Array(1));
    if (byte < limit) {
      code += CODE_ALPHABET[byte % CODE_ALPHABET.length];
    }
  }
  return code;
}

// What somebody typed, tidied into the shape of a code.
export function normaliseCode(input) {
  const text = String(input || "").toUpperCase();
  return text.replace(/[^A-Z0-9]/g, "").slice(0, CODE_LENGTH);
}

export function isValidCode(input) {
  const code = normaliseCode(input);
  return code.length === CODE_LENGTH && [...code].every((character) => CODE_ALPHABET.includes(character));
}

/* ---- relay ---- */

// Kept in memory only: anyone holding these can spend relay traffic.
let relayCache = null; // { iceServers, expiresAt }

function isRelayAddress(address) {
  return typeof address === "string" && /^turns?:/.test(address);
}

function hasRelayServer(iceServers) {
  return iceServers.some((server) => {
    if (server === null || typeof server !== "object") {
      return false;
    }
    return [].concat(server.urls).some(isRelayAddress);
  });
}

// The direct servers plus the relay, or null if the relay cannot be had for
// any reason: switched off, rate limited, offline, slow or a bad answer.
export async function getRelayIceServers() {
  if (relayCache !== null && Date.now() < relayCache.expiresAt) {
    return relayCache.iceServers;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), RELAY_FETCH_TIMEOUT_MILLISECONDS);
  try {
    const response = await fetch(RELAY_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
      cache: "no-store",
      signal: controller.signal,
    });
    if (!response.ok) {
      return null;
    }
    const answer = await response.json();
    if (!Array.isArray(answer.iceServers) || !hasRelayServer(answer.iceServers)) {
      return null;
    }

    const iceServers = [...STUN_SERVERS, ...answer.iceServers];
    let lifetimeSeconds = 0;
    if (Number.isFinite(answer.ttl)) {
      lifetimeSeconds = Math.max(0, answer.ttl - RELAY_RENEW_EARLY_SECONDS);
    }
    relayCache = { iceServers, expiresAt: Date.now() + lifetimeSeconds * 1000 };
    return iceServers;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// The pair of addresses a connection settled on, from its statistics.
function selectedPair(statistics) {
  let selected = null;
  statistics.forEach((report) => {
    if (report.type === "transport" && report.selectedCandidatePairId) {
      selected = statistics.get(report.selectedCandidatePairId);
    }
  });
  if (selected) {
    return selected;
  }
  statistics.forEach((report) => {
    if (report.type === "candidate-pair" && report.nominated && report.state === "succeeded") {
      selected = report;
    }
  });
  return selected;
}

function isRelayCandidate(candidate) {
  return Boolean(candidate) && candidate.candidateType === "relay";
}

// Whether a link goes through a relay, on either side.
export async function isRelayed(link) {
  if (!link || !link.peerConnection) {
    return false;
  }
  try {
    const statistics = await link.peerConnection.getStats();
    const pair = selectedPair(statistics);
    if (!pair) {
      return false;
    }
    const local = statistics.get(pair.localCandidateId);
    const remote = statistics.get(pair.remoteCandidateId);
    return isRelayCandidate(local) || isRelayCandidate(remote);
  } catch {
    return false;
  }
}

// Which code needed the relay last time, so a reconnect in this tab goes
// straight to it. Storage can be blocked, and then nothing is remembered.
const relayMemory = {
  read() {
    try {
      return globalThis.sessionStorage.getItem(RELAY_MEMORY_KEY);
    } catch {
      return null;
    }
  },
  write(code) {
    try {
      globalThis.sessionStorage.setItem(RELAY_MEMORY_KEY, code);
    } catch {
      // Not remembered: the next reconnect tries the direct path first.
    }
  },
  remove() {
    try {
      globalThis.sessionStorage.removeItem(RELAY_MEMORY_KEY);
    } catch {
      // Nothing to forget.
    }
  },
};

/* ---- the PeerJS library ---- */

let loadedPeerClass = null;

// Adds PeerJS to the page the first time pairing is used.
function loadPeerJs() {
  if (loadedPeerClass === null && globalThis.Peer) {
    loadedPeerClass = globalThis.Peer;
  }
  if (loadedPeerClass !== null) {
    return Promise.resolve(loadedPeerClass);
  }

  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = PEERJS_URL;
    script.async = true;
    script.onload = () => {
      if (globalThis.Peer) {
        loadedPeerClass = globalThis.Peer;
        resolve(loadedPeerClass);
      } else {
        reject(new Error("PeerJS did not define Peer"));
      }
    };
    script.onerror = () => reject(new Error("Could not load PeerJS"));
    document.head.appendChild(script);
  });
}

// Every new Peer uses these options. Without a list, direct paths only.
function peerOptions(iceServers = STUN_SERVERS) {
  return { debug: 0, config: { iceServers } };
}

export function describePeerError(error) {
  const type = errorType(error);
  if (type === "peer-unavailable") {
    return "Nobody is hosting with that code. Check it and try again.";
  }
  if (type === "unavailable-id") {
    return "That code is already in use. Generate a new one.";
  }
  if (BROKER_ERRORS.has(type)) {
    return "Cannot reach the pairing service. Everything else still works.";
  }
  if (type === "browser-incompatible") {
    return "This browser cannot make peer-to-peer connections.";
  }
  return "The connection failed.";
}

function errorType(error) {
  if (error && typeof error.type === "string") {
    return error.type;
  }
  return "";
}

// Sends a message down a link. A link that closed a moment ago is ignored, as
// its close handler reports it.
function sendOnLink(link, message) {
  try {
    link.send(message);
  } catch {
    // Closed between the check and the send.
  }
}

/* ---- shared by both ends ---- */

// Events: "status" with { status, message, isRelayed }, and "message".
class Connection extends EventTarget {
  constructor({ PeerClass = null, clock = SYSTEM_CLOCK } = {}) {
    super();
    this.PeerClass = PeerClass;
    this.clock = clock;
    this.peer = null;
    this.status = "idle";
  }

  async loadLibrary() {
    if (this.PeerClass !== null) {
      return this.PeerClass;
    }
    return loadPeerJs();
  }

  emit(name, detail) {
    this.dispatchEvent(new CustomEvent(name, { detail }));
  }

  setStatus(status, extra = {}) {
    this.status = status;
    const detail = { status, message: STATUS_MESSAGES[status], isRelayed: false, ...extra };
    this.emit("status", detail);
  }

  // Listens to one link. A link that closes without ever opening never
  // reached the other device.
  bindLink(link) {
    let everOpened = false;
    let finished = false;
    const finish = () => {
      if (!finished) {
        finished = true;
        this.onLinkClosed(link, everOpened);
      }
    };

    link.on("open", () => {
      everOpened = true;
      this.onLinkOpen(link);
    });
    link.on("data", (message) => {
      if (message !== null && typeof message === "object" && typeof message.type === "string") {
        this.onLinkData(link, message);
      }
    });
    link.on("close", finish);
    link.on("error", finish);
  }

  // Closes a link after the messages already sent on it have gone.
  closeAfterSending(link) {
    link.close({ flush: true });
    this.clock.setTimeout(() => link.close(), LINGER_MILLISECONDS);
  }

  // The broker socket can drop while links stay up. Registers again under the
  // same id, waiting longer each time it keeps failing.
  watchBroker() {
    const peer = this.peer;
    let delay = FIRST_BROKER_DELAY_MILLISECONDS;
    peer.on("open", () => {
      delay = FIRST_BROKER_DELAY_MILLISECONDS;
    });
    peer.on("disconnected", () => {
      this.clock.setTimeout(() => {
        if (this.peer === peer && !peer.destroyed && peer.disconnected) {
          peer.reconnect();
        }
      }, delay);
      delay = Math.min(delay * 2, LONGEST_BROKER_DELAY_MILLISECONDS);
    });
  }

  destroyPeer() {
    // Cleared first, so the disconnect that destroy() causes is not retried.
    const peer = this.peer;
    this.peer = null;
    if (peer !== null) {
      peer.destroy();
    }
  }
}

/* ---- host ---- */

// The client id a guest sent when it connected, or "".
function clientIdOfLink(link) {
  if (link.metadata && typeof link.metadata.clientId === "string") {
    return link.metadata.clientId;
  }
  return "";
}

// More events: "join" { guestId, metadata }, "leave" { guestId }. A "message"
// is { message, guestId }. An error status has isCodeTaken when another tab or
// device already holds the code.
export class Host extends Connection {
  constructor({ maxGuests = 1, ...options } = {}) {
    super(options);
    this.maxGuests = maxGuests;
    this.links = new Map(); // guest peer id to open link
    this.code = "";
    this.isClosed = false;
  }

  // Registers under the code and waits for guests. Throws if PeerJS cannot load.
  async start(code) {
    this.isClosed = false;
    const PeerClass = await this.loadLibrary();
    if (this.isClosed) {
      return; // closed while the library loaded
    }
    this.code = code;
    this.setStatus("connecting");

    const peer = new PeerClass(PEER_PREFIX + code, peerOptions());
    this.peer = peer;
    this.watchBroker();

    peer.on("open", () => {
      if (this.peer === peer) {
        this.refreshStatus();
      }
    });
    peer.on("connection", (link) => {
      if (this.peer === peer) {
        this.acceptLink(link);
      }
    });
    peer.on("error", (error) => {
      if (this.peer === peer) {
        this.onPeerError(error);
      }
    });
  }

  // The same client on a new link (a reload or reconnect) replaces its old
  // one. Anyone else over the limit is told there is no room.
  acceptLink(link) {
    const clientId = clientIdOfLink(link);
    const older = [...this.links.values()].find((other) => clientId !== "" && clientIdOfLink(other) === clientId);
    if (older) {
      // Told why, in case it is a second tab that would otherwise reconnect.
      sendOnLink(older, { type: "bye", reason: "replaced" });
      this.drop(older.peer, { isFlushing: true });
    } else if (this.links.size >= this.maxGuests) {
      link.on("open", () => {
        sendOnLink(link, { type: "full" });
        this.closeAfterSending(link);
      });
      return;
    }
    this.bindLink(link);
  }

  onPeerError(error) {
    if (errorType(error) === "unavailable-id") {
      this.setStatus("error", { message: describePeerError(error), isCodeTaken: true });
      return;
    }
    // Guests already attached do not need the broker.
    if (this.links.size > 0 && BROKER_ERRORS.has(errorType(error))) {
      return;
    }
    this.setStatus("error", { message: describePeerError(error) });
  }

  onLinkOpen(link) {
    this.links.set(link.peer, link);
    this.emit("join", { guestId: link.peer, metadata: link.metadata });
    this.refreshStatus();
  }

  onLinkData(link, message) {
    if (this.links.get(link.peer) === link) {
      this.emit("message", { message, guestId: link.peer });
    }
  }

  onLinkClosed(link) {
    // Links this end dropped, and links that never opened, are not in the map.
    if (this.links.get(link.peer) !== link) {
      return;
    }
    this.links.delete(link.peer);
    this.emit("leave", { guestId: link.peer });
    this.refreshStatus();
  }

  // A guest that dropped and one that never came look the same from here.
  refreshStatus() {
    if (this.links.size > 0) {
      this.setStatus("connected");
    } else {
      this.setStatus("waiting");
    }
  }

  // Removed from the map before closing, so no "leave" event follows.
  drop(guestId, { isFlushing = false } = {}) {
    const link = this.links.get(guestId);
    if (!link) {
      return;
    }
    this.links.delete(guestId);
    if (isFlushing) {
      this.closeAfterSending(link);
    } else {
      link.close();
    }
  }

  // Sends to one guest when an id is given, otherwise to all of them.
  send(message, guestId = null) {
    for (const [id, link] of this.links) {
      if (guestId === null || id === guestId) {
        sendOnLink(link, message);
      }
    }
  }

  // isLingering: leaving on purpose, so a last message can still arrive.
  close({ isLingering = false } = {}) {
    this.isClosed = true;
    const hadGuests = this.links.size > 0;
    for (const guestId of [...this.links.keys()]) {
      this.drop(guestId, { isFlushing: isLingering });
    }
    if (isLingering && hadGuests) {
      const peer = this.peer;
      this.peer = null;
      this.clock.setTimeout(() => {
        if (peer !== null) {
          peer.destroy();
        }
      }, LINGER_MILLISECONDS);
    } else {
      this.destroyPeer();
    }
    this.setStatus("idle");
  }
}

/* ---- guest ---- */

// A "message" is { message }. An error status also has errorType.
export class Guest extends Connection {
  constructor({ fetchRelayServers = getRelayIceServers, ...options } = {}) {
    super(options);
    this.fetchRelayServers = fetchRelayServers;
    this.link = null;
    this.code = "";
    this.metadata = null;
    this.isRelayAttempt = false;
    this.attemptNumber = 0;
    this.connectTimer = null;
    this.prefetchTimer = null;
    this.prefetch = null;
    this.PeerConstructor = null;
  }

  // Connects to the host with this code: directly, then once through the
  // relay. forceRelay skips the direct attempt, for testing. Throws if PeerJS
  // cannot load.
  async connect(code, metadata, { forceRelay = false } = {}) {
    this.code = code;
    this.metadata = metadata;
    const attemptNumber = this.attemptNumber;
    this.PeerConstructor = await this.loadLibrary();
    if (attemptNumber !== this.attemptNumber) {
      return; // closed while the library loaded
    }
    const isRelayFirst = forceRelay || relayMemory.read() === code;
    await this.attempt(isRelayFirst);
  }

  // One try at reaching the host.
  async attempt(isRelayAttempt) {
    this.hangUp();
    const attemptNumber = this.attemptNumber;
    this.isRelayAttempt = isRelayAttempt;

    let iceServers = STUN_SERVERS;
    let timeout = CONNECT_TIMEOUT_MILLISECONDS;
    if (isRelayAttempt) {
      this.setStatus("connecting", { message: STATUS_MESSAGES.tryingRelay, isRelayed: true });
      iceServers = await this.takeRelayServers();
      if (attemptNumber !== this.attemptNumber) {
        return; // closed or started again while waiting
      }
      if (iceServers === null) {
        this.setStatus("unreachable");
        return;
      }
      timeout = RELAY_TIMEOUT_MILLISECONDS;
    } else {
      this.setStatus("connecting");
      this.prefetchTimer = this.clock.setTimeout(() => {
        this.prefetch = this.fetchRelayServers();
      }, RELAY_PREFETCH_MILLISECONDS);
    }

    const peer = new this.PeerConstructor(peerOptions(iceServers));
    this.peer = peer;
    this.watchBroker();

    // Nothing reports an error when no path exists, so a timer is needed.
    this.connectTimer = this.clock.setTimeout(() => this.failToReach(), timeout);

    // once, not on: registering with the broker again fires "open" again.
    peer.once("open", () => {
      if (this.peer === peer) {
        this.link = peer.connect(PEER_PREFIX + this.code, { reliable: true, metadata: this.metadata });
        this.bindLink(this.link);
      }
    });
    peer.on("error", (error) => {
      if (this.peer === peer) {
        this.onPeerError(error);
      }
    });
  }

  async takeRelayServers() {
    let pending = this.prefetch;
    this.prefetch = null;
    if (pending === null) {
      pending = this.fetchRelayServers();
    }
    return pending;
  }

  // The path never opened. The direct attempt gets one retry through the
  // relay, and the user sees "connecting" in between.
  failToReach() {
    if (this.status !== "connecting") {
      return;
    }
    if (this.isRelayAttempt) {
      this.hangUp();
      this.setStatus("unreachable");
    } else {
      this.attempt(true);
    }
  }

  onPeerError(error) {
    if (this.status === "connected" && BROKER_ERRORS.has(errorType(error))) {
      return;
    }
    this.hangUp();
    this.setStatus("error", { message: describePeerError(error), errorType: errorType(error) });
  }

  onLinkOpen(link) {
    if (link !== this.link) {
      return;
    }
    this.stopTimers();
    this.prefetch = null;
    this.setStatus("connected");
    if (this.isRelayAttempt) {
      relayMemory.write(this.code);
      this.reportRelay(link);
    } else {
      relayMemory.remove();
    }
  }

  // A relay attempt can still end up direct, so the link is asked.
  async reportRelay(link) {
    const relayed = await isRelayed(link);
    if (relayed && link === this.link && this.status === "connected") {
      this.setStatus("connected", { message: STATUS_MESSAGES.connectedByRelay, isRelayed: true });
    }
  }

  onLinkData(link, message) {
    if (link === this.link) {
      this.emit("message", { message });
    }
  }

  onLinkClosed(link, everOpened) {
    if (link !== this.link) {
      return;
    }
    this.link = null;
    if (everOpened) {
      this.setStatus("dropped");
    } else {
      this.failToReach();
    }
  }

  send(message) {
    if (this.link !== null && this.link.open) {
      sendOnLink(this.link, message);
    }
  }

  stopTimers() {
    this.clock.clearTimeout(this.connectTimer);
    this.clock.clearTimeout(this.prefetchTimer);
  }

  // Lets go of the current attempt without reporting anything.
  hangUp() {
    this.attemptNumber++;
    this.stopTimers();
    const link = this.link;
    this.link = null;
    if (link !== null) {
      link.close();
    }
    this.destroyPeer();
  }

  // Leaving on purpose: "bye" first, and a flushed close so it arrives.
  leave() {
    this.send({ type: "bye" });
    this.attemptNumber++;
    this.stopTimers();
    const link = this.link;
    const peer = this.peer;
    this.link = null;
    this.peer = null;
    if (link !== null) {
      link.close({ flush: true });
    }
    if (peer !== null) {
      this.clock.setTimeout(() => peer.destroy(), LINGER_MILLISECONDS);
    }
    relayMemory.remove();
    this.setStatus("idle");
  }

  close() {
    this.hangUp();
    this.setStatus("idle");
  }
}
