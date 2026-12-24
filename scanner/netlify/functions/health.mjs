// Says whether the scanner can reach Claude, with no secret values.
const env = (k) => (typeof Netlify !== "undefined" ? Netlify.env.get(k) : undefined) ?? process.env[k];
export default async () => Response.json(
  { ok: true, ai: !!(env("ANTHROPIC_API_KEY") || env("ANTHROPIC_BASE_URL")), gateway: !!env("ANTHROPIC_BASE_URL"), model: env("CLAUDE_MODEL") || "claude-haiku-5-5" },
  { headers: { "Cache-Control": "no-store" } },
);
export const config = { path: "/api/health", method: "GET" };
