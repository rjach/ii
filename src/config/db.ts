import { MongoClient, type Db } from "mongodb";
import env from "./env.js";

let client: MongoClient | null = null;
let database: Db | null = null;
let clientPromise: Promise<MongoClient> | null = null;

export async function connectToDatabase(): Promise<Db> {
  if (database) {
    return database;
  }

  if (!client) {
    client = new MongoClient(env.MONGODB_URI, {
      monitorCommands: false,
      serverSelectionTimeoutMS: 3_000,
    });
  }

  if (!clientPromise) {
    clientPromise = client.connect();
  }

  await clientPromise;

  database = client.db(env.MONGODB_DB_NAME);
  return database;
}

export function getDatabase(): Db {
  if (!database) {
    throw new Error(
      "Database connection has not been established. Call connectToDatabase() first."
    );
  }
  return database;
}

export async function disconnectFromDatabase(): Promise<void> {
  if (client) {
    await client.close();
    client = null;
    database = null;
    clientPromise = null;
  }
}
