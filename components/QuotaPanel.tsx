"use client";

import { useState } from "react";
import { formatCurrency, withPeriod } from "@/lib/format";
import { formatPaidAt, fromBogotaInput, toBogotaInput } from "@/lib/paidAt";
import { PAYMENT_METHODS, PAYMENT_METHOD_LABEL } from "@/lib/payment";
import {
  amountRemaining,
  discountNow,
  installmentPrices,
  lastPayDay,
  payByOf,
  paidStages,
  standingOf,
  type StageSettings,
} from "@/lib/stages";
import type { PaymentMethod, QuotaAction, RaffleNumberDTO } from "@/lib/types";
import { Spinner } from "@/components/Spinner";

/**
 * The installments of a sold number in a raffle by stages: which are paid, which stage it plays, and the buttons
 * to collect the next one, catch up, collect everything (with the up-front discount) or undo the last one.
 */
export function QuotaPanel({
  number,
  settings,
  canCollect,
  onQuotas,
  onEditDate,
}: {
  number: RaffleNumberDTO;
  settings: StageSettings;
  /** False once the raffle is closed. */
  canCollect: boolean;
  /** `paidAt`: when the buyer really paid, if not now (organizer only). */
  onQuotas: (action: QuotaAction, method: PaymentMethod, paidAt?: string | null) => Promise<void>;
  /** The organizer can fix when an installment was paid; omitted for sellers. */
  onEditDate?: (quota: number, paidAt: string) => Promise<void>;
}) {
  const [method, setMethod] = useState<PaymentMethod>("cash");
  const [busy, setBusy] = useState<QuotaAction | null>(null);
  const [confirmUndo, setConfirmUndo] = useState(false);
  // Collecting a payment that came in earlier: the moment the buyer paid (Colombian time, datetime-local value).
  const [otherDate, setOtherDate] = useState<string | null>(null);
  // The installment whose date is being changed, and the new value.
  const [editing, setEditing] = useState<{ quota: number; value: string } | null>(null);
  const [savingDate, setSavingDate] = useState(false);
  const [dateError, setDateError] = useState<string | null>(null);
  const canDate = Boolean(onEditDate);
  const nowInput = () => toBogotaInput(new Date());

  const prices = installmentPrices(settings.stages);
  const paid = paidStages(settings.stages);
  const quotas = number.quotas;
  const remaining = amountRemaining(quotas, settings.stages);
  // Collecting with another date: what's due and the discount are worked out for that moment, like the server does.
  const otherInstant = otherDate ? fromBogotaInput(otherDate) : null;
  const at = otherInstant ? new Date(otherInstant) : new Date();
  const discount = discountNow(quotas, settings, at);
  const standing = standingOf(quotas, settings, at);
  const next = quotas.length < prices.length ? prices[quotas.length]! : 0;
  const bonus = settings.stages.find((s) => s.bonus);
  const firstDay = paid[0] ? lastPayDay(paid[0], payByOf(settings)) : null;

  const run = async (action: QuotaAction) => {
    const paidAt = action !== "undo" && otherDate ? fromBogotaInput(otherDate) : null;
    if (action !== "undo" && otherDate && !paidAt) {
      setDateError("Escribe la fecha y la hora del pago.");
      return;
    }
    setDateError(null);
    setBusy(action);
    try {
      await onQuotas(action, method, paidAt);
      setConfirmUndo(false);
      setOtherDate(null);
    } catch {
      // The page already showed the error.
    } finally {
      setBusy(null);
    }
  };

  const saveDate = async () => {
    if (!editing || !onEditDate) return;
    const paidAt = fromBogotaInput(editing.value);
    if (!paidAt) {
      setDateError("Escribe la fecha y la hora del pago.");
      return;
    }
    setSavingDate(true);
    setDateError(null);
    try {
      await onEditDate(editing.quota, paidAt);
      setEditing(null);
    } catch {
      // The page already showed the error.
    } finally {
      setSavingDate(false);
    }
  };

  return (
    <div className="space-y-3">
      <div className="space-y-2 rounded-2xl border border-line bg-surface-2 p-4">
        <p className="flex items-center justify-between text-sm">
          <span className="text-text-muted">Cuotas</span>
          <span className="font-semibold text-text">
            {quotas.length} de {prices.length}
            {remaining > 0 ? ` · debe ${formatCurrency(remaining)}` : " · pagado completo"}
          </span>
        </p>
        <ol className="space-y-1.5" aria-label="Cuotas del número">
          {prices.map((price, i) => {
            const q = quotas[i];
            const stage = paid[i]!;
            const day = lastPayDay(stage, payByOf(settings));
            const isEditing = q && editing?.quota === q.quota;
            return (
              <li key={i} className="text-sm">
                <div className="flex items-center justify-between gap-2">
                  <span className="min-w-0 truncate text-text">
                    <span className={q ? "text-green-400" : "text-text-muted"}>{q ? "✓" : "○"}</span> Cuota {i + 1}
                    <span className="text-text-muted"> · {stage.label}</span>
                  </span>
                  <span className="shrink-0 text-right text-xs text-text-muted">
                    {q ? `${formatCurrency(q.amount)} · ${PAYMENT_METHOD_LABEL[q.method]}` : formatCurrency(price)}
                  </span>
                </div>
                {!q && day && <p className="pl-4 text-xs text-text-muted">Hasta el {day}</p>}
                {q && !isEditing && (
                  <div className="flex items-center justify-between gap-2 pl-4 text-xs text-text-muted">
                    <span className="min-w-0 truncate">Pagó: {formatPaidAt(q.paidAt)}</span>
                    {canDate && (
                      <button
                        type="button"
                        onClick={() => {
                          setDateError(null);
                          setEditing({ quota: q.quota, value: toBogotaInput(q.paidAt) });
                        }}
                        aria-label={`Cambiar la fecha de pago de la cuota ${q.quota}`}
                        className="shrink-0 font-semibold text-gold-400 underline-offset-2 hover:underline"
                      >
                        Cambiar fecha
                      </button>
                    )}
                  </div>
                )}
                {isEditing && (
                  <div className="mt-2 space-y-2 rounded-xl border border-gold-600/40 p-3">
                    <label className="block space-y-1">
                      <span className="text-xs font-medium text-text-muted">¿Cuándo te pagó la cuota {q.quota}?</span>
                      <input
                        type="datetime-local"
                        value={editing.value}
                        max={nowInput()}
                        onChange={(e) => setEditing({ quota: q.quota, value: e.target.value })}
                        aria-label={`Fecha de pago de la cuota ${q.quota}`}
                        className="h-11 w-full min-w-0 rounded-xl border border-line bg-bg-elevated px-3 text-base text-text outline-none focus:border-gold-400"
                      />
                    </label>
                    <p className="text-xs text-text-muted">
                      Hora de Colombia. Con esta fecha se sabe si estaba al día para cada sorteo. Si ya registraste el resultado de esa etapa,
                      deshazlo y regístralo otra vez.
                    </p>
                    {dateError && <p className="text-xs text-red-400">{dateError}</p>}
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => setEditing(null)}
                        disabled={savingDate}
                        className="h-10 flex-1 rounded-xl border border-line text-xs font-semibold text-text"
                      >
                        Cancelar
                      </button>
                      <button
                        type="button"
                        onClick={saveDate}
                        disabled={savingDate}
                        className="flex h-10 flex-1 items-center justify-center rounded-xl bg-gold-300 text-xs font-bold text-[#241a02] disabled:opacity-60"
                      >
                        {savingDate ? <Spinner size={14} /> : "Guardar fecha"}
                      </button>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ol>
        {standing.stage && (
          <p
            role="status"
            className={`text-xs font-medium ${standing.upToDate ? "text-green-400" : standing.late ? "text-red-400" : "text-gold-400"}`}
          >
            {standing.upToDate
              ? `Al día: juega ${standing.stage.label}.`
              : standing.late
                ? `No pagó a tiempo: no juega ${standing.stage.label}.`
                : withPeriod(`Para jugar ${standing.stage.label} debe pagar ${formatCurrency(standing.due)}${standing.lastDay ? ` hasta el ${standing.lastDay}` : ""}`)}
          </p>
        )}
        {bonus && (
          <p className="text-xs text-text-muted">
            {bonus.label}: juegan los números pagados completos
            {withPeriod(firstDay ? ` hasta el ${firstDay}` : " antes de la primera etapa")}
          </p>
        )}
      </div>

      {canCollect && remaining > 0 && (
        <>
          <div className="space-y-1.5">
            <span className="text-sm font-medium text-text-muted">Método de pago</span>
            <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
              {PAYMENT_METHODS.map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setMethod(m)}
                  disabled={busy !== null}
                  className={`h-11 rounded-xl text-xs font-semibold transition active:scale-[0.97] ${
                    method === m ? "bg-gold-300 text-[#241a02]" : "border border-line bg-surface-2 text-text-muted"
                  }`}
                >
                  {PAYMENT_METHOD_LABEL[m]}
                </button>
              ))}
            </div>
          </div>
          {canDate &&
            (otherDate === null ? (
              <button
                type="button"
                onClick={() => {
                  setDateError(null);
                  setOtherDate(nowInput());
                }}
                disabled={busy !== null}
                className="text-xs font-semibold text-gold-400 underline-offset-2 hover:underline"
              >
                ¿Te pagó otro día? Poner la fecha del pago
              </button>
            ) : (
              <div className="space-y-1.5 rounded-xl border border-gold-600/40 p-3">
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-text-muted">¿Cuándo te pagó? (hora de Colombia)</span>
                  <input
                    type="datetime-local"
                    value={otherDate}
                    max={nowInput()}
                    onChange={(e) => setOtherDate(e.target.value)}
                    aria-label="Fecha del pago"
                    className="h-11 w-full min-w-0 rounded-xl border border-line bg-bg-elevated px-3 text-base text-text outline-none focus:border-gold-400"
                  />
                </label>
                {dateError && !editing && <p className="text-xs text-red-400">{dateError}</p>}
                <button
                  type="button"
                  onClick={() => setOtherDate(null)}
                  disabled={busy !== null}
                  className="text-xs font-semibold text-text-muted underline-offset-2 hover:underline"
                >
                  Pagó hoy (quitar la fecha)
                </button>
              </div>
            ))}
          <button
            type="button"
            onClick={() => run("next")}
            disabled={busy !== null}
            className="flex h-14 w-full items-center justify-center gap-2 rounded-2xl bg-gradient-to-b from-green-400 to-green-600 text-base font-bold text-[#052012] shadow-green transition active:scale-[0.98] disabled:opacity-50"
          >
            {busy === "next" ? <Spinner size={20} /> : `Cobrar cuota ${quotas.length + 1} · ${formatCurrency(next)}`}
          </button>
          {standing.due > next && (
            <button
              type="button"
              onClick={() => run("due")}
              disabled={busy !== null}
              className="flex h-12 w-full items-center justify-center gap-2 rounded-2xl border border-green-500/50 text-sm font-semibold text-green-400 transition active:scale-[0.98] disabled:opacity-50"
            >
              {busy === "due" ? <Spinner size={18} /> : `Ponerse al día · ${formatCurrency(standing.due)}`}
            </button>
          )}
          {remaining > next && (
            <button
              type="button"
              onClick={() => run("all")}
              disabled={busy !== null}
              className="flex h-12 w-full items-center justify-center gap-2 rounded-2xl border border-green-500/50 text-sm font-semibold text-green-400 transition active:scale-[0.98] disabled:opacity-50"
            >
              {busy === "all" ? (
                <Spinner size={18} />
              ) : discount > 0 ? (
                <>
                  Cobrar todo · {formatCurrency(remaining - discount)}
                  <span className="text-xs font-normal line-through opacity-70">{formatCurrency(remaining)}</span>
                </>
              ) : (
                `Cobrar todo · ${formatCurrency(remaining)}`
              )}
            </button>
          )}
        </>
      )}

      {canCollect && quotas.length > 0 &&
        (confirmUndo ? (
          <div className="flex items-center gap-2 rounded-2xl border border-line p-2">
            <span className="flex-1 px-1 text-xs text-text-muted">¿Deshacer la cuota {quotas.length}?</span>
            <button
              type="button"
              onClick={() => setConfirmUndo(false)}
              disabled={busy !== null}
              className="h-9 rounded-xl border border-line px-3 text-xs font-semibold text-text"
            >
              No
            </button>
            <button
              type="button"
              onClick={() => run("undo")}
              disabled={busy !== null}
              className="flex h-9 items-center rounded-xl bg-surface-2 px-3 text-xs font-semibold text-text"
            >
              {busy === "undo" ? <Spinner size={14} /> : "Sí, deshacer"}
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setConfirmUndo(true)}
            disabled={busy !== null}
            className="h-10 w-full text-xs font-semibold text-text-muted underline-offset-2 hover:underline"
          >
            Deshacer la última cuota
          </button>
        ))}
    </div>
  );
}
