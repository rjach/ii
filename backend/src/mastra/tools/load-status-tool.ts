import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import {
  createStatusUpdate,
  getLoadByLoadId,
  updateLoadStatus,
} from "../../repositories/load-repository.js";

export interface LoadStatusUpdate {
  loadId: string;
  status: string;
  location?: string;
  estimatedArrival?: string;
  notes?: string;
  driverName?: string;
  driverPhone?: string;
}

export const loadStatusTool = createTool({
  id: "load_status_update",
  description:
    "Updates the status of an existing load/shipment with tracking information",
  inputSchema: z.object({
    loadId: z
      .string()
      .describe("The load ID to update (e.g., 'LD111', 'LD123456')"),
    status: z
      .enum([
        "Dispatched",
        "Picked Up",
        "In Transit",
        "At Delivery",
        "Delivered",
        "Delayed",
        "Exception",
        "Cancelled",
      ])
      .describe("Current status of the load"),
  }),
  execute: async ({ context }) => {
    try {
      console.log(
        `Updating status for load: ${context.loadId} to ${context.status}`
      );

      // Validate load ID format
      if (!context.loadId.match(/^LD\d+$/)) {
        throw new Error(
          "Invalid load ID format. Expected format: LD followed by numbers (e.g., LD111)"
        );
      }

      // Get existing load to get previous status
      const existingLoad = await getLoadByLoadId(context.loadId);
      const previousStatus = existingLoad?.status;

      // Update load status
      await updateLoadStatus(context.loadId, context.status);

      // Create status update record
      const updateId = `SU${Date.now().toString().slice(-6)}`;
      const statusUpdateDoc = await createStatusUpdate({
        updateId,
        loadId: context.loadId,
        status: context.status,
        previousStatus,
      });

      const statusUpdate = {
        updateId: statusUpdateDoc.updateId,
        loadId: statusUpdateDoc.loadId,
        status: statusUpdateDoc.status,
        timestamp: statusUpdateDoc.createdAt.toISOString(),
        previousStatus: statusUpdateDoc.previousStatus,
      };

      console.log("Status updated successfully:", updateId);

      // Generate appropriate notifications based on status
      const notifications = [];
      switch (context.status) {
        case "Picked Up":
          notifications.push("Load has been picked up and is now in transit");
          break;
        case "Delivered":
          notifications.push("Load has been successfully delivered");
          break;
        case "Delayed":
          notifications.push(
            "Load is experiencing delays - customer notification required"
          );
          break;
        case "Exception":
          notifications.push(
            "Load has an exception - immediate attention required"
          );
          break;
      }

      return {
        success: true,
        loadId: context.loadId,
        status: context.status,
        message: `Load ${context.loadId} status updated to: ${context.status}`,
        data: statusUpdate,
        notifications,
      };
    } catch (error) {
      console.error("Error updating load status:", error);
      return {
        success: false,
        error: "Failed to update load status",
        message: error instanceof Error ? error.message : "Unknown error",
      };
    }
  },
});
