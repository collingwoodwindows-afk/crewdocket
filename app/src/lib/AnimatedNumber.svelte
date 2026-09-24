<script>
  // Smoothly counts toward a target. Uses requestAnimationFrame so it
  // works even when the page is offscreen (browsers throttle correctly).
  //
  // Reactivity gotcha (fixed): an earlier version read `displayed` inside
  // the $effect AND wrote `displayed` from the RAF callback. Svelte 5
  // tracked the read as a dep, the write re-triggered the effect on every
  // frame, and we'd eventually hit `effect_update_depth_exceeded`. Now
  // `from` is captured into a regular variable on each value change so the
  // RAF loop never touches a reactive read.

  import { untrack } from 'svelte';

  let { value = 0, format = (n) => String(Math.round(n)), duration = 380 } = $props();

  let displayed = $state(0);
  let firstRun = true;
  let raf = null;

  // A number counting itself up is motion, and motion is exactly what
  // prefers-reduced-motion asks us not to do. Every money hero in this app
  // (Dashboard, MyPay, Crew, Contractors, Admin) runs through here, so
  // ignoring the setting meant the setting did nothing where it mattered
  // most. Read it synchronously so the very first change is already still,
  // and keep listening — the OS toggle can flip mid-session.
  let reduceMotion = $state(
    typeof window !== 'undefined' && window.matchMedia
      ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
      : false
  );
  $effect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = (e) => { reduceMotion = e.matches; };
    try { mq.addEventListener('change', onChange); } catch (_) {}
    return () => { try { mq.removeEventListener('change', onChange); } catch (_) {} };
  });

  $effect(() => {
    const target = Number(value) || 0;
    // First paint is a snap, always. A hero that counts up every time the
    // page mounts is noise, not delight.
    if (firstRun) {
      displayed = target;
      firstRun = false;
      return;
    }
    if (untrack(() => reduceMotion)) {
      cancelAnimationFrame(raf);
      displayed = target;
      return;
    }
    const start = performance.now();
    // Read `displayed` WITHOUT tracking it as a dep — otherwise the RAF
    // writes below would loop the effect.
    const from = untrack(() => displayed);
    cancelAnimationFrame(raf);
    function step(t) {
      const elapsed = t - start;
      const p = Math.min(1, elapsed / duration);
      const eased = 1 - Math.pow(1 - p, 3);
      displayed = from + (target - from) * eased;
      if (p < 1) raf = requestAnimationFrame(step);
      else displayed = target;
    }
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  });
</script>

<span class="an">{format(displayed)}</span>

<style>
  /* Tabular figures are not cosmetic here — mid-count the digits change
     every frame, and proportional glyphs make the whole hero shimmy
     sideways while it settles. Locking the advance width means only the
     digits move. Callers that already set tabular-nums are unaffected. */
  .an {
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
  }
</style>
