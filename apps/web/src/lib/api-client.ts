import {
  formatUserFacingError,
  UserFacingError,
  getAuthErrorMessage,
  AuthErrorInfo,
} from './user-facing-errors';
export { formatUserFacingError, getAuthErrorMessage };
export type { UserFacingError, AuthErrorInfo };
import axios, { AxiosError, InternalAxiosRequestConfig } from 'axios';
import { toast } from 'sonner';
import { useAuthStore } from '../store/auth-store';

const defaultApiUrl =
  typeof window !== 'undefined' ? '/api/v1' : 'http://localhost:4000/api/v1';
const API_URL =
  typeof window !== 'undefined' &&
    (process.env.NEXT_PUBLIC_API_URL === 'http://localhost:4000/api/v1' ||
      !process.env.NEXT_PUBLIC_API_URL)
    ? '/api/v1'
    : process.env.NEXT_PUBLIC_API_URL || defaultApiUrl;

// ── Helpers ─────────────────────────────────────────────────────────────────

/** Read a cookie value by name from document.cookie (browser-only). */
function getCookie(name: string): string | null {
  if (typeof document === 'undefined') return null;
  const match = document.cookie
    .split('; ')
    .find((row) => row.startsWith(`${name}=`));
  return match ? decodeURIComponent(match.split('=')[1]) : null;
}

/** Generate a RFC 4122-compliant v4 UUID for correlation IDs. */
function generateCorrelationId(): string {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0'))
      .join('')
      .replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
  }
  return 'corr-' + Date.now().toString(36);
}

/**
 * Validates and sanitizes a return URL to prevent open redirect vulnerabilities.
 * Only relative internal paths are permitted. Protocol-relative URLs (//)
 * and backslash variants (/\) are strictly rejected.
 */
export function getSafeInternalDestination(targetUrl?: string | null): string {
  if (!targetUrl || typeof targetUrl !== 'string') return '/workspace';
  const trimmed = targetUrl.trim();
  // Must start with a single slash, cannot start with // or /\
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.startsWith('/\\')) {
    return '/workspace';
  }
  // Cannot contain protocol schemes like javascript:, data:, https:, http:
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
    return '/workspace';
  }
  // Do not redirect to /login itself to avoid redirect loops
  if (trimmed === '/login' || trimmed.startsWith('/login?')) {
    return '/workspace';
  }
  return trimmed;
}

/**
 * Centralized session expiry handler. Safely preserves the user's current
 * internal pathname and query parameters before redirecting to /login.
 */
export function handleSessionExpiry() {
  if (typeof window === 'undefined') return;
  try {
    useAuthStore.getState().logout();
    localStorage.removeItem('jest-auth-storage');
    sessionStorage.clear();
  } catch { }

  const currentPath = window.location.pathname + window.location.search;
  const safeDest = getSafeInternalDestination(currentPath);

  if (window.location.pathname !== '/login') {
    const encodedDest = encodeURIComponent(safeDest);
    window.location.href = `/login?reason=session_expired&returnUrl=${encodedDest}`;
  }
}

// ── Client ───────────────────────────────────────────────────────────────────

/**
 * EPIC-04: Unified authoritative API client.
 *
 * Features:
 * - HttpOnly cookie-based authentication (no token exposure to JS)
 * - Automatic 401 → silent refresh token rotation with request queue
 * - CSRF double-submit cookie (X-CSRF-Token header on mutating requests)
 * - Correlation ID header on every request (X-Correlation-ID)
 * - 30-second request timeout
 */
export const apiClient = axios.create({
  baseURL: API_URL,
  withCredentials: true,
  timeout: 30_000,
  headers: { 'Content-Type': 'application/json' },
});

// ── Request interceptor: correlation ID + CSRF ────────────────────────────

const STATE_MUTATING_METHODS = new Set(['post', 'put', 'patch', 'delete']);

apiClient.interceptors.request.use((config: InternalAxiosRequestConfig) => {
  // Attach a unique correlation ID to every outbound request for tracing.
  config.headers['X-Correlation-ID'] = generateCorrelationId();

  // CSRF double-submit: attach the csrf_token cookie value as a header for all
  // state-mutating requests. The backend guard validates this to prevent CSRF.
  const method = (config.method ?? 'get').toLowerCase();
  if (STATE_MUTATING_METHODS.has(method)) {
    const csrfToken = getCookie('csrf_token');
    if (csrfToken) {
      config.headers['X-CSRF-Token'] = csrfToken;
    }
  }

  // If sending FormData, remove Content-Type so browser automatically generates multipart boundary
  if (typeof FormData !== 'undefined' && config.data instanceof FormData) {
    if (config.headers) {
      delete (config.headers as any)['Content-Type'];
      if (typeof (config.headers as any).delete === 'function') {
        (config.headers as any).delete('Content-Type');
      }
    }
  }

  return config;
});

// ── Response interceptor: unwrap envelope + 401 refresh ──────────────────

let isRefreshing = false;
let failedQueue: Array<{
  resolve: (value?: unknown) => void;
  reject: (reason?: unknown) => void;
}> = [];

const processQueue = (error: AxiosError | null) => {
  failedQueue.forEach((promise) => {
    if (error) promise.reject(error);
    else promise.resolve();
  });
  failedQueue = [];
};

