# Swellrider

A two-player gravity-surfing game. You start at opposite ends of a long alien world and have to find each other. There is no time limit; the end of each level shows how long you took.

**Play:** https://jeremias-nater.github.io/swellrider/

## Controls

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

The two browsers talk to each other directly (WebRTC), so there is no game server. To find each other they briefly use public Nostr relays through [Trystero](https://github.com/dmotz/trystero). When two networks block a direct link (common on mobile data, office or school networks, or two networks in the same building), the game falls back to a TURN relay on Cloudflare, which forwards the game data instead. The relay's short-lived credentials come from a tiny Cloudflare Worker in [`turn-worker/`](turn-worker/); see its README to set it up. Until `TURN_URL` in `index.html` points at it, only direct connections are used.

[`check.html`](https://jeremias-nater.github.io/swellrider/check.html) is a connection check: open it on two devices at once to see whether and how they can connect.

The whole game is one file, `index.html`, with no build step. GitHub Pages serves it straight from the `main` branch.
