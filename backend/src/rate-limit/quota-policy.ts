// Redis reserves 0 for resume and 1 for an indefinite pause.
export const MIN_FINITE_PAUSE_MS = 2;
export const MAX_FINITE_PAUSE_MS = 253_402_300_799_999;

export function isFinitePauseDeadline(milliseconds: number) {
  return (
    Number.isSafeInteger(milliseconds) &&
    milliseconds >= MIN_FINITE_PAUSE_MS &&
    milliseconds <= MAX_FINITE_PAUSE_MS
  );
}

export type PauseIntent =
  | { mode: 'duration'; minutes: number; sampledAt: number }
  | { mode: 'until'; until: string }
  | { mode: 'indefinite' };

export type PolicyPayload =
  | { action: 'set_base_limit'; baseLimit: number; pause?: never }
  | { action: 'pause_throttling'; pause: PauseIntent; baseLimit?: never }
  | { action: 'resume_throttling'; baseLimit?: never; pause?: never };

export interface PolicyIdentity {
  operationId: string;
  actorId: string;
  targetId: string;
}

export type PolicyIntent = PolicyIdentity &
  PolicyPayload & { expectedVersion: string };
export type PolicyWrite = PolicyIntent & {
  policyVersion: string;
  pausedUntil: Date | null;
};

export function samePause(left?: PauseIntent, right?: PauseIntent) {
  if (!left || !right) return left === right;
  if (left.mode === 'duration')
    return (
      right.mode === 'duration' &&
      left.minutes === right.minutes &&
      left.sampledAt === right.sampledAt
    );
  if (left.mode === 'until')
    return right.mode === 'until' && left.until === right.until;
  return right.mode === 'indefinite';
}

export function pauseDeadline(intent: PolicyIntent): Date | null {
  const pause = intent.pause;
  if (!pause || pause.mode === 'indefinite') return null;
  return new Date(
    pause.mode === 'duration'
      ? pause.sampledAt + pause.minutes * 60_000
      : Date.parse(pause.until),
  );
}
