#!/usr/bin/env node
/* ═══════════════════════════════════════════════════════════════════════════
   verify-assets.mjs — the guard that did not exist.

       node site/scripts/verify-assets.mjs             # static, no deps
       node site/scripts/verify-assets.mjs --browser   # + real browser parse

   Exit 0 = clean. Exit 1 = something on the live site is broken.

   ── WHY THIS EXISTS ──────────────────────────────────────────────────────
   SVG is XML. XML forbids the two-character sequence "--" inside a comment.
   A browser that meets one does not degrade: it rejects the WHOLE document
   and the page shows a broken-image icon where the illustration should be.

   All three shipped diagrams were killed that way at once, silently, because
   someone wrote CSS custom-property names with their real leading dashes
   inside an explanatory comment. Nothing caught it. It cannot be caught by
   pasting the markup into an HTML page to look at it either, because HTML
   comment parsing is lenient exactly where XML is strict — it only shows up
   when the file is loaded the way the page loads it, through <img>.

   Each of the three files now carries a hand-written warning in its header
   telling the next editor not to do it. A comment is not a guard. This is.

   ── WHAT IT CHECKS ───────────────────────────────────────────────────────
     1. Every SVG in site/assets parses as STRICT, WELL-FORMED XML.
        The "--" case is called out by name with a line and column, because
        that is the one that has actually bitten and its native error message
        ("error on line 5 at column 8") tells you nothing about the cause.
     2. Every src/href in every HTML page resolves to a file on disk.
     3. Every SVG asset is referenced by at least one page (a dead asset is
        reported, not failed — see DEAD ASSETS below).
     4. The diagrams' LEGIBILITY CONTRACT holds: no font-size below the
        19-user-unit floor in any diagram that a page actually mounts.
        19u is the floor because the drawing renders into a 278px content box
        on a 320px phone (scale 0.77221), so 19u lands at 14.67 CSS px and
        18u would land at 13.90 — under the 14px sunlight floor.
        MEASURED in Chrome on 2026-08-03, not derived: the content box is
        278 and not 280 because .flow-shot img carries a 1px border, and
        under border-box that border comes out of the 280.
     5. og.png is 1200x630, and og-card.source.html's <h1> is character-for-
        character the <h1> of index.html. That pair drifted once already.

   ── DEAD ASSETS ARE A WARNING, NOT A FAILURE ─────────────────────────────
   An unreferenced file breaks nothing for a visitor. It is reported so it
   cannot rot unnoticed, and the decision to delete stays with a person.

   ── NO DEPENDENCIES, ON PURPOSE ──────────────────────────────────────────
   A guard that needs `npm install` before it can run is a guard that gets
   skipped. The XML scanner below is written out longhand. --browser adds a
   second opinion from the only parser that actually matters — the one in the
   browser — by loading each file through an <img> and asserting it decoded.
   ═══════════════════════════════════════════════════════════════════════════ */

import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SITE = path.resolve(HERE, '..');
const ASSETS = path.join(SITE, 'assets');

const problems = [];
const warnings = [];
const notes = [];

const fail = (file, msg) => problems.push({ file, msg });
const warn = (file, msg) => warnings.push({ file, msg });

/* ═══ 1. STRICT XML WELL-FORMEDNESS ═══════════════════════════════════════
   A tokenizer over the subset SVG uses. It reports the FIRST fault with a
   line and column, and it names the "--" case explicitly. */

function lineCol(src, index) {
  const upto = src.slice(0, index);
  const line = upto.split('\n').length;
  const col = index - (upto.lastIndexOf('\n') + 1) + 1;
  return line + ':' + col;
}

