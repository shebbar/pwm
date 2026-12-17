import "dotenv/config";
import cors from "cors";
import express from "express";
import { API_AUTH_TOKEN, FRONTEND_ORIGIN } from "./config.js";
import { initDatabase, pool } from "./db.js";
import { apiRouter } from "./routes/api.js";

const app = express();
const port = Number(process.env.PORT) || 4000;

// Locked to the frontend's own origin, not reflected from whatever Origin
// header a request sends (`origin: true` used to mean any website could
// read this API's responses in a visitor's browser) -- see FRONTEND_ORIGIN
// in config.ts. requireApiAuth (routes/api.ts) is the other half of this;
// CORS alone doesn't stop a direct, non-browser request.
app.use(cors({ origin: FRONTEND_ORIGIN }));
app.use(express.json());

app.get("/health", (_req, res) => {
  res.json({ ok: true });
});

app.use("/api", apiRouter);

app.use(
  (
    err: unknown,
    _req: express.Request,
    res: express.Response,
    _next: express.NextFunction
  ) => {
    console.error(err);
    res.status(500).json({ error: "Internal server error" });
  }
);

async function main() {
  await initDatabase();
  if (!API_AUTH_TOKEN) {
    // Fatal, same philosophy as mcp-server.ts's token check: requireApiAuth
    // (routes/api.ts) now guards the whole router, not just /api/actions/*,
    // so an unset token means every request 500s anyway -- failing loudly
    // at startup is more honest than starting into a server that can't
    // actually serve anything.
    throw new Error(
      "API_AUTH_TOKEN is not set -- refusing to start, every /api/* request would 500. Generate one with `openssl rand -hex 32`."
    );
  }
  app.listen(port, () => {
    console.log(`PWM API listening on http://localhost:${port}`);
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

process.on("SIGTERM", () => {
  void pool?.end();
});
