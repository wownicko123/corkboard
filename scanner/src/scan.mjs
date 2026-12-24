// Corkboard's free scanner. Lets the Corkboard website ask a low-cost Claude model without any visitor key.
//
// There is NO API key in this project. Netlify AI Gateway supplies the Claude credentials at run time
// (new Anthropic() reads the injected ANTHROPIC_API_KEY / ANTHROPIC_BASE_URL). Usage is billed to the
// Netlify team's credits, so everything here exists to keep that bounded:
//   - only the Corkboard site's origin may call it
//   - only requests that open like one of Corkboard's three prompts are accepted. That keeps casual use out; it
//     is not a lock, so the caps and the budget below are what bound the cost
//   - the model, the output size and the image count are fixed here, not by the caller
//   - daily caps per visitor and for the whole site (counters in Netlify Blobs, keyed by a hashed address,
//     read with strong consistency and written conditionally so they cannot be outrun)
//   - a monthly budget in Netlify credits: the worst case is set aside before the model is called and replaced
//     by the real cost afterwards, so model calls and their run time cannot pass it
import { createHash, randomUUID } from "node:crypto";
import { getStore } from "@netlify/blobs";
import Anthropic from "@anthropic-ai/sdk";

const env = (k) => (typeof Netlify !== "undefined" ? Netlify.env.get(k) : undefined) ?? process.env[k];
const num = (k, fallback) => { const n = Number(env(k)); return Number.isFinite(n) && n >= 0 ? n : fallback; };

export const DEFAULT_MODEL = "claude-haiku-5-5";
const model = () => env("CLAUDE_MODEL") || DEFAULT_MODEL;
const allowedOrigins = () => (env("ALLOWED_ORIGINS") || "https://wownicko123.github.io").split(",").map((s) => s.trim()).filter(Boolean);
export const limits = () => ({
  readsPerVisitor: num("READS_PER_VISITOR_PER_DAY", 6),   // wine-list photo reads per visitor per day
  callsPerVisitor: num("CALLS_PER_VISITOR_PER_DAY", 40),  // all requests per visitor per day
  readsPerDay: num("READS_PER_DAY", 40),                  // photo reads for everyone per day
  callsPerDay: num("CALLS_PER_DAY", 200),                 // all requests for everyone per day
});

// What this endpoint will run: a prompt must start with one of Corkboard's own openings and carry its marker.
const TASKS = [
  { name: "read", opening: "You are reading a restaurant wine list from photos", marker: "[[NO_WINE_LIST]]", images: true, maxTokens: 3500 },
  { name: "pair", opening: "You are Corkboard's resident sommelier", marker: '"role":"safe"', images: false, maxTokens: 1200 },
  { name: "enrich", opening: "You are a concise wine reference", marker: '"whereToBuy"', images: false, maxTokens: 500 },
];
const MAX_PROMPT_CHARS = 30000;
const MAX_IMAGES = 8;
const MAX_IMAGE_CHARS = 2_400_000;      // base64 characters per image (about 1.8 MB)
const MAX_BODY_CHARS = 5_800_000;       // Netlify's own limit is 6 MB
const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

