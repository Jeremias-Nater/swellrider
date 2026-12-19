# Swellrider

A two-player gravity-surfing game. You start at opposite ends of a long alien world and have to find each other. There is no time limit; the end of each level shows how long you took.

**Play:** https://swellrider.app/

## Controls

New to the game? Start with **Tutorial** on the title screen: it stops at every step and shows what to press.

| | Gravity | Boost / glide |
|---|---|---|
| Touch | hold the right half | hold the left half |
| Controller | RT | LT, A or B |
| Keyboard (player 1) | S | W |
| Keyboard (player 2) | ↓ | ↑ |

On the ground the boost / glide button boosts you forward; in the air it glides with a small push. It burns energy, which only bubbles and smooth landings refill. Your energy is the glow around your ball.

Hold gravity going downhill and let go before the climb. The dotted arc shows where you'll land: green keeps your speed and builds a flow chain.

## Modes

- **Local co-op:** split screen on one device, with controllers, keyboard or touch.
- **Online:** each player on their own device. One player hosts; everyone else who opens the link sees the game in **Join a game**, listed under the host's name. The host can set a password, and then only people who know it can join. Type a name so your partner knows it's you. If someone drops out, the other waits 30 seconds for them to come back.

## How online play works

Online play goes through a small server on Cloudflare ([`hub-worker/`](hub-worker/), a Worker with Durable Objects on the free plan). The Online menu is one room on the server, so the Join list is instant; every game is its own room, started close to its host, and both players' updates go through it to the other player. A dropped connection reconnects by itself.

Deploy or update the server with Node 22 or later: `cd hub-worker`, then `npx wrangler login` once, then `npm run deploy`. Tests and a local stand-in server are in `hub-worker/test/`; [AGENTS.md](AGENTS.md) has the details for working on the code.

The older peer-to-peer setup is kept for reference: [`turn-worker/`](turn-worker/) (TURN relay credentials) and [`check.html`](check.html) (a WebRTC connection check). The game no longer uses them.

The whole game is one file, `index.html`, with no build step. GitHub Pages serves it straight from the `main` branch.
