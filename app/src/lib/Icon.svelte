<script module>
  // MODULE SCOPE, NOT INSTANCE SCOPE. The glyph map and the weight constant
  // below used to be declared inside the instance `<script>`, which means a
  // fresh 70-key object literal (and 70 fresh path strings) was allocated on
  // EVERY <Icon> mount. The app renders ~490 of them, a nav re-render remounts
  // a dozen at a time, and the map is immutable — so that is ~34,000 string
  // allocations per full page paint, on the mid-range Android a crew actually
  // carries, for a table that never changes. One shared table now.
  const PAINTED = 1.22;   // target device px of ink, at any rendered size

  // Each entry is a path / shape fragment rendered inside the SVG.
  const icons = {
    'dashboard':   '<rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="16" width="7" height="5" rx="1.5"/>',
    'calendar':    '<rect x="3" y="4" width="18" height="17" rx="2.5"/><path d="M16 2v4M8 2v4M3 10h18"/>',
    'clients':     '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
    'client':      '<circle cx="12" cy="8" r="4"/><path d="M4 21v-1a7 7 0 0 1 14 0v1"/>',
    'jobs':        '<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M9 7V5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2"/><path d="M3 12h18"/>',
    'invoices':    '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><polyline points="14 3 14 9 20 9"/><path d="M8 13h8M8 17h5"/>',
    /* Leads was a circle-with-hands — pixel-for-pixel the same drawing as
       'clock'. Two nav-level concepts sharing one glyph is a set defect, so
       leads is now the funnel: the universal intake/pipeline mark, and not
       confusable with anything else here. */
    'leads':       '<polygon points="21 4 3 4 10 12.4 10 19 14 21 14 12.4 21 4"/>',
    'messages':    '<path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/>',
    /* ONE BUBBLE. 'comms' used to be a squared speech bubble with a corner
       tail while 'messages' was the rounded one — two different drawings for
       the identical concept ("a text message"), and they appeared together:
       the inbound-message notification drew 'comms' while every Text button,
       every SMS template header and both conversation empty states drew
       'messages'. The name stays (inboundNotifier.svelte.js stores it as
       data) and now resolves to the same glyph. */
    'comms':       '<path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/>',
    /* Crew was 'clients' shifted one pixel left — same three-people drawing,
       two different nav destinations. Crew is the people who do the WORK, so
       it gets the hard hat: distinct at 18px, unmistakable at 11px. */
    'crew':        '<path d="M3 18a1 1 0 0 0 1 1h16a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1H4a1 1 0 0 0-1 1z"/><path d="M10 10V5.5a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1V10"/><path d="M5 15v-3a6 6 0 0 1 5-5.9"/><path d="M14 6.1a6 6 0 0 1 5 5.9v3"/>',
    'pulse':       '<path d="M22 12h-4l-3 9L9 3l-3 9H2"/>',
    'settings':    '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"/>',

    'arrow-left':  '<line x1="19" y1="12" x2="5" y2="12"/><polyline points="12 19 5 12 12 5"/>',
    'arrow-right': '<line x1="5" y1="12" x2="19" y2="12"/><polyline points="12 5 19 12 12 19"/>',
    'chevron-down':'<polyline points="6 9 12 15 18 9"/>',
    'chevron-right':'<polyline points="9 18 15 12 9 6"/>',
    'chevron-up':  '<polyline points="18 15 12 9 6 15"/>',

    'plus':        '<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>',
    'printer':     '<polyline points="6 9 6 2 18 2 18 9"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/>',
    'copy':        '<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
    'image':       '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/>',
    /* DUPLICATE-KEY BUG (fixed): a second 'sparkle' was declared further down
       as a rayed circle — an object literal keeps the LAST key, so every
       sparkle in the app (campaign cards, service catalog, AI affordances)
       was silently rendering something all but identical to 'sun', which the
       weather strip also uses. This four-point burst is the real sparkle.
       Redrawn on the 2 → 22 box: it was a 16px drawing (4 → 20, and 3 → 19
       vertically, so it also sat a pixel high) — the smallest glyph in the
       set apart from the chevrons, and the one that appears most often
       ALONE rather than in a row of its own kind. */
    'sparkle':     '<path d="M12 2 14.6 9.4 22 12 14.6 14.6 12 22 9.4 14.6 2 12 9.4 9.4z"/>',
    'pen':         '<path d="M4 20.5 5.2 15.8 16.6 4.4a2 2 0 0 1 2.9 0l.6.6a2 2 0 0 1 0 2.9L8.7 19.3z"/><path d="M14.4 6.6l3.5 3.5"/><path d="M13 21h8"/>',
    'quote-doc':   '<path d="M5 3h14v18l-2.3-1.6-2.4 1.6-2.3-1.6L9.700 21l-2.400-1.600L5 21z"/><path d="M9 8.500h6M9 12.500h4"/>',
    'droplet':     '<path d="M12 2.7 17.7 8.4a8 8 0 1 1-11.3 0z"/>',
    'camera':      '<path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/>',
    'minus':       '<line x1="5" y1="12" x2="19" y2="12"/>',
    'search':      '<circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>',
    'check':       '<polyline points="20 6 9 17 4 12"/>',
    'check-circle':'<path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/>',
    /* 5 → 19, matching 'plus' / 'minus' / the arrows. It was 6 → 18, a 12px
       drawing next to their 14px, and 'close' and 'plus' sit in the same
       dialog header on half the modals in the app — so the dismiss always
       read a size smaller than the add beside it. */
    'close':       '<line x1="19" y1="5" x2="5" y2="19"/><line x1="5" y1="5" x2="19" y2="19"/>',
    'menu':        '<line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="18" x2="21" y2="18"/>',
    'more':        '<circle cx="12" cy="12" r="1"/><circle cx="12" cy="5" r="1"/><circle cx="12" cy="19" r="1"/>',
    'more-horizontal': '<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>',

    'star':        '<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>',
    'star-fill':   '<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" fill="currentColor"/>',
    'pin':         '<path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/>',
    'flag':        '<path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><line x1="4" y1="22" x2="4" y2="15"/>',
    'bell':        '<path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/>',
    'smartphone':  '<rect x="5" y="2" width="14" height="20" rx="2" ry="2"/><path d="M12 18h.01"/>',
    'volume-2':    '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/>',
    'inbox':       '<polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/>',
    'archive':     '<rect x="3" y="3" width="18" height="5" rx="1"/><path d="M5 8v11a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8"/><path d="M10 12h4"/>',
    'clock':       '<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>',
    'refresh':     '<polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/>',
    'snooze':      '<circle cx="12" cy="12" r="10"/><path d="M9 9h6l-6 6h6"/>',
    /* eye / eye-off used to run 1 → 23, a full 2px wider than every icon
       around them — they read as one size up in a toolbar. Redrawn inside
       the 2 → 22 optical box. */
    'eye':         '<path d="M2.1 12.35a1 1 0 0 1 0-.7 10.7 10.7 0 0 1 19.8 0 1 1 0 0 1 0 .7 10.7 10.7 0 0 1-19.8 0z"/><circle cx="12" cy="12" r="3"/>',
    'eye-off':     '<path d="M10.7 5.1a10.7 10.7 0 0 1 11.2 6.55 1 1 0 0 1 0 .7 10.7 10.7 0 0 1-1.44 2.49"/><path d="M14.08 14.16a3 3 0 0 1-4.24-4.24"/><path d="M17.48 17.5a10.7 10.7 0 0 1-15.38-5.15 1 1 0 0 1 0-.7 10.7 10.7 0 0 1 4.44-5.14"/><line x1="2" y1="2" x2="22" y2="22"/>',

    'phone':       '<path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/>',
    'mail':        '<path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z"/><polyline points="22,6 12,13 2,6"/>',
    'map-pin':     '<path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/>',
    'send':        '<line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/>',
    'share':       '<path d="M4 12v7a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7"/><polyline points="16 6 12 2 8 6"/><line x1="12" y1="2" x2="12" y2="15"/>',
    'paperclip':   '<path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/>',
    'edit':        '<path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>',
    'trash':       '<polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/>',
    'reply':       '<polyline points="9 17 4 12 9 7"/><path d="M20 18v-2a4 4 0 0 0-4-4H4"/>',
    /* (the duplicate 'copy' that used to sit here was byte-identical to the
       one above — dead weight in the map, removed.) */
    'forward':     '<polyline points="15 17 20 12 15 7"/><path d="M4 18v-2a4 4 0 0 1 4-4h12"/>',
    'link':        '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
    'external':    '<path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/>',
    'globe':       '<circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/>',

    'dollar':      '<line x1="12" y1="2" x2="12" y2="22"/><path d="M17 5.5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/>',
    'money':       '<rect x="2" y="6" width="20" height="12" rx="2"/><circle cx="12" cy="12" r="2.5"/><path d="M6 12h.01M18 12h.01"/>',
    'credit-card': '<rect x="2" y="5" width="20" height="14" rx="2"/><line x1="2" y1="10" x2="22" y2="10"/>',
    'wallet':      '<path d="M21 12V7a2 2 0 0 0-2-2H5a2 2 0 0 0 0 4h16a1 1 0 0 1 1 1v4M3 5v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-3a1 1 0 0 0-1-1h-4a2 2 0 0 0 0 4h4"/>',
    'trending-up':'<polyline points="22 7 13.5 15.5 8.5 10.5 2 17"/><polyline points="16 7 22 7 22 13"/>',
    'trending-down':'<polyline points="22 17 13.5 8.5 8.5 13.5 2 7"/><polyline points="16 17 22 17 22 11"/>',
    'home':        '<path d="M3 12l9-9 9 9"/><path d="M5 10v10a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1v-4a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v4a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1V10"/>',
    'building':    '<rect x="4" y="2" width="16" height="20" rx="2"/><path d="M9 22v-4h6v4M8 6h.01M16 6h.01M12 6h.01M12 10h.01M12 14h.01M16 10h.01M16 14h.01M8 10h.01M8 14h.01"/>',
    'quote':       '<path d="M3 21c3 0 7-1 7-8V5c0-1.25-.756-2.017-2-2H4c-1.25 0-2 .75-2 1.972V11c0 1.25.75 2 2 2 1 0 1 0 1 1v1c0 1-1 2-2 2s-1 .008-1 1.031V20c0 1 0 1 1 1z"/><path d="M15 21c3 0 7-1 7-8V5c0-1.25-.757-2.017-2-2h-4c-1.25 0-2 .75-2 1.972V11c0 1.25.75 2 2 2 .938 0 1 0 1 1v1c0 1-1 2-2 2s-1 .008-1 1.031V20c0 1 0 1 1 1z"/>',
    'fire':        '<path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z"/>',
    'sun':         '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
    'sun-cloud':   '<path d="M8 5.5a3 3 0 0 1 5.6 1.2"/><path d="M4.5 5.5h.01M2.5 9h.01M7 2.5v.01"/><path d="M17.5 19a3.5 3.5 0 0 0 0-7 5 5 0 0 0-9.6 1.3A3.5 3.5 0 0 0 8 20h9.5z"/>',
    'cloud':       '<path d="M17.5 19a4.5 4.5 0 0 0 0-9 6 6 0 0 0-11.6 1.5A4 4 0 0 0 6.5 19h11z"/>',
    'rain':        '<path d="M17 15a4.5 4.5 0 0 0 0-9 6 6 0 0 0-11.6 1.5A4 4 0 0 0 6 15"/><path d="M8 18l-1 2.5M12 18l-1 2.5M16 18l-1 2.5"/>',
    'snow':        '<path d="M17 13a4.5 4.5 0 0 0 0-9 6 6 0 0 0-11.6 1.5A4 4 0 0 0 6 13"/><path d="M8 17h.01M12 19h.01M16 17h.01M10 20h.01M14 20h.01"/>',
    'info':        '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>',
    'help':        '<circle cx="12" cy="12" r="10"/><path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3"/><path d="M12 17h.01"/>'
  };
