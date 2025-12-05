import cors from "cors";
import type { Request, Response } from "express";
import express from "express";
import path from "path";
import { fileURLToPath } from "url";
import { connectToDatabase } from "./config/db.js";
import env from "./config/env.js";
import { processLogisticsEmail } from "./mastra/agents/logistics-agent.js";
import {
  getAllLoads,
  getAllPODs,
  getAllStatusUpdates,
  getDashboardStats,
  getLoadByLoadId,
} from "./repositories/load-repository.js";
import { upsertOutlookUser } from "./repositories/outlook-user-repository.js";
import { getAllUsers, upsertUser } from "./repositories/user-repository.js";
import {
  handlePubSubNotification,
  initializeWatchers,
  primeUserMailbox,
  registerWatchForUser,
} from "./services/gmail-watcher.js";
import {
  exchangeCodeForTokens,
  generateAuthUrl,
} from "./services/google-auth-service.js";
import {
  exchangeOutlookCodeForTokens,
  generateOutlookAuthUrl,
  isOutlookConfigured,
} from "./services/outlook-auth-service.js";
import {
  handleOutlookNotification,
  initializeOutlookWatchers,
  primeOutlookMailbox,
  registerOutlookSubscription,
} from "./services/outlook-watcher.js";
import {
  createState,
  validateAndConsumeState,
} from "./services/state-manager.js";

const app = express();
const PORT = env.PORT;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STATIC_DIR = path.resolve(__dirname, "./public");

interface EmailRequest {
  emailSubject: string;
  emailBody: string;
}

// API Hit logger middleware
app.use((req: Request, res: Response, next) => {
  const { method, originalUrl } = req;
  // It's often helpful to log some method, path, and optionally some identifying data
  // Consider logging body only for non-GET
  if (method === "GET" || method === "HEAD") {
    console.log(`[API HIT] ${method} ${originalUrl}`);
  } else {
    // Redact password or sensitive fields in any real deployment
    let bodyString = "";
    try {
      bodyString = JSON.stringify(req.body);
    } catch {
      bodyString = "(failed to stringify req.body)";
    }
    console.log(`[API HIT] ${method} ${originalUrl} | body: ${bodyString}`);
  }
  next();
});

app.use(
  cors({
    origin: process.env.FRONTEND_URL || "http://localhost:5173",
    credentials: true,
  })
);
app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: true }));
app.use(express.static(STATIC_DIR));

app.get("/", (req: Request, res: Response) => {
  res.send(`
    <div style="font-family:sans-serif;max-width:520px;margin:40px auto;padding:24px;border-radius:12px;box-shadow:0 2px 12px #eee;text-align:center">
      <h2>Mastra Inbox Intellect POC</h2>
      <p>Logistics Email Processor 🚀</p>
      <div style="display:flex;flex-direction:column;gap:12px;margin-top:18px">
        <a href="/auth" style="display:inline-block;padding:10px 22px;background:#2f6cff;color:white;text-decoration:none;border-radius:6px;font-weight:bold;">Sign in options</a>
        <a href="/oauth/google" style="display:inline-block;padding:10px 22px;background:#ea4335;color:white;text-decoration:none;border-radius:6px;font-weight:bold;">Link Gmail</a>
        <a href="/oauth/outlook" style="display:inline-block;padding:10px 22px;background:#0078d4;color:white;text-decoration:none;border-radius:6px;font-weight:bold;">Link Outlook</a>
      </div>
    </div>
  `);
});

app.get("/health", (req: Request, res: Response) => {
  res.json({
    status: "healthy",
    timestamp: new Date().toISOString(),
    service: "Email Processor",
  });
});

app.get("/auth", (_req: Request, res: Response) => {
  res.sendFile(path.resolve(STATIC_DIR, "auth.html"));
});

app.get("/oauth/google", (req: Request, res: Response) => {
  const state = createState();
  const authUrl = generateAuthUrl(state);
  res.redirect(authUrl);
});

app.get("/oauth/outlook", (req: Request, res: Response) => {
  if (!isOutlookConfigured()) {
    return res
      .status(503)
      .send(
        "Outlook integration is not configured. Please review OUTLOOK.md for setup steps."
      );
  }

  const state = createState();
  const authUrl = generateOutlookAuthUrl(state);
  res.redirect(authUrl);
});

