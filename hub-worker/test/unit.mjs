// Unit tests for worker.js with a mock of the Durable Object WebSocket API.  Run: npm test
import assert from 'node:assert/strict';
import {loadWorker, withCfResponse, mockSqlStorage} from './load-worker.mjs';

class MockWS {
  constructor() { this.sent = []; this.att = null; this.closed = false; }
  send(t) { if (this.closed) throw new Error('send on closed socket'); this.sent.push(t); }
  serializeAttachment(a) { this.att = JSON.stringify(a); }
  deserializeAttachment() { return this.att && JSON.parse(this.att); }
  close() { this.closed = true; }
  msgs() { return this.sent.filter(x => x !== 'pong').map(x => JSON.parse(x)); }
  last() { return this.msgs().at(-1); }
}
globalThis.WebSocketPair = class { constructor() { this[0] = new MockWS(); this[1] = new MockWS(); } };

const {default: worker, Room, Board} = await loadWorker();

// one mock Durable Object per room name, like Cloudflare's idFromName
const rooms = new Map();
function room(name) {
  if (!rooms.has(name)) {
    const ctx = {
      socks: [],
      setWebSocketAutoResponse() {},
      acceptWebSocket(ws) { this.socks.push(ws); },
      getWebSockets() { return this.socks.filter(w => !w.closed); },
    };
    rooms.set(name, {ctx, obj: new Room(ctx, {})});
  }
  return rooms.get(name);
}
const env = {ROOMS: {idFromName: n => n, get: n => room(n).obj}};
const ORIGIN = 'https://jeremias-nater.github.io';
const req = (path, origin = ORIGIN, upgrade = true) =>
  new Request('https://hub.example' + path, {headers: {...(origin ? {Origin: origin} : {}), ...(upgrade ? {Upgrade: 'websocket'} : {})}});
const call = r => withCfResponse(() => worker.fetch(r, env));
// connect a peer; returns its server-side socket
async function conn(name, id) {
  const res = await call(req(`/ws?room=${name}&id=${id}`));
  assert.equal(res.status, 101);
  return room(name).ctx.socks.at(-1);
}
const msg = (r, ws, m) => r.obj.webSocketMessage(ws, typeof m === 'string' ? m : JSON.stringify(m));
const close = async (name, ws) => { ws.closed = true; await room(name).obj.webSocketClose(ws); };

let n = 0; const ok = name => console.log('ok', ++n, name);

// ---- the front door ----
assert.equal((await call(new Request('https://hub.example/'))).status, 200); ok('plain GET answers');
assert.equal((await call(req('/ws?room=lobby&id=abcdefgh', ORIGIN, false))).status, 426); ok('needs a websocket');
assert.equal((await call(req('/ws?room=lobby&id=abcdefgh', 'https://evil.example'))).status, 403); ok('foreign origin refused');
assert.equal((await call(req('/ws?room=lobby&id=abcdefgh', null))).status, 403); ok('missing origin refused');
assert.equal((await call(req('/ws?room=lobby&id=abcdefgh', 'http://localhost:8137'))).status, 101); ok('localhost allowed for testing');
assert.equal((await call(req('/ws?room=../x&id=abcdefgh'))).status, 400); ok('bad room name refused');
assert.equal((await call(req('/ws?room=lobby&id=x'))).status, 400); ok('bad peer id refused');
rooms.clear();

