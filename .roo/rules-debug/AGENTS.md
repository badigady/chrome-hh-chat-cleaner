# Debug notes (project-specific)

## Logs

- Everything is logged to the page console (F12) with prefix `[hh]`: start + which world ran, every caught list response (status, page path), per-batch summary (chats in response, found count, to-leave, matched-but-blocked), leave progress and outcome.
- `dbg()` lines are gated by `DEBUG` (`src/cleaner.js:112`), which is **off by default** and reads the page URL: open `https://hh.ru/chat?hhCleanerDebug` (or set `DEBUG = true` in the source) to get them. `console.log`/`console.warn` lines (leave results, interruptions, skipped batches) print regardless.
- The startup line reports the execution world: "изолированный мир" vs "главный мир" via `chrome.runtime.id` presence (`src/cleaner.js:660-663`, so it needs the debug flag on). It is your first diagnostic: see "worlds" below.

## Why the extension silently does nothing (in order of likelihood)

1. **Wrong world.** Hooks are installed at `document_start` in the content script declared with `world: "MAIN"` (`manifest.json:16-23`). The XHR hook only works where the browser actually runs it in the page's main world (Chrome, Edge). If the browser ignores `world: "MAIN"`, the script runs in the ISOLATED world, the site's XHR/fetch objects are different ones, **no hook ever fires and the extension is completely inert — with no error**, only the startup log saying "изолированный мир". Check that line first (with `?hhCleanerDebug` on). That line is decided by the presence of `window.chrome.runtime.id`: its presence means the script runs in the extension's isolated world (`src/cleaner.js:660-663`).
2. **Not a chat page.** `processBatch` bails unless `data.__hhOnChatPage` is true (`src/cleaner.js:359-372`); the flag is set from `isChatPage()` at send time (`src/cleaner.js:606, 646`). A request not originating from the chat page is skipped ("не уверен") — it is **not** queued and shows **no toast**: green "не найдено чатов" means "looked and found nothing", never "did not look".
3. **Queue coalescing.** Only one batch runs at a time (`running = true`); batches arriving mid-run are pushed into `pending[]` (`src/cleaner.js:374-386`) and drained by `finishBatch()` (`src/cleaner.js:428-434`), which is the single place that clears `running` — success, network error and parse error all go through it. Queue over `PENDING_MAX` (20) drops the incoming batch with a log line; this looks like dropped work by design.
4. **Blocked chats.** If chats match a reason but the server doesn't allow leaving them (no `LEAVE_CHAT` in `operations.allowed`), they are never sent — `canLeave === false` with non-empty `reasons` is a normal state, not an error; the per-batch debug line reports the count (`src/cleaner.js:455-458`).
5. **Server response not 2xx / not JSON.** The hooks skip non-2xx statuses and unparseable bodies (`src/cleaner.js:586-600, 638-652`) — "не уверен", batch untouched.

## Verifying results

- The leave POST answer IS the truth the extension uses: `applied` is the count of ids accepted by the API (`src/cleaner.js:315-352`). Re-posting an already-left chat returns 200 with the same `applied` body (idempotent, verified 2026-10-09, `docs/bulk-leave.md` §4.1.1). The extension **does not re-read the chat list** to verify — a human reading "916 → 913" during a live session is an observation, not automatic extension code.
- Toast after a batch (`src/cleaner.js:455-496`): red `V.leftMessage(n)` when `applied > 0`, green `V.NO_CHATS_MESSAGE` (1 s) when nothing matched, yellow "покидание остановлено…" when nothing was left and the loop broke. An interruption is **always visible**: red gets "…; остановлено: <ошибка>; ещё N чатов не отправлено", and the same numbers go to `console.warn`. So "20 left" on 100 candidates plus a stop note is an honest partial result, never a silent half-done pass.
- Chunk bookkeeping: `sentChunks` counts only successful POSTs, so `notSentCount = total − LEAVE_CHUNK × (sentChunks + 1)` (`src/cleaner.js:407-421`). If the numbers look off, check that the failing chunk is the one counted as sent.
- A "no chats to leave" toast can be a **false negative** if resources weren't accumulated correctly (the 2026-10-09 bug: last-page-only resources → 0 findings on 915 items). Resources accumulate in one `scan` for the whole page lifetime (`src/cleaner.js:391-404`), which is what closes that bug; if you suspect it again, feed the captured pages through `V.newScan()` + `V.accumulatePage()` and check `V.listReasons(item, scan.resources)` per chat before trusting the verdict: a missing resource key → `listReasons` returns empty → the chat is not left.
- `GET /chat_data?chatId=...` still returns 200 for a left chat — do not use chat detail to verify leaving.

## Environment

- Auth is the browser's own session cookies on hh.ru (`credentials: 'include'`); no tokens needed. Reproducing server behavior requires a logged-in Chrome profile on `hh.ru/chat`.
- `window.globalServiceVars` is injected by the page; in a fresh/framed context it may be absent — all reads go through `serviceVars()` (`src/cleaner.js:134-149`, key `"chatik"` or any areaId entry) and stay defensive: `getXsrf` then yields an empty token, `apiBase()` falls back to `https://chatik.hh.ru`. A rejected `apiHost` (not an https hh-zone host matching the page) logs a `console.warn` — if leave POSTs 404, look for that line first.
- `_xsrf` is re-read after every non-2xx POST (`forgetXsrf()` in `postJSON`, `src/cleaner.js:193, 208-213`), so a repeated 403 after a re-login in the same tab is not a stale-token artifact of the extension.
- `types/global.d.ts` exists only for the `tsc -p jsconfig.json` pass; runtime behavior is unaffected by it.