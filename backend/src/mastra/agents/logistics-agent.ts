import { Agent } from "@mastra/core/agent";
import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import fs from "fs";
import path from "path";
import { loadCreationTool } from "../tools/load-creation-tool.js";
import { loadStatusTool } from "../tools/load-status-tool.js";
import { podProcessingTool } from "../tools/pod-processing-tool.js";

// Synchronously read the logistics system prompt
const logisticsSystemPrompt = fs.readFileSync(
  path.resolve(import.meta.dirname, "../prompts/logistics-system-v1.md"),
  "utf8"
);

// OpenRouter API key is read by the provider via env OPENROUTER_API_KEY
const openrouter = createOpenRouter({
  apiKey:
    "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",
});

export interface LogisticsData {
  carrierRate: string;
  equipmentType: string;
  equipmentSize: string;
  loadStops: LoadStop[];
}

export interface LoadStop {
  locationType: string;
  companyName: string;
  pickndropDateFrom: string;
  pickndropTimeTo: string;
  isAppointment: boolean;
  appointmentName: string;
  appointmentPhone: string;
  appointmentTime: string;
  pickupPoNumber: string;
  blindShipment: boolean;
  loadDescription: string;
  preferences: string;
  address: string;
  commodities: string[];
}

export const logisticsAgent = new Agent({
  name: "3PL Logistics Email Processor",
  description:
    "AI agent specialized in processing emails for 3PL logistics companies with tools for load creation, POD processing, and status updates.",
  instructions: logisticsSystemPrompt,
  model: openrouter("google/gemini-2.0-flash-001"),
  tools: {
    load_creation: loadCreationTool,
    pod_processing: podProcessingTool,
    load_status_update: loadStatusTool,
  },
});

export async function processLogisticsEmail(
  emailSubject: string,
  emailBody: string
): Promise<any> {
  try {
    // Combine subject and body into a structured prompt
    const prompt = `Please analyze the following email and determine the appropriate action:

SUBJECT: ${emailSubject}

BODY: ${emailBody}

Based on the email content, select and use the appropriate tool:
- Use load_creation for new shipment requests, rate confirmations, or booking information
- Use pod_processing for delivery confirmations, POD notifications, or completion reports (especially when load IDs like LD111 are mentioned)
- Use load_status_update for status updates, tracking information, or driver updates

Extract all relevant information and call the appropriate tool with the correct parameters.`;

    // Generate response from the agent (this will include tool calls)
    const response = await logisticsAgent.generate(prompt);

    console.log("Agent response:", JSON.stringify(response, null, 2));

    // Check if tools were used
    if (response.toolResults && response.toolResults.length > 0) {
      // Return the tool execution results
      const toolResults = response.toolResults.map((toolResult) => ({
        tool: toolResult.payload.toolName,
        result: toolResult.payload.result,
        success: (toolResult.payload.result as any)?.success || false,
      }));

      return {
        success: true,
        action: "tool_executed",
        toolResults,
        message: "Email processed successfully",
        rawResponse: response.text,
      };
    } else {
      // Fallback: try to parse as JSON if no tools were used
      try {
        const jsonMatch = response.text.match(/\{[\s\S]*\}/);
        if (jsonMatch) {
          const parsedData = JSON.parse(jsonMatch[0]);
          return {
            success: true,
            action: "data_extracted",
            data: parsedData,
            message: "Email processed - extracted structured data",
            rawResponse: response.text,
          };
        }
      } catch (parseError) {
        console.error("Failed to parse response:", parseError);
      }

      // Return the raw response if no tools used and no JSON found
      return {
        success: false,
        action: "text_response",
        message: "Email processed but no specific action taken",
        rawResponse: response.text,
      };
    }
  } catch (error) {
    console.error("Error processing logistics email:", error);

    return {
      success: false,
      action: "error",
      error: error instanceof Error ? error.message : "Unknown error",
      message: "Failed to process email",
    };
  }
}
