// A small QR code maker, so a join link can be shown with no network and no
// outside script. createQrSvg(text) is what the page uses.
//
// It always uses byte mode with error correction level M, and the smallest
// size (QR "version" 1 to 9) that holds the text: up to 180 bytes, far more
// than a join link needs. Version 10 would store the length differently.
//
// The steps: turn the text into bytes, add check bytes (Reed-Solomon), draw
// the fixed patterns, fill in the data, then try the eight masks and keep the
// one the QR rules score best. In a matrix, 1 is a dark square and 0 a light
// one, and it is read as matrix[row][column].

const LARGEST_VERSION = 9;
const QUIET_ZONE = 4; // light squares around the code
const MASK_COUNT = 8;
const BYTE_MODE = 4;
const PAD_BYTES = [0xec, 0x11];

// For each version: check bytes per block, and groups of [blocks, data bytes].
const VERSIONS = {
  1: { checkBytesPerBlock: 10, groups: [[1, 16]] },
  2: { checkBytesPerBlock: 16, groups: [[1, 28]] },
  3: { checkBytesPerBlock: 26, groups: [[1, 44]] },
  4: { checkBytesPerBlock: 18, groups: [[2, 32]] },
  5: { checkBytesPerBlock: 24, groups: [[2, 43]] },
  6: { checkBytesPerBlock: 16, groups: [[4, 27]] },
  7: { checkBytesPerBlock: 18, groups: [[4, 31]] },
  8: { checkBytesPerBlock: 22, groups: [[2, 38], [2, 39]] },
  9: { checkBytesPerBlock: 22, groups: [[3, 36], [2, 37]] },
};

// Rows and columns where the small square patterns are centred.
const ALIGNMENT_CENTRES = {
  1: [],
  2: [6, 18],
  3: [6, 22],
  4: [6, 26],
  5: [6, 30],
  6: [6, 34],
  7: [6, 22, 38],
  8: [6, 24, 42],
  9: [6, 26, 46],
};

// The 15 format bits for level M, one entry for each mask, already encoded.
const FORMAT_BITS = [0x5412, 0x5125, 0x5e7c, 0x5b4b, 0x45f9, 0x40ce, 0x4f97, 0x4aa0];

// The 18 version bits, which only versions 7 and up carry.
const VERSION_BITS = { 7: 0x07c94, 8: 0x085bc, 9: 0x09a99 };

// One bit of a number, counting from 0 at the right.
function getBit(value, position) {
  return Math.floor(value / 2 ** position) % 2;
}

/* ---- Reed-Solomon check bytes ----
   Arithmetic on bytes in the field the QR rules use: adding is XOR, and
   multiplying is done with tables of powers and logarithms. */

const POWERS = new Array(512);
const LOGARITHMS = new Array(256);

function buildTables() {
  let value = 1;
  for (let exponent = 0; exponent < 255; exponent++) {
    POWERS[exponent] = value;
    LOGARITHMS[value] = exponent;
    value *= 2;
    if (value > 255) {
      value = value ^ 0x11d;
    }
  }
  for (let exponent = 255; exponent < 512; exponent++) {
    POWERS[exponent] = POWERS[exponent - 255];
  }
}
buildTables();

function multiply(first, second) {
  if (first === 0 || second === 0) {
    return 0;
  }
  return POWERS[LOGARITHMS[first] + LOGARITHMS[second]];
}

// The polynomial the data is divided by, highest power first.
function generatorPolynomial(degree) {
  let polynomial = [1];
  for (let root = 0; root < degree; root++) {
    const longer = new Array(polynomial.length + 1).fill(0);
    for (let term = 0; term < polynomial.length; term++) {
      longer[term] ^= polynomial[term];
      longer[term + 1] ^= multiply(polynomial[term], POWERS[root]);
    }
    polynomial = longer;
  }
  return polynomial;
}

// The check bytes for one block: the remainder of that division.
function checkBytesFor(data, count) {
  const generator = generatorPolynomial(count);
  const remainder = new Array(count).fill(0);
  for (const byte of data) {
    const factor = byte ^ remainder[0];
    remainder.shift();
    remainder.push(0);
    for (let position = 0; position < count; position++) {
      remainder[position] ^= multiply(generator[position + 1], factor);
    }
  }
  return remainder;
}

/* ---- the data ---- */

function dataByteCount(version) {
  let total = 0;
  for (const [blockCount, blockSize] of VERSIONS[version].groups) {
    total += blockCount * blockSize;
  }
  return total;
}

