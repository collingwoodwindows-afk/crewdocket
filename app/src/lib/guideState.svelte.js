// Is the getting-started guide open on screen right now?
//
// Onboarding.svelte writes it; pages read it so a day-one empty state doesn't
// repeat, under the open guide, the same steps the guide is showing (the
// dashboard used to show the guide, its own three steps behind it, and a
// "Show me around" button for the guide that was already open).
//
// `hush` — a page with its own floating bar up (unsaved edits and a Save
// button) asks the folded guide pill to step aside, so two floating layers
// never stack over the thing being edited. One prompt at a time.
//
// `present` — the guide is on screen at all, open or folded into its pill. A
// page's own day-one steps and its "Show me around" button stand down for
// either: the pill is one tap from the same list.
//
// `next` — the guide's next open step ({ id, label, line, act }), so a page's
// own "start here" points at the same thing the guide does instead of a
// second, different first step.
export const guide = $state({ open: false, present: false, hush: false, next: null });
