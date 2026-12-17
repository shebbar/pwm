/** Browser calls the host-published API port; Next.js SSR in Docker must use the service name. */
function apiBase(): string {
  const strip = (u: string) => u.replace(/\/$/, "");
  if (typeof window === "undefined") {
    const internal = process.env.API_INTERNAL_URL;
    if (internal) return strip(internal);
  }
  return strip(
    process.env.NEXT_PUBLIC_API_URL || "http://localhost:4000"
  );
}

/** Drop-in replacement for fetch() -- every call in this file goes through
 *  this instead, so every /api/* request carries the bearer token
 *  requireApiAuth (backend routes/api.ts) now checks on the whole router,
 *  not just /actions. Baked into the JS bundle at build time
 *  (NEXT_PUBLIC_API_AUTH_TOKEN, see docker-compose.yml/Dockerfile) -- not
 *  a real secret once shipped to the browser (same caveat this app
 *  already accepts for MCP's shared secret), just enough that a request
 *  can't succeed without it. Same signature and return type as fetch()
 *  itself, so every caller below reads the Response exactly as before --
 *  nothing else about this file changes. */
function apiFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const token = process.env.NEXT_PUBLIC_API_AUTH_TOKEN;
  const headers = new Headers(init.headers);
  if (token) headers.set("Authorization", `Bearer ${token}`);
  return fetch(input, { ...init, headers });
}

export type Settings = {
  inflation_pct: string;
  start_age: number;
  end_age: number;
  current_monthly_expense_lakhs: string;
};

export type InvestmentBucket = {
  name: string;
  corpus_lakhs: string;
  return_pct: string;
  asset_class: "equity" | "debt" | "cash";
};

export type Flow = {
  age: number;
  inflow_lakhs: string;
  outflow_lakhs: string;
};

export type LumpSum = {
  age: number;
  amount_lakhs: string;
};

export type ProjectionPoint = {
  age: number;
  startCorpusLakhs: number;
  netFlowLakhs: number;
  endCorpusLakhs: number;
};

export type FullState = {
  settings: Settings;
  investment_buckets: InvestmentBucket[];
  flows: Flow[];
  lump_sum_outgoes: LumpSum[];
  lump_sum_inflows: LumpSum[];
  projection: ProjectionPoint[];
};

export function totalCorpusLakhs(buckets: InvestmentBucket[]): number {
  return buckets.reduce((sum, b) => sum + Number(b.corpus_lakhs), 0);
}

export function weightedReturnPct(buckets: InvestmentBucket[]): number {
  const total = totalCorpusLakhs(buckets);
  if (total <= 0) return 0;
  return (
    buckets.reduce(
      (sum, b) => sum + Number(b.corpus_lakhs) * Number(b.return_pct),
      0
    ) / total
  );
}

/** First age (year-end) where corpus is zero or negative; null if it never runs out. */
export function corpusDepletionAge(
  projection: ProjectionPoint[]
): number | null {
  for (const p of projection) {
    if (p.endCorpusLakhs <= 0) return p.age;
  }
  return null;
}

export async function fetchFullState(): Promise<FullState> {
  const res = await apiFetch(`${apiBase()}/api/settings`, { cache: "no-store" });
  if (!res.ok) throw new Error(`API error ${res.status}`);
  return res.json();
}

/** The NOMINAL (actual rupees at that future age) monthly SWP amount
 *  current_monthly_expense_lakhs implies at a given age -- see
 *  nominalMonthlySwpAtAge (backend/src/projection.ts). age must be >= the
 *  plan's start_age; the API rejects anything earlier with a clear error. */
export async function fetchSwpAmountAtAge(age: number): Promise<{ age: number; monthly_swp_lakhs: number }> {
  const res = await apiFetch(`${apiBase()}/api/swp-amount?age=${age}`, { cache: "no-store" });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(typeof err?.error === "string" ? err.error : `API error ${res.status}`);
  }
  return res.json();
}

export type SavePayload = {
  investment_buckets: {
    name: string;
    corpus_lakhs: number;
    return_pct: number;
    asset_class: "equity" | "debt" | "cash";
  }[];
  inflation_pct: number;
  start_age: number;
  end_age: number;
  current_monthly_expense_lakhs: number;
  flows: { age: number; inflow_lakhs: number; outflow_lakhs: number }[];
  lump_sum_outgoes: { age: number; amount_lakhs: number }[];
  lump_sum_inflows: { age: number; amount_lakhs: number }[];
};

export type ChatMessage = {
  role: "user" | "assistant";
  content: string;
};

export type ChatUsage = {
  inputTokens: number;
  outputTokens: number;
  model: string;
  /** The agent_runs row id this turn was logged as -- lets the UI request
   *  a second opinion scoped to this specific turn. */
  runId: number;
};

export type ToolEvent = {
  name: string;
  phase: "call" | "result";
  data: unknown;
};

/** Consumes the /api/chat SSE stream, calling onDelta for each text chunk
 *  and onToolEvent for each tool call/result the agent makes along the way. */
