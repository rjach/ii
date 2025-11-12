import { createTool } from "@mastra/core/tools";
import { z } from "zod";
export const loadStatusTool = createTool({
    id: "load_status_update",
    description: "Updates the status of an existing load/shipment with tracking information",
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
            console.log(`Updating status for load: ${context.loadId} to ${context.status}`);
            // Validate load ID format
            if (!context.loadId.match(/^LD\d+$/)) {
                throw new Error("Invalid load ID format. Expected format: LD followed by numbers (e.g., LD111)");
            }
            // Create status update record
            const statusUpdate = {
                updateId: `SU${Date.now().toString().slice(-6)}`,
                loadId: context.loadId,
                status: context.status,
                timestamp: new Date().toISOString(),
            };
            // In a real implementation, this would:
            // 1. Update load status in database
            // 2. Log status history
            // 3. Send notifications to customers
            // 4. Update ETA calculations
            // 5. Trigger automated workflows based on status
            console.log("Status updated successfully:", JSON.stringify(statusUpdate, null, 2));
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
                    notifications.push("Load is experiencing delays - customer notification required");
                    break;
                case "Exception":
                    notifications.push("Load has an exception - immediate attention required");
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
        }
        catch (error) {
            console.error("Error updating load status:", error);
            return {
                success: false,
                error: "Failed to update load status",
                message: error instanceof Error ? error.message : "Unknown error",
            };
        }
    },
});
