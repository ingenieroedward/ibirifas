import { formatCurrency, formatDrawDate, formatDrawTime } from "@/lib/format";
import { drawCutoff, drawTimeMinutes } from "@/lib/holds";
import type { FullPayPerk, QuotaDTO, RaffleStageDTO } from "@/lib/types";

/**
 * Rules of a raffle by stages, shared by the server (who plays, what is owed) and the screens.
 *
 * - Every non-bonus stage costs one installment; the k-th of them (in order of play) needs k installments.
 * - An installment counts for a stage only if it was paid by that stage's deadline: the end of the day (in Colombia)
 *   `deadlineDays` days before its draw date; with 0 days, the moment of the draw (the raffle's draw time, or the
 *   end of the draw day without one). With no date, by the time of the draw.
 * - The bonus stage is played only by numbers that paid every installment by the first stage's deadline.
 */

export const DAY_MS = 24 * 60 * 60 * 1000;

type StageLike = Pick<RaffleStageDTO, "position" | "price" | "bonus" | "drawDate" | "outcome" | "label">;
type QuotaLike = Pick<QuotaDTO, "quota" | "paidAt">;

export function sortedStages<T extends Pick<RaffleStageDTO, "position">>(stages: T[]): T[] {
  return stages.slice().sort((a, b) => a.position - b.position);
}

/** The stages that cost an installment, in order of play. */
export function paidStages<T extends StageLike>(stages: T[]): T[] {
  return sortedStages(stages).filter((s) => !s.bonus);
}

export function installmentCount(stages: StageLike[]): number {
  return paidStages(stages).length;
}

/** The installment prices, in order (installment 1 is the first non-bonus stage's price). */
export function installmentPrices(stages: StageLike[]): number[] {
  return paidStages(stages).map((s) => s.price);
}

export function totalPrice(stages: StageLike[]): number {
  return installmentPrices(stages).reduce((a, b) => a + b, 0);
}

/** How many installments a number needs to play `stage` (all of them for the bonus draw). */
export function installmentsNeeded(stage: StageLike, stages: StageLike[]): number {
  if (stage.bonus) return installmentCount(stages);
  return paidStages(stages).findIndex((s) => s.position === stage.position) + 1;
}

/**
 * How long installments count for a stage: days before its draw (`stageDeadlineDays`), and the raffle's draw time
 * ("22:30"), which matters when payments count until the draw itself (0 days). A bare number means no draw time.
 */
export type PayDeadline = number | { days: number; drawTime?: string | null };

function deadlineParts(deadline: PayDeadline): { days: number; minutes: number | null } {
  if (typeof deadline === "number") return { days: deadline, minutes: null };
  return { days: deadline.days, minutes: deadline.days === 0 ? drawTimeMinutes(deadline.drawTime) : null };
}

/**
 * When payments stop counting for `stage`: the end of the day, in Colombia, `days` days before its draw (with 3 and
 * a draw on the 10th, payments made through the 7th count); with 0 days, the draw's time on the draw day (the end
 * of that day without a time). Null when it has no date. Draw dates are calendar days stored as UTC midnight.
 */
export function deadlineOf(stage: Pick<RaffleStageDTO, "drawDate">, deadline: PayDeadline): Date | null {
  const dayStart = drawCutoff(stage.drawDate);
  if (dayStart === null) return null;
  const { days, minutes } = deadlineParts(deadline);
  if (minutes !== null) return new Date(dayStart + minutes * 60_000);
  return new Date(dayStart - (days - 1) * DAY_MS);
}

/**
 * The last day to pay for `stage`, as a calendar day ("7 de octubre de 2026"), with the hour when payments count
 * until the draw itself ("30 de noviembre de 2026 a las 10:30 p. m."); null when it has no date.
 */
