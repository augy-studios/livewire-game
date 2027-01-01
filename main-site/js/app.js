// Starts everything, and opens whatever the page's address asks for: a shared
// replay, an invitation to a race, a seed, or the home page.

import "./glass.js";
import { apiClient } from "./api-client.js";
import { goHome, initGame, playPastedSeed } from "./game.js";
import { initHomeDemo } from "./home-demo.js";
import { hydrateIcons } from "./icons.js";
import { findById, initDialogs, openDialog, showView } from "./interface.js";
import { initLeaderboard } from "./leaderboard.js";
import { initLevelQueue } from "./level-queue.js";
import { initRace, openRaceInvitation } from "./race.js";
import { cleanReplay } from "./replay-format.js";
import { ReplayPlayer, replayFromAddress } from "./replay-player.js";
import { parseSeed } from "./seed.js";
import { initSettings } from "./settings.js";
import { readText, writeText } from "./storage.js";
import { initThemeDialog } from "./theme-dialog.js";
import { initTheme } from "./theme.js";
import { initUpdateBar } from "./update-bar.js";

const HELP_SEEN_KEY = "uwuneon.helpSeen";

const replayPlayer = new ReplayPlayer();

/* ---- shared replays ---- */

function showWatchedReplay(replay) {
  let title = `${replay.players[0]}'s level`;
  if (replay.kind === "race") {
    title = `A race between ${replay.players.join(", ")}`;
  }
  findById("watchTitle").textContent = title;
  const firstSeed = replay.rounds[0].seed;
  findById("watchNote").textContent = `Seed ${firstSeed}`;
  const playSeedButton = findById("watchPlaySeedButton");
  playSeedButton.hidden = false;
  playSeedButton.onclick = () => playPastedSeed(parseSeed(firstSeed));
  replayPlayer.open(findById("watchReplaySlot"), replay);
}

function showBrokenReplay(message) {
  findById("watchTitle").textContent = "No replay here";
  findById("watchNote").textContent = message;
}

// Opens the replay a shared link points to.
async function openSharedReplay(target) {
  showView("watchView");
  findById("watchPlaySeedButton").hidden = true;
  if (target.isDamaged === true) {
    showBrokenReplay("That link is damaged. Ask for it again.");
    return;
  }
  if (target.replay !== undefined) {
    showWatchedReplay(target.replay);
    return;
  }

  findById("watchTitle").textContent = "Replay";
  findById("watchNote").textContent = "Loading.";
  try {
    const answer = await apiClient.readReplay(target.replayId);
    const replay = cleanReplay(answer.replay);
    if (replay === null) {
      showBrokenReplay("This replay cannot be read.");
    } else {
      showWatchedReplay(replay);
    }
  } catch (error) {
    showBrokenReplay(error.message);
  }
}

/* ---- starting ---- */

// Shows the rules the first time, but not over something a link opened.
function showHelpOnFirstVisit() {
  if (readText(HELP_SEEN_KEY) === null) {
    writeText(HELP_SEEN_KEY, "yes");
    openDialog("helpDialog");
  }
}

function openAddress() {
  const parameters = new URLSearchParams(location.search);
  const sharedReplay = replayFromAddress();
  const isInvitation = location.pathname.startsWith("/join");
  const invitationCode = parameters.get("id");

  // The address is tidied, so a reload later starts at home.
  const isPlainAddress = location.pathname === "/" && location.search === "";
  if (!isPlainAddress && sharedReplay === null) {
    history.replaceState(null, "", "/");
  }

  if (sharedReplay !== null) {
    openSharedReplay(sharedReplay);
  } else if (isInvitation) {
    openRaceInvitation(invitationCode);
  } else {
    goHome();
    showHelpOnFirstVisit();
  }
}

// Leaving a shared replay also leaves its address.
document.addEventListener("uwuneon:view", (event) => {
  const isStillSharedAddress = location.pathname !== "/" || location.search !== "";
  if (event.detail !== "watchView" && isStillSharedAddress) {
    history.replaceState(null, "", "/");
  }
});

initTheme();
hydrateIcons();
initDialogs();
initThemeDialog();
initSettings();
initLeaderboard();
initGame(replayPlayer);
initRace(replayPlayer);
initHomeDemo();
initLevelQueue();
initUpdateBar();
findById("helpButton").addEventListener("click", () => openDialog("helpDialog"));
openAddress();
