import type { WithId } from "mongodb";
import env from "../config/env.js";
import { processLogisticsEmail } from "../mastra/agents/logistics-agent.js";
import {
  getAllOutlookUsers,
  getOutlookUserByOutlookId,
  getOutlookUserBySubscriptionId,
  markOutlookNotificationReceipt,
  updateOutlookFolderInfo,
  updateOutlookSubscriptionInfo,
  updateOutlookSyncTimestamp,
  updateOutlookTokens,
  type OutlookUserDocument,
} from "../repositories/outlook-user-repository.js";
import {
  isEmailAlreadyProcessed,
  primeProcessedEmails,
  recordProcessedEmail,
} from "../repositories/user-repository.js";
import {
  isOutlookConfigured,
  refreshOutlookTokens,
} from "./outlook-auth-service.js";

const GRAPH_BASE_URL = "https://graph.microsoft.com/v1.0";
const SUBSCRIPTION_REFRESH_PADDING_MS = 5 * 60 * 1000;
const ACCESS_TOKEN_REFRESH_PADDING_MS = 2 * 60 * 1000;

const subscriptionRefreshTimers = new Map<string, NodeJS.Timeout>();
const processingMap = new Map<string, Promise<void>>();

export interface OutlookNotificationBody {
  value?: OutlookNotification[];
}

export interface OutlookNotification {
  subscriptionId: string;
  changeType: string;
  clientState?: string;
  resource: string;
  resourceData?: {
    id?: string;
    "@odata.type"?: string;
    "@odata.id"?: string;
  };
}

/**
 * Returns a useful error message for missing Graph permissions/scopes.
 */
function handleGraphPermissionsError(
  error: any,
  context: {
    operation: string;
    path: string;
    user?: WithId<OutlookUserDocument>;
  }
) {
  // Microsoft Graph will often return 403 for insufficient scopes or 401/403 for token issues
  if (
    error?.message?.includes("Access is denied") ||
    error?.message?.includes("Insufficient privileges") ||
    error?.message?.includes("does not have authorization") ||
    error?.message?.match(/insufficient/gi)
  ) {
    let baseMsg = `[OutlookWatcher] You may not have granted all required Microsoft Graph API permissions for this operation: "${context.operation}" (${context.path}).`;

    // Add known required scopes for debugging
    baseMsg += ` You currently have MICROSOFT_SCOPES: ${JSON.stringify(
      env.MICROSOFT_SCOPES ?? "NOT SET"
    )}.`;

    // Example Microsoft docs links for Mail.ReadWrite problems
    baseMsg += `\nCheck your Azure App Registration's API Permissions and Admin Consent. Often you need "Mail.ReadWrite", "MailboxSettings.Read", "MailboxFolder.ReadWrite", and "Mail.Read".`;

    // Add user info if present
    if (context.user) {
      baseMsg += `\nUser: ${context.user.email} (${context.user.outlookId})`;
    }

    // Output the message and the original error
    console.error(baseMsg, "\nOriginal error:", error);
    return;
  }
  console.error(
    `[OutlookWatcher][${context.operation}] Error during Graph request:`,
    error
  );
}

export async function initializeOutlookWatchers(): Promise<void> {
  if (!isOutlookConfigured()) {
    console.log(
      "[OutlookWatcher] Outlook environment not configured. Skipping."
    );
    return;
  }

  const users = await getAllOutlookUsers();
  for (const user of users) {
    try {
      await ensureSubscription(user);
    } catch (error) {
      handleGraphPermissionsError(error, {
        operation: "initializeOutlookWatchers/ensureSubscription",
        path: "/subscriptions",
        user,
      });
    }
  }
}

export async function primeOutlookMailbox(
  user: WithId<OutlookUserDocument>,
  options: { maxMessages?: number } = {}
): Promise<void> {
  if (!user.tokens) {
    throw new Error(`User ${user.outlookId} does not have stored OAuth tokens`);
  }

  try {
    const folderId = await ensureFolder(user);
    if (!folderId || !user._id) {
      return;
    }

    const maxMessages =
      options.maxMessages ?? env.OUTLOOK_PRIME_MESSAGE_LIMIT ?? 50;
    const messageIds = await listRecentMessageIds(user, folderId, maxMessages);

    if (messageIds.length) {
      await primeProcessedEmails(user._id, messageIds);
    }

    await updateOutlookSyncTimestamp(user.outlookId);
  } catch (error) {
    handleGraphPermissionsError(error, {
      operation: "primeOutlookMailbox",
      path: "/me/mailFolders",
      user,
    });
    throw error;
  }
}

