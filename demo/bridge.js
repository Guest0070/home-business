// Sends the app's requests to the server in the worker instead of the network.
const total = __DEMO_BYTES__;
const waiting = new Map();
let next = 1; let loaded = 0; let watch = () => {}; let worker; let note = () => {};
export const watchLoading = (fn) => { watch = fn; };
export const onNote = (fn) => { note = fn; };
export const whenReady = new Promise((ready, failed) => {
  const show = (more) => watch({ share: Math.min(1, loaded / total), megabytes: (loaded / 1e6).toFixed(1), total: (total / 1e6).toFixed(1), ...more });
  const hear = ({ data }) => {
    alive = true;
    if (data.loaded) { loaded += data.loaded; show(); } else if (data.starting) show({ share: 1, starting: true });
    else if (data.ready) ready();
    else if (data.failed) { show({ failed: data.failed }); failed(new Error(data.failed)); } else { waiting.get(data.id)?.(data); waiting.delete(data.id); }
  };
  const script = new URL('./worker.js', document.baseURI).href;
  let alive = false;
  const begin = (address, onFail) => {
    // The name tells the worker where its files are, even when it starts from a copy.
    worker = new Worker(address, { name: new URL('./', document.baseURI).href });
    worker.onmessage = hear;
    worker.onerror = (event) => { if (!alive) onFail(event); };
  };
  const giveUp = (event) => { const why = event?.message || 'the background worker was blocked'; show({ failed: why }); failed(new Error(why)); };
  // Some hosts only allow a worker made from the page's own text.
  const fromCopy = async () => { try { begin(URL.createObjectURL(await (await fetch(script)).blob()), giveUp); } catch (error) { giveUp(error); } };
  try { begin(script, fromCopy); } catch { fromCopy(); }
});

const network = window.fetch.bind(window);
window.fetch = async (address, options = {}) => {
  const url = String(address?.url || address);
  if (!url.startsWith('https://demo.invalid/')) return network(address, options);
  const request = { method: options.method || 'GET', url: url.slice('https://demo.invalid'.length), headers: Object.fromEntries(Object.entries(options.headers || {}).map(([k, v]) => [k.toLowerCase(), v])) };
  if (options.body instanceof FormData) {
    request.body = {};
    for (const [key, value] of options.body.entries()) {
      if (value instanceof File) request.file = { name: value.name, type: value.type, data: await value.arrayBuffer() }; else request.body[key] = value;
    }
  } else if (options.body) request.body = JSON.parse(options.body);
  const answer = await new Promise((done) => { waiting.set(next, done); worker.postMessage({ id: next, request }); next += 1; });
  return new Response(answer.body, { status: answer.status, headers: answer.headers });
};

// Files and printing use the same door as the Android app.
window.CoalApp = {
  async postMessage(text) {
    const message = JSON.parse(text);
    if (message.type === 'print' && !window.claude) { window.print(); return; }
    if (message.type === 'print') note('Printing and saving as PDF work in the installed app. A demo page is not allowed to print.');
    if (message.type !== 'file') return;
    const data = new Blob([Uint8Array.from(atob(message.data), (c) => c.charCodeAt(0))], { type: message.mime });
    if (!window.claude) { // an ordinary website may save files the usual way
      const link = Object.assign(document.createElement('a'), { href: URL.createObjectURL(data), download: message.name });
      document.body.append(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(link.href), 10000);
      return;
    }
    try {
      const downloads = await window.claude?.use?.('downloads');
      if (!downloads) throw new Error('unavailable');
      await downloads.save({ filename: message.name, data });
    } catch { note(`${message.name} is ready, but this page may not save files here. It works in the installed app.`); }
  }
};
