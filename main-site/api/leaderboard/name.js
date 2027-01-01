// POST /api/leaderboard/name  { name } -> { name }
// Checks a display name without putting anything on a board.

import { endpoint } from "../_lib/http.js";
import { cleanName } from "../_lib/names.js";

export default endpoint("POST", async ({ body }) => {
  return { name: cleanName(body.name) };
});