export async function streamChatMessage(
  message: string,
  history: ChatMessage[],
  onDelta: (text: string) => void,
  onToolEvent?: (event: ToolEvent) => void
): Promise<ChatUsage> {
  const res = await apiFetch(`${apiBase()}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ message, history }),
  });
  if (!res.ok || !res.body) {
    const err = await res.json().catch(() => ({}));
    throw new Error(
      typeof err?.error === "string" ? err.error : `Chat failed (${res.status})`
    );
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let usage: ChatUsage | null = null;

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let sepIndex;
    while ((sepIndex = buffer.indexOf("\n\n")) !== -1) {
      const rawEvent = buffer.slice(0, sepIndex);
      buffer = buffer.slice(sepIndex + 2);

      const eventMatch = rawEvent.match(/^event: (.+)$/m);
      const dataMatch = rawEvent.match(/^data: (.+)$/m);
      if (!dataMatch) continue;

      const event = eventMatch?.[1] ?? "message";
      const data = JSON.parse(dataMatch[1]);

      if (event === "delta") {
        onDelta(data.text as string);
      } else if (event === "tool_call") {
        onToolEvent?.({ name: data.name, phase: "call", data: data.input });
      } else if (event === "tool_result") {
        onToolEvent?.({ name: data.name, phase: "result", data: data.output });
      } else if (event === "done") {
        usage = data as ChatUsage;
      } else if (event === "error") {
        throw new Error(data.message ?? "Chat stream error");
      }
    }
  }

  if (!usage) throw new Error("Stream ended without a completion event");
  return usage;
}

/** Consumes the /api/mf-chat SSE stream -- same event protocol as
 *  streamChatMessage, but one-shot: no history param, since every call to
 *  the MF agent (E9's "Ask Agent" buttons) is a fresh, independent
 *  interpretation, not a turn in an ongoing conversation. */
export async function streamMfAgentMessage(
  message: string,
  onDelta: (text: string) => void,
  onToolEvent?: (event: ToolEvent) => void
): Promise<ChatUsage> {
  const res = await apiFetch(`${apiBase()}/api/mf-chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ message }),
  });
  if (!res.ok || !res.body) {
    const err = await res.json().catch(() => ({}));
    throw new Error(
      typeof err?.error === "string" ? err.error : `MF chat failed (${res.status})`
    );
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let usage: ChatUsage | null = null;

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let sepIndex;
    while ((sepIndex = buffer.indexOf("\n\n")) !== -1) {
      const rawEvent = buffer.slice(0, sepIndex);
      buffer = buffer.slice(sepIndex + 2);

      const eventMatch = rawEvent.match(/^event: (.+)$/m);
      const dataMatch = rawEvent.match(/^data: (.+)$/m);
      if (!dataMatch) continue;

      const event = eventMatch?.[1] ?? "message";
      const data = JSON.parse(dataMatch[1]);

      if (event === "delta") {
        onDelta(data.text as string);
      } else if (event === "tool_call") {
        onToolEvent?.({ name: data.name, phase: "call", data: data.input });
      } else if (event === "tool_result") {
        onToolEvent?.({ name: data.name, phase: "result", data: data.output });
      } else if (event === "done") {
        usage = data as ChatUsage;
      } else if (event === "error") {
        throw new Error(data.message ?? "MF chat stream error");
      }
    }
  }

  if (!usage) throw new Error("Stream ended without a completion event");
  return usage;
}

export type LlmModel = {
  id: string;
  label: string;
  vendor: string;
  model_id: string;
  is_active: boolean;
  /** Which model runCritic (the "second opinion" agent) uses -- a separate
   *  choice from is_active, never allowed to match it unless it's the only
   *  model in the catalog (enforced server-side). */
  is_critic: boolean;
};

export type ImpactSummary = { depletion_age: number | null; end_corpus_lakhs: number };

export type PendingAction = {
  id: number;
  agent_run_id: number | null;
  tool_name: string;
  proposed_input: unknown;
  // Shape depends on tool_name -- ImpactSummary for propose_update_assumption
  // /propose_add_expense, a rates+screenshot shape for propose_fd_rate_scrape.
  // Each consumer casts to what it expects once it's filtered to the
  // tool_name(s) it knows how to render.
  before_summary: unknown;
  after_summary: unknown;
  status: "pending" | "approved" | "rejected" | "expired";
  reason: string | null;
  decided_at: string | null;
  decided_by: string | null;
  created_at: string;
  expires_at: string;
};

export type FdRateScrapeRate = {
  tenure_start_days: number;
  tenure_end_days: number;
  // Only present on freshly-scraped (proposed) rows, not already-committed
  // ones -- the page's own wording for this tenure bucket (e.g. "5 Years"),
  // shown alongside the day range it's about to write.
  tenure_label?: string;
  rate_pct: number;
  women_specific_rate_pct: number | null;
};

export type FdRateScrapeBeforeSummary = { rates: FdRateScrapeRate[] };
export type FdRateScrapeAfterSummary = { rates: FdRateScrapeRate[]; screenshot_data_uri: string };

