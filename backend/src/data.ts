import { pool } from "./db.js";
import { PENDING_ACTION_TTL_MINUTES } from "./config.js";
import { fetchAmfiNavAll, parseAmfiNavAll } from "./mf-scraper/amfi-nav-refresh.js";
import type {
  FlowRow,
  InvestmentBucketRow,
  LumpSumRow,
  SettingsRow,
  SwpPlanRow,
} from "./projection.js";

// Minimal duck-typed interface rather than importing pg's Pool/PoolClient
// union -- update/addExpense below need to run either standalone (the
// shared pool) or inside an existing transaction (approvePendingAction's
// client), and both satisfy this shape.
type Queryable = {
  query: (text: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount: number | null }>;
};

export async function loadSettings(): Promise<SettingsRow> {
  const { rows } = await pool.query<SettingsRow>(
    `SELECT inflation_pct, start_age, end_age FROM app_settings WHERE id = 1`
  );
  if (!rows[0]) throw new Error("Missing app_settings row");
  return rows[0];
}

export async function loadInvestmentBuckets(): Promise<InvestmentBucketRow[]> {
  const { rows } = await pool.query<InvestmentBucketRow>(
    `SELECT name, corpus_lakhs, return_pct, asset_class FROM investment_buckets ORDER BY id`
  );
  return rows;
}

export async function loadFlows(): Promise<FlowRow[]> {
  const { rows } = await pool.query<FlowRow>(
    `SELECT age, inflow_lakhs, outflow_lakhs FROM annual_flows ORDER BY age`
  );
  return rows;
}

export async function loadLumpSumOutgoes(): Promise<LumpSumRow[]> {
  const { rows } = await pool.query<LumpSumRow>(
    `SELECT age, amount_lakhs FROM lump_sum_outgoes ORDER BY age, id`
  );
  return rows;
}

export async function loadLumpSumInflows(): Promise<LumpSumRow[]> {
  const { rows } = await pool.query<LumpSumRow>(
    `SELECT age, amount_lakhs FROM lump_sum_inflows ORDER BY age, id`
  );
  return rows;
}

export async function loadSwpPlans(): Promise<SwpPlanRow[]> {
  const { rows } = await pool.query<SwpPlanRow>(
    `SELECT start_age, end_age, monthly_amount_lakhs
     FROM swp_plans ORDER BY start_age, id`
  );
  return rows;
}

export function filterLumps(
  lumps: { age: number; amount_lakhs: number }[],
  startAge: number,
  endAge: number
) {
  return lumps.filter((l) => l.age >= startAge && l.age <= endAge);
}

type SettingsField = "inflation_pct" | "start_age" | "end_age";
type BucketField = "corpus_lakhs" | "return_pct";

// Explicit switches (not string interpolation of the field name) so a
// column can never be injected via the input -- only these literals exist.
function settingsColumn(field: SettingsField): string {
  switch (field) {
    case "inflation_pct":
      return "inflation_pct";
    case "start_age":
      return "start_age";
    case "end_age":
      return "end_age";
  }
}

function bucketColumn(field: BucketField): string {
  switch (field) {
    case "corpus_lakhs":
      return "corpus_lakhs";
    case "return_pct":
      return "return_pct";
  }
}

export type UpdateAssumptionInput =
  | { kind: "settings"; field: SettingsField; value: number }
  | { kind: "bucket"; bucket_name: string; field: BucketField; value: number };

export async function updateAssumption(
  input: UpdateAssumptionInput,
  db: Queryable = pool
): Promise<void> {
  if (input.kind === "settings") {
    const column = settingsColumn(input.field);
    await db.query(
      `UPDATE app_settings SET ${column} = $1, updated_at = NOW() WHERE id = 1`,
      [input.value]
    );
    return;
  }

  const column = bucketColumn(input.field);
  const { rowCount } = await db.query(
    `UPDATE investment_buckets SET ${column} = $1 WHERE name = $2`,
    [input.value, input.bucket_name]
  );
  if (rowCount === 0) {
    throw new Error(`No investment bucket named "${input.bucket_name}"`);
  }
}

export type AddExpenseInput = { age: number; amount_lakhs: number };

/** One-off outgo at a given age. Only affects the projection if the age
 *  falls within the current app_settings start_age/end_age range. */
export async function addExpense(
  input: AddExpenseInput,
  db: Queryable = pool
): Promise<void> {
  await db.query(
    `INSERT INTO lump_sum_outgoes (age, amount_lakhs) VALUES ($1, $2)`,
    [input.age, input.amount_lakhs]
  );
}

export type LlmModelRow = {
  id: string;
  label: string;
  vendor: string;
  model_id: string;
  is_active: boolean;
  is_critic: boolean;
};

export async function listLlmModels(): Promise<LlmModelRow[]> {
  const { rows } = await pool.query<LlmModelRow>(
    `SELECT id, label, vendor, model_id, is_active, is_critic FROM llm_models ORDER BY created_at`
  );
  return rows;
}

export async function loadActiveLlmModel(): Promise<LlmModelRow | null> {
  const { rows } = await pool.query<LlmModelRow>(
    `SELECT id, label, vendor, model_id, is_active, is_critic FROM llm_models WHERE is_active = true LIMIT 1`
  );
  return rows[0] ?? null;
}

export type AddLlmModelInput = {
  id: string;
  label: string;
  vendor: string;
  model_id: string;
};

export async function addLlmModel(input: AddLlmModelInput): Promise<void> {
  await pool.query(
    `INSERT INTO llm_models (id, label, vendor, model_id) VALUES ($1, $2, $3, $4)`,
    [input.id, input.label, input.vendor, input.model_id]
  );
}

export async function activateLlmModel(id: string): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rowCount } = await client.query(`SELECT 1 FROM llm_models WHERE id = $1`, [id]);
    if (rowCount === 0) throw new Error(`No LLM model with id "${id}"`);
    await client.query(`UPDATE llm_models SET is_active = false WHERE is_active = true`);
    await client.query(`UPDATE llm_models SET is_active = true WHERE id = $1`, [id]);
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

/** The critic (runCritic, agent.ts) must use a different model than the
 *  active (chat) one, unless this is the only model in the catalog --
 *  enforced here at write time (and again at read time in
 *  llm/registry.ts's getCriticProvider, in case the active model changes
 *  later and happens to collide with a previously-set critic pick). */
export async function activateCriticLlmModel(id: string): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query<{ is_active: boolean }>(
      `SELECT is_active FROM llm_models WHERE id = $1`,
      [id]
    );
    if (rows.length === 0) throw new Error(`No LLM model with id "${id}"`);
    if (rows[0].is_active) {
      const { rows: countRows } = await client.query<{ count: string }>(
        `SELECT COUNT(*) FROM llm_models`
      );
      if (Number(countRows[0].count) > 1) {
        throw new Error(
          "The critic can't use the same model as the chat agent -- pick a different one (or remove the others to share)."
        );
      }
    }
    await client.query(`UPDATE llm_models SET is_critic = false WHERE is_critic = true`);
    await client.query(`UPDATE llm_models SET is_critic = true WHERE id = $1`, [id]);
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

export async function removeLlmModel(id: string): Promise<void> {
  const { rows } = await pool.query<{ is_active: boolean; is_critic: boolean }>(
    `SELECT is_active, is_critic FROM llm_models WHERE id = $1`,
    [id]
  );
  if (rows.length === 0) throw new Error(`No LLM model with id "${id}"`);
  if (rows[0].is_active) {
    throw new Error("Cannot delete the active model -- activate a different one first.");
  }
  if (rows[0].is_critic) {
    throw new Error("Cannot delete the critic model -- choose a different one first.");
  }
  await pool.query(`DELETE FROM llm_models WHERE id = $1`, [id]);
}

export type PendingActionStatus = "pending" | "approved" | "rejected" | "expired";

export type PendingActionRow = {
  id: number;
  agent_run_id: number | null;
  tool_name: string;
  proposed_input: unknown;
  before_summary: unknown;
  after_summary: unknown;
  status: PendingActionStatus;
  reason: string | null;
  decided_at: string | null;
  decided_by: string | null;
  created_at: string;
  expires_at: string;
};

