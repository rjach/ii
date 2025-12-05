import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { createLoad } from "../../repositories/load-repository.js";

export interface LoadCreationData {
  carrierRate: string;
  equipmentType: string;
  equipmentSize: string;
  loadStops: LoadStop[];
}

export interface LoadStop {
  locationType: string;
  companyName: string;
  pickndropDateFrom?: string;
  pickndropTimeTo?: string;
  isAppointment?: boolean;
  appointmentName?: string;
  appointmentPhone?: string;
  appointmentTime?: string;
  pickupPoNumber?: string;
  blindShipment?: boolean;
  loadDescription?: string;
  preferences?: string;
  address: string;
  commodities?: string[];
}

export const loadCreationTool = createTool({
  id: "load_creation",
  description:
    "Creates a new load/shipment in the system with pickup and delivery details",
  inputSchema: z.object({
    carrierRate: z
      .string()
      .optional()
      .describe("The carrier rate for this load (e.g., '$1,500.00')"),
    equipmentType: z
      .string()
      .describe(
        "Type of equipment needed (e.g., 'Dry Van', 'Reefer', 'Flatbed')"
      ),
    equipmentSize: z
      .string()
      .optional()
      .describe("Size of equipment (e.g., '53ft', '48ft', '20ft')"),
    loadStops: z
      .array(
        z.object({
          locationType: z
            .string()
            .describe("Type of location: 'Pickup' or 'Delivery'"),
          companyName: z
            .string()
            .describe("Name of the company at this location"),
          pickndropDateFrom: z
            .string()
            .optional()
            .describe(
              "Start date for pickup/delivery window (YYYY-MM-DD format)"
            ),
          pickndropTimeTo: z
            .string()
            .nullable()
            .optional()
            .describe("End time for pickup/delivery window (HH:MM format)"),
          isAppointment: z
            .boolean()
            .optional()
            .describe("Whether an appointment is required"),
          appointmentName: z
            .string()
            .optional()
            .describe("Contact name for appointment"),
          appointmentPhone: z
            .string()
            .optional()
            .describe("Contact phone for appointment"),
          appointmentTime: z
            .string()
            .optional()
            .describe("Specific appointment time (HH:MM format)"),
          pickupPoNumber: z
            .string()
            .optional()
            .describe("Purchase order number"),
          blindShipment: z
            .boolean()
            .optional()
            .describe("Whether this is a blind shipment"),
          loadDescription: z
            .string()
            .optional()
            .describe("Description of the load/cargo"),
          preferences: z
            .string()
            .optional()
            .describe("Special handling preferences or requirements"),
          address: z.string().describe("Full address of the location"),
          commodities: z
            .array(z.string())
            .optional()
            .describe("Array of commodities/products being shipped"),
        })
      )
      .describe("Array of load stops (pickup and delivery locations)"),
  }),
  execute: async ({ context }) => {
    try {
      // Generate a unique load ID
      const loadId = `LD${Date.now().toString().slice(-6)}`;

      console.log(`Creating new load: ${loadId}`);
      console.log(
        `Equipment: ${context.equipmentType} ${context.equipmentSize || ""}`
      );
      console.log(`Rate: ${context.carrierRate || "Not specified"}`);
      console.log(`Stops: ${context.loadStops.length}`);

      // Save to database
      const load = await createLoad({
        loadId,
        carrierRate: context.carrierRate || "",
        equipmentType: context.equipmentType,
        equipmentSize: context.equipmentSize || "",
        loadStops: context.loadStops as LoadStop[],
        status: "Created",
      });

      const loadData = {
        loadId: load.loadId,
        status: load.status,
        createdAt: load.createdAt.toISOString(),
        carrierRate: load.carrierRate,
        equipmentType: load.equipmentType,
        equipmentSize: load.equipmentSize,
        loadStops: load.loadStops,
      };

      console.log("Load created successfully:", loadId);

      return {
        success: true,
        loadId,
        message: `Load ${loadId} created successfully with ${
          context.loadStops?.length || 0
        } stops`,
        data: loadData,
      };
    } catch (error) {
      console.error("Error creating load:", error);
      return {
        success: false,
        error: "Failed to create load",
        message: error instanceof Error ? error.message : "Unknown error",
      };
    }
  },
});