export function lastPayDay(stage: Pick<RaffleStageDTO, "drawDate">, deadline: PayDeadline): string | null {
  if (!stage.drawDate) return null;
  const { days, minutes } = deadlineParts(deadline);
  const day = formatDrawDate(new Date(new Date(stage.drawDate).getTime() - Math.max(days, 0) * DAY_MS).toISOString());
  if (minutes === null) return day;
  const h = String(Math.floor(minutes / 60)).padStart(2, "0");
  const m = String(minutes % 60).padStart(2, "0");
  return `${day} a las ${formatDrawTime(`${h}:${m}`)}`;
}

/** The next stage to be played (the first one without a result), or null when all are done. */
export function currentStage<T extends StageLike>(stages: T[]): T | null {
  return sortedStages(stages).find((s) => !s.outcome) ?? null;
}

/** The next non-bonus stage still to be played: the one whose installment is being collected now. */
export function currentPaidStage<T extends StageLike>(stages: T[]): T | null {
  return paidStages(stages).find((s) => !s.outcome) ?? null;
}

/**
 * The stage whose installments are being collected now: the next stage still to be played whose payment deadline
 * hasn't passed. Once a stage's deadline passes nobody can pay to play it any more, so collection moves on to the
 * next one, and a buyer who missed the old stage pays both installments to play it (stage 1 missed, stage 2 open:
 * 2 installments, not 1). When every remaining deadline has passed, the last stage still to be played.
 */
export function collectingStage<T extends StageLike>(stages: T[], payBy: PayDeadline, at: Date = new Date()): T | null {
  const open = paidStages(stages).filter((s) => !s.outcome);
  const stillPayable = open.find((s) => {
    const deadline = deadlineOf(s, payBy);
    return !deadline || at <= deadline;
  });
  return stillPayable ?? open[open.length - 1] ?? null;
}

/**
 * Whether a sold number plays `stage`: it paid the installments that stage needs by its deadline (or by `at`,
 * normally now, when the stage has no date yet). For the bonus draw: every installment by the first stage's
 * deadline.
 */
export function playsStage(
  quotas: QuotaLike[],
  stage: StageLike,
  stages: StageLike[],
  payBy: PayDeadline,
  at: Date = new Date(),
): boolean {
  if (stage.bonus) {
    const first = paidStages(stages)[0];
    if (!first) return false;
    const cutoff = deadlineOf(first, payBy) ?? at;
    return quotas.filter((q) => new Date(q.paidAt) <= cutoff).length >= installmentCount(stages);
  }
  const cutoff = deadlineOf(stage, payBy) ?? at;
  const effective = cutoff < at ? cutoff : at;
  return quotas.filter((q) => new Date(q.paidAt) <= effective).length >= installmentsNeeded(stage, stages);
}

/**
 * What a number must still pay to play the stage being collected now (catching up earlier installments too).
 * With `payBy`, a stage whose deadline passed is skipped (collectingStage); without it, the next stage
 * still to be played.
 */
export function amountDueNow(quotas: QuotaLike[], stages: StageLike[], payBy?: PayDeadline, at: Date = new Date()): number {
  const stage = payBy === undefined ? currentPaidStage(stages) : collectingStage(stages, payBy, at);
  if (!stage) return 0;
  const prices = installmentPrices(stages);
  const needed = installmentsNeeded(stage, stages);
  let due = 0;
  for (let i = quotas.length; i < needed; i++) due += prices[i] ?? 0;
  return due;
}

/** Everything still unpaid on a number. */
export function amountRemaining(quotas: QuotaLike[], stages: StageLike[]): number {
  return installmentPrices(stages)
    .slice(quotas.length)
    .reduce((a, b) => a + b, 0);
}

/** "$500.000" -> 500000, for the money math; null when the prize isn't a plain amount ("Moto AKT"). */
export function prizeAmount(prize: string): number | null {
  const t = prize.trim();
  if (!/^\$?\s*[\d.,\s]+$/.test(t)) return null;
  const digits = t.replace(/[^\d]/g, "");
  return digits ? Number(digits) : null;
}

