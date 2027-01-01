// Buttons that behave like drops of liquid: close together they join by a
// curved neck, and pulled apart the neck stretches, snaps, and both spring
// back. Only while something is opened, pressed or chosen. At rest every
// button is its own plain self.
//
//   trays     an edge tray's buttons pour out of its tab, and back in
//   presses   a pressed button swells, follows the finger a little, and
//             joins the neighbour it is pushed towards
//   pickers   the highlight leaves as a drop and lands on the new choice
//
// The joined shape is drawn by the container's ::before, clipped to the
// outline worked out here. See "drops" in liquid-glass.css.
//
// A "drop" below is a rounded rectangle:
// { centreX, centreY, width, height, radius }, in px.

const reducedMotionQuery = matchMedia("(prefers-reduced-motion: reduce)");
const root = document.documentElement;

function isReady() {
  return root.classList.contains("liquid-glass") && !reducedMotionQuery.matches;
}

const PADDING = 28; // px the drops may bulge past their container
const REACH = 30; // drops closer than half of this join
const PULL = 11; // the furthest a pressed button follows the finger

const BUTTON_SELECTOR = "button, a[href], [role=button], [role=radio]";
const PICKER_SELECTOR = ".mode-toggle, .segmented, [role=radiogroup]";
const CHOSEN_SELECTOR = ".active, .selected, [aria-pressed=true], [aria-checked=true], [aria-selected=true]";

/* ---- the outline round a set of drops ---- */

// How far a point is from a drop's edge. Below zero is inside.
function distanceToDrop(drop, pointX, pointY) {
  const radius = Math.min(drop.radius, drop.width / 2, drop.height / 2);
  const beyondX = Math.abs(pointX - drop.centreX) - drop.width / 2 + radius;
  const beyondY = Math.abs(pointY - drop.centreY) - drop.height / 2 + radius;
  const outside = Math.hypot(Math.max(beyondX, 0), Math.max(beyondY, 0));
  const inside = Math.min(Math.max(beyondX, beyondY), 0);
  return outside + inside - radius;
}

// The distance to all the drops blended together, so that two close ones
// share a curved neck.
function blendedDistance(drops, reach, pointX, pointY) {
  let nearest = 1000;
  for (const drop of drops) {
    const distance = distanceToDrop(drop, pointX, pointY);
    let closeness = 0;
    if (reach > 0.5) {
      closeness = Math.max(reach - Math.abs(nearest - distance), 0) / reach;
    }
    nearest = Math.min(nearest, distance) - (closeness * closeness * reach) / 4;
  }
  return nearest;
}

// The blended distance at every point of a grid laid over the drops.
function measureGrid(drops, reach, width, height, cellSize) {
  const columns = Math.ceil(width / cellSize) + 1;
  const rows = Math.ceil(height / cellSize) + 1;
  const values = new Float32Array(columns * rows);
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      let value = blendedDistance(drops, reach, column * cellSize, row * cellSize);
      const isOuterRing = row === 0 || column === 0 || column >= columns - 1 || row >= rows - 1;
      if (isOuterRing) {
        value = Math.max(value, 0.01); // stays outside, so every outline closes
      }
      values[row * columns + column] = value;
    }
  }
  return { values, columns, rows, cellSize };
}

// A grid cell has four sides: 0 top, 1 right, 2 bottom, 3 left. Each case is
// which corners are inside (1 top left, 2 top right, 4 bottom right, 8 bottom
// left, added up). It lists the sides the outline enters and leaves by.
const OUTLINE_SIDES_BY_CASE = [
  [],
  [3, 0],
  [0, 1],
  [3, 1],
  [1, 2],
  [3, 0, 1, 2],
  [0, 2],
  [3, 2],
  [2, 3],
  [2, 0],
  [0, 1, 2, 3],
  [2, 1],
  [1, 3],
  [1, 0],
  [0, 3],
  [],
];

// How far along a cell side, from 0 to 1, the outline crosses it.
function crossing(level, startValue, endValue) {
  return (level - startValue) / (endValue - startValue || 1e-6);
}

