// Talks to the Android app when the screens are open inside it. In a browser every call falls back to normal behaviour.
const native = typeof window !== 'undefined' && typeof window.CoalApp?.postMessage === 'function' ? window.CoalApp : null;
export const inApp = Boolean(native);
const tell = (message) => native?.postMessage(JSON.stringify(message));

/** Lets the app look for new trips and alerts while it is closed. An empty token stops that. */
export const shareSession = (token, language) => tell({ type: 'session', token: token || '', language });
/** The app reminds the driver if updates are still waiting when the signal is back. */
export const sharePending = (count) => tell({ type: 'pending', count });

export async function saveFile(blob, name) {
  if (native) {
    const data = await new Promise((done, fail) => { const r = new FileReader(); r.onload = () => done(r.result.slice(r.result.indexOf(',') + 1)); r.onerror = () => fail(new Error('The file could not be read')); r.readAsDataURL(blob); });
    tell({ type: 'file', name, mime: blob.type.split(';')[0] || 'application/octet-stream', data });
    return;
  }
  const url = URL.createObjectURL(blob);
  const link = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
/** Browsers offer their clipboard only on https. On the office network the older way still works. */
export async function copyText(text) {
  if (navigator.clipboard) { await navigator.clipboard.writeText(text); return; }
  const box = Object.assign(document.createElement('textarea'), { value: text });
  document.body.append(box);
  box.select();
  const done = document.execCommand('copy');
  box.remove();
  if (!done) throw new Error('Copying is not allowed here');
}
export const printPage = () => (native ? tell({ type: 'print', name: document.title }) : window.print());

/** The phone's back button closes an open window first. Returns true when it did. */
if (native) {
  window.coalBack = () => {
    const open = [...document.querySelectorAll('dialog[open]')].pop();
    if (open) { open.dispatchEvent(new Event('cancel', { cancelable: true })); return true; }
    const side = document.querySelector('.side.open button[aria-label]');
    if (side) { side.click(); return true; }
    return false;
  };
}
