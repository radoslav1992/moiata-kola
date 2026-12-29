/**
 * Редовете на „пътния знак“: един срок = име вляво, оставащи дни вдясно и
 * бележка отдолу. Ползва се от проверките (в браузъра) и от гаража (на
 * сървъра), за да изглежда и да се чете еднакво навсякъде. Чисти функции → HTML низ.
 */
import { daysBetween, daysText, expiryDate, formatBgDate, formatDaysLeft, sofiaDate } from "../reminders/dates.ts";
import type { DeadlineRow, ReminderKind } from "../reminders/types.ts";
import { renewCtaHtml } from "./renew-cta.ts";
import type { CheckKind, CheckResult } from "./types.ts";

export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** ok: спокойно; soon: до 14 дни (жълта кръпка); bad: няма/изтекло (червена); idle: още няма отговор */
export type Tone = "ok" | "soon" | "bad" | "idle";
export const SOON_DAYS = 14;

export interface RowView {
  kind: CheckKind;
  value: string;
  tone: Tone;
  /** Готов HTML под реда */
  noteHtml: string;
  actionHtml?: string;
}

export const ROW_NAMES: Record<CheckKind, string> = {
  vignette: "Винетка",
  insurance: "Гражданска",
  inspection: "ГТП",
};

export const CHECK_OF: Record<ReminderKind, CheckKind> = { vignette: "vignette", go: "insurance", gtp: "inspection" };

export function rowHtml(v: RowView): string {
  return `<div class="sign-row" data-card="${v.kind}">
    <div class="sign-line"><h3 class="sign-name">${ROW_NAMES[v.kind]}</h3><p class="sign-value is-${v.tone}">${esc(v.value)}</p></div>
    ${v.noteHtml ? `<p class="sign-note">${v.noteHtml}</p>` : ""}
    ${v.actionHtml ? `<div class="mt-2">${v.actionHtml}</div>` : ""}
  </div>`;
}

const MISSING: Record<CheckKind, string> = {
  vignette: "Няма валидна винетка.",
  insurance: "Няма валидна Гражданска отговорност.",
  inspection: "В регистъра няма технически преглед за този номер.",
};

const join = (...parts: (string | undefined | null | false)[]) => parts.filter(Boolean).join(" ");
const sentence = (s: string | null | undefined) => (s ? esc(/[.!?]$/.test(s) ? s : `${s}.`) : "");

/** Ред за известна дата: общото между проверката и гаража. */
function datedView(
  kind: CheckKind,
  date: string,
  today: string,
  opts: { valid: boolean; startsOn?: string | null; exempt?: boolean; detail?: string | null },
): RowView {
  const left = daysBetween(today, date);
  const until = `<strong>${formatBgDate(date)}</strong>`;
  // БГ ТОЛ връща срок и за освободените от такса — при тях той е на решението, не на винетката
  if (opts.exempt) {
    return { kind, value: "без такса", tone: "ok", noteHtml: `Колата е освободена от винетна такса до ${until}` };
  }
  if (opts.startsOn && opts.startsOn > today) {
    return {
      kind,
      value: "не още",
      tone: "soon",
      noteHtml: join(`Купена е, но започва на <strong>${formatBgDate(opts.startsOn)}</strong> Важи до ${until}`, sentence(opts.detail)),
    };
  }
  if (!opts.valid || left < 0) {
    return {
      kind,
      value: left >= 0 ? "няма" : kind === "inspection" ? "изтекъл" : "изтекла",
      tone: "bad",
      noteHtml: left >= 0 ? MISSING[kind] : `Последният ден е бил ${until}`,
      actionHtml: renewCtaHtml(kind),
    };
  }
  const soon = left <= SOON_DAYS;
  return {
    kind,
    value: left === 0 ? "днес" : daysText(left),
    tone: soon ? "soon" : "ok",
    noteHtml: join(
      soon ? `Изтича ${formatDaysLeft(left)}, на ${until}` : `Важи до ${until}`,
      sentence(opts.detail),
      // Гаранционният фонд вижда полицата, но не и дали вноските са платени
      kind === "insurance" && "Ако е на вноски, важи само докато ги плащате навреме.",
    ),
    actionHtml: soon ? renewCtaHtml(kind) : undefined,
  };
}

/** Отговор на /api/check/{vignette,insurance} → ред. */
export function viewFromResult(r: CheckResult, now = new Date()): RowView {
  if (r.status !== "ok") {
    const message = r.status === "manual" ? r.note : r.message;
    const official = r.officialUrl;
    return {
      kind: r.kind,
      value: "няма връзка",
      tone: "idle",
      noteHtml: esc(message),
      actionHtml: join(
        `<button type="button" class="sign-link" data-retry="${r.kind}">Опитай пак</button>`,
        official && `<a class="sign-link ml-5" href="${esc(official)}" target="_blank" rel="nofollow noopener" data-official>Официална проверка</a>`,
      ),
    };
  }
  const date = expiryDate(r.validTo);
  if (!date) return { kind: r.kind, value: "няма", tone: "bad", noteHtml: MISSING[r.kind], actionHtml: renewCtaHtml(r.kind) };
  return datedView(r.kind, date, sofiaDate(now), {
    valid: r.valid,
    exempt: r.exempt,
    startsOn: r.startsLater ? expiryDate(r.validFrom) : null,
    detail: r.detail,
  });
}

/** Отговор на справката за ГТП → ред. */
export function viewFromInspection(r: { valid: boolean; validTo?: string; initial?: boolean } | null, now = new Date()): RowView {
  const kind = "inspection";
  if (!r) return { kind, value: "няма", tone: "bad", noteHtml: MISSING.inspection, actionHtml: renewCtaHtml(kind) };
  if (!r.validTo) {
    return r.valid
      ? { kind, value: "валиден", tone: "ok", noteHtml: "ИААА потвърждава прегледа, но не върна дата." }
      : { kind, value: "изтекъл", tone: "bad", noteHtml: "Няма валиден технически преглед.", actionHtml: renewCtaHtml(kind) };
  }
  return datedView(kind, r.validTo, sofiaDate(now), { valid: r.valid, detail: r.initial ? "Първоначален преглед" : null });
}

/** Запазен срок от гаража → ред. */
export function viewFromDeadline(kind: ReminderKind, d: DeadlineRow | undefined, today: string): RowView {
  const check = CHECK_OF[kind];
  if (!d) {
    return kind === "gtp"
      ? { kind: check, value: "няма дата", tone: "idle", noteHtml: "Вземете датата от ИААА с код от картинка или я впишете от знака на стъклото." }
      : { kind: check, value: "проверява се", tone: "idle", noteHtml: "Още нямаме отговор от регистъра." };
  }
  const stamp = d.source === "manual" ? "Датата е вписана от вас." : `Проверено ${d.checked_on === today ? "днес" : `на ${formatBgDate(d.checked_on)}`}`;
  const view = d.valid_to
    ? datedView(check, d.valid_to, today, {
        valid: true,
        startsOn: d.valid_from,
        exempt: d.detail === "Освободена от винетна такса",
        detail: d.detail,
      })
    : { kind: check, value: "няма", tone: "bad" as const, noteHtml: MISSING[check], actionHtml: renewCtaHtml(check) };
  return { ...view, noteHtml: join(view.noteHtml, sentence(stamp)) };
}

export const waitingRow = (kind: CheckKind): string =>
  rowHtml({ kind, value: "", tone: "idle", noteHtml: "Питам регистъра…" }).replace('class="sign-row"', 'class="sign-row sign-wait"');
