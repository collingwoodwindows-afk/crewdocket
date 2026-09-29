// Is the getting-started guide open on screen right now?
//
// Onboarding.svelte writes it; pages read it so a day-one empty state doesn't
// repeat, under the open guide, the same steps the guide is showing (the
// dashboard used to show the guide, its own three steps behind it, and a
// "Show me around" button for the guide that was already open).
export const guide = $state({ open: false });
