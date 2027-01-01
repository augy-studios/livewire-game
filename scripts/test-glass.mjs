// Checks that the rewritten glass behaves like the code in
// docs/liquid-glass-spec.md. Both run in Chromium on the same page with a
// clock that this script moves by hand, and every step must leave the same
// page behind: the same filters, bend pictures, attributes and drop outlines.
// Needs Playwright. Run with: node scripts/test-glass.mjs

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const { chromium } = createRequire(import.meta.url)("playwright");

const REPOSITORY = join(dirname(fileURLToPath(import.meta.url)), "..");
const ADDRESS = "http://glass.test";

function readRepositoryFile(path) {
  return readFileSync(join(REPOSITORY, path), "utf8");
}

const specification = readRepositoryFile("docs/liquid-glass-spec.md").replaceAll("\r\n", "\n");

// The first code block under a heading of the specification.
function codeFromSpecification(heading, language) {
  const section = specification.split(heading)[1];
  return section.split("```" + language + "\n")[1].split("\n```")[0];
}

const VERSIONS = {
  old: {
    "glass-page.js": codeFromSpecification("\n## 9. glass-page.js", "js"),
    "glass-blobs.js": codeFromSpecification("\n## 10. glass-blobs.js", "js"),
    "liquid-glass.css": codeFromSpecification("\n## 8. liquid-glass.css", "css"),
  },
  new: {
    "glass-page.js": readRepositoryFile("main-site/js/glass-page.js"),
    "glass-blobs.js": readRepositoryFile("main-site/js/glass-blobs.js"),
    "liquid-glass.css": readRepositoryFile("main-site/css/liquid-glass.css"),
  },
};

// Glass of many sizes, a tray, a row of small buttons and a picker.
const PAGE = `<!doctype html>
<html lang="en" data-mode="light" data-color-theme="classic">
<head>
<link rel="stylesheet" href="/liquid-glass.css">
<link rel="stylesheet" href="/theme.css">
<style>
  .sample { position: absolute; background: var(--surface); }
  .flush { position: fixed; left: 0; width: 100%; height: 60px; border-radius: 0; }
</style>
</head>
<body style="height: 1500px">
  <header class="topbar glass bar" style="position: relative; top: 0">
    <span>uwuNeon</span>
    <div class="topbar-actions">
      <button class="glass-btn" type="button">A</button>
      <button class="glass-btn" type="button">B</button>
      <button class="glass-btn" type="button">C</button>
    </div>
  </header>
  <div class="mode-toggle" style="width: 300px; margin: 20px">
    <button class="mode-btn active" type="button" aria-pressed="true">Light</button>
    <button class="mode-btn" type="button" id="dark" aria-pressed="false">Dark</button>
  </div>
  <button type="button" data-glass-quality="high">High</button>
  <button type="button" data-glass-quality="low">Low</button>
  <div class="sample pill" style="left: 20px; top: 260px; width: 210px; height: 40px; border-radius: 20px"></div>
  <div class="sample large" style="left: 20px; top: 320px; width: 320px; height: 230px; border-radius: 24px"></div>
  <div class="sample huge" style="left: 360px; top: 260px; width: 611px; height: 437px; border-radius: 12px"></div>
  <div class="sample flush" style="top: 0"></div>
  <div class="sample flush" style="bottom: 0"></div>
  <div class="hud-right" style="top: 100px">
    <div class="tray">
      <button class="tray-tab" type="button">T</button>
      <div class="tray-buttons">
        <button class="glass-btn" type="button">1</button>
        <button class="glass-btn" type="button">2</button>
        <button class="glass-btn" type="button">3</button>
      </div>
    </div>
  </div>
  <script type="module">
    import { startGlass } from "/glass-page.js";
    document.addEventListener("click", (event) => {
      if (!event.target.matches(".mode-btn")) {
        return;
      }
      for (const button of document.querySelectorAll(".mode-btn")) {
        button.classList.toggle("active", button === event.target);
        button.setAttribute("aria-pressed", String(button === event.target));
      }
    });
    startGlass({ lens: [{ select: ".bar", under: true }, ".glass-btn", ".tray-tab", ".sample"] });
    window.isStarted = true;
  </script>
</body>
</html>`;

// Replaces the clock, timers and animation frames, so a test moves time itself.
function installFakeClock() {
  let now = 0;
  let waiting = new Map();
  let lastNumber = 0;
  let timers = [];
  window.setTimeout = (callback, delay = 0) => {
    timers.push({ callback, due: now + delay });
    return timers.length;
  };
  performance.now = () => now;
  window.requestAnimationFrame = (callback) => {
    lastNumber++;
    waiting.set(lastNumber, callback);
    return lastNumber;
  };
  window.cancelAnimationFrame = (number) => {
    waiting.delete(number);
  };
  window.stepFrame = () => {
    now += 1000 / 60;
    const due = timers.filter((timer) => timer.due <= now);
    timers = timers.filter((timer) => timer.due > now);
    for (const timer of due) {
      timer.callback();
    }
    const callbacks = [...waiting.values()];
    waiting = new Map();
    for (const callback of callbacks) {
      callback(now);
    }
  };
}

