import { type Collection, type Document, ObjectId, type WithId } from "mongodb";
import { connectToDatabase } from "../config/db.js";
import type { LoadStop } from "../mastra/tools/load-creation-tool.js";

export interface LoadDocument extends Document {
  _id?: ObjectId;
  loadId: string;
  userId?: ObjectId;
  emailId?: string;
  carrierRate: string;
  equipmentType: string;
  equipmentSize: string;
  loadStops: LoadStop[];
  status: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface LoadStatusUpdateDocument extends Document {
  _id?: ObjectId;
  updateId: string;
  loadId: string;
  userId?: ObjectId;
  emailId?: string;
  status: string;
  location?: string;
  estimatedArrival?: string;
  notes?: string;
  driverName?: string;
  driverPhone?: string;
  previousStatus?: string;
  createdAt: Date;
}

export interface PODDocument extends Document {
  _id?: ObjectId;
  podId: string;
  loadId: string;
  userId?: ObjectId;
  emailId?: string;
  podUrl: string;
  status: string;
  processedAt: Date;
  createdAt: Date;
}

export interface CreateLoadInput {
  loadId: string;
  userId?: ObjectId;
  emailId?: string;
  carrierRate: string;
  equipmentType: string;
  equipmentSize: string;
  loadStops: LoadStop[];
  status?: string;
}

export interface CreateStatusUpdateInput {
  updateId: string;
  loadId: string;
  userId?: ObjectId;
  emailId?: string;
  status: string;
  location?: string;
  estimatedArrival?: string;
  notes?: string;
  driverName?: string;
  driverPhone?: string;
  previousStatus?: string;
}

export interface CreatePODInput {
  podId: string;
  loadId: string;
  userId?: ObjectId;
  emailId?: string;
  podUrl: string;
  status?: string;
}

let indexesReady = false;

async function getLoadsCollection(): Promise<Collection<LoadDocument>> {
  const db = await connectToDatabase();
  await ensureIndexes(db);
  return db.collection<LoadDocument>("loads");
}

async function getStatusUpdatesCollection(): Promise<
  Collection<LoadStatusUpdateDocument>
> {
  const db = await connectToDatabase();
  await ensureIndexes(db);
  return db.collection<LoadStatusUpdateDocument>("loadStatusUpdates");
}

async function getPODsCollection(): Promise<Collection<PODDocument>> {
  const db = await connectToDatabase();
  await ensureIndexes(db);
  return db.collection<PODDocument>("pods");
}

async function ensureIndexes(
  db: Awaited<ReturnType<typeof connectToDatabase>>
) {
  if (indexesReady) {
    return;
  }

  await Promise.all([
    db
      .collection<LoadDocument>("loads")
      .createIndex(
        { loadId: 1 },
        { unique: true, name: "loads_load_id_unique" }
      ),
    db
      .collection<LoadDocument>("loads")
      .createIndex({ userId: 1 }, { name: "loads_user_id_index" }),
    db
      .collection<LoadDocument>("loads")
      .createIndex({ status: 1 }, { name: "loads_status_index" }),
    db
      .collection<LoadDocument>("loads")
      .createIndex({ createdAt: -1 }, { name: "loads_created_at_index" }),
    db
      .collection<LoadStatusUpdateDocument>("loadStatusUpdates")
      .createIndex(
        { loadId: 1, createdAt: -1 },
        { name: "status_updates_load_id_created_at_index" }
      ),
    db
      .collection<LoadStatusUpdateDocument>("loadStatusUpdates")
      .createIndex(
        { updateId: 1 },
        { unique: true, name: "status_updates_update_id_unique" }
      ),
    db
      .collection<PODDocument>("pods")
      .createIndex({ podId: 1 }, { unique: true, name: "pods_pod_id_unique" }),
    db
      .collection<PODDocument>("pods")
      .createIndex({ loadId: 1 }, { name: "pods_load_id_index" }),
  ]);

  indexesReady = true;
}

export async function createLoad(
  input: CreateLoadInput
): Promise<WithId<LoadDocument>> {
  const collection = await getLoadsCollection();
  const now = new Date();

  const load = await collection.insertOne({
    loadId: input.loadId,
    userId: input.userId,
    emailId: input.emailId,
    carrierRate: input.carrierRate,
    equipmentType: input.equipmentType,
    equipmentSize: input.equipmentSize,
    loadStops: input.loadStops,
    status: input.status || "Created",
    createdAt: now,
    updatedAt: now,
  });

  const inserted = await collection.findOne({ _id: load.insertedId });
  if (!inserted) {
    throw new Error("Failed to create load");
  }

  return inserted;
}

export async function getLoadByLoadId(
  loadId: string
): Promise<WithId<LoadDocument> | null> {
  const collection = await getLoadsCollection();
  return collection.findOne({ loadId });
}

export async function getAllLoads(options?: {
  limit?: number;
  skip?: number;
  status?: string;
  userId?: ObjectId;
}): Promise<WithId<LoadDocument>[]> {
  const collection = await getLoadsCollection();
  const filter: any = {};

  if (options?.status) {
    filter.status = options.status;
  }

  if (options?.userId) {
    filter.userId = options.userId;
  }

  let query = collection.find(filter).sort({ createdAt: -1 });

  if (options?.skip) {
    query = query.skip(options.skip);
  }

  if (options?.limit) {
    query = query.limit(options.limit);
  }

  return query.toArray();
}

export async function updateLoadStatus(
  loadId: string,
  status: string
): Promise<void> {
  const collection = await getLoadsCollection();
  await collection.updateOne(
    { loadId },
    {
      $set: {
        status,
        updatedAt: new Date(),
      },
    }
  );
}

export async function createStatusUpdate(
  input: CreateStatusUpdateInput
): Promise<WithId<LoadStatusUpdateDocument>> {
  const collection = await getStatusUpdatesCollection();
  const now = new Date();

  const statusUpdate = await collection.insertOne({
    updateId: input.updateId,
    loadId: input.loadId,
    userId: input.userId,
    emailId: input.emailId,
    status: input.status,
    location: input.location,
    estimatedArrival: input.estimatedArrival,
    notes: input.notes,
    driverName: input.driverName,
    driverPhone: input.driverPhone,
    previousStatus: input.previousStatus,
    createdAt: now,
  });

  const inserted = await collection.findOne({ _id: statusUpdate.insertedId });
  if (!inserted) {
    throw new Error("Failed to create status update");
  }

  return inserted;
}

export async function getStatusUpdatesByLoadId(
  loadId: string
): Promise<WithId<LoadStatusUpdateDocument>[]> {
  const collection = await getStatusUpdatesCollection();
  return collection.find({ loadId }).sort({ createdAt: -1 }).toArray();
}

export async function getAllStatusUpdates(options?: {
  limit?: number;
  skip?: number;
  loadId?: string;
}): Promise<WithId<LoadStatusUpdateDocument>[]> {
  const collection = await getStatusUpdatesCollection();
  const filter: any = {};

  if (options?.loadId) {
    filter.loadId = options.loadId;
  }

  let query = collection.find(filter).sort({ createdAt: -1 });

  if (options?.skip) {
    query = query.skip(options.skip);
  }

  if (options?.limit) {
    query = query.limit(options.limit);
  }

  return query.toArray();
}

export async function createPOD(
  input: CreatePODInput
): Promise<WithId<PODDocument>> {
  const collection = await getPODsCollection();
  const now = new Date();

  const pod = await collection.insertOne({
    podId: input.podId,
    loadId: input.loadId,
    userId: input.userId,
    emailId: input.emailId,
    podUrl: input.podUrl,
    status: input.status || "Completed",
    processedAt: now,
    createdAt: now,
  });

  const inserted = await collection.findOne({ _id: pod.insertedId });
  if (!inserted) {
    throw new Error("Failed to create POD");
  }

  return inserted;
}

export async function getPODByLoadId(
  loadId: string
): Promise<WithId<PODDocument> | null> {
  const collection = await getPODsCollection();
  return collection.findOne({ loadId });
}

export async function getAllPODs(options?: {
  limit?: number;
  skip?: number;
  loadId?: string;
}): Promise<WithId<PODDocument>[]> {
  const collection = await getPODsCollection();
  const filter: any = {};

  if (options?.loadId) {
    filter.loadId = options.loadId;
  }

  let query = collection.find(filter).sort({ createdAt: -1 });

  if (options?.skip) {
    query = query.skip(options.skip);
  }

  if (options?.limit) {
    query = query.limit(options.limit);
  }

  return query.toArray();
}

export async function getDashboardStats() {
  const loadsCollection = await getLoadsCollection();
  const statusUpdatesCollection = await getStatusUpdatesCollection();
  const podsCollection = await getPODsCollection();
  const db = await connectToDatabase();
  const usersCollection = db.collection("users");
  const processedEmailsCollection = db.collection("processedEmails");

  const [
    totalLoads,
    activeLoads,
    totalStatusUpdates,
    totalPODs,
    totalUsers,
    totalProcessedEmails,
    loadsByStatus,
  ] = await Promise.all([
    loadsCollection.countDocuments(),
    loadsCollection.countDocuments({
      status: { $nin: ["Delivered", "Cancelled"] },
    }),
    statusUpdatesCollection.countDocuments(),
    podsCollection.countDocuments(),
    usersCollection.countDocuments(),
    processedEmailsCollection.countDocuments(),
    loadsCollection
      .aggregate([
        {
          $group: {
            _id: "$status",
            count: { $sum: 1 },
          },
        },
      ])
      .toArray(),
  ]);

  return {
    totalLoads,
    activeLoads,
    totalStatusUpdates,
    totalPODs,
    totalUsers,
    totalProcessedEmails,
    loadsByStatus: loadsByStatus.map((item) => ({
      status: item._id,
      count: item.count,
    })),
  };
}
