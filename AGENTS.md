# Notes for coding agents

Swellrider is a two-player gravity-surfing game: two riders start at opposite ends of a long world and have to find each other. It is an original game. Play it at https://jeremias-nater.github.io/swellrider/ (GitHub Pages, served straight from `main`).

## Layout

| Path | What it is |
|---|---|
| `index.html` | The whole game: HTML menus, CSS and one `<script>` block, no build step, no dependencies. |
| `hub-worker/` | The online server: a Cloudflare Worker with one Durable Object per room. See "Online play" below. |
| `tools/` | `check-syntax.mjs` (does the game script still parse?) and `debug-copy.mjs` (test pages, see "Testing"). |
| `turn-worker/`, `check.html` | The old peer-to-peer setup (TURN credentials, WebRTC connection check). Not used by the game any more; kept for reference. |

Inside `index.html` the script is split by `/* ---------- name ---------- */` comments: language (English / German texts), palettes + levels (`LEVELS`), players + game state, input (keyboard, touch, gamepads), pause / restart, physics (`update`, `simulate`, `postUpdate`), online (rooms, host/join, `netTick`), menus (`SCREENS`, `ACT`), landing preview, render, loop. Physics runs in fixed steps of 1/240 s.

The game code is wrapped in one block `{ … }`, so none of its variables are globals: you can't reach them from the browser console. Use the debug copy (below).

Never write a literal `</script>` (or `<script>`) inside the game's code, not even in a string: the browser would end the script there. Split it, e.g. `'<'+'/script>'`.

## Online play

