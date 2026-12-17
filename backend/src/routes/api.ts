import { Router, type NextFunction, type Request, type Response } from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { AgentRunError, runAgent, runCritic, runMfAgent, type ToolCallLog } from "../agent.js";
import { safeTokenEqual } from "../auth.js";
import { API_AUTH_TOKEN } from "../config.js";
import {
  analyzeAssetComposition,
  analyzeBenchmarkComparison,
  analyzeCategoryBreakdown,
  analyzeDirectVsRegular,
  analyzeFundsReturn,
  analyzePortfolioReturn,
  simulateAllocationShift,
} from "../portfolio-analysis.js";
import { calculateRiskAppetiteFigures, listFdOptionsForBracket, DURATION_BANDS } from "../investment-options.js";
import {
  activateCriticLlmModel,
  activateLlmModel,
  addBanks,
  addFdDataSource,
  addFdUniverseRate,
  addInvestorProfile,
  addLlmModel,
  addMfHolding,
  addMfUniverseFund,
  approvePendingAction,
  backfillMfNavs,
  bulkUpsertMfUniverseFunds,
  calculateCustomPeriodReturn,
  createOngoingSip,
  filterLumps,
  getAgentRun,
  getAgentRunStats,
  getFdDataSourceById,
  getMfDataSource,
  getMfInvestmentDraft,
  getMfUniverseFundById,
  linkPendingActionsToRun,
  listAgentRuns,
  listBanks,
  listBanksForProfile,
  listCritiquesForRun,
  listFdDataSources,
  listFdUniverse,
  listInvestorProfiles,
  listLlmModels,
  listMfHoldingsForProfile,
  listMfUniverse,
  listMfInvestmentDrafts,
  listOngoingSipsForProfile,
  listPendingActions,
  loadFlows,
  loadInvestmentBuckets,
  loadLumpSumInflows,
  loadLumpSumOutgoes,
  loadSettings,
  recomputeAllMfReturns,
  recordSipInstallment,
  refreshMfDataSource,
  rejectPendingAction,
  removeBank,
  removeFdDataSource,
  removeFdUniverseRate,
  removeInvestorProfile,
  removeLlmModel,
  removeMfHolding,
  removeMfUniverseFund,
  replaceMfHoldingsForProfile,
  saveMfInvestmentDraft,
  setBanksForProfile,
  stageFdRateScrapeProposal,
  updateBank,
  updateFdDataSource,
  updateFdUniverseRate,
  updateMfDataSource,
  updateMfHolding,
  updateMfUniverseFund,
  type BankType,
  type MfCapSize,
  type MfCategory,
  type MfUniverseInput,
  type OngoingSipTarget,
  type PendingActionStatus,
} from "../data.js";
import { pool } from "../db.js";
import { extractFdRates } from "../fd-scraper/extract.js";
import { fetchHistoricalNavs } from "../mf-scraper/backfill.js";
import {
  captureFdPageScreenshot,
  FdPageFetchError,
  fetchFdRatesTextViaBrowser,
  fetchFdSourceContent,
} from "../fd-scraper/fetch-page.js";
import {
  checkRatesGroundedInSource,
  FdRateValidationError,
  resolveSingleDayCarveouts,
  validateExtractedFdRates,
} from "../fd-scraper/validate.js";
import { estimateCostUsd, listVendors } from "../llm/registry.js";
import { buildProjection, expenseDerivedSwp, nominalMonthlySwpAtAge } from "../projection.js";
import { assertSafeExternalUrl, UnsafeUrlError } from "../url-safety.js";

const flowSchema = z.object({
  age: z.number().int().min(0).max(120),
  inflow_lakhs: z.number().finite().nonnegative(),
  outflow_lakhs: z.number().finite().nonnegative(),
});

const lumpSumSchema = z.object({
  age: z.number().int().min(0).max(120),
  amount_lakhs: z.number().finite().nonnegative(),
});

const chatMessageSchema = z.object({
  role: z.enum(["user", "assistant"]),
  content: z.string(),
});

const chatRequestSchema = z.object({
  message: z.string().min(1),
  history: z.array(chatMessageSchema).default([]),
});

// No history -- /mf-chat is always a fresh, one-shot call (see runMfAgent).
const mfChatRequestSchema = z.object({
  message: z.string().min(1),
});

const addLlmModelSchema = z.object({
  id: z
    .string()
    .min(1)
    .max(100)
    .regex(/^[a-z0-9-]+$/, "lowercase letters, numbers, hyphens only"),
  label: z.string().min(1).max(200),
  vendor: z.string().min(1),
  model_id: z.string().min(1),
});

const bucketSchema = z.object({
  name: z.string().max(200),
  corpus_lakhs: z.number().finite().nonnegative(),
  return_pct: z.number().finite(),
  asset_class: z.enum(["equity", "debt", "cash"]).default("equity"),
});

const putBodySchema = z.object({
  investment_buckets: z.array(bucketSchema).min(1),
  inflation_pct: z.number().finite(),
  start_age: z.number().int().min(18).max(100),
  end_age: z.number().int().min(18).max(120),
  current_monthly_expense_lakhs: z.number().finite().nonnegative().default(0),
  flows: z.array(flowSchema),
  lump_sum_outgoes: z.array(lumpSumSchema).default([]),
  lump_sum_inflows: z.array(lumpSumSchema).default([]),
});

const rejectActionSchema = z.object({
  reason: z.string().max(500).optional(),
});

const PENDING_ACTION_STATUSES: PendingActionStatus[] = [
  "pending",
  "approved",
  "rejected",
  "expired",
];

export const apiRouter = Router();

// Separate trust boundary from the MCP tokens: this guards the browser's
// own calls into the REST API (settings, mf-universe, holdings, profiles,
// banks, chat, actions, ...) rather than an MCP client connection. The
// token is baked into the frontend build (NEXT_PUBLIC_API_AUTH_TOKEN) --
// visible to anyone with devtools on this machine, same practical
// protection level this app already accepts for MCP's shared secret and
// for the frontend bundle in general. Combined with locking CORS down to
// FRONTEND_ORIGIN (index.ts) rather than reflecting any origin, this
// stops an unrelated website a visitor's browser loads from reading or
// writing this app's data -- it previously could, since only /actions had
// any auth at all. Applied to the whole router below (not one sub-path),
// before any route is registered, so there's no route anyone can add
// later that accidentally skips it.
function requireApiAuth(req: Request, res: Response, next: NextFunction) {
  if (!API_AUTH_TOKEN) {
    res.status(500).json({ error: "API_AUTH_TOKEN is not configured on the server" });
    return;
  }
  const header = req.header("authorization") ?? "";
  const [scheme, token] = header.split(" ");
  if (scheme !== "Bearer" || !token || !safeTokenEqual(token, API_AUTH_TOKEN)) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  next();
}

apiRouter.use(requireApiAuth);

// Each request spends LLM credits, so cap it even for a single-user app.
const chatLimiter = rateLimit({
  windowMs: 60_000,
  limit: 20,
  standardHeaders: true,
  legacyHeaders: false,
});

apiRouter.get("/settings", async (_req, res, next) => {
  try {
    const settings = await loadSettings();
    const investment_buckets = await loadInvestmentBuckets();
    const flows = await loadFlows();
    const lump_sum_outgoes = await loadLumpSumOutgoes();
    const lump_sum_inflows = await loadLumpSumInflows();
    const projection = buildProjection(
      settings,
      investment_buckets,
      flows,
      lump_sum_outgoes,
      lump_sum_inflows,
      expenseDerivedSwp(settings)
    );
    res.json({
      settings,
      investment_buckets,
      flows,
      lump_sum_outgoes,
      lump_sum_inflows,
      projection,
    });
  } catch (e) {
    next(e);
  }
});

