export const QUOTA_STORE = Symbol('QUOTA_STORE');

export type QuotaDecision =
  | { admitted: true; bypassed?: never; remaining: number }
  | { admitted: true; bypassed: true; remaining: number }
  | { admitted: false; retryAt: number; retryAfter: number };

export interface QuotaStore {
  admit(accountId: string): Promise<QuotaDecision>;
}
