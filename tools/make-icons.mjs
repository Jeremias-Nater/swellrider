// Renders tools/icons.html in headless Chrome and writes the icons to the repo root.
// Usage: node tools/make-icons.mjs [path to chrome]
import {execFileSync} from 'node:child_process';
import {writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
const dir=path.dirname(fileURLToPath(import.meta.url)), root=path.dirname(dir);
const chrome=process.argv[2]||process.env.CHROME||'google-chrome';
const dom=execFileSync(chrome,['--headless','--disable-gpu','--no-sandbox','--dump-dom','file://'+path.join(dir,'icons.html')],{maxBuffer:64<<20}).toString();
const json=dom.match(/<pre id="out">(.*?)<\/pre>/s)[1].replace(/&quot;/g,'"').replace(/&amp;/g,'&');
for(const [name,url] of Object.entries(JSON.parse(json))){
  writeFileSync(path.join(root,name),Buffer.from(url.split(',')[1],'base64'));console.log('wrote',name);
}
