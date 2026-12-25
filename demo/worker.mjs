import './shims/globals.mjs';
import { PGlite } from '@electric-sql/pglite';
import { useDatabase } from './shims/pg.mjs';
import app from '../backend/src/app.js';

const say = (message, move) => self.postMessage(message, move || []);
async function get(name) {
  const response = await fetch(new URL(name, self.name || self.location.href));
  if (!response.ok) throw new Error(`${name} did not load (${response.status})`);
  const reader = response.body.getReader();
  const parts = []; let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value); size += value.length;
    say({ loaded: value.length });
  }
  return new Blob(parts, { type: 'application/x-gzip' });
}
let queue = (async () => {
  const [wasm, initdb, share, data] = await Promise.all([get('postgres.bin'), get('initdb.bin'), get('share.bin'), get('demo.bin')]);
  say({ starting: true });
  // Everything is stored gzipped. Postgres unpacks the last file itself.
  const open = (packed) => new Response(packed.stream().pipeThrough(new DecompressionStream('gzip')));
  const [pgliteWasmModule, initdbWasmModule] = await Promise.all([wasm, initdb].map(async (b) => WebAssembly.compile(await open(b).arrayBuffer())));
  const db = new PGlite({ pgliteWasmModule, initdbWasmModule, fsBundle: await open(share).blob(), loadDataDir: data });
  await useDatabase(db);
  say({ ready: true });
})();
queue.catch((error) => say({ failed: error.message }));
self.onmessage = ({ data: { id, request } }) => {
  queue = queue.then(async () => {
    const answer = await app.answer(request);
    const body = answer.body.buffer.slice(answer.body.byteOffset, answer.body.byteOffset + answer.body.byteLength);
    say({ id, status: answer.status, headers: answer.headers, body }, [body]);
  }).catch((error) => say({ id, status: 500, headers: { 'content-type': 'application/json' }, body: new TextEncoder().encode(JSON.stringify({ message: error.message })).buffer }));
};
