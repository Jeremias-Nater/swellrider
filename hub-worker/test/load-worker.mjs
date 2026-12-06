// Loads ../worker.js outside Cloudflare: the 'cloudflare:workers' import is swapped for a tiny stand-in
// of DurableObject, and the result is imported from a temporary copy.
import {readFileSync, writeFileSync, mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL, fileURLToPath} from 'node:url';

export async function loadWorker() {
  const src = readFileSync(fileURLToPath(new URL('../worker.js', import.meta.url)), 'utf8');
  const line = "import {DurableObject} from 'cloudflare:workers';";
  if (!src.includes(line)) throw new Error('worker.js no longer has the expected cloudflare:workers import');
  const out = join(mkdtempSync(join(tmpdir(), 'swellrider-hub-')), 'worker.mjs');
  writeFileSync(out, src.replace(line, 'class DurableObject{constructor(ctx,env){this.ctx=ctx;this.env=env}}'));
  return import(pathToFileURL(out).href);
}

// Cloudflare's Response allows status 101 with a webSocket; Node's doesn't. Use this one while calling the worker.
export class CfResponse {
  constructor(body, init = {}) { this.status = init.status ?? 200; this.body = body; this.webSocket = init.webSocket; }
}
export function withCfResponse(fn) {
  const R = globalThis.Response; globalThis.Response = CfResponse;
  try { return fn(); } finally { globalThis.Response = R; }
}
// a stand-in for a Durable Object's ctx.storage.sql, on Node's built-in SQLite (in memory)
export async function mockSqlStorage() {
  const {DatabaseSync} = await import('node:sqlite');
  const db = new DatabaseSync(':memory:');
  return {
    exec(query, ...params) {
      const st = db.prepare(query);
      const rows = /^\s*SELECT/i.test(query) ? st.all(...params) : (st.run(...params), []);
      return {toArray: () => rows, one: () => { if (rows.length !== 1) throw new Error('expected one row'); return rows[0]; }};
    },
  };
}
globalThis.WebSocketRequestResponsePair ??= class { constructor(a, b) { this.request = a; this.response = b; } };