// The smallest version that holds the text, or null. The mode and length
// take a byte and a half, so two whole bytes are allowed for them.
function chooseVersion(byteLength) {
  for (let version = 1; version <= LARGEST_VERSION; version++) {
    if (dataByteCount(version) >= byteLength + 2) {
      return version;
    }
  }
  return null;
}

function pushBits(bits, value, length) {
  for (let position = length - 1; position >= 0; position--) {
    bits.push(getBit(value, position));
  }
}

function byteFromBits(bits, start) {
  let byte = 0;
  for (let offset = 0; offset < 8; offset++) {
    byte = byte * 2 + bits[start + offset];
  }
  return byte;
}

// The mode, the length and the text, padded out to fill the version.
function buildDataBytes(bytes, version) {
  const wanted = dataByteCount(version);
  const bits = [];
  pushBits(bits, BYTE_MODE, 4);
  pushBits(bits, bytes.length, 8);
  for (const byte of bytes) {
    pushBits(bits, byte, 8);
  }

  // Up to four 0 bits to end, then 0 bits to a whole byte.
  const endingBitCount = Math.min(4, wanted * 8 - bits.length);
  for (let added = 0; added < endingBitCount; added++) {
    bits.push(0);
  }
  while (bits.length % 8 !== 0) {
    bits.push(0);
  }

  const dataBytes = [];
  for (let start = 0; start < bits.length; start += 8) {
    dataBytes.push(byteFromBits(bits, start));
  }
  let padIndex = 0;
  while (dataBytes.length < wanted) {
    dataBytes.push(PAD_BYTES[padIndex % 2]);
    padIndex++;
  }
  return dataBytes;
}

// Splits the data into blocks, works out each block's check bytes, and deals
// the bytes out one block after another, as the QR rules want them.
function interleaveBlocks(dataBytes, version) {
  const { groups, checkBytesPerBlock } = VERSIONS[version];
  const blocks = [];
  let start = 0;
  for (const [blockCount, blockSize] of groups) {
    for (let block = 0; block < blockCount; block++) {
      const data = dataBytes.slice(start, start + blockSize);
      start += blockSize;
      blocks.push({ data, checkBytes: checkBytesFor(data, checkBytesPerBlock) });
    }
  }

  const result = [];
  const longestBlock = Math.max(...blocks.map((block) => block.data.length));
  for (let position = 0; position < longestBlock; position++) {
    for (const block of blocks) {
      if (position < block.data.length) {
        result.push(block.data[position]);
      }
    }
  }
  for (let position = 0; position < checkBytesPerBlock; position++) {
    for (const block of blocks) {
      result.push(block.checkBytes[position]);
    }
  }
  return result;
}

/* ---- the fixed patterns ----
   `isReserved` marks the squares that data and masks must leave alone. */

function createGrid(size, value) {
  return Array.from({ length: size }, () => new Array(size).fill(value));
}

function setFixed(code, row, column, value) {
  code.modules[row][column] = value;
  code.isReserved[row][column] = true;
}

// A big corner square, with the light border around it.
function placeFinder(code, top, left) {
  for (let down = -1; down <= 7; down++) {
    for (let across = -1; across <= 7; across++) {
      const row = top + down;
      const column = left + across;
      if (row < 0 || row >= code.size || column < 0 || column >= code.size) {
        continue;
      }
      const isOnSide = down >= 0 && down <= 6 && (across === 0 || across === 6);
      const isOnEnd = across >= 0 && across <= 6 && (down === 0 || down === 6);
      const isInCentre = down >= 2 && down <= 4 && across >= 2 && across <= 4;
      let value = 0;
      if (isOnSide || isOnEnd || isInCentre) {
        value = 1;
      }
      setFixed(code, row, column, value);
    }
  }
}

// The dashed lines between the corner squares.
function placeTimingLines(code) {
  for (let position = 8; position < code.size - 8; position++) {
    let value = 0;
    if (position % 2 === 0) {
      value = 1;
    }
    setFixed(code, 6, position, value);
    setFixed(code, position, 6, value);
  }
}

// A small square: dark centre, light ring, dark ring.
function placeAlignmentSquare(code, centreRow, centreColumn) {
  for (let down = -2; down <= 2; down++) {
    for (let across = -2; across <= 2; across++) {
      let value = 1;
      if (Math.max(Math.abs(down), Math.abs(across)) === 1) {
        value = 0;
      }
      setFixed(code, centreRow + down, centreColumn + across, value);
    }
  }
}