apiRouter.put("/settings", async (req, res, next) => {
  const parsed = putBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }
  const b = parsed.data;
  if (b.end_age < b.start_age) {
    res.status(400).json({ error: "end_age must be >= start_age" });
    return;
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `UPDATE app_settings SET
        inflation_pct = $1,
        start_age = $2,
        end_age = $3,
        current_monthly_expense_lakhs = $4,
        updated_at = NOW()
       WHERE id = 1`,
      [b.inflation_pct, b.start_age, b.end_age, b.current_monthly_expense_lakhs]
    );
    await client.query(`DELETE FROM investment_buckets`);
    for (const bucket of b.investment_buckets) {
      await client.query(
        `INSERT INTO investment_buckets (name, corpus_lakhs, return_pct, asset_class) VALUES ($1, $2, $3, $4)`,
        [bucket.name, bucket.corpus_lakhs, bucket.return_pct, bucket.asset_class]
      );
    }
    await client.query(`DELETE FROM annual_flows`);
    const byAge = new Map<
      number,
      { inflow_lakhs: number; outflow_lakhs: number }
    >();
    for (const f of b.flows) {
      if (f.age < b.start_age || f.age > b.end_age) continue;
      byAge.set(f.age, {
        inflow_lakhs: f.inflow_lakhs,
        outflow_lakhs: f.outflow_lakhs,
      });
    }
    for (const [age, v] of byAge) {
      await client.query(
        `INSERT INTO annual_flows (age, inflow_lakhs, outflow_lakhs)
         VALUES ($1, $2, $3)`,
        [age, v.inflow_lakhs, v.outflow_lakhs]
      );
    }
    await client.query(`DELETE FROM lump_sum_outgoes`);
    for (const l of filterLumps(b.lump_sum_outgoes, b.start_age, b.end_age)) {
      await client.query(
        `INSERT INTO lump_sum_outgoes (age, amount_lakhs) VALUES ($1, $2)`,
        [l.age, l.amount_lakhs]
      );
    }
    await client.query(`DELETE FROM lump_sum_inflows`);
    for (const l of filterLumps(b.lump_sum_inflows, b.start_age, b.end_age)) {
      await client.query(
        `INSERT INTO lump_sum_inflows (age, amount_lakhs) VALUES ($1, $2)`,
        [l.age, l.amount_lakhs]
      );
    }
    await client.query("COMMIT");

    const settings = await loadSettings();
    const investment_buckets = await loadInvestmentBuckets();
    const flows = await loadFlows();
    const lump_sum_outgoes = await loadLumpSumOutgoes();
    const lump_sum_inflows = await loadLumpSumInflows();
    const projection = buildProjection(
      settings,
      investment_buckets,
      flows,
      lump_sum_outgoes,
      lump_sum_inflows,
      expenseDerivedSwp(settings)
    );
    res.json({
      settings,
      investment_buckets,
      flows,
      lump_sum_outgoes,
      lump_sum_inflows,
      projection,
    });
  } catch (e) {
    await client.query("ROLLBACK");
    next(e);
  } finally {
    client.release();
  }
});

// Streams the agent's reply over SSE and logs every run to agent_runs,
// including each tool call made along the way. The agent calls tools over
// MCP (see mcp-server.ts/tools.ts); buildProjection stays the only place
// that does the math. AGENT_MAX_ITERATIONS in ../config.ts caps the loop so
// a confused agent can't spin. Which model answers is resolved per-request
// from the llm_models table (see llm/registry.ts), not a fixed config
// value -- see result.provider below.
apiRouter.post("/chat", chatLimiter, async (req, res) => {
  const parsed = chatRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }
  const { message, history } = parsed.data;

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders();

  function send(event: string, data: unknown) {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  }

  try {
    const result = await runAgent(message, history, (event) => {
      if (event.type === "delta") {
        send("delta", { text: event.text });
      } else if (event.type === "tool_call") {
        send("tool_call", { name: event.name, input: event.input });
      } else {
        send("tool_result", { name: event.name, output: event.output });
      }
    });

    const usage = {
      inputTokens: result.inputTokens,
      outputTokens: result.outputTokens,
      model: result.provider,
    };
    const models = await listLlmModels();
    const modelRow = models.find((m) => m.id === result.provider);
    const costUsd = modelRow
      ? estimateCostUsd(modelRow.vendor, modelRow.model_id, result.inputTokens, result.outputTokens)
      : null;

    const { rows } = await pool.query<{ id: number }>(
      `INSERT INTO agent_runs (
         model, user_message, reply, tool_calls, input_tokens, output_tokens, status,
         total_latency_ms, iteration_count, retry_count, stop_reason, cost_usd, llm_calls
       )
       VALUES ($1, $2, $3, $4, $5, $6, 'ok', $7, $8, $9, $10, $11, $12) RETURNING id`,
      [
        result.provider,
        message,
        result.reply,
        JSON.stringify(result.toolCalls),
        usage.inputTokens,
        usage.outputTokens,
        result.totalLatencyMs,
        result.iterationCount,
        result.retryCount,
        result.stopReason,
        costUsd,
        JSON.stringify(result.llmCalls),
      ]
    );
    // pending_actions rows (if any propose_* tool was called) exist before
    // this agent_runs row does -- link them now that it has an id.
    await linkPendingActionsToRun(rows[0].id, result.proposedActionIds);
    // runId lets the chat UI offer a "Get a second opinion" button scoped
    // to this specific turn (POST /agent-runs/:id/second-opinion below).
    send("done", { ...usage, runId: rows[0].id });
  } catch (e) {
    const errorMessage = e instanceof Error ? e.message : "Chat failed";
    if (e instanceof AgentRunError) {
      // A provider was already resolved and the run made some real
      // progress before failing -- log the real trace, not an empty row.
      await pool.query(
        `INSERT INTO agent_runs (
           model, user_message, status, error, tool_calls, llm_calls,
           total_latency_ms, iteration_count, retry_count, stop_reason
         )
         VALUES ($1, $2, 'error', $3, $4, $5, $6, $7, $8, 'error')`,
        [
          e.partial.provider,
          message,
          errorMessage,
          JSON.stringify(e.partial.toolCalls),
          JSON.stringify(e.partial.llmCalls),
          e.partial.totalLatencyMs,
          e.partial.iterationCount,
          e.partial.llmCalls.reduce((sum, c) => sum + c.retries, 0),
        ]
      );
    } else {
      // Failed before a provider was even resolved (e.g. an unknown DB
      // override value) or before the loop started -- nothing to attach.
      // 'unknown' is a placeholder, not a guess at which model almost ran.
      await pool.query(
        `INSERT INTO agent_runs (model, user_message, status, error, stop_reason)
         VALUES ($1, $2, 'error', $3, 'error')`,
        ["unknown", message, errorMessage]
      );
    }
    send("error", { message: errorMessage });
  } finally {
    res.end();
  }
});

