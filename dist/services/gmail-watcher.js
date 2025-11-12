import env from "../config/env.js";
import { processLogisticsEmail } from "../mastra/agents/logistics-agent.js";
import { getAllUsers, getUserByEmail, getUserByGoogleId, isEmailAlreadyProcessed, primeProcessedEmails, recordProcessedEmail, updateUserLabelInfo, updateUserSyncTimestamp, updateUserTokens, updateUserWatchState, } from "../repositories/user-repository.js";
import { createGmailClient } from "./google-auth-service.js";
const WATCH_REFRESH_PADDING_MS = 5 * 60 * 1000; // refresh 5 minutes before expiration
const refreshTimers = new Map();
const processingMap = new Map();
export async function initializeWatchers() {
    const users = await getAllUsers();
    for (const user of users) {
        await registerWatchForUser(user).catch((error) => console.error(`[GmailWatcher] Failed to register watch for ${user.email}:`, error));
    }
}
export async function registerWatchForUser(user) {
    clearRefreshTimer(user.googleId);
    if (!user.tokens) {
        throw new Error(`User ${user.googleId} does not have stored OAuth tokens`);
    }
    const gmail = createGmailClient(user.tokens, (tokens) => {
        updateUserTokens(user.googleId, tokens).catch((error) => console.error(`[GmailWatcher] Failed to persist refreshed tokens for ${user.googleId}:`, error));
    });
    const labelId = await ensureLabel(gmail, user);
    if (!labelId) {
        throw new Error(`Unable to locate or create label "${user.labelName}"`);
    }
    const watchResponse = await gmail.users.watch({
        userId: "me",
        requestBody: {
            topicName: env.GOOGLE_PUBSUB_TOPIC,
            labelIds: [labelId],
            labelFilterAction: "include",
        },
    });
    const historyId = watchResponse.data.historyId ?? undefined;
    const expiration = watchResponse.data.expiration !== undefined
        ? new Date(Number(watchResponse.data.expiration))
        : undefined;
    await updateUserWatchState({
        googleId: user.googleId,
        historyId,
        watchExpiration: expiration ?? null,
    });
    scheduleRefresh(user.googleId, expiration);
    console.log(`[GmailWatcher] Watch registered for ${user.email}. ` +
        `HistoryId=${historyId ?? "n/a"} Expiration=${expiration?.toISOString() ?? "n/a"}`);
}
export async function primeUserMailbox(user, options = {}) {
    if (!user.tokens) {
        throw new Error(`User ${user.googleId} does not have stored OAuth tokens`);
    }
    const gmail = createGmailClient(user.tokens, (tokens) => {
        updateUserTokens(user.googleId, tokens).catch((error) => console.error(`[GmailWatcher] Failed to persist refreshed tokens for ${user.googleId}:`, error));
    });
    const labelId = await ensureLabel(gmail, user);
    if (!labelId || !user._id) {
        return;
    }
    const messages = await listMessages(gmail, labelId, options.maxMessages ?? 50);
    const messageIds = messages?.map((message) => message.id).filter(Boolean) ?? [];
    if (messageIds.length) {
        await primeProcessedEmails(user._id, messageIds);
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
export async function handlePubSubNotification(body) {
    const pushData = decodePushData(body?.message?.data);
    if (!pushData?.emailAddress || !pushData.historyId) {
        return;
    }
    const user = await getUserByEmail(pushData.emailAddress);
    if (!user) {
        console.warn(`[GmailWatcher] Received notification for unknown email ${pushData.emailAddress}`);
        return;
    }
    const historyId = pushData.historyId;
    const existing = processingMap.get(user.googleId) ?? Promise.resolve();
    const nextProcess = existing
        .catch(() => undefined)
        .then(() => processHistoryForUser(user, historyId))
        .catch((error) => {
        console.error(`[GmailWatcher] Failed to process history for ${user.email}:`, error);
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
function decodePushData(data) {
    if (!data) {
        return undefined;
    }
    try {
        const decoded = Buffer.from(data, "base64").toString("utf-8");
        return JSON.parse(decoded);
    }
    catch (error) {
        console.error("[GmailWatcher] Failed to decode push message:", error);
        return undefined;
    }
}
async function processHistoryForUser(user, notificationHistoryId) {
    if (!user.tokens) {
        console.warn(`[GmailWatcher] Skipping history processing for ${user.email} - missing tokens`);
        return;
    }
    const gmail = createGmailClient(user.tokens, (tokens) => {
        updateUserTokens(user.googleId, tokens).catch((error) => console.error(`[GmailWatcher] Failed to persist refreshed tokens for ${user.googleId}:`, error));
    });
    const labelId = await ensureLabel(gmail, user);
    if (!labelId || !user._id) {
        return;
    }
    if (!user.historyId) {
        await updateUserWatchState({
            googleId: user.googleId,
            historyId: notificationHistoryId,
        });
        return;
    }
    try {
        const messageIds = await collectNewMessageIds(gmail, labelId, user.historyId);
        for (const messageId of messageIds) {
            const alreadyProcessed = await isEmailAlreadyProcessed(user._id, messageId);
            if (alreadyProcessed) {
                continue;
            }
            await processSingleMessage(gmail, user, messageId);
        }
        await updateUserWatchState({
            googleId: user.googleId,
            historyId: notificationHistoryId,
        });
        await updateUserSyncTimestamp(user.googleId);
    }
    catch (error) {
        if (isStaleHistoryError(error)) {
            console.warn(`[GmailWatcher] HistoryId stale for ${user.email}. Re-priming mailbox.`);
            await primeUserMailbox(user, { maxMessages: 200 });
            const refreshedUser = await getUserByGoogleId(user.googleId);
            if (refreshedUser) {
                await registerWatchForUser(refreshedUser);
            }
        }
        else {
            throw error;
        }
    }
}
async function collectNewMessageIds(gmail, labelId, startHistoryId) {
    const messageIds = new Set();
    let pageToken;
    do {
        const response = await gmail.users.history.list({
            userId: "me",
            labelId,
            startHistoryId,
            pageToken,
        });
        const history = response.data?.history ?? [];
        for (const entry of history) {
            const added = entry.messagesAdded ?? [];
            for (const item of added) {
                const messageId = item.message?.id;
                if (!messageId) {
                    continue;
                }
                if (!item.message?.labelIds ||
                    item.message.labelIds.includes(labelId)) {
                    messageIds.add(messageId);
                }
            }
        }
        pageToken = response.data?.nextPageToken ?? undefined;
    } while (pageToken);
    return messageIds;
}
async function processSingleMessage(gmail, user, messageId) {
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
            userId: user._id,
            messageId,
            subject,
            snippet,
            agentResult,
        });
    }
    catch (agentError) {
        console.error(`[GmailWatcher] Failed to process message ${messageId} for ${user.email}:`, agentError);
    }
}
async function ensureLabel(gmail, user) {
    if (user.labelId) {
        return user.labelId;
    }
    const labelList = await gmail.users.labels.list({ userId: "me" });
    const labels = labelList.data.labels ?? [];
    const targetLabel = labels.find((label) => normalizeLabelName(label.name) === normalizeLabelName(user.labelName));
    let labelId;
    if (targetLabel?.id) {
        labelId = targetLabel.id;
    }
    else {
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
async function listMessages(gmail, labelId, maxResults) {
    const response = await gmail.users.messages.list({
        userId: "me",
        labelIds: [labelId],
        maxResults,
        q: "newer_than:30d",
    });
    return response.data.messages ?? [];
}
function extractSubject(payload) {
    const headers = payload?.headers ?? [];
    const subjectHeader = headers.find((header) => header.name?.toLowerCase() === "subject");
    return subjectHeader?.value ?? undefined;
}
function extractBody(payload) {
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
function decodeMessage(data) {
    const normalized = data.replace(/-/g, "+").replace(/_/g, "/");
    return Buffer.from(normalized, "base64").toString("utf-8");
}
function normalizeLabelName(name) {
    return (name ?? "").trim().toLowerCase();
}
function stripHtml(html) {
    return html
        .replace(/<br\s*\/?>/gi, "\n")
        .replace(/<\/p>/gi, "\n")
        .replace(/<style[\s\S]*?<\/style>/gi, "")
        .replace(/<script[\s\S]*?<\/script>/gi, "")
        .replace(/<[^>]+>/g, "")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
}
function scheduleRefresh(googleId, expiration) {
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
function clearRefreshTimer(googleId) {
    const timer = refreshTimers.get(googleId);
    if (timer) {
        clearTimeout(timer);
        refreshTimers.delete(googleId);
    }
}
async function refreshWatchImmediately(googleId) {
    const user = await getUserByGoogleId(googleId);
    if (!user) {
        return;
    }
    try {
        await registerWatchForUser(user);
    }
    catch (error) {
        console.error(`[GmailWatcher] Failed to refresh watch for ${user.email}:`, error);
    }
}
function isStaleHistoryError(error) {
    if (typeof error === "object" &&
        error !== null &&
        "code" in error &&
        "message" in error) {
        const code = error.code;
        const message = String(error.message ?? "");
        return (code === 404 &&
            (message.includes("HistoryId") || message.includes("historyId")));
    }
    return false;
}
