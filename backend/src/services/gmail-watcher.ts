import type { gmail_v1 } from "googleapis";
import type { WithId } from "mongodb";
import env from "../config/env.js";
import { processLogisticsEmail } from "../mastra/agents/logistics-agent.js";
import {
  getAllUsers,
  getUserByEmail,
  getUserByGoogleId,
  isEmailAlreadyProcessed,
  primeProcessedEmails,
  recordProcessedEmail,
  updateUserLabelInfo,
  updateUserSyncTimestamp,
  updateUserTokens,
  updateUserWatchState,
  type UserDocument,
} from "../repositories/user-repository.js";
import { createGmailClient } from "./google-auth-service.js";

type GmailMessage = gmail_v1.Schema$Message;

export interface PubSubPushBody {
  message?: {
    attributes?: Record<string, string>;
    data?: string;
    messageId?: string;
    publishTime?: string;
  };
  subscription?: string;
}

interface GmailPushData {
  emailAddress?: string;
  historyId?: string;
}

const WATCH_REFRESH_PADDING_MS = 5 * 60 * 1000; // refresh 5 minutes before expiration
const refreshTimers = new Map<string, NodeJS.Timeout>();
const processingMap = new Map<string, Promise<void>>();

export async function initializeWatchers(): Promise<void> {
  const users = await getAllUsers();
  for (const user of users) {
    await registerWatchForUser(user).catch((error) =>
      console.error(
        `[GmailWatcher] Failed to register watch for ${user.email}:`,
        error
      )
    );
  }
}

export async function registerWatchForUser(
  user: WithId<UserDocument>
): Promise<void> {
  clearRefreshTimer(user.googleId);

  if (!user.tokens) {
    throw new Error(`User ${user.googleId} does not have stored OAuth tokens`);
  }

  const gmail = createGmailClient(user.tokens, (tokens) => {
    updateUserTokens(user.googleId, tokens).catch((error) =>
      console.error(
        `[GmailWatcher] Failed to persist refreshed tokens for ${user.googleId}:`,
        error
      )
    );
  });

  const labelId = await ensureLabel(gmail, user);
  if (!labelId) {
    throw new Error(`Unable to locate or create label "${user.labelName}"`);
  }

  try {
    const watchResponse = await gmail.users.watch({
      userId: "me",
      requestBody: {
        topicName: env.GOOGLE_PUBSUB_TOPIC,
        labelIds: [labelId],
        labelFilterAction: "include",
      },
    });

    const historyId = watchResponse.data.historyId ?? undefined;
    const expiration =
      watchResponse.data.expiration !== undefined
        ? new Date(Number(watchResponse.data.expiration))
        : undefined;

    await updateUserWatchState({
      googleId: user.googleId,
      historyId,
      watchExpiration: expiration ?? null,
    });

    scheduleRefresh(user.googleId, expiration);

    console.log(
      `[GmailWatcher] Watch registered for ${user.email}. ` +
        `HistoryId=${historyId ?? "n/a"} Expiration=${
          expiration?.toISOString() ?? "n/a"
        }`
    );
  } catch (error: unknown) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      (error as { code?: number }).code === 403
    ) {
      const errorMessage =
        typeof error === "object" && error !== null && "message" in error
          ? String((error as { message?: string }).message)
          : "Forbidden";

      if (
        errorMessage.includes("PubSub") ||
        errorMessage.includes("not authorized")
      ) {
        throw new Error(
          `Failed to register Gmail watch: Gmail service account lacks permission to publish to Pub/Sub topic "${env.GOOGLE_PUBSUB_TOPIC}". ` +
            `Grant the Gmail service account (service-{project-number}@gcp-sa-gmail.iam.gserviceaccount.com) ` +
            `the "Pub/Sub Publisher" role (roles/pubsub.publisher) on the topic. ` +
            `See README.md for detailed setup instructions.`
        );
      }
    }
    throw error;
  }
}

export async function primeUserMailbox(
  user: WithId<UserDocument>,
  options: { maxMessages?: number } = {}
): Promise<void> {
  if (!user.tokens) {
    throw new Error(`User ${user.googleId} does not have stored OAuth tokens`);
  }

  const gmail = createGmailClient(user.tokens, (tokens) => {
    updateUserTokens(user.googleId, tokens).catch((error) =>
      console.error(
        `[GmailWatcher] Failed to persist refreshed tokens for ${user.googleId}:`,
        error
      )
    );
  });

  const labelId = await ensureLabel(gmail, user);
  if (!labelId || !user._id) {
    return;
  }

  const messages = await listMessages(
    gmail,
    labelId,
    options.maxMessages ?? 50
  );
  const messageIds =
    messages?.map((message) => message.id).filter(Boolean) ?? [];

  if (messageIds.length) {
    await primeProcessedEmails(user._id, messageIds as string[]);
  }

  const profile = await gmail.users.getProfile({ userId: "me" });
  const historyId = profile.data.historyId
    ? String(profile.data.historyId)
    : undefined;

  await updateUserWatchState({
    googleId: user.googleId,
    historyId,
  });

  await updateUserSyncTimestamp(user.googleId);
}

