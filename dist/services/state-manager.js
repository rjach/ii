import crypto from "crypto";
const STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const stateStore = new Map();
export function createState() {
    pruneExpiredStates();
    const state = crypto.randomUUID();
    stateStore.set(state, Date.now());
    return state;
}
export function validateAndConsumeState(state) {
    if (!state) {
        return false;
    }
    pruneExpiredStates();
    const createdAt = stateStore.get(state);
    if (!createdAt) {
        return false;
    }
    stateStore.delete(state);
    return Date.now() - createdAt <= STATE_TTL_MS;
}
function pruneExpiredStates() {
    const now = Date.now();
    for (const [state, createdAt] of stateStore.entries()) {
        if (now - createdAt > STATE_TTL_MS) {
            stateStore.delete(state);
        }
    }
}
