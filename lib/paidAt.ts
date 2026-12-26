/**
 * When a buyer actually paid an installment. It decides who plays each stage of a raffle by stages, so the
 * organizer can give the real moment (a transfer that arrived on time but was registered later) instead of the
 * moment it was registered. Times are Colombian (UTC-5 all year). Safe for the browser and the server.
 */

const BOGOTA_OFFSET_MS = 5 * 60 * 60 * 1000;
/** How far back a payment date may go. */
export const PAID_AT_MAX_AGE_DAYS = 400;

/** What's wrong with a payment moment, or null when it can be saved: not in the future, not absurdly old. */
export function paidAtProblem(paidAt: Date, now: Date = new Date()): string | null {
  const t = paidAt.getTime();
  if (Number.isNaN(t)) return "La fecha no es válida.";
  if (t > now.getTime() + 60_000) return "La fecha del pago no puede ser en el futuro.";
  if (t < now.getTime() - PAID_AT_MAX_AGE_DAYS * 24 * 60 * 60 * 1000) return "La fecha del pago es demasiado antigua.";
  return null;
}

/** An instant as the value of a datetime-local input, in Colombia ("2026-11-30T18:05"). */
export function toBogotaInput(iso: string | Date): string {
  return new Date(new Date(iso).getTime() - BOGOTA_OFFSET_MS).toISOString().slice(0, 16);
}

/** A datetime-local value read as Colombian time, as an ISO instant; null when it isn't a date and time. */
export function fromBogotaInput(value: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value);
  if (!m) return null;
  const t = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5])) + BOGOTA_OFFSET_MS;
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

const withYear = new Intl.DateTimeFormat("es-CO", {
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
  timeZone: "America/Bogota",
});
const thisYear = new Intl.DateTimeFormat("es-CO", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "America/Bogota" });
const yearOf = new Intl.DateTimeFormat("en-US", { year: "numeric", timeZone: "America/Bogota" });

/** "30 de nov, 6:05 p. m." in Colombia (with the year when it isn't this year's). */
export function formatPaidAt(iso: string, now: Date = new Date()): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return (yearOf.format(d) === yearOf.format(now) ? thisYear : withYear).format(d);
}