apiClient.interceptors.response.use(
  (response) => {
    // Transparently unwrap the standard { success: true, data: ..., meta: ... } envelope.
    if (
      response.data &&
      typeof response.data === 'object' &&
      'success' in response.data &&
      'data' in response.data
    ) {
      const payload = response.data.data;
      if (
        payload &&
        typeof payload === 'object' &&
        !Array.isArray(payload) &&
        payload.meta &&
        typeof payload.meta === 'object' &&
        ('total' in payload.meta || 'totalPages' in payload.meta)
      ) {
        response.data = {
          ...payload,
          total: payload.meta.total ?? (Array.isArray(payload.data) ? payload.data.length : 0),
          totalPages: payload.meta.totalPages ?? 1,
          page: payload.meta.page ?? 1,
          limit: payload.meta.limit ?? 25,
        };
      } else {
        response.data = payload;
      }
    }
    return response;
  },
  async (error: AxiosError) => {
    // Enrich error with request/correlation ID for downstream handlers
    const reqId =
      (error.response?.data as any)?.meta?.requestId ||
      (error.response?.headers?.['x-correlation-id'] as string) ||
      (error.config?.headers?.['X-Correlation-ID'] as string);
    if (reqId) {
      (error as any).requestId = reqId;
      (error as any).correlationId = reqId;
    }

    const originalRequest = error.config as InternalAxiosRequestConfig & {
      _retry?: boolean;
    };

    // Only attempt refresh for 401s on non-auth, non-retried requests outside /login.
    if (
      error.response?.status !== 401 ||
      !originalRequest ||
      originalRequest._retry ||
      originalRequest.url?.includes('/auth/login') ||
      originalRequest.url?.includes('/auth/refresh') ||
      (typeof window !== 'undefined' && window.location.pathname === '/login')
    ) {
      return Promise.reject(error);
    }

    if (isRefreshing) {
      // Queue concurrent requests until the in-flight refresh completes.
      return new Promise((resolve, reject) => {
        failedQueue.push({ resolve, reject });
      })
        .then(() => apiClient(originalRequest))
        .catch((err) => Promise.reject(err));
    }

    originalRequest._retry = true;
    isRefreshing = true;

    try {
      // The server rotates and sets both HttpOnly cookies on successful refresh.
      // The response body intentionally does not expose either token to JS.
      await axios.post(`${API_URL}/auth/refresh`, {}, { withCredentials: true });
      processQueue(null);
      return apiClient(originalRequest);
    } catch (refreshError) {
      processQueue(refreshError as AxiosError);
      handleSessionExpiry();
      return Promise.reject(refreshError);
    } finally {
      isRefreshing = false;
    }
  },
);

/**
 * Extracts correlation / request ID from an API error or response.
 */
export function getApiCorrelationId(error: unknown): string | null {
  if (axios.isAxiosError(error)) {
    const data = error.response?.data as any;
    if (data?.meta?.requestId) return String(data.meta.requestId);
    const headerId =
      error.response?.headers?.['x-correlation-id'] ||
      error.config?.headers?.['X-Correlation-ID'];
    if (headerId) return String(headerId);
    if ((error as any).requestId) return String((error as any).requestId);
  }
  return null;
}

/**
 * Extracts a user-facing error message from an API error.
 */
/**
 * Extracts a structured, user-facing error message from an API error (REQ-8).
 */
export function getApiErrorMessage(
  error: unknown,
  fallback = 'An unexpected error occurred',
): string {
  const formatted = formatUserFacingError(error, fallback);
  return formatted.message || formatted.title || fallback;
}

/**
 * Displays a Sonner toast notification with a user-friendly error message,
 * clear action instruction, and a one-click "Copy Trace ID" action if correlation ID is present (REQ-8).
 */
export function showApiErrorToast(
  error: unknown,
  fallbackMessage = 'An unexpected error occurred',
) {
  const formatted = formatUserFacingError(error, fallbackMessage);
  const traceId = formatted.correlationId || getApiCorrelationId(error);

  const isSpecificTitle =
    formatted.title &&
    formatted.title !== 'Submission Issue' &&
    formatted.title !== 'Action Conflict' &&
    formatted.title !== 'Service Temporarily Unavailable';

  const toastTitle = isSpecificTitle
    ? `${formatted.title}: ${formatted.message}`
    : formatted.message || formatted.title;

  const descriptionParts: string[] = [];
  if (formatted.actionHint) {
    descriptionParts.push(formatted.actionHint);
  }
  if (traceId) {
    descriptionParts.push(`Trace ID: ${traceId}`);
  }

  const toastOptions: any = {};
  if (descriptionParts.length > 0) {
    toastOptions.description = descriptionParts.join(' ');
  }

  if (traceId) {
    toastOptions.action = {
      label: 'Copy Trace ID',
      onClick: () => {
        if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
          navigator.clipboard.writeText(traceId);
          toast.info('Trace ID copied to clipboard');
        }
      },
    };
  }

  if (Object.keys(toastOptions).length > 0) {
    return toast.error(toastTitle, toastOptions);
  }

  return toast.error(toastTitle);
}