// One-shot MF analysis assistant (E9, mfAgents branch) -- the "Ask Agent"
// buttons in the New MF Investment flow. No history (always a fresh call,
// see runMfAgent/mfChatRequestSchema), no second-opinion/propose plumbing
// (the MF agent only ever has read tools, so proposedActionIds is always
// empty -- linkPendingActionsToRun would be a guaranteed no-op). Logs to
// the same agent_runs table as /chat; the stored user_message itself makes
// an MF-agent row identifiable in the admin Agent Runs page.
apiRouter.post("/mf-chat", chatLimiter, async (req, res) => {
  const parsed = mfChatRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }
  const { message } = parsed.data;

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders();

  function send(event: string, data: unknown) {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  }

  try {
    const result = await runMfAgent(message, (event) => {
      if (event.type === "delta") {
        send("delta", { text: event.text });
      } else if (event.type === "tool_call") {
        send("tool_call", { name: event.name, input: event.input });
      } else {
        send("tool_result", { name: event.name, output: event.output });
      }
    });

    const usage = {
      inputTokens: result.inputTokens,
      outputTokens: result.outputTokens,
      model: result.provider,
    };
    const models = await listLlmModels();
    const modelRow = models.find((m) => m.id === result.provider);
    const costUsd = modelRow
      ? estimateCostUsd(modelRow.vendor, modelRow.model_id, result.inputTokens, result.outputTokens)
      : null;

    const { rows } = await pool.query<{ id: number }>(
      `INSERT INTO agent_runs (
         model, user_message, reply, tool_calls, input_tokens, output_tokens, status,
         total_latency_ms, iteration_count, retry_count, stop_reason, cost_usd, llm_calls
       )
       VALUES ($1, $2, $3, $4, $5, $6, 'ok', $7, $8, $9, $10, $11, $12) RETURNING id`,
      [
        result.provider,
        message,
        result.reply,
        JSON.stringify(result.toolCalls),
        usage.inputTokens,
        usage.outputTokens,
        result.totalLatencyMs,
        result.iterationCount,
        result.retryCount,
        result.stopReason,
        costUsd,
        JSON.stringify(result.llmCalls),
      ]
    );
    send("done", { ...usage, runId: rows[0].id });
  } catch (e) {
    const errorMessage = e instanceof Error ? e.message : "MF chat failed";
    if (e instanceof AgentRunError) {
      await pool.query(
        `INSERT INTO agent_runs (
           model, user_message, status, error, tool_calls, llm_calls,
           total_latency_ms, iteration_count, retry_count, stop_reason
         )
         VALUES ($1, $2, 'error', $3, $4, $5, $6, $7, $8, 'error')`,
        [
          e.partial.provider,
          message,
          errorMessage,
          JSON.stringify(e.partial.toolCalls),
          JSON.stringify(e.partial.llmCalls),
          e.partial.totalLatencyMs,
          e.partial.iterationCount,
          e.partial.llmCalls.reduce((sum, c) => sum + c.retries, 0),
        ]
      );
    } else {
      await pool.query(
        `INSERT INTO agent_runs (model, user_message, status, error, stop_reason)
         VALUES ($1, $2, 'error', $3, 'error')`,
        ["unknown", message, errorMessage]
      );
    }
    send("error", { message: errorMessage });
  } finally {
    res.end();
  }
});

// The LLM model catalog: which models are available (data) and which one
// is active (data) -- see llm/registry.ts. Editable live, no redeploy, e.g.
// to fail over during a vendor outage. max_tokens is NOT managed here --
// it's a tested, code-level fact per model (llm/anthropic/models.ts).
apiRouter.get("/llm-models", async (_req, res, next) => {
  try {
    const models = await listLlmModels();
    res.json({ models, available_vendors: listVendors() });
  } catch (e) {
    next(e);
  }
});

apiRouter.post("/llm-models", async (req, res, next) => {
  const parsed = addLlmModelSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }
  if (!listVendors().includes(parsed.data.vendor)) {
    res.status(400).json({
      error: `Unknown vendor "${parsed.data.vendor}". Known: ${listVendors().join(", ")}`,
    });
    return;
  }
  try {
    await addLlmModel(parsed.data);
    res.json({ ok: true });
  } catch (e) {
    next(e);
  }
});

apiRouter.put("/llm-models/:id/activate", async (req, res) => {
  try {
    await activateLlmModel(req.params.id);
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : "Failed to activate model" });
  }
});

// Which model runCritic (agent.ts) uses -- deliberately a separate choice
// from /activate above. activateCriticLlmModel (data.ts) rejects picking
// the same model as the active one unless it's the only model in the
// catalog, which is the error path this 400 covers.
apiRouter.put("/llm-models/:id/activate-critic", async (req, res) => {
  try {
    await activateCriticLlmModel(req.params.id);
    res.json({ ok: true });
  } catch (e) {
    res
      .status(400)
      .json({ error: e instanceof Error ? e.message : "Failed to set critic model" });
  }
});

apiRouter.delete("/llm-models/:id", async (req, res) => {
  try {
    await removeLlmModel(req.params.id);
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : "Failed to delete model" });
  }
});

// --- MF screener (design_considerations.txt, git-ignored) -- F1 data sources ---

const bankTypeSchema = z.enum(["large_bank", "small_bank", "nbfc"]);

const addBanksSchema = z.object({
  // Comma-separated single input in the UI, split into an array before
  // this validates -- see F1.2's "accepts single name or comma separated
  // names".
  names: z.array(z.string().trim().min(1)).min(1),
  type: bankTypeSchema,
});

const updateBankSchema = z.object({
  name: z.string().trim().min(1),
  type: bankTypeSchema,
  flexible_fd_available: z.boolean().optional().default(false),
});

const fdDataSourceSchema = z.object({
  name: z.string().trim().min(1).nullable().optional().default(null),
  source_uri: z.string().trim().min(1),
  alt_uri: z.string().trim().min(1).nullable().optional().default(null),
  refresh_cadence_days: z.number().int().positive().optional().default(60),
  // Text of the tab/button to click before the review screenshot -- see
  // migration 019. Only affects the screenshot, not extraction.
  maturity_tab_label: z.string().trim().min(1).nullable().optional().default(null),
});

const addFdDataSourceSchema = fdDataSourceSchema.extend({
  bank_id: z.number().int().positive(),
});

const fdUniverseRateFields = {
  tenure_start_days: z.number().int().positive(),
  tenure_end_days: z.number().int().positive(),
  rate_pct: z.number().finite(),
};

const rangeRefinement = (v: { tenure_start_days: number; tenure_end_days: number }) =>
  v.tenure_end_days >= v.tenure_start_days;
const rangeRefinementOptions = {
  message: "tenure_end_days must be >= tenure_start_days",
  path: ["tenure_end_days"],
};

const fdUniverseRateSchema = z.object(fdUniverseRateFields).refine(rangeRefinement, rangeRefinementOptions);

const addFdUniverseRateSchema = z
  .object({ bank_id: z.number().int().positive(), ...fdUniverseRateFields })
  .refine(rangeRefinement, rangeRefinementOptions);

const mfDataSourceSchema = z.object({
  name: z.string().trim().min(1).nullable().optional().default(null),
  source_uri: z.string().trim().min(1),
  alt_uri: z.string().trim().min(1).nullable().optional().default(null),
  refresh_cadence_days: z.number().int().positive().optional().default(1),
});

// source_uri is later fetched server-side (fd-scraper/fetch-page.ts,
// mf-scraper/amfi-nav-refresh.ts) -- validating at write time rejects an
// SSRF payload (localhost, the docker network, a cloud metadata address)
// immediately with a clear 400, rather than silently storing it and only
// failing (or succeeding, which would be worse) later at refresh time.
// That fetch-time check still runs too -- this is belt and suspenders,
// not a replacement for it.
async function rejectUnsafeSourceUri(res: Response, sourceUri: string): Promise<boolean> {
  try {
    await assertSafeExternalUrl(sourceUri);
    return false;
  } catch (err) {
    if (err instanceof UnsafeUrlError) {
      res.status(400).json({ error: err.message });
      return true;
    }
    throw err;
  }
}

