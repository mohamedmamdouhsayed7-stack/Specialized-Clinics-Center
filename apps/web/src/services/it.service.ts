import { apiBaseUrl } from '../config/api';
import { getAccessToken } from '../config/auth-token';

export interface PendingAllocation {
  number: string;
  kind: 'ready-to-allocate' | 'reserved-for-reuse';
  releasedAt?: string;
  deletedInvoiceId?: string;
}

export interface InvoiceCounterDiagnostics {
  readAt: string;
  sequenceName: string;
  lastValue: string;
  isCalled: boolean;
  nextNumber: string;
  nextAvailableNumber: string;
  pendingAllocation: PendingAllocation | null;
}

export interface InvoiceCounterPreview {
  currentNextNumber: string;
  targetNumber: string;
  direction: 'forward' | 'unchanged' | 'backward';
  targetAlreadyUsed: boolean;
  allowed: boolean;
  previewToken: string;
  previewExpiresAt: string;
}

export interface InvoiceCounterSetResult {
  previousNextNumber: string;
  nextNumber: string;
}

export interface ApiError extends Error {
  status?: number;
}

export interface ItOperation {
  id: string;
  action: string;
  createdAt: string;
  user: { id: string; name: string; email: string } | null;
  beforeState: Record<string, unknown> | null;
  afterState: Record<string, unknown> | null;
  ipAddress: string | null;
}

class ItService {
  private getAuthHeaders() {
    const token = getAccessToken();
    return {
      'Content-Type': 'application/json',
      ...(token && { Authorization: `Bearer ${token}` }),
    };
  }

  private async parseError(response: globalThis.Response, fallback: string): Promise<ApiError> {
    const error = await response.json().catch(() => ({}));
    const message = Array.isArray(error.message) ? error.message.join(' ') : error.message;
    const apiError: ApiError = new Error(message || fallback);
    apiError.status = response.status;
    return apiError;
  }

  async getInvoiceCounter(): Promise<InvoiceCounterDiagnostics> {
    const response = await fetch(`${apiBaseUrl}/it/invoice-counter`, {
      headers: this.getAuthHeaders(),
    });
    if (!response.ok) throw await this.parseError(response, 'Failed to load invoice counter');
    return response.json();
  }

  async previewInvoiceCounter(target: string): Promise<InvoiceCounterPreview> {
    const response = await fetch(`${apiBaseUrl}/it/invoice-counter/preview?target=${encodeURIComponent(target)}`, {
      headers: this.getAuthHeaders(),
    });
    if (!response.ok) throw await this.parseError(response, 'Failed to preview invoice counter');
    return response.json();
  }

  async setInvoiceCounter(data: { targetNumber: string; previewToken: string; reason: string; confirm: boolean }): Promise<InvoiceCounterSetResult> {
    const response = await fetch(`${apiBaseUrl}/it/invoice-counter`, {
      method: 'POST',
      headers: this.getAuthHeaders(),
      body: JSON.stringify(data),
    });
    if (!response.ok) throw await this.parseError(response, 'Failed to update invoice counter');
    return response.json();
  }

  async getOperations(): Promise<ItOperation[]> {
    const response = await fetch(`${apiBaseUrl}/it/operations`, {
      headers: this.getAuthHeaders(),
    });
    if (!response.ok) throw await this.parseError(response, 'Failed to load IT operations');
    return response.json();
  }
}

export const itService = new ItService();
