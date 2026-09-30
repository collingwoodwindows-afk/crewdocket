# The CrewDocket mark

Two files, one drawing:

| file | what it is |
|---|---|
| `site/assets/mark.svg` | the mark in colour: ink `#F5F5F8`, one cobalt row `#3B82F6`. For dark grounds. 1,675 bytes. |
| `site/assets/mark-mono.svg` | the same geometry in `currentColor`, one value, no opacity tiers. For light grounds, one-colour print, embroidery, anywhere the cobalt cannot go. 1,493 bytes. |

Before this there was no mark. The header set the word *CrewDocket* in the body
font next to a cobalt CSS border, and that border was the entire visual identity.

---

## 1. What it is, and why it is that

**The released line.**

Three rows of a day sheet. Two of them are still held on the sheet — the rail on
their left is the same cobalt seam the app draws down an active row. The top row
has no rail beside it and it is the only cobalt thing in the mark: it has come
off the docket and gone to a crew.

That is the product drawn as a diagram of itself. A docket is worked top down,
so the row that leaves is the top one. Nothing here is a window, a squeegee or a
house, because window cleaning is the first of nine trades this is sold to and
the mark has to survive the other eight.

The two cues are independent, which is the whole trick: the released row is
marked by **colour** *and* by **the absence of the rail**. Strip the colour and
the geometry still tells you which row left. That is why `mark-mono.svg` can be
a single flat value instead of a set of greys, and it is the reason the mono file
exists at all — as proof, not as a convenience.

### Rejected, and why — so nobody re-proposes them

- **A bracket** (the two held rows joined to the rail into a `⊏`). Drawn, rendered
  at 160 px, and it reads as a letter **C**. Killed on sight of the render.
- **A sheet with a frame.** At 16 px the frame eats the rows and you are left with
  a small empty box.
- **Rows of decreasing length.** That is the universal "document" glyph. It says
  *text*, not *docket*.
- **A full-height rail beside all three rows.** Calmer and prettier, but the
  released row is then merely *highlighted* — the concept evaporates and what is
  left is a list icon with a blue first item.
- **A horizontal offset on the released row.** Tested at 4 and 6 units. To fit the
  offset inside a square the rows have to shorten to 12 units and the whole
  composition goes stubby. The offset also collapses to 2 px at favicon size,
  so it buys nothing where it is needed most.

---

## 2. Construction

A 32-unit grid. Every measurement in the mark is one of four numbers.

```
stroke weight   4     every stroke, no exceptions
row pitch      10     centre to centre
row length     16     visual, including the round caps
rail height    14     visual, spanning exactly the two held rows
margin          4     on all four sides
```

Ink occupies **4,4 → 28,28**. Verified, not asserted: a 512 px render of
`mark.svg` has an ink bounding box of exactly `(64, 64, 448, 448)`, which is
4/32 and 28/32 of 512.

Every coordinate in the file is even. At 16 px (scale 0.5) that puts every edge
on a whole pixel, which is why the mark does not go grey in a browser tab.

```
path 1  ink     M6 16v10  M14 16h12  M14 26h12     stroke-width 4, round caps
path 2  cobalt  M14 6h12                            stroke-width 4, round caps
```

Round caps, not square: they are the same pill ends the app already uses on row
chips, and at 2 px they read cleaner than a hard corner.

**Weight.** 4/32 is 12.5% of the box, which is heavier than CARBON's hairlines
elsewhere. That is deliberate and measured: 4 units renders at exactly 2 px at
16 px. Three units renders at 1.5 px, which antialiases into grey mush in a tab.
The mark is as light as it can be and still survive a favicon.

**Centring is mathematical, not optical.** The bounding box is centred; the mark
is not nudged to balance the empty top-left quadrant. That emptiness is the
concept — it is where the rail *is not*. Do not "fix" it.

---

## 3. Colour

| role | token | value |
|---|---|---|
| ink — rail and held rows | `ink-0` | `#F5F5F8` |
| the released row | `accent` | `#3B82F6` |
| icon tile ground | `bg-0` | `#09090B` |
| icon tile hairline | `line-2` | `rgba(255,255,255,0.11)` |

*(Token names are written above without their leading dashes. Inside an SVG the
comment characters would be illegal — see §8.)*