app.get("/oauth/callback", async (req: Request, res: Response) => {
  const { code, state } = req.query;

  const redirectWithError = (reason: string) =>
    res.redirect(
      `/auth-error.html?reason=${encodeURIComponent(reason.slice(0, 500))}`
    );

  if (typeof code !== "string" || typeof state !== "string") {
    return redirectWithError("Missing authorization code or state parameter.");
  }

  if (!validateAndConsumeState(state)) {
    return redirectWithError("State token mismatch or expired. Please retry.");
  }

  try {
    const { tokens, profile } = await exchangeCodeForTokens(code);

    const userRecord = await upsertUser({
      googleId: profile.id,
      email: profile.email,
      displayName: profile.name ?? undefined,
      tokens,
    });

    await primeUserMailbox(userRecord);
    await registerWatchForUser(userRecord);

    res.sendFile(path.resolve(STATIC_DIR, "auth-success.html"));
  } catch (error) {
    console.dir(error, { depth: null, colors: true });
    const reason =
      error instanceof Error
        ? error.message
        : "Unexpected authentication error";
    redirectWithError(reason);
  }
});

app.get(
  "/oauth/outlook/callback",
  async (req: Request, res: Response): Promise<Response | void> => {
    const { code, state } = req.query;

    const redirectWithError = (reason: string) =>
      res.redirect(
        `/auth-error.html?reason=${encodeURIComponent(reason.slice(0, 500))}`
      );

    if (typeof code !== "string" || typeof state !== "string") {
      return redirectWithError(
        "Missing authorization code or state parameter for Outlook."
      );
    }

    if (!validateAndConsumeState(state)) {
      return redirectWithError(
        "State token mismatch or expired. Please retry your Outlook login."
      );
    }

    if (!isOutlookConfigured()) {
      return redirectWithError(
        "Outlook integration is not configured on the server."
      );
    }

    try {
      const { tokens, profile } = await exchangeOutlookCodeForTokens(code);

      const userRecord = await upsertOutlookUser({
        outlookId: profile.id,
        email: profile.email,
        displayName: profile.displayName ?? undefined,
        tokens,
      });

      await primeOutlookMailbox(userRecord);
      await registerOutlookSubscription(userRecord);

      res.sendFile(path.resolve(STATIC_DIR, "auth-success-outlook.html"));
    } catch (error) {
      console.dir(error, { depth: null, colors: true });
      const reason =
        error instanceof Error
          ? error.message
          : "Unexpected Outlook authentication error";
      redirectWithError(reason);
    }
  }
);

app.post("/webhooks/gmail", async (req: Request, res: Response) => {
  console.log("\n=== Gmail Webhook Received ===");
  console.log("Headers:", JSON.stringify(req.headers, null, 2));
  console.log("Query params:", JSON.stringify(req.query, null, 2));
  console.log("Raw body type:", typeof req.body);
  console.dir(req.body, { depth: null, colors: true });
  console.log("=============================\n");

  if (env.PUBSUB_VERIFICATION_TOKEN) {
    const tokenParam = req.query.token;
    const token =
      typeof tokenParam === "string"
        ? tokenParam
        : Array.isArray(tokenParam)
        ? tokenParam[0]
        : undefined;

    if (token !== env.PUBSUB_VERIFICATION_TOKEN) {
      console.error("[Webhook] Token verification failed");
      return res.status(403).send("Forbidden");
    }
  }

  try {
    await handlePubSubNotification(req.body);
    res.status(204).send();
  } catch (error) {
    console.error("[Webhook] Failed to handle Gmail notification:", error);
    console.dir(error, { depth: null, colors: true });
    res.status(500).send("Failed to process notification");
  }
});

app.post("/webhooks/outlook", async (req: Request, res: Response) => {
  if (typeof req.query.validationToken === "string") {
    const validationToken = req.query.validationToken;
    console.log("[OutlookWebhook] Validation challenge received");
    res.set("Content-Type", "text/plain");
    return res.status(200).send(validationToken);
  }

  console.log("\n=== Outlook Webhook Received ===");
  console.log("Headers:", JSON.stringify(req.headers, null, 2));
  console.log("Payload:", JSON.stringify(req.body, null, 2));
  console.log("=============================\n");

  try {
    await handleOutlookNotification(req.body);
    res.status(202).send();
  } catch (error) {
    console.error("[Webhook] Failed to handle Outlook notification:", error);
    console.dir(error, { depth: null, colors: true });
    res.status(500).send("Failed to process Outlook notification");
  }
});

app.post("/hit-mastra", async (req: Request, res: Response) => {
  try {
    const { emailSubject, emailBody }: EmailRequest = req.body;

    if (!emailSubject || !emailBody) {
      return res.status(400).json({
        error: "Missing required fields",
        message: "Both emailSubject and emailBody are required",
      });
    }

    if (typeof emailSubject !== "string" || typeof emailBody !== "string") {
      return res.status(400).json({
        error: "Invalid field types",
        message: "Both emailSubject and emailBody must be strings",
      });
    }

    const result = await processLogisticsEmail(emailSubject, emailBody);
    res.json(result);
  } catch (error) {
    console.error("Error in /hit-mastra endpoint:", error);

    res.status(500).json({
      error: "Internal server error",
      message: "Failed to process email with AI agent",
    });
  }
});