/** What the screens need to know about a raffle by stages. */
export interface StageSettings {
  stages: RaffleStageDTO[];
  deadlineDays: number;
  /** The raffle's draw time ("22:30"): with 0 days, payments count until then on the draw day. */
  drawTime: string | null;
  perk: FullPayPerk;
  discount: number | null;
}

/** The stage settings of a raffle, or null when it isn't a raffle by stages. */
export function stageSettingsOf(raffle: {
  stages?: RaffleStageDTO[];
  stageDeadlineDays?: number;
  drawTime?: string | null;
  fullPayPerk?: FullPayPerk;
  fullPayDiscount?: number | null;
}): StageSettings | null {
  if (!raffle.stages || raffle.stages.length === 0) return null;
  return {
    stages: sortedStages(raffle.stages),
    deadlineDays: raffle.stageDeadlineDays ?? 3,
    drawTime: raffle.drawTime ?? null,
    perk: raffle.fullPayPerk ?? "none",
    discount: raffle.fullPayDiscount ?? null,
  };
}

/** The payment deadline rule of these settings, for deadlineOf / lastPayDay / collectingStage / playsStage. */
export function payByOf(settings: Pick<StageSettings, "deadlineDays" | "drawTime">): PayDeadline {
  return { days: settings.deadlineDays, drawTime: settings.drawTime };
}

/** The up-front discount a number would get by paying everything now (0 when it doesn't apply). */
export function discountNow(quotas: QuotaLike[], settings: StageSettings, at: Date = new Date()): number {
  if (settings.perk !== "discount" || !settings.discount || quotas.length > 0) return 0;
  const first = paidStages(settings.stages)[0];
  const deadline = first ? deadlineOf(first, payByOf(settings)) : null;
  return !deadline || at <= deadline ? settings.discount : 0;
}

/** Where a sold number stands on the stage being collected now. */
export interface Standing {
  /** The stage being collected (null when every paid stage was played). */
  stage: StageLike | null;
  /** It has what that stage needs. */
  upToDate: boolean;
  /** That stage's deadline passed without it being up to date (it no longer plays it). */
  late: boolean;
  /** What it must pay to play that stage. */
  due: number;
  /** The last day to pay for that stage. */
  lastDay: string | null;
}

export function standingOf(quotas: QuotaLike[], settings: StageSettings, at: Date = new Date()): Standing {
  const payBy = payByOf(settings);
  const stage = collectingStage(settings.stages, payBy, at);
  if (!stage) return { stage: null, upToDate: true, late: false, due: 0, lastDay: null };
  const needed = installmentsNeeded(stage, settings.stages);
  const deadline = deadlineOf(stage, payBy);
  const passed = !!deadline && at > deadline;
  const upToDate = passed
    ? playsStage(quotas, stage, settings.stages, payBy, at)
    : quotas.length >= needed;
  return {
    stage,
    upToDate,
    late: passed && !upToDate,
    due: amountDueNow(quotas, settings.stages, payBy, at),
    lastDay: lastPayDay(stage, payBy),
  };
}

/** What has been collected on a number through its installments. */
export function collectedOn(quotas: Pick<QuotaDTO, "amount">[]): number {
  return quotas.reduce((sum, q) => sum + q.amount, 0);
}

/** "1/3": installments paid out of the total, for badges. */
export function quotaBadge(quotas: unknown[], settings: StageSettings): string {
  return `${quotas.length}/${installmentCount(settings.stages)}`;
}

/** A one-line prize for a raffle by stages without its own: "$8.000.000 en premios", or the final prize. */
export function stagesPrizeSummary(stages: Pick<RaffleStageDTO, "position" | "prize" | "bonus">[]): string | null {
  if (stages.length === 0) return null;
  const amounts = stages.map((s) => prizeAmount(s.prize));
  if (amounts.every((a) => a !== null)) return `${formatCurrency(amounts.reduce<number>((a, b) => a + b!, 0))} en premios`;
  return sortedStages(stages).filter((s) => !s.bonus).pop()?.prize ?? null;
}