apiRouter.get("/banks", async (_req, res, next) => {
  try {
    res.json({ banks: await listBanks() });
  } catch (e) {
    next(e);
  }
});

apiRouter.post("/banks", async (req, res, next) => {
  const parsed = addBanksSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }
  try {
    await addBanks(parsed.data.names, parsed.data.type);
    res.json({ ok: true });
  } catch (e) {
    next(e);
  }
});

apiRouter.put("/banks/:id", async (req, res) => {
  const parsed = updateBankSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }
  try {
    await updateBank(
      Number(req.params.id),
      parsed.data.name,
      parsed.data.type as BankType,
      parsed.data.flexible_fd_available
    );
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : "Failed to update bank" });
  }
});

apiRouter.delete("/banks/:id", async (req, res) => {
  try {
    await removeBank(Number(req.params.id));
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : "Failed to delete bank" });
  }
});

apiRouter.get("/fd-data-sources", async (_req, res, next) => {
  try {
    res.json({ sources: await listFdDataSources() });
  } catch (e) {
    next(e);
  }
});

apiRouter.post("/fd-data-sources", async (req, res) => {
  const parsed = addFdDataSourceSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }
  if (await rejectUnsafeSourceUri(res, parsed.data.source_uri)) return;
  try {
    await addFdDataSource(
      parsed.data.bank_id,
      parsed.data.name,
      parsed.data.source_uri,
      parsed.data.alt_uri,
      parsed.data.refresh_cadence_days,
      parsed.data.maturity_tab_label
    );
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : "Failed to add FD data source" });
  }
});

apiRouter.put("/fd-data-sources/:id", async (req, res) => {
  const parsed = fdDataSourceSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }
  if (await rejectUnsafeSourceUri(res, parsed.data.source_uri)) return;
  try {
    await updateFdDataSource(
      Number(req.params.id),
      parsed.data.name,
      parsed.data.source_uri,
      parsed.data.alt_uri,
      parsed.data.refresh_cadence_days,
      parsed.data.maturity_tab_label
    );
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : "Failed to update FD data source" });
  }
});

apiRouter.delete("/fd-data-sources/:id", async (req, res) => {
  try {
    await removeFdDataSource(Number(req.params.id));
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : "Failed to delete FD data source" });
  }
});

// Runs the real scrape pipeline: fetch the bank's page (+ screenshot) ->
// LLM structured extraction -> pre-DB validation -> stage as a pending
// action. Nothing is written to fd_universe here, and last_refreshed_date
// is NOT touched -- that only happens on approval (see
// stageFdRateScrapeProposal/applyFdRateScrape in data.ts), so a rejected
// or failed scrape never looks like a successful refresh.
apiRouter.post("/fd-data-sources/:id/refresh", async (req, res) => {
  const id = Number(req.params.id);
  try {
    const source = await getFdDataSourceById(id);
    if (!source) {
      res.status(404).json({ error: `No FD data source with id ${id}` });
      return;
    }

    // Plain fetch first (no browser, skips the WAF path entirely) -- it's
    // sufficient for most banks tested so far (HDFC/SBI/HSBC/Bajaj), and
    // handles PDF sources (e.g. Utkarsh) too. Falls back to a real browser
    // render (with fingerprint masking, same as the screenshot step) if
    // the plain fetch is blocked outright (e.g. Mahindra's 403), yielded
    // no usable rate table, or yielded a rate table that passed every
    // plausibility/overlap check but was fabricated -- confirmed for real
    // on Suryoday, whose fetched text had none of the 17 rates Claude
    // confidently returned for it (likely pattern-matching on general FD
    // knowledge rather than reading the given text; see
    // checkRatesGroundedInSource in validate.ts). Not attempted for a PDF
    // source, since a browser render has no equivalent for "the PDF
    // itself was unreachable," and grounding can't run on PDF bytes.
    let rates;
    let fetchedPdf = false;
    let pdfBytes: Buffer | null = null;
    try {
      const content = await fetchFdSourceContent(source.source_uri);
      fetchedPdf = content.kind === "pdf";
      if (content.kind === "pdf") {
        pdfBytes = content.data;
      }
      rates = resolveSingleDayCarveouts(await extractFdRates(content));
      validateExtractedFdRates(rates);
      // Mechanical anti-fabrication check (see validate.ts) -- not
      // applicable to PDF content, which isn't plain text to search.
      if (content.kind === "text") {
        checkRatesGroundedInSource(rates, content.text);
      }
    } catch (err) {
      const fallbackEligible = (err instanceof FdPageFetchError || err instanceof FdRateValidationError) && !fetchedPdf;
      if (!fallbackEligible) {
        throw err;
      }
      const renderedText = await fetchFdRatesTextViaBrowser(source.source_uri, source.maturity_tab_label);
      rates = resolveSingleDayCarveouts(await extractFdRates({ kind: "text", text: renderedText }));
      validateExtractedFdRates(rates);
      checkRatesGroundedInSource(rates, renderedText);
    }

    // The review artifact is normally a Playwright screenshot -- but
    // Chromium treats direct navigation to a PDF URL as a download, not a
    // page to render (confirmed on Utkarsh: page.goto throws "Download is
    // starting"), so screenshotting doesn't apply to a PDF source anyway.
    // For those, reuse the PDF bytes already fetched for extraction as the
    // review artifact instead -- the reviewer sees the literal document
    // Claude read, which is strictly better than a screenshot of it would
    // have been.
    const screenshotDataUri = pdfBytes
      ? `data:application/pdf;base64,${pdfBytes.toString("base64")}`
      : await captureFdPageScreenshot(source.source_uri, source.maturity_tab_label);
    const pendingActionId = await stageFdRateScrapeProposal(id, rates, screenshotDataUri);
    res.json({ pending_action_id: pendingActionId, status: "pending", rate_count: rates.length });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : "Failed to refresh FD data source" });
  }
});

apiRouter.get("/fd-universe", async (_req, res, next) => {
  try {
    res.json({ rates: await listFdUniverse() });
  } catch (e) {
    next(e);
  }
});

apiRouter.post("/fd-universe", async (req, res) => {
  const parsed = addFdUniverseRateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }
  try {
    await addFdUniverseRate(
      parsed.data.bank_id,
      parsed.data.tenure_start_days,
      parsed.data.tenure_end_days,
      parsed.data.rate_pct
    );
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : "Failed to add FD rate" });
  }
});

apiRouter.put("/fd-universe/:id", async (req, res) => {
  const parsed = fdUniverseRateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }
  try {
    await updateFdUniverseRate(
      Number(req.params.id),
      parsed.data.tenure_start_days,
      parsed.data.tenure_end_days,
      parsed.data.rate_pct
    );
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : "Failed to update FD rate" });
  }
});

apiRouter.delete("/fd-universe/:id", async (req, res) => {
  try {
    await removeFdUniverseRate(Number(req.params.id));
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : "Failed to delete FD rate" });
  }
});

apiRouter.get("/data-sources/mf", async (_req, res, next) => {
  try {
    res.json(await getMfDataSource());
  } catch (e) {
    next(e);
  }
});

