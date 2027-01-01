// Liquid glass for an ordinary page: its bars, menus, trays, floating buttons
// and dialogs bend the real page behind them. Content cards stay plain.
// What counts as glass is chosen in glass.js.
//
//   lens      each glass element gets an SVG displacement filter shaped to
//             it, used as its backdrop-filter. Only Chromium draws that.
//             Elsewhere the CSS gives frosted glass with the same lit edges
//   shapes    a few flat shapes far apart behind the page, slowly turning
//   quality   the High and Low graphics setting
//
// Buttons that join, stretch and snap like drops are in glass-blobs.js.
//
// While it is on, <html> has the class "liquid-glass" and each element it
// shapes has data-lens.

import { startBlobs } from "./glass-blobs.js";

/* ---- graphics quality: high is liquid, low is the plain CSS glass ---- */

const QUALITY_KEY = "glass_quality";
const qualityListeners = new Set();
let currentQuality = null;

function toQuality(value) {
  if (value === "low") {
    return "low";
  }
  return "high";
}

export function getQuality() {
  if (currentQuality !== null) {
    return currentQuality;
  }
  try {
    currentQuality = toQuality(localStorage.getItem(QUALITY_KEY));
  } catch {
    currentQuality = "high";
  }
  return currentQuality;
}

export function setQuality(value) {
  currentQuality = toQuality(value);
  try {
    localStorage.setItem(QUALITY_KEY, currentQuality);
  } catch {
    // Storage is blocked, so the choice lasts for this visit.
  }
  renderQuality();
  tellQualityListeners();
}

export function onQuality(listener) {
  qualityListeners.add(listener);
}

function tellQualityListeners() {
  for (const listener of qualityListeners) {
    listener(getQuality());
  }
}

// Marks the chosen button. Call it again after drawing the picker in script.
export function renderQuality() {
  for (const button of document.querySelectorAll("[data-glass-quality]")) {
    const isChosen = button.dataset.glassQuality === getQuality();
    button.classList.toggle("active", isChosen);
    button.setAttribute("aria-pressed", String(isChosen));
  }
}

// Makes the High and Low buttons work, and follows a change made in another tab.
export function bindQuality() {
  document.addEventListener("click", (event) => {
    if (!event.target.closest) {
      return;
    }
    const picked = event.target.closest("[data-glass-quality]");
    if (picked) {
      setQuality(picked.dataset.glassQuality);
    }
  });
  addEventListener("storage", (event) => {
    if (event.key !== QUALITY_KEY) {
      return;
    }
    currentQuality = null;
    renderQuality();
    tellQualityListeners();
  });
  renderQuality();
}

/* ---- the shapes: few, flat, slowly turning, in the theme's own tint ---- */

const SVG_NAMESPACE = "http://www.w3.org/2000/svg";
const TILE_SIZE = 460; // CSS px between one shape and the next

// A hexagon, a square, a bar and a triangle. No circle: it would not seem to turn.
const SHAPE_PATHS = [
  "M0-42 36-21V21L0 42-36 21V-21Z",
  "M-18-36H18A18 18 0 0 1 36-18V18A18 18 0 0 1 18 36H-18A18 18 0 0 1-36 18V-18A18 18 0 0 1-18-36Z",
  "M-36-18H36A18 18 0 0 1 36 18H-36A18 18 0 0 1-36-18Z",
  "M0-43 38 22H-38Z",
];

// One shape for one square tile of the page. The numbers only scatter the
// shapes, so that none are in line and no two turn alike.
function createShape(row, column) {
  const mixedNumber = column * 7 + row * 13;
  const shape = document.createElementNS(SVG_NAMESPACE, "svg");
  shape.setAttribute("viewBox", "-60 -60 120 120");

  // Every other row sits half a tile along.
  let rowShift = 0.55;
  if (row % 2 !== 0) {
    rowShift = 0.05;
  }
  shape.style.left = `${(column + rowShift + ((mixedNumber * 5) % 9) / 40) * TILE_SIZE}px`;
  shape.style.top = `${(row + 0.3 + ((mixedNumber * 3) % 8) / 32) * TILE_SIZE}px`;

  // Each at its own pace and angle, every other one backwards.
  shape.style.animationDuration = `${45 + (mixedNumber % 4) * 8}s`;
  shape.style.animationDelay = `${-(mixedNumber % 12) * 4}s`;
  if (mixedNumber % 2 !== 0) {
    shape.style.animationDirection = "reverse";
  }

  const path = document.createElementNS(SVG_NAMESPACE, "path");
  path.setAttribute("d", SHAPE_PATHS[(column + row * 3) % 4]);
  shape.append(path);
  return shape;
}

