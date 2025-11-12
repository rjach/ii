import type { OAuth2Client } from "google-auth-library";
import { google } from "googleapis";
import env from "../config/env.js";
import type { StoredTokens } from "../repositories/user-repository.js";

export interface GoogleProfile {
  id: string;
  email: string;
  name?: string | null;
}

export interface AuthResult {
  tokens: StoredTokens;
  profile: GoogleProfile;
}

export function generateAuthUrl(state: string): string {
  const client = createOAuthClient();
  return client.generateAuthUrl({
    access_type: "offline",
    prompt: "consent",
    scope: env.GOOGLE_SCOPES || [
      "https://www.googleapis.com/auth/userinfo.email",
      "https://www.googleapis.com/auth/userinfo.profile",
      "https://www.googleapis.com/auth/gmail.modify",
    ],
    state,
  });
}

export async function exchangeCodeForTokens(code: string): Promise<AuthResult> {
  const client = createOAuthClient();
  const { tokens } = await client.getToken(code);
  client.setCredentials(tokens);

  const oauth2 = google.oauth2("v2");
  const { data: userInfo } = await oauth2.userinfo.get({ auth: client });

  if (!userInfo.id || !userInfo.email) {
    throw new Error("Unable to retrieve Google user information");
  }

  const sanitizedTokens: StoredTokens = {
    access_token: tokens.access_token ?? null,
    refresh_token: tokens.refresh_token ?? null,
    scope: tokens.scope,
    token_type: tokens.token_type ?? undefined,
    expiry_date: tokens.expiry_date ?? null,
    id_token: tokens.id_token ?? null,
  };

  return {
    tokens: sanitizedTokens,
    profile: {
      id: userInfo.id,
      email: userInfo.email,
      name: userInfo.name,
    },
  };
}

export function createOAuthClient(
  tokens?: StoredTokens,
  onTokensRefreshed?: (tokens: StoredTokens) => void
): OAuth2Client {
  const client = new google.auth.OAuth2(
    env.GOOGLE_CLIENT_ID,
    env.GOOGLE_CLIENT_SECRET,
    env.GOOGLE_REDIRECT_URI
  );

  if (tokens) {
    client.setCredentials(tokens);
  }

  if (onTokensRefreshed) {
    client.on("tokens", (newTokens) => {
      const mergedTokens: StoredTokens = {
        access_token: newTokens.access_token ?? tokens?.access_token ?? null,
        refresh_token: newTokens.refresh_token ?? tokens?.refresh_token ?? null,
        scope: newTokens.scope ?? tokens?.scope,
        token_type: newTokens.token_type ?? tokens?.token_type,
        expiry_date: newTokens.expiry_date ?? tokens?.expiry_date ?? null,
        id_token: newTokens.id_token ?? tokens?.id_token ?? null,
      };

      onTokensRefreshed(mergedTokens);
    });
  }

  return client;
}

export function createGmailClient(
  tokens: StoredTokens,
  onTokensRefreshed?: (tokens: StoredTokens) => void
) {
  const authClient = createOAuthClient(tokens, onTokensRefreshed);
  return google.gmail({ version: "v1", auth: authClient });
}
