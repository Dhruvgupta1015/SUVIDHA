import axios from 'axios';
import { logout } from './logout';

// VITE_API_URL is injected at build time via .env.production (Vercel) or .env.development (local)
// Production: https://suvidha-ws4v.onrender.com/api  |  Dev: http://localhost:5000/api
const BASE_URL = import.meta.env.VITE_API_URL || 'http://localhost:5000/api';

const API = axios.create({
  baseURL: BASE_URL,
  timeout: 60000  // 60s — accommodates Render free tier cold starts
});

// Attach JWT automatically
API.interceptors.request.use(
  (config) => {
    const token = localStorage.getItem('token');

    if (token) {
      config.headers.Authorization = `Bearer ${token}`;
    }

    return config;
  },
  (error) => Promise.reject(error)
);

// Response interceptor — retries once on timeout and maps HTTP errors to clean user-facing messages
API.interceptors.response.use(
  (response) => response,
  async (error) => {
    const config = error.config;
    const isTimeout = error.code === 'ECONNABORTED' || error.message?.toLowerCase().includes('timeout');

    // Automatically retry once on the first timeout (Render free tier cold-start wake-up)
    if (isTimeout && config && !config._retry) {
      config._retry = true;
      if (typeof config.onRetry === 'function') {
        config.onRetry(error);
      }
      await new Promise((resolve) => setTimeout(resolve, 1000));
      return API(config);
    }

    const status = error.response?.status;

    // 401 — session expired or invalid token → clear storage and redirect
    if (status === 401 && !window.location.pathname.startsWith('/auth')) {
      logout(); // centralized: clears localStorage + redirects to /auth
    }

    // Map status codes to clean user-facing messages
    const friendlyMessage =
      isTimeout                               ? 'Request timed out. The server may be waking up — please try again in a moment.' :
      !error.response                         ? 'Unable to connect to SUVIDHA server. Please check your connection.' :
      status === 401                          ? 'Session expired. Please login again.' :
      status === 403                          ? 'Access denied. You do not have permission for this action.' :
      status === 404                          ? 'The requested resource was not found.' :
      status >= 500                           ? 'Server issue. Please try again later.' :
      error.response?.data?.message          || 'An unexpected error occurred.';

    // Attach friendly message so components can use err.friendlyMessage
    error.friendlyMessage = friendlyMessage;

    return Promise.reject(error);
  }
);

// ---------------- AUTH API ----------------

export const authAPI = {
  requestOtp: async (mobile, config = {}) => {
    return await API.post('/auth/login', { mobile }, config);
  },

  verifyOtp: async (payload, config = {}) => {
    return await API.post('/auth/verify-otp', payload, config);
  },

  staffLogin: async (payload, config = {}) => {
    return await API.post('/auth/staff-login', payload, config);
  }
};

// ---------------- REQUEST API ----------------

export const requestAPI = {
  create: async (payload) => {
    return await API.post('/requests/create', payload);
  },

  // Emergency fast-lane — bypasses normal queue, auto-sets Critical + Emergency Response Unit
  createEmergency: async (payload) => {
    return await API.post('/requests/emergency', payload);
  },

  // T3: Admin-triggered SLA auto-escalation check
  checkEscalations: async () => {
    return await API.post('/requests/check-escalations');
  },

  getById: async (id) => {
    return await API.get(`/requests/${id}`);
  },

  myRequests: async () => {
    return await API.get('/requests/my-requests');
  },

  departmentRequests: async () => {
    return await API.get('/requests/department');
  },

  updateStatus: async (requestId, payload) => {
    return await API.put(
      `/requests/${requestId}/action`,
      payload
    );
  },

  // Officer manual evidence override (approve / reject / request-reupload)
  evidenceAction: async (requestId, payload) => {
    return await API.put(`/requests/${requestId}/evidence-action`, payload);
  },

  // Citizen re-upload for flagged / requested document
  reuploadeEvidence: async (requestId, payload) => {
    return await API.put(`/requests/${requestId}/reupload`, payload);
  },

  // T1: PDF Receipt download URL (opened in new tab)
  getReceiptUrl: (requestId) => `${BASE_URL}/requests/${requestId}/receipt`,

  // Phase 5: Get audit logs for a specific request
  getComplaintAuditLogs: async (requestId) => {
    return await API.get(`/requests/${requestId}/audit-logs`);
  }
};

// ---------------- UPLOAD API ----------------

export const uploadAPI = {
  uploadDoc: async (formData) => {
    return await API.post('/upload/docs', formData, {
      headers: {
        'Content-Type': 'multipart/form-data'
      }
    });
  }
};

// ---------------- ADMIN API ----------------

export const adminAPI = {
  dashboard: async () => {
    return await API.get('/admin/dashboard');
  },

  getOfficers: async () => {
    return await API.get('/admin/officers');
  },

  createOfficer: async (payload) => {
    return await API.post('/admin/officers', payload);
  },

  deleteOfficer: async (id) => {
    return await API.delete(`/admin/officers/${id}`);
  },

  // T3: Advanced analytics
  getAnalytics: async () => {
    return await API.get('/admin/analytics');
  },

  // T8: System health
  getHealth: async () => {
    return await API.get('/admin/health');
  },

  // T4: Demo seed
  seedDemo: async (scenario) => {
    return await API.post('/admin/demo-seed', { scenario });
  },

  // Phase 4: Telemetry Logs
  getTelemetry: async () => {
    return await API.get('/admin/telemetry');
  },

  // Phase 5: Governance Audit
  getAuditLogs: async () => {
    return await API.get('/admin/audit-logs');
  },
  getAuditMetrics: async () => {
    return await API.get('/admin/audit-metrics');
  }
};

export default {
  auth: authAPI,
  requests: requestAPI,
  uploads: uploadAPI,
  admin: adminAPI
};