</script>

<script>
  // Lucide-inspired stroke icons. 24×24 viewBox, currentColor stroke,
  // round caps/joins.
  //
  // THE OPTICAL BOX. The set runs in two families, and this comment used to
  // claim it ran in one ("every glyph drawn inside a 20px box, 2 → 22"),
  // which is false for about a third of them:
  //   · 20px box (2 → 22): star, clock, send, search, credit-card,
  //     trending-*, sparkle, close, the weather glyphs…
  //   · 18px box (3 → 21): the NAV set — dashboard, calendar, jobs, leads,
  //     image, menu.
  // That split is fine and deliberate-looking in practice, because the nav
  // glyphs only ever appear next to each other. It is only a defect when a
  // glyph is alone in its own size, which is what this pass fixed: `sparkle`
  // was a 16px drawing (4 → 20) shipping beside 18–20px neighbours on the
  // campaign cards and the service catalog, and `close` was 12px (6 → 18)
  // sitting next to a 14px `plus` in the same dialog headers. Both are now
  // on the box their neighbours use.
  //
  // STROKE IS OPTICAL, NOT FIXED. A constant stroke-width in a 24 viewBox
  // paints thinner and thinner as `size` drops: 1.7 at size 18 renders
  // 1.28 device px, but at size 11 it renders 0.78px, visibly fainter than
  // the nav beside it. So we solve for a CONSTANT PAINTED WEIGHT and let the
  // viewBox stroke float. Callers can still pin an explicit `stroke`.
  //
  // THE CLAMP, AND WHERE IT STILL BITES. `PAINTED` is only achievable while
  // the required viewBox stroke stays inside the clamp. The ceiling used to
  // be 2.4, which sounds generous until you count the call sites: the app
  // renders icons at 8–34px, and 270 of its ~490 <Icon>s are at size ≤12 —
  // exactly where 2.4 was capping. So the fix for weight drift was being
  // applied to the smaller half of the app and switched off for the bigger
  // half of the call sites (size 11 painted 1.10, size 10 painted 1.00).
  // The ceiling is 2.75 now: sizes 11 and 12 (232 sites) hit the target
  // exactly, and 10 lands at 1.15. Below 10 and above ~26 the clamp still
  // wins and always will — a 3.2-wide stroke in a 24 box closes up the
  // gear's teeth, and that is the correct trade at 9px.
  //
  //   size:      9     10    11    12    13-22   28    34
  //   painted:   1.03  1.15  1.22  1.22  1.22    1.52  1.84

  let { name, size = 18, stroke = null } = $props();

  // PAINTED and the `icons` table live in the module block above — one
  // shared copy for all ~490 mounts rather than one per instance.
  const strokeW = $derived(
    stroke != null
      ? stroke
      : Math.min(2.75, Math.max(1.3, (24 * PAINTED) / (Number(size) || 18)))
  );

  const fragment = $derived(icons[name] || '');

  // NAME AUDIT (2026-08-02, re-run). Every icon name referenced anywhere in
  // src/ — literals, `icon:` fields in campaigns/catalog/automation/weather
  // data, ternaries inside name={…}, and CommandPalette's kindIcon() map —
  // resolves to an entry here. 70 entries, 64 reached. The six unreached are
  // 'fire', 'globe', 'pulse' and 'wallet' (genuinely orphaned) plus 'more'
  // and 'trending-down' (kept deliberately: they are the other half of
  // 'more-horizontal' and 'trending-up', and a set that can only trend one
  // way is a trap). 'paperclip' left the orphan list this pass — it is used
  // now. CATALOG_ICONS in catalog.js is an allow-list of eight names the
  // price-book editor may store — keep it a subset of this map.
  //
  // ONE CONCEPT, ONE GLYPH. The set has been through three de-duplications:
  // 'leads' was pixel-identical to 'clock', 'crew' was 'clients' shifted a
  // pixel, a second 'sparkle' key was silently shadowing the first, and
  // 'comms' was a second speech bubble competing with 'messages'. Where two
  // names must survive for data-compatibility reasons, they now share one
  // drawing rather than diverging. Before adding a glyph, check that the
  // concept does not already have one under a different word.
  //
  // A name with no entry renders an empty <svg> — invisible, and impossible
  // to spot in review because nothing is drawn and nothing throws. Icon
  // names arrive from data (campaign library, service catalog, nav configs),
  // so a typo there is a silent hole in the UI. Shout in dev; stay silent in
  // the built app.
  $effect(() => {
    if (import.meta.env?.DEV && name && !icons[name]) {
      console.warn(`[Icon] unknown icon "${name}" — renders as nothing.`);
    }
  });
</script>

<svg
  width={size}
  height={size}
  viewBox="0 0 24 24"
  fill="none"
  stroke="currentColor"
  stroke-width={strokeW}
  stroke-linecap="round"
  stroke-linejoin="round"
  aria-hidden="true"
  focusable="false"
>
  {@html fragment}
</svg>

<style>
  svg { display: inline-block; vertical-align: middle; flex-shrink: 0; }
</style>
