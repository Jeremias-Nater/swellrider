// Swellrider server: the online lobby and every online game, on Cloudflare.
//
// Each room is one Durable Object ("Room"), found by its name:
//   lobby       - everyone in the Online menu. Each browser posts its presence (its name, and its game
//                 if it hosts one), so the Join list is simply everyone's presence.
//   sw-<...>    - one online game. Both players' updates go through here to the other player.
// A Durable Object starts near the first player who opens it, so a game's room sits close to its host.
//
// Protocol, JSON over one WebSocket per room:  wss://<host>/ws?room=<name>&id=<peer id>
//   server -> client  {t:'hi', id, peers:[{id,p}]}   once, the others already in the room
//                     {t:'pr', id, p}                someone's presence changed (p is their whole presence)
//                     {t:'ev', id, d}                an event from someone (game rooms only)
//                     {t:'bye', id}                  someone left
//                     {t:'full'}                     the game already has its players
//   client -> server  {t:'pr', p}  /  {t:'ev', d}  /  'ping' (answered 'pong')
// A peer id is chosen by the browser, so a reconnect after a short drop keeps the same id.

import {DurableObject} from 'cloudflare:workers';

const DEFAULT_ORIGINS = ['https://swellrider.app', 'https://www.swellrider.app', 'https://jeremias-nater.github.io'];
const MAX_MSG = 8192;
const MAX_PRESENCE = 2048;      // what a socket can keep as its attachment
const MAX_GAME_PEERS = 4;       // two players, plus room for a stale socket while someone reconnects
const ROOM_RE = /^(lobby|sw-[a-z0-9-]{10,60})$/;
const ID_RE = /^[a-zA-Z0-9]{6,32}$/;

function originOk(req, env) {
  const o = req.headers.get('Origin');
  if (!o) return false;
  const allowed = env.ALLOWED_ORIGINS ? String(env.ALLOWED_ORIGINS).split(',').map(s => s.trim()) : DEFAULT_ORIGINS;
  if (allowed.includes(o)) return true;
  try { const u = new URL(o); return u.hostname === 'localhost' || u.hostname === '127.0.0.1'; } catch { return false; }
}

// ---- leaderboard: the best time of each pair of players on each level ----
//   GET  /board?level=<level name>                      -> {top:[{a,b,t}]}               (10 fastest)
//   POST /board  body {"level","a","b","t"} as text     -> {rank, best, top}            (rank of this pair)
// Sent as text/plain so browsers don't need a preflight request. Only the game's own site may post.
const cleanName = v => typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩]/g, '').trim().slice(0, 16) : '';
const cleanLevel = v => typeof v === 'string' && /^[\w '’.-]{1,40}$/.test(v) ? v : '';

function cors(req, env, res) {
  const o = req.headers.get('Origin');
  if (o && originOk(req, env)) { res.headers.set('Access-Control-Allow-Origin', o); res.headers.set('Vary', 'Origin'); }
  return res;
}
const json = (v, status = 200) => new Response(JSON.stringify(v), {status, headers: {'content-type': 'application/json', 'cache-control': 'no-store'}});

async function boardRequest(req, env, url) {
  if (req.method === 'OPTIONS') return cors(req, env, new Response(null, {status: 204, headers: {'Access-Control-Allow-Methods': 'GET, POST', 'Access-Control-Allow-Headers': 'content-type'}}));
  const board = env.BOARD.get(env.BOARD.idFromName('board'));
  if (req.method === 'GET') {
    const level = cleanLevel(url.searchParams.get('level'));
    if (!level) return cors(req, env, json({error: 'bad level'}, 400));
    return cors(req, env, json({top: await board.top(level)}));
  }
  if (req.method !== 'POST') return json({error: 'method'}, 405);
  if (!originOk(req, env)) return json({error: 'origin not allowed'}, 403);
  let b;
  try { const text = await req.text(); if (text.length > 1000) throw 0; b = JSON.parse(text); } catch { return cors(req, env, json({error: 'bad body'}, 400)); }
  const level = cleanLevel(b && b.level), a = cleanName(b && b.a), c = cleanName(b && b.b), t = Number(b && b.t);
  if (!level || !a || !c || !Number.isFinite(t) || t < 3 || t > 7200) return cors(req, env, json({error: 'bad entry'}, 400));
  return cors(req, env, json(await board.submit(level, a, c, Math.round(t * 10) / 10)));
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname === '/board') return boardRequest(req, env, url);
    if (url.pathname !== '/ws') return new Response('swellrider server ok', {headers: {'content-type': 'text/plain'}});
    if (req.headers.get('Upgrade') !== 'websocket') return new Response('expected a websocket', {status: 426});
    if (!originOk(req, env)) return new Response('origin not allowed', {status: 403});
    const room = url.searchParams.get('room') || '', id = url.searchParams.get('id') || '';
    if (!ROOM_RE.test(room) || !ID_RE.test(id)) return new Response('bad room or id', {status: 400});
    return env.ROOMS.get(env.ROOMS.idFromName(room)).fetch(req);
  },
};