// All the small squares, except where a corner square already is.
function placeAlignmentSquares(code, version) {
  const centres = ALIGNMENT_CENTRES[version];
  const farEdge = code.size - 9;
  for (const row of centres) {
    for (const column of centres) {
      const isTopLeft = row <= 8 && column <= 8;
      const isTopRight = row <= 8 && column >= farEdge;
      const isBottomLeft = row >= farEdge && column <= 8;
      if (!isTopLeft && !isTopRight && !isBottomLeft) {
        placeAlignmentSquare(code, row, column);
      }
    }
  }
}

// Holds a square for later, unless a pattern is already there.
function reserve(code, row, column) {
  if (code.modules[row][column] === null) {
    setFixed(code, row, column, 0);
  }
}

// Holds the places where the version and format bits will go.
function reserveInformation(code, version) {
  const { size } = code;
  if (version >= 7) {
    for (let index = 0; index < 18; index++) {
      const along = Math.floor(index / 3);
      const across = size - 11 + (index % 3);
      setFixed(code, across, along, 0);
      setFixed(code, along, across, 0);
    }
  }
  setFixed(code, size - 8, 8, 1); // the one square that is always dark
  for (let position = 0; position < 9; position++) {
    reserve(code, 8, position);
    reserve(code, position, 8);
  }
  for (let position = 0; position < 8; position++) {
    reserve(code, 8, size - 1 - position);
    reserve(code, size - 1 - position, 8);
  }
}

function createFixedPatterns(version) {
  const size = version * 4 + 17;
  const code = { size, modules: createGrid(size, null), isReserved: createGrid(size, false) };
  placeFinder(code, 0, 0);
  placeFinder(code, 0, size - 7);
  placeFinder(code, size - 7, 0);
  placeTimingLines(code);
  placeAlignmentSquares(code, version);
  reserveInformation(code, version);
  return code;
}

// Writes the data bits in two-column strips, from the right, snaking up and
// down and stepping around the reserved squares.
function placeData(code, bytes) {
  const bits = [];
  for (const byte of bytes) {
    pushBits(bits, byte, 8);
  }

  let bitIndex = 0;
  let isGoingUp = true;
  for (let right = code.size - 1; right > 0; right -= 2) {
    // Column 6 is a timing line, so the strips skip over it.
    if (right === 6) {
      right = 5;
    }
    for (let step = 0; step < code.size; step++) {
      let row = step;
      if (isGoingUp) {
        row = code.size - 1 - step;
      }
      for (const column of [right, right - 1]) {
        if (code.isReserved[row][column]) {
          continue;
        }
        let bit = 0;
        if (bitIndex < bits.length) {
          bit = bits[bitIndex];
          bitIndex++;
        }
        code.modules[row][column] = bit;
      }
    }
    isGoingUp = !isGoingUp;
  }
}

/* ---- masks ----
   A mask flips some data squares so the code has no large plain areas. */

// Whether a mask flips the square here.
function isMasked(mask, row, column) {
  switch (mask) {
    case 0:
      return (row + column) % 2 === 0;
    case 1:
      return row % 2 === 0;
    case 2:
      return column % 3 === 0;
    case 3:
      return (row + column) % 3 === 0;
    case 4:
      return (Math.floor(row / 2) + Math.floor(column / 3)) % 2 === 0;
    case 5:
      return ((row * column) % 2) + ((row * column) % 3) === 0;
    case 6:
      return (((row * column) % 2) + ((row * column) % 3)) % 2 === 0;
    default:
      return (((row + column) % 2) + ((row * column) % 3)) % 2 === 0;
  }
}

function applyMask(code, mask) {
  const grid = code.modules.map((line) => line.slice());
  for (let row = 0; row < code.size; row++) {
    for (let column = 0; column < code.size; column++) {
      if (!code.isReserved[row][column] && isMasked(mask, row, column)) {
        grid[row][column] = 1 - grid[row][column];
      }
    }
  }
  return grid;
}

// Says which mask was used, written twice.
function writeFormat(grid, mask) {
  const size = grid.length;
  // Place 0 is the highest of the 15 bits.
  const bit = (place) => getBit(FORMAT_BITS[mask], 14 - place);

  for (let place = 0; place <= 5; place++) {
    grid[8][place] = bit(place);
  }
  grid[8][7] = bit(6);
  grid[8][8] = bit(7);
  grid[7][8] = bit(8);
  for (let place = 9; place <= 14; place++) {
    grid[14 - place][8] = bit(place);
  }

  for (let place = 0; place <= 7; place++) {
    grid[size - 1 - place][8] = bit(place);
  }
  for (let place = 8; place <= 14; place++) {
    grid[8][size - 15 + place] = bit(place);
  }
  grid[size - 8][8] = 1;
}