apiRouter.put("/data-sources/mf", async (req, res) => {
  const parsed = mfDataSourceSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }
  if (await rejectUnsafeSourceUri(res, parsed.data.source_uri)) return;
  try {
    await updateMfDataSource(
      parsed.data.name,
      parsed.data.source_uri,
      parsed.data.alt_uri,
      parsed.data.refresh_cadence_days
    );
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : "Failed to update MF source" });
  }
});

apiRouter.post("/data-sources/mf/refresh", async (_req, res) => {
  try {
    const { matched, inserted } = await refreshMfDataSource();
    res.json({ ...(await getMfDataSource()), funds_matched: matched, funds_updated: inserted });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : "Failed to refresh MF data source" });
  }
});

// --- MF screener -- F5.1 investor profiles ---

const addInvestorProfileSchema = z.object({
  name: z.string().trim().min(1),
  gender: z.enum(["male", "female"]),
});

const setProfileBanksSchema = z.object({
  preferred_bank_id: z.number().int().positive().nullable(),
  additional_bank_ids: z.array(z.number().int().positive()),
});

apiRouter.get("/investor-profiles", async (_req, res, next) => {
  try {
    res.json({ profiles: await listInvestorProfiles() });
  } catch (e) {
    next(e);
  }
});

apiRouter.post("/investor-profiles", async (req, res) => {
  const parsed = addInvestorProfileSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }
  try {
    await addInvestorProfile(parsed.data.name, parsed.data.gender);
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : "Failed to add profile" });
  }
});

apiRouter.delete("/investor-profiles/:id", async (req, res) => {
  try {
    await removeInvestorProfile(Number(req.params.id));
    res.json({ ok: true });
  } catch (e) {
    res
      .status(400)
      .json({ error: e instanceof Error ? e.message : "Failed to delete investor profile" });
  }
});

apiRouter.get("/investor-profiles/:id/banks", async (req, res, next) => {
  try {
    res.json({ banks: await listBanksForProfile(Number(req.params.id)) });
  } catch (e) {
    next(e);
  }
});

// Replaces the whole bank list for this profile in one call -- see
// setBanksForProfile (data.ts) for why this is "set everything" rather
// than incremental add/remove.
apiRouter.put("/investor-profiles/:id/banks", async (req, res) => {
  const parsed = setProfileBanksSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }
  try {
    await setBanksForProfile(
      Number(req.params.id),
      parsed.data.preferred_bank_id,
      parsed.data.additional_bank_ids
    );
    res.json({ ok: true });
  } catch (e) {
    res
      .status(400)
      .json({ error: e instanceof Error ? e.message : "Failed to update profile banks" });
  }
});

// --- mf_universe: curated fund catalog (migration 021) ---

const mfCategorySchema = z.enum(["equity", "fixed_income", "hybrid"]);
const mfCapSizeSchema = z.enum(["large", "mid", "small", "diversified"]);

const mfUniverseFields = {
  scheme_code: z.string().trim().min(1),
  // Only set for a fund where a real holding is Regular (migration 026) --
  // not part of the CSV bulk path (bulkUpsertMfUniverseFunds never writes
  // this column), same "single-fund form only" treatment as is_benchmark.
  regular_scheme_code: z.string().trim().min(1).nullable().optional().default(null),
  isin: z.string().trim().min(1).nullable().optional().default(null),
  name: z.string().trim().min(1),
  amc_name: z.string().trim().min(1),
  category: mfCategorySchema,
  sub_category: z.string().trim().min(1),
  cap_size: mfCapSizeSchema.nullable().optional().default(null),
  // Generous sanity bound, not a tight real-world range -- catches an
  // obvious misread (e.g. "45" typed instead of "0.45") without rejecting
  // a genuinely unusual but real expense ratio.
  expense_ratio_pct: z.number().positive().max(5).nullable().optional().default(null),
};

const mfUniverseSchema = z.object(mfUniverseFields);
const addMfUniverseSchema = mfUniverseSchema
  .extend({
    is_benchmark: z.boolean().optional().default(false),
  })
  // An equity benchmark is looked up by (category, cap_size) together --
  // one benchmark fund per cap_size bucket (Nifty 50/Midcap 150/Smallcap
  // 250/Nifty 500), not just "the" equity benchmark. A null cap_size here
  // would leave that lookup with no way to know which bucket this fund
  // covers, so reject the combination up front rather than let it become
  // a silent gap discovered later.
  .refine((data) => !(data.is_benchmark && data.category === "equity" && data.cap_size === null), {
    message:
      "An equity benchmark fund needs a cap_size (large/mid/small/diversified) -- the comparison logic looks up a benchmark by category and cap_size together.",
    path: ["cap_size"],
  });

const bulkMfUniverseSchema = z
  .array(z.object(mfUniverseFields))
  .min(1, "CSV must have at least one data row")
  .refine(
    (rows) => new Set(rows.map((r) => r.scheme_code)).size === rows.length,
    { message: "Duplicate scheme_code within the uploaded file" }
  );

function toMfUniverseInput(data: z.infer<typeof mfUniverseSchema>): MfUniverseInput {
  return {
    scheme_code: data.scheme_code,
    regular_scheme_code: data.regular_scheme_code,
    isin: data.isin,
    name: data.name,
    amc_name: data.amc_name,
    category: data.category as MfCategory,
    sub_category: data.sub_category,
    cap_size: data.cap_size as MfCapSize | null,
    expense_ratio_pct: data.expense_ratio_pct,
  };
}

apiRouter.get("/mf-universe", async (_req, res, next) => {
  try {
    res.json({ funds: await listMfUniverse() });
  } catch (e) {
    next(e);
  }
});

apiRouter.post("/mf-universe", async (req, res) => {
  const parsed = addMfUniverseSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }
  try {
    await addMfUniverseFund(toMfUniverseInput(parsed.data), parsed.data.is_benchmark);
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : "Failed to add fund" });
  }
});

apiRouter.put("/mf-universe/:id", async (req, res) => {
  const parsed = addMfUniverseSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }
  try {
    await updateMfUniverseFund(Number(req.params.id), toMfUniverseInput(parsed.data), parsed.data.is_benchmark);
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : "Failed to update fund" });
  }
});

apiRouter.delete("/mf-universe/:id", async (req, res) => {
  try {
    await removeMfUniverseFund(Number(req.params.id));
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : "Failed to delete fund" });
  }
});

// Bulk CSV-upload path -- the frontend parses the CSV into JSON (a
// controlled, simple template, not arbitrary user input) and posts the
// parsed rows here; validation (required fields, enum values, duplicate
// scheme_code within the file) happens before any DB write, same
// "validate the whole batch before touching anything" shape as the FD
// scraper's pre-stage checks.
apiRouter.post("/mf-universe/bulk", async (req, res) => {
  const parsed = bulkMfUniverseSchema.safeParse(req.body?.rows);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }
  try {
    const count = await bulkUpsertMfUniverseFunds(parsed.data.map(toMfUniverseInput));
    res.json({ ok: true, count });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : "Failed to upload funds" });
  }
});

// DB-only, no external fetch -- safe to run across every fund in one
// request, unlike the per-fund backfill below. See recomputeAllMfReturns
// in data.ts for why.
apiRouter.post("/mf-universe/recompute-returns", async (_req, res) => {
  try {
    const count = await recomputeAllMfReturns();
    res.json({ ok: true, count });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : "Failed to recompute returns" });
  }
});

const customReturnQuerySchema = z.object({
  months: z.coerce.number().int().min(1).max(60),
});