// ---- lobby ----
const L = room('lobby');
const A = await conn('lobby', 'peerAAAA');
assert.deepEqual(A.last(), {t: 'hi', id: 'peerAAAA', peers: []}); ok('first in the lobby sees nobody');
await msg(L, A, {t: 'pr', p: {nm: 'mias', h: {c: 'abcdefghij', s: 'waiting'}}});
const B = await conn('lobby', 'peerBBBB');
assert.deepEqual(B.last(), {t: 'hi', id: 'peerBBBB', peers: [{id: 'peerAAAA', p: {nm: 'mias', h: {c: 'abcdefghij', s: 'waiting'}}}]}); ok('newcomer sees the open game at once');
await msg(L, B, {t: 'pr', p: {nm: 'phone'}});
assert.deepEqual(A.last(), {t: 'pr', id: 'peerBBBB', p: {nm: 'phone'}}); ok('presence reaches the others');
assert.equal(B.msgs().filter(m => m.t === 'pr').length, 0); ok('no echo to the sender');
await msg(L, B, {t: 'pr', p: {big: 'x'.repeat(3000)}});
assert.deepEqual(A.last(), {t: 'pr', id: 'peerBBBB', p: {nm: 'phone'}}); ok('oversized presence ignored');
await msg(L, B, 'not json'); await msg(L, B, {t: 'pr', p: [1]}); await msg(L, B, {t: 'ev', d: {t: 'x'}});
assert.deepEqual(A.last(), {t: 'pr', id: 'peerBBBB', p: {nm: 'phone'}}); ok('junk and lobby events ignored');
await msg(L, A, 'ping'); assert.equal(A.sent.at(-1), 'pong'); ok('ping answered');

// reconnect with the same id: replaces the old socket, keeps presence, others are not told it left
const A2 = await conn('lobby', 'peerAAAA');
assert.equal(A.closed, true); ok('old socket of a reconnecting peer is closed');
assert.equal(A2.last().t, 'hi'); assert.deepEqual(A2.last().peers.map(p => p.id), ['peerBBBB']); ok('reconnect gets the current list');
await close('lobby', A);
assert.equal(B.msgs().filter(m => m.t === 'bye').length, 0); ok('replaced socket closing does not say bye');
await msg(L, B, {t: 'pr', p: {nm: 'phone2'}});
assert.deepEqual(A2.last(), {t: 'pr', id: 'peerBBBB', p: {nm: 'phone2'}}); ok('new socket receives updates');
const C = await conn('lobby', 'peerCCCC');
assert.deepEqual(C.last().peers.find(p => p.id === 'peerAAAA').p.nm, 'mias'); ok('presence kept across a reconnect');
await close('lobby', A2);
assert.deepEqual(B.last(), {t: 'bye', id: 'peerAAAA'}); assert.deepEqual(C.last(), {t: 'bye', id: 'peerAAAA'}); ok('leaving is announced');

// ---- a game room ----
const name = 'sw-abcdefghij-0123456789abcdef0123';
const G = room(name);
const H = await conn(name, 'hostHOST'), J = await conn(name, 'joinJOIN');
assert.deepEqual(J.last().peers, [{id: 'hostHOST', p: {}}]); ok('guest sees the host');
await msg(G, H, {t: 'pr', p: {role: 'host', ix: 0}});
assert.deepEqual(J.last(), {t: 'pr', id: 'hostHOST', p: {role: 'host', ix: 0}}); ok('game presence relayed');
await msg(G, J, {t: 'ev', d: {t: 'ev', d: {k: 'ping', t: 5}}});
assert.deepEqual(H.last(), {t: 'ev', id: 'joinJOIN', d: {t: 'ev', d: {k: 'ping', t: 5}}}); ok('game events relayed');
assert.equal(J.msgs().filter(m => m.t === 'ev').length, 0); ok('events not echoed');
await conn(name, 'thirdAAA'); await conn(name, 'fourthBB');
const res = await call(req(`/ws?room=${name}&id=fifthCCC`)); const fifth = G.ctx.socks.at(-1);
assert.equal(res.status, 101); assert.deepEqual(fifth.last(), {t: 'full'}); assert.equal(fifth.closed, true); ok('a full game turns newcomers away');
const H2 = await conn(name, 'hostHOST'); assert.equal(H2.last().t, 'hi'); ok('a known peer can still reconnect to a full game');
assert.equal(B.msgs().filter(m => m.t === 'ev').length, 0); ok('rooms are separate');

// ---- leaderboard ----
const board = new Board({storage: {sql: await mockSqlStorage()}}, {});
env.BOARD = {idFromName: n => n, get: () => board};
const post = (body, origin = ORIGIN) => worker.fetch(new Request('https://hub.example/board', {method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body), headers: {'content-type': 'text/plain', ...(origin ? {Origin: origin} : {})}}), env);
const get = (level, origin = ORIGIN) => worker.fetch(new Request('https://hub.example/board?level=' + encodeURIComponent(level), {headers: origin ? {Origin: origin} : {}}), env);

