// Local stand-in for Cloudflare: runs the real worker.js behind real WebSockets on ws://127.0.0.1:8787.
// Run: npm run dev   then open the game on localhost with ?hub=ws://127.0.0.1:8787
import http from 'node:http';
import {WebSocketServer} from 'ws';
import {loadWorker, withCfResponse, mockSqlStorage} from './load-worker.mjs';

const PORT = Number(process.env.PORT) || 8787;
let pendingServer = null; // the socket wrapper the next WebSocketPair hands to the worker
globalThis.WebSocketPair = class { constructor() { this[0] = {}; this[1] = pendingServer; } };
const {default: worker, Room, Board} = await loadWorker();

const rooms = new Map();
function room(name) {
  if (!rooms.has(name)) {
    const ctx = {
      socks: new Set(),
      setWebSocketAutoResponse() {},
      acceptWebSocket(w) { this.socks.add(w); },
      getWebSockets() { return [...this.socks].filter(w => !w.closed); },
    };
    rooms.set(name, {ctx, obj: new Room(ctx, {})});
  }
  return rooms.get(name);
}
const board = new Board({storage: {sql: await mockSqlStorage()}}, {}); // the leaderboard lives in memory here
const env = {ROOMS: {idFromName: n => n, get: n => room(n).obj}, BOARD: {idFromName: n => n, get: () => board}};

const srv = http.createServer(async (q, s) => { // plain HTTP (the leaderboard) goes through the worker too
  const chunks = []; for await (const c of q) chunks.push(c);
  const body = chunks.length && q.method !== 'GET' && q.method !== 'HEAD' ? Buffer.concat(chunks) : undefined;
  const headers = {}; for (const [k, v] of Object.entries(q.headers)) if (typeof v === 'string') headers[k] = v;
  const res = await worker.fetch(new Request(`http://127.0.0.1:${PORT}` + q.url, {method: q.method, headers, body}), env);
  s.writeHead(res.status, Object.fromEntries(res.headers)); s.end(Buffer.from(await res.arrayBuffer()));
});
const wss = new WebSocketServer({noServer: true});
srv.on('upgrade', (req, sock, head) => {
  wss.handleUpgrade(req, sock, head, async ws => {
    const name = new URL(req.url, 'http://x').searchParams.get('room');
    const wrap = {
      closed: false, att: null,
      send(t) { if (!this.closed) ws.send(t); },
      close(code, reason) { if (this.closed) return; this.closed = true; try { ws.close(code >= 4000 || code === 1000 ? code : 1000, reason); } catch {} },
      serializeAttachment(a) { this.att = JSON.stringify(a); },
      deserializeAttachment() { return this.att && JSON.parse(this.att); },
    };
    pendingServer = wrap;
    const headers = {Upgrade: 'websocket'};
    if (req.headers.origin) headers.Origin = req.headers.origin;
    const res = await withCfResponse(() => worker.fetch(new Request(`http://127.0.0.1:${PORT}` + req.url, {headers}), env));
    if (res.status !== 101) { ws.close(4003, 'refused ' + res.status); console.log('refused', res.status, req.url); return; }
    const r = room(name);
    ws.on('message', d => r.obj.webSocketMessage(wrap, d.toString()));
    ws.on('close', () => { wrap.closed = true; r.ctx.socks.delete(wrap); r.obj.webSocketClose(wrap); });
    console.log('open', name);
  });
});
srv.listen(PORT, '127.0.0.1', () => console.log(`swellrider dev server on ws://127.0.0.1:${PORT}`));
