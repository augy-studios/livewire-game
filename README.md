# uwuNeon

A neon puzzle. Join each pair of symbols with a wire, and never let two wires share a dot. It lives at <https://neon.uwuapps.org>.

- Endless levels in Easy, Medium and Hard, with an optional time limit
- Portals, missing dots, diagonal boards, and red and blue wires that unlock purple
- In Hard, symbols that only take a wire through a gap in their wall, and pairs that unlock once enough others are joined
- Unlimited undo, and hints that cost part of the score
- A seed for every level, to copy and play again
- A replay after every level, with a link to share it
- Races for up to 8 people, each on their own device
- Leaderboards for best score, total points and top level
- Works offline once it has been opened

The puzzles are the same as the Live Wire minigame in SGBus.

## Folders

| Folder | What it holds |
|---|---|
| `main-site/` | The site and its API, deployed on Vercel. See its [README](main-site/README.md) |
| `migrations/` | SQL to run in the Supabase SQL editor, in number order |
| `scripts/` | A local server and the checks |
| `docs/` | The specs this project follows |

## Running it on your computer

You need Node 20 or newer. There is nothing to install.

```
node scripts/local-server.mjs
```

Then open the address it prints. With no `SUPABASE_URL` set, it uses a small stand-in database that forgets everything when it stops, so scores and short replay links work too.

## Setting it up

1. **Database.** Open the Supabase SQL editor and run `migrations/001_uwuneon_schema.sql`. Every table starts with `uwuneon_`. A file in this folder is never changed after it has been run. A change to the database is a new file with the next number.
2. **Vercel.** Make a project from this repository with `main-site` as its root directory.
3. **Environment variables.** Add the ones in `main-site/.env.example`. The two Supabase ones are needed for scores and short links. The Cloudflare ones are only for the relay.
4. **Domain.** Add `neon.uwuapps.org` to the project.
5. **Firewall rule.** In Vercel, open Firewall and add a rate limit rule: path equals `/api/turn`, 30 requests in 60 seconds for each IP address, then deny.

Without the database the game still plays. Levels are then not ranked, and replay links hold the whole game instead of a short id.

## How scores work

A level scores for each wire, for solving it, and for solving it quickly. A wire scores more if it is long, joined soon after the last one, or one of the later ones. The total is then scaled:

| Scaled by | How |
|---|---|
| Difficulty | Easy x1, Medium x1.5, Hard x2 |
| Level | 1% more for each level, up to x2 |
| Time limit | None x1, 2 min x1.15, 1 min x1.3, 30 sec x1.5 |
| Hints | A quarter off for each, down to x0.25 |
| Race length | 1 level x1, 3 x1.1, 5 x1.25, 10 x1.5 |

Ranked levels are played in order and dealt by the server. Pasted seeds, races and levels played offline are not ranked.

## Keeping scores fair

The browser sends the moves, not a score. The server deals the seed, starts the clock, replays every move by the same rules and works the score out itself. It turns away moves that break the rules, levels skipped or sent twice, and times that do not fit its own clock.

This stops edited scores and replayed requests. It does not stop a program that solves the puzzle and then draws at a human pace.

## Races

One person starts a race and the others join with a code, a link or a QR code. The devices talk straight to each other. If a network blocks that, they try again through a Cloudflare relay. PeerJS's public server introduces them, so joining needs a connection. [The direct part](docs/STUN-p2p-spec.md) and [the relay](docs/CFTURN-p2p-spec.md) each have a spec.

To stop the relay in a hurry, delete its key in the Cloudflare dashboard. To turn it off calmly, set `TURN_DISABLED` in Vercel and redeploy.

## Checks

Each of these runs on its own from the project root:

```
node scripts/test-rules.mjs            # puzzles, scores and replays
node scripts/test-api.mjs              # every address of the API
node scripts/test-race-session.mjs     # races, with pretend connections
node scripts/check-turn.mjs            # the relay function
node scripts/test-qr-code.mjs          # QR codes
node scripts/test-glass.mjs            # the glass effects, needs Playwright
node scripts/check-service-worker.mjs  # every file is saved for offline use
node scripts/check-style.mjs           # names and plain statements
```

## Code style

The code is written for people who are new to it. Names are whole words, larger functions say what they are for, and choices are written out with `if` and `else`. `check-style.mjs` looks for the rest.

## License

See [LICENSE](LICENSE).