let r = await get('First Swell'); assert.equal(r.status, 200); assert.deepEqual(await r.json(), {top: []}); ok('empty board');
assert.equal(r.headers.get('Access-Control-Allow-Origin'), ORIGIN); ok('board answers the game site (CORS)');
r = await post({level: 'First Swell', a: 'mias', b: 'Rider 34', t: 95.43});
let j = await r.json(); assert.equal(j.rank, 1); assert.equal(j.best, 95.4); assert.deepEqual(j.top, [{a: 'mias', b: 'Rider 34', t: 95.4}]); ok('first entry is rank 1, time rounded to 0.1 s');
j = await (await post({level: 'First Swell', a: 'anna', b: 'ben', t: 80})).json(); assert.equal(j.rank, 1); ok('a faster pair goes first');
j = await (await post({level: 'First Swell', a: 'Rider 34', b: 'mias', t: 120})).json();
assert.equal(j.rank, 2); assert.equal(j.best, 95.4); assert.equal(j.top.length, 2); ok('a slower run keeps the pair\'s best, names in any order are one pair');
j = await (await post({level: 'First Swell', a: 'MIAS', b: 'rider 34', t: 70})).json();
assert.equal(j.rank, 1); assert.deepEqual(j.top[0], {a: 'MIAS', b: 'rider 34', t: 70}); assert.equal(j.top.length, 2); ok('beating the time updates the row');
j = await (await post({level: 'The Ridge', a: 'x', b: 'y', t: 50})).json(); assert.equal(j.top.length, 1); ok('levels are separate');
assert.equal((await post({level: 'First Swell', a: 'a', b: 'b', t: 1})).status, 400); ok('impossibly fast time refused');
assert.equal((await post({level: 'First Swell', a: '', b: 'b', t: 50})).status, 400); ok('empty name refused');
assert.equal((await post({level: '<script>', a: 'a', b: 'b', t: 50})).status, 400); ok('odd level name refused');
assert.equal((await post('not json')).status, 400); ok('junk body refused');
assert.equal((await post({level: 'First Swell', a: 'a', b: 'b', t: 50}, 'https://evil.example')).status, 403); ok('posting from another site refused');
j = await (await post({level: 'First Swell', a: '‮evil\u0000name that is far too long', b: 'b', t: 60})).json();
assert.ok(j.top.some(e => e.a === 'evilname that is')); ok('names cleaned and cut to 16 characters');
for (let i = 0; i < 12; i++) await post({level: 'Moonswell', a: 'p' + i, b: 'q', t: 100 + i});
j = await (await get('Moonswell')).json(); assert.equal(j.top.length, 10); assert.equal(j.top[0].t, 100); ok('top 10 only, fastest first');
j = await (await post({level: 'Moonswell', a: 'p11', b: 'q', t: 200})).json(); assert.equal(j.rank, 12); ok('rank given even outside the top 10');