export async function registerOutlookSubscription(
  user: WithId<OutlookUserDocument>
): Promise<void> {
  if (!isOutlookConfigured()) {
    throw new Error(
      "Cannot register Outlook subscription without configuration"
    );
  }

  try {
    await ensureSubscription(user, { forceRenewal: true });
  } catch (error) {
    handleGraphPermissionsError(error, {
      operation: "registerOutlookSubscription/ensureSubscription",
      path: "/subscriptions",
      user,
    });
    throw error;
  }
}

export async function handleOutlookNotification(
  payload: OutlookNotificationBody
): Promise<void> {
  if (!payload?.value?.length) {
    console.warn("[OutlookWatcher] Received notification without value array");
    return;
  }

  for (const notification of payload.value) {
    if (notification.clientState !== env.OUTLOOK_CLIENT_STATE_SECRET) {
      console.warn(
        "[OutlookWatcher] Ignoring notification with mismatched clientState",
        notification
      );
      continue;
    }

    if (!notification.subscriptionId) {
      console.warn("[OutlookWatcher] Notification missing subscriptionId");
      continue;
    }

    const user = await getOutlookUserBySubscriptionId(
      notification.subscriptionId
    );
    if (!user) {
      console.warn(
        `[OutlookWatcher] No Outlook user found for subscription ${notification.subscriptionId}`
      );
      continue;
    }

    await markOutlookNotificationReceipt(user.outlookId);

    const existing = processingMap.get(user.outlookId) ?? Promise.resolve();
    const nextProcess = existing
      .catch(() => undefined)
      .then(() => processNotification(user, notification))
      .catch((error) => {
        handleGraphPermissionsError(error, {
          operation: "handleOutlookNotification/processNotification",
          path: notification.resource,
          user,
        });
        throw error;
      });

    processingMap.set(user.outlookId, nextProcess);
    void nextProcess.finally(() => {
      const current = processingMap.get(user.outlookId);
      if (current === nextProcess) {
        processingMap.delete(user.outlookId);
      }
    });
  }
}

async function ensureSubscription(
  user: WithId<OutlookUserDocument>,
  options: { forceRenewal?: boolean } = {}
): Promise<void> {
  const folderId = await ensureFolder(user);
  if (!folderId) {
    throw new Error(`Unable to resolve target folder for ${user.email}`);
  }

  clearSubscriptionTimer(user.outlookId);

  const expiration = user.subscriptionExpiration?.getTime() ?? 0;
  const timeUntilExpiration = expiration - Date.now();
  const needsRenewal =
    options.forceRenewal ||
    !user.subscriptionId ||
    timeUntilExpiration <= SUBSCRIPTION_REFRESH_PADDING_MS;

  if (!needsRenewal && user.subscriptionId && user.subscriptionExpiration) {
    scheduleSubscriptionRefresh(user.outlookId, user.subscriptionExpiration);
    return;
  }

  if (user.subscriptionId) {
    const renewed = await tryRenewSubscription(user);
    if (renewed) {
      return;
    }

    console.warn(
      `[OutlookWatcher] Renewal failed for subscription ${user.subscriptionId}. Creating a new subscription.`
    );
  }

  await createSubscription(user, folderId);
}