function describePage() {
  const body = document.body.cloneNode(true);
  for (const script of body.querySelectorAll("script")) {
    script.remove();
  }
  const backdrop = document.querySelector(".glass-backdrop");
  let shapes = "";
  if (backdrop) {
    shapes = backdrop.outerHTML;
  }
  return [document.documentElement.className, body.innerHTML, shapes].join("\n");
}

// Runs the same actions against one version and keeps what the page looked like.
async function record(browser, versionName) {
  const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
  const errors = [];
  const states = [];
  page.on("console", (message) => {
    // The font is not served here, so its missing file is expected.
    if (message.type() === "error" && !message.text().includes("404")) {
      errors.push(message.text());
    }
  });
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(installFakeClock);
  await page.route(`${ADDRESS}/**`, (route) => {
    const name = new URL(route.request().url()).pathname.slice(1);
    let body = VERSIONS[versionName][name];
    let contentType = "text/css";
    if (name === "") {
      body = PAGE;
      contentType = "text/html";
    } else if (name === "theme.css") {
      body = readRepositoryFile("main-site/css/theme.css");
    } else if (name.endsWith(".js")) {
      contentType = "text/javascript";
    }
    if (body === undefined) {
      return route.fulfill({ status: 404, body: "" });
    }
    return route.fulfill({ body, contentType });
  });

  async function steps(count) {
    for (let step = 0; step < count; step++) {
      await page.evaluate(() => window.stepFrame());
      states.push(await page.evaluate(describePage));
    }
  }
  // Gives the browser real time to report new sizes and run timers.
  async function settle() {
    for (let round = 0; round < 4; round++) {
      await page.waitForTimeout(60);
      await steps(1);
    }
  }
  function toggleTray() {
    return page.evaluate(() => document.querySelector(".tray").classList.toggle("collapsed"));
  }

  await page.goto(`${ADDRESS}/`);
  await page.waitForFunction(() => window.isStarted);
  await settle();

  await toggleTray();
  await steps(110);
  await toggleTray();
  await steps(20);
  await toggleTray(); // changed its mind half way
  await steps(110);
  await toggleTray();
  await steps(110);

  const button = await page.locator(".topbar .glass-btn").nth(1).boundingBox();
  const middleX = button.x + button.width / 2;
  const middleY = button.y + button.height / 2;
  await page.mouse.move(middleX, middleY);
  await page.mouse.down();
  await steps(20);
  await page.mouse.move(middleX + 60, middleY + 10);
  await steps(30);
  await page.mouse.up();
  await steps(120);

  await page.click("#dark");
  await settle();
  await steps(100);

  await page.click('[data-glass-quality="low"]');
  await settle();
  const lowState = await page.evaluate(describePage);
  await page.click('[data-glass-quality="high"]');
  await settle();
  const storedQuality = await page.evaluate(() => localStorage.getItem("glass_quality"));

  await page.close();
  return { states, errors, lowState, storedQuality };
}

function countMatches(states, pattern) {
  const found = new Set();
  for (const state of states) {
    for (const match of state.match(pattern) || []) {
      found.add(match);
    }
  }
  return found.size;
}

async function main() {
  const browser = await chromium.launch();
  const before = await record(browser, "old");
  const after = await record(browser, "new");
  await browser.close();

  const problems = [];
  problems.push(...before.errors.map((error) => `old: ${error}`));
  problems.push(...after.errors.map((error) => `new: ${error}`));
  if (before.states.length !== after.states.length) {
    problems.push("different number of steps");
  }
  const differs = before.states.findIndex((state, index) => state !== after.states[index]);
  if (differs >= 0) {
    problems.push(`the pages differ from step ${differs}`);
  }
  if (before.lowState !== after.lowState || before.storedQuality !== after.storedQuality) {
    problems.push("the Low setting differs");
  }

  // Makes sure there was something to compare.
  const pictures = countMatches(after.states, /href="data:image\/png[^"]*"/g);
  const outlines = countMatches(after.states, /--drop-path: path\(&quot;[^&]*/g);
  const filterCount = countMatches(after.states, /id="lens-\d+"/g);
  if (pictures < 5 || outlines < 50) {
    problems.push(`too little happened: ${pictures} bend pictures, ${outlines} outlines`);
  }

  if (problems.length > 0) {
    console.error(problems.join("\n"));
    process.exitCode = 1;
    return;
  }
  console.log(
    `Glass matches: ${after.states.length} steps, ${filterCount} filters, ` +
      `${pictures} bend pictures and ${outlines} drop outlines all the same.`,
  );
}

await main();