// Arbitrary N-month lookback, not one of the 5 fixed return columns --
// see calculateCustomPeriodReturn (data.ts) for the lookback-days
// formula and gap tolerance it shares with those columns.
apiRouter.get("/mf-universe/:id/custom-return", async (req, res) => {
  const id = Number(req.params.id);
  const parsed = customReturnQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }
  try {
    const fund = await getMfUniverseFundById(id);
    if (!fund) {
      res.status(404).json({ error: `No fund with id ${id}` });
      return;
    }
    const returnPct = await calculateCustomPeriodReturn(fund.scheme_code, parsed.data.months);
    res.json({ scheme_code: fund.scheme_code, months: parsed.data.months, return_pct: returnPct });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : "Failed to calculate return" });
  }
});

// One-time historical bootstrap, not a recurring job -- fetch ->
// validate -> write directly, no pending_actions review. Unlike the FD
// scraper, there's no LLM extracting from unstructured content here
// (mfapi.in is a structured JSON API), so the human-approval risk
// category that review exists for doesn't apply -- see
// design_considerations.md's F3/F5.2 reasoning.
apiRouter.post("/mf-universe/:id/backfill", async (req, res) => {
  const id = Number(req.params.id);
  try {
    const fund = await getMfUniverseFundById(id);
    if (!fund) {
      res.status(404).json({ error: `No fund with id ${id}` });
      return;
    }
    const navs = await fetchHistoricalNavs(fund.scheme_code);
    const inserted = await backfillMfNavs(id, navs);
    res.json({ ok: true, fetched: navs.length, inserted });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : "Failed to backfill fund" });
  }
});

// Same one-time bootstrap as the Direct backfill above, but for the
// Regular-plan NAV series (migration 026) -- only meaningful once
// regular_scheme_code has been curated for this fund, since that's the
// only source for which scheme code to pull.
apiRouter.post("/mf-universe/:id/backfill-regular", async (req, res) => {
  const id = Number(req.params.id);
  try {
    const fund = await getMfUniverseFundById(id);
    if (!fund) {
      res.status(404).json({ error: `No fund with id ${id}` });
      return;
    }
    if (!fund.regular_scheme_code) {
      res.status(400).json({ error: "This fund has no regular_scheme_code set yet -- edit the fund to add it first." });
      return;
    }
    const navs = await fetchHistoricalNavs(fund.regular_scheme_code);
    const inserted = await backfillMfNavs(id, navs, false);
    res.json({ ok: true, fetched: navs.length, inserted });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : "Failed to backfill fund's Regular NAVs" });
  }
});

// --- mf_holdings: what an investor profile actually holds (migration 021) ---

// current_value is deliberately not a field here -- it's derived from
// units * latest NAV (recomputeHoldingsCurrentValue, data.ts), never
// accepted as input from either the manual form or the CSV path below.
const mfHoldingFields = {
  mf_universe_id: z.number().int().positive(),
  is_direct: z.boolean(),
  units: z.number().positive().nullable().optional().default(null),
  invested_value: z.number().positive().nullable().optional().default(null),
  xirr_pct: z.number().nullable().optional().default(null),
  first_transaction_date: z.string().trim().min(1).nullable().optional().default(null),
  underperforming: z.boolean().optional().default(false),
};
const mfHoldingSchema = z.object(mfHoldingFields);

// scheme_name resolution (against mf_universe.name) happens in data.ts,
// not here -- it needs a DB lookup, and the catalog can change between
// page load and upload. units is required here even though the column
// itself is nullable: a holdings row with no units isn't a real holding.
const mfHoldingCsvRowSchema = z.object({
  scheme_name: z.string().trim().min(1),
  is_direct: z.boolean(),
  units: z.number().positive(),
  invested_value: z.number().positive().nullable().optional().default(null),
  first_transaction_date: z.string().trim().min(1).nullable().optional().default(null),
  underperforming: z.boolean().optional().default(false),
});
const bulkMfHoldingsSchema = z
  .array(mfHoldingCsvRowSchema)
  .min(1, "CSV must have at least one data row")
  .refine(
    (rows) =>
      new Set(rows.map((r) => `${r.scheme_name.trim().toLowerCase()}|${r.is_direct}`)).size ===
      rows.length,
    { message: "Duplicate scheme_name + is_direct combination within the uploaded file" }
  );

apiRouter.get("/investor-profiles/:id/mf-holdings", async (req, res, next) => {
  try {
    res.json({ holdings: await listMfHoldingsForProfile(Number(req.params.id)) });
  } catch (e) {
    next(e);
  }
});

apiRouter.post("/investor-profiles/:id/mf-holdings", async (req, res) => {
  const parsed = mfHoldingSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }
  try {
    await addMfHolding(Number(req.params.id), parsed.data);
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : "Failed to add holding" });
  }
});

apiRouter.put("/mf-holdings/:id", async (req, res) => {
  const parsed = mfHoldingSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }
  try {
    await updateMfHolding(Number(req.params.id), parsed.data);
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : "Failed to update holding" });
  }
});

apiRouter.delete("/mf-holdings/:id", async (req, res) => {
  try {
    await removeMfHolding(Number(req.params.id));
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : "Failed to delete holding" });
  }
});

// Whole-profile replace-all, same shape as PUT /investor-profiles/:id/banks
// -- see replaceMfHoldingsForProfile (data.ts) for the name-matching and
// Rupees-to-Lakhs conversion this does before replacing anything.
apiRouter.post("/investor-profiles/:id/mf-holdings/bulk", async (req, res) => {
  const parsed = bulkMfHoldingsSchema.safeParse(req.body?.rows);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }
  try {
    const count = await replaceMfHoldingsForProfile(Number(req.params.id), parsed.data);
    res.json({ ok: true, count });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : "Failed to upload holdings" });
  }
});

// --- ongoing_sips: recurring SIP plans + their monthly ledger (migration 023) ---

apiRouter.get("/investor-profiles/:id/ongoing-sips", async (req, res, next) => {
  try {
    res.json({ sips: await listOngoingSipsForProfile(Number(req.params.id)) });
  } catch (e) {
    next(e);
  }
});

// Either mf_holdings_id (attach to an existing holding, the original
// path) or mf_universe_id + is_direct (start a SIP in a fund she doesn't
// hold yet -- creates the holding row in the same transaction, see
// createOngoingSip's comment), never both.
const createOngoingSipSchema = z
  .object({
    mf_holdings_id: z.number().int().positive().optional(),
    mf_universe_id: z.number().int().positive().optional(),
    is_direct: z.boolean().optional(),
    monthly_amount: z.number().positive(),
    start_date: z.string().trim().min(1),
    // The broker's actual allocated units, when known -- overrides our
    // own NAV-estimate (see applyInstallment, data.ts) rather than being
    // compared against it. Optional: a month without the confirmation
    // handy still falls back to the estimate, same as before this existed.
    units_bought: z.number().positive().optional(),
  })
  .refine((d) => (d.mf_holdings_id !== undefined) !== (d.mf_universe_id !== undefined), {
    message: "Provide exactly one of mf_holdings_id or mf_universe_id",
  })
  .refine((d) => d.mf_universe_id === undefined || d.is_direct !== undefined, {
    message: "is_direct is required when mf_universe_id is used",
  });

