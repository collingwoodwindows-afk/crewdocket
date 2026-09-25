// The two ways in without an account.
//
//   #/signup  an owner starts a business   (Signup.svelte → functions createOrg)
//   #/join    a crew member uses a code     (Join.svelte → functions redeemInvite)
//
// Both are always on. The server side has its own switch for signup
// (functions/.env SIGNUP_OPEN), which is the one that actually protects the
// endpoint.

export const SELF_SERVE_SIGNUP = true;
export const CREW_INVITE_JOIN = true;

/**
 * The pre-auth route for a path, or null for the ordinary sign-in screen.
 * @param {string} pathname  e.g. '/signup'
 * @param {{signup?: boolean, join?: boolean}} flags
 * @returns {'/signup'|'/join'|null}
 */
export function preAuthDoorFor(pathname, flags = {}) {
  const p = String(pathname || '');
  if (flags.signup && p === '/signup') return '/signup';
  if (flags.join && p === '/join') return '/join';
  return null;
}

/** `preAuthDoorFor` with this build's flags. */
export function preAuthDoor(pathname) {
  return preAuthDoorFor(pathname, { signup: SELF_SERVE_SIGNUP, join: CREW_INVITE_JOIN });
}
