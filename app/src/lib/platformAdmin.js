// Who sees the door to #/platform (the CrewDocket team's console). The real
// gate is the platformOverview callable, which checks the same uids on the
// server (PLATFORM_ADMIN_UIDS in functions/.env.crewdocket); this list only
// decides whether the link is drawn. Uids are not secrets.
const PLATFORM_ADMIN_UIDS = new Set(['CEzly71MbMdjwM1TvPKtroDbr2D2', 'zsgVzhOiyBOKnXK9YR72HHxP7dn2']);

export const isPlatformAdmin = (uid) => typeof uid === 'string' && PLATFORM_ADMIN_UIDS.has(uid);