export async function handlePubSubNotification(
  body: PubSubPushBody
): Promise<void> {
  console.log("\n=== Processing PubSub Notification ===");
  console.dir(body, { depth: null, colors: true });

  const pushData = decodePushData(body?.message?.data);
  console.log("Decoded push data:", pushData);

  if (!pushData?.emailAddress || !pushData.historyId) {
    console.warn(
      "[GmailWatcher] Missing emailAddress or historyId in push data",
      pushData
    );
    return;
  }

  const user = await getUserByEmail(pushData.emailAddress);
  if (!user) {
    console.warn(
      `[GmailWatcher] Received notification for unknown email ${pushData.emailAddress}`
    );
    return;
  }

  console.log(
    `[GmailWatcher] Processing notification for ${user.email} with historyId ${pushData.historyId}`
  );

  const historyId = pushData.historyId;

  const existing = processingMap.get(user.googleId) ?? Promise.resolve();
  const nextProcess = existing
    .catch(() => undefined)
    .then(() => processHistoryForUser(user, historyId))
    .catch((error) => {
      console.error(
        `[GmailWatcher] Failed to process history for ${user.email}:`,
        error
      );
      console.dir(error, { depth: null, colors: true });
      throw error;
    });

  processingMap.set(user.googleId, nextProcess);
  await nextProcess.finally(() => {
    const current = processingMap.get(user.googleId);
    if (current === nextProcess) {
      processingMap.delete(user.googleId);
    }
  });
}

function decodePushData(data?: string | null): GmailPushData | undefined {
  if (!data) {
    return undefined;
  }

  try {
    const decoded = Buffer.from(data, "base64").toString("utf-8");
    return JSON.parse(decoded) as GmailPushData;
  } catch (error) {
    console.error("[GmailWatcher] Failed to decode push message:", error);
    return undefined;
  }
}

async function processHistoryForUser(
  user: WithId<UserDocument>,
  notificationHistoryId: string
): Promise<void> {
  console.log(
    `[GmailWatcher] Starting history processing for ${user.email} from historyId ${user.historyId} to ${notificationHistoryId}`
  );

  if (!user.tokens) {
    console.warn(
      `[GmailWatcher] Skipping history processing for ${user.email} - missing tokens`
    );
    return;
  }

  const gmail = createGmailClient(user.tokens, (tokens) => {
    updateUserTokens(user.googleId, tokens).catch((error) =>
      console.error(
        `[GmailWatcher] Failed to persist refreshed tokens for ${user.googleId}:`,
        error
      )
    );
  });

  const labelId = await ensureLabel(gmail, user);
  if (!labelId || !user._id) {
    console.warn(
      `[GmailWatcher] No labelId found for ${user.email}, label: ${user.labelName}`
    );
    return;
  }

  console.log(
    `[GmailWatcher] Using labelId ${labelId} (${user.labelName}) for ${user.email}`
  );

  if (!user.historyId) {
    console.log(
      `[GmailWatcher] No previous historyId for ${user.email}, setting to ${notificationHistoryId}`
    );
    await updateUserWatchState({
      googleId: user.googleId,
      historyId: notificationHistoryId,
    });
    return;
  }

  try {
    const messageIds = await collectNewMessageIds(
      gmail,
      labelId,
      user.historyId
    );

    console.log(
      `[GmailWatcher] Found ${messageIds.size} messages to process for ${user.email}`
    );

    let processedCount = 0;
    let skippedCount = 0;

    for (const messageId of messageIds) {
      const alreadyProcessed = await isEmailAlreadyProcessed(
        user._id,
        messageId
      );
      if (alreadyProcessed) {
        skippedCount++;
        console.log(
          `[GmailWatcher] Skipping already processed message: ${messageId}`
        );
        continue;
      }

      console.log(
        `[GmailWatcher] Processing new message: ${messageId} for ${user.email}`
      );
      await processSingleMessage(gmail, user, messageId);
      processedCount++;
    }

    console.log(
      `[GmailWatcher] Completed processing for ${user.email}: ${processedCount} processed, ${skippedCount} skipped`
    );

    await updateUserWatchState({
      googleId: user.googleId,
      historyId: notificationHistoryId,
    });
    await updateUserSyncTimestamp(user.googleId);
  } catch (error) {
    console.error(
      `[GmailWatcher] Error processing history for ${user.email}:`,
      error
    );
    console.dir(error, { depth: null, colors: true });

    if (isStaleHistoryError(error)) {
      console.warn(
        `[GmailWatcher] HistoryId stale for ${user.email}. Re-priming mailbox.`
      );

      await primeUserMailbox(user, { maxMessages: 200 });

      const refreshedUser = await getUserByGoogleId(user.googleId);
      if (refreshedUser) {
        await registerWatchForUser(refreshedUser);
      }
    } else {
      throw error;
    }
  }
}

