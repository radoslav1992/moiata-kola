/**
 * Писмата през Cloudflare Email Service (`send_email` binding EMAIL): кодът за
 * вход и напомнянията. Всяко има текстова и HTML част; HTML-ът е таблица с
 * inline стилове — така се вижда еднакво в Gmail, Outlook и Apple Mail.
 */
import { SITE } from "../site.ts";
import { prettyPlate } from "../checks/types.ts";
import { renewLink, RENEW_LINKS, type RenewLinkConfig } from "../../data/renew-links.ts";
import { endSentence, formatBgDate, formatDaysLeft } from "./dates.ts";
import { LOGIN_TTL_MINUTES } from "./store.ts";
import type { EmailBinding, ReminderKind } from "./types.ts";

export interface Mail {
  to: string;
  subject: string;
  text: string;
  html: string;
  headers?: Record<string, string>;
}

export type SendResult = { ok: true; id: string } | { ok: false; code: string; message: string };

/** Грешки, които значат, че домейнът не е настроен за изпращане — няма смисъл да се опитва със следващия получател. */
export const FATAL_SEND_ERRORS = new Set(["E_SENDER_NOT_VERIFIED", "E_SENDER_DOMAIN_NOT_AVAILABLE", "E_DAILY_LIMIT_EXCEEDED"]);

export const DEFAULT_FROM = `no-reply@${SITE.domain}`;

export async function sendMail(env: { EMAIL?: EmailBinding; EMAIL_FROM?: string }, mail: Mail): Promise<SendResult> {
  if (!env.EMAIL) return { ok: false, code: "E_NO_BINDING", message: "EMAIL binding is not configured" };
  try {
    const result = await env.EMAIL.send({
      from: { email: env.EMAIL_FROM || DEFAULT_FROM, name: SITE.name },
      to: mail.to,
      ...(SITE.email ? { replyTo: SITE.email } : {}),
      subject: mail.subject,
      text: mail.text,
      html: mail.html,
      ...(mail.headers ? { headers: mail.headers } : {}),
    });
    // wrangler dev симулира binding-а и не връща messageId
    return { ok: true, id: result?.messageId ?? "local" };
  } catch (err) {
    const e = err as { code?: string; message?: string };
    console.error("[email]", e.code, e.message);
    return { ok: false, code: e.code ?? "E_UNKNOWN", message: e.message ?? String(err) };
  }
}

/* Текстове по вид */

interface KindText {
  /** Подлог с главна буква: „Винетката“ */
  subject: string;
  /** За изброяване: „винетка“ */
  short: string;
  /** Кой пази данните */
  register: string;
}

export const KIND_TEXT: Record<ReminderKind, KindText> = {
  vignette: { subject: "Винетката", short: "винетка", register: "БГ ТОЛ" },
  go: { subject: "Гражданската отговорност", short: "Гражданска отговорност", register: "Гаранционният фонд" },
  gtp: { subject: "Техническият преглед", short: "технически преглед", register: "ИААА" },
};

