# TURN credentials Worker

When two players' networks block a direct connection, Swellrider relays the game data through Cloudflare's TURN service. This Worker hands the game short-lived TURN credentials, so the TURN key itself never appears in the public page.

## Set up

1. **TURN key.** In the Cloudflare dashboard, open **Realtime → TURN Server** and create a TURN key. Copy the **Key ID** and the **secret**. The secret is shown only once.
2. **Worker.** Open **Workers & Pages → Create → Create Worker**, name it `swellrider-turn` and deploy the starter. Then choose **Edit code**, replace everything with [`worker.js`](worker.js) and deploy.
   - Or from this folder: `npx wrangler login`, then `npx wrangler deploy`.
3. **Secrets.** In the Worker, open **Settings → Variables and Secrets** and add two **Secret** values:
   - `TURN_KEY_ID`: the Key ID
   - `TURN_KEY_API_TOKEN`: the secret
   - Or: `npx wrangler secret put TURN_KEY_ID` and `npx wrangler secret put TURN_KEY_API_TOKEN`.
4. **Connect the game.** Copy the Worker's address (like `https://swellrider-turn.<your-subdomain>.workers.dev`) into `TURN_URL` in `index.html` and `check.html`.

Only https://jeremias-nater.github.io (and `localhost` for testing) may ask for credentials. To allow other sites, add a plain variable `ALLOWED_ORIGINS` with a comma-separated list.

## Cost

Cloudflare bills TURN by data sent out of its network, and the docs list a free allowance (1,000 GB at the time of writing; check the current pricing page). The game sends roughly 25–50 MB per hour of relayed play, and only relays when a direct connection fails.