- `HUB_URL` in `index.html` points at the server, `wss://swellrider-hub.jeremias-nater.workers.dev`. On localhost, `?hub=ws://127.0.0.1:8787` overrides it (only on localhost, so a link can't redirect players).
- Every online room is a Durable Object found by name: `lobby` holds everyone who has the game open with a name (connected from start, not only in the Online menu); `sw-<id>` is one game. The protocol is described at the top of `hub-worker/worker.js`; the Worker relays events only in game rooms, so everything in the lobby goes through presence.
- The game talks to rooms through a small interface: `presence(patch)`, `emit(topic, data)`, `on(topic, fn)`, `peers()`, `onPeers(fn)`, `leave()` (`hubRoom()` in `index.html`). The claude.ai artifact version of the game offers the same interface from the artifact's live channel, which is why that code path (`netKind==='claude'`) still exists.
- All game data goes through the server on purpose (the owner chose this over peer-to-peer, which was unreliable). Presence goes out at most 20 times a second to stay inside the free plan's message quota.
- The host is in charge: it starts levels and its presence carries the shared game state; the guest follows. Each player sends its own rider's position in presence. A dropped connection reconnects with the same peer id; a partner gone for longer gets a 30 s wait screen.
- Leaderboard: `/board` on the same Worker, stored in its own Durable Object (`Board`, SQLite). One row per level name and pair of players (names in any order are one pair), keeping the pair's best time. Online, the host posts the time when the pair meets and passes the result to the guest; local co-op only shows the board. Single player times are stored as their own level, `<level name> solo`, with the player's name as both names (no Worker change was needed); the Leaderboard screen has Pairs / Single player tabs. Times under 3 s are refused, and only the game's own site may post. The Leaderboard menu screen reads it too.
- Lobby presence: `nm` (name), `a` (what they are doing: `{k:'menu'|'solo'|'local'|'online'|'lobby'|'ask', l: level index, w: partner}`, shown translated by each viewer), `rq {to: peer id, c: game id}` while asking someone to play, `dec` (game id of the last declined request). Peer ids are the same in every room (`selfId`). Old clients without `a` are listed as "older version" and can't be asked.
- Play requests: the asker opens game `sw-<id>` at once as host and waits in its ready screen; the other player gets a small card at the top right (never a screen change, also during a level) with Accept / Decline. Accept leaves whatever they were doing and joins as guest. The asker gives up on decline, when the other goes offline, or after 60 s. The old host / join list with passwords is gone.

Server commands (Node 22 or later), in `hub-worker/`:

```
npm install        # once; only for the tests (ws)
npm test           # unit tests of worker.js against a mock of the Durable Object API
npm run dev        # the real worker.js behind real WebSockets on ws://127.0.0.1:8787
npx wrangler login # once per machine, in the owner's browser
npm run deploy     # deploys to the owner's Cloudflare account (free plan)
```

Deploying changes a live service that real players use: only do it when the owner asks.

## Testing

- `node tools/check-syntax.mjs` after every change to `index.html`.
- Serve the repo root locally, e.g. `python -m http.server 8137 --bind 127.0.0.1`, and open `http://localhost:8137/`.
- `node tools/debug-copy.mjs [hub]` writes two git-ignored pages:
  - `_t.html`: the game plus `window.__dbg('code')`, which runs code inside the game's scope (e.g. `__dbg("state")`, `__dbg("players[0].energy=100")`). It also ignores connected controllers, so a real gamepad on the machine can't press buttons during tests.
  - `_twin.html`: two copies side by side for online tests in ONE visible tab. A game in a background tab or hidden window stops animating, so two tabs don't work. From the outer page, `document.getElementById('a').contentWindow.__dbg(...)` reaches the left game.
- Simulated key presses can be too short for the game to notice; calling the game's own functions through `__dbg` is more reliable (e.g. `join(players[0])`, `startEdge=true` to start a level).
- If animation is frozen (`document.hidden` is true), step the game by hand: `__dbg("for(let i=0;i<60;i++){update(1/60);simulate(1/60);postUpdate(1/60)}render()")`.

## Shipping

- Commit to `main` and push: GitHub Pages publishes in about a minute. Open tabs keep running the old code; opening the Online menu offers a reload when the copy on the site differs.
- `turn-worker/` holds no secret: the TURN key lives only in the Cloudflare Worker's settings. Never ask for it or put it in the repo.

## Design decisions (from the owner; keep them unless asked)

- No time limit. A level ends when the riders meet; the end screen shows the time taken.
- Each level waits on its intro card until a player presses something (online: both players).
- Zoom depends only on the screen width: every device sees the same width of the world at the same speed (`VIEW_W`, 2100 world units at rest; was 1700, widened because players saw too little). Height never changes the zoom.
- Minimal HUD: no level bar (only a small line at the very top for the gate count and the online signal), no distance readout to the partner, no "pull toward partner" animation. The edge arrow to the partner stays.
- Energy is shown only as the glow around the ball (no ring, no bar); an empty ball is darker. Hard landings throw sparks and shake the view slightly.
- The partner arrow sits on the screen edge where the straight line from you to your partner leaves the screen, pointing along it.
- Landmark hills (the `peaks` of a level: The Ridge, Twin Peaks, Long Night) are drawn to stand out: a silhouette on the horizon on the way in (drawn taller than to scale so it looms), rock bands and a bright crest up close. Sizes (`RIDGE`, `TWIN`, `NIGHT`): first 1.6× wider at the same height (owner: larger, not steeper), then 2× wider and 2× higher again (owner: "it should feel like a climb, but well possible due to the swells"). The steepness of the hill stays the same; what makes the long climb possible are bigger swells on the flanks (`climb()`: a 2200-long swell, amplitude 280 × the square root of how far up the hill you are). Without those swells the doubled hills were too hard; with them, the test bot (pump on downhill ground, boost uphill) crossed The Ridge 7/8, Twin Peaks 6/8 and Long Night 1/8, against 0/8, 6/8 and 0/8 on the previous hills; the climb takes it about 80–90 s. The bot is weaker than a player and is only good for comparing versions. If you change a hill, run it again and compare. `peaks` is what `climb()` builds that level's hill from, so the two always match.
- Grand Swell (level 10): First Swell's ground scaled up 3× in length and height alike (same steepness, much bigger swells; owner: "way larger swells than any current level, similar contours but scaled up a lot"). At rest one crest fills the screen. The test bot gets about as far as on First Swell and reaches much higher speeds.
- The Basin (level 11): the whole world slopes down to the middle (`basinTilt`: slope `BASIN_S` 0.14 on both sides, rounded bottom `BASIN_R`), with swells on top that stay smaller than the slope on the long scale, so it's downhill overall but you can still climb a little (owner: "goes down in general… they meet at the bottom in the center"). With bigger medium swells (260) or a gentler slope (0.08) the bot got stuck in dips; at 0.14 / 150 / 170 / 300 it reaches the bottom every time. A level's `tilt` also tilts the background hills and scenery (`bgTilt`) at the same screen angle, because a slope only in the ground barely showed. In single player the broken ball waits at the bottom (not up the far side).
- New levels go at the end: unlocking is by index. When the two levels above were added, devices that had finished all 9 (`sw-all-done`) got level 10 unlocked.
- Sky Orchard (the gate level) has steep ramp pairs every 15000 (`ramps()`) with easy rolling ground between them, and many big bubbles high up (`orbLow`/`orbHigh`/`bigChance` in the level). Ramps at 500 high / 700 wide pass the bot and launch about 840 into the air; 550/1000, 600/1200 and 720/850 get it stuck. Riding past without aiming for bubbles gathers about 140 energy per rider per half, so the gate (`need: 380`) needs some deliberate jumps.
- Single player (`mode==='solo'`) uses the same levels. The second ball is broken (`isBroken`): it sits at its start with no energy, greyed, cracked, flickering and sparking, so the player rides the whole way to it. Solo times go to their own leaderboard (see "Online play").
- Every player enters a name before anything else (`s-name`, starts empty, required; saved in localStorage `sw-nick`; the old automatic "Rider 42" names don't count). The title shows "Riding as <name>" with a Change button.
- Levels unlock in order (`unlockedN`, localStorage `sw-unlocked`, per device): finishing a level in any mode unlocks the next; an online guest unlocks too. Single player and Local co-op open a level picker first (`showLevels`): unlocked levels show Finished / New, locked ones a lock and "Finish Level N first"; focus starts on the newest. Online the host picks the level in the ready screen instead. Skip level (pause) only works when the next level is already unlocked, so it can't get around unlocking.
- The landing preview (`predict`) uses only the current momentum and natural gravity (with feather motes, their lighter gravity and forward tow), never what the player is holding: pressing gravity or boost must not make the arc jump.
- Local co-op is offered on desktop only (`IS_DESKTOP`: a fine main pointer and not a phone or tablet user agent).
- Single player revive: reaching the broken ball first revives it (`REVIVE_T`, 1.4 s; `p.rev` goes 0→1). The fusion waits: the ball settles beside it, light streams in and rings contract, the cracks and grey fade, then it flashes "Revived!" and the normal fusion plays. The owner asked for it to be "replenished" before the fusion, not pulled in broken.
- Distant scenery (`SCENERY`, one entry per level look): rare features on the far hill layer, each kind with its own look: a bonfire, a tower with an upward light beam (beam colour per level), and a factory with a big turning gear. Plus bird-like swarms of small particles (`swarmsIn`), mostly far behind the mid hills, rarely (about 1 in 5) closer in front of them. Positions are fixed per level (seeded by chunk and level), with a small chance per chunk (`featAt`, `swarmAt`) and never one within 3 chunks of another. A whole level averages about 1 feature and under 1 swarm (at most 2 and 3), and some levels have none. The owner first wanted them "rather rare, not spammed" and "not too large, just distant", then, after seeing about 2 of each per rider, asked for them "way more rare": don't raise these chances.
- Each rider has an ally: a small light in the partner's colour that roams around the rider, scouts ahead toward the partner, lags behind at speed and catches up (`updateAlly`). Shown for every local rider (local co-op, solo) and for your own rider online.
- The ally is drawn faint and as a small twinkling four-point star, not a bright round glow: new players mistook the bright version for their partner. When a rider clearly heads away from the partner (`along<-120` for 0.35 s, partner more than 1400 away), it flies far out toward the partner (about 560–730 units), beckons there and shows a drifting dotted line from the rider to it (`a.point`, faded by `a.pt`); riding the right way, it roams around the rider as before.
- Feather clouds (`feathersIn`, every level): wide, soft clouds (overlapping glows plus dim drifting dust, lavender) high in the sky. Keep them soft: tight clouds of bright dots looked busy at the zoom you see them at (far out, because you are high up). Flying through one makes motes stick to the ball (`p.feather`, 0 to 1): natural gravity drops by up to 45% (`FEATHER_LIGHT`) and holding gravity pulls up to 50% harder (`FEATHER_DIVE`) to make up for it; they also tow the ball forward (`FEATHER_PUSH`, up to 300 along the way it faces, fading near `BOOST_CAP`) so the floatiness doesn't feel slow. The motes fall off over about 9 s (`FEATHER_TIME`), faster while rolling. The motes a ball carries gather in a small canopy above and slightly ahead of it, tied on by faint threads, so it looks held up and towed; they thin out as they fall off. Most clouds have their bottom edge 800–1300 above the highest ground within 1500 (doubled on half-gravity levels), about one in six lower at 350–550. Bot check: a rider who only rolls never reaches one; a bot that boosts and glides without aiming reaches about one in six (also after the clouds were made twice as wide). Keep them a reward for big jumps, not something you hit by default. The landing preview (`predict`) includes the motes, and online presence carries `f` so the partner's motes show.
- Menus: soft translucent cards (rounded, blurred, faint border), quiet buttons, a teal gradient primary button, gold focus ring. Icons in buttons are inline SVG, not text glyphs (glyphs don't centre reliably). The canvas cards (level intro, end of level) use the same look.
- Score pop-ups ("Flow ×3  +7", "Smooth  +4") are light: medium weight, slightly transparent, drifting up. Keep them understated.
- Touch: left half of the screen boosts/glides, right half is gravity. The split overlay shows at the start of a level and fades out; no glow while holding during play.
- Online is the first menu option. Menus show a green dot and "N online" at the top right (grey and "Offline" when the lobby is unreachable; during a level the count stays as a small, faint pill left of the pause button (`#online-count.mini`, owner: "show the player count during the game too but small"). The Online screen lists everyone with what they are doing and an "Ask to play" button. The host (the one who asked) picks the level in the ready screen from their own unlocked levels (arrows or left / right); the guest sees it change. Typed fields (the name) take the keyboard even when a controller is connected.
- English and German (`LANG`, `DE`, `t()` in the "language" section of the script). The game takes the first of the browser's languages it has: every German variant (de-CH, de-AT, de-DE, Swiss German `gsw`) is the same German; anything else falls back to English. `?lang=de` / `?lang=en` forces one for testing. German uses "du" and no "ß" (one text for Switzerland too).
  - Write new visible text in English and wrap it in `t('…')` (placeholders `{0}`, `{1}`), then add the German to `DE`; a missing entry just shows English. HTML menu text is swapped by matching each text node's trimmed text against `DE`, so new HTML text only needs a `DE` entry.
  - Level names stay English inside the game: they are the leaderboard keys. Only the displayed name goes through `t()`.
  - Messages sent to the partner carry numbers, not sentences (e.g. the gate message), so each side shows its own language.
- The claude.ai artifact copy of the game is older and is not kept in sync; work on this repo.
