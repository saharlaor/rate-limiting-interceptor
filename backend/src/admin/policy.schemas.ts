import { z } from 'zod';
import {
  MAX_BASE_LIMIT,
  MAX_PAUSE_MINUTES,
} from '../rate-limit/quota-policy.script.js';

import {
  isFinitePauseDeadline,
  MAX_FINITE_PAUSE_MS,
} from '../rate-limit/quota-policy.js';

export const policyBody = z.strictObject({
  operationId: z.uuid().refine((value) => value === value.toLowerCase()),
  expectedVersion: z
    .string()
    .regex(/^[0-9]{19}$/)
    .refine((value) => value <= '9223372036854775807'),
});

export const baseBody = policyBody.extend({
  baseLimit: z.number().int().min(1).max(MAX_BASE_LIMIT),
});

export const pauseBody = policyBody.extend({
  pause: z.discriminatedUnion('mode', [
    z.strictObject({
      mode: z.literal('duration'),
      minutes: z.number().int().min(1).max(MAX_PAUSE_MINUTES),
      sampledAt: z
        .number()
        .int()
        .min(1)
        .max(MAX_FINITE_PAUSE_MS - MAX_PAUSE_MINUTES * 60_000),
    }),
    z.strictObject({
      mode: z.literal('until'),
      until: z.iso.datetime({ precision: 3 }).refine((value) => {
        const milliseconds = Date.parse(value);
        return (
          isFinitePauseDeadline(milliseconds) &&
          new Date(milliseconds).toISOString() === value
        );
      }),
    }),
    z.strictObject({ mode: z.literal('indefinite') }),
  ]),
});

const baseDecision = baseBody.extend({ action: z.literal('set_base_limit') });
const pauseDecision = pauseBody.extend({
  action: z.literal('pause_throttling'),
});
const resumeDecision = policyBody.extend({
  action: z.literal('resume_throttling'),
});

export const policyDecisionBody = z.discriminatedUnion('action', [
  baseDecision,
  pauseDecision,
  resumeDecision,
]);

export const overrideDecisionBody = z.discriminatedUnion('action', [
  baseDecision.omit({ expectedVersion: true }),
  pauseDecision.omit({ expectedVersion: true }),
  resumeDecision.omit({ expectedVersion: true }),
]);
