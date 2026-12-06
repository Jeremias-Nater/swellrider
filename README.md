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
- **Online:** each player on their own device. One player hosts and gets a 4-letter code; the other opens the same link, picks the game from the list (or types the code) and joins. Type a name so your partner knows it's you. If someone drops out, the other waits 30 seconds for them to come back.

## How online play works

The two browsers talk to each other directly (WebRTC peer-to-peer), so there is no game server. To find each other they briefly use public Nostr relays through [Trystero](https://github.com/dmotz/trystero); after that, game data flows device to device. It works best on the same Wi-Fi. On some strict networks (for example certain mobile carriers or office firewalls) a direct connection can't be made.

The whole game is one file, `index.html`, with no build step. GitHub Pages serves it straight from the `main` branch.
