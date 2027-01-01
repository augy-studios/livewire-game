# uwuNeon site

Everything Vercel deploys: the game, its service worker and its API. The root directory of the Vercel project is this folder. There is no build step, so the files here are the files the browser gets.

The project's own [README](../README.md) covers the game, the setup and the checks.

## Where things are

| Path | What it is |
|---|---|
| `index.html` | The one page, with every screen and dialog in it |
| `css/` | `liquid-glass.css`, `theme.css`, then the game's own `style.css` |
| `js/` | The game, as plain ES modules |
| `api/` | Vercel functions: scores, names, replays and the relay for races |
| `vendor/peerjs/` | PeerJS, served from here so races need no other site's script |
| `fonts/` | Jua |
| `images/` | The screenshots the manifest lists |
| `sw.js` | Keeps the game working offline |

## The scripts in js/

| For | Files |
|---|---|
| The puzzle and the rules, shared with the API | `random`, `puzzle`, `rules`, `seed`, `replay-format` |
| Drawing and touching a board | `board`, `board-painter`, `symbols` |
| Playing a level | `level-play`, `game`, `captions`, `level-queue`, `confirm-button` |
| Replays | `replay-steps`, `replay-player` |
| Races | `race`, `race-session`, `peer-connection`, `qr-code` |
| Scores and settings | `leaderboard`, `settings`, `storage`, `api-client` |
| The page itself | `app`, `interface`, `icons`, `home-demo`, `confetti`, `update-bar` |
| The look | `theme`, `theme-dialog`, `glass`, `glass-page`, `glass-blobs` |

The first row has no page code in it. The server imports the same files to replay a level, so the two always agree on a score. A change to those files changes what old seeds and replays mean. That is why a Hard seed that can have walled symbols and counter locks starts its code with an A, as in `H12-ABXK-M9TR`: seeds from before them have no A and keep their puzzles.

## The API

| Address | What it does |
|---|---|
| `POST /api/run/start` | Deals a ranked level and starts its clock |
| `POST /api/play/record` | Replays a finished level, checks it and keeps its score |
| `GET /api/leaderboard` | Reads a leaderboard |
| `POST /api/leaderboard/submit` | Puts a name on a recorded level |
| `POST /api/leaderboard/name` | Checks a name |
| `POST /api/replay/create` | Stores a replay and returns its short id |
| `GET /api/replay?id=` | Reads a stored replay |
| `/api/turn` | Short-lived relay credentials for a race |

The environment variables are listed in `.env.example`.

## Releasing

1. Raise `VERSION` in `sw.js`. Without that, nobody gets the new files.
2. Add any new file to `PRECACHE` in `sw.js`, and run `node scripts/check-service-worker.mjs` from the project root.
3. Players see a bar that offers a reload. The new version waits until they take it, so it never interrupts a level.