// Where the outline crosses one side of a cell, written for an SVG path.
function pointOnSide(side, cell, level) {
  const { column, row, topLeft, topRight, bottomRight, bottomLeft, cellSize } = cell;
  let pointX = column;
  let pointY = row;
  if (side === 0) {
    pointX = column + crossing(level, topLeft, topRight);
  } else if (side === 1) {
    pointX = column + 1;
    pointY = row + crossing(level, topRight, bottomRight);
  } else if (side === 2) {
    pointX = column + crossing(level, bottomLeft, bottomRight);
    pointY = row + 1;
  } else {
    pointY = row + crossing(level, topLeft, bottomLeft);
  }
  return `${(pointX * cellSize).toFixed(1)} ${(pointY * cellSize).toFixed(1)}`;
}

function cornerCase(cell, level) {
  let number = 0;
  if (cell.topLeft < level) {
    number += 1;
  }
  if (cell.topRight < level) {
    number += 2;
  }
  if (cell.bottomRight < level) {
    number += 4;
  }
  if (cell.bottomLeft < level) {
    number += 8;
  }
  return number;
}

// An SVG path round everywhere in the grid that is below `level`.
function traceOutline({ values, columns, rows, cellSize }, level) {
  const nextSide = new Map(); // one cell side to the side the outline goes to
  const points = new Map(); // cell side to where the outline crosses it

  // Find the pieces of outline in every cell.
  for (let row = 0; row < rows - 1; row++) {
    for (let column = 0; column < columns - 1; column++) {
      const index = row * columns + column;
      const cell = {
        column,
        row,
        cellSize,
        topLeft: values[index],
        topRight: values[index + 1],
        bottomRight: values[index + columns + 1],
        bottomLeft: values[index + columns],
      };
      const sides = OUTLINE_SIDES_BY_CASE[cornerCase(cell, level)];
      if (sides.length === 0) {
        continue;
      }
      // A number for each side, the same from both cells that share it.
      const sideIds = [index * 2, (index + 1) * 2 + 1, (index + columns) * 2, index * 2 + 1];
      for (let pair = 0; pair < sides.length; pair += 2) {
        for (const side of [sides[pair], sides[pair + 1]]) {
          if (!points.has(sideIds[side])) {
            points.set(sideIds[side], pointOnSide(side, cell, level));
          }
        }
        nextSide.set(sideIds[sides[pair]], sideIds[sides[pair + 1]]);
      }
    }
  }

  // Join the pieces up into closed loops.
  let path = "";
  while (nextSide.size > 0) {
    const [start] = nextSide.keys();
    let here = start;
    let loop = "";
    while (nextSide.has(here)) {
      if (loop === "") {
        loop += "M" + points.get(here);
      } else {
        loop += "L" + points.get(here);
      }
      const following = nextSide.get(here);
      nextSide.delete(here);
      here = following;
    }
    path += `${loop}Z`;
  }
  return path;
}

/* ---- springs ---- */

// A value on a spring, pulled towards its target.
function createSpring(value, stiffness = 380) {
  return { value, target: value, speed: 0, stiffness, damping: 0.5 };
}

// Gives a spring somewhere to go. The further it has to go, the more it is
// held back, so that it overshoots by no more than about `overshoot`.
function aimSpring(spring, target, overshoot = 7) {
  const distance = Math.abs(target - spring.value);
  const logRatio = Math.log(Math.min(0.35, overshoot / Math.max(distance, 1)));
  spring.target = target;
  spring.damping = Math.min(0.9, -logRatio / Math.sqrt(Math.PI ** 2 + logRatio * logRatio));
}

// Moves a spring on by some seconds, in small slices to stay steady.
function stepSpring(spring, seconds) {
  const slices = Math.max(4, Math.ceil(seconds / 0.008));
  for (let slice = 0; slice < slices; slice++) {
    const sliceSeconds = seconds / slices;
    const pull = (spring.target - spring.value) * spring.stiffness;
    const drag = spring.speed * 2 * spring.damping * Math.sqrt(spring.stiffness);
    spring.speed += (pull - drag) * sliceSeconds;
    spring.value += spring.speed * sliceSeconds;
  }
}

function isResting(spring, closeness) {
  return Math.abs(spring.target - spring.value) < closeness && Math.abs(spring.speed) < closeness * 12;
}

/* ---- one container's drops, while they move ---- */

