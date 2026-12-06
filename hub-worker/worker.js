// Swellrider hub: the online lobby and matchmaking, on Cloudflare.
//
// One Durable Object ("Hub") holds every open connection and does two jobs:
//   /lobby  - the list of open games. Each browser sends its presence (name, and its game if it hosts one);
//             everyone connected gets the full list at once and every change after that.
//   /nostr  - a tiny Nostr relay that only passes messages along (nothing is stored). Trystero uses it
//             to introduce the two browsers of a game; after that, game data goes device to device.
// It uses the WebSocket hibernation API, so an idle lobby costs nothing.

import {DurableObject} from 'cloudflare:workers';

const DEFAULT_ORIGINS = ['https://jeremias-nater.github.io'];
const MAX_MSG = 16384;      // Nostr signals carry SDP, a few KB
const MAX_PRESENCE = 1024;  // lobby presence is tiny
const MAX_SUBS = 8;         // Trystero opens 2 per room

function originOk(req, env) {
  const o = req.headers.get('Origin');
  if (!o) return false;
  const allowed = (env.ALLOWED_ORIGINS ? String(env.ALLOWED_ORIGINS).split(',').map(s => s.trim()) : DEFAULT_ORIGINS);
  if (allowed.includes(o)) return true;
  try { const u = new URL(o); return u.hostname === 'localhost' || u.hostname === '127.0.0.1'; } catch { return false; }
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname !== '/lobby' && url.pathname !== '/nostr')
      return new Response('swellrider hub ok', {headers: {'content-type': 'text/plain'}});
    if (req.headers.get('Upgrade') !== 'websocket') return new Response('expected a websocket', {status: 426});
    if (!originOk(req, env)) return new Response('origin not allowed', {status: 403});
    const hub = env.HUB.get(env.HUB.idFromName('main'));
    return hub.fetch(req);
  },
};

let nextId = 0;
const newId = () => Date.now().toString(36) + '-' + (nextId++).toString(36) + '-' + Math.random().toString(36).slice(2, 8);

export class Hub extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    // answered by Cloudflare without waking the object
    try { ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong')); } catch {}
  }

  async fetch(req) {
    const kind = new URL(req.url).pathname === '/lobby' ? 'lobby' : 'nostr';
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server, [kind]);
    if (kind === 'lobby') {
      const id = newId();
      server.serializeAttachment({id, p: {}});
      const peers = [];
      for (const ws of this.ctx.getWebSockets('lobby')) {
        if (ws === server) continue;
        const a = ws.deserializeAttachment();
        if (a && a.id) peers.push({id: a.id, p: a.p || {}});
      }
      server.send(JSON.stringify({t: 'hi', id, peers}));
    } else {
      server.serializeAttachment({subs: []});
    }
    return new Response(null, {status: 101, webSocket: client});
  }

  async webSocketMessage(ws, msg) {
    if (typeof msg !== 'string' || msg.length > MAX_MSG) return;
    if (msg === 'ping') { ws.send('pong'); return; }
    const kind = this.ctx.getTags(ws)[0];
    let m;
    try { m = JSON.parse(msg); } catch { return; }
    if (kind === 'lobby') this.lobbyMessage(ws, m);
    else this.nostrMessage(ws, m);
  }

  lobbyMessage(ws, m) {
    if (!m || m.t !== 'pr' || !m.p || typeof m.p !== 'object' || Array.isArray(m.p)) return;
    const text = JSON.stringify(m.p);
    if (text.length > MAX_PRESENCE) return;
    const a = ws.deserializeAttachment() || {};
    if (!a.id) return;
    a.p = m.p;
    ws.serializeAttachment(a);
    this.broadcastLobby(JSON.stringify({t: 'pr', id: a.id, p: m.p}), ws);
  }

  broadcastLobby(text, except) {
    for (const o of this.ctx.getWebSockets('lobby')) {
      if (o === except) continue;
      try { o.send(text); } catch {}
    }
  }

  nostrMessage(ws, m) {
    if (!Array.isArray(m)) return;
    const [type] = m;
    if (type === 'REQ') {
      const [, subId, ...filters] = m;
      if (typeof subId !== 'string' || subId.length > 128) return;
      const a = ws.deserializeAttachment() || {subs: []};
      const subs = (a.subs || []).filter(s => s.id !== subId);
      // only the shape Trystero uses: kinds + #x tags. Anything else is accepted but matches nothing.
      const f = filters.find(x => x && Array.isArray(x.kinds) && Array.isArray(x['#x'])) || {};
      subs.push({id: subId, k: (f.kinds || []).slice(0, 4), x: (f['#x'] || []).slice(0, 4)});
      a.subs = subs.slice(-MAX_SUBS);
      ws.serializeAttachment(a);
      ws.send(JSON.stringify(['EOSE', subId]));
    } else if (type === 'CLOSE') {
      const a = ws.deserializeAttachment() || {subs: []};
      a.subs = (a.subs || []).filter(s => s.id !== m[1]);
      ws.serializeAttachment(a);
    } else if (type === 'EVENT') {
      const ev = m[1];
      if (!ev || typeof ev !== 'object' || typeof ev.id !== 'string' || !Array.isArray(ev.tags)) return;
      ws.send(JSON.stringify(['OK', ev.id, true, '']));
      const topics = ev.tags.filter(t => Array.isArray(t) && t[0] === 'x').map(t => t[1]);
      if (!topics.length) return;
      for (const o of this.ctx.getWebSockets('nostr')) {
        const a = o.deserializeAttachment();
        if (!a || !a.subs) continue;
        for (const s of a.subs) {
          if (s.k.includes(ev.kind) && s.x.some(x => topics.includes(x))) {
            try { o.send(JSON.stringify(['EVENT', s.id, ev])); } catch {}
          }
        }
      }
    }
  }

  async webSocketClose(ws) { this.gone(ws); }
  async webSocketError(ws) { this.gone(ws); }

  gone(ws) {
    if (this.ctx.getTags(ws)[0] !== 'lobby') return;
    const a = ws.deserializeAttachment();
    if (a && a.id) this.broadcastLobby(JSON.stringify({t: 'bye', id: a.id}), ws);
    try { ws.close(1000, 'bye'); } catch {}
  }
}