export async function insertPendingAction(input: {
  toolName: string;
  proposedInput: unknown;
  beforeSummary: unknown;
  afterSummary: unknown;
  /** Overrides the default 30-minute TTL -- the default assumes a chat
   *  session where approve/reject happens in the same sitting, which
   *  doesn't fit every proposal kind (e.g. an FD-scrape proposal she may
   *  want to sit with and compare against the live page before deciding). */
  ttlMinutes?: number;
}): Promise<number> {
  const expiresAt = new Date(Date.now() + (input.ttlMinutes ?? PENDING_ACTION_TTL_MINUTES) * 60_000);
  const { rows } = await pool.query<{ id: number }>(
    `INSERT INTO pending_actions (tool_name, proposed_input, before_summary, after_summary, expires_at)
     VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [
      input.toolName,
      JSON.stringify(input.proposedInput),
      JSON.stringify(input.beforeSummary),
      JSON.stringify(input.afterSummary),
      expiresAt,
    ]
  );
  return rows[0].id;
}

/** Links proposals surfaced during an agent run to that run's audit row --
 *  done after the fact because agent_runs is only written once the run
 *  completes, while a proposal is created mid-loop (see agent.ts). */
export async function linkPendingActionsToRun(
  agentRunId: number,
  pendingActionIds: number[]
): Promise<void> {
  if (pendingActionIds.length === 0) return;
  await pool.query(
    `UPDATE pending_actions SET agent_run_id = $1 WHERE id = ANY($2::int[])`,
    [agentRunId, pendingActionIds]
  );
}

async function expireStalePendingActions(db: Queryable = pool): Promise<void> {
  await db.query(
    `UPDATE pending_actions SET status = 'expired' WHERE status = 'pending' AND expires_at < NOW()`
  );
}

export async function listPendingActions(
  status?: PendingActionStatus
): Promise<PendingActionRow[]> {
  await expireStalePendingActions();
  const { rows } = status
    ? await pool.query<PendingActionRow>(
        `SELECT * FROM pending_actions WHERE status = $1 ORDER BY created_at DESC`,
        [status]
      )
    : await pool.query<PendingActionRow>(
        `SELECT * FROM pending_actions ORDER BY created_at DESC`
      );
  return rows;
}

export type DecidePendingActionOutcome =
  | { outcome: "not_found" }
  | { outcome: "already_decided"; row: PendingActionRow }
  | { outcome: "expired"; row: PendingActionRow }
  | { outcome: "decided"; row: PendingActionRow };

const APPLY_BY_TOOL_NAME: Record<
  string,
  (input: any, db: Queryable) => Promise<void>
> = {
  propose_update_assumption: (input, db) => updateAssumption(input, db),
  propose_add_expense: (input, db) => addExpense(input, db),
  propose_fd_rate_scrape: (input, db) => applyFdRateScrape(input, db),
};

/** Shared by approve/reject: locks the row, lazily expires it if its TTL
 *  passed, and short-circuits if it's already been decided -- this is what
 *  makes approving (or rejecting) the same id twice a no-op rather than a
 *  double-write. Returns null once it has already sent a response-worthy
 *  outcome back, so the caller can just `return` that outcome without
 *  doing its own work. */
async function lockPendingAction(
  client: Queryable,
  id: number
): Promise<
  { shortCircuit: DecidePendingActionOutcome } | { shortCircuit: null; row: PendingActionRow }
> {
  await expireStalePendingActions(client);
  const { rows } = await client.query(
    `SELECT * FROM pending_actions WHERE id = $1 FOR UPDATE`,
    [id]
  );
  const row = rows[0] as PendingActionRow | undefined;
  if (!row) return { shortCircuit: { outcome: "not_found" } };
  if (row.status === "expired") return { shortCircuit: { outcome: "expired", row } };
  if (row.status !== "pending") return { shortCircuit: { outcome: "already_decided", row } };
  return { shortCircuit: null, row };
}

export async function approvePendingAction(
  id: number,
  decidedBy: string
): Promise<DecidePendingActionOutcome> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const locked = await lockPendingAction(client, id);
    if (locked.shortCircuit) {
      await client.query("COMMIT");
      return locked.shortCircuit;
    }

    const apply = APPLY_BY_TOOL_NAME[locked.row.tool_name];
    if (!apply) {
      throw new Error(`No apply handler for proposal tool "${locked.row.tool_name}"`);
    }
    await apply(locked.row.proposed_input, client);

    // Strips screenshot_data_uri (and any PDF-as-review-artifact data URI,
    // same key) from after_summary once a decision is made -- it's only
    // needed during the review window, and these are large (a full-page
    // PNG or an entire PDF as base64), unlike the rest of this row's data.
    // A no-op JSONB key removal for every other pending-action kind, which
    // never had this key in the first place. The rates themselves (or
    // whatever else is in after_summary) are kept for audit history.
    const { rows } = await client.query<PendingActionRow>(
      `UPDATE pending_actions
       SET status = 'approved', decided_at = NOW(), decided_by = $2,
           after_summary = after_summary - 'screenshot_data_uri'
       WHERE id = $1 RETURNING *`,
      [id, decidedBy]
    );
    await client.query("COMMIT");
    return { outcome: "decided", row: rows[0] };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

export async function rejectPendingAction(
  id: number,
  decidedBy: string,
  reason?: string
): Promise<DecidePendingActionOutcome> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const locked = await lockPendingAction(client, id);
    if (locked.shortCircuit) {
      await client.query("COMMIT");
      return locked.shortCircuit;
    }

    // Same screenshot_data_uri cleanup as approvePendingAction -- see the
    // comment there.
    const { rows } = await client.query<PendingActionRow>(
      `UPDATE pending_actions
       SET status = 'rejected', decided_at = NOW(), decided_by = $2, reason = $3,
           after_summary = after_summary - 'screenshot_data_uri'
       WHERE id = $1 RETURNING *`,
      [id, decidedBy, reason ?? null]
    );
    await client.query("COMMIT");
    return { outcome: "decided", row: rows[0] };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

export type AgentRunRow = {
  id: number;
  created_at: string;
  model: string;
  user_message: string;
  reply: string | null;
  tool_calls: unknown;
  llm_calls: unknown;
  input_tokens: number | null;
  output_tokens: number | null;
  status: string;
  error: string | null;
  total_latency_ms: number | null;
  iteration_count: number | null;
  retry_count: number;
  stop_reason: string | null;
  cost_usd: string | null;
  /** 'chat' (the default, ordinary chat turns) or 'critique' (a second
   *  opinion on another run, see parent_run_id) -- same table, same
   *  columns, so a critique run gets the admin list/stats/detail pages for
   *  free instead of needing a parallel schema. */
  kind: string;
  parent_run_id: number | null;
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

/** List view intentionally omits tool_calls/llm_calls -- those can be
 *  sizeable JSON blobs and the list page doesn't render them; the detail
 *  endpoint below selects everything for one row. */
export async function listAgentRuns(
  filters: AgentRunFilters
): Promise<{ rows: Omit<AgentRunRow, "tool_calls" | "llm_calls">[]; total: number }> {
  const conditions: string[] = [];
  const params: unknown[] = [];
  if (filters.status) {
    params.push(filters.status);
    conditions.push(`status = $${params.length}`);
  }
  if (filters.stopReason) {
    params.push(filters.stopReason);
    conditions.push(`stop_reason = $${params.length}`);
  }
  if (filters.model) {
    params.push(filters.model);
    conditions.push(`model = $${params.length}`);
  }
  if (filters.fromDate) {
    params.push(filters.fromDate);
    conditions.push(`created_at >= $${params.length}`);
  }
  if (filters.toDate) {
    params.push(filters.toDate);
    conditions.push(`created_at <= $${params.length}`);
  }
  const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";

  const pageSize = Math.min(Math.max(filters.pageSize ?? 20, 1), 100);
  const page = Math.max(filters.page ?? 1, 1);
  const offset = (page - 1) * pageSize;

  const { rows } = await pool.query<Omit<AgentRunRow, "tool_calls" | "llm_calls">>(
    `SELECT id, created_at, model, user_message, reply, input_tokens, output_tokens, status, error,
            total_latency_ms, iteration_count, retry_count, stop_reason, cost_usd, kind, parent_run_id
     FROM agent_runs ${where}
     ORDER BY created_at DESC
     LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, pageSize, offset]
  );
  const { rows: countRows } = await pool.query<{ count: string }>(
    `SELECT COUNT(*) FROM agent_runs ${where}`,
    params
  );
  return { rows, total: Number(countRows[0].count) };
}

export async function getAgentRun(id: number): Promise<AgentRunRow | null> {
  const { rows } = await pool.query<AgentRunRow>(`SELECT * FROM agent_runs WHERE id = $1`, [id]);
  return rows[0] ?? null;
}

/** Critique runs (kind='critique') that reviewed this chat run, oldest
 *  first -- you can ask for a second opinion more than once on the same
 *  run, so this is a list, not a single optional row. */
export async function listCritiquesForRun(
  parentRunId: number
): Promise<Omit<AgentRunRow, "tool_calls" | "llm_calls">[]> {
  const { rows } = await pool.query<Omit<AgentRunRow, "tool_calls" | "llm_calls">>(
    `SELECT id, created_at, model, user_message, reply, input_tokens, output_tokens, status, error,
            total_latency_ms, iteration_count, retry_count, stop_reason, cost_usd, kind, parent_run_id
     FROM agent_runs
     WHERE parent_run_id = $1
     ORDER BY created_at ASC`,
    [parentRunId]
  );
  return rows;
}

export type AgentRunStats = {
  runsPerDay: { day: string; count: number }[];
  failureRate: number;
  avgCostUsd: number | null;
  p95LatencyMs: number | null;
  topTools: { name: string; count: number }[];
};

export async function getAgentRunStats(): Promise<AgentRunStats> {
  const [runsPerDay, failure, avgCost, p95, topTools] = await Promise.all([
    pool.query<{ day: string; count: string }>(
      `SELECT to_char(date_trunc('day', created_at), 'YYYY-MM-DD') AS day, COUNT(*) AS count
       FROM agent_runs
       WHERE created_at >= NOW() - INTERVAL '14 days'
       GROUP BY day
       ORDER BY day DESC`
    ),
    pool.query<{ rate: string | null }>(
      `SELECT (COUNT(*) FILTER (WHERE status = 'error'))::float / NULLIF(COUNT(*), 0) AS rate
       FROM agent_runs`
    ),
    pool.query<{ avg: string | null }>(`SELECT AVG(cost_usd) AS avg FROM agent_runs WHERE cost_usd IS NOT NULL`),
    pool.query<{ p95: string | null }>(
      `SELECT percentile_cont(0.95) WITHIN GROUP (ORDER BY total_latency_ms) AS p95
       FROM agent_runs WHERE total_latency_ms IS NOT NULL`
    ),
    pool.query<{ name: string; count: string }>(
      `SELECT elem->>'name' AS name, COUNT(*) AS count
       FROM agent_runs, jsonb_array_elements(tool_calls) AS elem
       GROUP BY name
       ORDER BY count DESC
       LIMIT 10`
    ),
  ]);

  return {
    runsPerDay: runsPerDay.rows.map((r) => ({ day: r.day, count: Number(r.count) })),
    failureRate: failure.rows[0]?.rate != null ? Number(failure.rows[0].rate) : 0,
    avgCostUsd: avgCost.rows[0]?.avg != null ? Number(avgCost.rows[0].avg) : null,
    p95LatencyMs: p95.rows[0]?.p95 != null ? Number(p95.rows[0].p95) : null,
    topTools: topTools.rows.map((r) => ({ name: r.name, count: Number(r.count) })),
  };
}

