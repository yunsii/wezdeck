# Web Input Metrics

This is an event-source count of input in WezDeck's own message composers,
shown under `我的 › 开发习惯 › 网页输入`. It is separate from the older weekly
report's transcript heuristic (`typed_chars` = non-code-fence characters,
`paste_chars` = code fences). Historical messages are not backfilled.

## Capture

The shared `MessageComposer` covers session messages and quick tickets. Its
textarea classifies committed `InputEvent.inputType` edits: `insertText` as
direct, `insertFromPaste*` as pasted text, final composition commits as IME,
and other insertions separately. Intermediate IME candidates and deletions
do not add characters. Image picks are counted by source: clipboard paste or
file picker. A mixed clipboard paste may add both text and an image.

These are **inserted characters**, not the final message length. Revisions
can make their sum exceed a sent message's length. `direct` includes IME
commits in the dashboard share, while the record keeps them separate.
Browser input source does not prove that a human used a physical keyboard;
automation and accessibility tools can also produce browser input events.
Mobile means a narrow (`<768px`) coarse-pointer browser, not a certified
phone model.

## Delivery

Only after a composer submission is accepted does it enqueue one numeric-only
record in its browser's IndexedDB. The queue keeps a stable `client_op` and
retries on reconnect, visibility and a 10-second timer. `hostWrite` routes
local writes through Runtime and remote writes through the approved device's
signed relay connection. The host derives `device` from that connection; the
client cannot choose its device ID. `runWrite` receipts prevent duplicate
records when a reply is lost and the same operation is retried.

The host appends one JSON line to
`~/.local/state/wezterm-runtime/state/web-input/events.ndjson` (override:
`WEZDECK_WEB_INPUT_METRICS_FILE`). Fields are `client_op`, authenticated
`device`, `form_factor`, `scope`, event `at_ms`, host `received_at_ms`, direct/pasted/composition/other
character counts, pasted/selected image counts and `submissions=1`. It rejects
extra fields, including raw text or image bytes. No draft text is sent by
this metric; normal message delivery remains a separate write.
An offline device's submit time is used when it falls within the previous
30 days and no more than five minutes in the future; otherwise the host
receipt time is used and `time_source=host` records the fallback.

`input.metrics` reads this file for this week, last week or the last 14 days,
deduplicates by device and operation ID, and returns Web-wide totals plus
mobile, desktop and per-device breakdowns. It does not reinterpret Rime commits or count input
in Windows Terminal, VS Code, other sites or unsent drafts.

## Verification

- `go test -run '^TestWebInput'` under `native/wezdeck-host/` checks signed
  write receipts, strict numeric payloads, aggregation and period boundaries.
- `web/tests/input-provenance.unit.test.ts` checks browser input categories.
- `web/tests/input-metrics.cdp.test.ts` pairs an isolated phone, types text,
  pastes text and an image, sends once, and checks the host record and Web
  summary. The test stack sets `WEZDECK_WEB_INPUT_METRICS_FILE` to a temp path.