export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    // keep-alive pings are answered by Cloudflare without waking the room
    try { ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong')); } catch {}
  }

  info(ws) { try { return ws.deserializeAttachment() || null; } catch { return null; } }

  async fetch(req) {
    const url = new URL(req.url), room = url.searchParams.get('room'), id = url.searchParams.get('id');
    const isGame = room !== 'lobby';
    const pair = new WebSocketPair(), [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);

    const socks = this.ctx.getWebSockets().filter(w => w !== server);
    const ids = new Set(socks.map(w => this.info(w)).filter(Boolean).map(a => a.id));
    if (isGame && !ids.has(id) && ids.size >= MAX_GAME_PEERS) {
      server.send(JSON.stringify({t: 'full'}));
      server.close(4001, 'full');
      return new Response(null, {status: 101, webSocket: client});
    }
    // a reconnect replaces the old socket of the same peer, without telling the others it left
    let keep = {};
    for (const w of socks) {
      const a = this.info(w);
      if (a && a.id === id) { keep = a.p || {}; w.serializeAttachment({id: null}); try { w.close(4000, 'replaced'); } catch {} }
    }
    server.serializeAttachment({id, room, p: keep});
    const peers = [], seen = new Set([id]);
    for (const w of socks) {
      const a = this.info(w);
      if (a && a.id && !seen.has(a.id)) { seen.add(a.id); peers.push({id: a.id, p: a.p || {}}); }
    }
    server.send(JSON.stringify({t: 'hi', id, peers}));
    return new Response(null, {status: 101, webSocket: client});
  }

  async webSocketMessage(ws, msg) {
    if (typeof msg !== 'string' || msg.length > MAX_MSG) return;
    if (msg === 'ping') { try { ws.send('pong'); } catch {} return; }
    const a = this.info(ws);
    if (!a || !a.id) return;
    let m;
    try { m = JSON.parse(msg); } catch { return; }
    if (!m || typeof m !== 'object') return;
    if (m.t === 'pr') {
      if (!m.p || typeof m.p !== 'object' || Array.isArray(m.p)) return;
      const text = JSON.stringify(m.p);
      if (text.length > MAX_PRESENCE) return;
      a.p = m.p;
      ws.serializeAttachment(a);
      this.broadcast('{"t":"pr","id":' + JSON.stringify(a.id) + ',"p":' + text + '}', ws);
    } else if (m.t === 'ev' && a.room !== 'lobby' && m.d !== undefined) {
      this.broadcast('{"t":"ev","id":' + JSON.stringify(a.id) + ',"d":' + JSON.stringify(m.d) + '}', ws);
    }
  }

  broadcast(text, except) {
    for (const o of this.ctx.getWebSockets()) {
      if (o === except) continue;
      const a = this.info(o);
      if (!a || !a.id) continue;
      try { o.send(text); } catch {}
    }
  }

  async webSocketClose(ws) { this.gone(ws); }
  async webSocketError(ws) { this.gone(ws); }

  gone(ws) {
    const a = this.info(ws);
    try { ws.serializeAttachment({id: null}); } catch {}
    try { ws.close(1000, 'bye'); } catch {}
    if (!a || !a.id) return; // replaced by a newer socket of the same peer
    const still = this.ctx.getWebSockets().some(o => o !== ws && (this.info(o) || {}).id === a.id);
    if (!still) this.broadcast(JSON.stringify({t: 'bye', id: a.id}), ws);
  }
}

// The leaderboard, one Durable Object with its own SQLite database. One row per level and pair of
// players (names in any order count as the same pair); a row only changes when the pair beats its time.
export class Board extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS runs(
      level TEXT NOT NULL, pair TEXT NOT NULL, a TEXT NOT NULL, b TEXT NOT NULL, t REAL NOT NULL, at INTEGER NOT NULL,
      PRIMARY KEY(level, pair))`);
  }

  top(level, n = 10) {
    return this.sql.exec('SELECT a, b, t FROM runs WHERE level = ? ORDER BY t ASC, at ASC LIMIT ?', level, n).toArray()
      .map(r => ({a: r.a, b: r.b, t: r.t}));
  }

  submit(level, a, b, t) {
    const pair = [a, b].map(s => s.toLowerCase()).sort().join('\n');
    this.sql.exec(`INSERT INTO runs(level, pair, a, b, t, at) VALUES(?, ?, ?, ?, ?, ?)
      ON CONFLICT(level, pair) DO UPDATE SET a = excluded.a, b = excluded.b, t = excluded.t, at = excluded.at
      WHERE excluded.t < runs.t`, level, pair, a, b, t, Date.now());
    const best = this.sql.exec('SELECT t, at FROM runs WHERE level = ? AND pair = ?', level, pair).one();
    const rank = this.sql.exec('SELECT COUNT(*) AS n FROM runs WHERE level = ? AND (t < ? OR (t = ? AND at < ?))',
      level, best.t, best.t, best.at).one().n + 1;
    return {rank, best: best.t, top: this.top(level)};
  }
}
