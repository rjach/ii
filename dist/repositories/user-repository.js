import { connectToDatabase } from "../config/db.js";
import env from "../config/env.js";
let indexesReady = false;
async function getUsersCollection() {
    const db = await connectToDatabase();
    await ensureIndexes(db);
    return db.collection("users");
}
async function getProcessedEmailsCollection() {
    const db = await connectToDatabase();
    await ensureIndexes(db);
    return db.collection("processedEmails");
}
async function ensureIndexes(db) {
    if (indexesReady) {
        return;
    }
    await Promise.all([
        db
            .collection("users")
            .createIndex({ googleId: 1 }, { unique: true, name: "users_google_id_unique" }),
        db
            .collection("users")
            .createIndex({ email: 1 }, { unique: true, name: "users_email_unique" }),
        db
            .collection("processedEmails")
            .createIndex({ userId: 1, messageId: 1 }, { unique: true, name: "processed_emails_user_message_unique" }),
    ]);
    indexesReady = true;
}
export async function upsertUser(input) {
    const collection = await getUsersCollection();
    const now = new Date();
    const labelName = input.labelName ?? env.GMAIL_LABEL;
    const user = await collection.findOneAndUpdate({ googleId: input.googleId }, {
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
    }, {
        upsert: true,
        returnDocument: "after",
    });
    if (!user) {
        throw new Error("Failed to upsert user");
    }
    return user;
}
export async function updateUserLabelInfo(googleId, labelId) {
    const collection = await getUsersCollection();
    await collection.updateOne({ googleId }, {
        $set: {
            labelId,
            updatedAt: new Date(),
        },
    });
}
export async function updateUserTokens(googleId, tokens) {
    const collection = await getUsersCollection();
    await collection.updateOne({ googleId }, {
        $set: {
            tokens: sanitizeTokens(tokens),
            updatedAt: new Date(),
        },
    });
}
export async function getAllUsers() {
    const collection = await getUsersCollection();
    return collection.find({}).toArray();
}
export async function getUserByGoogleId(googleId) {
    const collection = await getUsersCollection();
    return collection.findOne({ googleId });
}
export async function getUserByEmail(email) {
    const collection = await getUsersCollection();
    return collection.findOne({ email });
}
export async function updateUserWatchState(options) {
    const collection = await getUsersCollection();
    const update = {
        updatedAt: new Date(),
    };
    if (options.historyId) {
        update.historyId = options.historyId;
    }
    if (options.watchExpiration !== undefined) {
        update.watchExpiration = options.watchExpiration ?? undefined;
    }
    await collection.updateOne({ googleId: options.googleId }, {
        $set: update,
    });
}
export async function recordProcessedEmail(input) {
    const collection = await getProcessedEmailsCollection();
    await collection.updateOne({ userId: input.userId, messageId: input.messageId }, {
        $setOnInsert: {
            processedAt: new Date(),
        },
        $set: {
            subject: input.subject,
            snippet: input.snippet,
            agentResult: input.agentResult,
        },
    }, {
        upsert: true,
    });
}
export async function isEmailAlreadyProcessed(userId, messageId) {
    const collection = await getProcessedEmailsCollection();
    const existing = await collection.findOne({
        userId,
        messageId,
    });
    return Boolean(existing);
}
export async function primeProcessedEmails(userId, messageIds) {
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
export async function updateUserSyncTimestamp(googleId) {
    const collection = await getUsersCollection();
    await collection.updateOne({ googleId }, {
        $set: {
            lastSyncedAt: new Date(),
            updatedAt: new Date(),
        },
    });
}
function sanitizeTokens(tokens) {
    // Remove undefined properties to avoid Mongo storing them
    return Object.fromEntries(Object.entries(tokens).filter(([, value]) => value !== undefined && value !== ""));
}
