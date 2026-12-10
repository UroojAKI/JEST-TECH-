import { apiClient } from '../lib/api-client';

export type VoiceCallDirection = 'OUTBOUND' | 'INBOUND';
export type VoiceCallReviewResult = 'CORRECT' | 'INCORRECT';

export interface VoiceCallStats {
  totalCalls: number;
  completedCalls: number;
  verifiedPercent: number | null;
  reviewedCalls: number;
  pendingReview: number;
  correctCalls: number;
  incorrectCalls: number;
  accuracyPercent: number | null;
  avgReplySeconds: number | null;
  safetyFlaggedLines: number;
  outcomes: { outcome: string; count: number }[];
}

export interface VoiceCallContact {
  id: string;
  contactCode: string;
  firstName: string;
  lastName: string;
  phone: string | null;
}

export interface VoiceCallSummary {
  id: string;
  direction: VoiceCallDirection;
  campaignType: 'RENEWAL' | 'NEW_POLICY' | null;
  status: string;
  outcome: string | null;
  language: string;
  verified: boolean;
  callerPhone: string | null;
  durationSeconds: number | null;
  createdAt: string;
  answeredAt: string | null;
  endedAt: string | null;
  reviewResult: VoiceCallReviewResult | null;
  contact: VoiceCallContact | null;
  policy: { id: string; policyNumber: string } | null;
  turnCount: number;
}

export interface VoiceCallTurn {
  seq: number;
  speaker: string; // BOT | CUSTOMER
  text: string;
  toolName: string | null;
  safetyFlags: string[];
  latencyMs: number | null;
  createdAt: string;
}

export interface VoiceCallTask {
  id: string;
  taskCode: string;
  title: string;
  type: string;
  priority: string;
  status: string;
  dueDate: string | null;
  assignedTo: { firstName: string; lastName: string; email: string } | null;
}

export interface VoiceCallDetail extends Omit<VoiceCallSummary, 'turnCount' | 'policy'> {
  skipReasons: string[];
  modelVersion: string | null;
  verifyAttempts: number;
  attemptNumber: number;
  daysBeforeExpiry: number | null;
  failureReason: string | null;
  recordingKey: string | null;
  reviewNote: string | null;
  reviewedById: string | null;
  reviewedAt: string | null;
  reviewedBy: { firstName: string; lastName: string } | null;
  scheduledFor: string;
  policy: { id: string; policyNumber: string; expiryDate: string; status: string } | null;
  agent: { id: string; agentCode: string | null; user: { firstName: string; lastName: string } } | null;
  turns: VoiceCallTurn[];
  tasks: VoiceCallTask[];
}

export interface VoiceCallList {
  data: VoiceCallSummary[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export const voiceCallsRepository = {
  async list(params: {
    direction?: string;
    outcome?: string;
    review?: string;
    page?: number;
    limit?: number;
  }): Promise<VoiceCallList> {
    const response = await apiClient.get('/voice/calls', { params });
    return response.data;
  },

  async stats(): Promise<VoiceCallStats> {
    const response = await apiClient.get('/voice/calls/stats');
    return response.data;
  },

  async review(id: string, body: { result: VoiceCallReviewResult; note?: string }) {
    const response = await apiClient.patch(`/voice/calls/${id}/review`, body);
    return response.data;
  },

  async get(id: string): Promise<VoiceCallDetail> {
    const response = await apiClient.get(`/voice/calls/${id}`);
    return response.data;
  },
};