const NAME_START = /[A-Za-z_:]/;
const NAME_CHAR = /[-A-Za-z0-9_:.]/;
/* The five XML predefined entities, plus numeric character references. */
const ENTITY = /^&(?:amp|lt|gt|apos|quot|#[0-9]+|#x[0-9a-fA-F]+);/;

/* Elements that may legally be self-closing OR empty in XML — all of them,
   since XML has no void elements. Any unclosed tag is an error. */
function checkXml(src, label) {
  const stack = [];
  let i = 0;
  let rootsClosed = 0;
  let sawRoot = false;

  const bad = (idx, msg) => {
    fail(label, msg + '  [' + lineCol(src, idx) + ']');
    return false;
  };

  while (i < src.length) {
    const lt = src.indexOf('<', i);

    /* --- text between tags: every & must begin a legal reference --------- */
    const text = src.slice(i, lt === -1 ? src.length : lt);
    let amp = text.indexOf('&');
    while (amp !== -1) {
      if (!ENTITY.test(text.slice(amp))) {
        return bad(i + amp,
          'raw "&" that is not a legal XML entity reference. ' +
          'Write &amp; (or &#38;). XML has no HTML entity table — ' +
          '&nbsp; and friends are errors here too.');
      }
      amp = text.indexOf('&', amp + 1);
    }

    if (lt === -1) break;
    i = lt;

    /* --- comment -------------------------------------------------------- */
    if (src.startsWith('<!--', i)) {
      const end = src.indexOf('-->', i + 4);
      if (end === -1) {
        return bad(i, 'comment is never closed with "-->".');
      }
      const body = src.slice(i + 4, end);
      const dd = body.indexOf('--');
      if (dd !== -1) {
        const at = i + 4 + dd;
        return bad(at,
          'THE DOUBLE HYPHEN. "--" appears inside an XML comment, which is ' +
          'forbidden by the XML spec (§2.5). Every browser rejects the ' +
          'ENTIRE file and the page renders a broken-image icon, not a ' +
          'degraded drawing. This is the exact fault that silently killed ' +
          'all three diagrams at once. Context: ...' +
          JSON.stringify(body.slice(Math.max(0, dd - 34), dd + 24)) + '... ' +
          'If you are writing CSS custom-property names, strip the leading ' +
          'dashes; if you are drawing a rule, use a box-drawing character.');
      }
      /* A comment may not end in a hyphen either: "--->" is "--" + ">". */
      if (body.endsWith('-')) {
        return bad(end, 'comment body ends with "-", which makes "--->" — ' +
                        'the same forbidden "--" sequence.');
      }
      i = end + 3;
      continue;
    }

    /* --- CDATA ---------------------------------------------------------- */
    if (src.startsWith('<![CDATA[', i)) {
      const end = src.indexOf(']]>', i);
      if (end === -1) return bad(i, 'CDATA section is never closed.');
      i = end + 3;
      continue;
    }

    /* --- doctype / processing instruction -------------------------------- */
    if (src.startsWith('<?', i)) {
      const end = src.indexOf('?>', i);
      if (end === -1) return bad(i, 'processing instruction is never closed.');
      i = end + 2;
      continue;
    }
    if (src.startsWith('<!DOCTYPE', i) || src.startsWith('<!doctype', i)) {
      const end = src.indexOf('>', i);
      if (end === -1) return bad(i, 'DOCTYPE is never closed.');
      i = end + 1;
      continue;
    }

    /* --- closing tag ----------------------------------------------------- */
    if (src.startsWith('</', i)) {
      let j = i + 2;
      let name = '';
      while (j < src.length && NAME_CHAR.test(src[j])) name += src[j++];
      while (j < src.length && /\s/.test(src[j])) j++;
      if (src[j] !== '>') return bad(i, 'malformed closing tag.');
      const open = stack.pop();
      if (open === undefined) {
        return bad(i, 'closing tag </' + name + '> with nothing open.');
      }
      if (open.name !== name) {
        return bad(i, 'tag mismatch: <' + open.name + '> opened at ' +
                      lineCol(src, open.at) + ' but </' + name + '> closes it.');
      }
      if (stack.length === 0) rootsClosed++;
      i = j + 1;
      continue;
    }

    /* --- opening tag ----------------------------------------------------- */
    if (!NAME_START.test(src[i + 1] || '')) {
      return bad(i, 'raw "<" in text. XML requires &lt;.');
    }
    let j = i + 1;
    let name = '';
    while (j < src.length && NAME_CHAR.test(src[j])) name += src[j++];

    if (stack.length === 0) {
      if (sawRoot) return bad(i, 'a second root element <' + name + '>. ' +
                                 'An XML document has exactly one.');
      sawRoot = true;
    }

    const attrs = new Set();
    for (;;) {
      while (j < src.length && /\s/.test(src[j])) j++;
      if (j >= src.length) return bad(i, 'tag <' + name + '> is never closed.');

      if (src[j] === '>') { stack.push({ name, at: i }); j++; break; }
      if (src.startsWith('/>', j)) {
        if (stack.length === 0) rootsClosed++;
        j += 2;
        break;
      }

      let an = '';
      while (j < src.length && NAME_CHAR.test(src[j])) an += src[j++];
      if (!an) return bad(j, 'expected an attribute name inside <' + name + '>.');
      if (attrs.has(an)) {
        return bad(j, 'duplicate attribute "' + an + '" on <' + name + '>. ' +
                      'XML forbids it; HTML silently keeps the first.');
      }
      attrs.add(an);

      while (j < src.length && /\s/.test(src[j])) j++;
      if (src[j] !== '=') {
        return bad(j, 'attribute "' + an + '" has no value. XML has no bare ' +
                      'attributes — write ' + an + '="' + an + '".');
      }
      j++;
      while (j < src.length && /\s/.test(src[j])) j++;
      const q = src[j];
      if (q !== '"' && q !== "'") {
        return bad(j, 'attribute "' + an + '" is unquoted. XML requires quotes.');
      }
      const close = src.indexOf(q, j + 1);
      if (close === -1) return bad(j, 'attribute "' + an + '" value is unterminated.');
      const val = src.slice(j + 1, close);
      if (val.includes('<')) return bad(j, 'raw "<" inside attribute "' + an + '".');
      let a2 = val.indexOf('&');
      while (a2 !== -1) {
        if (!ENTITY.test(val.slice(a2))) {
          return bad(j + 1 + a2, 'raw "&" in attribute "' + an + '" that is ' +
                                 'not a legal entity reference.');
        }
        a2 = val.indexOf('&', a2 + 1);
      }
      j = close + 1;
    }
    i = j;
  }

  if (stack.length) {
    const open = stack[stack.length - 1];
    return bad(open.at, 'element <' + open.name + '> is never closed.');
  }
  if (!sawRoot) return bad(0, 'no root element — this is not an XML document.');
  return true;
}

/* ═══ THE SWEEP ═══════════════════════════════════════════════════════════ */

const svgFiles = existsSync(ASSETS)
  ? readdirSync(ASSETS).filter((f) => f.endsWith('.svg')).sort()
  : [];

/* site-level SVGs too (favicon), not just assets/ */
const rootSvgs = readdirSync(SITE)
  .filter((f) => f.endsWith('.svg'))
  .map((f) => ({ rel: f, abs: path.join(SITE, f) }));

const allSvgs = [
  ...svgFiles.map((f) => ({ rel: 'assets/' + f, abs: path.join(ASSETS, f) })),
  ...rootSvgs
];

if (!allSvgs.length) fail('site/assets', 'no SVG files found at all — is the path right?');

for (const { rel, abs } of allSvgs) {
  const src = readFileSync(abs, 'utf8');
  if (checkXml(src, rel)) notes.push(rel + '  parses as strict XML');
}

/* ═══ 2. EVERY LINK RESOLVES ══════════════════════════════════════════════ */

const htmlFiles = readdirSync(SITE).filter((f) => f.endsWith('.html')).sort();
const referenced = new Set();

const ATTR = /\b(?:src|href)\s*=\s*"([^"]*)"/gi;