async function collectNewMessageIds(
  gmail: gmail_v1.Gmail,
  labelId: string,
  startHistoryId: string
): Promise<Set<string>> {
  const messageIds = new Set<string>();
  let pageToken: string | undefined;

  do {
    const response = await gmail.users.history.list({
      userId: "me",
      labelId,
      startHistoryId,
      pageToken,
    });

    const history = response.data?.history ?? [];
    console.log(
      `[GmailWatcher] Processing ${history.length} history entries for label ${labelId}`
    );

    for (const entry of history) {
      // Log the full entry structure for debugging
      const labelsAdded = (entry as any).labelsAdded ?? [];
      const labelsRemoved = (entry as any).labelsRemoved ?? [];
      console.log(
        `[GmailWatcher] History entry keys:`,
        Object.keys(entry),
        `| messagesAdded: ${entry.messagesAdded?.length ?? 0}`,
        `| labelsAdded: ${labelsAdded.length}`,
        `| labelsRemoved: ${labelsRemoved.length}`,
        `| messagesDeleted: ${entry.messagesDeleted?.length ?? 0}`
      );

      // Handle messages that were added to the label (new emails)
      const added = entry.messagesAdded ?? [];
      for (const item of added) {
        const messageId = item.message?.id;
        if (!messageId) {
          continue;
        }

        const messageLabelIds = item.message?.labelIds ?? [];
        console.log(
          `[GmailWatcher] Message ${messageId} has labels:`,
          messageLabelIds,
          `| includes target label ${labelId}:`,
          messageLabelIds.includes(labelId)
        );

        if (!messageLabelIds.length || messageLabelIds.includes(labelId)) {
          console.log(`[GmailWatcher] Found new message added: ${messageId}`);
          messageIds.add(messageId);
        }
      }

      // Handle messages that had the label added (moved to label)
      // The labelsAdded field contains messages that had labels added to them
      // Since we're filtering history by labelId, any message in labelsAdded
      // should have had our target label added
      if (labelsAdded.length > 0) {
        console.log(
          `[GmailWatcher] Found ${labelsAdded.length} messages with labels added. Structure:`,
          JSON.stringify(labelsAdded[0], null, 2)
        );
      }

      for (const item of labelsAdded) {
        const messageId = item.message?.id;
        if (!messageId) {
          console.log(
            `[GmailWatcher] Skipping labelsAdded item with no message ID. Item structure:`,
            JSON.stringify(item, null, 2)
          );
          continue;
        }

        // Get the current labels on the message
        const messageLabelIds = item.message?.labelIds ?? [];
        // Get the labels that were added in this history entry (if available)
        const addedLabelIds = item.labelIds ?? [];

        console.log(
          `[GmailWatcher] Label added event for message ${messageId}:`,
          `current labels: [${messageLabelIds.join(", ")}],`,
          `added labels: [${addedLabelIds.join(", ")}]`
        );

        // Since we're filtering history by labelId, any message in labelsAdded
        // should have had our target label added. We verify by checking:
        // 1. The message's current labels include our target label, OR
        // 2. The addedLabelIds include our target label, OR
        // 3. Since we're filtering by labelId, we trust that the message belongs
        const hasTargetLabel =
          messageLabelIds.includes(labelId) || addedLabelIds.includes(labelId);

        if (hasTargetLabel) {
          console.log(
            `[GmailWatcher] Found message moved to label: ${messageId}`
          );
        } else {
          // Even if explicit label check fails, since we're filtering by labelId
          // and the message appears in labelsAdded, we should process it
          console.log(
            `[GmailWatcher] Processing message from labelsAdded (filtered by ${labelId}): ${messageId}`
          );
        }
        messageIds.add(messageId);
      }
    }

    pageToken = response.data?.nextPageToken ?? undefined;
  } while (pageToken);

  console.log(
    `[GmailWatcher] Collected ${messageIds.size} message IDs to process`
  );
  return messageIds;
}