// Money is counted in whole micro-credits. AI use costs 180 credits per US dollar, so a price of $1 per million
// tokens is 180 micro-credits per token. Function time costs 10 credits per GB-hour and this function has 1 GB
// and at most 60 seconds, which is 25/9 micro-credits per millisecond.
const rate = (inputUsd, outputUsd) => ({ input: Math.round(inputUsd * 180), output: Math.round(outputUsd * 180) });
const PRICES = [
  { id: /^claude-haiku-5-5(-\d{8})?$/, ...rate(0.1, 0.5), long: { above: 100_000, ...rate(0.5, 2.5) } },
];
const DEAREST = rate(8, 40);            // any model id not listed above, so a changed CLAUDE_MODEL is never undercounted
const MICRO = 1_000_000;
const MAX_RUN_MS = 60_000;
const SETTLE_MS = 500;                  // allowance for the run time that is left after the measurement is taken
const MODEL_DEADLINE_MS = 52_000;       // from the start of the request: leaves time to record the cost before the 60 second limit
const RETRY_WITHIN_MS = 8000;           // a quick "busy" answer is worth one more try, a slow one is not
// Error answers that certainly cost nothing. Any other failure (a timeout, a broken connection, a gateway that lost
// the answer) may have been billed.
const unbilled = (status) => (status >= 400 && status < 500 && status !== 408 && status !== 499) || status === 500 || status === 503 || status === 529;
const worthRetrying = (status) => status === 429 || status === 500 || status === 503 || status === 529;
const IMAGE_TOKENS = 5000;              // no image can count for more input tokens than this
const OVERHEAD_TOKENS = 100;            // the message wrapping the API adds around the prompt
const computeMicro = (ms) => Math.ceil((ms * 25) / 9);
export function tokenMicro(modelId, inputTokens, outputTokens) {
  let price = PRICES.find((p) => p.id.test(modelId)) || DEAREST;
  if (price.long && inputTokens > price.long.above) price = price.long;
  return inputTokens * price.input + outputTokens * price.output;
}
export const worstCaseMicro = (modelId, prompt, imageCount, maxTokens) =>
  tokenMicro(modelId, Buffer.byteLength(prompt, "utf8") + IMAGE_TOKENS * imageCount + OVERHEAD_TOKENS, maxTokens) + computeMicro(MAX_RUN_MS);
// The real token cost of an answer, or null when the usage figures are missing or unreadable.
function usageMicro(modelId, usage) {
  const parts = [usage?.input_tokens, usage?.output_tokens, usage?.cache_creation_input_tokens ?? 0, usage?.cache_read_input_tokens ?? 0];
  if (!parts.every((n) => Number.isSafeInteger(n) && n >= 0)) return null;
  const [input, output, cacheWrite, cacheRead] = parts;
  return tokenMicro(modelId, input + cacheWrite + cacheRead, output);
}

export const budget = () => ({
  microPerPeriod: Math.floor(num("CREDITS_PER_MONTH", 250) * MICRO),
  startDay: Math.min(28, Math.max(1, Math.floor(num("PERIOD_START_DAY", 4)))),   // set this to the Netlify billing day
});
// The date (UTC) on which the billing period containing this moment began.
export function periodStart(ms, startDay) {
  const d = new Date(ms);
  const month = d.getUTCDate() < startDay ? d.getUTCMonth() - 1 : d.getUTCMonth();
  return new Date(Date.UTC(d.getUTCFullYear(), month, startDay)).toISOString().slice(0, 10);
}
const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);

// Counters live in Netlify Blobs: one record per visitor per day, { calls, reads, scanAt, scanReads, scanId },
// and one "site" record, { day, calls, reads, scans, period, micro, settled }, that holds both today's counts for
// everyone and this billing period's spending. An update reads the record with strong consistency and writes it
// back only if nobody else changed it in between, so quick repeat requests cannot slip under a cap by reading a
// stale count. If the store cannot be reached, or stays contended, the request is refused rather than run uncounted.
const SITE_KEY = "site";
const STORE_TRIES = 5;
const SETTLE_TRIES = 8;
const SCAN_MS = 10 * 60 * 1000;         // one scan is up to SCAN_READS photo reads within this time
const SCAN_READS = 3;
const SETTLED_KEPT = 64;
class StoreBusy extends Error {}
const count = (n) => Math.max(0, Number(n) || 0);
const newId = () => randomUUID().slice(0, 12);

// change(data or null) returns { next, result } to write, or { result } to leave the record alone.
async function update(store, key, change, tries = STORE_TRIES) {
  for (let attempt = 0; attempt < tries; attempt++) {
    let current;
    try { current = await store.getWithMetadata(key, { type: "json", consistency: "strong" }); } catch { throw new StoreBusy(); }
    if (current && !current.etag) throw new StoreBusy();   // without a version tag the write could not be made safe
    const { next, result } = change(current ? current.data : null, !!current);
    if (!next) return result;
    let written;
    try { written = await store.setJSON(key, next, current ? { onlyIfMatch: current.etag } : { onlyIfNew: true }); } catch { throw new StoreBusy(); }
    if (written?.modified) return result;
    await new Promise((done) => setTimeout(done, 15 + Math.random() * 40 * (attempt + 1)));   // someone else wrote first: wait a moment, read again
  }
  throw new StoreBusy();
}