// --- MF screener (design_considerations.txt, git-ignored) -- F1 data sources ---

export type BankType = "large_bank" | "small_bank" | "nbfc";

export type BankRow = {
  id: number;
  name: string;
  type: BankType;
  flexible_fd_available: boolean;
  created_at: string;
};

export async function listBanks(): Promise<BankRow[]> {
  const { rows } = await pool.query<BankRow>(
    `SELECT id, name, type, flexible_fd_available, created_at FROM banks ORDER BY name`
  );
  return rows;
}

/** Accepts multiple names at once (the admin UI's comma-separated input),
 *  all given the same type -- splitting into one insert per name on the
 *  caller's side kept this simpler than a bulk-insert statement.
 *  flexible_fd_available defaults false (the column's own DB default) for
 *  a bulk add -- toggled per-bank afterward via updateBank, since a batch
 *  of differently-named banks added in one go can't sensibly share a
 *  single flexible-payout answer. */
export async function addBanks(names: string[], type: BankType): Promise<void> {
  for (const name of names) {
    await pool.query(`INSERT INTO banks (name, type) VALUES ($1, $2)`, [name, type]);
  }
}

export async function updateBank(
  id: number,
  name: string,
  type: BankType,
  flexibleFdAvailable: boolean
): Promise<void> {
  const { rowCount } = await pool.query(
    `UPDATE banks SET name = $1, type = $2, flexible_fd_available = $3 WHERE id = $4`,
    [name, type, flexibleFdAvailable, id]
  );
  if (rowCount === 0) throw new Error(`No bank with id ${id}`);
}

export async function removeBank(id: number): Promise<void> {
  const { rows: sourceRows } = await pool.query(`SELECT 1 FROM fd_data_source WHERE bank_id = $1`, [
    id,
  ]);
  if (sourceRows.length > 0) {
    throw new Error("Cannot delete this bank -- it still has a data source on file. Remove that first.");
  }
  const { rows: profileRows } = await pool.query(
    `SELECT 1 FROM investor_profile_banks WHERE bank_id = $1`,
    [id]
  );
  if (profileRows.length > 0) {
    throw new Error("Cannot delete this bank -- at least one investor profile still references it.");
  }
  const { rowCount } = await pool.query(`DELETE FROM banks WHERE id = $1`, [id]);
  if (rowCount === 0) throw new Error(`No bank with id ${id}`);
}

// --- fd_data_source: one row per bank (migration 017) ---

export type FdDataSourceRow = {
  id: number;
  bank_id: number;
  bank_name: string;
  bank_type: BankType;
  name: string | null;
  source_uri: string;
  alt_uri: string | null;
  last_refreshed_date: string | null;
  refresh_cadence_days: number;
  /** Text of the tab/button to click (e.g. "Maturity", "Cumulative")
   *  before taking the review screenshot -- see migration 019. Null when
   *  the page has no payout-frequency tabs. Only affects the screenshot;
   *  extraction always reads the full page text regardless. */
  maturity_tab_label: string | null;
};

const FD_DATA_SOURCE_SELECT = `
  SELECT fds.id, fds.bank_id, b.name AS bank_name, b.type AS bank_type,
         fds.name, fds.source_uri, fds.alt_uri,
         to_char(fds.last_refreshed_date, 'YYYY-MM-DD') AS last_refreshed_date,
         fds.refresh_cadence_days, fds.maturity_tab_label
  FROM fd_data_source fds
  JOIN banks b ON b.id = fds.bank_id`;

export async function listFdDataSources(): Promise<FdDataSourceRow[]> {
  const { rows } = await pool.query<FdDataSourceRow>(`${FD_DATA_SOURCE_SELECT} ORDER BY b.name`);
  return rows;
}

export async function getFdDataSourceById(id: number): Promise<FdDataSourceRow | null> {
  const { rows } = await pool.query<FdDataSourceRow>(`${FD_DATA_SOURCE_SELECT} WHERE fds.id = $1`, [
    id,
  ]);
  return rows[0] ?? null;
}

