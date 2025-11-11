# Mastra Inbox Intellect POC - 3PL Logistics Email Processor

This is a Node.js server that processes logistics emails using Mastra AI agents to extract structured data for 3PL (Third-Party Logistics) companies.

## Features

- **Email Processing**: Analyzes email subjects and bodies to extract logistics information
- **AI-Powered**: Uses Mastra framework with OpenRouter AI provider (Google Gemini 2.0 Flash)
- **Structured Output**: Returns standardized JSON format for logistics data
- **Express Server**: RESTful API with proper error handling and validation

## Setup

1. **Install Dependencies**
   ```bash
   npm install
   ```

2. **Environment Configuration**
   - Copy `.env` file and add your OpenRouter API key:
   ```
   OPENROUTER_API_KEY=your_openrouter_api_key_here
   PORT=3000
   ```

3. **Start Development Server**
   ```bash
   npm run dev
   ```

4. **Build for Production**
   ```bash
   npm run build
   npm start
   ```

## API Endpoints

### POST /hit-mastra
Processes logistics emails and extracts structured data.

**Request Body:**
```json
{
  "emailSubject": "Load Confirmation - Chicago to Atlanta - Dry Van 53ft",
  "emailBody": "Email content with pickup/delivery details..."
}
```

**Response Format:**
```json
{
  "carrierRate": "$1,850.00",
  "equipmentType": "Dry Van",
  "equipmentSize": "53ft",
  "loadStops": [
    {
      "locationType": "Pickup",
      "companyName": "ABC Manufacturing Inc",
      "pickndropDateFrom": "2024-01-15",
      "pickndropTimeTo": "16:00",
      "isAppointment": true,
      "appointmentName": "John Smith",
      "appointmentPhone": "(555) 123-4567",
      "appointmentTime": "10:00",
      "pickupPoNumber": "PO-789456",
      "blindShipment": false,
      "loadDescription": "Electronics, Computer Components",
      "preferences": "Handle with care, no stacking",
      "address": "1234 Industrial Drive, Chicago, IL 60601",
      "commodities": ["Electronics", "Computer Components"]
    },
    {
      "locationType": "Delivery",
      "companyName": "XYZ Distribution Center",
      "pickndropDateFrom": "2024-01-17",
      "pickndropTimeTo": "17:00",
      "isAppointment": false,
      "appointmentName": "",
      "appointmentPhone": "(555) 987-6543",
      "appointmentTime": "",
      "pickupPoNumber": "",
      "blindShipment": false,
      "loadDescription": "Electronics, Computer Components",
      "preferences": "",
      "address": "5678 Warehouse Blvd, Atlanta, GA 30309",
      "commodities": ["Electronics", "Computer Components"]
    }
  ]
}
```

### GET /health
Health check endpoint.

### GET /
Welcome message and service information.

## Testing

Use the provided `test-email-sample.json` file to test the API:

```bash
curl -X POST http://localhost:3000/hit-mastra \
  -H "Content-Type: application/json" \
  -d @test-email-sample.json
```

## Project Structure

```
src/
├── server.ts                           # Main Express server
└── mastra/
    ├── agents/
    │   └── logistics-agent.ts          # AI agent for logistics processing
    ├── prompts/
    │   └── logistics-system-v1.md      # System prompt for AI agent
    └── tools/                          # Future tool implementations
```

## Data Extraction Capabilities

The AI agent can extract:

- **Carrier Information**: Rates, pricing
- **Equipment Details**: Type (Dry Van, Reefer, etc.), size (53ft, 48ft, etc.)
- **Load Stops**: Pickup and delivery locations with full details
- **Contact Information**: Names, phone numbers, appointment details
- **Special Requirements**: Handling preferences, blind shipments
- **Commodities**: Types of goods being transported
- **Dates & Times**: Pickup/delivery windows, appointment times

## Error Handling

- Input validation for required fields
- Graceful handling of AI parsing errors
- Fallback to default structure on failures
- Comprehensive error logging

## Environment Variables

- `OPENROUTER_API_KEY`: Required for AI model access
- `PORT`: Server port (default: 3000)

## Dependencies

- **@mastra/core**: Mastra AI framework
- **@openrouter/ai-sdk-provider**: OpenRouter AI provider
- **express**: Web framework
- **dotenv**: Environment variable management
- **typescript**: TypeScript support
