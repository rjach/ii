import axios from "axios";

const API_BASE_URL = import.meta.env.VITE_API_URL || "http://localhost:3000";

export const api = axios.create({
  baseURL: API_BASE_URL,
  headers: {
    "Content-Type": "application/json",
  },
});

// Dashboard Stats
export interface DashboardStats {
  totalLoads: number;
  activeLoads: number;
  totalStatusUpdates: number;
  totalPODs: number;
  totalUsers: number;
  totalProcessedEmails: number;
  loadsByStatus: Array<{ status: string; count: number }>;
}

export const getDashboardStats = async (): Promise<DashboardStats> => {
  const response = await api.get<DashboardStats>("/api/dashboard/stats");

  return response.data;
};

// Loads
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

export interface Load {
  _id: string;
  loadId: string;
  userId?: string;
  emailId?: string;
  carrierRate: string;
  equipmentType: string;
  equipmentSize: string;
  loadStops: LoadStop[];
  status: string;
  createdAt: string;
  updatedAt: string;
}

export const getLoads = async (params?: {
  limit?: number;
  skip?: number;
  status?: string;
}): Promise<Load[]> => {
  const response = await api.get<Load[]>("/api/loads", { params });

  return response.data;
};

export const getLoad = async (loadId: string): Promise<Load> => {
  const response = await api.get<Load>(`/api/loads/${loadId}`);

  return response.data;
};

// Status Updates
export interface StatusUpdate {
  _id: string;
  updateId: string;
  loadId: string;
  userId?: string;
  emailId?: string;
  status: string;
  location?: string;
  estimatedArrival?: string;
  notes?: string;
  driverName?: string;
  driverPhone?: string;
  previousStatus?: string;
  createdAt: string;
}

export const getStatusUpdates = async (params?: {
  limit?: number;
  skip?: number;
  loadId?: string;
}): Promise<StatusUpdate[]> => {
  const response = await api.get<StatusUpdate[]>("/api/status-updates", {
    params,
  });

  return response.data;
};

// PODs
export interface POD {
  _id: string;
  podId: string;
  loadId: string;
  userId?: string;
  emailId?: string;
  podUrl: string;
  status: string;
  processedAt: string;
  createdAt: string;
}

export const getPODs = async (params?: {
  limit?: number;
  skip?: number;
  loadId?: string;
}): Promise<POD[]> => {
  const response = await api.get<POD[]>("/api/pods", { params });

  return response.data;
};

// Processed Emails
export interface ProcessedEmail {
  _id: string;
  userId: string;
  messageId: string;
  subject?: string;
  snippet?: string;
  processedAt: string;
  agentResult?: unknown;
}

export const getProcessedEmails = async (params?: {
  limit?: number;
  skip?: number;
}): Promise<ProcessedEmail[]> => {
  const response = await api.get<ProcessedEmail[]>("/api/processed-emails", {
    params,
  });

  return response.data;
};

// Users
export interface User {
  _id: string;
  email: string;
  displayName?: string;
  labelName: string;
  createdAt: string;
  updatedAt: string;
  lastSyncedAt?: string;
}

export const getUsers = async (): Promise<User[]> => {
  const response = await api.get<User[]>("/api/users");

  return response.data;
};