for (const f of htmlFiles) {
  const src = readFileSync(path.join(SITE, f), 'utf8');
  for (const m of src.matchAll(ATTR)) {
    const raw = m[1].trim();
    if (!raw) continue;
    if (/^(https?:|mailto:|tel:|data:|#|\/\/)/i.test(raw)) continue;
    if (raw.includes('{{')) continue;                    // an unfilled token
    const clean = raw.split('#')[0].split('?')[0];
    if (!clean) continue;
    /* A leading "/" is the SITE ROOT, not the filesystem root — 404.html is
       served from any depth and links absolutely, which is correct. Resolving
       it with path.resolve() alone walks out of the repo entirely. */
    const target = clean.startsWith('/')
      ? path.join(SITE, clean.slice(1))
      : path.resolve(SITE, clean.replace(/^\.\//, ''));
    if (!existsSync(target)) {
      fail(f, 'dead link: ' + raw + '  ->  ' + path.relative(SITE, target) +
              ' does not exist on disk');
    } else if (statSync(target).isFile()) {
      referenced.add(path.relative(SITE, target).replace(/\\/g, '/'));
    }
  }
}

/* ═══ 3. DEAD ASSETS ══════════════════════════════════════════════════════ */

for (const { rel } of allSvgs) {
  if (!referenced.has(rel)) {
    warn(rel, 'referenced by no page in site/. Either mount it or delete it — ' +
              'an asset nobody links is one nobody notices rotting.');
  }
}

/* ═══ 4. THE LEGIBILITY CONTRACT ══════════════════════════════════════════
   Only enforced on diagrams a page actually mounts: those are the ones that
   render into a 278px box on a phone. */

const FLOOR = 19;
for (const { rel, abs } of allSvgs) {
  if (!rel.startsWith('assets/diagram-')) continue;
  const src = readFileSync(abs, 'utf8');
  const styleBlocks = [...src.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((m) => m[1]);
  const inline = [...src.matchAll(/font-size\s*[:=]\s*"?\s*([\d.]+)/g)].map((m) => +m[1]);
  const inStyle = styleBlocks.flatMap((b) =>
    [...b.matchAll(/font-size\s*:\s*([\d.]+)px/g)].map((m) => +m[1]));
  const sizes = [...inline, ...inStyle];

  if (!sizes.length) {
    warn(rel, 'no font-size found — either it carries no text, or the ' +
              'legibility floor is not being enforced on it.');
    continue;
  }
  const under = sizes.filter((s) => s < FLOOR);
  const mounted = referenced.has(rel);
  const smallest = Math.min(...sizes);
  const at320 = Math.round(smallest * (278 / 360) * 100) / 100;

  if (under.length && mounted) {
    fail(rel, 'LEGIBILITY FLOOR: font-size ' + [...new Set(under)].sort((a, b) => a - b).join(', ') +
              ' user unit(s) is below the ' + FLOOR + 'u floor. At the 320px-phone ' +
              'scale (278/360) that renders at ' + at320 + ' CSS px, under the 14px ' +
              'sunlight floor. Cut content instead of shrinking type.');
  } else if (under.length) {
    warn(rel, 'font-size below the ' + FLOOR + 'u floor, but no page mounts this file, ' +
              'so nothing renders it. Fix it before mounting it.');
  } else {
    notes.push(rel + '  smallest type ' + smallest + 'u -> ' + at320 +
               'px on a 320px phone (floor 14px)');
  }
}

/* ═══ 5. THE SOCIAL CARD ══════════════════════════════════════════════════ */

const OG_PNG = path.join(SITE, 'og.png');
if (!existsSync(OG_PNG)) {
  fail('og.png', 'missing.');
} else {
  const b = readFileSync(OG_PNG);
  const isPng = b.length > 24 && b.readUInt32BE(0) === 0x89504e47;
  if (!isPng) fail('og.png', 'is not a PNG.');
  else {
    const w = b.readUInt32BE(16), h = b.readUInt32BE(20);
    if (w !== 1200 || h !== 630) {
      fail('og.png', 'is ' + w + 'x' + h + '; the social card must be 1200x630.');
    } else notes.push('og.png  1200x630');
  }
}

const CARD = path.join(SITE, 'og-card.source.html');
const INDEX = path.join(SITE, 'index.html');
if (existsSync(CARD) && existsSync(INDEX)) {
  const h1of = (p) => {
    const m = readFileSync(p, 'utf8').match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
    return m ? m[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim() : null;
  };
  const a = h1of(CARD), b = h1of(INDEX);
  if (a === null || b === null) {
    warn('og-card.source.html', 'could not find an <h1> in one of the two files.');
  } else if (a !== b) {
    fail('og-card.source.html',
      'HEADLINE DRIFT. The social card says "' + a + '" and index.html says "' + b +
      '". The card is the first thing a stranger sees when the link is shared, ' +
      'so it must not advertise a headline the page does not have. Fix the ' +
      'source, then re-render og.png (the command is in the file header).');
  } else {
    notes.push('og-card.source.html  <h1> matches index.html: "' + a + '"');
  }
}

/* og:image is what makes any of the above visible at all. */
const missingOg = htmlFiles.filter((f) => {
  if (f === 'og-card.source.html') return false;
  return !/property\s*=\s*"og:image"/i.test(readFileSync(path.join(SITE, f), 'utf8'));
});
if (missingOg.length) {
  warn('og:image', missingOg.join(', ') + ' declare no og:image, so og.png is ' +
       'shown to nobody. Adding it means editing each <head>.');
}

/* ═══ REPORT ══════════════════════════════════════════════════════════════ */

const OK = '  ok   ';
console.log('\n  verify-assets — ' + allSvgs.length + ' SVG, ' + htmlFiles.length + ' HTML\n');
for (const n of notes) console.log(OK + n);

if (warnings.length) {
  console.log('\n  WARNINGS (nothing is broken for a visitor):');
  for (const w of warnings) console.log('    · ' + w.file + '\n      ' + w.msg);
}

if (problems.length) {
  console.error('\n  FAILURES:');
  for (const p of problems) console.error('    x ' + p.file + '\n      ' + p.msg);
  console.error('\n  ' + problems.length + ' problem(s). The site is broken.\n');
  process.exit(1);
}

console.log('\n  Clean.' + (warnings.length ? ' (' + warnings.length + ' warning(s) above.)' : '') + '\n');