function createShapes() {
  const backdrop = document.createElement("div");
  backdrop.className = "glass-backdrop";
  backdrop.setAttribute("aria-hidden", "true");
  document.documentElement.append(backdrop); // after body, so its sibling rules still hold
  const filledTiles = new Set();

  // Adds what a larger window needs. The CSS colours and turns the shapes.
  function fillWindow() {
    for (let row = 0; (row - 0.5) * TILE_SIZE < innerHeight; row++) {
      for (let column = 0; (column - 1) * TILE_SIZE < innerWidth; column++) {
        const tile = `${row},${column}`;
        if (filledTiles.has(tile)) {
          continue;
        }
        filledTiles.add(tile);
        backdrop.append(createShape(row, column));
      }
    }
  }

  addEventListener("resize", fillWindow);
  fillWindow();
}

/* ---- the lens ---- */

// Other browsers accept an SVG filter behind an element and then draw nothing.
const CAN_BEND = /Chrome\/\d/.test(navigator.userAgent);
const LARGE_SIZE = 150; // px; glass this deep and wide counts as large
const MOST_MAP_PIXELS = 160000; // larger maps are drawn smaller and stretched
const FLUSH_REACH = 200; // px a flush bar's map carries on past the screen
const MOST_KEPT_FILTERS = 80;

let filterSheet = null; // the <svg> the filters live in
const filters = new Map(); // size and shape to { id, filterElement }
let filterCount = 0;

// Which way the edge faces at a point, for a rounded rectangle. The point is
// measured from the middle. Also gives how deep inside the edge it is.
function edgeAt(pointX, pointY, halfWidth, halfHeight, radius) {
  const beyondX = Math.abs(pointX) - halfWidth + radius;
  const beyondY = Math.abs(pointY) - halfHeight + radius;
  const cornerX = Math.max(beyondX, 0);
  const cornerY = Math.max(beyondY, 0);
  const cornerDistance = Math.hypot(cornerX, cornerY);
  const depth = -(Math.min(Math.max(beyondX, beyondY), 0) + cornerDistance - radius);

  let directionX = 0;
  let directionY = 0;
  if (cornerDistance > 0) {
    // In a corner: straight out from the corner's centre.
    directionX = (cornerX / cornerDistance) * Math.sign(pointX);
    directionY = (cornerY / cornerDistance) * Math.sign(pointY);
  } else if (beyondX > beyondY) {
    directionX = Math.sign(pointX);
  } else {
    directionY = Math.sign(pointY);
  }
  return { depth, directionX, directionY };
}

// How hard light bends, from 1 at the rim to 0 at the inner side of the
// bezel. It follows the slope of a squircle.
function bendStrength(depthShare) {
  const fromMiddle = 1 - depthShare;
  const cubed = fromMiddle * fromMiddle * fromMiddle;
  const rise = Math.max(1 - fromMiddle ** 4, 1e-3) ** 0.75;
  return Math.min(1, cubed / rise / 2.2);
}