// Says which version this is, lowest bit first, written twice.
function writeVersion(grid, version) {
  if (version < 7) {
    return;
  }
  const size = grid.length;
  for (let index = 0; index < 18; index++) {
    const bit = getBit(VERSION_BITS[version], index);
    const along = Math.floor(index / 3);
    const across = size - 11 + (index % 3);
    grid[across][along] = bit;
    grid[along][across] = bit;
  }
}

/* ---- scoring a mask: lower is better ---- */

// Five or more of one colour in a row.
function runPenalty(line) {
  let total = 0;
  let runLength = 1;
  for (let position = 1; position <= line.length; position++) {
    if (position < line.length && line[position] === line[position - 1]) {
      runLength++;
      continue;
    }
    if (runLength >= 5) {
      total += 3 + (runLength - 5);
    }
    runLength = 1;
  }
  return total;
}

// Patterns that look like a corner square and could confuse a camera.
const FINDER_LIKE = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0];
const FINDER_LIKE_REVERSED = FINDER_LIKE.slice().reverse();

function hasPatternAt(line, start, pattern) {
  return pattern.every((value, offset) => line[start + offset] === value);
}

function finderPenalty(line) {
  let total = 0;
  for (let start = 0; start + FINDER_LIKE.length <= line.length; start++) {
    if (hasPatternAt(line, start, FINDER_LIKE) || hasPatternAt(line, start, FINDER_LIKE_REVERSED)) {
      total += 40;
    }
  }
  return total;
}

// Two by two blocks of one colour.
function blockPenalty(grid) {
  let total = 0;
  for (let row = 0; row < grid.length - 1; row++) {
    for (let column = 0; column < grid.length - 1; column++) {
      const value = grid[row][column];
      const isBlock = value === grid[row][column + 1] && value === grid[row + 1][column] && value === grid[row + 1][column + 1];
      if (isBlock) {
        total += 3;
      }
    }
  }
  return total;
}

// Too far from half dark and half light.
function balancePenalty(grid) {
  let darkCount = 0;
  for (const line of grid) {
    for (const value of line) {
      darkCount += value;
    }
  }
  const darkPercent = (darkCount * 100) / (grid.length * grid.length);
  return Math.floor(Math.abs(darkPercent - 50) / 5) * 10;
}

function penalty(grid) {
  let score = blockPenalty(grid) + balancePenalty(grid);
  for (let index = 0; index < grid.length; index++) {
    const row = grid[index];
    const column = grid.map((line) => line[index]);
    score += runPenalty(row) + runPenalty(column) + finderPenalty(row) + finderPenalty(column);
  }
  return score;
}

/* ---- the code and its picture ---- */

// Returns { size, modules }, or null if the text is too long.
export function createQrMatrix(text) {
  const bytes = new TextEncoder().encode(text);
  const version = chooseVersion(bytes.length);
  if (version === null) {
    return null;
  }

  const code = createFixedPatterns(version);
  placeData(code, interleaveBlocks(buildDataBytes(bytes, version), version));

  let bestGrid = null;
  let bestScore = Infinity;
  for (let mask = 0; mask < MASK_COUNT; mask++) {
    const grid = applyMask(code, mask);
    writeFormat(grid, mask);
    writeVersion(grid, version);
    const score = penalty(grid);
    if (score < bestScore) {
      bestGrid = grid;
      bestScore = score;
    }
  }
  return { size: code.size, modules: bestGrid };
}

// The QR code as SVG text, or "" if the text is too long. Style it with the
// classes qr-background (light) and qr-modules (dark).
export function createQrSvg(text) {
  const code = createQrMatrix(text);
  if (code === null) {
    return "";
  }

  // One path holds every dark square, which keeps the SVG small.
  let path = "";
  for (let row = 0; row < code.size; row++) {
    for (let column = 0; column < code.size; column++) {
      if (code.modules[row][column] === 1) {
        path += `M${column + QUIET_ZONE} ${row + QUIET_ZONE}h1v1h-1z`;
      }
    }
  }

  const span = code.size + QUIET_ZONE * 2;
  return `<svg viewBox="0 0 ${span} ${span}" shape-rendering="crispEdges" role="img" aria-label="QR code to join this game">
  <rect class="qr-background" width="${span}" height="${span}" rx="1"/>
  <path class="qr-modules" d="${path}"/>
</svg>`;
}