export async function addFdDataSource(
  bankId: number,
  name: string | null,
  sourceUri: string,
  altUri: string | null,
  refreshCadenceDays: number,
  maturityTabLabel: string | null
): Promise<void> {
  try {
    await pool.query(
      `INSERT INTO fd_data_source (bank_id, name, source_uri, alt_uri, refresh_cadence_days, maturity_tab_label)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [bankId, name, sourceUri, altUri, refreshCadenceDays, maturityTabLabel]
    );
  } catch (err) {
    // 23505 = unique_violation (bank_id) -- this bank already has a source.
    if ((err as { code?: string }).code === "23505") {
      throw new Error("This bank already has a data source -- edit it instead of adding a duplicate.");
    }
    throw err;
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
  const { rowCount } = await pool.query(
    `UPDATE fd_data_source SET name = $1, source_uri = $2, alt_uri = $3, refresh_cadence_days = $4,
            maturity_tab_label = $5
     WHERE id = $6`,
    [name, sourceUri, altUri, refreshCadenceDays, maturityTabLabel, id]
  );
  if (rowCount === 0) throw new Error(`No FD data source with id ${id}`);
}

export async function removeFdDataSource(id: number): Promise<void> {
  const { rows } = await pool.query(`SELECT 1 FROM fd_universe WHERE data_source_id = $1`, [id]);
  if (rows.length > 0) {
    throw new Error("Cannot delete this data source -- it still has FD rates on file. Remove those first.");
  }
  const { rowCount } = await pool.query(`DELETE FROM fd_data_source WHERE id = $1`, [id]);
  if (rowCount === 0) throw new Error(`No FD data source with id ${id}`);
}

// --- fd_universe: tenure-range FD rates, keyed by data source (migration 017) ---

export type FdUniverseRow = {
  id: number;
  data_source_id: number;
  bank_id: number;
  bank_name: string;
  bank_type: BankType;
  flexible_fd_available: boolean;
  tenure_start_days: number;
  tenure_end_days: number;
  rate_pct: string;
  women_specific_rate_pct: string | null;
};

export async function listFdUniverse(): Promise<FdUniverseRow[]> {
  const { rows } = await pool.query<FdUniverseRow>(
    `SELECT fu.id, fu.data_source_id, fds.bank_id, b.name AS bank_name, b.type AS bank_type,
            b.flexible_fd_available, fu.tenure_start_days, fu.tenure_end_days, fu.rate_pct,
            fu.women_specific_rate_pct
     FROM fd_universe fu
     JOIN fd_data_source fds ON fds.id = fu.data_source_id
     JOIN banks b ON b.id = fds.bank_id
     ORDER BY b.name, fu.tenure_start_days`
  );
  return rows;
}

async function resolveFdDataSourceId(bankId: number): Promise<number> {
  const { rows } = await pool.query<{ id: number }>(
    `SELECT id FROM fd_data_source WHERE bank_id = $1`,
    [bankId]
  );
  if (rows.length === 0) {
    throw new Error("This bank has no configured data source yet -- add one first.");
  }
  return rows[0].id;
}

export async function addFdUniverseRate(
  bankId: number,
  tenureStartDays: number,
  tenureEndDays: number,
  ratePct: number
): Promise<void> {
  const dataSourceId = await resolveFdDataSourceId(bankId);
  try {
    await pool.query(
      `INSERT INTO fd_universe (data_source_id, tenure_start_days, tenure_end_days, rate_pct)
       VALUES ($1, $2, $3, $4)`,
      [dataSourceId, tenureStartDays, tenureEndDays, ratePct]
    );
  } catch (err) {
    // 23P01 = exclusion_violation -- this range overlaps an existing one
    // for this bank, which would make "which band does X days fall into"
    // ambiguous.
    if ((err as { code?: string }).code === "23P01") {
      throw new Error(
        "This tenure range overlaps with an existing one for this bank -- adjust the range or edit the existing entry instead."
      );
    }
    throw err;
  }
}

export async function updateFdUniverseRate(
  id: number,
  tenureStartDays: number,
  tenureEndDays: number,
  ratePct: number
): Promise<void> {
  try {
    const { rowCount } = await pool.query(
      `UPDATE fd_universe SET tenure_start_days = $1, tenure_end_days = $2, rate_pct = $3
       WHERE id = $4`,
      [tenureStartDays, tenureEndDays, ratePct, id]
    );
    if (rowCount === 0) throw new Error(`No FD universe row with id ${id}`);
  } catch (err) {
    if ((err as { code?: string }).code === "23P01") {
      throw new Error(
        "This tenure range overlaps with an existing one for this bank -- adjust the range instead."
      );
    }
    throw err;
  }
}

export async function removeFdUniverseRate(id: number): Promise<void> {
  const { rowCount } = await pool.query(`DELETE FROM fd_universe WHERE id = $1`, [id]);
  if (rowCount === 0) throw new Error(`No FD universe row with id ${id}`);
}

type FdRateScrapeRate = {
  tenure_start_days: number;
  tenure_end_days: number;
  // Only present on freshly-scraped rows (see extract.ts) -- review-display
  // only, never written to fd_universe, so already-committed rows snapshotted
  // into before_summary won't have one.
  tenure_label?: string;
  rate_pct: number;
  women_specific_rate_pct: number | null;
};

type FdRateScrapeProposal = {
  data_source_id: number;
  rates: FdRateScrapeRate[];
};

/** Approve handler for propose_fd_rate_scrape -- a full transactional
 *  replace of this bank's fd_universe rows, same shape as
 *  setBanksForProfile's replace-all pattern. A scrape represents the
 *  bank's current full rate card, not an incremental diff, so replacing
 *  rather than merging is correct here. last_refreshed_date is stamped
 *  only on approval (actually pulling + accepting fresh rates), not at
 *  scrape time -- a rejected proposal shouldn't look like a successful
 *  refresh. */
async function applyFdRateScrape(input: FdRateScrapeProposal, db: Queryable): Promise<void> {
  await db.query(`DELETE FROM fd_universe WHERE data_source_id = $1`, [input.data_source_id]);
  for (const rate of input.rates) {
    await db.query(
      `INSERT INTO fd_universe (data_source_id, tenure_start_days, tenure_end_days, rate_pct, women_specific_rate_pct)
       VALUES ($1, $2, $3, $4, $5)`,
      [
        input.data_source_id,
        rate.tenure_start_days,
        rate.tenure_end_days,
        rate.rate_pct,
        rate.women_specific_rate_pct,
      ]
    );
  }
  await db.query(`UPDATE fd_data_source SET last_refreshed_date = NOW()::date WHERE id = $1`, [
    input.data_source_id,
  ]);
}

/** Stages a scrape result as a pending action rather than writing it
 *  directly -- "never trust a parsed number silently," same principle
 *  used elsewhere in this app. before_summary snapshots the bank's
 *  current fd_universe rows so the review UI can show a diff; after
 *  _summary carries the proposed rates plus the screenshot captured at
 *  scrape time, so she can visually confirm the extraction before
 *  approving. 24-hour TTL (vs. the 30-minute default) -- this isn't a
 *  "decide right now" chat proposal, she may want to sit with the
 *  screenshot and compare it against the live page first. */
export async function stageFdRateScrapeProposal(
  dataSourceId: number,
  rates: FdRateScrapeRate[],
  screenshotDataUri: string
): Promise<number> {
  const { rows: existingRows } = await pool.query(
    `SELECT tenure_start_days, tenure_end_days, rate_pct, women_specific_rate_pct
     FROM fd_universe WHERE data_source_id = $1 ORDER BY tenure_start_days`,
    [dataSourceId]
  );
  return insertPendingAction({
    toolName: "propose_fd_rate_scrape",
    proposedInput: { data_source_id: dataSourceId, rates },
    beforeSummary: { rates: existingRows },
    afterSummary: { rates, screenshot_data_uri: screenshotDataUri },
    ttlMinutes: 24 * 60,
  });
}

// --- mf_data_source: true global singleton (migration 015 + 017) ---

export type MfDataSourceRow = {
  id: number;
  name: string | null;
  source_uri: string | null;
  alt_uri: string | null;
  last_refreshed_date: string | null;
  refresh_cadence_days: number;
};

export async function getMfDataSource(): Promise<MfDataSourceRow> {
  const { rows } = await pool.query<MfDataSourceRow>(
    `SELECT id, name, source_uri, alt_uri,
            to_char(last_refreshed_date, 'YYYY-MM-DD') AS last_refreshed_date,
            refresh_cadence_days
     FROM mf_data_source WHERE id = 1`
  );
  return rows[0];
}

export async function updateMfDataSource(
  name: string | null,
  sourceUri: string,
  altUri: string | null,
  refreshCadenceDays: number
): Promise<void> {
  await pool.query(
    `UPDATE mf_data_source SET name = $1, source_uri = $2, alt_uri = $3, refresh_cadence_days = $4
     WHERE id = 1`,
    [name, sourceUri, altUri, refreshCadenceDays]
  );
}

/** The ongoing daily NAV feed -- unlike mf-scraper/backfill.ts's one-
 *  time historical pull per fund from mfapi.in, this is a single fetch
 *  of AMFI's whole-market NAVAll.txt (one row per scheme, today's NAV
 *  only) matched against whatever funds already exist in mf_universe --
 *  both the Direct scheme_code and, when set, the Regular
 *  regular_scheme_code (migration 026), so a fund's Regular NAV series
 *  stays as fresh as its Direct one once it's been backfilled once.
 *  Scheme codes not in the catalog are silently ignored -- this app only
 *  ever wants NAVs for curated funds, not all ~40,000 schemes AMFI
 *  tracks. Same derived-column refresh as backfillMfNavs: return
 *  columns and holdings' current_value get recomputed for every touched
 *  fund in the same transaction as the NAV insert. Safe to run in a
 *  single request despite covering every curated fund at once (unlike a
 *  hypothetical bulk per-fund backfill) because it's exactly one
 *  external fetch, not N -- the per-fund cost is pure in-memory parsing
 *  and cheap DB writes. */
export async function refreshMfDataSource(): Promise<{ matched: number; inserted: number }> {
  const source = await getMfDataSource();
  if (!source.source_uri) {
    throw new Error("MF data source has no source_uri configured.");
  }
  const text = await fetchAmfiNavAll(source.source_uri);
  const parsedRows = parseAmfiNavAll(text);

  const { rows: catalogRows } = await pool.query<{
    id: number;
    scheme_code: string;
    regular_scheme_code: string | null;
  }>(`SELECT id, scheme_code, regular_scheme_code FROM mf_universe`);
  const targetByCode = new Map<string, { mfUniverseId: number; isDirect: boolean }>();
  for (const r of catalogRows) {
    targetByCode.set(r.scheme_code, { mfUniverseId: r.id, isDirect: true });
    if (r.regular_scheme_code) {
      targetByCode.set(r.regular_scheme_code, { mfUniverseId: r.id, isDirect: false });
    }
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    let inserted = 0;
    const touchedFundIds = new Set<number>();
    for (const row of parsedRows) {
      const target = targetByCode.get(row.schemeCode);
      if (target === undefined) continue;
      const { rowCount } = await client.query(
        `INSERT INTO mf_navs (mf_universe_id, is_direct, nav_date, nav) VALUES ($1, $2, $3, $4)
         ON CONFLICT (mf_universe_id, is_direct, nav_date) DO NOTHING`,
        [target.mfUniverseId, target.isDirect, row.navDate, row.nav]
      );
      if (rowCount) inserted += rowCount;
      touchedFundIds.add(target.mfUniverseId);
    }
    for (const mfUniverseId of touchedFundIds) {
      await client.query(`UPDATE mf_universe SET last_refreshed_date = NOW()::date WHERE id = $1`, [
        mfUniverseId,
      ]);
      await recomputeMfReturns(mfUniverseId, client);
      await recomputeHoldingsCurrentValue(mfUniverseId, client);
    }
    await client.query(`UPDATE mf_data_source SET last_refreshed_date = NOW()::date WHERE id = 1`);
    await client.query("COMMIT");
    return { matched: touchedFundIds.size, inserted };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

// --- MF screener -- F5.1 investor profiles ---

export type InvestorGender = "male" | "female";

export type InvestorProfileRow = {
  id: number;
  name: string;
  gender: InvestorGender | null;
  created_at: string;
};

export async function listInvestorProfiles(): Promise<InvestorProfileRow[]> {
  const { rows } = await pool.query<InvestorProfileRow>(
    `SELECT id, name, gender, created_at FROM investor_profiles ORDER BY name`
  );
  return rows;
}

export async function addInvestorProfile(name: string, gender: InvestorGender): Promise<void> {
  try {
    await pool.query(`INSERT INTO investor_profiles (name, gender) VALUES ($1, $2)`, [name, gender]);
  } catch (err) {
    if ((err as { code?: string }).code === "23505") {
      throw new Error(`A profile named "${name}" already exists.`);
    }
    throw err;
  }
}

export async function removeInvestorProfile(id: number): Promise<void> {
  const { rowCount } = await pool.query(`DELETE FROM investor_profiles WHERE id = $1`, [id]);
  if (rowCount === 0) throw new Error(`No investor profile with id ${id}`);
}

export type ProfileBankRow = {
  bank_id: number;
  bank_name: string;
  bank_type: BankType;
  is_preferred: boolean;
};

export async function listBanksForProfile(profileId: number): Promise<ProfileBankRow[]> {
  const { rows } = await pool.query<ProfileBankRow>(
    `SELECT ipb.bank_id, b.name AS bank_name, b.type AS bank_type, ipb.is_preferred
     FROM investor_profile_banks ipb
     JOIN banks b ON b.id = ipb.bank_id
     WHERE ipb.investor_profile_id = $1
     ORDER BY ipb.is_preferred DESC, b.name`,
    [profileId]
  );
  return rows;
}

/** Replaces the whole bank list for a profile in one go -- the UI is a
 *  single-select preferred + multi-select additional, so "set everything
 *  at once" is the natural shape, not incremental add/remove. Transactional
 *  so a failure partway through never leaves the profile with, say, two
 *  preferred banks or a half-updated list. */
export async function setBanksForProfile(
  profileId: number,
  preferredBankId: number | null,
  additionalBankIds: number[]
): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`DELETE FROM investor_profile_banks WHERE investor_profile_id = $1`, [
      profileId,
    ]);
    if (preferredBankId !== null) {
      await client.query(
        `INSERT INTO investor_profile_banks (investor_profile_id, bank_id, is_preferred)
         VALUES ($1, $2, true)`,
        [profileId, preferredBankId]
      );
    }
    for (const bankId of additionalBankIds) {
      if (bankId === preferredBankId) continue;
      await client.query(
        `INSERT INTO investor_profile_banks (investor_profile_id, bank_id, is_preferred)
         VALUES ($1, $2, false)`,
        [profileId, bankId]
      );
    }
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

// --- mf_universe: curated fund catalog (migration 021) ---

export type MfCategory = "equity" | "fixed_income" | "hybrid";
export type MfCapSize = "large" | "mid" | "small" | "diversified";

export type MfUniverseRow = {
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

const MF_UNIVERSE_SELECT = `
  SELECT id, scheme_code, regular_scheme_code, isin, name, amc_name, category, sub_category, cap_size, is_benchmark,
         expense_ratio_pct, latest_return_pct, return_6m_pct, return_1y_pct, return_3y_pct,
         return_5y_pct, to_char(last_refreshed_date, 'YYYY-MM-DD') AS last_refreshed_date, created_at
  FROM mf_universe`;

export async function listMfUniverse(): Promise<MfUniverseRow[]> {
  const { rows } = await pool.query<MfUniverseRow>(`${MF_UNIVERSE_SELECT} ORDER BY category, name`);
  return rows;
}

export async function getMfUniverseFundById(id: number): Promise<MfUniverseRow | null> {
  const { rows } = await pool.query<MfUniverseRow>(`${MF_UNIVERSE_SELECT} WHERE mf_universe.id = $1`, [id]);
  return rows[0] ?? null;
}

/** Fields a human curates directly -- excludes is_benchmark (only ever
 *  set via the single-fund add/edit form, not the CSV bulk path) and the
 *  computed return columns (filled by a future refresh job, not entered
 *  by hand). regular_scheme_code is optional (migration 026): only funds
 *  where a real holding is Regular need it set, to unlock an accurate
 *  current_value for that holding via "Backfill Regular NAVs". */
export type MfUniverseInput = {
  scheme_code: string;
  regular_scheme_code: string | null;
  isin: string | null;
  name: string;
  amc_name: string;
  category: MfCategory;
  sub_category: string;
  cap_size: MfCapSize | null;
  expense_ratio_pct: number | null;
};

export async function addMfUniverseFund(input: MfUniverseInput, isBenchmark: boolean): Promise<void> {
  try {
    await pool.query(
      `INSERT INTO mf_universe (scheme_code, regular_scheme_code, isin, name, amc_name, category, sub_category, cap_size, expense_ratio_pct, is_benchmark)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [
        input.scheme_code,
        input.regular_scheme_code,
        input.isin,
        input.name,
        input.amc_name,
        input.category,
        input.sub_category,
        input.cap_size,
        input.expense_ratio_pct,
        isBenchmark,
      ]
    );
  } catch (err) {
    if ((err as { code?: string }).code === "23505") {
      throw new Error(`A fund with scheme_code "${input.scheme_code}" already exists.`);
    }
    throw err;
  }
}

