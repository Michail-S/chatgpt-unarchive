/*
 * ChatGPT Bulk Unarchive — zero dependencies, runs in DevTools.
 *
 * HOW TO RUN
 *   1. Open chatgpt.com, log in.
 *   2. F12 → Network tab → filter "backend-api" → click any request →
 *      Request Headers → copy the long "eyJ..." string after "Bearer ".
 *      (If you use a Team/Enterprise workspace: also copy "chatgpt-account-id".)
 *   3. F12 → Sources tab → Snippets → + New snippet → paste this file.
 *   4. Paste your token into CONFIG.TOKEN below.
 *   5. Ctrl+Enter to run. Watch the Console tab for progress.
 *
 * SAFETY
 *   - Only flips is_archived → false. It cannot delete chats or alter content.
 *   - Resume any time: already-unarchived chats leave the listing automatically,
 *     so re-running continues where you left off.
 *   - Uses ChatGPT's undocumented internal API; OpenAI changes it without
 *     notice, so this can break at any time.
 *
 * RATE LIMITING (do not tune down)
 *   PER_CHAT_DELAY_MS paces the PATCH requests; RATE_LIMIT_WAIT_MS is the
 *   cooldown when the API answers 429 "Too many requests", followed by
 *   exactly one retry. OpenAI starts rate-limiting unarchive actions after
 *   just a handful of rapid manual clicks, so keep these values.
 *
 * NETWORK RESILIENCE
 *   Dropped connections (ERR_PROXY_CONNECTION_FAILED, timeouts, etc.) are
 *   treated as temporary: up to NETWORK_MAX_RETRIES attempts with a growing
 *   wait, then the chat is marked failed and the run continues. A dead proxy
 *   no longer crashes the whole batch.
 */

// ─────────────────────────── CONFIG ───────────────────────────

const CONFIG = {
  TOKEN: 'PASTE_YOUR_TOKEN_HERE', // Bearer token, see "HOW TO RUN" above
  ACCOUNT_ID: '',                 // chatgpt-account-id header; '' for personal accounts

  PAGE_SIZE: 100,                 // conversations per listing request (API max)
  PER_CHAT_DELAY_MS: 1500,        // pacing between unarchive requests — DO NOT LOWER
  RATE_LIMIT_WAIT_MS: 30000,      // 429 cooldown before the single retry — DO NOT LOWER
  FETCH_TIMEOUT_MS: 30000,        // abort requests that hang (the original silent-stall bug)
  NETWORK_MAX_RETRIES: 3,         // attempts per request when the network itself fails
  NETWORK_WAIT_MS: 10000,         // base wait between network-failure retries (grows each time)
  LOG_EVERY: 25,                  // print a progress line every N chats
  RETRY_FAILED_PASS: true,        // one paced retry pass for chats that errored
};

// ─────────────────────── STATS / STATE ────────────────────────

const stats = { found: 0, ok: 0, failed: 0, limited: 0, netRetries: 0, startedAt: 0 };
const failures = [];
window.__unarchiveFailures = failures; // inspectable in the console after the run

// ─────────────────────────── HELPERS ──────────────────────────

const log = (...a) => console.log(`[${new Date().toLocaleTimeString()}]`, ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function headers() {
  const h = {
    authorization: `Bearer ${CONFIG.TOKEN}`,
    'content-type': 'application/json',
  };
  if (CONFIG.ACCOUNT_ID) h['chatgpt-account-id'] = CONFIG.ACCOUNT_ID;
  return h;
}

// Single fetch attempt with a hard timeout so a hanging request can never
// stall the whole run silently again (that was the original bug).
async function timedFetch(url, opts = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), CONFIG.FETCH_TIMEOUT_MS);
  try {
    return await fetch(url, { ...opts, signal: ctrl.signal, credentials: 'include' });
  } finally {
    clearTimeout(t);
  }
}