// ---- riders and friends ----
const K = c => c.repeat(32), INV = s => (s + 'ABCDEFGHJK').slice(0, 10);
const me = async (key, act, more = {}, origin = ORIGIN) => {
  const res = await worker.fetch(new Request('https://hub.example/me', {method: 'POST', body: JSON.stringify({key: key && K(key), do: act, ...more}), headers: {'content-type': 'text/plain', ...(origin ? {Origin: origin} : {})}}), env);
  return res.status === 200 ? res.json() : {status: res.status};
};
const names = l => l.map(r => r.nm).join(' ');
assert.equal((await me('a', 'hello', {nm: 'Ann'}, 'https://evil.example')).status, 403); ok('friends: foreign origin refused');
assert.equal((await me('a', 'invite', {code: INV('A')})).status, 400); ok('unknown riders can do nothing before hello');
let ann = await me('a', 'hello', {nm: 'Ann'}); assert.match(ann.id, /^[a-f0-9]{20}$/); assert.equal(ann.friends.length, 0); ok('a new rider starts without friends');
await me('b', 'hello', {nm: 'Bob'}); await me('c', 'hello', {nm: 'Cid'}); await me('d', 'hello', {nm: 'Dee'});
assert.deepEqual(await me('a', 'invite', {code: INV('A')}), {ok: 1});
assert.deepEqual(await me('a', 'peek', {code: INV('A')}), {used: 1}); ok('your own link does nothing');
assert.deepEqual(await me('b', 'peek', {code: INV('A')}), {nm: 'Ann', friend: 0}); assert.deepEqual(await me('b', 'peek', {code: INV('A')}), {nm: 'Ann', friend: 0}); ok('opening a link does not use it up');
j = await me('b', 'add', {code: INV('A')}); assert.equal(names(j.friends), 'Ann'); assert.equal(j.added, ann.id);
assert.equal(names((await me('a', 'hello', {nm: 'Ann'})).friends), 'Bob'); ok('adding makes both friends');
assert.deepEqual(await me('c', 'peek', {code: INV('A')}), {used: 1}); assert.deepEqual(await me('c', 'add', {code: INV('A')}), {used: 1});
assert.equal((await me('c', 'hello', {nm: 'Cid'})).friends.length, 0); ok('a link works for one friend only');
assert.equal((await me('b', 'add', {code: INV('A')})).nm, 'Ann'); ok('the same rider repeating the add is fine');
assert.deepEqual(await me('c', 'peek', {code: INV('Z')}), {used: 1}); assert.equal((await me('c', 'peek', {code: 'nope'})).status, 400); ok('unknown and odd links');
await me('b', 'invite', {code: INV('B')}); await me('c', 'add', {code: INV('B')});
await me('c', 'invite', {code: INV('C')}); await me('d', 'add', {code: INV('C')});
j = await me('a', 'hello', {nm: 'Ann'}); assert.equal(names(j.friends), 'Bob'); assert.deepEqual(j.fof.map(r => [r.nm, r.via]), [['Cid', 'Bob']]); ok('friends of friends, but not one step further');
const idOf = async (k, nm) => (await me(k, 'hello', {nm})).id, bob = await idOf('b', 'Bob'), cid = await idOf('c', 'Cid'), dee = await idOf('d', 'Dee');

// circle leaderboard
await post({level: 'Gale', a: 'Dee', b: 'Zed', t: 50, ra: dee}); await post({level: 'Gale', a: 'Cid', b: 'Dee', t: 60, ra: cid, rb: dee});
await post({level: 'Gale', a: 'Ann', b: 'Bob', t: 70, ra: ann.id, rb: bob}); await post({level: 'Gale', a: 'No', b: 'Ids', t: 40, ra: 'junk'});
j = await me('a', 'board', {level: 'Gale'}); assert.deepEqual(j.top.map(e => e.t), [60, 70]); ok('circle board: a pair counts when one of them is in the circle');
assert.equal((await (await get('Gale')).json()).top.length, 4); ok('everyone board still has all');
assert.equal((await me('a', 'board', {level: '<x>'})).status, 400); ok('circle board checks the level');

// removing
j = await me('a', 'remove', {id: bob}); assert.equal(j.friends.length + j.fof.length, 0);
assert.equal(names((await me('b', 'hello', {nm: 'Bob'})).friends), 'Cid'); ok('removing goes both ways');
j = await me('b', 'add', {code: INV('A')}); assert.equal(names(j.friends), 'Cid'); ok('an old used link does not undo a removal');
await me('a', 'invite', {code: INV('AA')}); await me('b', 'add', {code: INV('AA')});
assert.equal(names((await me('a', 'hello', {nm: 'Ann'})).friends), 'Bob'); ok('a new link does');