export async function fetchPendingActions(
  status?: PendingAction["status"]
): Promise<PendingAction[]> {
  const qs = status ? `?status=${encodeURIComponent(status)}` : "";
  const res = await apiFetch(`${apiBase()}/api/actions${qs}`, {
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`API error ${res.status}`);
  const data = (await res.json()) as { actions: PendingAction[] };
  return data.actions;
}

async function decideAction(
  id: number,
  decision: "approve" | "reject",
  reason?: string
): Promise<PendingAction> {
  const res = await apiFetch(`${apiBase()}/api/actions/${id}/${decision}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(reason ? { reason } : {}),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(
      typeof err?.error === "string" ? err.error : `${decision} failed (${res.status})`
    );
  }
  const data = (await res.json()) as { action: PendingAction };
  return data.action;
}

export function approveAction(id: number): Promise<PendingAction> {
  return decideAction(id, "approve");
}

export function rejectAction(id: number, reason?: string): Promise<PendingAction> {
  return decideAction(id, "reject", reason);
}

export async function fetchLlmModels(): Promise<{
  models: LlmModel[];
  available_vendors: string[];
}> {
  const res = await apiFetch(`${apiBase()}/api/llm-models`, { cache: "no-store" });
  if (!res.ok) throw new Error(`API error ${res.status}`);
  return res.json();
}

export async function addLlmModel(input: {
  id: string;
  label: string;
  vendor: string;
  model_id: string;
}): Promise<void> {
  const res = await apiFetch(`${apiBase()}/api/llm-models`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(
      typeof err?.error === "string" ? err.error : `Add model failed (${res.status})`
    );
  }
}

export async function activateLlmModel(id: string): Promise<void> {
  const res = await apiFetch(`${apiBase()}/api/llm-models/${encodeURIComponent(id)}/activate`, {
    method: "PUT",
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(
      typeof err?.error === "string" ? err.error : `Activate failed (${res.status})`
    );
  }
}

export async function activateCriticLlmModel(id: string): Promise<void> {
  const res = await apiFetch(
    `${apiBase()}/api/llm-models/${encodeURIComponent(id)}/activate-critic`,
    { method: "PUT" }
  );
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(
      typeof err?.error === "string" ? err.error : `Set critic model failed (${res.status})`
    );
  }
}

export async function removeLlmModel(id: string): Promise<void> {
  const res = await apiFetch(`${apiBase()}/api/llm-models/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(
      typeof err?.error === "string" ? err.error : `Delete failed (${res.status})`
    );
  }
}

export async function saveSettings(body: SavePayload): Promise<FullState> {
  const res = await apiFetch(`${apiBase()}/api/settings`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(
      typeof err?.error === "string" ? err.error : `Save failed (${res.status})`
    );
  }
  return res.json();
}

export type AgentRunStopReason = "answered" | "iteration_cap" | "error" | "awaiting_approval";

export type AgentRunSummary = {
  id: number;
  created_at: string;
  model: string;
  user_message: string;
  reply: string | null;
  input_tokens: number | null;
  output_tokens: number | null;
  status: string;
  error: string | null;
  total_latency_ms: number | null;
  iteration_count: number | null;
  retry_count: number;
  stop_reason: AgentRunStopReason | null;
  cost_usd: string | null;
  /** 'chat' for ordinary turns, 'critique' for a second opinion on another
   *  run (see parent_run_id). */
  kind: "chat" | "critique";
  parent_run_id: number | null;
};

export type ToolCallEntry = {
  name: string;
  input: unknown;
  output: unknown;
  latencyMs: number;
  sequence: number;
};

export type LlmCallEntry = {
  sequence: number;
  latencyMs: number;
  inputTokens: number;
  outputTokens: number;
  stopReason: string | null;
  retries: number;
};

export type AgentRunDetail = AgentRunSummary & {
  tool_calls: ToolCallEntry[];
  llm_calls: LlmCallEntry[];
};

export type AgentRunFilters = {
  status?: string;
  stopReason?: string;
  model?: string;
  fromDate?: string;
  toDate?: string;
  page?: number;
  pageSize?: number;
};

export type AgentRunStats = {
  runsPerDay: { day: string; count: number }[];
  failureRate: number;
  avgCostUsd: number | null;
  p95LatencyMs: number | null;
  topTools: { name: string; count: number }[];
};

export async function fetchAgentRuns(
  filters: AgentRunFilters = {}
): Promise<{ runs: AgentRunSummary[]; total: number }> {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    if (value !== undefined && value !== "") params.set(key, String(value));
  }
  const qs = params.toString();
  const res = await apiFetch(`${apiBase()}/api/agent-runs${qs ? `?${qs}` : ""}`, { cache: "no-store" });
  if (!res.ok) throw new Error(`API error ${res.status}`);
  return res.json();
}

export async function fetchAgentRun(
  id: number
): Promise<{ run: AgentRunDetail; critiques: AgentRunSummary[] }> {
  const res = await apiFetch(`${apiBase()}/api/agent-runs/${id}`, { cache: "no-store" });
  if (!res.ok) throw new Error(`API error ${res.status}`);
  return res.json();
}

export async function fetchAgentRunStats(): Promise<AgentRunStats> {
  const res = await apiFetch(`${apiBase()}/api/agent-runs/stats`, { cache: "no-store" });
  if (!res.ok) throw new Error(`API error ${res.status}`);
  return res.json();
}

// --- MF screener (design_considerations.txt, git-ignored) -- F1 data sources ---

export type BankType = "large_bank" | "small_bank" | "nbfc";

export const BANK_TYPE_LABELS: Record<BankType, string> = {
  large_bank: "Large Bank",
  small_bank: "Small Bank",
  nbfc: "NBFC",
};

/** Large and small banks are both DICGC-insured up to Rs 5L; NBFCs aren't. */
export function isInsured(type: BankType): boolean {
  return type !== "nbfc";
}

export type Bank = {
  id: number;
  name: string;
  type: BankType;
  flexible_fd_available: boolean;
  created_at: string;
};

export async function fetchBanks(): Promise<Bank[]> {
  const res = await apiFetch(`${apiBase()}/api/banks`, { cache: "no-store" });
  if (!res.ok) throw new Error(`API error ${res.status}`);
  const data = (await res.json()) as { banks: Bank[] };
  return data.banks;
}

/** names: comma-separated input from the UI, split into an array here. */
export async function addBanks(names: string, type: BankType): Promise<void> {
  const nameList = names
    .split(",")
    .map((n) => n.trim())
    .filter((n) => n.length > 0);
  const res = await apiFetch(`${apiBase()}/api/banks`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ names: nameList, type }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(typeof err?.error === "string" ? err.error : `Add bank failed (${res.status})`);
  }
}