// fetch + retry loop for NETWORK failures only (proxy drops, timeouts).
// Deliberately does NOT touch HTTP status handling — 429 pacing stays exact.
async function fetchWithNetRetry(url, opts, what) {
  let lastErr = null;
  for (let attempt = 1; attempt <= CONFIG.NETWORK_MAX_RETRIES + 1; attempt++) {
    try {
      return await timedFetch(url, opts);
    } catch (err) {
      lastErr = err;
      if (attempt > CONFIG.NETWORK_MAX_RETRIES) break;
      const wait = CONFIG.NETWORK_WAIT_MS * attempt;
      stats.netRetries++;
      log(`network error during ${what} (attempt ${attempt}/${CONFIG.NETWORK_MAX_RETRIES + 1}) — waiting ${wait / 1000}s and retrying… (${err.message || err})`);
      await sleep(wait);
    }
  }
  throw lastErr;
}

function fmtDur(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`;
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}

// Decode the JWT payload to check the token's expiry before doing anything.
// Returns remaining lifetime in ms, or null if unreadable.
function tokenExpiresInMs() {
  try {
    const part = CONFIG.TOKEN.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const payload = JSON.parse(atob(part));
    return payload.exp * 1000 - Date.now();
  } catch {
    return null; // unreadable token: warn but don't block
  }
}

// ───────────────────────── API CALLS ──────────────────────────

async function listArchivedPage(offset) {
  const url =
    `/backend-api/conversations?is_archived=true` +
    `&limit=${CONFIG.PAGE_SIZE}&offset=${offset}&order=updated`;
  const res = await fetchWithNetRetry(url, { headers: headers() }, `listing at offset ${offset}`);
  if (res.status === 401) throw new Error('token rejected or expired (401). Grab a fresh token and re-run.');
  if (!res.ok) throw new Error(`listing failed at offset ${offset}: HTTP ${res.status}`);
  const data = await res.json();
  if (!Array.isArray(data.items)) throw new Error(`unexpected listing response at offset ${offset}`);
  return data;
}

async function unarchive(id) {
  const res = await fetchWithNetRetry(
    `/backend-api/conversation/${id}`,
    {
      method: 'PATCH',
      headers: headers(),
      body: JSON.stringify({ is_archived: false }),
    },
    `unarchive ${id}`
  );
  return res.status;
}

// One unarchive attempt with the exact original pacing:
// on 429 → wait RATE_LIMIT_WAIT_MS → single retry.
async function unarchiveWithPacing(id) {
  let status = await unarchive(id);
  if (status === 429) {
    stats.limited++;
    log(`rate limited (429) — cooling down ${CONFIG.RATE_LIMIT_WAIT_MS / 1000}s, then retrying once…`);
    await sleep(CONFIG.RATE_LIMIT_WAIT_MS);
    status = await unarchive(id);
  }
  return status;
}

// ──────────────────────────── MAIN ────────────────────────────

(async () => {
  try {
    log('ChatGPT bulk unarchive starting');

    // 0) sanity checks --------------------------------------------------
    if (!CONFIG.TOKEN || CONFIG.TOKEN.includes('PASTE_YOUR')) {
      return log('ABORT: set CONFIG.TOKEN first (Network tab → any backend-api request → authorization header).');
    }
    const ttl = tokenExpiresInMs();
    if (ttl !== null && ttl <= 0) {
      return log('ABORT: this token is already expired. Grab a fresh one from the Network tab.');
    }
    if (ttl !== null && ttl < 3 * 3600 * 1000) {
      log(`NOTE: token expires in ${fmtDur(ttl)} — it may die mid-run on large batches. That is fine: progress is kept, just re-run with a fresh token.`);
    }

    // 1) LIST every archived conversation ------------------------------
    log('collecting archived chats…');
    const ids = new Set();
    let offset = 0;
    let pages = 0;
    let lastFirstId = null;

    while (true) {
      const page = await listArchivedPage(offset);
      pages++;
      if (page.items.length === 0) break;

      // Guard against the API serving the same page forever (drift loop).
      const first = page.items[0].id;
      if (first === lastFirstId) break;
      lastFirstId = first;

      page.items.forEach((c) => ids.add(c.id));

      const totalStr = typeof page.total === 'number' ? ` / ${page.total}` : '';
      log(`  page ${pages}: ${ids.size} collected${totalStr}`);

      if (typeof page.total === 'number' && ids.size >= page.total) break;
      offset += page.items.length; // advance by the real page size, not an assumed one
    }

    stats.found = ids.size;
    if (stats.found === 0) return log('no archived chats found — nothing to do.');

    const estPerChat = CONFIG.PER_CHAT_DELAY_MS + 250; // measured-ish planning figure
    if (!confirm(
      `Unarchive ${stats.found} archived chats?\n\n` +
      `Estimated time: ~${fmtDur(stats.found * estPerChat)}\n\n` +
      `Keep this tab open. Start?`
    )) {
      return log('aborted by user.');
    }

    // 2) UNARCHIVE with fixed pacing -------------------------------------
    const list = [...ids];
    stats.startedAt = performance.now();

    for (const [i, id] of list.entries()) {
      const n = i + 1;

      // Network errors are already retried inside fetchWithNetRetry; if all
      // attempts fail, mark the chat failed and KEEP GOING.
      let status = null;
      try {
        status = await unarchiveWithPacing(id);
      } catch (err) {
        stats.failed++;
        failures.push(id);
        log(`${n}/${stats.found} ${id} — NETWORK FAILED after retries, skipping (${err.message || err})`);
        await sleep(CONFIG.PER_CHAT_DELAY_MS);
        continue;
      }

      if (status === 401) {
        log('token expired mid-run. Everything done so far is kept — refresh the token and re-run.');
        break;
      }

      if (status >= 200 && status < 300) {
        stats.ok++;
      } else {
        stats.failed++;
        failures.push(id);
      }

      const milestone =
        n % CONFIG.LOG_EVERY === 0 ||
        n === stats.found ||
        status === 429;

      if (milestone) {
        const elapsed = performance.now() - stats.startedAt;
        const eta = (elapsed / n) * (stats.found - n);
        log(
          `${n}/${stats.found} (${((n / stats.found) * 100).toFixed(1)}%) — ` +
          `${stats.ok} unarchived so far | ${stats.failed} failed | ` +
          `ETA ${fmtDur(eta)} | running ${fmtDur(elapsed)}`
        );
      }

      if (n < stats.found) await sleep(CONFIG.PER_CHAT_DELAY_MS);
    }

    // 3) ONE RETRY PASS over failures (identical pacing rules) ----------
    if (CONFIG.RETRY_FAILED_PASS && failures.length > 0) {
      log(`retrying ${failures.length} failed chat(s), same pacing…`);
      const retry = [...failures];
      failures.length = 0;
      stats.failed = 0;

      for (const [i, id] of retry.entries()) {
        let status = null;
        try {
          status = await unarchiveWithPacing(id);
        } catch (err) {
          status = 0; // non-HTTP failure: counts as failed
        }
        if (status >= 200 && status < 300) stats.ok++;
        else {
          stats.failed++;
          failures.push(id);
        }
        log(`  retry ${i + 1}/${retry.length}: ${status >= 200 && status < 300 ? 'OK' : 'FAILED ' + status}`);
        await sleep(CONFIG.PER_CHAT_DELAY_MS);
      }
    }

    // 4) SUMMARY ----------------------------------------------------------
    const duration = performance.now() - stats.startedAt;
    log('────────── DONE ──────────');
    log(
      `unarchived ${stats.ok}/${stats.found} | failed ${stats.failed} | ` +
      `429 events ${stats.limited} | network retries ${stats.netRetries} | ` +
      `pages ${pages} | duration ${fmtDur(duration)}`
    );
    if (failures.length > 0) {
      log(`still failing: ${failures.length} — saved in window.__unarchiveFailures. These may need a fresh token, a stable connection, or manual unarchive.`);
    }
    log('refresh the page (Ctrl+F5) — the chats are back in your sidebar.');
  } catch (e) {
    log('UNEXPECTED ERROR:', e && e.message ? e.message : e);
    log(`progress so far: ${stats.ok} unarchived. Re-run to continue where you left off.`);
  }
})();
