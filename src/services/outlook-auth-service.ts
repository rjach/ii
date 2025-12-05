import env from "../config/env.js";
import type { StoredTokens } from "../repositories/user-repository.js";

const GRAPH_BASE_URL = "https://graph.microsoft.com/v1.0";

export interface MicrosoftProfile {
  id: string;
  email: string;
  displayName?: string | null;
  userPrincipalName?: string | null;
}

export interface OutlookAuthResult {
  tokens: StoredTokens;
  profile: MicrosoftProfile;
}

export function isOutlookConfigured(): boolean {
  return env.OUTLOOK_IS_CONFIGURED;
}

export function generateOutlookAuthUrl(state: string): string {
  ensureOutlookConfiguration();

  const tenant = env.MICROSOFT_TENANT_ID ?? "common";
  const authorizeUrl = new URL(
    `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/authorize`
  );

  const params = new URLSearchParams({
    client_id: env.MICROSOFT_CLIENT_ID!,
    response_type: "code",
    redirect_uri: env.MICROSOFT_REDIRECT_URI!,
    response_mode: "query",
    scope: env.MICROSOFT_SCOPES.join(" "),
    state,
  });

  authorizeUrl.search = params.toString();
  return authorizeUrl.toString();
}

export async function exchangeOutlookCodeForTokens(
  code: string
): Promise<OutlookAuthResult> {
  ensureOutlookConfiguration();

  const tokenResponse = await requestOutlookTokens({
    grant_type: "authorization_code",
    code,
    redirect_uri: env.MICROSOFT_REDIRECT_URI!,
  });

  const profile = await fetchMicrosoftProfile(tokenResponse.access_token);
  const tokens = normalizeTokenResponse(tokenResponse);

  return {
    tokens,
    profile,
  };
}

export async function refreshOutlookTokens(
  tokens: StoredTokens
): Promise<StoredTokens> {
  ensureOutlookConfiguration();

  if (!tokens.refresh_token) {
    throw new Error(
      "Cannot refresh Outlook tokens because refresh_token is missing"
    );
  }

  const refreshed = await requestOutlookTokens({
    grant_type: "refresh_token",
    refresh_token: tokens.refresh_token,
    redirect_uri: env.MICROSOFT_REDIRECT_URI!,
  });

  return normalizeTokenResponse(refreshed, tokens);
}

interface OutlookTokenRequest {
  grant_type: "authorization_code" | "refresh_token";
  code?: string;
  refresh_token?: string;
  redirect_uri: string;
}

interface OutlookTokenResponse {
  token_type: string;
  scope?: string;
  expires_in?: number;
  ext_expires_in?: number;
  access_token: string;
  refresh_token?: string;
  id_token?: string;
}

async function requestOutlookTokens(
  options: OutlookTokenRequest
): Promise<OutlookTokenResponse> {
  const tenant = env.MICROSOFT_TENANT_ID ?? "common";
  const tokenUrl = `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`;

  const params = new URLSearchParams({
    client_id: env.MICROSOFT_CLIENT_ID ?? "",
    client_secret: env.MICROSOFT_CLIENT_SECRET ?? "",
    redirect_uri: options.redirect_uri,
    scope: env.MICROSOFT_SCOPES.join(" "),
    grant_type: options.grant_type,
  });

  if (options.grant_type === "authorization_code" && options.code) {
    params.set("code", options.code);
  }

  if (options.grant_type === "refresh_token" && options.refresh_token) {
    params.set("refresh_token", options.refresh_token);
  }

  const response = await fetch(tokenUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: params.toString(),
  });

  if (!response.ok) {
    const errorBody = await safeReadJson(response);
    throw new Error(
      `Failed to exchange tokens with Microsoft identity platform. Status: ${
        response.status
      }, Body: ${JSON.stringify(errorBody)}`
    );
  }

  return (await response.json()) as OutlookTokenResponse;
}

async function fetchMicrosoftProfile(
  accessToken: string
): Promise<MicrosoftProfile> {
  const response = await fetch(
    `${GRAPH_BASE_URL}/me?$select=id,mail,userPrincipalName,displayName`,
    {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    }
  );

  if (!response.ok) {
    const errorBody = await safeReadJson(response);
    throw new Error(
      `Failed to fetch Microsoft profile. Status: ${
        response.status
      }, Body: ${JSON.stringify(errorBody)}`
    );
  }

  const data = (await response.json()) as {
    id?: string;
    mail?: string | null;
    userPrincipalName?: string | null;
    displayName?: string | null;
  };

  if (!data.id) {
    throw new Error("Microsoft Graph profile did not include an id");
  }

  const email = data.mail ?? data.userPrincipalName;
  if (!email) {
    throw new Error("Microsoft Graph profile did not include an email");
  }

  return {
    id: data.id,
    email,
    displayName: data.displayName,
    userPrincipalName: data.userPrincipalName,
  };
}

function normalizeTokenResponse(
  response: OutlookTokenResponse,
  previous?: StoredTokens
): StoredTokens {
  const expiresInMs = (response.expires_in ?? 0) * 1000;
  const expiryDate =
    expiresInMs > 0
      ? Date.now() + expiresInMs - 60_000 /* 1 min padding */
      : null;

  return {
    access_token: response.access_token,
    refresh_token: response.refresh_token ?? previous?.refresh_token ?? null,
    scope: response.scope ?? previous?.scope,
    token_type: response.token_type ?? previous?.token_type,
    expiry_date: expiryDate,
    id_token: response.id_token ?? previous?.id_token ?? null,
  };
}

async function safeReadJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return await response.text();
  }
}

function ensureOutlookConfiguration(): void {
  if (!isOutlookConfigured()) {
    throw new Error(
      "Outlook integration is not fully configured. Please set MICROSOFT_CLIENT_ID, MICROSOFT_CLIENT_SECRET, MICROSOFT_TENANT_ID, MICROSOFT_REDIRECT_URI, OUTLOOK_NOTIFICATION_URL, and OUTLOOK_CLIENT_STATE_SECRET environment variables."
    );
  }
}