export async function updateBank(
  id: number,
  name: string,
  type: BankType,
  flexibleFdAvailable: boolean
): Promise<void> {
  const res = await apiFetch(`${apiBase()}/api/banks/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, type, flexible_fd_available: flexibleFdAvailable }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(
      typeof err?.error === "string" ? err.error : `Update bank failed (${res.status})`
    );
  }
}

export async function removeBank(id: number): Promise<void> {
  const res = await apiFetch(`${apiBase()}/api/banks/${id}`, { method: "DELETE" });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(
      typeof err?.error === "string" ? err.error : `Delete bank failed (${res.status})`
    );
  }
}

export type FdDataSource = {
  id: number;
  bank_id: number;
  bank_name: string;
  bank_type: BankType;
  name: string | null;
  source_uri: string;
  alt_uri: string | null;
  last_refreshed_date: string | null;
  refresh_cadence_days: number;
  maturity_tab_label: string | null;
};

export async function fetchFdDataSources(): Promise<FdDataSource[]> {
  const res = await apiFetch(`${apiBase()}/api/fd-data-sources`, { cache: "no-store" });
  if (!res.ok) throw new Error(`API error ${res.status}`);
  const data = (await res.json()) as { sources: FdDataSource[] };
  return data.sources;
}

export async function addFdDataSource(
  bankId: number,
  name: string | null,
  sourceUri: string,
  altUri: string | null,
  refreshCadenceDays: number,
  maturityTabLabel: string | null
): Promise<void> {
  const res = await apiFetch(`${apiBase()}/api/fd-data-sources`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      bank_id: bankId,
      name,
      source_uri: sourceUri,
      alt_uri: altUri,
      refresh_cadence_days: refreshCadenceDays,
      maturity_tab_label: maturityTabLabel,
    }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(
      typeof err?.error === "string" ? err.error : `Add FD data source failed (${res.status})`
    );
  }
}

export async function updateFdDataSource(
  id: number,
  name: string | null,
  sourceUri: string,
  altUri: string | null,
  refreshCadenceDays: number,
  maturityTabLabel: string | null
): Promise<void> {
  const res = await apiFetch(`${apiBase()}/api/fd-data-sources/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name,
      source_uri: sourceUri,
      alt_uri: altUri,
      refresh_cadence_days: refreshCadenceDays,
      maturity_tab_label: maturityTabLabel,
    }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(
      typeof err?.error === "string" ? err.error : `Update FD data source failed (${res.status})`
    );
  }
}

export async function removeFdDataSource(id: number): Promise<void> {
  const res = await apiFetch(`${apiBase()}/api/fd-data-sources/${id}`, { method: "DELETE" });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(
      typeof err?.error === "string" ? err.error : `Delete FD data source failed (${res.status})`
    );
  }
}

/** No scraper exists yet -- this stamps last_refreshed_date to now, it
 *  doesn't actually pull fresh rates. */
export type FdRateScrapeResult = {
  pending_action_id: number;
  status: "pending";
  rate_count: number;
};

/** Runs the real scrape pipeline (fetch -> extract -> validate) and stages
 *  the result as a pending action -- nothing is written to fd_universe or
 *  last_refreshed_date yet. Review via fetchPendingActions +
 *  approveAction/rejectAction. */
export async function refreshFdDataSource(id: number): Promise<FdRateScrapeResult> {
  const res = await apiFetch(`${apiBase()}/api/fd-data-sources/${id}/refresh`, { method: "POST" });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(
      typeof err?.error === "string" ? err.error : `Refresh FD data source failed (${res.status})`
    );
  }
  return res.json();
}

export type FdUniverseRate = {
  id: number;
  data_source_id: number;
  bank_id: number;
  bank_name: string;
  bank_type: BankType;
  flexible_fd_available: boolean;
  tenure_start_days: number;
  tenure_end_days: number;
  rate_pct: string;
};

export async function fetchFdUniverse(): Promise<FdUniverseRate[]> {
  const res = await apiFetch(`${apiBase()}/api/fd-universe`, { cache: "no-store" });
  if (!res.ok) throw new Error(`API error ${res.status}`);
  const data = (await res.json()) as { rates: FdUniverseRate[] };
  return data.rates;
}

export async function addFdUniverseRate(
  bankId: number,
  tenureStartDays: number,
  tenureEndDays: number,
  ratePct: number
): Promise<void> {
  const res = await apiFetch(`${apiBase()}/api/fd-universe`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      bank_id: bankId,
      tenure_start_days: tenureStartDays,
      tenure_end_days: tenureEndDays,
      rate_pct: ratePct,
    }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(
      typeof err?.error === "string" ? err.error : `Add FD rate failed (${res.status})`
    );
  }
}

