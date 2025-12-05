## Outlook Integration Overview

The Outlook pipeline mirrors the Gmail flow already in the project:

- Users complete a Microsoft OAuth flow to grant delegated `Mail.Read` access.
- Tokens are stored (encrypted by MongoDB at rest) and refreshed automatically.
- A Graph webhook subscription watches the designated folder for new messages.
- When Microsoft Graph delivers a webhook, the server pulls the full message,
  normalizes the body, and invokes `processLogisticsEmail`.
- Agent results are persisted via the existing `processedEmails` collection.

## Prerequisites

- Azure Active Directory app registration with delegated `Mail.ReadWrite` scope.
- Publicly reachable HTTPS endpoint for the webhook (e.g. via ngrok or
  Cloudflare tunnel).
- Microsoft 365 mailbox with a dedicated folder for logistics emails.

## Azure App Registration

1. **Register application**

   - Portal: Azure AD → App registrations → New registration.
   - Supported account types: organizational or multi-tenant (as required).
   - Redirect URI: `https://<your-host>/oauth/outlook/callback`.

2. **Certificates & secrets**

   - Create a client secret and note the value (used as `MICROSOFT_CLIENT_SECRET`).

3. **API permissions**

   - Add delegated permissions:
     - `openid`
     - `offline_access`
     - `Mail.ReadWrite`
     - `MailboxSettings.Read`
     - `User.Read`
   - Grant admin consent.

4. **Expose redirect URI**
   - Ensure `MICROSOFT_REDIRECT_URI` matches the callback you entered.

## Required Environment Variables

Add the following to `.env` (or your secrets manager):

```
MICROSOFT_CLIENT_ID=<azure-app-id>
MICROSOFT_CLIENT_SECRET=<azure-client-secret>
MICROSOFT_TENANT_ID=mainly common
MICROSOFT_REDIRECT_URI=https://<host>/oauth/outlook/callback
OUTLOOK_NOTIFICATION_URL=https://<host>/webhooks/outlook
OUTLOOK_CLIENT_STATE_SECRET=<random-string-used-to-verify-webhooks>
OUTLOOK_MAIL_FOLDER=Mastra Logistics II   # optional; defaults to this value
OUTLOOK_SUBSCRIPTION_TTL_MINUTES=60       # optional; <= 4230
OUTLOOK_PRIME_MESSAGE_LIMIT=50            # optional
```

⚠️ The webhook URL **must** be reachable by Microsoft Graph (public HTTPS). When
developing locally, start an ngrok tunnel and update both
`MICROSOFT_REDIRECT_URI` and `OUTLOOK_NOTIFICATION_URL` accordingly.

## Auth Flow

1. Operator clicks **Connect Outlook** from `/auth`.
2. Server generates a state token and redirects to Microsoft login.
3. After consent Microsoft sends an authorization code to
   `/oauth/outlook/callback`.
4. The server exchanges the code for access/refresh tokens and loads the user
   profile (`/me`).
5. User record (in `outlookUsers` collection) is upserted with tokens and folder
   metadata.

## Mailbox Priming

- After a successful login, `primeOutlookMailbox` resolves the target folder:
  - Reuses stored `folderId` if available.
  - Searches for a matching folder by name (case-insensitive) or creates it.
- Recent messages (default 50) are inserted into `processedEmails` so that only
  new deliveries trigger the agent.

## Webhook Subscription

- `registerOutlookSubscription` creates (or renews) a Graph subscription on
  `/me/mailFolders('{folderId}')/messages`.
- Subscriptions expire after `OUTLOOK_SUBSCRIPTION_TTL_MINUTES` (max 4,230).
- A background timer renews the subscription ~5 minutes before expiry.
- On first creation Graph calls the webhook with `validationToken`; the server
  echoes it to confirm.

## Webhook Handling

1. Graph delivers notifications to `/webhooks/outlook`.
2. Server validates `clientState` against `OUTLOOK_CLIENT_STATE_SECRET`.
3. For each message id:
   - Checks `processedEmails` to avoid duplicates.
   - Fetches the message body (`subject`, `body`, `bodyPreview`).
   - Converts HTML to plain text and invokes `processLogisticsEmail`.
   - Stores the agent response via `recordProcessedEmail`.

Failures are logged with full details. Permanent subscription issues surface in
the console so they can be triaged quickly.

## Local Development Tips

- Use `npm run dev` with an HTTPS tunnel:
  - `ngrok http 3000` → use the generated URL for redirect + webhook.
- Microsoft requires the webhook response within 10s; verify reverse proxy,
  firewall, and tunnel latency.
- When testing, move a message into the configured folder (or send one directly
  to it) and watch the server logs for processing output.

## Production Checklist

- Persist webhook host via DNS (no volatile ngrok URLs).
- Monitor subscription renewals (logs emit each renewal attempt).
- Configure retry/alerting for `/webhooks/outlook` failures (Graph retries on 5xx).
- Rotate `OUTLOOK_CLIENT_STATE_SECRET` as part of your secret hygiene routine.

Once configured, Gmail and Outlook feeds run side-by-side, sharing the same AI
agent pipeline and persistence layer. This enables mixed-fleet support without
duplicating agent logic.\*\*\* End Patch
