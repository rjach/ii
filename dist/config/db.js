import { MongoClient } from "mongodb";
import env from "./env.js";
let client = null;
let database = null;
let clientPromise = null;
export async function connectToDatabase() {
    if (database) {
        return database;
    }
    if (!client) {
        client = new MongoClient(env.MONGODB_URI, {
            monitorCommands: false,
            serverSelectionTimeoutMS: 3000,
        });
    }
    if (!clientPromise) {
        clientPromise = client.connect();
    }
    await clientPromise;
    database = client.db(env.MONGODB_DB_NAME);
    return database;
}
export function getDatabase() {
    if (!database) {
        throw new Error("Database connection has not been established. Call connectToDatabase() first.");
    }
    return database;
}
export async function disconnectFromDatabase() {
    if (client) {
        await client.close();
        client = null;
        database = null;
        clientPromise = null;
    }
}