export async function updateFdUniverseRate(
  id: number,
  tenureStartDays: number,
  tenureEndDays: number,
  ratePct: number
): Promise<void> {
  const res = await apiFetch(`${apiBase()}/api/fd-universe/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      tenure_start_days: tenureStartDays,
      tenure_end_days: tenureEndDays,
      rate_pct: ratePct,
    }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(
      typeof err?.error === "string" ? err.error : `Update FD rate failed (${res.status})`
    );
  }
}

export async function removeFdUniverseRate(id: number): Promise<void> {
  const res = await apiFetch(`${apiBase()}/api/fd-universe/${id}`, { method: "DELETE" });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(
      typeof err?.error === "string" ? err.error : `Delete FD rate failed (${res.status})`
    );
  }
}

export type MfDataSource = {
  id: number;
  name: string | null;
  source_uri: string | null;
  alt_uri: string | null;
  last_refreshed_date: string | null;
  refresh_cadence_days: number;
};

export async function fetchMfDataSource(): Promise<MfDataSource> {
  const res = await apiFetch(`${apiBase()}/api/data-sources/mf`, { cache: "no-store" });
  if (!res.ok) throw new Error(`API error ${res.status}`);
  return res.json();
}

export async function updateMfDataSource(
  name: string | null,
  sourceUri: string,
  altUri: string | null,
  refreshCadenceDays: number
): Promise<void> {
  const res = await apiFetch(`${apiBase()}/api/data-sources/mf`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name,
      source_uri: sourceUri,
      alt_uri: altUri,
      refresh_cadence_days: refreshCadenceDays,
    }),
  });
  if (!res.ok) throw new Error(`API error ${res.status}`);
}

export type MfDataSourceRefreshResult = MfDataSource & {
  funds_matched: number;
  funds_updated: number;
};

export async function refreshMfDataSource(): Promise<MfDataSourceRefreshResult> {
  const res = await apiFetch(`${apiBase()}/api/data-sources/mf/refresh`, { method: "POST" });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(
      typeof err?.error === "string" ? err.error : `Refresh failed (${res.status})`
    );
  }
  return res.json();
}

// --- MF screener -- F5.1 investor profiles ---

export type InvestorGender = "male" | "female";

export type InvestorProfile = {
  id: number;
  name: string;
  gender: InvestorGender | null;
  created_at: string;
};

export async function fetchInvestorProfiles(): Promise<InvestorProfile[]> {
  const res = await apiFetch(`${apiBase()}/api/investor-profiles`, { cache: "no-store" });
  if (!res.ok) throw new Error(`API error ${res.status}`);
  const data = (await res.json()) as { profiles: InvestorProfile[] };
  return data.profiles;
}

export async function addInvestorProfile(name: string, gender: InvestorGender): Promise<void> {
  const res = await apiFetch(`${apiBase()}/api/investor-profiles`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, gender }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(
      typeof err?.error === "string" ? err.error : `Add profile failed (${res.status})`
    );
  }
}

export async function removeInvestorProfile(id: number): Promise<void> {
  const res = await apiFetch(`${apiBase()}/api/investor-profiles/${id}`, { method: "DELETE" });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(
      typeof err?.error === "string" ? err.error : `Delete profile failed (${res.status})`
    );
  }
}

export type ProfileBank = {
  bank_id: number;
  bank_name: string;
  bank_type: BankType;
  is_preferred: boolean;
};

export async function fetchBanksForProfile(profileId: number): Promise<ProfileBank[]> {
  const res = await apiFetch(`${apiBase()}/api/investor-profiles/${profileId}/banks`, {
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`API error ${res.status}`);
  const data = (await res.json()) as { banks: ProfileBank[] };
  return data.banks;
}

export async function setBanksForProfile(
  profileId: number,
  preferredBankId: number | null,
  additionalBankIds: number[]
): Promise<void> {
  const res = await apiFetch(`${apiBase()}/api/investor-profiles/${profileId}/banks`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      preferred_bank_id: preferredBankId,
      additional_bank_ids: additionalBankIds,
    }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(
      typeof err?.error === "string" ? err.error : `Update profile banks failed (${res.status})`
    );
  }
}

// --- MF screener -- F3 mf_universe (migration 021) ---

export type MfCategory = "equity" | "fixed_income" | "hybrid";
export type MfCapSize = "large" | "mid" | "small" | "diversified";

export const MF_CATEGORY_LABELS: Record<MfCategory, string> = {
  equity: "Equity",
  fixed_income: "Fixed Income",
  hybrid: "Hybrid",
};

export const MF_CAP_SIZE_LABELS: Record<MfCapSize, string> = {
  large: "Large",
  mid: "Mid",
  small: "Small",
  diversified: "Diversified",
};

export type MfUniverseFund = {
  id: number;
  scheme_code: string;
  regular_scheme_code: string | null;
  isin: string | null;
  name: string;
  amc_name: string;
  category: MfCategory;
  sub_category: string;
  cap_size: MfCapSize | null;
  is_benchmark: boolean;
  expense_ratio_pct: string | null;
  latest_return_pct: string | null;
  return_6m_pct: string | null;
  return_1y_pct: string | null;
  return_3y_pct: string | null;
  return_5y_pct: string | null;
  last_refreshed_date: string | null;
  created_at: string;
};

export type MfUniverseFundInput = {
  scheme_code: string;
  regular_scheme_code: string | null;
  isin: string | null;
  name: string;
  amc_name: string;
  category: MfCategory;
  sub_category: string;
  cap_size: MfCapSize | null;
  expense_ratio_pct: number | null;
  is_benchmark: boolean;
};

/** zod .refine() validation errors (e.g. mf-universe's equity-benchmark-
 *  needs-cap_size rule, or mf-holdings' duplicate-row-in-CSV rule) come
 *  back as a flatten()'d object ({formErrors, fieldErrors}), not a plain
 *  string -- the generic `typeof err?.error === "string"` check used
 *  elsewhere in this file would silently swallow those into a useless
 *  "failed (400)" message. Used by the mf-universe, mf-holdings, and
 *  ongoing_sips client functions specifically, since this file's other
 *  entities' add/update errors are already plain strings thrown from
 *  data.ts, not zod .flatten() shapes. */
function extractMfUniverseErrorMessage(err: unknown, fallback: string): string {
  const e = (err as { error?: unknown } | undefined)?.error;
  if (typeof e === "string") return e;
  if (e && typeof e === "object") {
    const flat = e as { formErrors?: string[]; fieldErrors?: Record<string, string[]> };
    const messages = [...(flat.formErrors ?? []), ...Object.values(flat.fieldErrors ?? {}).flat()];
    if (messages.length > 0) return messages.join("; ");
  }
  return fallback;
}

export async function fetchMfUniverse(): Promise<MfUniverseFund[]> {
  const res = await apiFetch(`${apiBase()}/api/mf-universe`, { cache: "no-store" });
  if (!res.ok) throw new Error(`API error ${res.status}`);
  const data = (await res.json()) as { funds: MfUniverseFund[] };
  return data.funds;
}

/** Arbitrary N-month trailing return for one fund -- not one of the 5
 *  fixed return columns. First real frontend consumer of this endpoint
 *  (E7 "Compare Trailing Returns"); it previously existed only on the
 *  backend. */
export async function fetchMfUniverseCustomReturn(fundId: number, months: number): Promise<number | null> {
  const res = await apiFetch(`${apiBase()}/api/mf-universe/${fundId}/custom-return?months=${months}`, {
    cache: "no-store",
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(typeof err?.error === "string" ? err.error : `API error ${res.status}`);
  }
  const data = (await res.json()) as { return_pct: number | null };
  return data.return_pct;
}

export async function addMfUniverseFund(input: MfUniverseFundInput): Promise<void> {
  const res = await apiFetch(`${apiBase()}/api/mf-universe`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(extractMfUniverseErrorMessage(err, `Add fund failed (${res.status})`));
  }
}

export async function updateMfUniverseFund(id: number, input: MfUniverseFundInput): Promise<void> {
  const res = await apiFetch(`${apiBase()}/api/mf-universe/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(extractMfUniverseErrorMessage(err, `Update fund failed (${res.status})`));
  }
}

