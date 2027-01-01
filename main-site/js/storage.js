// Small wrappers around localStorage. A browser can refuse storage (private
// windows, full disks), and the game has to carry on without it.

export function readText(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function writeText(key, text) {
  try {
    localStorage.setItem(key, text);
  } catch {
    // Nothing to do: the value is simply not remembered.
  }
}

export function removeText(key) {
  try {
    localStorage.removeItem(key);
  } catch {
    // As above.
  }
}

// The stored value, or the fallback if there is none or it is damaged.
export function readJson(key, fallback) {
  const text = readText(key);
  if (text === null) {
    return fallback;
  }
  try {
    const value = JSON.parse(text);
    if (value === null) {
      return fallback;
    }
    return value;
  } catch {
    return fallback;
  }
}

export function writeJson(key, value) {
  writeText(key, JSON.stringify(value));
}
