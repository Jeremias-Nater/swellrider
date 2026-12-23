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

// ---- riders and friends ----
//   POST /me  body {"key","do",...} as text  -> depends on "do", see Board.me() below
// A browser makes a secret key once and keeps it. The rider's public id is a hash of that key, so the server never
// stores keys (except inside a move code, for an hour) and nobody can act for a rider knowing only the public id.
const KEY_RE = /^[a-z0-9]{32}$/;
const RIDER_RE = /^[a-f0-9]{20}$/;
const CODE = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no I, L, O, 0, 1
const INVITE_RE = new RegExp(`^[${CODE}]{10}$`), MOVE_RE = new RegExp(`^[${CODE}]{8}$`);
const moveCode = () => { // 248 = 8 * 31, so every letter is equally likely
  let r = '';
  while (r.length < 8) for (const x of crypto.getRandomValues(new Uint8Array(16))) if (x < 248 && r.length < 8) r += CODE[x % 31];
  return r;
};
const riderId = async key => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('rider|' + key)))]
  .map(x => x.toString(16).padStart(2, '0')).join('').slice(0, 20);

async function meRequest(req, env) {
  if (!originOk(req, env)) return json({error: 'origin not allowed'}, 403);
  if (req.method !== 'POST') return cors(req, env, json({error: 'method'}, 405));
  let b;
  try { const text = await req.text(); if (text.length > 4000) throw 0; b = JSON.parse(text); if (!b || typeof b !== 'object') throw 0; } catch { return cors(req, env, json({error: 'bad body'}, 400)); }
  const board = env.BOARD.get(env.BOARD.idFromName('board'));
  let out;
  if (b.do === 'take') out = MOVE_RE.test(b.code) ? await board.take(b.code) : null; // a fresh app has no key yet
  else if (typeof b.key === 'string' && KEY_RE.test(b.key)) out = await board.me(await riderId(b.key), b);
  return cors(req, env, out ? json(out) : json({error: 'bad request'}, 400));
}

// ---- leaderboard: the best time of each pair of players on each level ----
//   GET  /board?level=<level name>                      -> {top:[{a,b,t}]}               (10 fastest)
//   POST /board  body {"level","a","b","t","ra","rb"} as text     -> {rank, best, top}            (rank of this pair; ra, rb: the riders' public ids, if known)
// Sent as text/plain so browsers don't need a preflight request. Only the game's own site may post.
const cleanName = v => typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩]/g, '').trim().slice(0, 16) : '';
const rid = v => typeof v === 'string' && RIDER_RE.test(v) ? v : null;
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
  return cors(req, env, json(await board.submit(level, a, c, Math.round(t * 10) / 10, rid(b.ra), rid(b.rb))));
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname === '/board') return boardRequest(req, env, url);
    if (url.pathname === '/me') return meRequest(req, env);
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

// The leaderboard, and the riders with their friends, in one Durable Object with its own SQLite database (one, so the
// leaderboard can be filtered by friends). runs: one row per level and pair of players (names in any order count as the
// same pair); a row only changes when the pair beats its time.
//
// Friends: `friends` holds both directions of every friendship made with a link. Founders are the riders who had
// already played when friends came in (owner: "make everyone that has played so far be friends"): they are all friends
// with each other without a row per pair. `cut` holds pairs where one removed the other: they are kept out of each
// other's circle altogether, until one of them adds the other again.
// Times from before this have no riders (`old` = 1, set by the ALTER below) and count as ridden by founders.
const FOUNDER_DAYS = 90;        // how long a browser that played before may still sign in as a founder
const MOVE_MS = 3600e3;         // a move code works for an hour
const MAX_INVITES = 100;        // unused links kept per rider, the oldest go first
const MAX_FRIENDS = 500;

