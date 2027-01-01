// The eight symbols and their neon colours, and the paths that draw them on
// a canvas. Each has its own shape as well as its own colour, so nobody has
// to tell two colours apart. The first three belong to a mix: red, blue and
// purple. Every colour is at least 3:1 against the dark field.

export const SYMBOLS = [
  { name: "red circle", shape: "circle", colour: "#ff5070" },
  { name: "blue square", shape: "square", colour: "#5b9dff" },
  { name: "purple triangle", shape: "triangle", colour: "#c07bff" },
  { name: "green diamond", shape: "diamond", colour: "#22e052" },
  { name: "yellow pentagon", shape: "pentagon", colour: "#ffe100" },
  { name: "orange wedge", shape: "wedge", colour: "#ff7a1f" },
  { name: "pink hexagon", shape: "hexagon", colour: "#ee4fe6" },
  { name: "cyan octagon", shape: "octagon", colour: "#22dcf2" },
];

// How each polygon is made: its corners, the angle of the first one, how big
// it is next to the circle, and how far it moves down to look centred.
const POLYGONS = {
  square: { corners: 4, firstAngle: Math.PI / 4, size: 1.22, shiftDown: 0 },
  triangle: { corners: 3, firstAngle: -Math.PI / 2, size: 1.24, shiftDown: 0.2 },
  wedge: { corners: 3, firstAngle: Math.PI / 2, size: 1.24, shiftDown: -0.2 },
  diamond: { corners: 4, firstAngle: 0, size: 1.12, shiftDown: 0 },
  pentagon: { corners: 5, firstAngle: -Math.PI / 2, size: 1.1, shiftDown: 0 },
  hexagon: { corners: 6, firstAngle: -Math.PI / 2, size: 1.06, shiftDown: 0 },
  octagon: { corners: 8, firstAngle: Math.PI / 8, size: 1.04, shiftDown: 0 },
};

// How far below its dot the middle of a symbol is, for writing inside it.
export function symbolMiddle(shape, radius) {
  if (shape === "circle") {
    return 0;
  }
  return POLYGONS[shape].shiftDown * radius;
}

// Makes a symbol's outline the canvas's current path, ready to fill or stroke.
export function traceSymbol(canvasContext, shape, centreX, centreY, radius) {
  canvasContext.beginPath();
  if (shape === "circle") {
    canvasContext.arc(centreX, centreY, radius, 0, Math.PI * 2);
    return;
  }

  const polygon = POLYGONS[shape];
  for (let corner = 0; corner < polygon.corners; corner++) {
    const angle = polygon.firstAngle + (corner * 2 * Math.PI) / polygon.corners;
    const pointX = centreX + Math.cos(angle) * radius * polygon.size;
    const pointY = centreY + Math.sin(angle) * radius * polygon.size + radius * polygon.shiftDown;
    if (corner === 0) {
      canvasContext.moveTo(pointX, pointY);
    } else {
      canvasContext.lineTo(pointX, pointY);
    }
  }
  canvasContext.closePath();
}
