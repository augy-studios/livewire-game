// Seeded randomness. The same text always gives the same run of numbers, in
// every browser and on the server, which is what makes a seed shareable and
// lets the API rebuild a level exactly.
//
// Integer arithmetic only. Math.random cannot be seeded.

// Turns any text into a well mixed 32 bit number (one half of cyrb53).
export function hashText(text) {
  let firstHash = 0xdeadbeef;
  let secondHash = 0x41c6ce57;

  for (let index = 0; index < text.length; index++) {
    const characterCode = text.charCodeAt(index);
    firstHash = Math.imul(firstHash ^ characterCode, 2654435761);
    secondHash = Math.imul(secondHash ^ characterCode, 1597334677);
  }

  const mixedFirst =
    Math.imul(firstHash ^ (firstHash >>> 16), 2246822507) ^ Math.imul(secondHash ^ (secondHash >>> 13), 3266489909);
  const mixedSecond =
    Math.imul(secondHash ^ (secondHash >>> 16), 2246822507) ^ Math.imul(mixedFirst ^ (mixedFirst >>> 13), 3266489909);

  return (mixedFirst ^ mixedSecond) >>> 0;
}

// Returns a function that works like Math.random, from 0 up to but not
// including 1, but always in the same order for the same number (mulberry32).
export function createRandomFromNumber(seedNumber) {
  let state = seedNumber >>> 0;

  return function nextRandom() {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = state;
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

// The same, started from text such as a seed.
export function createRandomFromText(text) {
  return createRandomFromNumber(hashText(text));
}

// One item of a list, chosen at random.
export function pickRandomItem(random, list) {
  return list[Math.floor(random() * list.length)];
}

// The list in a random order (Fisher-Yates). The original is left alone.
export function shuffleList(random, list) {
  const shuffled = list.slice();
  for (let index = shuffled.length - 1; index > 0; index--) {
    const otherIndex = Math.floor(random() * (index + 1));
    const heldItem = shuffled[index];
    shuffled[index] = shuffled[otherIndex];
    shuffled[otherIndex] = heldItem;
  }
  return shuffled;
}
