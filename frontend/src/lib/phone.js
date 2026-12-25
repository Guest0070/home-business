// Talks to the Android app when the screens are open inside it. In a browser every call falls back to normal behaviour.
const native = typeof window !== 'undefined' && typeof window.CoalApp?.postMessage === 'function' ? window.CoalApp : null;
export const inApp = Boolean(native);
const tell = (message) => native?.postMessage(JSON.stringify(message));

/** Lets the app look for new trips and alerts while it is closed. An empty token stops that. */
export const shareSession = (token, language) => tell({ type: 'session', token: token || '', language });
/** The app reminds the driver if updates are still waiting when the signal is back. */
export const sharePending = (count) => tell({ type: 'pending', count });

const base64 = (blob) => new Promise((done, fail) => { const r = new FileReader(); r.onload = () => done(r.result.slice(r.result.indexOf(',') + 1)); r.onerror = () => fail(new Error('The file could not be read')); r.readAsDataURL(blob); });
const mimeOf = (blob) => blob.type.split(';')[0] || 'application/octet-stream';
export async function saveFile(blob, name) {
  if (native) {
    tell({ type: 'file', name, mime: mimeOf(blob), data: await base64(blob) });
    return;
  }
  const url = URL.createObjectURL(blob);
  const link = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
// Older installed apps do not know the share message, and say nothing about it. New ones name it in their user agent.
const appShares = inApp && /CoalTMS\/\S+ share/.test(navigator.userAgent);
const onPhone = typeof window !== 'undefined' && (inApp || window.matchMedia?.('(pointer: coarse)').matches);
/** The share sheet hands over the whole file at once, and the app runs out of memory on a very big one. */
export const tooBigForApp = (bytes) => inApp && bytes > 25e6;
/** What Send can do on this device: 'app' and 'sheet' open the phone's share sheet, 'open' saves the file and opens it, 'web' saves it and opens WhatsApp. */
export function shareWay(file) {
  if (inApp) return appShares ? 'app' : 'open';
  try { if (onPhone && navigator.canShare?.({ files: [file] })) return 'sheet'; } catch { /* a browser without file sharing */ }
  return 'web';
}
const forWhatsApp = (phone) => String(phone || '').replace(/\D/g, '').replace(/^0+(?=\d{10}$)/, '').replace(/^(\d{10})$/, '91$1');
export const whatsAppLink = (phone, text) => (onPhone ? `https://wa.me/${forWhatsApp(phone)}?text=${encodeURIComponent(text)}` : `https://web.whatsapp.com/send?${forWhatsApp(phone) ? `phone=${forWhatsApp(phone)}&` : ''}text=${encodeURIComponent(text)}`);
/**
 * Must be called straight from a tap with the file already loaded, or the browser refuses to share.
 * Returns true when the phone says it was handed over, null when only the person can know, false when it was called off.
 */
export async function sendFile(file, { phone, text }) {
  const way = shareWay(file);
  if (way === 'sheet') {
    try { await navigator.share({ files: [file], text }); return true; } catch (error) {
      if (error.name === 'AbortError') return false;
      throw new Error('The phone did not open its share list. Tap Send again.');
    }
  }
  if (way === 'app') tell({ type: 'share', name: file.name, mime: mimeOf(file), text, data: await base64(file) });
  else {
    const saved = saveFile(file, file.name);
    if (way === 'web') window.open(whatsAppLink(phone, text), '_blank', 'noopener');
    await saved;
  }
  return null;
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
