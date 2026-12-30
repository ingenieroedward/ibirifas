"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { BottomSheet } from "@/components/BottomSheet";
import { CopyButton } from "@/components/CopyButton";
import { buyerReminder, groupByBuyer, type Participant } from "@/components/ParticipantsList";
import { publicLinkUrl } from "@/components/PublicLinkSheet";
import { formatCurrency, formatNumberValue } from "@/lib/format";
import { standingOf, type StageSettings } from "@/lib/stages";
import type { MessageTemplateDTO, RaffleDTO, RaffleNumberDTO } from "@/lib/types";
import { ApiError, createMessageTemplate, deleteMessageTemplate, listMessageTemplates, updateMessageTemplate } from "@/lib/api-client";
import { MAX_TEMPLATE_BODY, MAX_TEMPLATE_NAME } from "@/lib/messageTemplates";
import { Spinner } from "@/components/Spinner";
import {
  broadcastDueLine,
  buildBroadcastMessage,
  describeHoldings,
  fillMessage,
  MESSAGE_FIELDS,
  normalizeWhatsAppPhone,
  whatsAppUrl,
} from "@/lib/whatsapp";

type BroadcastRaffle = Pick<
  RaffleDTO,
  "id" | "name" | "prizeLabel" | "drawDate" | "drawTrigger" | "lottery" | "stages" | "numbers" | "groups" | "publicToken" | "accounts"
>;

/** "Recordar pago": each debtor gets their own reminder; "general": one message for everyone, suggested or saved. */
type Mode = "reminder" | "general";

type Audience = "all" | "upToDate" | "owing";

interface Recipient extends Participant {
  /** What they must pay now (stages: to play the draw being collected; otherwise their unpaid numbers). */
  due: number;
  dueLine: string | null;
  /** Everything they hold, in words, for {numeros}: "el número 07", "los números 07, 21". */
  holdings: string;
  /** Their "Recordar pago" text (null when they owe nothing now). */
  reminder: string | null;
}

/** Who was already sent the message today, so leaving for WhatsApp and coming back keeps the checkmarks. */
function sentKey(raffleId: string): string {
  return `ibirifas:broadcast-sent:${raffleId}`;
}
function today(): string {
  return new Date().toISOString().slice(0, 10);
}
function loadSent(raffleId: string): Set<string> {
  try {
    const saved = JSON.parse(localStorage.getItem(sentKey(raffleId)) ?? "null") as { day: string; keys: string[] } | null;
    return new Set(saved && saved.day === today() ? saved.keys : []);
  } catch {
    return new Set();
  }
}
function saveSent(raffleId: string, keys: Set<string>) {
  try {
    localStorage.setItem(sentKey(raffleId), JSON.stringify({ day: today(), keys: [...keys] }));
  } catch {
    // Private mode or blocked storage: the checkmarks just last while the sheet is open.
  }
}

/**
 * "Mensaje a todos": a motivational message for every buyer (ganadores so far, the next draw, the big prize), editable,
 * sent one by one from the organizer's own WhatsApp with each name filled in, or copied once for a group or a status.
 */