// Creates the plan and immediately records its first installment (see
// applyInstallment, data.ts) -- "set up a SIP" and "record a month" are
// the same underlying operation, this just also inserts the plan row.
apiRouter.post("/investor-profiles/:id/ongoing-sips", async (req, res) => {
  const parsed = createOngoingSipSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }
  const target: OngoingSipTarget =
    parsed.data.mf_holdings_id !== undefined
      ? { kind: "existing_holding", mfHoldingsId: parsed.data.mf_holdings_id }
      : {
          kind: "new_fund",
          investorProfileId: Number(req.params.id),
          mfUniverseId: parsed.data.mf_universe_id!,
          isDirect: parsed.data.is_direct!,
        };
  try {
    const id = await createOngoingSip(
      target,
      parsed.data.monthly_amount,
      parsed.data.start_date,
      parsed.data.units_bought
    );
    res.json({ ok: true, id });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : "Failed to create SIP" });
  }
});

const recordInstallmentSchema = z.object({
  payment_date: z.string().trim().min(1),
  units_bought: z.number().positive().optional(),
});

apiRouter.post("/ongoing-sips/:id/installments", async (req, res) => {
  const parsed = recordInstallmentSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }
  try {
    await recordSipInstallment(Number(req.params.id), parsed.data.payment_date, parsed.data.units_bought);
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : "Failed to record installment" });
  }
});

// --- Portfolio analysis (F5.2/F3) -- deterministic functions only, no
// LLM involved here. See portfolio-analysis.ts for scope notes (equity-
// only benchmark comparison, hybrid excluded from the FI/equity split
// and simulation). ---

apiRouter.get("/investor-profiles/:id/analysis/category-breakdown", async (req, res, next) => {
  try {
    res.json(await analyzeCategoryBreakdown(Number(req.params.id)));
  } catch (e) {
    next(e);
  }
});

apiRouter.get("/investor-profiles/:id/analysis/direct-vs-regular", async (req, res, next) => {
  try {
    res.json(await analyzeDirectVsRegular(Number(req.params.id)));
  } catch (e) {
    next(e);
  }
});

apiRouter.get("/investor-profiles/:id/analysis/portfolio-return", async (req, res, next) => {
  try {
    res.json(await analyzePortfolioReturn(Number(req.params.id)));
  } catch (e) {
    next(e);
  }
});

apiRouter.get("/investor-profiles/:id/analysis/funds-return", async (req, res, next) => {
  try {
    res.json({ funds: await analyzeFundsReturn(Number(req.params.id)) });
  } catch (e) {
    next(e);
  }
});

apiRouter.get("/investor-profiles/:id/analysis/benchmark-comparison", async (req, res, next) => {
  try {
    res.json(await analyzeBenchmarkComparison(Number(req.params.id)));
  } catch (e) {
    next(e);
  }
});

apiRouter.get("/investor-profiles/:id/analysis/composition", async (req, res, next) => {
  try {
    res.json(await analyzeAssetComposition(Number(req.params.id)));
  } catch (e) {
    next(e);
  }
});

const simulateAllocationQuerySchema = z.object({
  fixed_income_pct: z.coerce.number().min(0).max(100),
});

apiRouter.get("/investor-profiles/:id/analysis/simulate-allocation", async (req, res) => {
  const parsed = simulateAllocationQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }
  try {
    res.json(await simulateAllocationShift(Number(req.params.id), parsed.data.fixed_income_pct));
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : "Failed to run simulation" });
  }
});

// E1/E2/E3 -- "New MF Investment" flow (design_considerations.md).
apiRouter.get("/investment-options/duration-bands", (_req, res) => {
  res.json({ bands: DURATION_BANDS });
});

const riskAppetiteQuerySchema = z.object({
  amount_lakhs: z.coerce.number().positive(),
  duration_months: z.coerce.number().int().min(1).max(120),
});

apiRouter.get("/investment-options/risk-appetite", async (req, res, next) => {
  const parsed = riskAppetiteQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }
  try {
    res.json(await calculateRiskAppetiteFigures(parsed.data.amount_lakhs, parsed.data.duration_months));
  } catch (e) {
    next(e);
  }
});

// E5 -- FD convenience/comparison table.
const fdOptionsQuerySchema = z.object({
  amount_lakhs: z.coerce.number().positive(),
  band_key: z.enum(["lt_6m", "6m_1y", "1_2y", "2_5y", "gte_5y"]),
});

apiRouter.get("/investor-profiles/:id/analysis/fd-comparison", async (req, res, next) => {
  const parsed = fdOptionsQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }
  try {
    res.json(
      await listFdOptionsForBracket(Number(req.params.id), parsed.data.amount_lakhs, parsed.data.band_key)
    );
  } catch (e) {
    next(e);
  }
});

// Entry point for "continue a previous draft" before any profile is even
// selected (e.g. right after an app restart) -- lists every saved draft
// across every profile, not just one.
apiRouter.get("/mf-investment-drafts", async (_req, res, next) => {
  try {
    res.json({ drafts: await listMfInvestmentDrafts() });
  } catch (e) {
    next(e);
  }
});

// State-persistence fix -- resume the "New MF Investment" flow where she
// left off instead of losing in-progress state on navigation (e.g. the
// "add one on the Profile page" link in E1/E5's empty-state prompts).
apiRouter.get("/investor-profiles/:id/mf-investment-draft", async (req, res, next) => {
  try {
    const draft = await getMfInvestmentDraft(Number(req.params.id));
    res.json({ draft });
  } catch (e) {
    next(e);
  }
});

const mfInvestmentDraftBodySchema = z.object({
  amount_lakhs: z.number().positive(),
  duration_band_key: z.enum(["lt_6m", "6m_1y", "1_2y", "2_5y", "gte_5y"]).nullable(),
  risk_appetite: z.enum(["conservative", "moderate", "aggressive"]).nullable(),
  fd_convenience: z.enum(["own_only", "open_to_explore"]).nullable(),
});

apiRouter.put("/investor-profiles/:id/mf-investment-draft", async (req, res, next) => {
  const parsed = mfInvestmentDraftBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }
  try {
    await saveMfInvestmentDraft(Number(req.params.id), parsed.data);
    res.status(204).end();
  } catch (e) {
    next(e);
  }
});

apiRouter.get("/projection", async (_req, res, next) => {
  try {
    const settings = await loadSettings();
    const investment_buckets = await loadInvestmentBuckets();
    const flows = await loadFlows();
    const lump_sum_outgoes = await loadLumpSumOutgoes();
    const lump_sum_inflows = await loadLumpSumInflows();
    res.json({
      projection: buildProjection(
        settings,
        investment_buckets,
        flows,
        lump_sum_outgoes,
        lump_sum_inflows,
        expenseDerivedSwp(settings)
      ),
    });
  } catch (e) {
    next(e);
  }
});

const swpAmountQuerySchema = z.object({
  age: z.coerce.number().int().min(0).max(120),
});

// swpSwap: "Check your monthly SWP amount" -- a standalone, user-facing
// lookup (nominalMonthlySwpAtAge, projection.ts), not part of the corpus
// projection itself. age < start_age is rejected with the function's own
// error message rather than a generic 400.
apiRouter.get("/swp-amount", async (req, res) => {
  const parsed = swpAmountQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }
  try {
    const settings = await loadSettings();
    const monthly_swp_lakhs = nominalMonthlySwpAtAge(settings, parsed.data.age);
    res.json({ age: parsed.data.age, monthly_swp_lakhs });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : "Failed to compute SWP amount" });
  }
});

