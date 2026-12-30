import { timingSafeEqual } from "node:crypto";
import { env } from "./env";

// Vercel Cron envía `Authorization: Bearer $CRON_SECRET`. Sin secreto configurado,
// nadie puede ejecutar los jobs.
export function isCronAuthorized(headerValue: string | null, secret = env("CRON_SECRET")): boolean {
  if (!secret || !headerValue) return false;
  const expected = Buffer.from(`Bearer ${secret}`);
  const received = Buffer.from(headerValue);
  return expected.length === received.length && timingSafeEqual(expected, received);
}