// A "scene" is one animation: frame(seconds) returns false when it is done,
// and end() tidies up.
const playing = new Map(); // container to the scene playing in it
let queuedFrame = 0;
let lastFrameTime = 0;

function tick(now) {
  const seconds = Math.min(0.1, Math.max(0.004, (now - lastFrameTime) / 1000));
  lastFrameTime = now;
  for (const [container, scene] of playing) {
    if (!container.isConnected || !isReady() || scene.frame(seconds) === false) {
      scene.end();
    }
  }
  queuedFrame = 0;
  if (playing.size > 0) {
    queuedFrame = requestAnimationFrame(tick);
  }
}

function endSceneIn(container) {
  const scene = playing.get(container);
  if (scene) {
    scene.end();
  }
}

function playScene(container, scene) {
  endSceneIn(container);
  playing.set(container, scene);
  if (queuedFrame === 0) {
    lastFrameTime = performance.now();
    queuedFrame = requestAnimationFrame(tick);
  }
}

// Reading a size makes the browser apply the styles set so far.
function applyStylesNow(element) {
  return element.offsetWidth;
}

// Marks each member so the CSS turns its own background off. `plain` keeps
// its looks, and in glass so does one with a colour of its own.
function markMembers(members, plain, kind, paints) {
  members.forEach((member, index) => {
    let mark = "";
    if (member === plain) {
      mark = "keep";
    } else if (kind === "glass" && paints[index] !== paints[0]) {
      mark = "own";
    }
    member.setAttribute("data-drop", mark);
  });
}

// Back to the buttons' own looks at once; only their shadows fade in.
function restoreLooks(members) {
  for (const member of members) {
    member.style.transition = "none";
  }
  applyStylesNow(members[0]);
  for (const member of members) {
    member.style.transition = "box-shadow 0.25s";
  }
  const fadeAsWritten = members[0].style.transition; // as this browser writes it
  setTimeout(() => {
    for (const member of members) {
      if (member.style.transition === fadeAsWritten) {
        member.style.transition = "";
      }
    }
  }, 280);
}

// Turns on the container's joined shape. `kind` is "glass" or "fill".
// Returns draw(drops, reach, width, height) and remove().
function dressContainer(container, kind, members, fill, plain) {
  const style = getComputedStyle(container);
  const stylesBefore = { position: container.style.position, isolation: container.style.isolation };
  if (style.position === "static") {
    container.style.position = "relative";
  }
  container.style.isolation = "isolate";
  const paints = members.map((member) => getComputedStyle(member).backgroundColor);
  container.style.setProperty("--drop-fill", fill || paints[0]);
  markMembers(members, plain, kind, paints);
  container.setAttribute("data-drops", kind);

  function clipPath(path, prefix) {
    if (path === "") {
      return "inset(50%)";
    }
    return `path(${prefix}"${path}")`;
  }

  return {
    draw(drops, reach, width, height) {
      // The shape is larger than the container by PADDING all round.
      const shifted = drops.map((drop) => ({ ...drop, centreX: drop.centreX + PADDING, centreY: drop.centreY + PADDING }));
      let cellSize = 3;
      if (width * height > 60000) {
        cellSize = 4;
      }
      const grid = measureGrid(shifted, reach, width + PADDING * 2, height + PADDING * 2, cellSize);
      const outline = traceOutline(grid, 0);
      container.style.setProperty("--drop-path", clipPath(outline, ""));
      if (kind === "glass") {
        // The rim is the ring between the outline and one just inside it.
        let rim = "";
        if (outline !== "") {
          rim = outline + traceOutline(grid, -1.3);
        }
        container.style.setProperty("--drop-rim", clipPath(rim, "evenodd, "));
      }
    },
    remove() {
      restoreLooks(members);
      container.removeAttribute("data-drops");
      for (const member of members) {
        member.removeAttribute("data-drop");
      }
      for (const property of ["--drop-path", "--drop-rim", "--drop-fill"]) {
        container.style.removeProperty(property);
      }
      Object.assign(container.style, stylesBefore);
    },
  };
}

