// Play a version of the game on this computer before it is released: serves this folder and runs the online server
// (hub-worker/) locally, with its own empty leaderboard and friends, forgotten when it stops. Nothing reaches the live game.
// Run: node tools/try.mjs   (once before: npm install, in hub-worker/)   then open the printed link; a private window
// is a second player.
import http from 'node:http';
import {readFile} from 'node:fs/promises';
import {resolve, extname, sep} from 'node:path';
import {fileURLToPath} from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url)), PORT = 8137;
const TYPES = {'.html': 'text/html', '.png': 'image/png', '.webmanifest': 'application/manifest+json'};
await import('../hub-worker/test/dev-server.mjs');
http.createServer(async (q, s) => {
  try {
    const path = decodeURIComponent(new URL(q.url, 'http://x').pathname), file = resolve(ROOT, '.' + (path === '/' ? '/index.html' : path));
    if (!file.startsWith(ROOT.endsWith(sep) ? ROOT : ROOT + sep) || !TYPES[extname(file)]) throw 0;
    const body = await readFile(file);
    s.writeHead(200, {'content-type': TYPES[extname(file)], 'cache-control': 'no-store'}); s.end(body);
  } catch { s.writeHead(404); s.end('not found'); }
}).listen(PORT, '127.0.0.1', () => console.log(`\nOpen  http://localhost:${PORT}/?hub=ws://127.0.0.1:8787\n`));
