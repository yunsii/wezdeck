# Remote console attachments

How the web console hands files to an agent session: composer keys, picked
images and `[图片N]` tokens, data files (zip / csv / gpx … exports), the
chunked `upload` protocol, the host's checks and storage, and reading images
back. Session RPCs and the rest of the session surface live in
[`remote-sessions.md`](remote-sessions.md).

Composer keys (`session-composer.tsx`): with a mouse and keyboard Enter
sends and Shift+Enter breaks the line; on a touch screen (`(hover: none) and
(pointer: coarse)`) Enter is a new line and the send button sends — a touch
keyboard has no Shift+Enter. Ctrl/⌘+Enter sends on both; an IME's Enter
(`isComposing`) only picks the candidate. Space anywhere else on the page
focuses the composer (`composer-keys.ts`). A new session with no messages yet
shows an empty state from structured data (`session-empty.tsx`): which agent
is ready, then its model and effort, directory, branch and session id from
the reply's session meta — a Grok's model and effort from its `summary.json`
(`grokSummaryModel`), since the transcript names a model only once a reply
exists. The pane's screen (blank rows folded) is only the fallback when the
agent itself is unknown: the raw screen of a fullscreen TUI was a status
line, forty blank rows and an input box. It still lands at the bottom
(`chat-scroll.ts` counts the loaded detail).

Reporting a problem from the web console (the toolbar above the composer,
`session-composer.tsx`): add up to 5 images with 图片 or by pasting a
screenshot into the focused input (text copied alongside an image still
pastes as text)
(thumbnails sit in the same row; the toolbar shows only on an approved device). PNG, JPEG
and WebP up to 8 MB go as picked on every connection (`prepareImage`,
`lib/upload.ts`; shrinking made long screenshots unreadable). A JPEG with
Exif (a camera photo, some phones' long screenshots) loses its metadata, so
its location, while the picture is copied byte for byte (`lib/jpeg-clean.ts`);
only one stored rotated is redrawn upright (long edge ≤ 4096 px). Larger images and other formats become a
JPEG with a long edge ≤ 1600 px. Trace `image-upload {how, picked, sent}`
says which happened. Every file goes up
as signed `upload` chunks of 36 KB (small enough for one DataChannel
message). If the relay changes mid-upload and loses its in-memory chunks,
the browser starts the whole upload again with a new ID; then `send` names
the stored files and the host appends

```
[网页附件]
- 图片1: ~/.local/state/wezdeck/remote-uploads/img-<ts>-<id>.jpg
- 图片2: …
```

so the agent can open them. Images are numbered in the order sent, and
each pick (or paste) leaves `[图片N]` at the caret, so the text says which
picture is which ("把 [图片1] 的按钮改成 [图片2] 那样"); removing an image
drops its token and renumbers the rest (`composer-images.ts`,
`composer-tokens.ts`). The picked files are kept with the draft, per
session, in IndexedDB (`wezdeck-draft-images`; the text is in
localStorage), so a reload brings back the pictures its `[图片N]` refer to. Thumbnails carry their 图片N, in the composer (a
tap on the number puts the token at the caret again, `composer-picked.tsx`)
and on the sent message, where each `[图片N]` in the text is a chip that
opens that picture (`chat-attachments.tsx`). In the composer a token is
one unit: Backspace / Delete next to it removes all of it, ← / → step over
it (`tokenKey`); the image stays (its × removes both). Not Claude Code's own `[Image #N]`: that numbering
runs per conversation at the terminal, and the same spelling could be read as
one of its pasted images; `图片N` is per message, mapped by the list
above. Host side (`remote_upload.go`): images limited to
JPEG / PNG / WebP / GIF / JSON and checked by magic bytes (JSON must parse),
8 MB per file, 6 attachments per message, `send` only resolves bare names
inside the uploads dir (`WEZDECK_REMOTE_UPLOADS` overrides it), half-done
uploads expire after 10 min (all of them together may hold at most 160 MB
of host memory), files older than 30 days are pruned on every finished
upload; one `event=upload` relay log row per stored file.

The file inputs live outside the ＋ sheet (`composer-file-picker.tsx`):
Android Chrome can hand the files over after the page is back in front, and
an input unmounted with the sheet lost them. Until `change` or `cancel`
arrives the composer shows 正在等待所选文件; 3 s after the page is back
without either it says so, and the next tap uses a new input that picks one
file at a time (two images picked together never arrived on a phone's Chrome
159, 2026-12-25; one at a time did). Trace `file-pick {action: open | change
| cancel | stalled, kind, count, ms}`: `stalled` with no `change` after it is
the browser's loss, not ours.

Data files (a third-party app's export to hand to an agent): 消息操作 → 文件
picks zip / csv / tsv / txt / json / xml / gpx / fit / tcx (pasting one
works too). They share the 5-per-message limit with images but leave no
token, go up as picked (no shrink, up to 64 MB), and show as a name-and-size
tile. Each chunk carries `filename`: the host types the file by that
extension, not the phone's MIME (phones send csv as `application/vnd.ms-excel`
and fit as nothing), checks zip / fit magic bytes and that text types hold
no NUL byte (a UTF-16 BOM is allowed; JSON must parse), and stores the
bytes untouched as `file-<ts>-<id>-<original stem>.<ext>`. The note lists
them apart from the images: `- 文件1: <path>（原名 export.zip，12.3 MB）`.
The host never unpacks a zip — the agent does, so a zip password never
passes through wezdeck — and the log row drops the original stem. The
browser keeps 4 chunks in flight (`lib/upload.ts`). Picking a folder is
not supported (iOS Safari cannot); zip it on the phone first.

Viewing them (`features/image-viewer.tsx`): a composer thumbnail opens the
local pick full screen; in the conversation a `[网页附件]` (or older `[手机附件]`) image renders as a
thumbnail and opens the original. The sending page reuses the uploaded image bytes. The read
action `upload.get {name, offset}` (`remote_upload_get.go`, bare `img-*`
names inside the uploads dir only) answers `{mime, size, offset, data}`
chunks of 48 KB that the web console reassembles into a blob (`lib/upload-image.ts`,
four chunks in flight, cached per page, with upload originals also cached in the browser for seven days), and the web console makes the thumbnail itself (createImageBitmap
+ canvas → a ≤720 px JPEG data URL, kept in the persisted query cache). The
host decodes nothing — a small PNG declaring a huge size cost it gigabytes,
and it had no webp decoder; a `thumb` field from an older page is ignored. The viewer fits the screen; pinch, wheel, `+` / `-` or the size button
zoom (`1` actual size, `0` fit), then drag or the arrow keys pan
(`use-image-zoom.ts`, trace `image-zoom`). Fitted, ← / → or a sideways swipe
step through a message's images. Tap / Esc / × close. Its controls are dark
chips, readable on a white screenshot; the blurred thumbnail stands in until the original arrives. A
thumbnail that fails while the link is still coming up retries with backoff;
Only the host's "no longer on the host" shows 已过期, other failures show 重试
(tap reloads). Images embedded base64 in a Claude transcript — pasted at the
desk (`[Image #1]` + image block) or returned by a tool (Read of a .png,
browser screenshots) — become refs on the message (`images`:
`<line byte offset>.<nth image in that line>`, `agent_claude.go`) and are
read with `session.image {id, ref, offset}` (`remote_image.go`),
which re-reads that one line and answers like `upload.get`; tool images load
only once the call is opened. A path link to such an image in a reply (`/tmp/…/scratchpad/x.png`)
opens the same embedded copy through `session.file` when the path is outside
the session's roots (`session_file_transcript.go`).