// Where an element sits in its container with nothing moving it.
function restingPlace(element, container) {
  const outer = container.getBoundingClientRect();
  const inner = element.getBoundingClientRect();
  return {
    centreX: inner.left - outer.left - container.clientLeft + inner.width / 2,
    centreY: inner.top - outer.top - container.clientTop + inner.height / 2,
    width: inner.width,
    height: inner.height,
    radius: parseFloat(getComputedStyle(element).borderTopLeftRadius) || 0,
  };
}

function isShown(element) {
  return element.offsetWidth > 0 && element.offsetHeight > 0;
}

function kindOf(element) {
  if (element.hasAttribute("data-lens")) {
    return "glass";
  }
  return "fill";
}

// Whether a colour is fully see-through.
function isClear(color) {
  return /^transparent$|, 0\)$|\/ 0\)$/.test(color);
}

function drawsSomething(element, pseudoElement) {
  return !/^(none|normal)$/.test(getComputedStyle(element, pseudoElement).content);
}

// Whether an absolute element inside hangs from something outside `container`.
function hangsFromOutside(element, container) {
  if (getComputedStyle(element).position !== "absolute") {
    return false;
  }
  let parent = element.parentElement;
  while (parent !== container && getComputedStyle(parent).position === "static") {
    parent = parent.parentElement;
  }
  return parent === container;
}

// True where the joined shape would get in the way: the container already
// draws something with ::before or ::after, or making it positioned would
// move a menu that hangs from something further out.
function isTaken(container) {
  if (drawsSomething(container, "::before") || drawsSomething(container, "::after")) {
    return true;
  }
  if (getComputedStyle(container).position !== "static") {
    return false;
  }
  const inside = container.querySelectorAll("*");
  if (inside.length > 300) {
    return true;
  }
  return [...inside].some((element) => hangsFromOutside(element, container));
}

/* ---- trays ---- */

// Elements that wrap some of the buttons inside the tray. They hold still.
function innerGroups(tray, buttons) {
  const groups = new Set();
  for (const button of buttons) {
    let parent = button.parentElement;
    while (parent !== tray && !parent.matches(".tray-buttons")) {
      groups.add(parent);
      parent = parent.parentElement;
    }
  }
  return groups;
}

// Where each tray drop starts and ends, and its springs. The first is the tab.
function trayDrop(element, rest, index, open, startedAt, shutPlace) {
  const isTab = index === 0;

  // Where it is when shut away.
  let shutScale = 0;
  if (isTab) {
    shutScale = 1;
  }
  const shut = { centreX: shutPlace.centreX, centreY: shutPlace.centreY, scale: shutScale };
  const opened = { centreX: rest.centreX, centreY: rest.centreY, scale: 1 };

  let origin = startedAt;
  if (!origin) {
    if (!open) {
      origin = opened;
    } else if (isTab) {
      origin = shut;
    } else {
      origin = { ...shut, scale: 0.45 };
    }
  }
  let destination = shut;
  if (open) {
    destination = opened;
  }

  // Buttons set off one after another. Closing, the tab goes last.
  let delay = 0;
  if (!isTab && open) {
    delay = 0.03 + (index - 1) * 0.022;
  } else if (!isTab) {
    delay = (index - 1) * 0.012;
  } else if (!open) {
    delay = 0.07;
  }

  let stiffnessX = 300;
  if (isTab) {
    stiffnessX = 380;
  }
  return {
    element,
    rest,
    destination,
    delay,
    isSent: false,
    centreX: createSpring(origin.centreX, stiffnessX),
    centreY: createSpring(origin.centreY, 300),
    scale: createSpring(origin.scale, 300),
  };
}

// The outline of a moving tray drop, stretched along the way it is going.
function stretchedDrop(moving) {
  const across = Math.min(0.35, Math.abs(moving.centreX.speed) / 2600);
  const down = Math.min(0.35, Math.abs(moving.centreY.speed) / 2600);
  const scale = moving.scale.value;
  return {
    centreX: moving.centreX.value,
    centreY: moving.centreY.value,
    radius: moving.rest.radius * scale,
    width: moving.rest.width * scale * (1 + across - down * 0.6),
    height: moving.rest.height * scale * (1 + down - across * 0.6),
  };
}

