// What is liquid glass here: the bar at the top, dialogs and short messages,
// which float over the page. Cards and boards are content, so they stay plain.

import { startGlass } from "./glass-page.js";

startGlass({
  lens: [".topbar", ".modal", ".toast", ".update-notice-inner"],
});