async function tryRenewSubscription(
  user: WithId<OutlookUserDocument>
): Promise<boolean> {
  if (!user.subscriptionId) {
    return false;
  }

  const newExpiration = new Date(
    Date.now() + env.OUTLOOK_SUBSCRIPTION_TTL_MINUTES * 60_000
  );

  let response;
  try {
    response = await graphFetch(user, `/subscriptions/${user.subscriptionId}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        expirationDateTime: newExpiration.toISOString(),
      }),
    });
  } catch (error) {
    handleGraphPermissionsError(error, {
      operation: "tryRenewSubscription",
      path: `/subscriptions/${user.subscriptionId}`,
      user,
    });
    return false;
  }

  if (response.status === 404 || response.status === 410) {
    return false;
  }

  if (!response.ok) {
    const body = await safeReadResponse(response);
    handleGraphPermissionsError(
      new Error(
        `Failed to renew subscription ${user.subscriptionId}. Status: ${response.status}, Body: ${body}`
      ),
      {
        operation: "tryRenewSubscription",
        path: `/subscriptions/${user.subscriptionId}`,
        user,
      }
    );
    return false;
  }

  await updateOutlookSubscriptionInfo({
    outlookId: user.outlookId,
    subscriptionId: user.subscriptionId,
    expiration: newExpiration,
  });

  scheduleSubscriptionRefresh(user.outlookId, newExpiration);
  return true;
}

async function createSubscription(
  user: WithId<OutlookUserDocument>,
  folderId: string
): Promise<void> {
  const expiration = new Date(
    Date.now() + env.OUTLOOK_SUBSCRIPTION_TTL_MINUTES * 60_000
  );

  let response;
  try {
    response = await graphFetch(user, "/subscriptions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        changeType: "created",
        notificationUrl: env.OUTLOOK_NOTIFICATION_URL,
        resource: `/me/mailFolders('${folderId}')/messages`,
        expirationDateTime: expiration.toISOString(),
        clientState: env.OUTLOOK_CLIENT_STATE_SECRET,
        latestSupportedTlsVersion: "v1_2",
      }),
    });
  } catch (error) {
    handleGraphPermissionsError(error, {
      operation: "createSubscription",
      path: "/subscriptions",
      user,
    });
    throw error;
  }

  if (!response.ok) {
    const body = await safeReadResponse(response);
    handleGraphPermissionsError(
      new Error(
        `Failed to create Outlook subscription. Status: ${response.status}, Body: ${body}`
      ),
      { operation: "createSubscription", path: "/subscriptions", user }
    );
    throw new Error(
      `Failed to create Outlook subscription. Status: ${response.status}, Body: ${body}`
    );
  }

  const data = (await response.json()) as {
    id?: string;
    expirationDateTime?: string;
  };

  const subscriptionId = data.id;
  if (!subscriptionId) {
    throw new Error("Outlook subscription response did not include an id");
  }

  const expirationDate = data.expirationDateTime
    ? new Date(data.expirationDateTime)
    : expiration;

  await updateOutlookSubscriptionInfo({
    outlookId: user.outlookId,
    subscriptionId,
    expiration: expirationDate,
  });

  scheduleSubscriptionRefresh(user.outlookId, expirationDate);

  console.log(
    `[OutlookWatcher] Subscription created for ${
      user.email
    }. SubscriptionId=${subscriptionId}, Expiration=${expirationDate.toISOString()}`
  );
}

async function ensureFolder(
  user: WithId<OutlookUserDocument>
): Promise<string | undefined> {
  if (user.folderId) {
    return user.folderId;
  }

  let foldersResponse;
  try {
    foldersResponse = await graphFetch(user, `/me/mailFolders`);
  } catch (error) {
    handleGraphPermissionsError(error, {
      operation: "ensureFolder/list",
      path: "/me/mailFolders",
      user,
    });
    throw error;
  }

  if (!foldersResponse.ok) {
    const body = await safeReadResponse(foldersResponse);
    handleGraphPermissionsError(
      new Error(
        `Failed to list mail folders. Status: ${foldersResponse.status}, Body: ${body}`
      ),
      { operation: "ensureFolder/list", path: "/me/mailFolders", user }
    );
    console.dir(foldersResponse, { depth: null });
    throw new Error(
      `Failed to list mail folders. Status: ${foldersResponse.status}, Body: ${body}`
    );
  }

  const folderData = (await foldersResponse.json()) as {
    value?: Array<{ id?: string; displayName?: string }>;
  };

  const normalizedTarget = normalizeFolderName(user.folderName);
  const existing = folderData.value?.find(
    (folder) => normalizeFolderName(folder.displayName) === normalizedTarget
  );

  if (existing?.id) {
    await updateOutlookFolderInfo({
      outlookId: user.outlookId,
      folderId: existing.id,
    });
    user.folderId = existing.id;
    return existing.id;
  }

  let createResponse;
  try {
    createResponse = await graphFetch(user, "/me/mailFolders", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        displayName: user.folderName,
      }),
    });
  } catch (error) {
    handleGraphPermissionsError(error, {
      operation: "ensureFolder/create",
      path: "/me/mailFolders (POST)",
      user,
    });
    throw error;
  }

  if (!createResponse.ok) {
    const body = await safeReadResponse(createResponse);
    handleGraphPermissionsError(
      new Error(
        `Failed to create mail folder "${user.folderName}". Status: ${createResponse.status}, Body: ${body}`
      ),
      { operation: "ensureFolder/create", path: "/me/mailFolders (POST)", user }
    );
    throw new Error(
      `Failed to create mail folder "${user.folderName}". Status: ${createResponse.status}, Body: ${body}`
    );
  }

  const created = (await createResponse.json()) as { id?: string };
  if (!created.id) {
    throw new Error(
      `Mail folder creation response missing id for "${user.folderName}"`
    );
  }

  await updateOutlookFolderInfo({
    outlookId: user.outlookId,
    folderId: created.id,
  });

  user.folderId = created.id;
  return created.id;
}

async function listRecentMessageIds(
  user: WithId<OutlookUserDocument>,
  folderId: string,
  limit: number
): Promise<string[]> {
  let response;
  try {
    response = await graphFetch(
      user,
      `/me/mailFolders('${folderId}')/messages?$top=${limit}&$select=id&$orderby=receivedDateTime desc`
    );
  } catch (error) {
    handleGraphPermissionsError(error, {
      operation: "listRecentMessageIds",
      path: `/me/mailFolders('${folderId}')/messages`,
      user,
    });
    throw error;
  }

  if (!response.ok) {
    const body = await safeReadResponse(response);
    handleGraphPermissionsError(
      new Error(
        `Failed to list messages for priming. Status: ${response.status}, Body: ${body}`
      ),
      {
        operation: "listRecentMessageIds",
        path: `/me/mailFolders('${folderId}')/messages`,
        user,
      }
    );
    throw new Error(
      `Failed to list messages for priming. Status: ${response.status}, Body: ${body}`
    );
  }

  const data = (await response.json()) as {
    value?: Array<{ id?: string }>;
  };

  return (
    data.value
      ?.map((message) => message.id)
      .filter((id): id is string => Boolean(id)) ?? []
  );
}

async function processNotification(
  user: WithId<OutlookUserDocument>,
  notification: OutlookNotification
): Promise<void> {
  const messageId =
    notification.resourceData?.id ?? extractMessageId(notification.resource);

  if (!messageId) {
    console.warn(
      "[OutlookWatcher] Unable to determine message id from notification:",
      notification
    );
    return;
  }

  if (!user._id) {
    console.warn(
      `[OutlookWatcher] Skipping notification for ${user.email} - missing Mongo _id`
    );
    return;
  }

  const alreadyProcessed = await isEmailAlreadyProcessed(user._id, messageId);
  if (alreadyProcessed) {
    return;
  }

  let message;
  try {
    message = await fetchSingleMessage(user, messageId);
  } catch (error) {
    handleGraphPermissionsError(error, {
      operation: "processNotification/fetchSingleMessage",
      path: `/me/messages/${messageId}`,
      user,
    });
    return;
  }
  if (!message) {
    return;
  }

  const { subject, body, snippet } = message;
  if (!body?.trim()) {
    console.log(
      `[OutlookWatcher] Skipping message ${messageId} for ${user.email} with empty body`
    );
    return;
  }

  try {
    const agentResult = await processLogisticsEmail(
      subject ?? "(no subject)",
      body
    );

    await recordProcessedEmail({
      userId: user._id,
      messageId,
      subject,
      snippet,
      agentResult,
    });

    await updateOutlookSyncTimestamp(user.outlookId);
  } catch (error) {
    handleGraphPermissionsError(error, {
      operation: "processNotification/agent",
      path: `/me/messages/${messageId}`,
      user,
    });
  }
}

async function fetchSingleMessage(
  user: WithId<OutlookUserDocument>,
  messageId: string
): Promise<{ subject?: string; body: string; snippet?: string } | undefined> {
  let response;
  try {
    response = await graphFetch(
      user,
      `/me/messages/${encodeURIComponent(
        messageId
      )}?$select=subject,body,bodyPreview`
    );
  } catch (error) {
    handleGraphPermissionsError(error, {
      operation: "fetchSingleMessage",
      path: `/me/messages/${messageId}`,
      user,
    });
    throw error;
  }

  if (response.status === 404) {
    console.warn(
      `[OutlookWatcher] Message ${messageId} no longer exists for ${user.email}`
    );
    return undefined;
  }

  if (!response.ok) {
    const body = await safeReadResponse(response);
    handleGraphPermissionsError(
      new Error(
        `Failed to fetch message ${messageId}. Status: ${response.status}, Body: ${body}`
      ),
      {
        operation: "fetchSingleMessage",
        path: `/me/messages/${messageId}`,
        user,
      }
    );
    throw new Error(
      `Failed to fetch message ${messageId}. Status: ${response.status}, Body: ${body}`
    );
  }

  const data = (await response.json()) as {
    subject?: string | null;
    body?: { contentType?: string | null; content?: string | null };
    bodyPreview?: string | null;
  };

  const subject = data.subject ?? undefined;
  const bodyPreview = data.bodyPreview ?? undefined;
  const rawContent = data.body?.content ?? "";
  const contentType = (data.body?.contentType ?? "").toLowerCase();
  const normalizedBody =
    contentType === "html" ? stripHtml(rawContent) : rawContent;

  return {
    subject,
    body: normalizedBody,
    snippet: bodyPreview ?? stripHtml(rawContent).slice(0, 250),
  };
}

async function graphFetch(
  user: WithId<OutlookUserDocument>,
  path: string,
  init: RequestInit = {},
  attempt = 0
): Promise<Response> {
  try {
    const accessToken = await getValidAccessToken(user, attempt > 0);
    const headers = new Headers(init.headers);
    headers.set("Authorization", `Bearer ${accessToken}`);

    if (
      init.body &&
      !headers.has("Content-Type") &&
      !(init.body instanceof FormData)
    ) {
      headers.set("Content-Type", "application/json");
    }

    const response = await fetch(`${GRAPH_BASE_URL}${path}`, {
      ...init,
      headers,
    });

    if (response.status === 401 && attempt < 1) {
      await getValidAccessToken(user, true);
      return graphFetch(user, path, init, attempt + 1);
    }
    return response;
  } catch (error) {
    handleGraphPermissionsError(error, { operation: "graphFetch", path, user });
    throw error;
  }
}

async function getValidAccessToken(
  user: WithId<OutlookUserDocument>,
  forceRefresh = false
): Promise<string> {
  const tokens = user.tokens;
  if (!tokens) {
    throw new Error(`Outlook user ${user.outlookId} has no stored tokens`);
  }

  const expiresAt = tokens.expiry_date ?? null;
  const shouldRefresh =
    forceRefresh ||
    !tokens.access_token ||
    (typeof expiresAt === "number" &&
      expiresAt - Date.now() <= ACCESS_TOKEN_REFRESH_PADDING_MS);

  if (!shouldRefresh && tokens.access_token) {
    return tokens.access_token;
  }

  const refreshed = await refreshOutlookTokens(tokens);
  await updateOutlookTokens(user.outlookId, refreshed);
  user.tokens = refreshed;

  if (!refreshed.access_token) {
    throw new Error("Failed to refresh Outlook access token");
  }

  return refreshed.access_token;
}

function scheduleSubscriptionRefresh(
  outlookId: string,
  expiration: Date
): void {
  clearSubscriptionTimer(outlookId);

  const delay =
    expiration.getTime() - Date.now() - SUBSCRIPTION_REFRESH_PADDING_MS;
  if (delay <= 0) {
    void renewSubscriptionSoon(outlookId);
    return;
  }

  const timer = setTimeout(() => {
    subscriptionRefreshTimers.delete(outlookId);
    void renewSubscriptionSoon(outlookId);
  }, delay);

  subscriptionRefreshTimers.set(outlookId, timer);
}

async function renewSubscriptionSoon(outlookId: string): Promise<void> {
  const user = await getOutlookUserBySubscriptionIdOrOutlookId(outlookId);
  if (!user) {
    return;
  }

  try {
    await ensureSubscription(user, { forceRenewal: true });
  } catch (error) {
    handleGraphPermissionsError(error, {
      operation: "renewSubscriptionSoon",
      path: "/subscriptions",
      user,
    });
  }
}

async function getOutlookUserBySubscriptionIdOrOutlookId(
  outlookId: string
): Promise<WithId<OutlookUserDocument> | null> {
  return getOutlookUserByOutlookId(outlookId);
}

function clearSubscriptionTimer(outlookId: string): void {
  const timer = subscriptionRefreshTimers.get(outlookId);
  if (timer) {
    clearTimeout(timer);
    subscriptionRefreshTimers.delete(outlookId);
  }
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

function normalizeFolderName(name?: string | null): string {
  return (name ?? "").trim().toLowerCase();
}

function extractMessageId(resource: string): string | undefined {
  const match = resource.match(/messages\('([^']+)'\)/i);
  return match?.[1];
}

async function safeReadResponse(response: Response): Promise<string> {
  try {
    return JSON.stringify(await response.clone().json());
  } catch {
    try {
      return await response.clone().text();
    } catch {
      return "<unreadable response>";
    }
  }
}
