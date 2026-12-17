/**
 * Deliberately NOT named ANTHROPIC_API_KEY: Claude Code reads that variable
 * from the shell and would bill this app's usage against your Pro login
 * instead of using Pro. Keep it namespaced to this app and backend-only.
 */
export const LLM_API_KEY = process.env.PORTFOLIO_LLM_API_KEY ?? "";

// Which model is active lives entirely in the llm_models DB table now (see
// llm/registry.ts), not an env var -- editable live via
// PUT /api/llm-models/:id/activate, no redeploy needed.

export const AGENT_MAX_ITERATIONS = Number(process.env.AGENT_MAX_ITERATIONS ?? 6);

// Per-model max_tokens defaults live in code (llm/anthropic/models.ts,
// etc.) as tested facts, not env-configurable -- see that file for why.

// How many times agent.ts retries a single LLM call after a RetryableLlmError
// (rate limit, overload, connection failure) before giving up. 2 matches
// what the Anthropic SDK silently defaulted to before providers started
// disabling their own retrying (maxRetries: 0) in favor of this loggable one.
export const LLM_MAX_RETRIES = Number(process.env.LLM_MAX_RETRIES ?? 2);

// Two scoped tokens instead of one shared secret -- whichever token a
// caller presents IS its scope (no identity/role lookup layer; see the
// README for why a bearer-capability model is proportionate for a small
// fixed set of known callers). MCP_READ_TOKEN grants read-only tools;
// MCP_PROPOSE_TOKEN grants read + propose tools (a strict superset, not a
// separate disjoint scope). No defaults on purpose -- mcp-server.ts
// refuses to start unless both are set, rather than silently running with
// only one scope available.
export const MCP_READ_TOKEN = process.env.MCP_READ_TOKEN ?? "";
export const MCP_PROPOSE_TOKEN = process.env.MCP_PROPOSE_TOKEN ?? "";

// Where agent.ts reaches the MCP server as a client. Docker service name,
// not localhost -- this crosses a container boundary.
export const MCP_SERVER_URL = process.env.MCP_SERVER_URL ?? "http://mcp:4100/mcp";

// How long a proposed action stays approvable before it lazily expires.
export const PENDING_ACTION_TTL_MINUTES = Number(
  process.env.PENDING_ACTION_TTL_MINUTES ?? 30
);

// Separate secret from the MCP tokens on purpose -- this guards a
// different trust boundary (the browser's own calls into the REST API)
// rather than an MCP client connection. Applied to the whole /api router
// (routes/api.ts's requireApiAuth), not just /actions -- it used to be
// scoped narrower (ACTIONS_AUTH_TOKEN) before a security review found
// every other route (settings, mf-universe, profiles, holdings, banks,
// chat, ...) had no auth at all. No default: with CORS now restricted to
// FRONTEND_ORIGIN below, an unset token would otherwise 500 on literally
// every request, which is the right failure mode -- loud, not silently
// open.
export const API_AUTH_TOKEN = process.env.API_AUTH_TOKEN ?? "";

// Browser CORS is locked to this one origin (the frontend's own), not
// reflected from whatever Origin header a request happens to send --
// `origin: true` used to mean literally any website could read responses
// from this API in a visitor's browser. Default matches the documented
// local/Docker setup (README: "Dashboard: http://localhost:3000");
// override if you serve the frontend from somewhere else.
export const FRONTEND_ORIGIN = process.env.FRONTEND_ORIGIN ?? "http://localhost:3000";
