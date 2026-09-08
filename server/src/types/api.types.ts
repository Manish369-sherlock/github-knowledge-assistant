/**
 * Shared API response types and interfaces.
 */

export interface ApiSuccessResponse<T = unknown> {
  success: true;
  data?: T;
  [key: string]: unknown;
}

export interface ApiErrorDetail {
  code: string;
  message: string;
}

export interface ApiErrorResponse {
  success: false;
  message: string;
  error?: ApiErrorDetail | string;
}

export interface HealthResponse {
  success: true;
  service: string;
  status: "healthy";
  uptime: number;
  environment: string;
  timestamp: string;
  memory: {
    heapUsedMb: number;
    heapTotalMb: number;
    rssMb: number;
  };
  repositories: {
    count: number;
    totalChunks: number;
    totalVectors: number;
  };
}

export interface ReadinessResponse {
  success: boolean;
  status: "ready" | "not_ready";
  timestamp: string;
  storage: "connected" | "unavailable";
  message?: string;
}
