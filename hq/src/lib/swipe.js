// Swipe a card right to approve, left to skip. A drag shows what it will do;
// letting go past a third of the card's width does it. Vertical scrolling is untouched.
export function swipe(node, opts) {
  let o = opts, x0 = 0, y0 = 0, dx = 0, id = null, horizontal = null, w = 1;
  const busy = (t) => t.closest('textarea, input, select, button, a, summary, details[open] .thread');
  const set = (v, anim) => {
    node.style.transition = anim ? 'transform .22s cubic-bezier(.2,.8,.2,1)' : 'none';
    node.style.transform = v ? `translateX(${v}px) rotate(${v / 60}deg)` : '';
    o.onmove?.(v / w);
  };
  function down(e) {
    if (!o.enabled || e.button > 0 || busy(e.target)) return;
    id = e.pointerId; x0 = e.clientX; y0 = e.clientY; dx = 0; horizontal = null; w = node.offsetWidth || 1;
  }
  function move(e) {
    if (e.pointerId !== id) return;
    const ddx = e.clientX - x0, ddy = e.clientY - y0;
    if (horizontal === null && (Math.abs(ddx) > 8 || Math.abs(ddy) > 8)) {
      horizontal = Math.abs(ddx) > Math.abs(ddy) * 1.3;
      if (horizontal) node.setPointerCapture?.(id); else { id = null; return; }
    }
    if (!horizontal) return;
    e.preventDefault();
    dx = ddx; set(dx, false);
  }
  function up(e) {
    if (e.pointerId !== id) return;
    id = null;
    if (!horizontal) return;
    const done = Math.abs(dx) > w / 3;
    if (done && dx > 0) { set(w * 1.2, true); navigator.vibrate?.(10); setTimeout(() => o.onright?.(), 160); }
    else if (done && dx < 0) { set(-w * 1.2, true); navigator.vibrate?.(10); setTimeout(() => o.onleft?.(), 160); }
    else set(0, true);
  }
  node.addEventListener('pointerdown', down);
  node.addEventListener('pointermove', move, { passive: false });
  node.addEventListener('pointerup', up);
  node.addEventListener('pointercancel', up);
  node.style.touchAction = 'pan-y';
  return {
    update(n) { const back = n.enabled && !o.enabled; o = n; if (back) set(0, true); },   // a failed send brings the card back
    destroy() { node.removeEventListener('pointerdown', down); node.removeEventListener('pointermove', move); node.removeEventListener('pointerup', up); node.removeEventListener('pointercancel', up); }
  };
}
