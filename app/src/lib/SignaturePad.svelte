<script>
  // A finger-or-mouse signature box. Smooth strokes (midpoint curves), sharp
  // on any screen (devicePixelRatio), transparent background so it reads on
  // any page. `toBlob()` returns a trimmed PNG; `empty` says whether anything
  // that counts as a signature has been drawn.
  let { empty = $bindable(true), label = 'Sign here' } = $props();

  let canvas = $state(null);
  let ctx = null;
  let drawing = false;
  let points = [];
  let inked = 0;   // how much has been drawn, in CSS pixels of stroke

  $effect(() => {
    if (!canvas) return;
    const fit = () => {
      const r = canvas.getBoundingClientRect();
      const dpr = Math.max(1, Math.min(3, window.devicePixelRatio || 1));
      canvas.width = Math.round(r.width * dpr);
      canvas.height = Math.round(r.height * dpr);
      ctx = canvas.getContext('2d');
      ctx.scale(dpr, dpr);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.strokeStyle = '#111827';
      ctx.lineWidth = 2.6;
      clear();
    };
    fit();
  });

  export function clear() {
    if (!ctx || !canvas) return;
    ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, canvas.width, canvas.height); ctx.restore();
    inked = 0; empty = true;
  }

  function pos(e) {
    const r = canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }
  function down(e) {
    if (!ctx) return;
    e.preventDefault();
    canvas.setPointerCapture?.(e.pointerId);
    drawing = true;
    points = [pos(e)];
    ctx.beginPath();
    ctx.arc(points[0].x, points[0].y, 1.2, 0, Math.PI * 2);
    ctx.fillStyle = '#111827';
    ctx.fill();
  }
  function move(e) {
    if (!drawing || !ctx) return;
    e.preventDefault();
    const p = pos(e);
    const last = points[points.length - 1];
    const d = Math.hypot(p.x - last.x, p.y - last.y);
    if (d < 1) return;
    points.push(p);
    inked += d;
    if (points.length >= 3) {
      const [a, b, c] = points.slice(-3);
      ctx.beginPath();
      ctx.moveTo((a.x + b.x) / 2, (a.y + b.y) / 2);
      ctx.quadraticCurveTo(b.x, b.y, (b.x + c.x) / 2, (b.y + c.y) / 2);
      ctx.stroke();
    }
    if (inked > 60) empty = false;
  }
  function up() { drawing = false; points = []; }

  /** The signature as a PNG, trimmed to what was drawn (plus a margin). */
  export function toBlob() {
    return new Promise((resolve) => {
      const w = canvas.width, h = canvas.height;
      const data = ctx.getImageData(0, 0, w, h).data;
      let x0 = w, y0 = h, x1 = 0, y1 = 0;
      for (let y = 0; y < h; y += 2) for (let x = 0; x < w; x += 2) {
        if (data[(y * w + x) * 4 + 3] > 0) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
      }
      if (x1 <= x0 || y1 <= y0) { resolve(null); return; }
      const m = 12;
      x0 = Math.max(0, x0 - m); y0 = Math.max(0, y0 - m); x1 = Math.min(w, x1 + m); y1 = Math.min(h, y1 + m);
      const out = document.createElement('canvas');
      const scale = Math.min(1, 900 / (x1 - x0));
      out.width = Math.round((x1 - x0) * scale); out.height = Math.round((y1 - y0) * scale);
      out.getContext('2d').drawImage(canvas, x0, y0, x1 - x0, y1 - y0, 0, 0, out.width, out.height);
      out.toBlob((b) => resolve(b), 'image/png');
    });
  }
</script>

<div class="sp">
  <canvas
    bind:this={canvas}
    class="sp-canvas"
    aria-label={label}
    role="img"
    onpointerdown={down}
    onpointermove={move}
    onpointerup={up}
    onpointercancel={up}
    onpointerleave={up}
  ></canvas>
  <span class="sp-line" aria-hidden="true"></span>
  {#if empty}<span class="sp-hint" aria-hidden="true">{label}</span>{/if}
</div>

<style>
  .sp { position: relative; width: 100%; height: 190px; border-radius: var(--r-lg); background: #fff; border: 1px solid rgba(15, 23, 42, 0.072); overflow: hidden; touch-action: none; }
  .sp-canvas { position: absolute; inset: 0; width: 100%; height: 100%; cursor: crosshair; touch-action: none; }
  .sp-line { position: absolute; left: 20px; right: 20px; bottom: 44px; border-bottom: 1.5px dashed rgba(17, 24, 39, 0.25); pointer-events: none; }
  .sp-hint { position: absolute; left: 22px; bottom: 50px; font-size: 14px; color: rgba(17, 24, 39, 0.4); pointer-events: none; }
</style>