// Plays a tray opening or closing.
function pourTray(tray, open) {
  const tab = tray.querySelector(".tray-tab");
  const buttons = [...tray.querySelectorAll(".tray-buttons :is(button, a)")].filter(isShown);
  if (!tab || !isShown(tab) || buttons.length === 0) {
    return;
  }
  if (!playing.has(tray) && isTaken(tray)) {
    return;
  }

  // If it is already moving, carry on from where the drops are now.
  const members = [tab, ...buttons];
  let startedAt = [];
  const oldScene = playing.get(tray);
  if (oldScene && oldScene.positions) {
    startedAt = oldScene.positions();
  }
  endSceneIn(tray);

  // Measured open and still, whatever the tray's own CSS is halfway through.
  tray.style.transition = "none";
  tray.style.transform = "none";
  const groups = innerGroups(tray, buttons);
  for (const element of [...groups, ...members]) {
    Object.assign(element.style, { transition: "none", translate: "none", scale: "none", opacity: "1" });
  }
  const rests = members.map((member) => restingPlace(member, tray));
  const trayArea = tray.getBoundingClientRect();
  const [tabRest] = rests;
  const isOnRight = trayArea.left + trayArea.width / 2 > innerWidth / 2;

  // Tucked away, the tab stands at the screen's edge and the rest are in it.
  let edge = -trayArea.left;
  let tabInward = tabRest.width / 2;
  let buttonInward = -6;
  if (isOnRight) {
    edge = innerWidth - trayArea.left;
    tabInward = -tabRest.width / 2;
    buttonInward = 6;
  }
  const tabShut = { centreX: edge + tabInward, centreY: tabRest.centreY };
  const buttonShut = { centreX: edge + buttonInward, centreY: tabRest.centreY };

  const look = dressContainer(tray, kindOf(tab), members);
  const drops = rests.map((rest, index) => {
    let shutPlace = buttonShut;
    if (index === 0) {
      shutPlace = tabShut;
    }
    return trayDrop(members[index], rest, index, open, startedAt[index], shutPlace);
  });
  let age = 0;
  let reach = REACH;

  // Puts the buttons where their springs are and draws the shape round them.
  function place() {
    for (const drop of drops) {
      const shiftX = drop.centreX.value - drop.rest.centreX;
      const shiftY = drop.centreY.value - drop.rest.centreY;
      drop.element.style.translate = `${shiftX.toFixed(2)}px ${shiftY.toFixed(2)}px`;
      drop.element.style.scale = drop.scale.value.toFixed(3);
      if (drop !== drops[0]) {
        drop.element.style.opacity = Math.max(0, Math.min(1, (drop.scale.value - 0.5) * 2.4)).toFixed(2);
      }
    }
    const visible = drops.filter((drop) => drop.scale.value > 0.05);
    look.draw(visible.map(stretchedDrop), reach, trayArea.width, trayArea.height);
  }

  // Moves one drop on. Returns whether it is still going.
  function moveDrop(drop, seconds) {
    if (age < drop.delay) {
      return true;
    }
    if (!drop.isSent) {
      drop.isSent = true;
      aimSpring(drop.centreX, drop.destination.centreX, 5);
      aimSpring(drop.centreY, drop.destination.centreY, 7);
      aimSpring(drop.scale, drop.destination.scale, 0.08);
    }
    stepSpring(drop.centreX, seconds);
    stepSpring(drop.centreY, seconds);
    stepSpring(drop.scale, seconds);
    return !isResting(drop.centreX, 0.4) || !isResting(drop.centreY, 0.4) || !isResting(drop.scale, 0.01);
  }

  playScene(tray, {
    positions() {
      return drops.map((drop) => ({ centreX: drop.centreX.value, centreY: drop.centreY.value, scale: drop.scale.value }));
    },
    frame(seconds) {
      age += seconds;
      let isMoving = false;
      for (const drop of drops) {
        if (moveDrop(drop, seconds)) {
          isMoving = true;
        }
      }
      // The necks thin out once they have had their stretch, and snap.
      let holdTime = 0.3;
      let thinTime = 0.2;
      if (open) {
        holdTime = 0.2;
        thinTime = 0.42;
      }
      const slack = Math.max(0, 1 - Math.max(0, age - holdTime) / thinTime);
      reach = REACH * slack;
      place();
      return (isMoving || reach > 0.5) && age < 1.6;
    },
    end() {
      playing.delete(tray);
      look.remove();
      tray.style.removeProperty("transform");
      for (const element of [...groups, ...members]) {
        for (const property of ["translate", "scale", "opacity"]) {
          element.style.removeProperty(property);
        }
      }
      applyStylesNow(tray); // lands on the tray's own CSS with no transition
      for (const element of [tray, ...groups]) {
        element.style.removeProperty("transition");
      }
    },
  });
  place();
}

