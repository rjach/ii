import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import {
  createPOD,
  getLoadByLoadId,
  updateLoadStatus,
} from "../../repositories/load-repository.js";

export interface PODData {
  loadId: string;
  podUrl: string;
}

export const podProcessingTool = createTool({
  id: "pod_processing",
  description:
    "Processes Proof of Delivery (POD) information for completed shipments",
  inputSchema: z.object({
    loadId: z
      .string()
      .describe(
        "The load ID for which POD is being processed (e.g., 'LD111', 'LD123456')"
      ),
    podUrl: z.string().describe("URL of the POD"),
  }),
  execute: async ({ context }) => {
    try {
      console.log(`Processing POD for load: ${context.loadId}`);

      // Validate load ID format
      if (!context.loadId.match(/^LD\d+$/)) {
        throw new Error(
          "Invalid load ID format. Expected format: LD followed by numbers (e.g., LD111)"
        );
      }

      // Verify load exists
      const existingLoad = await getLoadByLoadId(context.loadId);
      if (!existingLoad) {
        throw new Error(`Load ${context.loadId} not found`);
      }

      // Update the load status to "Delivered"
      await updateLoadStatus(context.loadId, "Delivered");

      // Create POD record
      const podId = `POD${Date.now().toString().slice(-6)}`;
      const pod = await createPOD({
        podId,
        loadId: context.loadId,
        podUrl: context.podUrl,
        status: "Completed",
      });

      const podData = {
        podId: pod.podId,
        loadId: pod.loadId,
        podUrl: pod.podUrl,
        processedAt: pod.processedAt.toISOString(),
        status: pod.status,
      };

      console.log("POD processed successfully:", podId);

      return {
        success: true,
        loadId: context.loadId,
        message: `POD processed successfully for load ${context.loadId}. Status updated to Delivered.`,
        data: podData,
      };
    } catch (error) {
      console.error("Error processing POD:", error);
      return {
        success: false,
        error: "Failed to process POD",
        message: error instanceof Error ? error.message : "Unknown error",
      };
    }
  },
});
