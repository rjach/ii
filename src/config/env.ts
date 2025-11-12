import dotenv from "dotenv";
import { z } from "zod";

dotenv.config();

const envSchema = z
  .object({
    NODE_ENV: z.string().optional(),
    PORT: z.coerce.number().int().positive().default(3000),
    OPENROUTER_API_KEY: z.string().optional(),
    GOOGLE_CLIENT_ID: z.string().min(1, "GOOGLE_CLIENT_ID is required"),
    GOOGLE_CLIENT_SECRET: z.string().min(1, "GOOGLE_CLIENT_SECRET is required"),
    GOOGLE_REDIRECT_URI: z
      .string()
      .min(1, "GOOGLE_REDIRECT_URI cannot be empty"),
    MONGODB_URI: z.string().min(1, "MONGODB_URI cannot be empty"),
    MONGODB_DB_NAME: z.string().min(1).default("mastra_poc_ii"),
    GMAIL_LABEL: z.string().min(1).default("ii"),
    GOOGLE_PUBSUB_TOPIC: z
      .string()
      .min(1, "GOOGLE_PUBSUB_TOPIC cannot be empty"),
    PUBSUB_VERIFICATION_TOKEN: z.string().optional(),
  })
  .transform((values) => ({
    ...values,
    GOOGLE_SCOPES: [
      "https://www.googleapis.com/auth/userinfo.email",
      "https://www.googleapis.com/auth/userinfo.profile",
      "https://www.googleapis.com/auth/gmail.modify",
    ],
  }));

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  console.error("❌ Invalid environment configuration:");
  for (const issue of parsed.error.issues) {
    console.error(`  • ${issue.path.join(".")}: ${issue.message}`);
  }
  throw new Error("Failed to parse environment variables");
}

const env = parsed.data;

export type Env = typeof env;

export default env;