// Counts one call by a visitor, and for a photo read places it in a scan, unless that would pass a cap.
// A read joins the current scan while that is under 10 minutes old and has had fewer than 3 reads, even at the
// read cap. Otherwise it starts a new scan, which is what "reads" counts.
function countVisitor(store, key, isRead, cap, now) {
  return update(store, key, (data) => {
    const rec = { calls: count(data?.calls), reads: count(data?.reads) };
    if (data?.scanId) Object.assign(rec, { scanId: data.scanId, scanAt: data.scanAt, scanReads: data.scanReads });
    const leftOf = (r) => ({ calls: Math.max(0, cap.callsPerVisitor - r.calls), reads: Math.max(0, cap.readsPerVisitor - r.reads) });
    const open = isRead && !!rec.scanId && Math.abs(now - rec.scanAt) < SCAN_MS && rec.scanReads < SCAN_READS;
    if (rec.calls >= cap.callsPerVisitor || (isRead && !open && rec.reads >= cap.readsPerVisitor)) return { result: { ok: false, ...leftOf(rec) } };
    const next = { ...rec, calls: rec.calls + 1 };
    if (open) next.scanReads = rec.scanReads + 1;
    else if (isRead) Object.assign(next, { reads: rec.reads + 1, scanId: newId(), scanAt: now, scanReads: 1 });
    return { next, result: { ok: true, ...leftOf(next), scanId: isRead ? next.scanId : null } };
  });
}

// A photo read that brought no answer does not use up the visitor's scan. The call stays counted, so repeated
// failures still end at the daily cap. Resolves true when the scan had nothing else in it and was taken back.
function giveBackRead(store, key, scanId) {
  return update(store, key, (data) => {
    if (!data || data.scanId !== scanId) return { result: false };      // a newer scan has started since
    const next = { ...data, scanReads: count(data.scanReads) - 1 };
    if (next.scanReads > 0) return { next, result: false };
    delete next.scanId; delete next.scanAt; delete next.scanReads;
    next.reads = Math.max(0, count(data.reads) - 1);
    return { next, result: true };
  });
}

// The site record brought forward to this moment. It only ever moves forward, so a server whose clock is a
// little behind cannot wipe the counts. A record that cannot be understood stops everything: treating it as
// empty would forget what has been spent.
function siteRecord(data, exists, now, startDay) {
  const day = dayOf(now), period = periodStart(now, startDay);
  if (!exists) return { day, calls: 0, reads: 0, scans: [], period, micro: 0, settled: [] };
  const isDate = (d) => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d);
  if (!isDate(data?.day) || !isDate(data.period) || !Number.isSafeInteger(data.micro) || data.micro < 0 || !Number.isSafeInteger(data.calls) || !Number.isSafeInteger(data.reads)) throw new StoreBusy();
  const rec = { ...data, scans: Array.isArray(data.scans) ? data.scans : [], settled: Array.isArray(data.settled) ? data.settled : [] };
  if (day > rec.day) Object.assign(rec, { day, calls: 0, reads: 0, scans: [] });
  if (period > rec.period) Object.assign(rec, { period, micro: 0, settled: [] });
  return rec;
}

// In one write: counts the call for the whole site and sets aside the most it can cost. The site counts a scan
// the first time it sees it, so a scan whose first read it refused cannot be continued past the site's cap.
function reserve(store, { isRead, scanId, cap, money, micro, now }) {
  return update(store, SITE_KEY, (data, exists) => {
    const rec = siteRecord(data, exists, now, money.startDay);
    const leftOf = (r) => ({ calls: Math.max(0, cap.callsPerDay - r.calls), reads: Math.max(0, cap.readsPerDay - r.reads) });
    const newScan = isRead && !rec.scans.includes(scanId);
    if (rec.calls >= cap.callsPerDay || (newScan && rec.reads >= cap.readsPerDay)) return { result: { ok: false, error: "daily_limit", ...leftOf(rec) } };
    if (rec.micro + micro > money.microPerPeriod) return { result: { ok: false, error: "monthly_limit" } };
    const next = { ...rec, calls: rec.calls + 1, micro: rec.micro + micro };
    if (newScan) Object.assign(next, { reads: rec.reads + 1, scans: [...rec.scans, scanId] });
    return { next, result: { ok: true, ...leftOf(next), ticket: { id: newId(), period: next.period, micro, total: next.micro } } };
  });
}

