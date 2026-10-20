// Tiny reusable Svelte actions shared across the app.

/**
 * Focus the node once it mounts. Drop-in replacement for the `autofocus`
 * attribute — avoids the a11y_autofocus lint and focuses on the next frame
 * so it lands reliably inside modals / bottom-sheets that animate in.
 * Usage: <input use:autofocus />  ·  <input use:autofocus={isNew} /> (false skips)
 */
export function autofocus(node, on = true) {
  if (on === false) return {};
  const id = requestAnimationFrame(() => {
    try { node.focus({ preventScroll: true }); } catch (_) { node?.focus?.(); }
  });
  return { destroy() { cancelAnimationFrame(id); } };
}