// Human-in-the-loop approvals: propose_* tools (tools.ts) only ever create
// a pending_actions row -- nothing is written to the real plan until one
// of these two endpoints is called. "owner" is a placeholder decided_by --
// there's no multi-user auth in this app, see requireApiAuth's comment
// above for the actual access control (applied to the whole router, not
// just this sub-path, so no separate .use() needed here anymore).
apiRouter.get("/actions", async (req, res, next) => {
  const status = typeof req.query.status === "string" ? req.query.status : undefined;
  if (status && !PENDING_ACTION_STATUSES.includes(status as PendingActionStatus)) {
    res.status(400).json({ error: `Unknown status "${status}". Known: ${PENDING_ACTION_STATUSES.join(", ")}` });
    return;
  }
  try {
    const actions = await listPendingActions(status as PendingActionStatus | undefined);
    res.json({ actions });
  } catch (e) {
    next(e);
  }
});

apiRouter.post("/actions/:id/approve", async (req, res, next) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    res.status(400).json({ error: "Invalid action id" });
    return;
  }
  try {
    const result = await approvePendingAction(id, "owner");
    if (result.outcome === "not_found") {
      res.status(404).json({ error: "No such pending action" });
      return;
    }
    if (result.outcome === "expired") {
      res.status(409).json({ error: "This proposal has expired", action: result.row });
      return;
    }
    // "already_decided" and "decided" both just report the row's current
    // state -- approving twice (or approving an already-rejected action)
    // is a no-op, not an error, so a double-click can't double-apply a write.
    res.json({ action: result.row });
  } catch (e) {
    next(e);
  }
});

apiRouter.post("/actions/:id/reject", async (req, res, next) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    res.status(400).json({ error: "Invalid action id" });
    return;
  }
  const parsed = rejectActionSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }
  try {
    const result = await rejectPendingAction(id, "owner", parsed.data.reason);
    if (result.outcome === "not_found") {
      res.status(404).json({ error: "No such pending action" });
      return;
    }
    if (result.outcome === "expired") {
      res.status(409).json({ error: "This proposal has expired", action: result.row });
      return;
    }
    res.json({ action: result.row });
  } catch (e) {
    next(e);
  }
});

// Observability: the admin runs page reads these. Unauthenticated, same
// as /api/settings and /api/llm-models -- this is read-only operational
// data, not a write-triggering endpoint like /api/actions, so it doesn't
// need its own bearer token in this single-user app.
const agentRunFiltersSchema = z.object({
  status: z.string().optional(),
  stopReason: z.string().optional(),
  model: z.string().optional(),
  fromDate: z.string().optional(),
  toDate: z.string().optional(),
  page: z.coerce.number().int().min(1).optional(),
  pageSize: z.coerce.number().int().min(1).max(100).optional(),
});

apiRouter.get("/agent-runs/stats", async (_req, res, next) => {
  try {
    const stats = await getAgentRunStats();
    res.json(stats);
  } catch (e) {
    next(e);
  }
});

apiRouter.get("/agent-runs/:id", async (req, res, next) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    res.status(400).json({ error: "Invalid run id" });
    return;
  }
  try {
    const run = await getAgentRun(id);
    if (!run) {
      res.status(404).json({ error: "No such agent run" });
      return;
    }
    // Any second opinions requested on this run (empty for critique runs
    // themselves, and for chat runs nobody has asked about yet).
    const critiques = await listCritiquesForRun(id);
    res.json({ run, critiques });
  } catch (e) {
    next(e);
  }
});

// Triggered only by the "Get a second opinion" button in the chat UI --
// never automatically. Reviews one chat run's output (runCritic, agent.ts):
// checks its numeric claims against its own trace, and if the projection
// outlook is pessimistic, explores reallocation options and describes them
// -- it has no propose_* tools available (read-only MCP token), so it can
// only suggest, never write. The result is logged as its own agent_runs row
// (kind='critique', parent_run_id=:id) rather than a parallel table, so it
// shows up in the admin runs list/stats for free.
apiRouter.post("/agent-runs/:id/second-opinion", chatLimiter, async (req, res, next) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    res.status(400).json({ error: "Invalid run id" });
    return;
  }

  let parentRun;
  try {
    parentRun = await getAgentRun(id);
  } catch (e) {
    next(e);
    return;
  }
  if (!parentRun) {
    res.status(404).json({ error: "No such agent run" });
    return;
  }
  if (parentRun.kind !== "chat") {
    res.status(400).json({ error: "Second opinions can only be requested on chat runs" });
    return;
  }

  const label = `Second opinion for run #${id}`;
  try {
    const result = await runCritic(
      {
        userMessage: parentRun.user_message,
        reply: parentRun.reply ?? "",
        toolCalls: (parentRun.tool_calls as ToolCallLog[] | null) ?? [],
      },
      () => {} // synchronous JSON response -- no SSE stream for the critic
    );

    const models = await listLlmModels();
    const modelRow = models.find((m) => m.id === result.provider);
    const costUsd = modelRow
      ? estimateCostUsd(modelRow.vendor, modelRow.model_id, result.inputTokens, result.outputTokens)
      : null;

    const { rows } = await pool.query<{ id: number }>(
      `INSERT INTO agent_runs (
         model, user_message, reply, tool_calls, input_tokens, output_tokens, status,
         total_latency_ms, iteration_count, retry_count, stop_reason, cost_usd, llm_calls,
         kind, parent_run_id
       )
       VALUES ($1, $2, $3, $4, $5, $6, 'ok', $7, $8, $9, $10, $11, $12, 'critique', $13) RETURNING id`,
      [
        result.provider,
        label,
        result.reply,
        JSON.stringify(result.toolCalls),
        result.inputTokens,
        result.outputTokens,
        result.totalLatencyMs,
        result.iterationCount,
        result.retryCount,
        result.stopReason,
        costUsd,
        JSON.stringify(result.llmCalls),
        id,
      ]
    );
    // The critic has no propose_* tools, so this will always be empty
    // today -- kept for consistency with the /chat insert path in case
    // that ever changes.
    await linkPendingActionsToRun(rows[0].id, result.proposedActionIds);

    const run = await getAgentRun(rows[0].id);
    res.json({ run });
  } catch (e) {
    const errorMessage = e instanceof Error ? e.message : "Second opinion failed";
    if (e instanceof AgentRunError) {
      await pool.query(
        `INSERT INTO agent_runs (
           model, user_message, status, error, tool_calls, llm_calls,
           total_latency_ms, iteration_count, retry_count, stop_reason, kind, parent_run_id
         )
         VALUES ($1, $2, 'error', $3, $4, $5, $6, $7, $8, 'error', 'critique', $9)`,
        [
          e.partial.provider,
          label,
          errorMessage,
          JSON.stringify(e.partial.toolCalls),
          JSON.stringify(e.partial.llmCalls),
          e.partial.totalLatencyMs,
          e.partial.iterationCount,
          e.partial.llmCalls.reduce((sum, c) => sum + c.retries, 0),
          id,
        ]
      );
    } else {
      await pool.query(
        `INSERT INTO agent_runs (model, user_message, status, error, stop_reason, kind, parent_run_id)
         VALUES ($1, $2, 'error', $3, 'error', 'critique', $4)`,
        ["unknown", label, errorMessage, id]
      );
    }
    res.status(502).json({ error: errorMessage });
  }
});

apiRouter.get("/agent-runs", async (req, res, next) => {
  const parsed = agentRunFiltersSchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }
  try {
    const { rows, total } = await listAgentRuns(parsed.data);
    res.json({ runs: rows, total });
  } catch (e) {
    next(e);
  }
});