export async function removeMfUniverseFund(id: number): Promise<void> {
  const res = await apiFetch(`${apiBase()}/api/mf-universe/${id}`, { method: "DELETE" });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(typeof err?.error === "string" ? err.error : `Delete fund failed (${res.status})`);
  }
}

/** One-time historical bootstrap from mfapi.in, not a recurring refresh --
 *  writes directly, no pending_actions review (see backend route comment
 *  for why). Safe to call again later (e.g. to fill in days mfapi.in
 *  added since the last pull): additive, not a replace-all. */
export async function backfillMfUniverseFund(id: number): Promise<{ fetched: number; inserted: number }> {
  const res = await apiFetch(`${apiBase()}/api/mf-universe/${id}/backfill`, { method: "POST" });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(extractMfUniverseErrorMessage(err, `Backfill failed (${res.status})`));
  }
  const data = (await res.json()) as { fetched: number; inserted: number };
  return data;
}

/** Same as backfillMfUniverseFund, but for the Regular-plan NAV series
 *  (migration 026) -- only usable once regular_scheme_code is set on the
 *  fund. Fixes a Regular holding's current_value, which used to be
 *  (over)valued off the Direct NAV. */
export async function backfillMfUniverseRegularFund(id: number): Promise<{ fetched: number; inserted: number }> {
  const res = await apiFetch(`${apiBase()}/api/mf-universe/${id}/backfill-regular`, { method: "POST" });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(extractMfUniverseErrorMessage(err, `Backfill (Regular) failed (${res.status})`));
  }
  const data = (await res.json()) as { fetched: number; inserted: number };
  return data;
}

/** DB-only, no mfapi.in calls -- recomputes every fund's return columns
 *  from whatever mf_navs history already exists. Safe as a single bulk
 *  button (unlike backfill, which is deliberately one-fund-at-a-time to
 *  avoid looping N external fetches inside one request). */
export async function recomputeAllMfReturns(): Promise<number> {
  const res = await apiFetch(`${apiBase()}/api/mf-universe/recompute-returns`, { method: "POST" });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(extractMfUniverseErrorMessage(err, `Recompute returns failed (${res.status})`));
  }
  const data = (await res.json()) as { count: number };
  return data.count;
}

/** rows are already-parsed CSV data (see CollapsibleSection usage in
 *  MfUniverseSection.tsx for the parser) -- this just posts the parsed
 *  JSON array, same validation path as the single-fund add form. */
export async function bulkUploadMfUniverse(
  rows: Omit<MfUniverseFundInput, "is_benchmark">[]
): Promise<number> {
  const res = await apiFetch(`${apiBase()}/api/mf-universe/bulk`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ rows }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(extractMfUniverseErrorMessage(err, `Bulk upload failed (${res.status})`));
  }
  const data = (await res.json()) as { count: number };
  return data.count;
}

// --- MF screener -- F5.2 mf_holdings (migration 021) ---

export type MfHolding = {
  id: number;
  investor_profile_id: number;
  mf_universe_id: number;
  scheme_code: string;
  fund_name: string;
  category: MfCategory;
  cap_size: MfCapSize | null;
  is_direct: boolean;
  units: string | null;
  invested_value: string | null;
  current_value: string | null;
  xirr_pct: string | null;
  first_transaction_date: string | null;
  underperforming: boolean;
  created_at: string;
  annualized_return_pct: number | null;
};

/** invested_value/xirr_pct here are entered (and stored) directly in Rs
 *  Lakhs -- this is the manual add/edit form, so it follows this app's
 *  usual hand-typed-amount convention (same as investment_buckets etc.),
 *  unlike the CSV bulk path below which takes raw Rupees straight from a
 *  CAS export. current_value isn't settable here at all -- the backend
 *  derives it from units * latest NAV after every add/edit (see
 *  recomputeHoldingsCurrentValue, data.ts), so neither this form nor the
 *  CSV template has a field for it. */
export type MfHoldingInput = {
  mf_universe_id: number;
  is_direct: boolean;
  units: number | null;
  invested_value: number | null;
  xirr_pct: number | null;
  first_transaction_date: string | null;
  underperforming: boolean;
};

