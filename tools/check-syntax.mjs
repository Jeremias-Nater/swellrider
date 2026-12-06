// Checks that the game script in index.html (and check.html) still parses.  Run: node tools/check-syntax.mjs
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

let bad = 0;
function check(file, open) {
  const html = readFileSync(new URL('../' + file, import.meta.url), 'utf8');
  const a = html.indexOf(open), b = html.indexOf('</script>', a);
  if (a < 0 || b < 0) { console.log(`${file}: script block not found`); bad++; return; }
  const code = html.slice(a + open.length, b);
  // the game must never contain a literal closing script tag inside its code: the browser would end the script there
  if (html.indexOf('</script>', b + 1) !== -1 && file === 'index.html') { console.log(`${file}: more than one </script>`); bad++; }
  try {
    // a module: drop its import lines and parse the rest inside an async function, so top-level await is allowed
    if (open.includes('module')) new vm.Script('(async()=>{' + code.replace(/^\s*import .*$/gm, '') + '\n})', {filename: file});
    else new vm.Script(code, {filename: file});
    console.log(`${file}: ok`);
  } catch (e) { console.log(`${file}: ${e.message}`); bad++; }
}
check('index.html', '<script>');
check('check.html', '<script type="module">');
process.exit(bad ? 1 : 0);
