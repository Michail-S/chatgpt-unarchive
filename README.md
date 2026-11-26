# ChatGPT Bulk Unarchive

A zero-dependency JavaScript snippet that unarchives **all** archived ChatGPT conversations in one run, directly from your browser's DevTools.

ChatGPT only offers one-at-a-time unarchiving in its UI, and "Archive all chats" has no bulk undo. If you accidentally archived hundreds or thousands of chats (or want them back for any reason), restoring them by hand is slow, and OpenAI's own rate limiter kicks in after just a handful of rapid manual clicks. This script automates the same action at a safe, fixed pace.

> **AI-generated:** This script and this README were written with AI assistance (Lumo, Proton), based on reverse-engineering and community-documented endpoints from open-source ChatGPT export/backup tools. It was tested and debugged on a real account with ~2800 archived chats before publication.

---

## What it does

1. Lists every archived conversation via ChatGPT's internal API (`/backend-api/conversations?is_archived=true`, paginated).
2. Shows you the total count and estimated runtime, and asks for confirmation.
3. Unarchives each chat one by one with a fixed delay between requests.
4. Prints live progress: `250/1425 (17.5%) — 240 unarchived so far | 8 failed | ETA 42m 13s`.
5. Finishes with a summary and saves any chat that still failed to `window.__unarchiveFailures`.

**It cannot delete chats or modify content.** The only thing it sends is `is_archived: false`.

## How to run

1. Open [chatgpt.com](https://chatgpt.com) and log in.
2. Press `F12` → **Network** tab → type `backend-api` in the filter box.
3. Click any request → **Request Headers** → copy the long `eyJ...` string after `Bearer ` in the `authorization` header.
   - Team/Enterprise workspaces: also copy the `chatgpt-account-id` header value.
4. Press `F12` → **Sources** → **Snippets** → `+ New snippet` → paste the script.
5. Paste your token into `CONFIG.TOKEN` (and `CONFIG.ACCOUNT_ID` if applicable).
6. Press `Ctrl+Enter` to run. Watch the **Console** tab.

Tokens expire after a few hours. For long runs, grab a fresh token right before starting; if the token dies mid-run, the script stops cleanly and keeps all progress — re-run with a new token to continue.

## Configuration

| Setting | Default | Purpose |
|---|---|---|
| `PER_CHAT_DELAY_MS` | `1500` | Delay between unarchive requests. Do not lower: OpenAI rate-limits unarchive actions aggressively. |
| `RATE_LIMIT_WAIT_MS` | `30000` | Cooldown when the API returns `429 Too many requests`, followed by exactly one retry. |
| `FETCH_TIMEOUT_MS` | `30000` | Aborts hung requests so the run never stalls silently. |
| `NETWORK_MAX_RETRIES` | `3` | Retries per request when the connection itself drops (VPN/proxy failures, timeouts). |
| `PAGE_SIZE` | `100` | Conversations per listing request. |
| `LOG_EVERY` | `25` | Print a progress line every N chats. |
| `RETRY_FAILED_PASS` | `true` | One extra paced pass over chats that failed. |

## Runtime estimate

Listing takes seconds. Unarchiving is paced at 1.5s per chat:

| Chats | Approx. time |
|---|---|
| 100 | ~3 min |
| 1000 | ~27 min |
| 2800 | ~1h 15m |
| 5000 | ~2h 5m |

You can stop and re-run at any point: already-unarchived chats leave the listing automatically, so each run resumes where the last one ended.

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `401` | Token expired or mistyped | Copy a fresh token from the Network tab and re-run |
| `429` spam in the log | Too-frequent requests | Don't lower the delays; increase `PER_CHAT_DELAY_MS` to 2000+ |
| `ERR_PROXY_CONNECTION_FAILED` | VPN/proxy dropped mid-run | Stabilize or disconnect the proxy; the script retries, but a dead proxy for minutes will exhaust retries |
| Nothing happens after paste | Chrome blocked console paste | Type `allow pasting` in the console first, or use a Snippet (recommended) |
| `unexpected listing response` | OpenAI changed the internal API | Open an issue; this API is undocumented and changes without notice |

## Security notes

- **Never commit or share your bearer token.** It grants access to your account.
- The script runs entirely in your browser. Nothing is sent anywhere except chatgpt.com.
- Prefer pasting the token into a Snippet you keep locally rather than saving it in any file that gets synced or committed.

## Disclaimer

This tool uses ChatGPT's undocumented internal web API and is not affiliated with or endorsed by OpenAI. It falls outside the intended use of the interface and may break at any time when OpenAI changes their endpoints. Use at your own risk. Archive your data via Settings → Data controls → Export if you need a durable backup — this script only restores visibility of chats, it does not export them.

## Credits

- Endpoint knowledge drawn from community reverse-engineering projects, notably [everything-chatgpt](https://github.com/terminalcommandnewsletter/everything-chatgpt) and open-source ChatGPT export tools ([c4nc's backup gist](https://gist.github.com/c4nc/c7f2e79adc5c9d70adf10af9cdd1f8c6), [netr0m/chatgpt-exporter](https://github.com/netr0m/chatgpt-exporter)).
- Rate-limit behavior informed by reports in [openai/codex issue #46475](https://github.com/openai/codex/issues/46475).
- Script authored with AI assistance (Lumo by Proton) and debugged on a real-world batch of ~2800 chats.

## License

[LICENSE](LICENSE).
