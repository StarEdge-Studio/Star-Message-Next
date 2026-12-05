/**
 * Frame validation, split from the transport so it can be tested without a
 * socket and so the limits are stated in one place.
 */
import { z } from 'zod';

/** base64url payloads are bounded: an envelope is at most a few KB. */
const b64u = z.string().min(1).max(8192);

export const clientFrameSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('create'),
    name: z.string().min(1).max(24),
    ek: b64u,
    dh: b64u,
  }),
  z.object({
    type: z.literal('join'),
    roomId: z.string().min(4).max(16),
    name: z.string().min(1).max(24),
    ek: b64u,
    dh: b64u,
  }),
  z.object({
    type: z.literal('relay'),
    to: z.string().max(32).nullable(),
    body: z.string().min(1).max(64 * 1024),
  }),
  z.object({ type: z.literal('leave') }),
]);

export type ClientFrame = z.infer<typeof clientFrameSchema>;
