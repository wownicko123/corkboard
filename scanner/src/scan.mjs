// Corkboard's free scanner. Lets the Corkboard website ask a low-cost Claude model without any visitor key.
//
// There is NO API key in this project. Netlify AI Gateway supplies the Claude credentials at run time
// (new Anthropic() reads the injected ANTHROPIC_API_KEY / ANTHROPIC_BASE_URL). Usage is billed to the
// Netlify team's credits, so everything here exists to keep that bounded:
//   - only the Corkboard site's origin may call it
//   - only Corkboard's three prompts are accepted (recognised by their fixed opening and marker text)
//   - the model, the output size and the image count are fixed here, not by the caller
//   - daily caps per visitor and for the whole site (counters in Netlify Blobs, keyed by a hashed address)
import { createHash } from "node:crypto";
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

// The only prompts this endpoint will run: each must start with Corkboard's own opening and carry its marker.
const TASKS = [
  { name: "read", opening: "You are reading a restaurant wine list from photos", marker: "[[NO_WINE_LIST]]", images: true, maxTokens: 3500 },
  { name: "pair", opening: "You are Corkboard's resident sommelier", marker: '"role":"safe"', images: false, maxTokens: 1200 },
  { name: "enrich", opening: "You are a concise wine reference", marker: '"whereToBuy"', images: false, maxTokens: 500 },
];
const PAIR_THINK_MAX_TOKENS = 3000;    // room for thinking as well as the answer, only when a pairing asks to think
const MAX_PROMPT_CHARS = 30000;
const MAX_IMAGES = 8;
const MAX_IMAGE_CHARS = 2_400_000;      // base64 characters per image (about 1.8 MB)
const MAX_BODY_CHARS = 5_800_000;       // Netlify's own limit is 6 MB
const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

const memory = new Map();               // used only if Blobs cannot be reached
// Counts one use against a cap. Also says how many uses remain afterwards, so no second read is needed.
async function take(store, key, limit) {
  try {
    const used = Number((await store.get(key)) || 0);
    if (used >= limit) return { ok: false, left: 0 };
    await store.set(key, String(used + 1));
    return { ok: true, left: Math.max(0, limit - used - 1) };
  } catch {
    const used = memory.get(key) || 0;
    if (used >= limit) return { ok: false, left: 0 };
    memory.set(key, used + 1);
    return { ok: true, left: Math.max(0, limit - used - 1) };
  }
}

// How many uses remain under a cap, without counting one.
async function peek(store, key, limit) {
  let used;
  try { used = Number((await store.get(key)) || 0); } catch { used = memory.get(key) || 0; }
  return Math.max(0, limit - used);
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

  return async (req, context) => {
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

    // Daily caps. Addresses are hashed with the date, so no raw address is stored and nothing links one day to the next.
    const day = new Date().toISOString().slice(0, 10);
    const address = context?.ip || req.headers.get("x-nf-client-connection-ip") || "unknown";
    const visitor = createHash("sha256").update(`${day}|${address}|corkboard`).digest("hex").slice(0, 24);
    const cap = limits();
    const store = openStore();
    const keys = {
      siteCalls: [`${day}/site/calls`, cap.callsPerDay],
      visitorCalls: [`${day}/v/${visitor}/calls`, cap.callsPerVisitor],
      visitorReads: [`${day}/v/${visitor}/reads`, cap.readsPerVisitor],
      siteReads: [`${day}/site/reads`, cap.readsPerDay],
    };
    // What this visitor can still do today: the smaller of their own allowance and the site's.
    // A read is also a call, so reads can never exceed calls. Counters already taken are not read again.
    const remaining = async (known) => {
      const [sc, vc, vr, sr] = await Promise.all(Object.entries(keys).map(([name, [key, limit]]) => known[name] ?? peek(store, key, limit)));
      const calls = Math.min(sc, vc);
      return { reads: Math.min(vr, sr, calls), calls };
    };
    const known = {};
    const count = async (name) => {
      const result = await take(store, ...keys[name]);
      known[name] = result.left;
      return result.ok;
    };
    const refuse = async (scope) => json({ error: "daily_limit", scope, left: await remaining(known) }, 429);
    if (!(await count("siteCalls"))) return refuse("site");
    if (!(await count("visitorCalls"))) return refuse("visitor");
    if (task.images) {
      if (!(await count("visitorReads"))) return refuse("visitor");
      if (!(await count("siteReads"))) return refuse("site");
    }
    const left = await remaining(known);

    const content = images.map((image) => ({ type: "image", source: { type: "base64", media_type: image.media_type, data: image.data } }));
    content.push({ type: "text", text: prompt });
    try {
      // Claude Haiku 5.5 thinks by default and thinking counts toward max_tokens. These tasks are short and fixed,
      // so thinking is turned off to keep each answer inside its cap and the cost low. The one exception is a pairing
      // that asks to think: low effort, with a larger cap.
      const modelId = model();
      const params = { model: modelId, max_tokens: task.maxTokens, messages: [{ role: "user", content }] };
      if (/^claude-haiku-5-5/.test(modelId)) {
        if (body.think === true && task.name === "pair") {
          params.output_config = { effort: "low" };
          params.max_tokens = PAIR_THINK_MAX_TOKENS;
        } else {
          params.thinking = { type: "disabled" };
        }
      }
      const message = await makeClient().messages.create(params);
      const text = (message.content || []).filter((b) => b.type === "text").map((b) => b.text).join("");
      if (message.stop_reason === "refusal") return json({ error: "refused" }, 422);
      return json({ text, truncated: message.stop_reason === "max_tokens", task: task.name, left });
    } catch (e) {
      const status = Number(e?.status) || 0;
      console.error("claude call failed", status, String(e?.message || e).slice(0, 300));
      return json({ error: status === 429 || status === 529 ? "busy" : "upstream" }, status === 429 || status === 529 ? 503 : 502);
    }
  };
}

export default createHandler();

// Burst protection from Netlify itself, on top of the daily counters above.
export const config = {
  path: "/api/scan",
  method: ["POST", "OPTIONS"],
  rateLimit: { windowLimit: 30, windowSize: 60, aggregateBy: ["ip", "domain"] },
};