// Pours a tray whenever its "collapsed" class is added or taken away.
function watchTrays() {
  for (const tray of document.querySelectorAll(".tray")) {
    let isShut = tray.classList.contains("collapsed");
    const observer = new MutationObserver(() => {
      const isShutNow = tray.classList.contains("collapsed");
      if (isShutNow === isShut) {
        return;
      }
      isShut = isShutNow;
      if (isReady() && !root.classList.contains("tray-start-collapsed")) {
        pourTray(tray, !isShutNow);
      }
    });
    observer.observe(tray, { attributes: true, attributeFilter: ["class"] });
  }
}

/* ---- presses ---- */

// Whether a neighbour can join in with a pressed button.
function canJoin(button, kind, paint) {
  if (!isShown(button) || button.offsetHeight > 70 || button.offsetWidth > 260 || kindOf(button) !== kind) {
    return false;
  }
  const style = getComputedStyle(button);
  // One put on a layer of its own by the site keeps its stacking.
  const isOnOwnLayer = style.zIndex !== "auto" && style.position !== "static";
  return !isOnOwnLayer && (kind !== "fill" || style.backgroundColor === paint);
}

// Small buttons side by side: in a tray, a bar, or floating as glass.
function groupOf(element) {
  if (element.closest(PICKER_SELECTOR) || !element.closest(".tray, header, nav, .topbar, [data-lens]")) {
    return null;
  }
  if (element.closest("dialog, [role=dialog], .modal")) {
    return null;
  }
  const tray = element.closest(".tray");
  let container = element.parentElement;
  let neighbourSelector = `:scope > :is(${BUTTON_SELECTOR})`;
  if (tray) {
    container = tray;
    neighbourSelector = ".tray-tab, .tray-buttons :is(button, a)";
  }
  const kind = kindOf(element);
  const paint = getComputedStyle(element).backgroundColor;
  if (kind === "fill" && isClear(paint)) {
    return null;
  }
  const list = [...container.querySelectorAll(neighbourSelector)].filter((button) => canJoin(button, kind, paint));
  if (list.length > 1 && list.includes(element) && !isTaken(container)) {
    return { container, kind, list, paint };
  }
  return null;
}

// How far the button moves for a finger that has moved this far.
function softPull(movement) {
  return PULL * Math.tanh(movement / 42);
}

