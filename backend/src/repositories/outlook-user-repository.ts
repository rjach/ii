import {
  type Collection,
  type Document,
  ObjectId,
  type WithId,
} from "mongodb";
import { connectToDatabase } from "../config/db.js";
import env from "../config/env.js";
import type { StoredTokens } from "./user-repository.js";

export interface OutlookUserDocument extends Document {
  _id?: ObjectId;
  outlookId: string;
  email: string;
  displayName?: string;
  tokens: StoredTokens;
  folderName: string;
  folderId?: string;
  subscriptionId?: string;
  subscriptionExpiration?: Date;
  lastNotificationReceivedAt?: Date;
  lastSyncedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

export interface UpsertOutlookUserInput {
  outlookId: string;
  email: string;
  displayName?: string | null;
  tokens: StoredTokens;
  folderName?: string;
}

export interface UpdateOutlookSubscriptionInput {
  outlookId: string;
  subscriptionId: string;
  expiration: Date;
}

let indexesReady = false;

async function getOutlookUsersCollection(): Promise<
  Collection<OutlookUserDocument>
> {
  const db = await connectToDatabase();
  await ensureIndexes(db);
  return db.collection<OutlookUserDocument>("outlookUsers");
}

async function ensureIndexes(
  db: Awaited<ReturnType<typeof connectToDatabase>>
): Promise<void> {
  if (indexesReady) {
    return;
  }

  await Promise.all([
    db
      .collection<OutlookUserDocument>("outlookUsers")
      .createIndex(
        { outlookId: 1 },
        { unique: true, name: "outlook_users_outlook_id_unique" }
      ),
    db
      .collection<OutlookUserDocument>("outlookUsers")
      .createIndex(
        { email: 1 },
        { unique: true, name: "outlook_users_email_unique" }
      ),
    db
      .collection<OutlookUserDocument>("outlookUsers")
      .createIndex(
        { subscriptionId: 1 },
        { unique: true, sparse: true, name: "outlook_users_subscription_unique" }
      ),
  ]);

  indexesReady = true;
}

export async function upsertOutlookUser(
  input: UpsertOutlookUserInput
): Promise<WithId<OutlookUserDocument>> {
  const collection = await getOutlookUsersCollection();
  const now = new Date();

  const folderName = input.folderName ?? env.OUTLOOK_MAIL_FOLDER;

  const result = await collection.findOneAndUpdate(
    { outlookId: input.outlookId },
    {
      $set: {
        email: input.email,
        displayName: input.displayName ?? undefined,
        folderName,
        tokens: sanitizeTokens(input.tokens),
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

  if (!result) {
    throw new Error("Failed to upsert Outlook user");
  }

  return result;
}

export async function updateOutlookTokens(
  outlookId: string,
  tokens: StoredTokens
): Promise<void> {
  const collection = await getOutlookUsersCollection();
  await collection.updateOne(
    { outlookId },
    {
      $set: {
        tokens: sanitizeTokens(tokens),
        updatedAt: new Date(),
      },
    }
  );
}

export async function updateOutlookFolderInfo(options: {
  outlookId: string;
  folderId: string;
}): Promise<void> {
  const collection = await getOutlookUsersCollection();
  await collection.updateOne(
    { outlookId: options.outlookId },
    {
      $set: {
        folderId: options.folderId,
        updatedAt: new Date(),
      },
    }
  );
}

export async function updateOutlookSubscriptionInfo(
  input: UpdateOutlookSubscriptionInput
): Promise<void> {
  const collection = await getOutlookUsersCollection();
  await collection.updateOne(
    { outlookId: input.outlookId },
    {
      $set: {
        subscriptionId: input.subscriptionId,
        subscriptionExpiration: input.expiration,
        updatedAt: new Date(),
      },
    }
  );
}

export async function clearOutlookSubscription(
  outlookId: string
): Promise<void> {
  const collection = await getOutlookUsersCollection();
  await collection.updateOne(
    { outlookId },
    {
      $unset: {
        subscriptionId: "",
        subscriptionExpiration: "",
      },
      $set: {
        updatedAt: new Date(),
      },
    }
  );
}

export async function markOutlookNotificationReceipt(
  outlookId: string
): Promise<void> {
  const collection = await getOutlookUsersCollection();
  await collection.updateOne(
    { outlookId },
    {
      $set: {
        lastNotificationReceivedAt: new Date(),
        updatedAt: new Date(),
      },
    }
  );
}

export async function updateOutlookSyncTimestamp(
  outlookId: string
): Promise<void> {
  const collection = await getOutlookUsersCollection();
  await collection.updateOne(
    { outlookId },
    {
      $set: {
        lastSyncedAt: new Date(),
        updatedAt: new Date(),
      },
    }
  );
}

export async function getAllOutlookUsers(): Promise<
  WithId<OutlookUserDocument>[]
> {
  const collection = await getOutlookUsersCollection();
  return collection.find({}).toArray();
}

export async function getOutlookUserByOutlookId(
  outlookId: string
): Promise<WithId<OutlookUserDocument> | null> {
  const collection = await getOutlookUsersCollection();
  return collection.findOne({ outlookId });
}

export async function getOutlookUserByEmail(
  email: string
): Promise<WithId<OutlookUserDocument> | null> {
  const collection = await getOutlookUsersCollection();
  return collection.findOne({ email });
}

export async function getOutlookUserBySubscriptionId(
  subscriptionId: string
): Promise<WithId<OutlookUserDocument> | null> {
  const collection = await getOutlookUsersCollection();
  return collection.findOne({ subscriptionId });
}

function sanitizeTokens(tokens: StoredTokens): StoredTokens {
  return Object.fromEntries(
    Object.entries(tokens).filter(
      ([, value]) => value !== undefined && value !== ""
    )
  ) as StoredTokens;
}
