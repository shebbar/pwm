import { pool } from "./db.js";
import { PENDING_ACTION_TTL_MINUTES } from "./config.js";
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
}): Promise<number> {
  const expiresAt = new Date(Date.now() + PENDING_ACTION_TTL_MINUTES * 60_000);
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

    const { rows } = await client.query<PendingActionRow>(
      `UPDATE pending_actions SET status = 'approved', decided_at = NOW(), decided_by = $2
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

    const { rows } = await client.query<PendingActionRow>(
      `UPDATE pending_actions SET status = 'rejected', decided_at = NOW(), decided_by = $2, reason = $3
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
  created_at: string;
};

export async function listBanks(): Promise<BankRow[]> {
  const { rows } = await pool.query<BankRow>(
    `SELECT id, name, type, created_at FROM banks ORDER BY name`
  );
  return rows;
}

/** Accepts multiple names at once (the admin UI's comma-separated input),
 *  all given the same type -- splitting into one insert per name on the
 *  caller's side kept this simpler than a bulk-insert statement. */
export async function addBanks(names: string[], type: BankType): Promise<void> {
  for (const name of names) {
    await pool.query(`INSERT INTO banks (name, type) VALUES ($1, $2)`, [name, type]);
  }
}

export async function updateBank(id: number, name: string, type: BankType): Promise<void> {
  const { rowCount } = await pool.query(
    `UPDATE banks SET name = $1, type = $2 WHERE id = $3`,
    [name, type, id]
  );
  if (rowCount === 0) throw new Error(`No bank with id ${id}`);
}

export async function removeBank(id: number): Promise<void> {
  const { rows: rateRows } = await pool.query(`SELECT 1 FROM fd_banks WHERE bank_id = $1`, [id]);
  if (rateRows.length > 0) {
    throw new Error("Cannot delete this bank -- it still has FD rates on file. Remove those first.");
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

export type FdRateRow = {
  id: number;
  bank_id: number;
  bank_name: string;
  bank_type: BankType;
  tenure_months: number;
  rate_pct: string;
};

export async function listFdRates(): Promise<FdRateRow[]> {
  const { rows } = await pool.query<FdRateRow>(
    `SELECT fb.id, fb.bank_id, b.name AS bank_name, b.type AS bank_type,
            fb.tenure_months, fb.rate_pct
     FROM fd_banks fb
     JOIN banks b ON b.id = fb.bank_id
     ORDER BY b.name, fb.tenure_months`
  );
  return rows;
}

export async function addFdRate(
  bankId: number,
  tenureMonths: number,
  ratePct: number
): Promise<void> {
  try {
    await pool.query(
      `INSERT INTO fd_banks (bank_id, tenure_months, rate_pct) VALUES ($1, $2, $3)`,
      [bankId, tenureMonths, ratePct]
    );
  } catch (err) {
    // 23505 = unique_violation (bank_id, tenure_months) -- a predictable
    // user error (re-adding a tenure that already exists), not a real
    // failure, so it gets a clear message instead of a raw 500.
    if ((err as { code?: string }).code === "23505") {
      throw new Error(
        `This bank already has a rate for ${tenureMonths}-month tenure -- edit it instead of adding a duplicate.`
      );
    }
    throw err;
  }
}

export async function updateFdRate(
  id: number,
  tenureMonths: number,
  ratePct: number
): Promise<void> {
  const { rowCount } = await pool.query(
    `UPDATE fd_banks SET tenure_months = $1, rate_pct = $2 WHERE id = $3`,
    [tenureMonths, ratePct, id]
  );
  if (rowCount === 0) throw new Error(`No FD rate row with id ${id}`);
}

export async function removeFdRate(id: number): Promise<void> {
  const { rowCount } = await pool.query(`DELETE FROM fd_banks WHERE id = $1`, [id]);
  if (rowCount === 0) throw new Error(`No FD rate row with id ${id}`);
}

export type DataSourceRow = {
  id: number;
  source_uri: string | null;
  last_refreshed_date: string | null;
};

/** fd_data_source/mf_data_source are quasi-singletons (one seeded row,
 *  id=1) -- see migration 015. No "does a row exist yet" branch needed. */
export async function getFdDataSource(): Promise<DataSourceRow> {
  // to_char avoids node-postgres handing back a JS Date for the DATE
  // column, which would serialize as a full ISO timestamp instead of
  // a plain YYYY-MM-DD string.
  const { rows } = await pool.query<DataSourceRow>(
    `SELECT id, source_uri, to_char(last_refreshed_date, 'YYYY-MM-DD') AS last_refreshed_date
     FROM fd_data_source WHERE id = 1`
  );
  return rows[0];
}

export async function updateFdDataSourceUri(sourceUri: string): Promise<void> {
  await pool.query(`UPDATE fd_data_source SET source_uri = $1 WHERE id = 1`, [sourceUri]);
}

/** No scraper exists yet -- this only stamps the refresh date. Once a real
 *  scraper is built, it calls this (or its own update) after actually
 *  pulling fresh rates, not before. */
export async function refreshFdDataSource(): Promise<void> {
  await pool.query(`UPDATE fd_data_source SET last_refreshed_date = NOW()::date WHERE id = 1`);
}

export async function getMfDataSource(): Promise<DataSourceRow> {
  const { rows } = await pool.query<DataSourceRow>(
    `SELECT id, source_uri, to_char(last_refreshed_date, 'YYYY-MM-DD') AS last_refreshed_date
     FROM mf_data_source WHERE id = 1`
  );
  return rows[0];
}

export async function updateMfDataSourceUri(sourceUri: string): Promise<void> {
  await pool.query(`UPDATE mf_data_source SET source_uri = $1 WHERE id = 1`, [sourceUri]);
}

export async function refreshMfDataSource(): Promise<void> {
  await pool.query(`UPDATE mf_data_source SET last_refreshed_date = NOW()::date WHERE id = 1`);
}

// --- MF screener -- F5.1 investor profiles ---

export type InvestorProfileRow = {
  id: number;
  name: string;
  created_at: string;
};

export async function listInvestorProfiles(): Promise<InvestorProfileRow[]> {
  const { rows } = await pool.query<InvestorProfileRow>(
    `SELECT id, name, created_at FROM investor_profiles ORDER BY name`
  );
  return rows;
}

export async function addInvestorProfile(name: string): Promise<void> {
  try {
    await pool.query(`INSERT INTO investor_profiles (name) VALUES ($1)`, [name]);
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
