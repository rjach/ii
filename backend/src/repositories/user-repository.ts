import { type Collection, type Document, ObjectId, type WithId } from "mongodb";
import { connectToDatabase } from "../config/db.js";
import env from "../config/env.js";

export interface StoredTokens {
  access_token?: string | null;
  refresh_token?: string | null;
  scope?: string;
  token_type?: string;
  expiry_date?: number | null;
  id_token?: string | null;
}

export interface UserDocument extends Document {
  _id?: ObjectId;
  googleId: string;
  email: string;
  displayName?: string;
  tokens: StoredTokens;
  labelName: string;
  labelId?: string;
  historyId?: string;
  watchExpiration?: Date;
  createdAt: Date;
  updatedAt: Date;
  lastSyncedAt?: Date;
}

export interface ProcessedEmailDocument extends Document {
  _id?: ObjectId;
  userId: ObjectId;
  messageId: string;
  subject?: string;
  snippet?: string;
  processedAt: Date;
  agentResult?: unknown;
}

export interface UpsertUserInput {
  googleId: string;
  email: string;
  displayName?: string | null;
  tokens: StoredTokens;
  labelName?: string;
}

export interface RecordProcessedEmailInput {
  userId: ObjectId;
  messageId: string;
  subject?: string;
  snippet?: string;
  agentResult?: unknown;
}

let indexesReady = false;

async function getUsersCollection(): Promise<Collection<UserDocument>> {
  const db = await connectToDatabase();
  await ensureIndexes(db);
  return db.collection<UserDocument>("users");
}

async function getProcessedEmailsCollection(): Promise<
  Collection<ProcessedEmailDocument>
> {
  const db = await connectToDatabase();
  await ensureIndexes(db);
  return db.collection<ProcessedEmailDocument>("processedEmails");
}

async function ensureIndexes(
  db: Awaited<ReturnType<typeof connectToDatabase>>
) {
  if (indexesReady) {
    return;
  }

  await Promise.all([
    db
      .collection<UserDocument>("users")
      .createIndex(
        { googleId: 1 },
        { unique: true, name: "users_google_id_unique" }
      ),
    db
      .collection<UserDocument>("users")
      .createIndex({ email: 1 }, { unique: true, name: "users_email_unique" }),
    db
      .collection<ProcessedEmailDocument>("processedEmails")
      .createIndex(
        { userId: 1, messageId: 1 },
        { unique: true, name: "processed_emails_user_message_unique" }
      ),
  ]);

  indexesReady = true;
}

export async function upsertUser(
  input: UpsertUserInput
): Promise<WithId<UserDocument>> {
  const collection = await getUsersCollection();
  const now = new Date();

  const labelName = input.labelName ?? env.GMAIL_LABEL;

  const user = await collection.findOneAndUpdate(
    { googleId: input.googleId },
    {
      $set: {
        email: input.email,
        displayName: input.displayName ?? undefined,
        tokens: sanitizeTokens(input.tokens),
        labelName,
        updatedAt: now,
      },
      $setOnInsert: {
        createdAt: now,
      },
    },
    {
      upsert: true,
      returnDocument: "after",
    }
  );

  if (!user) {
    throw new Error("Failed to upsert user");
  }

  return user;
}

export async function updateUserLabelInfo(
  googleId: string,
  labelId: string
): Promise<void> {
  const collection = await getUsersCollection();
  await collection.updateOne(
    { googleId },
    {
      $set: {
        labelId,
        updatedAt: new Date(),
      },
    }
  );
}

export async function updateUserTokens(
  googleId: string,
  tokens: StoredTokens
): Promise<void> {
  const collection = await getUsersCollection();
  await collection.updateOne(
    { googleId },
    {
      $set: {
        tokens: sanitizeTokens(tokens),
        updatedAt: new Date(),
      },
    }
  );
}

export async function getAllUsers(): Promise<WithId<UserDocument>[]> {
  const collection = await getUsersCollection();
  return collection.find({}).toArray();
}

export async function getUserByGoogleId(
  googleId: string
): Promise<WithId<UserDocument> | null> {
  const collection = await getUsersCollection();
  return collection.findOne({ googleId });
}

export async function getUserByEmail(
  email: string
): Promise<WithId<UserDocument> | null> {
  const collection = await getUsersCollection();
  return collection.findOne({ email });
}

export async function updateUserWatchState(options: {
  googleId: string;
  historyId?: string;
  watchExpiration?: Date | null;
}): Promise<void> {
  const collection = await getUsersCollection();
  const update: Partial<UserDocument> = {
    updatedAt: new Date(),
  };

  if (options.historyId) {
    update.historyId = options.historyId;
  }

  if (options.watchExpiration !== undefined) {
    update.watchExpiration = options.watchExpiration ?? undefined;
  }

  await collection.updateOne(
    { googleId: options.googleId },
    {
      $set: update,
    }
  );
}

export async function recordProcessedEmail(
  input: RecordProcessedEmailInput
): Promise<void> {
  const collection = await getProcessedEmailsCollection();

  await collection.updateOne(
    { userId: input.userId, messageId: input.messageId },
    {
      $setOnInsert: {
        processedAt: new Date(),
      },
      $set: {
        subject: input.subject,
        snippet: input.snippet,
        agentResult: input.agentResult,
      },
    },
    {
      upsert: true,
    }
  );
}

export async function isEmailAlreadyProcessed(
  userId: ObjectId,
  messageId: string
): Promise<boolean> {
  const collection = await getProcessedEmailsCollection();
  const existing = await collection.findOne({
    userId,
    messageId,
  });
  return Boolean(existing);
}

export async function primeProcessedEmails(
  userId: ObjectId,
  messageIds: string[]
): Promise<void> {
  if (!messageIds.length) {
    return;
  }

  const collection = await getProcessedEmailsCollection();
  const operations = messageIds.map((messageId) => ({
    updateOne: {
      filter: { userId, messageId },
      update: {
        $setOnInsert: {
          processedAt: new Date(),
        },
      },
      upsert: true,
    },
  }));

  await collection.bulkWrite(operations, { ordered: false });
}

export async function updateUserSyncTimestamp(googleId: string): Promise<void> {
  const collection = await getUsersCollection();
  await collection.updateOne(
    { googleId },
    {
      $set: {
        lastSyncedAt: new Date(),
        updatedAt: new Date(),
      },
    }
  );
}

function sanitizeTokens(tokens: StoredTokens): StoredTokens {
  // Remove undefined properties to avoid Mongo storing them
  return Object.fromEntries(
    Object.entries(tokens).filter(
      ([, value]) => value !== undefined && value !== ""
    )
  ) as StoredTokens;
}
