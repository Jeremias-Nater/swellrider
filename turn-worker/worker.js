// Swellrider TURN credentials
// A tiny Cloudflare Worker that hands the game short-lived TURN credentials, so the
// TURN key itself never appears in the public page.
//
// Secrets (set in the Cloudflare dashboard under the Worker's Settings > Variables and Secrets,
// or with `npx wrangler secret put NAME`):
//   TURN_KEY_ID          the TURN key's ID       (Realtime > TURN Server)
//   TURN_KEY_API_TOKEN   the TURN key's secret   (shown once when the key is created)
// Optional plain variable:
//   ALLOWED_ORIGINS      comma-separated list of sites allowed to ask, default below

const DEFAULT_ORIGINS = 'https://jeremias-nater.github.io';
const TTL_SECONDS = 12 * 60 * 60; // long enough for an evening of play; the game fetches fresh ones on each visit

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '';
    const allowed = (env.ALLOWED_ORIGINS || DEFAULT_ORIGINS).split(',').map(s => s.trim()).filter(Boolean);
    const isLocal = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
    const ok = allowed.includes(origin) || isLocal;
    const cors = ok ? { 'Access-Control-Allow-Origin': origin, 'Vary': 'Origin' } : { 'Vary': 'Origin' };

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: { ...cors, 'Access-Control-Allow-Methods': 'GET', 'Access-Control-Max-Age': '86400' } });
    }
    if (!ok) return new Response('Not allowed from this site', { status: 403, headers: cors });
    if (request.method !== 'GET') return new Response('Use GET', { status: 405, headers: cors });
    if (!env.TURN_KEY_ID || !env.TURN_KEY_API_TOKEN) {
      return json({ error: 'TURN key is not configured on the Worker' }, 500, cors);
    }

    const res = await fetch(
      `https://rtc.live.cloudflare.com/v1/turn/keys/${env.TURN_KEY_ID}/credentials/generate-ice-servers`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${env.TURN_KEY_API_TOKEN}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ttl: TTL_SECONDS }),
      },
    );
    if (!res.ok) return json({ error: 'Cloudflare refused the TURN request', status: res.status }, 502, cors);

    const { iceServers } = await res.json();
    // browsers refuse TURN on port 53, so drop any such URL; everything else passes through unchanged
    const clean = (iceServers || []).map(s => ({ ...s, urls: [].concat(s.urls).filter(u => !/:53(\?|$)/.test(u)) }))
      .filter(s => s.urls.length);
    return json({ iceServers: clean, ttl: TTL_SECONDS }, 200, { ...cors, 'Cache-Control': 'no-store' });
  },
};

function json(body, status, headers) {
  return new Response(JSON.stringify(body), { status, headers: { ...headers, 'Content-Type': 'application/json' } });
}