// founders: everyone who played before
for (const [k, nm] of [['e', 'Eva'], ['f', 'Fay'], ['g', 'Gus']]) await me(k, 'hello', {nm, old: true});
j = await me('e', 'hello', {nm: 'Eva', old: true}); assert.equal(names(j.friends), 'Fay Gus'); ok('everyone who played before is friends');
await me('a', 'hello', {nm: 'Ann', old: true}); assert.equal(names((await me('a', 'hello', {nm: 'Ann'})).friends), 'Bob'); ok('an existing rider cannot turn into a founder');
await me('g', 'invite', {code: INV('G')}); await me('d', 'add', {code: INV('G')});
j = await me('d', 'hello', {nm: 'Dee'}); assert.equal(names(j.friends), 'Cid Gus'); assert.deepEqual(j.fof.map(r => r.nm + '/' + r.via), ['Bob/Cid', 'Eva/Gus', 'Fay/Gus']); ok('a founder\'s friend sees the other founders');
j = await me('e', 'hello', {nm: 'Eva'}); assert.deepEqual(j.fof.map(r => r.nm + '/' + r.via), ['Dee/Gus']); ok('founders see each other\'s friends');
const fay = await idOf('f', 'Fay'); j = await me('e', 'remove', {id: fay}); assert.equal(names(j.friends), 'Gus'); assert.equal(names(j.fof), 'Dee'); ok('a removed founder is gone, not a friend of a friend');
board.since = 0; await me('h', 'hello', {nm: 'Hal', old: true}); assert.equal((await me('h', 'hello', {nm: 'Hal'})).friends.length, 0); ok('no new founders after 90 days');

await me('e', 'invite', {code: INV('EE')}); assert.deepEqual(await me('g', 'peek', {code: INV('EE')}), {nm: 'Eva', friend: 1}); ok('a link from someone who is a friend already');

// links kept
for (let i = 0; i < 105; i++) board.me(bob, {do: 'invite', code: 'BB' + [...String(1000 + i)].map(d => 'ABCDEFGHJK'[d]).join('') + 'MMMM'});
assert.equal(board.rows('SELECT COUNT(*) AS n FROM invites WHERE rider = ? AND used IS NULL', bob)[0].n, 100); assert.deepEqual(await me('d', 'peek', {code: 'BBBBAEMMMM'}), {nm: 'Bob', friend: 0}); ok('only the newest 100 unused links are kept');

// moving into the installed app
let mv = await me('a', 'move', {done: ['First Swell', '<x>', 5]}); assert.match(mv.code, /^[A-Z2-9]{8}$/);
const mv2 = await me('a', 'move', {done: ['First Swell', '<x>', 5]}); assert.deepEqual(await me(null, 'take', {code: mv.code}), {used: 1}); ok('a newer move code replaces the older one');
assert.deepEqual(await me(null, 'take', {code: mv2.code}), {key: K('a'), nm: 'Ann', done: ['First Swell']}); assert.deepEqual(await me(null, 'take', {code: mv2.code}), {used: 1}); ok('a move code brings the rider over, once');
mv = await me('a', 'move', {}); board.sql.exec('UPDATE moves SET at = at - 3600001'); assert.deepEqual(await me(null, 'take', {code: mv.code}), {used: 1}); ok('a move code runs out after an hour');

// a leaderboard from before friends: kept, and its times count as ridden by founders
const oldSql = await mockSqlStorage();
oldSql.exec('CREATE TABLE runs(level TEXT NOT NULL, pair TEXT NOT NULL, a TEXT NOT NULL, b TEXT NOT NULL, t REAL NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(level, pair))');
oldSql.exec("INSERT INTO runs VALUES('Gale', 'x\ny', 'X', 'Y', 90, 1)");
const up = new Board({storage: {sql: oldSql}}, {}), [f1, n1] = ['1', '2'].map(c => c.repeat(20));
up.me(f1, {do: 'hello', nm: 'Old', old: true}); up.me(n1, {do: 'hello', nm: 'New'});
up.submit('Gale', 'P', 'Q', 80);
assert.deepEqual(up.me(f1, {do: 'board', level: 'Gale'}).top.map(e => e.a), ['X']); assert.equal(up.me(n1, {do: 'board', level: 'Gale'}).top.length, 0); assert.equal(up.top('Gale').length, 2); ok('old times show in the founders\' circle');
new Board({storage: {sql: oldSql}}, {}); assert.equal(up.top('Gale').length, 2); ok('starting again changes nothing');

console.log('ALL PASSED', n);
