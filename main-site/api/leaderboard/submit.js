// POST /api/leaderboard/submit  { clientKey, playId, name }
//   -> { name, score, bestScore, bestRank, totalScore, levelCount, totalRank,
//        topLevel, topLevelRank }
// Names a ranked level recorded earlier. Only the browser that recorded it
// can, and only once.

import { endpoint, readClientKey, readUuid } from "../_lib/http.js";
import { cleanName } from "../_lib/names.js";
import { namePlay } from "../_lib/plays.js";

export default endpoint("POST", async ({ body }) => {
  const clientKey = readClientKey(body.clientKey);
  const playId = readUuid(body.playId, "badPlayId");
  const name = cleanName(body.name);
  return namePlay({ playId, clientKey, name });
});
