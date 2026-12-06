// Makes two throwaway test pages next to index.html (both are git-ignored):
//   _t.html     the game with a debug hook: window.__dbg('code') runs code inside the game's scope
//               (the game is one block, so its variables are not reachable from the console otherwise),
//               and connected controllers are ignored so a real gamepad can't press buttons during tests
//   _twin.html  two copies of _t.html side by side, for testing online play in one visible tab
//               (a game in a background tab stops animating, so two tabs don't work)
// Run: node tools/debug-copy.mjs [hub]   e.g. node tools/debug-copy.mjs ws://127.0.0.1:8787
// Without a hub argument the copies use the real server.
import {readFileSync, writeFileSync} from 'node:fs';

const root = new URL('../', import.meta.url);
let s = readFileSync(new URL('index.html', root), 'utf8');
const end = s.indexOf('</script>'), brace = s.lastIndexOf('}', end);
s = s.slice(0, brace) + 'window.__dbg=c=>eval(c);\n' + s.slice(brace);
s = s.replace('<script>', '<script>try{navigator.getGamepads=()=>[]}catch(e){}\n');
writeFileSync(new URL('_t.html', root), s);

const hub = process.argv[2];
const src = '_t.html' + (hub ? '?hub=' + encodeURIComponent(hub) : '');
writeFileSync(new URL('_twin.html', root), `<!doctype html><meta charset=utf-8><title>Swellrider twin</title>
<style>body{margin:0;display:flex;height:100vh;background:#000}iframe{flex:1;border:0;border-right:2px solid #333}</style>
<iframe id=a src="${src}"></iframe><iframe id=b src="${src}"></iframe>
`);
console.log('wrote _t.html and _twin.html' + (hub ? ' (server ' + hub + ')' : ''));
