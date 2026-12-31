# UX Patrol — Marks and review

How a patrol's evidence is marked and how a person accepts or rejects it.
Engine and rules: [ux-patrol.md](ux-patrol.md).

## Mark layer

Screenshots are kept as captured. What is wrong where lives beside them in
`evidence/<device>/marks.json` and is drawn as an SVG layer on top:

- Every layout scan (each `snapshot` step and the final one) saves the
  viewport as `shot-<step>.jpg` in CSS pixels, so the boxes of that scan
  land on it unchanged. The SVG `viewBox` is the shot size, so boxes stay
  aligned at any zoom.
- A mark: `id`, `shot` (or null for frame, long-task and error findings),
  `bbox` `[x, y, w, h]`, `rule`, `severity`, `dimension`, `selector`,
  `summary`, `repeats`, `source` (`detector` | `agent` | `human`),
  `evidence` (crop, frames). Boxes past the viewport (a sideways-scrolling
  element) are drawn clipped to it.
- Candidates in `summary.json` carry `mark` (`<device>#<id>`).
- Any producer can write the format; an agent checking a page by hand
  writes `source: agent` marks on its own screenshots and gets the same
  review page.

Drawing marks into the page before the screenshot was rejected: it changes
the layout being judged and loses the clean image. SVG over canvas: one
element per mark (hover, select, drag) and crisp zoom; canvas is used only
to rasterize an export.

## Review page

`wezdeck ux-patrol serve` lists the runs under the state directory plus any
`--run DIR`, and prints `http://127.0.0.1:<port>/<token>/`.

- Per device: the shots with their marks, and the list of marks with
  evidence crops and frames. Click a box or press `J` / `K` to move;
  `Y` confirm, `N` false positive, `U` pending; a note per mark.
- `B` then drag on a shot adds a box the detectors missed (`source:
  human`); `L` toggles the layer, `F` fit width, `E` exports the current
  shot with its marks as PNG (false positives dimmed).
- Labels follow the browser language (Chinese or English).

Boundaries: binds 127.0.0.1 only; every path needs the random token from
the start line; JSON-only writes; file reads are confined to a run
directory and image or JSON types. It writes one file, `review.json` in
the run directory, and makes no outbound requests.

`review.json`: `verdicts` keyed by `<device>#<mark id>` (`verdict`,
`note`, `t`) and `human` boxes (`id`, `key`, `shot`, `bbox`, `severity`,
`note`). A report counts confirmed marks and hand boxes as findings and
lists false positives as engine work.

## Annotate

`wezdeck ux-patrol annotate DIR` renders each shot that has marks to
`evidence/<device>/annotated-<shot>.png` with the headless browser the
patrol already uses, honouring `review.json` (false positives dimmed).
Use it for reports and chat when nobody opens the review page.

## Verification

`selfcheck` requires every layout mark of the target fixture to have a
shot and a box, and checks the service: no page without the token, path
escape refused, non-JSON writes refused, a verdict and a hand box written
to `review.json`.