// A picture whose red and green say how far each pixel's light is bent across
// and down: 128 is not at all. `flush` is "top", "bottom" or "".
function drawBendMap(width, height, radius, bezel, flush) {
  const scale = Math.min(1, Math.sqrt(MOST_MAP_PIXELS / (width * height)));
  const canvasWidth = Math.max(1, Math.round(width * scale));
  const canvasHeight = Math.max(1, Math.round(height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = canvasWidth;
  canvas.height = canvasHeight;
  const context = canvas.getContext("2d");
  const image = context.createImageData(canvasWidth, canvasHeight);

  // A bar flush with the screen's sides only bends along its free edge, so
  // the other edges are pushed far outside the picture.
  let extraSides = 0;
  let extraTop = 0;
  let extraBottom = 0;
  if (flush !== "") {
    extraSides = FLUSH_REACH;
  }
  if (flush === "top") {
    extraTop = FLUSH_REACH;
  }
  if (flush === "bottom") {
    extraBottom = FLUSH_REACH;
  }
  const halfWidth = width / 2 + extraSides;
  const halfHeight = (height + extraTop + extraBottom) / 2;

  for (let row = 0; row < canvasHeight; row++) {
    for (let column = 0; column < canvasWidth; column++) {
      // The middle of this pixel, measured from the middle of the shape.
      const pointX = (column + 0.5) / scale - width / 2;
      const pointY = (row + 0.5) / scale + extraTop - halfHeight;
      const edge = edgeAt(pointX, pointY, halfWidth, halfHeight, radius);
      const depthShare = Math.min(1, Math.max(0, edge.depth / bezel));
      const bend = bendStrength(depthShare);

      // Four bytes to a pixel: red, green, blue, opacity.
      const start = (row * canvasWidth + column) * 4;
      image.data[start] = 128 - edge.directionX * bend * 127;
      image.data[start + 1] = 128 - edge.directionY * bend * 127;
      image.data[start + 2] = 128;
      image.data[start + 3] = 255;
    }
  }
  context.putImageData(image, 0, 0);
  return canvas.toDataURL();
}

function setAttributes(element, attributes) {
  for (const [name, value] of Object.entries(attributes)) {
    element.setAttribute(name, value);
  }
  return element;
}

function createFilterSheet() {
  const sheet = document.createElementNS(SVG_NAMESPACE, "svg");
  setAttributes(sheet, { "aria-hidden": "true", width: "0", height: "0" });
  sheet.style.position = "absolute";
  document.body.append(sheet);
  return sheet;
}

// The id of the filter for one size and shape, made the first time it is asked for.
function filterFor(width, height, radius, flush) {
  const key = [width, height, radius, flush].join();
  const known = filters.get(key);
  if (known) {
    return known.id;
  }

  // 0 for small glass, 1 for the largest. Larger glass bends more.
  const thickness = Math.min(1, Math.max(0, (Math.min(width, height) - 40) / 200));
  const bezel = Math.max(4, Math.min(Math.min(width, height) / 2, 12 + 14 * thickness));
  if (filterSheet === null) {
    filterSheet = createFilterSheet();
  }

  filterCount++;
  const id = `lens-${filterCount}`;
  const area = { x: 0, y: 0, width, height };
  const filterElement = setAttributes(document.createElementNS(SVG_NAMESPACE, "filter"), {
    id,
    ...area,
    filterUnits: "userSpaceOnUse",
    primitiveUnits: "userSpaceOnUse",
    "color-interpolation-filters": "sRGB",
  });

  // The bend picture, then the step that moves the pixels behind by it.
  const picture = setAttributes(document.createElementNS(SVG_NAMESPACE, "feImage"), {
    href: drawBendMap(width, height, radius, bezel, flush),
    ...area,
    preserveAspectRatio: "none",
    result: "bend",
  });
  const displacement = setAttributes(document.createElementNS(SVG_NAMESPACE, "feDisplacementMap"), {
    in: "SourceGraphic",
    in2: "bend",
    scale: 34 + 40 * thickness,
    xChannelSelector: "R",
    yChannelSelector: "G",
  });
  filterElement.append(picture, displacement);
  filterSheet.append(filterElement);
  filters.set(key, { id, filterElement });
  return id;
}

// Which side of the screen a square cornered, full width bar is against.
function flushSide(element, width, height, radius) {
  if (radius !== 0 || width < innerWidth - 20) {
    return "";
  }
  const place = element.getBoundingClientRect();
  if (place.top + height / 2 > innerHeight / 2) {
    return "bottom";
  }
  return "top";
}

function lensNames(isLarge, isUnder) {
  const names = ["on"];
  if (isLarge) {
    names.push("large");
  }
  if (isUnder) {
    names.push("under");
  }
  return names.join(" ");
}

function removeLens(element) {
  element.removeAttribute("data-lens");
  element.style.removeProperty("--lens-bend");
}

// Keeps a filter on every element in `list`, as elements come, go and change
// size. Returns a function that turns the lens on or off.
function createLens(list) {
  const items = new Map(); // element to { under, filterId }
  const waiting = new Set(); // elements to fit on the next frame
  let queuedFrame = 0;
  let needsRescan = true;
  let isOn = false;

  function queueWork() {
    if (queuedFrame === 0) {
      queuedFrame = requestAnimationFrame(work);
    }
  }

  const sizeObserver = new ResizeObserver((changes) => {
    for (const change of changes) {
      waiting.add(change.target);
    }
    queueWork();
  });

  // Gives one element the filter that suits its size now.
  function fit(element) {
    const item = items.get(element);
    const width = element.offsetWidth;
    const height = element.offsetHeight;
    if (!item || !width || !height) {
      return;
    }
    const isLarge = width >= LARGE_SIZE && height >= LARGE_SIZE;
    element.setAttribute("data-lens", lensNames(isLarge, item.under));
    if (!CAN_BEND) {
      return;
    }
    const cornerRadius = parseFloat(getComputedStyle(element).borderTopLeftRadius) || 0;
    const radius = Math.min(cornerRadius, width / 2, height / 2);
    const flush = flushSide(element, width, height, radius);
    item.filterId = filterFor(width, height, Math.round(radius), flush);
    element.style.setProperty("--lens-bend", `url(#${item.filterId})`);
  }

  // Looks over the page for elements that have appeared or gone.
  function rescan() {
    const found = new Map(); // element to whether it is "under"
    for (const entry of list) {
      let selector = entry;
      let isUnder = false;
      if (typeof entry !== "string") {
        selector = entry.select;
        isUnder = entry.under === true;
      }
      for (const element of document.querySelectorAll(selector)) {
        found.set(element, isUnder);
      }
    }
    for (const element of items.keys()) {
      if (found.has(element)) {
        continue;
      }
      items.delete(element);
      sizeObserver.unobserve(element);
      removeLens(element);
    }
    for (const [element, isUnder] of found) {
      if (items.has(element)) {
        continue;
      }
      items.set(element, { under: isUnder, filterId: "" });
      sizeObserver.observe(element); // calls back at once, which fits it
    }
  }

  function removeUnusedFilters() {
    const usedIds = new Set();
    for (const item of items.values()) {
      usedIds.add(item.filterId);
    }
    for (const [key, filter] of filters) {
      if (!usedIds.has(filter.id)) {
        filter.filterElement.remove();
        filters.delete(key);
      }
    }
  }

  function work() {
    queuedFrame = 0;
    if (!isOn) {
      return;
    }
    if (needsRescan) {
      needsRescan = false;
      rescan();
    }
    for (const element of waiting) {
      fit(element);
    }
    waiting.clear();
    if (filters.size > MOST_KEPT_FILTERS) {
      removeUnusedFilters();
    }
  }

  function isElementNode(node) {
    return node.nodeType === 1;
  }

  const pageObserver = new MutationObserver((changes) => {
    const hasElementChange = changes.some((change) => {
      return [...change.addedNodes, ...change.removedNodes].some(isElementNode);
    });
    if (hasElementChange) {
      needsRescan = true;
      queueWork();
    }
  });
  pageObserver.observe(document.body, { childList: true, subtree: true });

  return function setLens(wanted) {
    isOn = wanted;
    for (const element of items.keys()) {
      if (isOn) {
        waiting.add(element);
      } else {
        removeLens(element);
      }
    }
    needsRescan = true;
    queueWork();
  };
}

/* ---- slow devices ---- */

// Watches the frame rate while the page scrolls. Two seconds under about 25
// frames a second calls onSlow.
function createSpeedWatch(isStopped, onSlow) {
  let lastFrameTime = 0;
  let averageGap = 0; // milliseconds between frames, smoothed
  let slowTime = 0; // how long the average has been too high
  let watchUntil = 0;
  let queuedFrame = 0;

  function measure(now) {
    let gap = 16;
    if (lastFrameTime !== 0) {
      gap = now - lastFrameTime;
    }
    lastFrameTime = now;
    if (gap < 1000) {
      averageGap += (gap - averageGap) * 0.05;
      if (averageGap > 40) {
        slowTime += gap;
      } else {
        slowTime = 0;
      }
    }
    if (slowTime > 2000) {
      onSlow();
    }
    queuedFrame = 0;
    if (now < watchUntil && !isStopped()) {
      queuedFrame = requestAnimationFrame(measure);
    }
  }

  function onScroll() {
    if (isStopped() || !document.documentElement.classList.contains("liquid-glass")) {
      return;
    }
    watchUntil = performance.now() + 200;
    if (queuedFrame === 0) {
      lastFrameTime = 0;
      queuedFrame = requestAnimationFrame(measure);
    }
  }
  addEventListener("scroll", onScroll, { passive: true, capture: true });

  return {
    reset() {
      averageGap = 0;
      slowTime = 0;
    },
  };
}

/* ---- starting it ---- */

// lens    selectors of what is glass, or { select, under: true } for a bar
//         that has menus inside it
// shapes  false for a page with a background of its own
// chosen  for an app with a quality setting of its own: { get, on }
export function startGlass({ lens, shapes = true, chosen = null }) {
  // While either of these matches, the glass stays plain.
  const plainerQueries = [matchMedia("(prefers-reduced-transparency: reduce)"), matchMedia("(forced-colors: active)")];
  const setLens = createLens(lens);
  let readQuality = getQuality;
  if (chosen) {
    readQuality = chosen.get;
  }
  let hasShapes = false;
  let isTooSlow = false;

  // Turns the glass on or off to match the setting and the device.
  function follow() {
    const wantsPlain = plainerQueries.some((query) => query.matches);
    const isOn = readQuality() !== "low" && !isTooSlow && !wantsPlain;
    if (isOn && shapes && !hasShapes) {
      hasShapes = true;
      createShapes();
    }
    document.documentElement.classList.toggle("liquid-glass", isOn);
    setLens(isOn);
  }

  // A slow device gets plain glass for the rest of the visit.
  const speedWatch = createSpeedWatch(
    () => isTooSlow,
    () => {
      isTooSlow = true;
      follow();
    },
  );

  // Choosing High again tries again.
  function onSettingChanged() {
    isTooSlow = false;
    speedWatch.reset();
    follow();
  }

  if (chosen) {
    chosen.on(onSettingChanged);
  } else {
    bindQuality();
    onQuality(onSettingChanged);
  }
  for (const query of plainerQueries) {
    query.addEventListener("change", follow);
  }
  follow();
  startBlobs();
}