async function processSingleMessage(
  gmail: gmail_v1.Gmail,
  user: WithId<UserDocument>,
  messageId: string
): Promise<void> {
  const message = await gmail.users.messages.get({
    userId: "me",
    id: messageId,
    format: "full",
  });

  const payload = message.data.payload;
  const subject = extractSubject(payload) ?? "(no subject)";
  const body = extractBody(payload) ?? "";
  const snippet = message.data.snippet ?? "";

  if (!body.trim()) {
    return;
  }

  try {
    const agentResult = await processLogisticsEmail(subject, body);

    await recordProcessedEmail({
      userId: user._id!,
      messageId,
      subject,
      snippet,
      agentResult,
    });
  } catch (agentError) {
    console.error(
      `[GmailWatcher] Failed to process message ${messageId} for ${user.email}:`,
      agentError
    );
  }
}

async function ensureLabel(
  gmail: gmail_v1.Gmail,
  user: WithId<UserDocument>
): Promise<string | undefined> {
  if (user.labelId) {
    return user.labelId;
  }

  const labelList = await gmail.users.labels.list({ userId: "me" });
  const labels = labelList.data.labels ?? [];

  const targetLabel = labels.find(
    (label) =>
      normalizeLabelName(label.name) === normalizeLabelName(user.labelName)
  );

  let labelId: string | undefined;

  if (targetLabel?.id) {
    labelId = targetLabel.id;
  } else {
    const created = await gmail.users.labels.create({
      userId: "me",
      requestBody: {
        name: user.labelName,
        labelListVisibility: "labelShow",
        messageListVisibility: "show",
      },
    });
    labelId = created.data.id ?? undefined;
  }

  if (labelId) {
    await updateUserLabelInfo(user.googleId, labelId);
  }

  return labelId;
}

async function listMessages(
  gmail: gmail_v1.Gmail,
  labelId: string,
  maxResults: number
): Promise<GmailMessage[] | undefined> {
  const response = await gmail.users.messages.list({
    userId: "me",
    labelIds: [labelId],
    maxResults,
    q: "newer_than:30d",
  });

  return response.data.messages ?? [];
}

function extractSubject(payload: GmailMessage["payload"]): string | undefined {
  const headers = payload?.headers ?? [];
  const subjectHeader = headers.find(
    (header) => header.name?.toLowerCase() === "subject"
  );
  return subjectHeader?.value ?? undefined;
}

function extractBody(payload: GmailMessage["payload"]): string | undefined {
  if (!payload) {
    return undefined;
  }

  if (payload.mimeType === "text/plain" && payload.body?.data) {
    return decodeMessage(payload.body.data);
  }

  if (payload.mimeType === "text/html" && payload.body?.data) {
    return stripHtml(decodeMessage(payload.body.data));
  }

  if (payload.body?.data) {
    return decodeMessage(payload.body.data);
  }

  if (payload.parts?.length) {
    for (const part of payload.parts) {
      if (part.mimeType === "text/plain" && part.body?.data) {
        return decodeMessage(part.body.data);
      }
    }

    for (const part of payload.parts) {
      if (part.mimeType === "text/html" && part.body?.data) {
        return stripHtml(decodeMessage(part.body.data));
      }

      if (part.parts?.length) {
        const nested = extractBody(part);
        if (nested) {
          return nested;
        }
      }
    }
  }

  return undefined;
}

function decodeMessage(data: string): string {
  const normalized = data.replace(/-/g, "+").replace(/_/g, "/");
  return Buffer.from(normalized, "base64").toString("utf-8");
}

function normalizeLabelName(name?: string | null): string {
  return (name ?? "").trim().toLowerCase();
}

function stripHtml(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<[^>]+>/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function scheduleRefresh(googleId: string, expiration?: Date): void {
  clearRefreshTimer(googleId);

  if (!expiration) {
    return;
  }

  const delay = expiration.getTime() - Date.now() - WATCH_REFRESH_PADDING_MS;

  if (delay <= 0) {
    void refreshWatchImmediately(googleId);
    return;
  }

  const timer = setTimeout(() => {
    refreshTimers.delete(googleId);
    void refreshWatchImmediately(googleId);
  }, delay);

  refreshTimers.set(googleId, timer);
}

function clearRefreshTimer(googleId: string): void {
  const timer = refreshTimers.get(googleId);
  if (timer) {
    clearTimeout(timer);
    refreshTimers.delete(googleId);
  }
}

async function refreshWatchImmediately(googleId: string): Promise<void> {
  const user = await getUserByGoogleId(googleId);
  if (!user) {
    return;
  }

  try {
    await registerWatchForUser(user);
  } catch (error) {
    console.error(
      `[GmailWatcher] Failed to refresh watch for ${user.email}:`,
      error
    );
  }
}

function isStaleHistoryError(error: unknown): boolean {
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    "message" in error
  ) {
    const code = (error as { code?: number }).code;
    const message = String((error as { message?: string }).message ?? "");
    return (
      code === 404 &&
      (message.includes("HistoryId") || message.includes("historyId"))
    );
  }

  return false;
}