`#2563EB` (`accent-solid`) is the button fill for white labels. **It is not a
mark colour.** The mark's cobalt is always `#3B82F6`.

The colours in the SVG are literal hex, not `var()`. This is on purpose: these
files get rasterised into PNG icons by engines that do not resolve CSS custom
properties, and a mark that vanishes in the icon pipeline is worse than a mark
that cannot be themed. To restyle when the SVG is **inlined**, both paths carry
classes: `.cd-mark-sheet` (ink) and `.cd-mark-line` (cobalt).

**Which file where**

- Dark ground, `<img>` or inline → `mark.svg`.
- Light ground, one colour, or any ground where you need to control the colour →
  `mark-mono.svg`, **inlined**, with `color` set on it or on its parent.
- `mark-mono.svg` through an `<img>` tag has nothing to inherit from and comes out
  black. Correct on white, invisible on the site. That is not a bug to patch by
  hard-coding a colour into the mono file; use `mark.svg` or inline it.

---

## 4. Clear space

**One stroke weight — 4 units — outside the frame of the SVG on every side.**

The file already carries 4 units of margin inside the viewBox, so the rule works
out to 8 units (a quarter of the mark's width) of clear space measured from the
ink itself.

At a rendered size of 32 px that is 4 px outside the box. At 96 px it is 12 px.
Nothing enters that band: no text, no rule, no panel edge, no other logo.

---

## 5. Minimum sizes

Measured on Chrome 150.0.7871.187, Windows 11, at device scale factor 1. Each
size was rasterised, magnified with nearest-neighbour, and read pixel by pixel.

| use | minimum | what was measured |
|---|---|---|
| `mark.svg` alone, on screen | **16 px** | 2 px strokes, 3 px gaps, rail 2×7 px. All four elements separate. Verified. |
| the icon tile (favicon) | **16 px** | at the tile scale in §7 the rows land on rows 2–3, 7–8, 12–13 of a 16 px raster, with clean dark gaps between. Verified. |
| `mark-mono.svg` in one colour | **20 px** | it has no cobalt to separate the top row, so it needs the extra pixel of gap. Read at 16/20/24/32/64/160 on `#09090B` and on `#FFFFFF`. |
| the lockup (mark + wordmark) | **15 px wordmark** | that is the smallest lockup actually composed and read — a 15 px wordmark with a 19 px mark, which is the site header size. Smaller than that is untested; do not assume it holds. |
| print, one colour | 8 mm tall, *provisional* | arithmetic from the 16 px screen floor at 300 dpi plus margin. **Not measured on a press, on vinyl or on thread.** Pull a proof before any run. |

**A note on in-between sizes.** The mark is crispest at multiples of 16 (16, 32,
48, 64…) because 4 units then land on whole pixels. At 20 px and 24 px the scale
factor is 0.625 and 0.75 and the strokes antialias slightly soft. It is still
legible — it was checked — but if you get to choose the number, choose 16 or 32.

---

## 6. The lockup

Mark on the left, wordmark on the right, vertically centred on the wordmark's
optical centre.

```
mark height   = 1.25 × the wordmark's font-size    (15 → 19, 22 → 28, 44 → 55)
gap           = 0.45em of the wordmark's font-size
wordmark      = the body face, weight 600, letter-spacing -0.012em
```

Font-size, not cap height — the mark deliberately overshoots the cap on both
sides, which is what stops it reading as a fourth letterform in front of the C.

Composed and read at exactly those three sizes against the word *CrewDocket*.
15 px is the site header size and the smallest that has been looked at.

The mark never appears inside the word, never replaces a letter, and never
appears above or below the wordmark in a stacked arrangement. There is one
lockup and it is horizontal.

---

## 7. Regenerating the icons

`site/favicon.svg`, `site/icon-192.png`, `site/icon-512.png` and
`site/apple-touch-icon.png` are **owned by another wave** and were deliberately
not touched by the pass that created the mark. This section is the instruction
for whoever regenerates them.

### 7.1 The tile

The mark on its own has no silhouette against a browser's tab strip, so every
icon is the mark inside a CARBON tile: ground `#09090B`, and — on the rounded
variants only — a `rgba(255,255,255,0.11)` hairline just inside the edge.

Two tile bodies:

```svg
<!-- rounded: favicon and icon-192 -->
<rect width="100" height="100" rx="22" fill="#09090B"/>
<rect x="0.5" y="0.5" width="99" height="99" rx="21.5" fill="none" stroke="#ffffff" stroke-opacity="0.11"/>
```

```svg
<!-- full bleed: icon-512 and apple-touch-icon -->
<rect width="100" height="100" fill="#09090B"/>
```

Full bleed for those two because both get masked by the OS. `site.webmanifest`
declares `icon-512.png` as `"any maskable"`, and a maskable icon must fill its
canvas edge to edge with its content inside the central 80% circle — supplying a
pre-rounded tile gets it rounded twice. iOS applies its own squircle to
`apple-touch-icon.png` for the same reason.

### 7.2 The four scales

The mark is placed with a transform, **not** a nested `<svg>` element — nested
viewports rasterise unevenly across engines. Ink lands at `4k + t` to `28k + t`.

| output | tile | transform | ink covers | why that number |
|---|---|---|---|---|
| `favicon.svg` | rounded | `scale(3.125)` | 12.5 → 87.5 (**75%**) | the only scale where the row pitch and the stroke both land on whole pixels at 16 px |
| `icon-192.png` | rounded | `translate(6 6) scale(2.75)` | 17 → 83 (**66%**) | `purpose: "any"`, so it can fill more of the tile |
| `apple-touch-icon.png` | full bleed | `translate(6 6) scale(2.75)` | 17 → 83 (**66%**) | same coverage; iOS trims the corners itself |
| `icon-512.png` | full bleed | `translate(14 14) scale(2.25)` | 23 → 77 (**54%**) | maskable safe zone: 54% × √2 = 76% diagonal, inside the 80% circle |

Check any change to this table with `4k + t` and `28k + t`, and confirm the two
margins match (`4k + t` should equal `100 − (28k + t)`). All three rows above
balance: 12.5/12.5, 17/17, 23/23.

### 7.3 `favicon.svg` — hand-written, no rasteriser

Write this file directly. It is vector; nothing renders it to PNG.

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="100" height="100" role="img" aria-labelledby="t">
  <title id="t">CrewDocket</title>
  <rect width="100" height="100" rx="22" fill="#09090B"/>
  <rect x="0.5" y="0.5" width="99" height="99" rx="21.5" fill="none" stroke="#ffffff" stroke-opacity="0.11"/>
  <g transform="scale(3.125)" fill="none" stroke-linecap="round">
    <path d="M6 16v10M14 16h12M14 26h12" stroke="#F5F5F8" stroke-width="4"/>
    <path d="M14 6h12" stroke="#3B82F6" stroke-width="4"/>
  </g>
</svg>
```

Then run `node site/scripts/verify-assets.mjs` before you do anything else.

### 7.4 The three PNGs

Build a temporary source SVG per output — tile body from §7.1, transform from
§7.2 — and rasterise it with the Chrome already on this machine. No install, no
`npm i`, no ImageMagick (the `convert` on `PATH` here is Windows' disk utility,
not ImageMagick).

The source **must carry explicit pixel `width` and `height` equal to the target
size.** This is not stylistic: `width="100%"` produced blank PNGs at 180 and 192
in testing while working fine at 512.

```
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="512" height="512" role="img">
  ...tile body...
  <g transform="translate(14 14) scale(2.25)" fill="none" stroke-linecap="round">
    <path d="M6 16v10M14 16h12M14 26h12" stroke="#F5F5F8" stroke-width="4"/>
    <path d="M14 6h12" stroke="#3B82F6" stroke-width="4"/>
  </g>
</svg>
```

Then, **one at a time**, each with its own fresh profile directory:

```bash
CHROME="/c/Program Files/Google/Chrome/Application/chrome.exe"
OUT=$(cygpath -w "$PWD")

"$CHROME" --headless --disable-gpu --hide-scrollbars \
  --force-device-scale-factor=1 --default-background-color=00000000 \
  --user-data-dir="$OUT\\_p512" \
  --screenshot="$OUT\\icon-512.png" --window-size=512,512 \
  "file:///$PWD/src-512.svg"
```

and the same command with `192,192` / `src-192.svg` / `_p192`, and `180,180` /
`src-apple.svg` / `_papple`.

**Three traps, all of which were hit while writing this:**

1. **Run them sequentially and give every run a different `--user-data-dir`.**
   Back-to-back invocations sharing a profile silently wrote fully transparent
   PNGs while still printing `N bytes written to file` and exiting 0.
2. **`--default-background-color=00000000`** or the rounded tile's corners come
   out white instead of transparent.
3. **Verify the output, always.** Every failure mode above is silent. Check the
   size and a couple of pixels:

```bash
python -c "
from PIL import Image
im = Image.open('icon-512.png').convert('RGBA')
print(im.size, 'corner', im.getpixel((0,0)), 'centre', im.getpixel((256,256)))"
```

Expected: `(512, 512) corner (9, 9, 11, 255) centre (245, 245, 248, 255)`.
A transparent corner on a full-bleed icon, or a white one anywhere, means the
render failed — do not ship it.

Verified on this machine: 512×512, 192×192 and 180×180 all produced correct
pixels through exactly these commands.

*(Untested alternative for a machine with no Chrome: `npx --yes sharp-cli -i
src-512.svg -o icon-512.png resize 512 512`. Nobody has run it here. If you use
it, run the pixel check above before believing it.)*

---

## 8. Never do this to the mark

- **Never put two hyphens in a row inside an XML comment in these files.** XML
  §2.5 forbids it, every browser rejects the *entire* document, and the page
  shows a broken-image icon rather than a degraded drawing. All three site
  diagrams shipped dead that way at once because someone wrote CSS custom
  property names with their leading dashes in a comment. `site/scripts/verify-assets.mjs`
  now fails the build on it. Run it after any edit.
- Never add a gradient, glow, bevel, drop shadow or outer stroke.
- Never rotate it, skew it, or scale it non-uniformly.
- Never recolour the rail or the held rows to cobalt. There is one accent and it
  belongs to the released row. Two cobalt elements and the mark says nothing.
- Never delete the rail to "simplify". Without it the mark is three bars and
  three bars is a hamburger menu.
- Never change the row count, the pitch, the stroke weight, or the margin. Every
  one of those numbers is load-bearing at 16 px.
- Never add a fourth row, a checkmark, a tick box, or a pen.
- Never fake the mono version by dropping the cobalt out of `mark.svg` — that
  leaves the released row identical to the held ones minus a rail, at whatever
  opacity happened to be there. Use `mark-mono.svg`, which was drawn for it.
- Never introduce opacity tiers into `mark-mono.svg`. Flat single value is the
  point.
- Never set it on a photograph or any busy ground. It needs a flat fill.
- Never rebuild the wordmark as a graphic. The wordmark is live text in the body
  face — that is what keeps it selectable, searchable and crisp at every size.

---

## 9. How this was checked

Everything below was run, not assumed.

- **Strict XML.** Both files parse under .NET `System.Xml.XmlDocument` *and* under
  `site/scripts/verify-assets.mjs`, which is the repo's own tokenizer and the
  thing that catches the double-hyphen fault. Two independent parsers, because
  the failure mode is total and silent.
- **Geometry.** 512 px raster, ink bounding box `(64, 64, 448, 448)` — exactly the
  4→28 box the construction claims.
- **16 px.** `mark.svg` and the favicon tile each rasterised to 16×16 and read
  pixel by pixel. The tile at `scale(3.125)` puts strokes on raster rows 2–3,
  7–8 and 12–13 with clean gaps; the rail occupies columns 2–3 down rows 7–13.
- **512 px.** Rendered and looked at. No letterform collision, no weight problem.
- **Monochrome.** `mark-mono.svg` inlined at 16/20/24/32/64/160 px on `#09090B`
  and on `#FFFFFF`. Reads at every size on both.
- **Lockup.** Composed against the wordmark at 15, 22 and 44 px.
- **Icons.** 192, 512 and 180 generated by the §7.4 commands and pixel-checked.
- **Size.** 1,675 and 1,493 bytes. The budget was 2 KB.

Not checked, and nobody should claim otherwise: any physical print, embroidery,
vinyl or laser output; any browser other than Chrome 150 on Windows; and the
appearance of the icons on a real Android or iOS home screen. The maskable
geometry is arithmetic against the 80% safe circle, not a photograph of a phone.
