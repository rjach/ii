import dotenv from "dotenv";
import type { Request, Response } from "express";
import express from "express";
import { processLogisticsEmail } from "./mastra/agents/logistics-agent.js";

// Load environment variables
dotenv.config();

const app = express();
const PORT = process.env.PORT || 3000;

// Middleware
app.use(express.json());

// Interface for the request body
interface EmailRequest {
  emailSubject: string;
  emailBody: string;
}

// Routes
app.get("/", (req: Request, res: Response) => {
  res.send("Mastra Inbox Intellect POC - 3PL Logistics Email Processor 🚀");
});

// Main endpoint for processing logistics emails
app.post("/hit-mastra", async (req: Request, res: Response) => {
  try {
    const { emailSubject, emailBody }: EmailRequest = req.body;

    // Validate required fields
    if (!emailSubject || !emailBody) {
      return res.status(400).json({
        error: "Missing required fields",
        message: "Both emailSubject and emailBody are required",
      });
    }

    // Validate field types
    if (typeof emailSubject !== "string" || typeof emailBody !== "string") {
      return res.status(400).json({
        error: "Invalid field types",
        message: "Both emailSubject and emailBody must be strings",
      });
    }

    console.log("Processing email:", {
      subject:
        emailSubject.substring(0, 100) +
        (emailSubject.length > 100 ? "..." : ""),
      bodyLength: emailBody.length,
    });

    // Process the email with the AI agent
    const result = await processLogisticsEmail(emailSubject, emailBody);

    // Return the result from the agent (could be tool execution or data extraction)
    res.json(result);
  } catch (error) {
    console.error("Error in /hit-mastra endpoint:", error);

    res.status(500).json({
      error: "Internal server error",
      message: "Failed to process email with AI agent",
    });
  }
});

// Health check endpoint
app.get("/health", (req: Request, res: Response) => {
  res.json({
    status: "healthy",
    timestamp: new Date().toISOString(),
    service: "Email Processor",
  });
});

// Start Server
app.listen(PORT, () => {
  console.log(`🚀 Server is running at http://localhost:${PORT}`);
  console.log(`📧 POST /hit-mastra - Process logistics emails`);
  console.log(`❤️  GET /health - Health check`);

  // Check if OpenRouter API key is configured
  if (!process.env.OPENROUTER_API_KEY) {
    console.warn(
      "⚠️  WARNING: OPENROUTER_API_KEY not found in environment variables"
    );
    console.warn("   Please set your OpenRouter API key in the .env file");
  }
});