// Dashboard API endpoints
app.get("/api/dashboard/stats", async (req: Request, res: Response) => {
  try {
    const stats = await getDashboardStats();
    res.json(stats);
  } catch (error) {
    console.error("Error fetching dashboard stats:", error);
    res.status(500).json({
      error: "Internal server error",
      message: "Failed to fetch dashboard statistics",
    });
  }
});

app.get("/api/loads", async (req: Request, res: Response) => {
  try {
    const limit = parseInt(req.query.limit as string) || 50;
    const skip = parseInt(req.query.skip as string) || 0;
    const status = req.query.status as string | undefined;

    const loads = await getAllLoads({ limit, skip, status });
    res.json(loads);
  } catch (error) {
    console.error("Error fetching loads:", error);
    res.status(500).json({
      error: "Internal server error",
      message: "Failed to fetch loads",
    });
  }
});

app.get("/api/loads/:loadId", async (req: Request, res: Response) => {
  try {
    const { loadId } = req.params;
    const load = await getLoadByLoadId(loadId);

    if (!load) {
      return res.status(404).json({
        error: "Not found",
        message: `Load with ID ${loadId} not found`,
      });
    }

    res.json(load);
  } catch (error) {
    console.error("Error fetching load:", error);
    res.status(500).json({
      error: "Internal server error",
      message: "Failed to fetch load",
    });
  }
});

app.get("/api/status-updates", async (req: Request, res: Response) => {
  try {
    const limit = parseInt(req.query.limit as string) || 50;
    const skip = parseInt(req.query.skip as string) || 0;
    const loadId = req.query.loadId as string | undefined;

    const updates = await getAllStatusUpdates({ limit, skip, loadId });
    res.json(updates);
  } catch (error) {
    console.error("Error fetching status updates:", error);
    res.status(500).json({
      error: "Internal server error",
      message: "Failed to fetch status updates",
    });
  }
});

app.get("/api/pods", async (req: Request, res: Response) => {
  try {
    const limit = parseInt(req.query.limit as string) || 50;
    const skip = parseInt(req.query.skip as string) || 0;
    const loadId = req.query.loadId as string | undefined;

    const pods = await getAllPODs({ limit, skip, loadId });
    res.json(pods);
  } catch (error) {
    console.error("Error fetching PODs:", error);
    res.status(500).json({
      error: "Internal server error",
      message: "Failed to fetch PODs",
    });
  }
});

app.get("/api/processed-emails", async (req: Request, res: Response) => {
  try {
    const limit = parseInt(req.query.limit as string) || 50;
    const skip = parseInt(req.query.skip as string) || 0;

    const db = await connectToDatabase();
    const collection = db.collection("processedEmails");

    const emails = await collection
      .find({})
      .sort({ processedAt: -1 })
      .skip(skip)
      .limit(limit)
      .toArray();

    res.json(emails);
  } catch (error) {
    console.error("Error fetching processed emails:", error);
    res.status(500).json({
      error: "Internal server error",
      message: "Failed to fetch processed emails",
    });
  }
});

app.get("/api/users", async (req: Request, res: Response) => {
  try {
    const users = await getAllUsers();
    // Remove sensitive token information
    const sanitizedUsers = users.map((user) => ({
      _id: user._id,
      email: user.email,
      displayName: user.displayName,
      labelName: user.labelName,
      createdAt: user.createdAt,
      updatedAt: user.updatedAt,
      lastSyncedAt: user.lastSyncedAt,
    }));
    res.json(sanitizedUsers);
  } catch (error) {
    console.error("Error fetching users:", error);
    res.status(500).json({
      error: "Internal server error",
      message: "Failed to fetch users",
    });
  }
});

async function bootstrap(): Promise<void> {
  try {
    await connectToDatabase();
    await initializeWatchers();
    await initializeOutlookWatchers();

    app.listen(PORT, () => {
      console.log(`🚀 Server is running at http://localhost:${PORT}`);
      console.log(`📧 POST /hit-mastra - Process logistics emails`);
      console.log(`🪝 POST /webhooks/gmail - Gmail Pub/Sub webhook handler`);
      console.log(`🪝 POST /webhooks/outlook - Outlook webhook handler`);
      console.log(`🔐 Visit http://localhost:${PORT}/auth to link Gmail`);
      if (isOutlookConfigured()) {
        console.log(
          `🔐 Visit http://localhost:${PORT}/oauth/outlook to link Outlook`
        );
      } else {
        console.warn(
          "⚠️  WARNING: Outlook integration is not configured. See OUTLOOK.md for setup instructions."
        );
      }

      if (!env.OPENROUTER_API_KEY) {
        console.warn(
          "⚠️  WARNING: OPENROUTER_API_KEY not found in environment variables"
        );
      }
    });
  } catch (error) {
    console.error("❌ Failed to start server:", error);
    process.exit(1);
  }
}

void bootstrap();