// Plays a button being pressed, held and let go.
function pressButton(element, event) {
  const group = groupOf(element);
  if (!group || playing.has(group.container)) {
    return;
  }
  const { container, kind, list, paint } = group;
  const area = container.getBoundingClientRect();
  if (area.width * area.height > 260000) {
    return;
  }
  const rests = list.map((button) => restingPlace(button, container));
  const pressedIndex = list.indexOf(element);
  let fill = "";
  if (kind === "fill") {
    fill = paint;
  }
  const look = dressContainer(container, kind, list, fill);
  const moveX = createSpring(0, 420);
  const moveY = createSpring(0, 420);
  const scale = createSpring(1, 420);
  const stylesBefore = { translate: element.style.translate, scale: element.style.scale };
  element.style.transition = "none";
  aimSpring(scale, 1.16, 0.05);
  let isHeld = true;
  let heldFor = 0; // seconds since the press, then since letting go
  let reach = 0;

  function onMove(moveEvent) {
    if (moveEvent.pointerId !== event.pointerId) {
      return;
    }
    aimSpring(moveX, softPull(moveEvent.clientX - event.clientX), 4);
    aimSpring(moveY, softPull(moveEvent.clientY - event.clientY), 4);
  }
  function onRelease(releaseEvent) {
    if (releaseEvent.pointerId !== event.pointerId || !isHeld) {
      return;
    }
    isHeld = false;
    heldFor = 0;
    aimSpring(moveX, 0, 4);
    aimSpring(moveY, 0, 4);
    aimSpring(scale, 1, 0.06);
    stopListening();
  }
  // A link would be picked up and dragged instead.
  function onDragStart(dragEvent) {
    dragEvent.preventDefault();
  }
  function stopListening() {
    removeEventListener("pointermove", onMove, true);
    removeEventListener("pointerup", onRelease, true);
    removeEventListener("pointercancel", onRelease, true);
    removeEventListener("dragstart", onDragStart, true);
  }
  addEventListener("pointermove", onMove, true);
  addEventListener("pointerup", onRelease, true);
  addEventListener("pointercancel", onRelease, true);
  addEventListener("dragstart", onDragStart, true);

  function currentDrop(rest, index) {
    if (index !== pressedIndex) {
      return rest;
    }
    return {
      centreX: rest.centreX + moveX.value,
      centreY: rest.centreY + moveY.value,
      width: rest.width * scale.value,
      height: rest.height * scale.value,
      radius: rest.radius * scale.value,
    };
  }

  playScene(container, {
    frame(seconds) {
      heldFor += seconds;
      stepSpring(moveX, seconds);
      stepSpring(moveY, seconds);
      stepSpring(scale, seconds);
      if (isHeld) {
        reach = Math.min(REACH, reach + seconds * 220);
      } else {
        reach = reach * Math.exp(-seconds * 7);
      }
      element.style.translate = `${moveX.value.toFixed(2)}px ${moveY.value.toFixed(2)}px`;
      element.style.scale = scale.value.toFixed(3);
      look.draw(rests.map(currentDrop), reach, area.width, area.height);
      const isSettling = reach > 0.5 || !isResting(moveX, 0.3) || !isResting(moveY, 0.3) || !isResting(scale, 0.008);
      return element.isConnected && heldFor < 12 && (isHeld || isSettling);
    },
    end() {
      playing.delete(container);
      stopListening();
      look.remove();
      element.style.translate = stylesBefore.translate;
      element.style.scale = stylesBefore.scale;
    },
  });
}

/* ---- pickers ---- */

function isChosen(button) {
  return button.matches(CHOSEN_SELECTOR);
}

// Any row of buttons with exactly one chosen, whatever the site calls it.
function pickerOf(element) {
  const container = element.closest(PICKER_SELECTOR) ?? element.parentElement;
  const buttons = [...container.querySelectorAll(BUTTON_SELECTOR)].filter(isShown);
  if (buttons.length > 1 && buttons.length < 25 && buttons.filter(isChosen).length === 1) {
    return container;
  }
  return null;
}

function chosenIn(container) {
  return [...container.querySelectorAll(BUTTON_SELECTOR)].find((button) => isChosen(button) && isShown(button));
}

// The colour a button is going to have, past the site's own fade.
function paintOf(element) {
  const transitionBefore = element.style.transition;
  element.style.transition = "none";
  const { backgroundColor: fill, borderTopColor: line, borderTopWidth: lineWidth } = getComputedStyle(element);
  element.style.transition = transitionBefore;
  return { fill, isBare: isClear(fill) && (isClear(line) || lineWidth === "0px") };
}

function springPlace(place, widthShare, heightShare, stiffness, sizeStiffness) {
  return {
    centreX: createSpring(place.centreX, stiffness),
    centreY: createSpring(place.centreY, stiffness),
    width: createSpring(place.width * widthShare, sizeStiffness),
    height: createSpring(place.height * heightShare, sizeStiffness),
  };
}

