// The icons: flat stroke drawings in the text colour. Put
// <span data-icon="name"></span> in the page and call hydrateIcons().

// What goes inside each 24 by 24 drawing.
const ICON_SHAPES = {
  play: '<path d="M7 4.5 19 12 7 19.5Z"/>',
  pause: '<path d="M8 5v14M16 5v14"/>',
  stepBack: '<path d="M18 5 8 12l10 7ZM6 5v14"/>',
  stepForward: '<path d="m6 5 10 7-10 7ZM18 5v14"/>',
  faster: '<path d="m4 6 8 6-8 6ZM13 6l8 6-8 6Z"/>',
  slower: '<path d="m20 6-8 6 8 6ZM11 6l-8 6 8 6Z"/>',
  restart: '<path d="M4 12a8 8 0 1 0 2.5-5.8M4 4v5h5"/>',
  undo: '<path d="M9 7 4 12l5 5M4 12h10a6 6 0 0 1 6 6"/>',
  hint: '<path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9c.6.5.9 1.2 1 2.1h5c.1-.9.4-1.6 1-2.1A6 6 0 0 0 12 3Z"/>',
  clear: '<path d="m4 15 9-9 7 7-6 6H8ZM9 10l7 7M14 19h6"/>',
  home: '<path d="M3 11 12 4l9 7M5.5 9.5V20h13V9.5M10 20v-5h4v5"/>',
  settings:
    '<path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/>',
  palette:
    '<path d="M12 3a9 9 0 1 0 0 18c1.5 0 2-1 1.5-2.2-.6-1.4.3-2.8 2-2.8H18a3 3 0 0 0 3-3c0-5.5-4-10-9-10Z"/><path d="M7.5 12h.01M9.5 7.5h.01M14.5 7.5h.01"/>',
  trophy: '<path d="M8 4h8v6a4 4 0 0 1-8 0ZM8 6H4v1a4 4 0 0 0 4 4M16 6h4v1a4 4 0 0 1-4 4M12 14v5M8 20h8"/>',
  group:
    '<circle cx="9" cy="8" r="3.5"/><path d="M3 20a6 6 0 0 1 12 0M16 4.8a3.5 3.5 0 0 1 0 6.4M17 14.3a6 6 0 0 1 4 5.7"/>',
  share:
    '<circle cx="18" cy="5" r="2.5"/><circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="19" r="2.5"/><path d="m8.2 10.8 7.6-4.5M8.2 13.2l7.6 4.5"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M15 5V4H6a2 2 0 0 0-2 2v9h1"/>',
  check: '<path d="m4 12.5 5 5L20 6.5"/>',
  close: '<path d="M18 6 6 18M6 6l12 12"/>',
  arrowLeft: '<path d="M20 12H4M10 6l-6 6 6 6"/>',
  arrowRight: '<path d="M4 12h16M14 6l6 6-6 6"/>',
  film: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M8 4v16M16 4v16M3 9h5M3 15h5M16 9h5M16 15h5"/>',
  flag: '<path d="M5 21V4M5 4h12l-2.5 4L17 12H5"/>',
  volumeOn: '<path d="M4 9h4l5-4v14l-5-4H4ZM16.5 9a4.5 4.5 0 0 1 0 6M19 6.5a8 8 0 0 1 0 11"/>',
  volumeOff: '<path d="M4 9h4l5-4v14l-5-4H4ZM17 9.5l5 5M22 9.5l-5 5"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.7.3-1 .9-1 1.7M12 17h.01"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
  qr: '<path d="M4 4h6v6H4ZM14 4h6v6h-6ZM4 14h6v6H4ZM14 14h2v2h-2ZM18 18h2v2h-2ZM18 14h2M14 20h2"/>',
  star: '<path d="m12 3.5 2.6 5.4 5.9.8-4.3 4.1 1 5.8-5.2-2.8-5.2 2.8 1-5.8-4.3-4.1 5.9-.8Z"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 3"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M19.1 4.9l-1.4 1.4M6.3 17.7l-1.4 1.4"/>',
  moon: '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>',
};

// The whole SVG for a name, or "" for a name there is no icon for.
export function icon(name) {
  if (!Object.hasOwn(ICON_SHAPES, name)) {
    return "";
  }
  return (
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" ' +
    'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' +
    `${ICON_SHAPES[name]}</svg>`
  );
}

// Draws the icon named by an element's data-icon, unless it is there already.
function drawIcon(element) {
  const name = element.dataset.icon;
  if (element.dataset.iconRendered === name) {
    return;
  }
  element.innerHTML = icon(name);
  element.dataset.iconRendered = name;
}

// Draws every icon inside `root`, and `root` itself if it is one. Safe to call again.
export function hydrateIcons(root = document) {
  if (root.matches && root.matches("[data-icon]")) {
    drawIcon(root);
  }
  for (const element of root.querySelectorAll("[data-icon]")) {
    drawIcon(element);
  }
}

// Changes which icon an element shows.
export function setIcon(element, name) {
  element.dataset.icon = name;
  drawIcon(element);
}