export const absoluteUrl = (path: string) => (/^https?:\/\//.test(path) ? path : `${SITE.url}${path}`);
export const garageUrl = `${SITE.url}/garazh`;
export const signinUrl = (link: string) => `${SITE.url}/vhod?t=${link}`;
export const unsubscribeUrl = (signedUser: string) => `${SITE.url}/napomnyane/otpisvane?u=${signedUser}`;

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/* Същите цветове като в src/styles/global.css */
const C = { sign: "#00603a", ink: "#1f2623", soft: "#46514c", line: "#d5ddd8", canvas: "#eef2ef", amber: "#7a4a00", red: "#c4141f" };
const FONT = "Arial,Helvetica,sans-serif";

function button(href: string, label: string): string {
  return `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:22px 0 8px"><tr><td style="background:${C.sign};border-radius:8px">
<a href="${esc(href)}" style="display:inline-block;padding:13px 22px;font:700 16px/1.2 ${FONT};color:#ffffff;text-decoration:none">${esc(label)}</a>
</td></tr></table>`;
}

const p = (html: string, extra = "") => `<p style="margin:0 0 12px;${extra}">${html}</p>`;

/** Номерът като табелка — таблица, защото Outlook не познава flex. */
function plateTag(plate: string): string {
  return `<table role="presentation" cellpadding="0" cellspacing="0" style="border:2px solid #000000;border-radius:5px;border-collapse:separate;margin:0 0 10px"><tr>
<td style="background:#003399;padding:4px 5px;font:700 11px/1 ${FONT};color:#ffffff;border-radius:2px 0 0 2px">BG</td>
<td style="background:#ffffff;padding:4px 10px;font:700 18px/1.1 ${FONT};letter-spacing:1px;color:#000000">${esc(prettyPlate(plate))}</td>
</tr></table>`;
}

function layout(opts: { preheader: string; heading: string; body: string; footer: string }): string {
  return `<!doctype html>
<html lang="bg"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(opts.heading)}</title></head>
<body style="margin:0;padding:0;background:${C.canvas}">
<span style="display:none!important;opacity:0;color:transparent;height:0;width:0;overflow:hidden">${esc(opts.preheader)}</span>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${C.canvas}"><tr><td align="center" style="padding:20px 10px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-collapse:separate;border-radius:12px">
<tr><td style="background:${C.sign};padding:16px 24px;border-radius:12px 12px 0 0;font:700 18px/1.2 ${FONT};color:#ffffff">${esc(SITE.name)}</td></tr>
<tr><td style="padding:24px 24px 12px;font:400 16px/1.55 ${FONT};color:${C.ink}">
<h1 style="margin:0 0 16px;font:700 23px/1.25 ${FONT};color:${C.ink}">${esc(opts.heading)}</h1>
${opts.body}
</td></tr>
<tr><td style="padding:16px 24px 24px;font:400 13px/1.6 ${FONT};color:${C.soft}">
<div style="border-top:1px solid ${C.line};padding-top:14px">${opts.footer}</div>
</td></tr>
</table></td></tr></table></body></html>`;
}

/* Вход */

export function loginEmail(f: { code: string; link: string; plate?: string }): Omit<Mail, "to"> {
  const url = signinUrl(f.link);
  const spaced = `${f.code.slice(0, 3)} ${f.code.slice(3)}`;
  const purpose = f.plate ? `Впишете го на страницата, за да включим напомнянията за ${prettyPlate(f.plate)}.` : "Впишете го на страницата, от която го поискахте.";
  const ttl = `Кодът важи ${LOGIN_TTL_MINUTES} минути и работи веднъж.`;
  const notYou = "Ако не сте искали код, не правете нищо. Без него никой не може да влезе с вашия имейл.";
  return {
    subject: `${f.code} е кодът ви за ${SITE.name}`,
    text: [`Кодът ви за вход: ${f.code}`, "", purpose, ttl, "", "Или влезте направо от тази връзка:", url, "", notYou, "", `${SITE.name}, ${SITE.domain}`].join("\n"),
    html: layout({
      preheader: `${purpose} ${ttl}`,
      heading: "Кодът ви за вход",
      body:
        `<p style="margin:0 0 14px;font:700 38px/1.1 ${FONT};letter-spacing:4px;color:${C.ink}">${spaced}</p>` +
        p(esc(purpose)) +
        p(esc(ttl), `color:${C.soft};font-size:14px`) +
        button(url, "Влез направо"),
      footer: esc(notYou),
    }),
  };
}

/* Напомняне */

/**
 * Какво знаем за срока в деня на писмото:
 *   confirmed  — питахме регистъра днес, срокът е същият и няма подновяване
 *   missing    — питахме днес и регистърът вече не показва валиден
 *   unverified — регистърът не отговори; датата е от последната успешна справка
 *   manual     — ГТП: проверката иска код, датата е от потребителя или от негова справка
 */
export type DueState = "confirmed" | "missing" | "unverified" | "manual";

export interface DueItem {
  kind: ReminderKind;
  plate: string;
  label: string | null;
  /** ГГГГ-ММ-ДД */
  validTo: string;
  checkedOn: string;
  daysLeft: number;
  state: DueState;
}

const NEW_ONE: Record<ReminderKind, string> = { vignette: "нова винетка", go: "нова полица", gtp: "нов преглед" };

function stateText(item: DueItem): string {
  const k = KIND_TEXT[item.kind];
  switch (item.state) {
    case "confirmed":
      return item.kind === "go"
        ? "Проверихме днес: в Гаранционния фонд няма нова полица за след тази дата."
        : `Проверихме днес: ${k.register} показва същата дата.`;
    case "missing":
      return "Възможно е да е върната, или номерът на колата да е сменен. Проверете я, преди да тръгнете.";
    case "unverified":
      return `Днес ${k.register} не отговори, затова датата е от справката на ${formatBgDate(item.checkedOn)} Ако вече имате ${NEW_ONE[item.kind]}, всичко е наред.`;
    case "manual":
      return "ИААА иска код от картинка, затова не можем да проверим сами дали вече сте минали. След прегледа обновете датата в гаража, за да ви напомним и догодина.";
  }
}

const carName = (item: DueItem) => (item.label ? `${prettyPlate(item.plate)} (${item.label})` : prettyPlate(item.plate));
/** „изтича след 3 дни“, а ако регистърът вече не показва запис — точно това */
const happens = (item: DueItem) =>
  item.state === "missing" ? `не се вижда в ${KIND_TEXT[item.kind].register}` : `изтича ${formatDaysLeft(item.daysLeft)}`;
const headline = (item: DueItem) => `${KIND_TEXT[item.kind].subject} ${happens(item)}`;
const lastDay = (item: DueItem) => (item.state === "missing" ? "По последната справка важеше до" : "Последният ден е");

/** Едно писмо за всички срокове на човека, чийто ред е дошъл днес. */
export function reminderEmail(f: {
  items: DueItem[];
  signedUser: string;
  renewLinks?: Record<ReminderKind, RenewLinkConfig>;
}): Omit<Mail, "to"> {
  const items = [...f.items].sort((a, b) => a.daysLeft - b.daysLeft);
  const first = items[0]!;
  const plates = [...new Set(items.map((i) => prettyPlate(i.plate)))];
  const subject =
    items.length === 1
      ? `${KIND_TEXT[first.kind].subject} на ${prettyPlate(first.plate)} ${happens(first)}`
      : `Изтичат ${items.length} срока за ${plates.length === 1 ? plates[0] : `${plates.length} коли`}, първият ${formatDaysLeft(first.daysLeft)}`;
  const heading = items.length === 1 ? headline(first) : "Наближават няколко срока";
  const unsubscribe = unsubscribeUrl(f.signedUser);
  const why = `Пишем ви, защото следите тези срокове в ${SITE.domain}.`;
  const unofficial = "Сайтът е неофициален. Меродавни са официалните регистри.";
  const links = items.map((i) => renewLink(i.kind, f.renewLinks ?? RENEW_LINKS));

  const text = items.flatMap((item, i) => {
    const link = links[i]!;
    return [
      `${carName(item)}: ${headline(item).replace(/^./, (c) => c.toLowerCase())}`,
      endSentence(`${lastDay(item)} ${formatBgDate(item.validTo)}`),
      stateText(item),
      `${link.label}: ${absoluteUrl(link.href)}`,
      ...(link.disclosure ? [link.disclosure] : []),
      "",
    ];
  });

  const html = items
    .map((item, i) => {
      const link = links[i]!;
      const title =
        items.length === 1
          ? ""
          : `<p style="margin:0 0 4px;font:700 18px/1.3 ${FONT};color:${item.daysLeft <= 3 ? C.red : C.amber}">${esc(headline(item))}</p>`;
      return (
        `<div style="${i ? `border-top:1px solid ${C.line};margin-top:18px;padding-top:18px` : ""}">` +
        plateTag(item.plate) +
        (item.label ? p(esc(item.label), `color:${C.soft};font-size:14px`) : "") +
        title +
        p(`${lastDay(item)} <strong>${esc(formatBgDate(item.validTo))}</strong>`) +
        p(esc(stateText(item)), `color:${C.soft};font-size:15px`) +
        p(
          `<a href="${esc(absoluteUrl(link.href))}"${link.partner ? ' rel="sponsored nofollow noopener"' : ""} style="color:${C.sign};font-weight:700">${esc(link.label)}</a>` +
            (link.disclosure ? `<br><span style="color:${C.soft};font-size:13px">${esc(link.disclosure)}</span>` : ""),
        ) +
        "</div>"
      );
    })
    .join("");

  return {
    subject,
    text: [...text, `Всички срокове: ${garageUrl}`, "", "--", why, `Спиране на напомнянията: ${unsubscribe}`, unofficial].join("\n"),
    html: layout({
      preheader: items.length === 1 ? `${lastDay(first)} ${formatBgDate(first.validTo)}` : items.map((i) => `${KIND_TEXT[i.kind].short} ${formatDaysLeft(i.daysLeft)}`).join(", "),
      heading,
      body: html + button(garageUrl, "Отвори гаража"),
      footer: `${esc(why)} <a href="${esc(unsubscribe)}" style="color:${C.soft}">Спри напомнянията</a><br>${esc(unofficial)}`,
    }),
    // RFC 8058: пощенските клиенти показват собствен бутон „Отписване“ и го изпълняват с един POST
    headers: { "List-Unsubscribe": `<${unsubscribe}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
  };
}