export async function updateMfUniverseFund(
  id: number,
  input: MfUniverseInput,
  isBenchmark: boolean
): Promise<void> {
  const { rowCount } = await pool.query(
    `UPDATE mf_universe SET scheme_code = $1, regular_scheme_code = $2, isin = $3, name = $4, amc_name = $5,
            category = $6, sub_category = $7, cap_size = $8, expense_ratio_pct = $9, is_benchmark = $10
     WHERE id = $11`,
    [
      input.scheme_code,
      input.regular_scheme_code,
      input.isin,
      input.name,
      input.amc_name,
      input.category,
      input.sub_category,
      input.cap_size,
      input.expense_ratio_pct,
      isBenchmark,
      id,
    ]
  );
  if (rowCount === 0) throw new Error(`No fund with id ${id}`);
}

/** Only blocks on mf_holdings -- real, irreplaceable data about an
 *  investor's actual money. mf_navs is deliberately NOT guarded here:
 *  it's a re-fetchable cache (cheap to rebuild from mfapi.in/AMFI any
 *  time), not something worth blocking a delete over, so its FK is
 *  ON DELETE CASCADE at the DB level (migration 022) -- removing a fund
 *  that was added by mistake, even after its NAV history was backfilled,
 *  just works, no manual cleanup step first. */
export async function removeMfUniverseFund(id: number): Promise<void> {
  const { rows: holdingRows } = await pool.query(
    `SELECT 1 FROM mf_holdings WHERE mf_universe_id = $1`,
    [id]
  );
  if (holdingRows.length > 0) {
    throw new Error("Cannot delete this fund -- at least one investor profile still holds it.");
  }
  const { rowCount } = await pool.query(`DELETE FROM mf_universe WHERE id = $1`, [id]);
  if (rowCount === 0) throw new Error(`No fund with id ${id}`);
}

/** Writes a fund's fetched historical NAV series into mf_navs. Additive,
 *  not a replace-all: ON CONFLICT DO NOTHING per row, so re-running a
 *  backfill (e.g. to fill in days mfapi.in added since the last pull) is
 *  cheap and idempotent rather than needing its own "already backfilled"
 *  tracking. Stamps last_refreshed_date the same way a successful FD
 *  refresh does -- this *is* this fund's refresh, even though it's a
 *  one-time bootstrap rather than a recurring job. */
// Lookback window (in days, 30/365-day convention matching this app's FD
// tenure math) and whether the period is annualized (CAGR) or a plain
// point-to-point change. Settled 2026-11-26: 3y/5y are CAGR -- the
// standard, comparable way trailing returns beyond 1 year are quoted (a
// bare "3yr: 45%" is far less useful for comparing funds than "3yr CAGR:
// 13.2% p.a."); 1y's CAGR and plain-change formulas are mathematically
// identical over exactly one year, so it's listed as plain for simplicity.
// latest_return_pct is a 1-month trailing return (its original "since we
// started tracking this fund" meaning only made sense before backfill
// existed, when mf_navs only accumulated forward from whenever a fund was
// added).
const RETURN_PERIODS: { column: string; lookbackDays: number; annualizeYears: number | null }[] = [
  { column: "latest_return_pct", lookbackDays: 30, annualizeYears: null },
  { column: "return_6m_pct", lookbackDays: 182, annualizeYears: null },
  { column: "return_1y_pct", lookbackDays: 365, annualizeYears: null },
  { column: "return_3y_pct", lookbackDays: 1095, annualizeYears: 3 },
  { column: "return_5y_pct", lookbackDays: 1825, annualizeYears: 5 },
];

// A lookback target (e.g. "30 days ago") rarely has a NAV on that exact
// date -- NAVs only exist on business days, and Indian market holiday
// clusters (Diwali, long weekends) can skip a handful of consecutive
// days. "Closest available NAV on or before the target" absorbs that
// normally. This bounds how far off "closest" is allowed to be before
// treating the period as not computable instead of silently using a
// mismatched date -- catches a real gap in the data (not just a holiday),
// not a holiday itself.
const NAV_DATE_TOLERANCE_DAYS = 10;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

async function findNavOnOrBefore(
  client: Queryable,
  mfUniverseId: number,
  targetDate: Date,
  isDirect: boolean = true
): Promise<{ nav: number; navDate: Date } | null> {
  const { rows } = await client.query(
    `SELECT nav, nav_date FROM mf_navs
     WHERE mf_universe_id = $1 AND is_direct = $2 AND nav_date <= $3
     ORDER BY nav_date DESC LIMIT 1`,
    [mfUniverseId, isDirect, targetDate.toISOString().slice(0, 10)]
  );
  if (rows.length === 0) return null;
  return { nav: Number(rows[0].nav), navDate: new Date(rows[0].nav_date) };
}

async function getLatestNav(
  mfUniverseId: number,
  db: Queryable,
  isDirect: boolean = true
): Promise<{ nav: number; navDate: Date } | null> {
  const { rows } = await db.query(
    `SELECT nav, nav_date FROM mf_navs WHERE mf_universe_id = $1 AND is_direct = $2 ORDER BY nav_date DESC LIMIT 1`,
    [mfUniverseId, isDirect]
  );
  if (rows.length === 0) return null;
  return { nav: Number(rows[0].nav), navDate: new Date(rows[0].nav_date) };
}

/** Recomputes a fund's 5 return columns from its own mf_navs history --
 *  never trusts a third party's return calculation (see F3/F5.2 in
 *  design_considerations.md), always derived from the raw NAVs this app
 *  already has. A newer fund without enough history for a given period
 *  (or a fund with a genuine data gap wider than the tolerance above)
 *  gets null for that column, not an extrapolated/wrong number -- the
 *  same "named gap, not silently forced" treatment used everywhere else
 *  in this feature. Takes the same Queryable duck-type as the rest of
 *  this file so it can run inside an existing transaction (see
 *  backfillMfNavs) or standalone against the shared pool. Deliberately
 *  Direct-only (getLatestNav/findNavOnOrBefore's isDirect default) even
 *  for a fund with a Regular NAV series too -- these columns are the
 *  universe-wide comparison/shortlisting numbers (E1-E7, benchmarking),
 *  and new money should go Direct anyway. A specific Regular holding's
 *  own current_value is handled separately, see recomputeHoldingsCurrentValue. */
