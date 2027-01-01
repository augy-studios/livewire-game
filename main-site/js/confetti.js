// Confetti for a solved level: a short burst of flat pieces from both bottom
// corners, on a canvas laid over the whole page. Nothing at all for people who
// ask their system for reduced motion.

const PIECE_COLORS = ["#ff4d6d", "#ff9f1c", "#ffd60a", "#2ec46d", "#2bb3ff", "#7b61ff", "#ff6ad5"];
const PIECES_PER_SIDE = 60;
const GRAVITY = 1400; // px per second, per second
const DRAG = 0.9; // share of sideways speed kept each second
const LIFE_MILLISECONDS = 2400;

let canvas = null;
let context = null;
let pieces = [];
let queuedFrame = 0;
let lastFrameTime = 0;

// Sizes the canvas to the window, sharp on high density screens.
function resizeCanvas() {
  const density = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(innerWidth * density);
  canvas.height = Math.round(innerHeight * density);
  context.setTransform(density, 0, 0, density, 0, 0);
}

function createCanvas() {
  canvas = document.createElement("canvas");
  canvas.className = "confetti";
  canvas.setAttribute("aria-hidden", "true");
  document.body.append(canvas);
  context = canvas.getContext("2d");
  resizeCanvas();
  window.addEventListener("resize", resizeCanvas);
}

function removeCanvas() {
  window.removeEventListener("resize", resizeCanvas);
  canvas.remove();
  canvas = null;
  context = null;
  pieces = [];
}

function randomBetween(lowest, highest) {
  return lowest + Math.random() * (highest - lowest);
}

// One piece thrown up and inwards from a bottom corner.
function createPiece(isFromLeft, now) {
  // Fast enough to reach about the top third of the screen, whatever its size.
  const topSpeed = Math.sqrt(2 * GRAVITY * innerHeight * 0.75);
  const speed = topSpeed * randomBetween(0.55, 1.15);
  let aim = -118; // degrees: up and to the left
  let startX = innerWidth + 10;
  if (isFromLeft) {
    aim = -62;
    startX = -10;
  }
  const angle = (aim + randomBetween(-17, 17)) * (Math.PI / 180);
  return {
    positionX: startX,
    positionY: innerHeight + 10,
    speedX: Math.cos(angle) * speed,
    speedY: Math.sin(angle) * speed,
    width: randomBetween(6, 12),
    height: randomBetween(4, 9),
    rotation: randomBetween(0, Math.PI * 2),
    spin: randomBetween(-7, 7),
    flip: randomBetween(0, Math.PI * 2),
    flipSpeed: randomBetween(6, 14),
    color: PIECE_COLORS[Math.floor(Math.random() * PIECE_COLORS.length)],
    bornAt: now,
  };
}

function movePiece(piece, seconds) {
  const kept = Math.pow(DRAG, seconds);
  if (piece.speedY > 0) {
    // Flutters down slower than it flew up.
    piece.speedY += GRAVITY * seconds * 0.35;
  } else {
    piece.speedY += GRAVITY * seconds;
  }
  piece.speedX *= kept;
  if (piece.speedY > 0) {
    piece.speedY *= Math.pow(0.4, seconds);
  } else {
    piece.speedY *= kept;
  }
  piece.positionX += piece.speedX * seconds + Math.sin(piece.flip) * 20 * seconds;
  piece.positionY += piece.speedY * seconds;
  piece.rotation += piece.spin * seconds;
  piece.flip += piece.flipSpeed * seconds;
}

// Draws one piece, fading it out over the last quarter of its life.
function drawPiece(piece, now) {
  const age = (now - piece.bornAt) / LIFE_MILLISECONDS;
  context.save();
  context.globalAlpha = Math.min(1, Math.max(0, (1 - age) / 0.25));
  context.translate(piece.positionX, piece.positionY);
  context.rotate(piece.rotation);
  context.scale(1, Math.cos(piece.flip)); // turning over in the air
  context.fillStyle = piece.color;
  context.fillRect(-piece.width / 2, -piece.height / 2, piece.width, piece.height);
  context.restore();
}

function animate(now) {
  const seconds = Math.min(Math.max(now - lastFrameTime, 0) / 1000, 0.05);
  lastFrameTime = now;
  context.clearRect(0, 0, innerWidth, innerHeight);
  pieces = pieces.filter((piece) => now - piece.bornAt < LIFE_MILLISECONDS && piece.positionY < innerHeight + 40);
  for (const piece of pieces) {
    movePiece(piece, seconds);
    drawPiece(piece, now);
  }
  if (pieces.length > 0) {
    queuedFrame = requestAnimationFrame(animate);
  } else {
    removeCanvas();
  }
}

// One celebration. Calling it again while pieces are falling adds to them.
export function celebrate() {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches || document.hidden) {
    return;
  }
  if (canvas === null) {
    createCanvas();
  }
  const now = performance.now();
  for (let count = 0; count < PIECES_PER_SIDE; count++) {
    pieces.push(createPiece(true, now));
    pieces.push(createPiece(false, now));
  }
  cancelAnimationFrame(queuedFrame);
  lastFrameTime = now;
  queuedFrame = requestAnimationFrame(animate);
}
