import { useEffect, useLayoutEffect, useRef, useState } from 'react';

/** People who switched animations off on their phone or computer get none here either. */
export const still = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** A tipper seen from the side, in the yellow of a commercial plate. Its wheels turn when `rolling`. */
export function Lorry({ rolling, className = '' }) {
  return (
    <svg className={`lorry${rolling ? ' rolling' : ''} ${className}`} viewBox="0 0 64 34" aria-hidden="true">
      <g className="lorry-body"><path d="M12 6q4-5 8-2t8-1 7 3z" fill="#22292a" /><path d="M3 6h37l-3 18H8z" fill="#c9d0cc" stroke="#111" strokeWidth="1.5" strokeLinejoin="round" /><path d="M13 7l1.500 16M22 7l.500 16M31 7l-.500 16" stroke="#111" strokeWidth="1" opacity=".45" /><path d="M42 9h11l7 8v8H42z" fill="#f7c600" stroke="#111" strokeWidth="1.500" strokeLinejoin="round" /><path d="M46 12h6l4 5H46z" fill="#dff0f7" stroke="#111" /><path d="M5 25h55" stroke="#111" strokeWidth="2.500" /></g>
      {[13, 24, 51].map((x) => <g key={x} className="wheel" style={{ transformOrigin: `${x}px 28px` }}><circle cx={x} cy="28" r="5" fill="#111" /><circle cx={x} cy="28" r="2.200" fill="#c9d0cc" /><path d={`M${x} 24v8M${x - 4} 28h8`} stroke="#8a938f" strokeWidth=".9" /></g>)}
    </svg>
  );
}

const last = new Map();
/** A figure that rolls to its new value, from what this person saw last. Children is the finished text, such as ₹4.2 L. */
export function Count({ id, children }) {
  const ref = useRef(null);
  const text = String(children);
  useLayoutEffect(() => {
    const node = ref.current.firstChild;
    const parts = text.match(/^(.*?)([\d,]+(?:\.\d+)?)(.*)$/s);
    const before = last.get(id);
    last.set(id, text);
    if (!node || !parts || before === text || document.hidden || still()) return undefined;
    const [, head, digits, tail] = parts;
    const to = Number(digits.replaceAll(',', ''));
    const old = before?.match(/^(.*?)([\d,]+(?:\.\d+)?)(.*)$/s);
    const from = old && old[1] === head && old[3] === tail ? Number(old[2].replaceAll(',', '')) : 0;
    const places = digits.split('.')[1]?.length || 0;
    const show = (v) => { node.nodeValue = head + v.toLocaleString('en-IN', { minimumFractionDigits: places, maximumFractionDigits: places }) + tail; };
    const begun = performance.now();
    let frame;
    let done = false;
    const finish = () => { done = true; cancelAnimationFrame(frame); node.nodeValue = text; };
    const tick = (now) => { const p = Math.min(1, Math.max(0, now - begun) / 650); if (p === 1) finish(); else { show(from + (to - from) * (1 - (1 - p) ** 4)); frame = requestAnimationFrame(tick); } };
    show(from);
    frame = requestAnimationFrame(tick);
    const sure = setTimeout(finish, 900); // frames stop in a hidden tab; the figure must never stay half way
    // React has already written the next text by now, so only the clockwork is stopped here.
    return () => { clearTimeout(sure); cancelAnimationFrame(frame); if (!done) { if (before) last.set(id, before); else last.delete(id); } };
  }, [id, text]);
  return <span ref={ref} className="count">{text}</span>;
}

/** Slides one marker to the chosen item of a menu or a row of tabs. The marker itself is drawn in CSS from --x --y --w --h. */
export function useMarker(selector, dep) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    const box = ref.current;
    if (!box) return undefined;
    const place = () => {
      const item = box.querySelector(selector);
      if (!item || !item.offsetWidth) { delete box.dataset.marked; return; }
      for (const [k, v] of [['x', item.offsetLeft], ['y', item.offsetTop], ['w', item.offsetWidth], ['h', item.offsetHeight]]) box.style.setProperty(`--${k}`, `${v}px`);
      if (!box.dataset.marked) { box.dataset.marked = 'new'; box.getBoundingClientRect(); requestAnimationFrame(() => { if (box.dataset.marked) box.dataset.marked = 'yes'; }); }
    };
    place();
    const watch = new ResizeObserver(place);
    watch.observe(box);
    return () => watch.disconnect();
  }, [selector, dep]);
  return ref;
}

/** Things with data-glide move from where they were to where they are now, such as a truck going from loading to the road. */
export function useGlide(dep) {
  const ref = useRef(null);
  const places = useRef(new Map());
  useEffect(() => { const forget = () => places.current.clear(); window.addEventListener('resize', forget); return () => window.removeEventListener('resize', forget); }, []);
  useLayoutEffect(() => {
    if (!ref.current) { places.current.clear(); return; }
    const home = ref.current.getBoundingClientRect();
    const now = new Map();
    for (const node of ref.current.querySelectorAll('[data-glide]')) {
      const box = node.getBoundingClientRect();
      const at = { x: box.left - home.left, y: box.top - home.top };
      const was = places.current.get(node.dataset.glide);
      now.set(node.dataset.glide, at);
      if (was && (Math.abs(was.x - at.x) > 2 || Math.abs(was.y - at.y) > 2) && !still()) node.animate([{ transform: `translate(${was.x - at.x}px, ${was.y - at.y}px)` }, { transform: 'none' }], { duration: 650, easing: 'cubic-bezier(.3, .9, .3, 1)' });
    }
    places.current = now;
  }, [dep]);
  return ref;
}

const stood = new Map();
/** The trip's stages as a road. The truck drives from the stage where this person last saw it to where it is now. */
export function TripRoad({ id, stage, stages, halted, children }) {
  const spot = stage + (stages[stage] === 'in_transit' ? 0.45 : 0);
  const [at, setAt] = useState(() => (still() ? spot : stood.get(id) ?? 0));
  const [driving, setDriving] = useState(false);
  useEffect(() => {
    stood.set(id, spot);
    if (at === spot) return undefined;
    const go = setTimeout(() => { setDriving(true); setAt(spot); }, 60);
    return () => clearTimeout(go);
  }, [id, spot, at]);
  useEffect(() => { if (!driving) return undefined; const stop = setTimeout(() => setDriving(false), 1300); return () => clearTimeout(stop); }, [driving, at]);
  const moving = stages[stage] === 'in_transit' && !halted;
  return <div className="road" style={{ '--at': (at + 0.5) / stages.length }}>{children}<Lorry rolling={driving || moving} className={halted ? 'halted' : ''} /></div>;
}

/** Light and dark spread out from the button that was pressed. */
export function changeTheme(event, apply) {
  if (!document.startViewTransition || still()) { apply(); return; }
  const box = event.currentTarget.getBoundingClientRect();
  const x = box.left + box.width / 2; const y = box.top + box.height / 2;
  const change = document.startViewTransition(apply);
  change.ready.then(() => document.documentElement.animate({ clipPath: [`circle(0 at ${x}px ${y}px)`, `circle(${Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y))}px at ${x}px ${y}px)`] }, { duration: 420, easing: 'ease-in-out', pseudoElement: '::view-transition-new(root)' })).catch(() => {});
}
export const Tick = () => <svg className="tick" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M4 12.500l5.500 5.500L20 7" pathLength="1" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" /></svg>;