// Plays the highlight moving from the old choice to the new one.
function hopHighlight(container, oldButton, newButton, paintBefore) {
  const { fill } = paintOf(newButton);
  const leftBehind = paintOf(oldButton);
  // Colour swatches keep their colour, so there is no highlight to move.
  if (isClear(fill) || leftBehind.fill === paintBefore) {
    return;
  }
  endSceneIn(container);
  if (isTaken(container)) {
    return;
  }
  const area = container.getBoundingClientRect();
  if (!area.width || area.height > 420) {
    return;
  }
  const start = restingPlace(oldButton, container);
  const finish = restingPlace(newButton, container);
  let plain = oldButton;
  if (leftBehind.isBare) {
    plain = null;
  }
  const look = dressContainer(container, "fill", [oldButton, newButton], fill, plain);

  // The leading drop heads straight for the new choice.
  const lead = springPlace(start, 1, 1, 330, 330);
  aimSpring(lead.centreX, finish.centreX, 6);
  aimSpring(lead.centreY, finish.centreY, 4);
  aimSpring(lead.width, finish.width, 6);
  aimSpring(lead.height, finish.height, 4);

  // What is left behind draws up into a small drop, then follows.
  const beadSize = Math.min(start.height, start.width) * 0.42;
  const tail = springPlace(start, 0.8, 0.86, 240, 420);
  aimSpring(tail.width, beadSize, 2);
  aimSpring(tail.height, beadSize, 2);

  let age = 0;
  let isTailSent = false;
  let hasJoined = false;

  function currentDrops() {
    // The leading drop stretches along the way it is going.
    const rush = Math.min(0.22, Math.hypot(lead.centreX.speed, lead.centreY.speed) / 5000);
    let widthFactor;
    let heightFactor;
    if (Math.abs(lead.centreX.speed) >= Math.abs(lead.centreY.speed)) {
      widthFactor = 1 + rush;
      heightFactor = 1 - rush;
    } else {
      widthFactor = 1 - rush * 0.5;
      heightFactor = 1 + rush;
    }
    const drops = [
      {
        centreX: lead.centreX.value,
        centreY: lead.centreY.value,
        radius: finish.radius,
        width: lead.width.value * widthFactor,
        height: lead.height.value * heightFactor,
      },
    ];
    if (!hasJoined) {
      drops.push({
        centreX: tail.centreX.value,
        centreY: tail.centreY.value,
        width: tail.width.value,
        height: tail.height.value,
        radius: 99,
      });
    }
    return drops;
  }

  playScene(container, {
    frame(seconds) {
      age += seconds;
      if (age > 0.13 && !isTailSent) {
        isTailSent = true;
        aimSpring(tail.centreX, finish.centreX, 1);
        aimSpring(tail.centreY, finish.centreY, 1);
      }
      const gap = Math.hypot(tail.centreX.value - lead.centreX.value, tail.centreY.value - lead.centreY.value);
      if (isTailSent && !hasJoined && gap < Math.max(finish.width, finish.height) / 2) {
        // It lands, and the drop wobbles.
        hasJoined = true;
        lead.width.speed += 150;
        lead.height.speed -= 60;
        lead.width.damping = 0.32;
        lead.height.damping = 0.32;
      }
      for (const spring of [...Object.values(lead), ...Object.values(tail)]) {
        stepSpring(spring, seconds);
      }
      let reach = 24;
      if (hasJoined) {
        reach = 0;
      }
      look.draw(currentDrops(), reach, area.width, area.height);
      const hasSettled = hasJoined && Object.values(lead).every((spring) => isResting(spring, 0.4));
      return age < 1.4 && !hasSettled;
    },
    end() {
      playing.delete(container);
      look.remove();
    },
  });
}

/* ---- starting it ---- */

// The button an event happened on, if any.
function buttonFor(target) {
  if (!target.closest) {
    return null;
  }
  return target.closest(BUTTON_SELECTOR);
}

function onPointerDown(event) {
  if (!isReady() || event.button !== 0 || !event.isPrimary) {
    return;
  }
  const button = buttonFor(event.target);
  if (button && !button.disabled) {
    pressButton(button, event);
  }
}

function onClick(event) {
  if (!isReady()) {
    return;
  }
  const button = buttonFor(event.target);
  if (!button) {
    return;
  }
  const container = pickerOf(button);
  if (!container) {
    return;
  }
  const oldButton = chosenIn(container);
  const paintBefore = paintOf(oldButton).fill;
  // Once the site's own click handlers have run.
  setTimeout(() => {
    if (!container.isConnected) {
      return;
    }
    const newButton = chosenIn(container);
    const hasMoved = oldButton && newButton && oldButton !== newButton;
    if (hasMoved && oldButton.isConnected && isReady()) {
      hopHighlight(container, oldButton, newButton, paintBefore);
    }
  });
}

// Works out the rest from the page. On Low, or with reduced motion, the
// site's own CSS transitions play instead.
export function startBlobs() {
  watchTrays();
  addEventListener("pointerdown", onPointerDown, true);
  addEventListener("click", onClick, true);
}