export class Board extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS runs(
      level TEXT NOT NULL, pair TEXT NOT NULL, a TEXT NOT NULL, b TEXT NOT NULL, t REAL NOT NULL, at INTEGER NOT NULL,
      PRIMARY KEY(level, pair))`);
    try { this.sql.exec('SELECT old FROM runs LIMIT 1').toArray(); } catch {
      this.sql.exec('ALTER TABLE runs ADD COLUMN ra TEXT');
      this.sql.exec('ALTER TABLE runs ADD COLUMN rb TEXT');
      this.sql.exec('ALTER TABLE runs ADD COLUMN old INTEGER NOT NULL DEFAULT 1');
    }
    for (const q of [
      'CREATE TABLE IF NOT EXISTS riders(id TEXT PRIMARY KEY, nm TEXT NOT NULL, founder INTEGER NOT NULL, at INTEGER NOT NULL)',
      'CREATE INDEX IF NOT EXISTS riders_founder ON riders(founder)',
      'CREATE TABLE IF NOT EXISTS friends(a TEXT NOT NULL, b TEXT NOT NULL, PRIMARY KEY(a, b))',
      'CREATE TABLE IF NOT EXISTS cut(a TEXT NOT NULL, b TEXT NOT NULL, PRIMARY KEY(a, b))',
      'CREATE TABLE IF NOT EXISTS invites(code TEXT PRIMARY KEY, rider TEXT NOT NULL, at INTEGER NOT NULL, used TEXT)',
      'CREATE INDEX IF NOT EXISTS invites_rider ON invites(rider)',
      'CREATE TABLE IF NOT EXISTS moves(code TEXT PRIMARY KEY, rider TEXT NOT NULL, key TEXT NOT NULL, done TEXT NOT NULL, at INTEGER NOT NULL)',
      'CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY, v INTEGER NOT NULL)',
    ]) this.sql.exec(q);
    this.sql.exec("INSERT OR IGNORE INTO meta(k, v) VALUES('since', ?)", Date.now());
    this.since = this.sql.exec("SELECT v FROM meta WHERE k = 'since'").one().v;
  }

  rows(q, ...p) { return this.sql.exec(q, ...p).toArray(); }

  // ---- friends ----
  // do: hello {nm, old}  -> circle          signs in (old: this browser played before friends existed)
  //     invite {code}    -> {ok}            a link made by the browser, good for one friend
  //     peek {code}      -> {nm, friend} | {used}   whose link is it, and are we friends already (used: also for unknown links and one's own)
  //     add {code}       -> circle + {nm, added} | {used}
  //     remove {id}      -> circle
  //     board {level}    -> {top}           the 10 fastest with someone from the circle
  //     move {key, done} -> {code}          to carry this rider into the installed app: take {code} -> {key, nm, done}
  // circle: {id, friends: [{id, nm}], fof: [{id, nm, via}]}
  me(id, b) {
    const known = this.rows('SELECT nm, founder FROM riders WHERE id = ?', id)[0];
    if (b.do === 'hello') {
      const nm = cleanName(b.nm);
      if (!nm) return null;
      const founder = b.old === true && Date.now() - this.since < FOUNDER_DAYS * 864e5 ? 1 : 0;
      if (!known) this.sql.exec('INSERT INTO riders(id, nm, founder, at) VALUES(?, ?, ?, ?)', id, nm, founder, Date.now());
      else if (known.nm !== nm) this.sql.exec('UPDATE riders SET nm = ? WHERE id = ?', nm, id);
      return this.circle(id);
    }
    if (!known) return null;
    if (b.do === 'board') { const level = cleanLevel(b.level); return level ? {top: this.topCircle(id, level)} : null; }
    if (b.do === 'remove') {
      const o = rid(b.id);
      if (!o || o === id) return null;
      this.sql.exec('DELETE FROM friends WHERE (a = ? AND b = ?) OR (a = ? AND b = ?)', id, o, o, id);
      if (this.rows('SELECT id FROM riders WHERE id = ?', o).length) this.sql.exec('INSERT OR IGNORE INTO cut(a, b) VALUES(?, ?), (?, ?)', id, o, o, id);
      return this.circle(id);
    }
    if (b.do === 'move') {
      const done = JSON.stringify((Array.isArray(b.done) ? b.done : []).map(cleanLevel).filter(Boolean).slice(0, 100));
      this.sql.exec('DELETE FROM moves WHERE rider = ? OR at < ?', id, Date.now() - MOVE_MS);
      const code = moveCode();
      this.sql.exec('INSERT INTO moves(code, rider, key, done, at) VALUES(?, ?, ?, ?, ?)', code, id, b.key, done, Date.now());
      return {code};
    }
    if (typeof b.code !== 'string' || !INVITE_RE.test(b.code)) return null;
    if (b.do === 'invite') {
      this.sql.exec('INSERT OR IGNORE INTO invites(code, rider, at) VALUES(?, ?, ?)', b.code, id, Date.now());
      this.sql.exec(`DELETE FROM invites WHERE rider = ? AND used IS NULL AND code NOT IN
        (SELECT code FROM invites WHERE rider = ? AND used IS NULL ORDER BY at DESC, rowid DESC LIMIT ?)`, id, id, MAX_INVITES);
      return {ok: 1};
    }
    if (b.do === 'peek' || b.do === 'add') {
      const inv = this.rows('SELECT i.rider, i.used, r.nm FROM invites i JOIN riders r ON r.id = i.rider WHERE i.code = ?', b.code)[0];
      if (!inv || inv.rider === id || (inv.used && inv.used !== id)) return {used: 1};
      if (b.do === 'peek') return inv.used ? {used: 1} : {nm: inv.nm, friend: this.circle(id).friends.some(f => f.id === inv.rider) ? 1 : 0};
      if (!inv.used) { // answered twice (a lost reply) is fine, but must not bring back someone removed since
        for (const [x, y] of [[id, inv.rider], [inv.rider, id]]) if (this.rows('SELECT COUNT(*) AS n FROM friends WHERE a = ? AND b <> ?', x, y)[0].n >= MAX_FRIENDS) return {full: 1};
        this.sql.exec('UPDATE invites SET used = ? WHERE code = ?', id, b.code);
        this.sql.exec('DELETE FROM cut WHERE (a = ? AND b = ?) OR (a = ? AND b = ?)', id, inv.rider, inv.rider, id);
        this.sql.exec('INSERT OR IGNORE INTO friends(a, b) VALUES(?, ?), (?, ?)', id, inv.rider, inv.rider, id);
      }
      return {...this.circle(id), nm: inv.nm, added: inv.rider};
    }
    return null;
  }

  take(code) {
    const m = this.rows('SELECT m.key, m.done, m.at, r.nm FROM moves m JOIN riders r ON r.id = m.rider WHERE m.code = ?', code)[0];
    if (!m || Date.now() - m.at > MOVE_MS) return {used: 1};
    this.sql.exec('DELETE FROM moves WHERE code = ?', code);
    return {key: m.key, nm: m.nm, done: JSON.parse(m.done)};
  }

  // Founders are read once, never pair by pair: with F founders that keeps this at about F rows instead of F * F.
  circle(id) {
    const me = this.rows('SELECT founder FROM riders WHERE id = ?', id)[0];
    const cut = new Set(this.rows('SELECT b FROM cut WHERE a = ?', id).map(r => r.b));
    const direct = new Map(), fof = new Map();
    for (const r of this.rows('SELECT r.id, r.nm, r.founder FROM friends f JOIN riders r ON r.id = f.b WHERE f.a = ?', id)) direct.set(r.id, r);
    const viaFounder = me.founder ? null : [...direct.values()].find(r => r.founder);
    const founders = me.founder || viaFounder ? this.rows('SELECT id, nm, founder FROM riders WHERE founder = 1') : [];
    if (me.founder) for (const r of founders) if (r.id !== id && !cut.has(r.id)) direct.set(r.id, r);
    const far = (r, via) => { if (r.id !== id && !cut.has(r.id) && !direct.has(r.id) && !fof.has(r.id)) fof.set(r.id, {id: r.id, nm: r.nm, via}); };
    const second = this.rows(`SELECT f1.b AS v, r.id, r.nm FROM friends f1 JOIN friends f2 ON f2.a = f1.b JOIN riders r ON r.id = f2.b WHERE f1.a = ?`, id);
    if (me.founder) second.push(...this.rows('SELECT v.id AS v, r.id, r.nm FROM riders v JOIN friends f ON f.a = v.id JOIN riders r ON r.id = f.b WHERE v.founder = 1'));
    for (const r of second) if (direct.has(r.v)) far(r, direct.get(r.v).nm);
    if (viaFounder) for (const r of founders) far(r, viaFounder.nm);
    const byName = (a, b) => a.nm.localeCompare(b.nm);
    return {id, friends: [...direct.values()].map(r => ({id: r.id, nm: r.nm})).sort(byName), fof: [...fof.values()].sort(byName), founders: !!founders.length};
  }

  // ---- leaderboard ----
  top(level, n = 10) {
    return this.rows('SELECT a, b, t FROM runs WHERE level = ? ORDER BY t ASC, at ASC LIMIT ?', level, n)
      .map(r => ({a: r.a, b: r.b, t: r.t}));
  }

  topCircle(id, level, n = 10) {
    const c = this.circle(id), ids = new Set([id, ...c.friends.map(r => r.id), ...c.fof.map(r => r.id)]);
    return this.rows('SELECT a, b, t, ra, rb, old FROM runs WHERE level = ? ORDER BY t ASC, at ASC LIMIT 1000', level)
      .filter(r => r.old ? c.founders : ids.has(r.ra) || ids.has(r.rb)).slice(0, n).map(r => ({a: r.a, b: r.b, t: r.t}));
  }

  submit(level, a, b, t, ra = null, rb = null) {
    const pair = [a, b].map(s => s.toLowerCase()).sort().join('\n');
    this.sql.exec(`INSERT INTO runs(level, pair, a, b, t, at, ra, rb, old) VALUES(?, ?, ?, ?, ?, ?, ?, ?, 0)
      ON CONFLICT(level, pair) DO UPDATE SET a = excluded.a, b = excluded.b, t = excluded.t, at = excluded.at, ra = excluded.ra, rb = excluded.rb, old = 0
      WHERE excluded.t < runs.t`, level, pair, a, b, t, Date.now(), ra, rb);
    const best = this.sql.exec('SELECT t, at FROM runs WHERE level = ? AND pair = ?', level, pair).one();
    const rank = this.sql.exec('SELECT COUNT(*) AS n FROM runs WHERE level = ? AND (t < ? OR (t = ? AND at < ?))',
      level, best.t, best.t, best.at).one().n + 1;
    return {rank, best: best.t, top: this.top(level)};
  }
}