// Replaces a reservation with the real cost. The ticket id is remembered because the Blobs client retries
// requests: a write that landed but looked refused must not be applied a second time. If the period has turned
// over since the reservation, the cost is added to the new period as well, to be on the safe side. droppedScan is
// the id of a scan that was taken back, which then no longer counts for the site either.
function settle(store, ticket, actual, now, startDay, droppedScan) {
  return update(store, SITE_KEY, (data, exists) => {
    const rec = siteRecord(data, exists, now, startDay);
    if (rec.settled.includes(ticket.id)) return { result: rec };
    const micro = rec.period === ticket.period ? Math.max(0, rec.micro - ticket.micro + actual) : rec.micro + actual;
    const next = { ...rec, micro, settled: [...rec.settled, ticket.id].slice(-SETTLED_KEPT) };
    if (droppedScan && rec.scans.includes(droppedScan)) Object.assign(next, { reads: Math.max(0, rec.reads - 1), scans: rec.scans.filter((id) => id !== droppedScan) });
    return { next, result: next };
  }, SETTLE_TRIES);
}

function corsHeaders(origin) {
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "content-type",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin",
    "Cache-Control": "no-store",
  };
}

export function createHandler(deps = {}) {
  const makeClient = deps.makeClient || (() => new Anthropic());
  const openStore = deps.openStore || (() => getStore("usage"));
  const clock = deps.now || Date.now;

  return async (req, context) => {
    const started = clock();
    const origin = req.headers.get("origin") || "";
    const allowed = allowedOrigins().includes(origin);
    const headers = allowed ? corsHeaders(origin) : { "Cache-Control": "no-store" };
    const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...headers, "Content-Type": "application/json" } });

    if (!allowed) return json({ error: "forbidden" }, 403);
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers });
    if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);
    if (!env("ANTHROPIC_API_KEY") && !env("ANTHROPIC_BASE_URL") && !deps.makeClient) return json({ error: "not_configured" }, 503);

    let body;
    try {
      const raw = await req.text();
      if (raw.length > MAX_BODY_CHARS) return json({ error: "too_large" }, 413);
      body = JSON.parse(raw);
    } catch { return json({ error: "bad_request" }, 400); }

    const prompt = typeof body?.prompt === "string" ? body.prompt : "";
    const images = Array.isArray(body?.images) ? body.images : [];
    const task = TASKS.find((t) => prompt.startsWith(t.opening) && prompt.includes(t.marker));
    if (!task || prompt.length > MAX_PROMPT_CHARS) return json({ error: "bad_request" }, 400);
    if (task.images ? images.length < 1 || images.length > MAX_IMAGES : images.length !== 0) return json({ error: "bad_request" }, 400);
    for (const image of images) {
      const okType = IMAGE_TYPES.has(image?.media_type);
      const okData = typeof image?.data === "string" && image.data.length > 0 && image.data.length <= MAX_IMAGE_CHARS && /^[A-Za-z0-9+/=]+$/.test(image.data);
      if (!okType || !okData) return json({ error: "bad_image" }, 400);
    }

    // Daily caps and the monthly budget. Addresses are hashed with the date, so no raw address is stored and nothing
    // links one day to the next.
    const day = dayOf(started);
    const address = context?.ip || req.headers.get("x-nf-client-connection-ip") || "unknown";
    const visitor = createHash("sha256").update(`${day}|${address}|corkboard`).digest("hex").slice(0, 24);
    const cap = limits();
    const money = budget();
    const modelId = model();
    const isRead = task.images;
    const visitorKey = `${day}/visitor/${visitor}`;
    let store, mine, site;
    try {
      try { store = openStore(); } catch { throw new StoreBusy(); }
      // The visitor's own allowance is counted first, so a visitor who is over their cap cannot use up the site's.
      mine = await countVisitor(store, visitorKey, isRead, cap, started);
      if (!mine.ok) return json({ error: "daily_limit", scope: "visitor", left: { reads: Math.min(mine.reads, mine.calls), calls: mine.calls } }, 429);
      site = await reserve(store, { isRead, scanId: mine.scanId, cap, money, micro: worstCaseMicro(modelId, prompt, images.length, task.maxTokens), now: clock() });
    } catch (e) {
      if (!(e instanceof StoreBusy)) throw e;
      if (isRead && mine?.ok) { try { await giveBackRead(store, visitorKey, mine.scanId); } catch { /* the scan stays counted */ } }
      return json({ error: "busy" }, 503);
    }
    if (site.error === "monthly_limit") return json({ error: "monthly_limit", left: { reads: 0, calls: 0 } }, 429);
    // What this visitor can still do today: the smaller of their own allowance and the site's.
    // A read is also a call, so reads can never exceed calls.
    const callsLeft = Math.min(mine.calls, site.calls);
    const left = { reads: Math.min(mine.reads, site.reads, callsLeft), calls: callsLeft };
    if (!site.ok) return json({ error: "daily_limit", scope: "site", left }, 429);

    // Records what the call really cost. tokens is null when that is not known, and then the whole reservation stays.
    // A failure here also leaves the reservation in place, and never loses the answer.
    const { ticket } = site;
    const record = async (tokens, droppedScan = null) => {
      let total = ticket.total, since = ticket.period;
      try {
        const now = clock();
        const actual = tokens === null ? ticket.micro : tokens + computeMicro(Math.min(MAX_RUN_MS, Math.max(0, now - started) + SETTLE_MS));
        const rec = await settle(store, ticket, actual, now, money.startDay, droppedScan);
        total = rec.micro; since = rec.period;
      } catch { console.error("budget: cost not recorded, reservation kept"); }
      console.log(`budget: ${(total / MICRO).toFixed(1)} of ${money.microPerPeriod / MICRO} credits since ${since}`);
    };

    const content = images.map((image) => ({ type: "image", source: { type: "base64", media_type: image.media_type, data: image.data } }));
    content.push({ type: "text", text: prompt });
    // Claude Haiku 5.5 thinks by default and thinking counts toward max_tokens. These tasks are short and fixed,
    // so thinking is turned off to keep each answer inside its cap and the cost low.
    const params = { model: modelId, max_tokens: task.maxTokens, messages: [{ role: "user", content }] };
    if (/^claude-haiku-5-5/.test(modelId)) params.thinking = { type: "disabled" };
    // The SDK's own retries are off, because each attempt can be billed and only one is paid for in the reservation.
    // One more try is made only after a quick error answer that certainly cost nothing.
    let message;
    for (let attempt = 0; !message; attempt++) {
      try {
        message = await makeClient().messages.create(params, { maxRetries: 0, timeout: Math.max(1000, MODEL_DEADLINE_MS - (clock() - started)) });
      } catch (e) {
        const status = Number(e?.status) || 0;
        if (attempt === 0 && worthRetrying(status) && clock() - started < RETRY_WITHIN_MS) {
          await new Promise((done) => setTimeout(done, 500 + Math.random() * 500));
          continue;
        }
        console.error("claude call failed", status, String(e?.name || "Error").slice(0, 60));
        let dropped = false;
        if (isRead) { try { dropped = await giveBackRead(store, visitorKey, mine.scanId); } catch { /* the scan stays counted */ } }
        await record(unbilled(status) ? 0 : null, dropped ? mine.scanId : null);
        const busy = status === 429 || status === 503 || status === 529;
        return json({ error: busy ? "busy" : "upstream" }, busy ? 503 : 502);
      }
    }
    await record(usageMicro(modelId, message?.usage));
    const text = (message?.content || []).filter((b) => b.type === "text").map((b) => b.text).join("");
    if (message?.stop_reason === "refusal") return json({ error: "refused" }, 422);
    return json({ text, truncated: message?.stop_reason === "max_tokens", task: task.name, left });
  };
}

export default createHandler();

// Burst protection from Netlify itself, on top of the counters above.
export const config = {
  path: "/api/scan",
  method: ["POST", "OPTIONS"],
  rateLimit: { windowLimit: 30, windowSize: 60, aggregateBy: ["ip", "domain"] },
};
