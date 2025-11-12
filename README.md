# Mastra Inbox Intellect POC - 3PL Logistics Email Processor

This service ingests logistics emails from a dedicated Gmail label, persists activity in MongoDB, and triggers a Mastra AI agent to interpret each message for 3PL (Third-Party Logistics) operations.

## Features

- **Gmail Webhooks**: Google Pub/Sub push notifications (no polling) for the label `ii`
- **Secure OAuth Flow**: Plain HTML auth portal for operators to link Gmail via Google OAuth2
- **MongoDB Persistence**: Stores OAuth tokens, label metadata, processed email history, and agent outcomes
- **Mastra Agent Execution**: Automatically invokes the logistics agent whenever a new labelled email arrives
- **Manual API Endpoint**: `/hit-mastra` remains available for direct testing without Gmail

## Setup

1. **Install Dependencies**

   ```bash
   npm install
   ```

2. **Provision Google Cloud Resources**

   - Create or reuse a Google Cloud project
   - Enable the Gmail API and Pub/Sub API
   - Create an OAuth 2.0 Client ID (type: Web application)
     - **Required OAuth Scopes**:
       - `https://www.googleapis.com/auth/userinfo.email` - Access user's email address
       - `https://www.googleapis.com/auth/userinfo.profile` - Access user's basic profile info
       - `https://www.googleapis.com/auth/gmail.modify` - Read, compose, and send emails, plus create labels and set up push notifications
   - Create a Pub/Sub topic and push subscription targeting `https://rojanacharya.com/webhooks/gmail`
   - **Grant Gmail Service Account Permission** (CRITICAL):

     The Gmail API service account needs permission to publish to your Pub/Sub topic. The Gmail service account is automatically created when you enable the Gmail API, but it may not appear in the Console UI.

     **Method 1: Using Google Cloud Console JSON Policy Editor**

     If the service account doesn't appear in the UI, use the JSON editor:

     1. Navigate to Pub/Sub → Topics → Select your topic
     2. Click "SHOW INFO PANEL" → "PERMISSIONS" tab
     3. Click "EDIT" (or "VIEW POLICY" then "EDIT")
     4. Click "EDIT AS JSON" (or similar option)
     5. Add this binding to the `bindings` array (replace `PROJECT_NUMBER` with your actual project number):

        ```json
        {
          "role": "roles/pubsub.publisher",
          "members": [
            "serviceAccount:service-PROJECT_NUMBER@gcp-sa-gmail.iam.gserviceaccount.com"
          ]
        }
        ```

3. **Environment Configuration**

   Create a `.env` file with the following variables:

   ```
   PORT=3000
   OPENROUTER_API_KEY=sk-or-...

   GOOGLE_CLIENT_ID=your-google-oauth-client-id
   GOOGLE_CLIENT_SECRET=your-google-oauth-client-secret
   GOOGLE_REDIRECT_URI=https://your-domain/oauth/callback
   GOOGLE_PUBSUB_TOPIC=projects/<project-id>/topics/<topic-name>

   PUBSUB_VERIFICATION_TOKEN=optional-shared-secret-matching-subscription-url

   MONGODB_URI=mongodb+srv://user:password@cluster/sample
   MONGODB_DB_NAME=mastra_poc_ii

   # Optional overrides
   GMAIL_LABEL=ii
   ```

4. **Start Development Server**

   ```bash
   npm run dev
   ```

5. **Build for Production**

   ```bash
   npm run build
   npm start
   ```

## API Endpoints

| Method & Path          | Description                                                                                  |
| ---------------------- | -------------------------------------------------------------------------------------------- |
| `GET /auth`            | Plain HTML page prompting an operator to sign in with Google                                 |
| `GET /oauth/google`    | Initiates OAuth flow (redirect only)                                                         |
| `GET /oauth/callback`  | Completes OAuth flow, stores tokens, primes label history, and registers Gmail webhook watch |
| `POST /webhooks/gmail` | Pub/Sub webhook endpoint receiving Gmail label notifications                                 |
| `POST /hit-mastra`     | Manual email processing endpoint (bypasses Gmail)                                            |
| `GET /health`          | Health check                                                                                 |
| `GET /`                | Service banner                                                                               |

### Sample `/hit-mastra` payload

```json
{
  "emailSubject": "Load Confirmation - Chicago to Atlanta - Dry Van 53ft",
  "emailBody": "Email content with pickup/delivery details..."
}
```

## Testing

Use the provided `test-email-sample.json` file to test the API manually:

```bash
curl -X POST http://localhost:3000/hit-mastra \
  -H "Content-Type: application/json" \
  -d @test-email-sample.json
```

## Project Structure

```
src/
├── config/
│   ├── db.ts                           # MongoDB connection helpers
│   └── env.ts                          # Environment parsing & validation
├── mastra/
│   ├── agents/
│   │   └── logistics-agent.ts          # AI agent for logistics processing
│   ├── prompts/
│   │   └── logistics-system-v1.md      # System prompt for AI agent
│   └── tools/                          # Tool implementations
├── public/
│   ├── auth.html                       # Plain HTML login page
│   ├── auth-error.html                 # Error splash for OAuth issues
│   └── auth-success.html               # Success splash post-auth
├── repositories/
│   └── user-repository.ts              # MongoDB repositories
├── services/
│   ├── gmail-watcher.ts                # Gmail webhook + processing pipeline
│   ├── google-auth-service.ts          # OAuth helpers
│   └── state-manager.ts                # CSRF state token manager
└── server.ts                           # Main Express server
```

## Error Handling

- Input validation for required fields
- Graceful handling of AI parsing errors
- Fallback to default structure on failures
- Comprehensive error logging

## Environment Variables

- `PORT`: Server port (default: 3000)
- `OPENROUTER_API_KEY`: OpenRouter API key for Mastra model access
- `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`: OAuth credentials
- `GOOGLE_REDIRECT_URI`: Must match the OAuth client configuration
- `GOOGLE_PUBSUB_TOPIC`: Fully-qualified Pub/Sub topic name for Gmail push notifications
- `PUBSUB_VERIFICATION_TOKEN`: Optional shared secret appended to the webhook URL
- `MONGODB_URI`, `MONGODB_DB_NAME`: MongoDB connection details
- `GMAIL_LABEL`: Gmail label monitored for new messages (default `ii`)