export async function recomputeMfReturns(mfUniverseId: number, db: Queryable = pool): Promise<void> {
  const latest = await getLatestNav(mfUniverseId, db);
  if (!latest) return;

  const { nav: latestNav, navDate: latestDate } = latest;

  const values: (number | null)[] = [];
  for (const period of RETURN_PERIODS) {
    const target = new Date(latestDate.getTime() - period.lookbackDays * MS_PER_DAY);
    const found = await findNavOnOrBefore(db, mfUniverseId, target);
    if (!found || Math.abs(found.navDate.getTime() - target.getTime()) / MS_PER_DAY > NAV_DATE_TOLERANCE_DAYS) {
      values.push(null);
      continue;
    }
    const ratio = latestNav / found.nav;
    const pct = period.annualizeYears
      ? (Math.pow(ratio, 1 / period.annualizeYears) - 1) * 100
      : (ratio - 1) * 100;
    values.push(Number(pct.toFixed(2)));
  }

  await db.query(
    `UPDATE mf_universe
     SET latest_return_pct = $1, return_6m_pct = $2, return_1y_pct = $3,
         return_3y_pct = $4, return_5y_pct = $5
     WHERE id = $6`,
    [...values, mfUniverseId]
  );
}

/** One-off version of the fixed RETURN_PERIODS above, for an arbitrary
 *  N-month lookback (e.g. "return over the last 27 months") rather than
 *  one of the 5 fixed columns -- not persisted anywhere, just computed
 *  on demand. Same lookback-days formula as RETURN_PERIODS (floor(months
 *  * 365/12) -- floor, not round, confirmed by cross-checking against
 *  the live API: round(6 * 365/12) = 183, one day off from
 *  RETURN_PERIODS' hardcoded 182 for 6 months, while floor reproduces
 *  all 5 of 30/182/365/1095/1825 at months=1/6/12/36/60 exactly) and the
 *  same "on or before, within NAV_DATE_TOLERANCE_DAYS" gap tolerance --
 *  a real gap still yields null, not a wrong number. Annualized (CAGR)
 *  for periods over a year, plain point-to-point otherwise, matching
 *  the existing convention (3y/5y are CAGR, 1mo/6m/1y are plain) rather
 *  than inventing a different rule for custom periods. Keyed by
 *  scheme_code (not mf_universe_id) since that's the identifier a
 *  caller outside this file actually has. */
export async function calculateCustomPeriodReturn(
  schemeCode: string,
  months: number
): Promise<number | null> {
  if (!Number.isInteger(months) || months < 1 || months > 60) {
    throw new Error("months must be an integer between 1 and 60.");
  }
  const { rows } = await pool.query<{ id: number }>(
    `SELECT id FROM mf_universe WHERE scheme_code = $1`,
    [schemeCode]
  );
  if (rows.length === 0) {
    throw new Error(`No fund with scheme_code "${schemeCode}" in the MF universe catalog.`);
  }
  const mfUniverseId = rows[0].id;

  const latest = await getLatestNav(mfUniverseId, pool);
  if (!latest) return null;

  const lookbackDays = Math.floor(months * (365 / 12));
  const target = new Date(latest.navDate.getTime() - lookbackDays * MS_PER_DAY);
  const found = await findNavOnOrBefore(pool, mfUniverseId, target);
  if (!found || Math.abs(found.navDate.getTime() - target.getTime()) / MS_PER_DAY > NAV_DATE_TOLERANCE_DAYS) {
    return null;
  }

  const ratio = latest.nav / found.nav;
  const annualizeYears = months > 12 ? months / 12 : null;
  const pct = annualizeYears ? (Math.pow(ratio, 1 / annualizeYears) - 1) * 100 : (ratio - 1) * 100;
  return Number(pct.toFixed(2));
}

/** Keeps every holding of this fund (across every investor profile) in
 *  sync with its latest known NAV -- current_value = units * latest NAV,
 *  converted to this app's Rs-Lakhs convention. Never trusted from an
 *  import (see F5.2, 2026-11-27): same "derive, don't import" principle
 *  already applied to the return columns above. One UPDATE across every
 *  matching holding, since current_value only depends on the fund, the
 *  holding's own units, and the holding's own plan, not on which specific
 *  holding triggered the recompute. Each holding uses the NAV series
 *  matching its own is_direct (fixed 2026-12-03 -- a Regular holding used
 *  to be valued off the Direct NAV, overstating current_value by the
 *  expense-ratio gap compounded over the hold period; see migration 026).
 *  A holding with no units, or no NAV history yet for its own plan, gets/
 *  keeps current_value null rather than a stale or wrong number -- a
 *  Regular holding whose Regular scheme code hasn't been backfilled yet
 *  is a named gap, not silently valued off the wrong plan's NAV. */
export async function recomputeHoldingsCurrentValue(
  mfUniverseId: number,
  db: Queryable = pool
): Promise<void> {
  const latestDirect = await getLatestNav(mfUniverseId, db, true);
  const latestRegular = await getLatestNav(mfUniverseId, db, false);
  await db.query(
    `UPDATE mf_holdings
     SET current_value = CASE
       WHEN is_direct AND units IS NOT NULL AND $1::numeric IS NOT NULL
         THEN ROUND((units * $1) / 100000, 2)
       WHEN NOT is_direct AND units IS NOT NULL AND $2::numeric IS NOT NULL
         THEN ROUND((units * $2) / 100000, 2)
       ELSE NULL END
     WHERE mf_universe_id = $3`,
    [latestDirect ? latestDirect.nav : null, latestRegular ? latestRegular.nav : null, mfUniverseId]
  );
}

/** Bulk, DB-only companion to recomputeMfReturns -- recomputes every
 *  fund's return columns from whatever mf_navs history already exists,
 *  without fetching anything externally. Safe to run across the whole
 *  mf_universe in one request, unlike a bulk NAV backfill (which would
 *  mean looping N external mfapi.in calls per request and risking a
 *  timeout) -- this is pure arithmetic over rows already in Postgres.
 *  Returns the number of funds touched. */