export async function fetchMfHoldingsForProfile(profileId: number): Promise<MfHolding[]> {
  const res = await apiFetch(`${apiBase()}/api/investor-profiles/${profileId}/mf-holdings`, {
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`API error ${res.status}`);
  const data = (await res.json()) as { holdings: MfHolding[] };
  return data.holdings;
}

export async function addMfHolding(profileId: number, input: MfHoldingInput): Promise<void> {
  const res = await apiFetch(`${apiBase()}/api/investor-profiles/${profileId}/mf-holdings`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(extractMfUniverseErrorMessage(err, `Add holding failed (${res.status})`));
  }
}

export async function updateMfHolding(id: number, input: MfHoldingInput): Promise<void> {
  const res = await apiFetch(`${apiBase()}/api/mf-holdings/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(extractMfUniverseErrorMessage(err, `Update holding failed (${res.status})`));
  }
}

export async function removeMfHolding(id: number): Promise<void> {
  const res = await apiFetch(`${apiBase()}/api/mf-holdings/${id}`, { method: "DELETE" });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(extractMfUniverseErrorMessage(err, `Delete holding failed (${res.status})`));
  }
}

/** rows are already-parsed CSV data, matched against the MF universe
 *  catalog by scheme name (not scheme code -- a real CAS export never
 *  has one) and converted from Rupees to Rs Lakhs, both server-side (see
 *  replaceMfHoldingsForProfile in data.ts). No current_value field --
 *  derived server-side from units * latest NAV, same as the manual add/
 *  edit form. Replaces this profile's entire holdings list, same shape
 *  as setBanksForProfile. */
export async function bulkUploadMfHoldings(
  profileId: number,
  rows: {
    scheme_name: string;
    is_direct: boolean;
    units: number;
    invested_value: number | null;
    first_transaction_date: string | null;
    underperforming: boolean;
  }[]
): Promise<number> {
  const res = await apiFetch(`${apiBase()}/api/investor-profiles/${profileId}/mf-holdings/bulk`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ rows }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(extractMfUniverseErrorMessage(err, `Bulk upload failed (${res.status})`));
  }
  const data = (await res.json()) as { count: number };
  return data.count;
}

// --- MF screener -- F5.2 ongoing_sips (migration 023) ---

export type OngoingSip = {
  id: number;
  mf_holdings_id: number;
  fund_name: string;
  is_direct: boolean;
  monthly_amount: string;
  start_date: string;
  is_active: boolean;
  created_at: string;
  total_sip_so_far: string;
  next_due_date: string;
};

export async function fetchOngoingSipsForProfile(profileId: number): Promise<OngoingSip[]> {
  const res = await apiFetch(`${apiBase()}/api/investor-profiles/${profileId}/ongoing-sips`, {
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`API error ${res.status}`);
  const data = (await res.json()) as { sips: OngoingSip[] };
  return data.sips;
}

/** Creates the plan and immediately records its first installment
 *  (same backend call as every later month -- see applyInstallment,
 *  data.ts) -- monthlyAmount is Rs Lakhs, matching mf_holdings.
 *  invested_value, since each installment adds directly onto it.
 *
 *  `target` is either an existing holding to attach to, or a fund she
 *  doesn't hold yet -- the backend creates that holding (0/null units
 *  and invested_value) in the same transaction rather than requiring a
 *  separate "add it as a holding first" step. */
export type OngoingSipTarget =
  | { kind: "existing_holding"; mfHoldingsId: number }
  | { kind: "new_fund"; mfUniverseId: number; isDirect: boolean };

export async function createOngoingSip(
  profileId: number,
  target: OngoingSipTarget,
  monthlyAmount: number,
  startDate: string,
  unitsBought?: number | null
): Promise<void> {
  const body = {
    ...(target.kind === "existing_holding"
      ? { mf_holdings_id: target.mfHoldingsId }
      : { mf_universe_id: target.mfUniverseId, is_direct: target.isDirect }),
    monthly_amount: monthlyAmount,
    start_date: startDate,
    ...(unitsBought ? { units_bought: unitsBought } : {}),
  };
  const res = await apiFetch(`${apiBase()}/api/investor-profiles/${profileId}/ongoing-sips`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(extractMfUniverseErrorMessage(err, `Create SIP failed (${res.status})`));
  }
}

export async function recordSipInstallment(
  ongoingSipId: number,
  paymentDate: string,
  unitsBought?: number | null
): Promise<void> {
  const res = await apiFetch(`${apiBase()}/api/ongoing-sips/${ongoingSipId}/installments`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ payment_date: paymentDate, ...(unitsBought ? { units_bought: unitsBought } : {}) }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(extractMfUniverseErrorMessage(err, `Record installment failed (${res.status})`));
  }
}

// --- MF screener -- F5.2 portfolio analysis (backend/src/portfolio-analysis.ts) ---
// Deterministic functions only, no LLM involved anywhere in this section.

export type PortfolioReturnSummary = {
  total_invested_value: number;
  total_current_value: number;
  absolute_return_pct: number | null;
  absolute_return_amt: number;
  proxy_annualized_return_pct: number | null;
};

export async function fetchPortfolioReturn(profileId: number): Promise<PortfolioReturnSummary> {
  const res = await apiFetch(`${apiBase()}/api/investor-profiles/${profileId}/analysis/portfolio-return`, {
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`API error ${res.status}`);
  return res.json();
}

export type CategoryBreakdown = {
  equity_current_value: number;
  fixed_income_current_value: number;
  hybrid_current_value: number;
  total_current_value: number;
  equity_pct: number | null;
  fixed_income_pct: number | null;
  hybrid_pct: number | null;
};

export async function fetchCategoryBreakdown(profileId: number): Promise<CategoryBreakdown> {
  const res = await apiFetch(`${apiBase()}/api/investor-profiles/${profileId}/analysis/category-breakdown`, {
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`API error ${res.status}`);
  return res.json();
}

export type DirectVsRegularSummary = {
  direct_count: number;
  regular_count: number;
  total_count: number;
  direct_current_value: number;
  regular_current_value: number;
};

export async function fetchDirectVsRegular(profileId: number): Promise<DirectVsRegularSummary> {
  const res = await apiFetch(`${apiBase()}/api/investor-profiles/${profileId}/analysis/direct-vs-regular`, {
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`API error ${res.status}`);
  return res.json();
}

export type BenchmarkComparisonEntry = {
  fund_name: string;
  category: MfCategory;
  cap_size: MfCapSize | null;
  fund_return_3y_pct: number;
  benchmark_name: string;
  benchmark_return_3y_pct: number;
  delta_pct: number;
  current_value: number;
};

export type BenchmarkComparisonResult = {
  beating: BenchmarkComparisonEntry[];
  lagging: BenchmarkComparisonEntry[];
  excluded_count: number;
  beating_total_current_value: number;
  lagging_total_current_value: number;
};

export async function fetchBenchmarkComparison(profileId: number): Promise<BenchmarkComparisonResult> {
  const res = await apiFetch(`${apiBase()}/api/investor-profiles/${profileId}/analysis/benchmark-comparison`, {
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`API error ${res.status}`);
  return res.json();
}

// --- MF screener -- E1/E2/E3 "New MF Investment" flow ---

export type DurationBandKey = "lt_6m" | "6m_1y" | "1_2y" | "2_5y" | "gte_5y";

export type DurationBand = {
  key: DurationBandKey;
  label: string;
  months: number;
  tenure_start_days: number;
  tenure_end_days: number | null;
};

export async function fetchDurationBands(): Promise<DurationBand[]> {
  const res = await apiFetch(`${apiBase()}/api/investment-options/duration-bands`, { cache: "no-store" });
  if (!res.ok) throw new Error(`API error ${res.status}`);
  const data = (await res.json()) as { bands: DurationBand[] };
  return data.bands;
}

export type RiskAppetiteFigures = {
  duration_months: number;
  savings_rate_pct: number;
  best_fd_rate_pct: number | null;
  benchmark_fund_name: string | null;
  benchmark_best_window_pct: number | null;
  benchmark_worst_window_pct: number | null;
  conservative_gain_lakhs: number | null;
  aggressive_gain_lakhs: number | null;
  aggressive_loss_lakhs: number | null;
  moderate_gain_lakhs: number | null;
  moderate_loss_lakhs: number | null;
  base_return_lakhs: number;
  conservative_worst_value_lakhs: number;
  moderate_worst_value_lakhs: number | null;
  aggressive_worst_value_lakhs: number | null;
  conservative_value_lakhs: number | null;
  moderate_best_value_lakhs: number | null;
  aggressive_best_value_lakhs: number | null;
};

export async function fetchRiskAppetiteFigures(
  amountLakhs: number,
  durationMonths: number
): Promise<RiskAppetiteFigures> {
  const res = await apiFetch(
    `${apiBase()}/api/investment-options/risk-appetite?amount_lakhs=${amountLakhs}&duration_months=${durationMonths}`,
    { cache: "no-store" }
  );
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(typeof err?.error === "string" ? err.error : `API error ${res.status}`);
  }
  return res.json();
}

export type FdOptionRow = {
  fd_universe_id: number;
  bank_id: number;
  bank_name: string;
  bank_type: BankType;
  flexible_fd_available: boolean;
  tenure_start_days: number;
  tenure_end_days: number;
  rate_pct: number;
  effective_rate_pct: number;
  women_rate_applied: boolean;
  amount_lakhs: number;
  is_mine: boolean;
  is_preferred: boolean;
};

export type FdOptionsResult = {
  has_my_banks: boolean;
  rows: FdOptionRow[];
};

export async function fetchFdOptions(
  profileId: number,
  amountLakhs: number,
  bandKey: DurationBandKey
): Promise<FdOptionsResult> {
  const res = await apiFetch(
    `${apiBase()}/api/investor-profiles/${profileId}/analysis/fd-comparison?amount_lakhs=${amountLakhs}&band_key=${bandKey}`,
    { cache: "no-store" }
  );
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(typeof err?.error === "string" ? err.error : `API error ${res.status}`);
  }
  return res.json();
}

// State-persistence fix -- resume the "New MF Investment" flow where she
// left off instead of losing in-progress state on navigation.
export type MfInvestmentDraft = {
  investor_profile_id: number;
  amount_lakhs: string;
  duration_band_key: DurationBandKey | null;
  risk_appetite: "conservative" | "moderate" | "aggressive" | null;
  fd_convenience: "own_only" | "open_to_explore" | null;
  updated_at: string;
};

export async function fetchMfInvestmentDraft(profileId: number): Promise<MfInvestmentDraft | null> {
  const res = await apiFetch(`${apiBase()}/api/investor-profiles/${profileId}/mf-investment-draft`, {
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`API error ${res.status}`);
  const data = (await res.json()) as { draft: MfInvestmentDraft | null };
  return data.draft;
}

// Entry point for "continue a previous draft" before any profile is
// selected (e.g. right after an app restart) -- every saved draft across
// every profile, not just one.
export type MfInvestmentDraftListItem = MfInvestmentDraft & { profile_name: string };

export async function fetchMfInvestmentDrafts(): Promise<MfInvestmentDraftListItem[]> {
  const res = await apiFetch(`${apiBase()}/api/mf-investment-drafts`, { cache: "no-store" });
  if (!res.ok) throw new Error(`API error ${res.status}`);
  const data = (await res.json()) as { drafts: MfInvestmentDraftListItem[] };
  return data.drafts;
}

export async function saveMfInvestmentDraft(
  profileId: number,
  draft: {
    amount_lakhs: number;
    duration_band_key: DurationBandKey | null;
    risk_appetite: "conservative" | "moderate" | "aggressive" | null;
    fd_convenience: "own_only" | "open_to_explore" | null;
  }
): Promise<void> {
  const res = await apiFetch(`${apiBase()}/api/investor-profiles/${profileId}/mf-investment-draft`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(draft),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(typeof err?.error === "string" ? err.error : `API error ${res.status}`);
  }
}

/** Triggered only by the "Get a second opinion" button in the chat UI.
 *  Returns the new critique run (its `reply` is the critique text itself,
 *  ready to render as its own card). */
export async function fetchSecondOpinion(runId: number): Promise<AgentRunDetail> {
  const res = await apiFetch(`${apiBase()}/api/agent-runs/${runId}/second-opinion`, {
    method: "POST",
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(
      typeof err?.error === "string" ? err.error : `Second opinion failed (${res.status})`
    );
  }
  const data = (await res.json()) as { run: AgentRunDetail };
  return data.run;
}