export function BroadcastSheet({
  raffle,
  priceOf,
  stageSettings,
  canManageTemplates,
  onClose,
}: {
  raffle: BroadcastRaffle;
  priceOf: (subset: RaffleNumberDTO[]) => number;
  stageSettings: StageSettings | null;
  /** The organizer saves, edits and deletes messages; sellers pick and send them (and can edit a copy before sending). */
  canManageTemplates: boolean;
  onClose: () => void;
}) {
  const link = raffle.publicToken ? publicLinkUrl(raffle.publicToken) : null;
  const template = (withLink: boolean) =>
    buildBroadcastMessage({
      raffleName: raffle.name,
      prize: raffle.prizeLabel,
      drawDate: raffle.drawDate,
      lottery: raffle.lottery,
      stages: raffle.stages,
      link: withLink ? link : null,
    });

  const [includeLink, setIncludeLink] = useState(false);
  const [text, setText] = useState(() => template(false));
  // "Mis mensajes": the organization's saved messages, and which one is open ("suggested" = the one built here).
  const [templates, setTemplates] = useState<MessageTemplateDTO[] | null>(null);
  const [selected, setSelected] = useState<string>("suggested");
  const [naming, setNaming] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [savingTemplate, setSavingTemplate] = useState(false);
  const [templateError, setTemplateError] = useState<string | null>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  // Where the cursor goes after a field is inserted, set before the next keystroke can land elsewhere.
  const pendingCaret = useRef<number | null>(null);
  useLayoutEffect(() => {
    const box = textRef.current;
    if (box && pendingCaret.current !== null) {
      box.focus();
      box.setSelectionRange(pendingCaret.current, pendingCaret.current);
      pendingCaret.current = null;
    }
  }, [text]);
  const current = templates?.find((t) => t.id === selected) ?? null;
  const baseText = current ? current.body : template(includeLink);
  const edited = text !== baseText;

  useEffect(() => {
    let alive = true;
    listMessageTemplates()
      .then((rows) => alive && setTemplates(rows))
      .catch(() => alive && setTemplates([]));
    return () => {
      alive = false;
    };
  }, []);
  const [addDue, setAddDue] = useState(true);
  const [audience, setAudience] = useState<Audience>("all");
  const [sent, setSent] = useState<Set<string>>(() => loadSent(raffle.id));

  const recipients = useMemo<Recipient[]>(() => {
    const labelOf = new Map(raffle.groups.map((g) => [g.id, g.label]));
    return groupByBuyer(raffle.numbers).map((p) => {
      let owed: RaffleNumberDTO[];
      let due: number;
      let lastDay: string | null = null;
      if (stageSettings) {
        const standings = p.numbers.map((n) => ({ n, s: standingOf(n.quotas, stageSettings) }));
        owed = standings.filter(({ s }) => s.due > 0).map(({ n }) => n);
        due = standings.reduce((sum, { s }) => sum + s.due, 0);
        lastDay = standings.find(({ s }) => s.due > 0 && !s.late)?.s.lastDay ?? null;
      } else {
        owed = p.numbers.filter((n) => n.status !== "paid");
        due = priceOf(owed);
      }
      const sets = [...new Set(owed.filter((n) => n.groupId).map((n) => labelOf.get(n.groupId!) ?? ""))].filter(Boolean);
      const looseValues = owed.filter((n) => !n.groupId).map((n) => n.value);
      const allSets = [...new Set(p.numbers.filter((n) => n.groupId).map((n) => labelOf.get(n.groupId!) ?? ""))].filter(Boolean);
      return {
        ...p,
        due,
        holdings: describeHoldings(allSets, p.numbers.filter((n) => !n.groupId).map((n) => n.value)),
        dueLine: due > 0 ? broadcastDueLine({ sets, looseValues, amount: due, lastDay }) : null,
        reminder: due > 0 ? buyerReminder(p, { groups: raffle.groups, priceOf, raffle, stageSettings }) : null,
      };
    });
  }, [raffle, stageSettings, priceOf]);

  const owingCount = recipients.filter((r) => r.due > 0).length;
  const [mode, setMode] = useState<Mode>(() => (owingCount > 0 ? "reminder" : "general"));
  // The debtor whose reminder is shown as the example.
  const [previewKey, setPreviewKey] = useState<string | null>(null);
  const debtors = recipients.filter((r) => r.reminder);
  const preview = debtors.find((r) => r.key === previewKey) ?? debtors[0] ?? null;
  const visible =
    mode === "reminder"
      ? debtors
      : recipients.filter((r) => (audience === "owing" ? r.due > 0 : audience === "upToDate" ? r.due === 0 : true));
  const reachable = visible.filter((r) => normalizeWhatsAppPhone(r.phone));
  const withoutPhone = visible.length - reachable.length;
  // Sent marks are kept apart per kind of message: a reminder sent doesn't tick the general message.
  const sentId = (r: Recipient) => (mode === "reminder" ? `r:${r.key}` : r.key);
  const sentCount = reachable.filter((r) => sent.has(sentId(r))).length;
  const groupText = fillMessage(text, raffle.name, null);
  const personalOnly = text.includes("{debe}") || text.includes("{numeros}");
  // A message that already says {debe} doesn't get the extra "te falta pagar" line.
  const appendDue = addDue && !text.includes("{debe}");

  const toggleLink = (on: boolean) => {
    setIncludeLink(on);
    if (!current && !edited) setText(template(on));
    else if (link) setText((t) => (on ? (t.includes(link) ? t : `${t.trimEnd()}\n\nMira los números aquí: ${link}`) : t.replace(`\n\nMira los números aquí: ${link}`, "")));
  };

  const pick = (id: string) => {
    const t = templates?.find((x) => x.id === id) ?? null;
    setSelected(t ? t.id : "suggested");
    setText(t ? t.body : template(includeLink));
    setNaming(null);
    setConfirmDelete(false);
    setTemplateError(null);
  };

  /** Puts a field ({nombre}, {debe}…) where the cursor is. */
  const insertField = (token: string) => {
    const box = textRef.current;
    const start = box?.selectionStart ?? text.length;
    const end = box?.selectionEnd ?? text.length;
    pendingCaret.current = start + token.length;
    setText(text.slice(0, start) + token + text.slice(end));
  };

  const templateCall = async (work: () => Promise<void>) => {
    setSavingTemplate(true);
    setTemplateError(null);
    try {
      await work();
    } catch (err) {
      setTemplateError(err instanceof ApiError ? err.message : "No se pudo guardar. Inténtalo de nuevo.");
    } finally {
      setSavingTemplate(false);
    }
  };
  const saveNew = () =>
    templateCall(async () => {
      const name = (naming ?? "").trim();
      if (!name) throw new ApiError(400, "Ponle un nombre al mensaje.");
      const row = await createMessageTemplate({ name, body: text });
      setTemplates((list) => [row, ...(list ?? [])]);
      setSelected(row.id);
      setNaming(null);
    });
  const saveChanges = () =>
    templateCall(async () => {
      if (!current) return;
      const row = await updateMessageTemplate(current.id, { name: current.name, body: text });
      setTemplates((list) => (list ?? []).map((t) => (t.id === row.id ? row : t)));
    });
  const remove = () =>
    templateCall(async () => {
      if (!current) return;
      await deleteMessageTemplate(current.id);
      setTemplates((list) => (list ?? []).filter((t) => t.id !== current.id));
      setSelected("suggested");
      setText(template(includeLink));
      setConfirmDelete(false);
    });
  /** A name for a new message: its first line, without emojis or asterisks. */
  const suggestName = () =>
    (text.split("\n").find((l) => l.replace(/[^\p{L}\p{N}]/gu, "").length > 0) ?? "Mi mensaje")
      .replace(/[^\p{L}\p{N}\s¡!¿?.,$-]/gu, "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, MAX_TEMPLATE_NAME) || "Mi mensaje";

  const markSent = (key: string) => {
    setSent((current) => {
      const next = new Set(current).add(key);
      saveSent(raffle.id, next);
      return next;
    });
  };

  const shareToGroup = async () => {
    if (typeof navigator !== "undefined" && navigator.share) {
      try {
        await navigator.share({ text: groupText });
        return;
      } catch (err) {
        if ((err as Error).name === "AbortError") return;
      }
    }
    window.open(whatsAppUrl(null, groupText), "_blank", "noopener,noreferrer");
  };

  return (
    <BottomSheet title="Mensaje a compradores" subtitle={raffle.name} onClose={onClose}>
      {owingCount > 0 && (
        <div className="grid grid-cols-2 gap-1 rounded-full border border-line bg-surface-2 p-1" role="tablist" aria-label="Tipo de mensaje">
          {(
            [
              ["reminder", "Recordar pago"],
              ["general", "Mis mensajes"],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              role="tab"
              aria-selected={mode === value}
              onClick={() => setMode(value)}
              className={`h-10 rounded-full text-sm font-semibold transition ${mode === value ? "bg-gold-400 text-[#241a02]" : "text-text-muted"}`}
            >
              {label}
            </button>
          ))}
        </div>
      )}

      {mode === "reminder" && preview ? (
        <div className="space-y-2">
          <p className="text-sm text-text-muted">
            A cada uno le llega su mensaje: sus números, lo que debe ahora{stageSettings ? " para jugar el próximo sorteo" : ""} y tus
            cuentas de pago. Así le llega a <span className="font-semibold text-text">{preview.name.trim().split(/\s+/)[0]}</span>:
          </p>
          <div className="whitespace-pre-wrap rounded-xl border border-line bg-surface-2 px-4 py-3 text-sm leading-relaxed text-text" data-testid="reminder-preview">
            {preview.reminder}
          </div>
          <p className="text-xs text-text-muted">Toca un nombre de la lista para ver su mensaje.</p>
        </div>
      ) : (
        <>
          <div className="space-y-2">
            <p className="text-sm font-medium text-text-muted">Elige un mensaje o escribe uno nuevo</p>
            <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1 scrollbar-thin" role="tablist" aria-label="Mis mensajes">
              <Chip active={selected === "suggested"} onClick={() => pick("suggested")}>
                Sugerido
              </Chip>
              {templates === null ? (
                <span className="flex h-9 items-center px-2 text-text-muted">
                  <Spinner size={14} />
                </span>
              ) : (
                templates.map((t) => (
                  <Chip key={t.id} active={selected === t.id} onClick={() => pick(t.id)}>
                    <span className="block max-w-[11rem] truncate">{t.name}</span>
                  </Chip>
                ))
              )}
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between gap-3">
              <label htmlFor="broadcastText" className="text-sm font-medium text-text-muted">
                {current ? current.name : "Mensaje"}
              </label>
              <div className="flex items-center gap-3">
                {edited && (
                  <button type="button" onClick={() => pick(selected)} className="text-xs font-semibold text-gold-400">
                    Deshacer cambios
                  </button>
                )}
                {text && (
                  <button
                    type="button"
                    onClick={() => {
                      setText("");
                      textRef.current?.focus();
                    }}
                    className="h-8 rounded-full border border-line px-3 text-xs font-semibold text-text"
                  >
                    Vaciar
                  </button>
                )}
              </div>
            </div>
            <textarea
              id="broadcastText"
              ref={textRef}
              value={text}
              maxLength={MAX_TEMPLATE_BODY}
              onChange={(e) => setText(e.target.value)}
              rows={12}
              placeholder="Escribe o pega aquí tu mensaje (mantén presionado y toca Pegar)."
              className="w-full rounded-xl border border-line bg-surface-2 px-4 py-3 text-sm leading-relaxed text-text outline-none focus:border-gold-400"
            />
            <div className="flex flex-wrap items-center gap-1.5" aria-label="Agregar datos de cada persona">
              <span className="text-xs text-text-muted">Agregar:</span>
              {MESSAGE_FIELDS.map((f) => (
                <button
                  key={f.token}
                  type="button"
                  onClick={() => insertField(f.token)}
                  title={f.hint}
                  aria-label={`Agregar ${f.label.toLowerCase()} (${f.hint})`}
                  className="h-8 rounded-full border border-gold-600/50 px-3 text-xs font-semibold text-gold-400 transition active:scale-95"
                >
                  + {f.label}
                </button>
              ))}
            </div>
            <p className="text-xs text-text-muted">
              Los campos entre llaves se cambian por los datos de cada persona: <span className="font-mono text-gold-400">{"{nombre}"}</span>,{" "}
              <span className="font-mono text-gold-400">{"{numeros}"}</span>, <span className="font-mono text-gold-400">{"{debe}"}</span> y{" "}
              <span className="font-mono text-gold-400">{"{rifa}"}</span>. Los asteriscos salen en negrita en WhatsApp.
            </p>

            {!canManageTemplates ? (
              <p className="text-xs text-text-muted">
                Los mensajes los guarda el organizador. Puedes cambiar el texto antes de enviarlo; el cambio no se guarda.
              </p>
            ) : naming !== null ? (
              <div className="space-y-2 rounded-xl border border-gold-600/40 p-3">
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-text-muted">Nombre del mensaje</span>
                  <input
                    value={naming}
                    maxLength={MAX_TEMPLATE_NAME}
                    onChange={(e) => setNaming(e.target.value)}
                    aria-label="Nombre del mensaje"
                    className="h-11 w-full min-w-0 rounded-xl border border-line bg-bg-elevated px-3 text-base text-text outline-none focus:border-gold-400"
                  />
                </label>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setNaming(null)}
                    disabled={savingTemplate}
                    className="h-10 flex-1 rounded-xl border border-line text-xs font-semibold text-text"
                  >
                    Cancelar
                  </button>
                  <button
                    type="button"
                    onClick={saveNew}
                    disabled={savingTemplate}
                    className="flex h-10 flex-1 items-center justify-center rounded-xl bg-gold-300 text-xs font-bold text-[#241a02] disabled:opacity-60"
                  >
                    {savingTemplate ? <Spinner size={14} /> : "Guardar mensaje"}
                  </button>
                </div>
              </div>
            ) : confirmDelete && current ? (
              <div className="flex items-center gap-2 rounded-xl border border-red-500/40 p-2">
                <span className="flex-1 px-1 text-xs text-text-muted">¿Borrar «{current.name}»?</span>
                <button type="button" onClick={() => setConfirmDelete(false)} className="h-9 rounded-xl border border-line px-3 text-xs font-semibold text-text">
                  No
                </button>
                <button
                  type="button"
                  onClick={remove}
                  disabled={savingTemplate}
                  className="flex h-9 items-center rounded-xl bg-red-500/15 px-3 text-xs font-semibold text-red-300"
                >
                  {savingTemplate ? <Spinner size={14} /> : "Sí, borrar"}
                </button>
              </div>
            ) : (
              <div className="flex flex-wrap gap-2">
                {current && edited && (
                  <button
                    type="button"
                    onClick={saveChanges}
                    disabled={savingTemplate || !text.trim()}
                    className="flex h-10 items-center justify-center rounded-full bg-gold-300 px-4 text-xs font-bold text-[#241a02] disabled:opacity-60"
                  >
                    {savingTemplate ? <Spinner size={14} /> : "Guardar cambios"}
                  </button>
                )}
                {(!current || edited) && (
                  <button
                    type="button"
                    onClick={() => {
                      setTemplateError(null);
                      setNaming(suggestName());
                    }}
                    disabled={!text.trim()}
                    className="h-10 rounded-full border border-gold-600/50 px-4 text-xs font-semibold text-gold-400 disabled:opacity-50"
                  >
                    {current ? "Guardar como nuevo" : "Guardar en mis mensajes"}
                  </button>
                )}
                {current && (
                  <button
                    type="button"
                    onClick={() => setConfirmDelete(true)}
                    className="h-10 rounded-full px-3 text-xs font-semibold text-text-muted underline-offset-2 hover:underline"
                  >
                    Borrar
                  </button>
                )}
              </div>
            )}
            {templateError && <p className="text-xs text-red-400">{templateError}</p>}
          </div>

          <div className="space-y-2">
            {link && (
              <Toggle checked={includeLink} onChange={toggleLink} label="Incluir el enlace de la rifa" />
            )}
            {owingCount > 0 && !text.includes("{debe}") && (
              <Toggle
                checked={addDue}
                onChange={setAddDue}
                label="Agregar a quien debe lo que le falta pagar"
                hint={stageSettings ? "Lo que necesita para jugar el próximo sorteo y hasta cuándo." : "Sus números pendientes y el valor."}
              />
            )}
          </div>

          <div className="rounded-2xl border border-line bg-bg-elevated p-4">
            <p className="text-sm font-semibold text-text">Para un grupo o tu estado</p>
            <p className="mt-0.5 text-xs text-text-muted">
              El mismo mensaje, sin nombre.{personalOnly ? " Ahí {numeros} dice “tu número” y {debe} queda vacío: esos datos son para enviar uno por uno." : ""}
            </p>
            <div className="mt-3 flex gap-2">
              <button
                type="button"
                onClick={shareToGroup}
                className="flex h-10 flex-1 items-center justify-center gap-2 rounded-full bg-[#25d366] px-4 text-sm font-bold text-[#062b14] transition active:scale-95"
              >
                <WhatsAppGlyph className="h-4 w-4" />
                Compartir
              </button>
              <CopyButton text={groupText} label="mensaje" className="h-10 px-4" />
            </div>
          </div>
        </>
      )}

      <div className="space-y-3">
        <div className="flex items-baseline justify-between gap-3">
          <p className="text-sm font-semibold text-text">Uno por uno</p>
          {reachable.length > 0 && (
            <p className="text-xs text-text-muted" aria-live="polite">
              Enviados {sentCount} de {reachable.length}
            </p>
          )}
        </div>
        {mode === "general" && (
        <div className="flex gap-2" role="tablist" aria-label="A quién">
          <Chip active={audience === "all"} onClick={() => setAudience("all")}>
            Todos · {recipients.length}
          </Chip>
          <Chip active={audience === "upToDate"} onClick={() => setAudience("upToDate")}>
            Al día · {recipients.length - owingCount}
          </Chip>
          <Chip active={audience === "owing"} onClick={() => setAudience("owing")}>
            Deben · {owingCount}
          </Chip>
        </div>
        )}

        {visible.length === 0 ? (
          <p className="py-6 text-center text-sm text-text-muted">Nadie en este grupo.</p>
        ) : (
          <ul className="divide-y divide-line overflow-hidden rounded-2xl border border-line">
            {visible.map((r) => {
              const phone = normalizeWhatsAppPhone(r.phone);
              const done = sent.has(sentId(r));
              const message =
                mode === "reminder"
                  ? r.reminder!
                  : fillMessage(text, raffle.name, { name: r.name, holdings: r.holdings, due: r.due }, appendDue ? r.dueLine : null);
              return (
                <li key={r.key} className={`flex items-center gap-3 px-4 py-3 ${done ? "bg-green-500/5" : ""}`}>
                  <button
                    type="button"
                    disabled={mode !== "reminder"}
                    onClick={() => setPreviewKey(r.key)}
                    aria-label={mode === "reminder" ? `Ver el mensaje de ${r.name}` : undefined}
                    className="min-w-0 flex-1 text-left disabled:cursor-default"
                  >
                    <span className={`block truncate text-sm font-semibold ${mode === "reminder" && preview?.key === r.key ? "text-gold-400" : "text-text"}`}>{r.name}</span>
                    <span className="block truncate text-xs text-text-muted">
                      {r.numbers.map((n) => formatNumberValue(n.value)).join(", ")}
                      {r.due > 0 && <span className="text-gold-400"> · debe {formatCurrency(r.due)}</span>}
                    </span>
                  </button>
                  {phone ? (
                    <a
                      href={whatsAppUrl(phone, message)}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => markSent(sentId(r))}
                      aria-label={`Enviar a ${r.name}`}
                      className={`flex h-9 shrink-0 items-center gap-1.5 rounded-full px-3.5 text-xs font-bold transition active:scale-95 ${
                        done ? "border border-green-500/40 text-green-400" : "bg-[#25d366] text-[#062b14]"
                      }`}
                    >
                      {done ? "Enviado" : "Enviar"}
                    </a>
                  ) : (
                    <span className="shrink-0 text-xs text-text-muted">Sin teléfono</span>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {withoutPhone > 0 && (
          <p className="text-xs text-text-muted">
            {withoutPhone === 1 ? "1 persona no tiene" : `${withoutPhone} personas no tienen`} teléfono: agrégalo desde
            Participantes{mode === "general" ? " o mándales el mensaje del grupo" : ""}.
          </p>
        )}
      </div>
    </BottomSheet>
  );
}

function Toggle({ checked, onChange, label, hint }: { checked: boolean; onChange: (on: boolean) => void; label: string; hint?: string }) {
  return (
    <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-line bg-surface-2 px-4 py-3">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="mt-0.5 h-4 w-4 accent-[var(--color-gold-400,#e5b94e)]" />
      <span className="min-w-0">
        <span className="block text-sm text-text">{label}</span>
        {hint && <span className="block text-xs text-text-muted">{hint}</span>}
      </span>
    </label>
  );
}

function Chip({ active, onClick, children }: { active: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      onClick={onClick}
      className={`h-9 rounded-full border px-3.5 text-xs font-semibold transition active:scale-95 ${
        active ? "border-gold-400 bg-gold-400/10 text-gold-400" : "border-line text-text-muted"
      }`}
    >
      {children}
    </button>
  );
}

function WhatsAppGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="currentColor" aria-hidden="true">
      <path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2zm0 18.2c-1.5 0-3-.4-4.2-1.2l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8-.2-.1-.4-.1-.6.1l-.8 1c-.1.2-.3.2-.5.1a6.7 6.7 0 0 1-3.3-2.9c-.2-.4.2-.4.7-1.3.1-.2 0-.3 0-.4l-.8-1.8c-.2-.5-.4-.4-.6-.4h-.5a1 1 0 0 0-.7.3 3 3 0 0 0-.9 2.2 5.2 5.2 0 0 0 1.1 2.7 11.9 11.9 0 0 0 4.6 4c1.7.7 2.4.8 3.2.7.5-.1 1.5-.6 1.8-1.2.2-.6.2-1.1.1-1.2l-.4-.3z" />
    </svg>
  );
}