export async function recomputeAllMfReturns(): Promise<number> {
  const { rows } = await pool.query<{ id: number }>(`SELECT id FROM mf_universe`);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    for (const { id } of rows) {
      await recomputeMfReturns(id, client);
    }
    await client.query("COMMIT");
    return rows.length;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

export async function backfillMfNavs(
  mfUniverseId: number,
  navs: { navDate: string; nav: number }[],
  isDirect: boolean = true
): Promise<number> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    let inserted = 0;
    for (const { navDate, nav } of navs) {
      const { rowCount } = await client.query(
        `INSERT INTO mf_navs (mf_universe_id, is_direct, nav_date, nav) VALUES ($1, $2, $3, $4)
         ON CONFLICT (mf_universe_id, is_direct, nav_date) DO NOTHING`,
        [mfUniverseId, isDirect, navDate, nav]
      );
      if (rowCount) inserted += rowCount;
    }
    await client.query(`UPDATE mf_universe SET last_refreshed_date = NOW()::date WHERE id = $1`, [
      mfUniverseId,
    ]);
    // Same transaction as the NAV insert above -- either both land or
    // neither does, so the return columns can never reflect a different
    // (older or partially-written) set of NAVs than what's actually
    // stored, even if this step somehow failed on its own.
    await recomputeMfReturns(mfUniverseId, client);
    // Any holding of this fund has its current_value derived from the
    // same latest NAV -- recompute it here too, so "Backfill NAVs" is
    // the one place both derived numbers get refreshed.
    await recomputeHoldingsCurrentValue(mfUniverseId, client);
    await client.query("COMMIT");
    return inserted;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

/** Bulk CSV-upload path -- always upserts with is_benchmark excluded from
 *  the UPDATE clause, so re-uploading a revised CSV never resets a fund
 *  that was separately flagged as a benchmark back to false; it only
 *  ever defaults false on a genuinely new INSERT (the column's own DB
 *  default). Keyed on scheme_code (its own UNIQUE constraint), not id,
 *  since a human re-curating a CSV has no reason to know internal ids.
 *  All-or-nothing: one transaction, same as setBanksForProfile's
 *  replace-all pattern -- the caller (routes/api.ts) is expected to have
 *  already validated every row before this is called. */
export async function bulkUpsertMfUniverseFunds(rows: MfUniverseInput[]): Promise<number> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    for (const row of rows) {
      await client.query(
        `INSERT INTO mf_universe (scheme_code, isin, name, amc_name, category, sub_category, cap_size, expense_ratio_pct)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (scheme_code) DO UPDATE SET
           isin = EXCLUDED.isin,
           name = EXCLUDED.name,
           amc_name = EXCLUDED.amc_name,
           category = EXCLUDED.category,
           sub_category = EXCLUDED.sub_category,
           cap_size = EXCLUDED.cap_size,
           expense_ratio_pct = EXCLUDED.expense_ratio_pct`,
        [
          row.scheme_code,
          row.isin,
          row.name,
          row.amc_name,
          row.category,
          row.sub_category,
          row.cap_size,
          row.expense_ratio_pct,
        ]
      );
    }
    await client.query("COMMIT");
    return rows.length;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

// --- mf_holdings: what an investor profile actually holds (migration 021) ---

export type MfHoldingRow = {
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

const MF_HOLDINGS_SELECT = `
  SELECT h.id, h.investor_profile_id, h.mf_universe_id, u.scheme_code, u.name AS fund_name,
         u.category, u.cap_size, h.is_direct, h.units, h.invested_value, h.current_value,
         h.xirr_pct, to_char(h.first_transaction_date, 'YYYY-MM-DD') AS first_transaction_date,
         h.underperforming, h.created_at
  FROM mf_holdings h
  JOIN mf_universe u ON u.id = h.mf_universe_id`;

/** Proxy for a holding's own annualized return, from first_transaction_
 *  date -- NOT a real XIRR (see F5.2, 2026-11-27 decision not to build a
 *  cashflow solver): assumes the whole invested_value went in on a
 *  single date, which is wrong for a SIP or multiple purchase lots
 *  merged into one holding row (see the "combine lots" decision). Still
 *  strictly more useful than the plain, non-annualized absolute return
 *  for comparing holdings of different ages. Null whenever any input is
 *  missing or the holding period isn't positive, not a divide-by-zero
 *  or negative-base NaN. */
function computeAnnualizedReturnPct(
  currentValue: string | null,
  investedValue: string | null,
  firstTransactionDate: string | null
): number | null {
  if (currentValue === null || investedValue === null || firstTransactionDate === null) return null;
  const current = Number(currentValue);
  const invested = Number(investedValue);
  if (invested <= 0) return null;
  const daysHeld = (Date.now() - new Date(firstTransactionDate).getTime()) / (24 * 60 * 60 * 1000);
  if (daysHeld <= 0) return null;
  const yearsHeld = daysHeld / 365;
  const pct = (Math.pow(current / invested, 1 / yearsHeld) - 1) * 100;
  return Number(pct.toFixed(2));
}

export async function listMfHoldingsForProfile(profileId: number): Promise<MfHoldingRow[]> {
  const { rows } = await pool.query<Omit<MfHoldingRow, "annualized_return_pct">>(
    `${MF_HOLDINGS_SELECT} WHERE h.investor_profile_id = $1 ORDER BY u.name`,
    [profileId]
  );
  return rows.map((row) => ({
    ...row,
    annualized_return_pct: computeAnnualizedReturnPct(
      row.current_value,
      row.invested_value,
      row.first_transaction_date
    ),
  }));
}

/** Fields the manual add/edit form sets directly. invested_value is
 *  entered (and stored) in Rs Lakhs here, matching every other
 *  hand-typed amount in this app (investment_buckets, lump sums, etc.)
 *  -- unlike the CSV bulk path below, which takes raw Rupees straight
 *  from a CAS export and converts. current_value is deliberately NOT
 *  settable here (see recomputeHoldingsCurrentValue, 2026-11-27) --
 *  derived from units * latest NAV after every add/edit, never trusted
 *  from an import or hand entry, same "derive, don't import" principle
 *  as the return columns. xirr_pct is never derived either (no source
 *  gives a real XIRR without a cashflow solver this app doesn't have
 *  yet) -- it only ever comes from manual entry here, if the investor
 *  looks it up elsewhere. */
export type MfHoldingInput = {
  mf_universe_id: number;
  is_direct: boolean;
  units: number | null;
  invested_value: number | null;
  xirr_pct: number | null;
  first_transaction_date: string | null;
  underperforming: boolean;
};

export async function addMfHolding(profileId: number, input: MfHoldingInput): Promise<void> {
  try {
    await pool.query(
      `INSERT INTO mf_holdings (investor_profile_id, mf_universe_id, is_direct, units, invested_value, xirr_pct, first_transaction_date, underperforming)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        profileId,
        input.mf_universe_id,
        input.is_direct,
        input.units,
        input.invested_value,
        input.xirr_pct,
        input.first_transaction_date,
        input.underperforming,
      ]
    );
  } catch (err) {
    if ((err as { code?: string }).code === "23505") {
      throw new Error("This profile already has a holding for this fund and plan type (Direct/Regular).");
    }
    throw err;
  }
  await recomputeHoldingsCurrentValue(input.mf_universe_id);
}

export async function updateMfHolding(id: number, input: MfHoldingInput): Promise<void> {
  const { rowCount } = await pool.query(
    `UPDATE mf_holdings SET mf_universe_id = $1, is_direct = $2, units = $3, invested_value = $4,
            xirr_pct = $5, first_transaction_date = $6, underperforming = $7
     WHERE id = $8`,
    [
      input.mf_universe_id,
      input.is_direct,
      input.units,
      input.invested_value,
      input.xirr_pct,
      input.first_transaction_date,
      input.underperforming,
      id,
    ]
  );
  if (rowCount === 0) throw new Error(`No holding with id ${id}`);
  await recomputeHoldingsCurrentValue(input.mf_universe_id);
}

export async function removeMfHolding(id: number): Promise<void> {
  const { rowCount } = await pool.query(`DELETE FROM mf_holdings WHERE id = $1`, [id]);
  if (rowCount === 0) throw new Error(`No holding with id ${id}`);
}

/** Bulk CSV-upload path, mirroring a MFCentral/CAS "Portfolio Details"
 *  export -- which never includes an AMFI scheme code (confirmed against
 *  a real CAS file, 2026-11-27), only a free-text scheme name. Each row
 *  is matched against mf_universe by exact (trimmed, case-insensitive)
 *  name; an unmatched or ambiguous name fails the whole upload with a
 *  named error rather than guessing via fuzzy matching -- a holding
 *  silently attached to the wrong fund is worse than a rejected upload.
 *  invested_value arrives as raw Rupees (what a CAS export actually
 *  shows) and is converted to this app's Rs-Lakhs convention here, not
 *  by the caller. current_value isn't a column here at all -- it's
 *  derived from units * latest NAV after the insert below, same as the
 *  manual add/edit path (see recomputeHoldingsCurrentValue).
 *
 *  Whole-profile replace-all, same shape as setBanksForProfile: nothing
 *  is deleted until every row has resolved cleanly, so a bad upload
 *  never leaves a profile with a partially-wiped holdings list. */
export type MfHoldingCsvRow = {
  scheme_name: string;
  is_direct: boolean;
  units: number;
  invested_value: number | null;
  first_transaction_date: string | null;
  underperforming: boolean;
};

export async function replaceMfHoldingsForProfile(
  profileId: number,
  rows: MfHoldingCsvRow[]
): Promise<number> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const resolved: { mfUniverseId: number; row: MfHoldingCsvRow }[] = [];
    const errors: string[] = [];
    for (const [i, row] of rows.entries()) {
      const { rows: matches } = await client.query<{ id: number }>(
        `SELECT id FROM mf_universe WHERE lower(trim(name)) = lower(trim($1))`,
        [row.scheme_name]
      );
      if (matches.length === 0) {
        errors.push(
          `Row ${i + 1}: no fund named "${row.scheme_name}" in the MF universe catalog -- add it there first, then re-upload.`
        );
      } else if (matches.length > 1) {
        errors.push(`Row ${i + 1}: "${row.scheme_name}" matches more than one catalog fund.`);
      } else {
        resolved.push({ mfUniverseId: matches[0].id, row });
      }
    }
    if (errors.length > 0) {
      throw new Error(errors.join(" "));
    }

    await client.query(`DELETE FROM mf_holdings WHERE investor_profile_id = $1`, [profileId]);
    const touchedFundIds = new Set<number>();
    for (const { mfUniverseId, row } of resolved) {
      await client.query(
        `INSERT INTO mf_holdings (investor_profile_id, mf_universe_id, is_direct, units, invested_value, first_transaction_date, underperforming)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          profileId,
          mfUniverseId,
          row.is_direct,
          row.units,
          row.invested_value === null ? null : row.invested_value / 100000,
          row.first_transaction_date,
          row.underperforming,
        ]
      );
      touchedFundIds.add(mfUniverseId);
    }
    for (const mfUniverseId of touchedFundIds) {
      await recomputeHoldingsCurrentValue(mfUniverseId, client);
    }
    await client.query("COMMIT");
    return resolved.length;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

// --- ongoing_sips: recurring SIP plans + their monthly ledger (migration 023) ---

export type OngoingSipRow = {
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

const ONGOING_SIPS_SELECT = `
  SELECT s.id, s.mf_holdings_id, u.name AS fund_name, h.is_direct, s.monthly_amount,
         to_char(s.start_date, 'YYYY-MM-DD') AS start_date, s.is_active, s.created_at,
         COALESCE(SUM(i.amount), 0) AS total_sip_so_far,
         to_char(COALESCE(MAX(i.payment_date), s.start_date) + INTERVAL '1 month', 'YYYY-MM-DD') AS next_due_date
  FROM ongoing_sips s
  JOIN mf_holdings h ON h.id = s.mf_holdings_id
  JOIN mf_universe u ON u.id = h.mf_universe_id
  LEFT JOIN sip_installments i ON i.ongoing_sip_id = s.id`;

export async function listOngoingSipsForProfile(profileId: number): Promise<OngoingSipRow[]> {
  const { rows } = await pool.query<OngoingSipRow>(
    `${ONGOING_SIPS_SELECT}
     WHERE h.investor_profile_id = $1
     GROUP BY s.id, u.name, h.is_direct, s.monthly_amount, s.start_date, s.is_active, s.created_at
     ORDER BY u.name`,
    [profileId]
  );
  return rows;
}

/** Records one monthly payment against a plan -- shared by both
 *  createOngoingSip (the plan's first installment) and
 *  recordSipInstallment (every month after), so "set up a SIP" and
 *  "record next month" can never drift into different behavior. Buys
 *  units at the NAV on or before paymentDate (same NAV_DATE_TOLERANCE_
 *  DAYS tolerance as the return columns) and adds them to the
 *  holding's units alongside the invested_value bump -- current_value
 *  is recomputed afterward so it reflects the new money immediately,
 *  not just invested_value. A fund with no NAV data that close yet
 *  still gets the payment recorded; units_bought is null in that case
 *  (a named gap, not a reason to block recording real money paid in).
 *
 *  `unitsBoughtOverride`, when given, is used as-is instead of the NAV
 *  estimate -- a real broker's actual allocation (e.g. "I set up the SIP
 *  on Groww, it's allocated the next working day, then I enter it here")
 *  is authoritative over our own derived guess, same trust direction as
 *  everywhere else in this app, just pointed the other way: here the
 *  third party (the broker's confirmed allocation) outranks our own
 *  calculation, since unlike NAVs/rates, there's no independently
 *  verifiable "true" number we could derive ourselves -- only what the
 *  broker actually allocated. */
async function applyInstallment(
  client: Queryable,
  ongoingSipId: number,
  mfHoldingsId: number,
  paymentDate: string,
  amount: number,
  unitsBoughtOverride?: number | null
): Promise<void> {
  const { rows: holdingRows } = await client.query(`SELECT mf_universe_id FROM mf_holdings WHERE id = $1`, [
    mfHoldingsId,
  ]);
  if (holdingRows.length === 0) throw new Error(`No holding with id ${mfHoldingsId}`);
  const mfUniverseId = Number(holdingRows[0].mf_universe_id);

  let unitsBought: number | null;
  if (unitsBoughtOverride !== undefined && unitsBoughtOverride !== null) {
    unitsBought = unitsBoughtOverride;
  } else {
    const found = await findNavOnOrBefore(client, mfUniverseId, new Date(paymentDate));
    unitsBought =
      found && Math.abs(found.navDate.getTime() - new Date(paymentDate).getTime()) / MS_PER_DAY <= NAV_DATE_TOLERANCE_DAYS
        ? Number(((amount * 100000) / found.nav).toFixed(4))
        : null;
  }

  try {
    await client.query(
      `INSERT INTO sip_installments (ongoing_sip_id, payment_date, amount, units_bought)
       VALUES ($1, $2, $3, $4)`,
      [ongoingSipId, paymentDate, amount, unitsBought]
    );
  } catch (err) {
    if ((err as { code?: string }).code === "23505") {
      throw new Error(`A payment is already recorded for ${paymentDate} on this SIP.`);
    }
    throw err;
  }

  await client.query(
    `UPDATE mf_holdings
     SET invested_value = COALESCE(invested_value, 0) + $1,
         units = COALESCE(units, 0) + COALESCE($2::numeric, 0)
     WHERE id = $3`,
    [amount, unitsBought, mfHoldingsId]
  );
  await recomputeHoldingsCurrentValue(mfUniverseId, client);
}

/** Either an existing holding to attach the new SIP to, or enough to
 *  create one on the fly -- see createOngoingSip's own comment for why
 *  the latter exists. */
export type OngoingSipTarget =
  | { kind: "existing_holding"; mfHoldingsId: number }
  | { kind: "new_fund"; investorProfileId: number; mfUniverseId: number; isDirect: boolean };

/** "Set up a new SIP" previously only let her pick from funds already in
 *  mf_holdings -- the schema's FK (ongoing_sips -> mf_holdings, not
 *  mf_universe) was never meant to force a separate "add the fund as a
 *  holding first" step, just to keep is_direct resolution on the
 *  holdings row rather than a duplicate column here (see migration
 *  023's own comment) -- a brand-new SIP-only position was always
 *  supposed to be representable as a holding with 0/null units and
 *  invested_value (applyInstallment already COALESCEs both to 0, so a
 *  fresh holding works with zero special-casing). This was just never
 *  wired up in the UI, which is the actual bug: she had to know to add
 *  a placeholder holding by hand first. `new_fund` creates that holding
 *  row inside the same transaction instead -- `ON CONFLICT ... DO
 *  UPDATE SET id = mf_holdings.id` reuses an existing row if one somehow
 *  already exists for that exact (profile, fund, is_direct) rather than
 *  erroring, in case the caller's holdings list was stale. */
export async function createOngoingSip(
  target: OngoingSipTarget,
  monthlyAmount: number,
  startDate: string,
  unitsBought?: number | null
): Promise<number> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    let mfHoldingsId: number;
    if (target.kind === "existing_holding") {
      mfHoldingsId = target.mfHoldingsId;
    } else {
      const { rows } = await client.query<{ id: number }>(
        `INSERT INTO mf_holdings (investor_profile_id, mf_universe_id, is_direct, units, invested_value)
         VALUES ($1, $2, $3, NULL, NULL)
         ON CONFLICT (investor_profile_id, mf_universe_id, is_direct) DO UPDATE SET id = mf_holdings.id
         RETURNING id`,
        [target.investorProfileId, target.mfUniverseId, target.isDirect]
      );
      mfHoldingsId = rows[0].id;
    }
    const { rows } = await client.query<{ id: number }>(
      `INSERT INTO ongoing_sips (mf_holdings_id, monthly_amount, start_date) VALUES ($1, $2, $3) RETURNING id`,
      [mfHoldingsId, monthlyAmount, startDate]
    );
    const ongoingSipId = rows[0].id;
    await applyInstallment(client, ongoingSipId, mfHoldingsId, startDate, monthlyAmount, unitsBought);
    await client.query("COMMIT");
    return ongoingSipId;
  } catch (err) {
    await client.query("ROLLBACK");
    if ((err as { code?: string }).code === "23503") {
      throw new Error(target.kind === "existing_holding" ? `No holding with id ${target.mfHoldingsId}` : "Invalid profile or fund");
    }
    throw err;
  } finally {
    client.release();
  }
}

export async function recordSipInstallment(
  ongoingSipId: number,
  paymentDate: string,
  unitsBought?: number | null
): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query<{ mf_holdings_id: number; monthly_amount: string }>(
      `SELECT mf_holdings_id, monthly_amount FROM ongoing_sips WHERE id = $1`,
      [ongoingSipId]
    );
    if (rows.length === 0) throw new Error(`No ongoing SIP with id ${ongoingSipId}`);
    await applyInstallment(
      client,
      ongoingSipId,
      rows[0].mf_holdings_id,
      paymentDate,
      Number(rows[0].monthly_amount),
      unitsBought
    );
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

// --- mf_investment_drafts: resume-in-progress state for the "New MF
// Investment" flow (migration 025) -- one row per profile, upserted as
// she progresses (amount -> duration -> risk -> FD convenience), so
// navigating away and back doesn't lose what's already been entered. ---

export type MfInvestmentDraftRow = {
  investor_profile_id: number;
  amount_lakhs: string;
  duration_band_key: string | null;
  risk_appetite: "conservative" | "moderate" | "aggressive" | null;
  fd_convenience: "own_only" | "open_to_explore" | null;
  updated_at: string;
};

export async function getMfInvestmentDraft(profileId: number): Promise<MfInvestmentDraftRow | null> {
  const { rows } = await pool.query<MfInvestmentDraftRow>(
    `SELECT investor_profile_id, amount_lakhs, duration_band_key, risk_appetite, fd_convenience, updated_at
     FROM mf_investment_drafts WHERE investor_profile_id = $1`,
    [profileId]
  );
  return rows[0] ?? null;
}

export type MfInvestmentDraftListRow = MfInvestmentDraftRow & { profile_name: string };

/** Every saved draft across every profile, newest first -- the entry
 *  point for "continue a previous draft" on a fresh page load, before
 *  she's even picked a profile from the dropdown (getMfInvestmentDraft
 *  above only answers "does THIS profile have one", which needs a
 *  profile already selected). */
export async function listMfInvestmentDrafts(): Promise<MfInvestmentDraftListRow[]> {
  const { rows } = await pool.query<MfInvestmentDraftListRow>(
    `SELECT d.investor_profile_id, d.amount_lakhs, d.duration_band_key, d.risk_appetite,
            d.fd_convenience, d.updated_at, p.name AS profile_name
     FROM mf_investment_drafts d
     JOIN investor_profiles p ON p.id = d.investor_profile_id
     ORDER BY d.updated_at DESC`
  );
  return rows;
}

export type MfInvestmentDraftInput = {
  amount_lakhs: number;
  duration_band_key: string | null;
  risk_appetite: "conservative" | "moderate" | "aggressive" | null;
  fd_convenience: "own_only" | "open_to_explore" | null;
};

/** Upsert, not insert -- one draft per profile (UNIQUE investor_profile_id),
 *  always overwritten with the latest in-progress state rather than
 *  accumulating a history (a full "past runs" history is a separately-
 *  scoped future feature, not this fix -- see design_considerations.md E6). */
export async function saveMfInvestmentDraft(
  profileId: number,
  input: MfInvestmentDraftInput
): Promise<void> {
  await pool.query(
    `INSERT INTO mf_investment_drafts
       (investor_profile_id, amount_lakhs, duration_band_key, risk_appetite, fd_convenience, updated_at)
     VALUES ($1, $2, $3, $4, $5, NOW())
     ON CONFLICT (investor_profile_id) DO UPDATE
     SET amount_lakhs = EXCLUDED.amount_lakhs,
         duration_band_key = EXCLUDED.duration_band_key,
         risk_appetite = EXCLUDED.risk_appetite,
         fd_convenience = EXCLUDED.fd_convenience,
         updated_at = NOW()`,
    [profileId, input.amount_lakhs, input.duration_band_key, input.risk_appetite, input.fd_convenience]
  );
}
