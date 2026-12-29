/**
 * Входът по имейл: заявките от браузъра. Маршрутите в src/pages/api/account/
 * само подават заявката и binding-ите тук — така логиката се тества директно.
 *
 * Докато профилите не са включени (accountsReady), всичко отговаря с 404.
 */
import { isValidBgPlate, normalizePlate } from "../checks/types.ts";
import { clientIp, isRateLimited } from "../checks/rate-limit.ts";
import { finishLogin, redeemCode, sessionCookies, startLogin, type PendingCar } from "./accounts.ts";
import { createChallenge, serverSecret, verifySolution } from "./crypto.ts";
import { expiryDate, sofiaDate } from "./dates.ts";
import { loginEmail, sendMail } from "./email.ts";
import { parseManualDate } from "./garage.ts";
import { claimChallenge, LIMITS, overLimit, recordAttempt } from "./store.ts";
import { accountsReady, type ReadyEnv, type ReminderEnv } from "./types.ts";

const MESSAGES = {
  not_found: "Напомнянията още не са включени.",
  forbidden: "Заявката беше отхвърлена.",
  rate_limited: "Твърде много опити. Изчакайте малко и опитайте пак.",
  bad_request: "Невалидна заявка.",
  invalid_email: "Проверете имейла — изглежда непълен.",
  captcha: "Защитата срещу автоматични заявки не мина. Опитайте пак.",
  email_failed: "Писмото не тръгна. Опитайте пак след минута.",
  wrong_code: "Кодът не съвпада. Проверете го в писмото.",
  expired_code: "Този код вече не важи. Поискайте нов.",
};

export type ApiError = keyof typeof MESSAGES;

export function json(body: unknown, status = 200, cookies: string[] = []): Response {
  const headers = new Headers({ "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  for (const cookie of cookies) headers.append("set-cookie", cookie);
  return new Response(JSON.stringify(body), { status, headers });
}

export const fail = (status: number, error: ApiError) => json({ error, message: MESSAGES[error] }, status);

/** Защита от заявки от чужди сайтове за методите, които променят данни. */
export function sameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (origin) {
    try {
      return new URL(origin).host === new URL(request.url).host;
    } catch {
      return false;
    }
  }
  const site = request.headers.get("sec-fetch-site");
  return site === null || site === "same-origin" || site === "none";
}

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const EMAIL_PATTERN = /^[^\s@]{1,64}@[^\s@.]+(?:\.[^\s@.]+)+$/;

export function parseEmail(value: unknown): string | null {
  const email = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (!email || email.length > 254 || !EMAIL_PATTERN.test(email) || CONTROL_CHARS.test(email)) return null;
  return email;
}

type Guarded = { env: ReadyEnv; ip: string; body: Record<string, unknown> } | Response;

async function guardPost(request: Request, env: ReminderEnv | undefined): Promise<Guarded> {
  if (!(await accountsReady(env))) return fail(404, "not_found");
  const ip = clientIp(request);
  if (isRateLimited(ip)) return fail(429, "rate_limited");
  if (!sameOrigin(request)) return fail(403, "forbidden");
  try {
    const raw = await request.text();
    const body: unknown = raw.length <= 8000 ? JSON.parse(raw) : null;
    if (!body || typeof body !== "object" || Array.isArray(body)) return fail(400, "bad_request");
    return { env: env as ReadyEnv, ip, body: body as Record<string, unknown> };
  } catch {
    return fail(400, "bad_request");
  }
}

/** GET /api/account/challenge → ALTCHA challenge за формата. */
export async function handleChallenge(request: Request, env: ReminderEnv | undefined, now = new Date()): Promise<Response> {
  if (!(await accountsReady(env))) return fail(404, "not_found");
  if (isRateLimited(clientIp(request))) return fail(429, "rate_limited");
  return json(await createChallenge(await serverSecret(env!.DB!), now.getTime()));
}

function parsePending(body: Record<string, unknown>, now: Date): PendingCar | null {
  const plate = normalizePlate(typeof body.plate === "string" ? body.plate : "");
  if (!isValidBgPlate(plate)) return null;
  const gtp = parseManualDate(expiryDate(body.gtp), sofiaDate(now));
  return { plate, ...(gtp ? { gtp } : {}) };
}

/**
 * POST /api/account/start  { email, altcha, plate?, gtp? } → { flow }
 *
 * Праща код за вход. Отговорът е един и същ за нов и за познат имейл, така че
 * формата не издава кой има профил.
 */
export async function handleStart(request: Request, env: ReminderEnv | undefined, now = new Date()): Promise<Response> {
  const guarded = await guardPost(request, env);
  if (guarded instanceof Response) return guarded;
  const { env: ready, ip, body } = guarded;
  const db = ready.DB;

  const email = parseEmail(body.email);
  if (!email) return fail(400, "invalid_email");

  const secret = await serverSecret(db);
  const verdict = await verifySolution(secret, body.altcha, now.getTime());
  if (!verdict.ok || !(await claimChallenge(db, verdict.challenge, now))) return fail(400, "captcha");

  for (const [limit, value] of [[LIMITS.loginIp, ip], [LIMITS.loginEmail, email], [LIMITS.loginEmailDay, email]] as const) {
    if (await overLimit(db, secret, limit, value, now)) return fail(429, "rate_limited");
  }
  await recordAttempt(db, secret, LIMITS.loginIp, ip, now);
  await recordAttempt(db, secret, LIMITS.loginEmail, email, now);

  const pending = parsePending(body, now);
  const { flow, code, link } = await startLogin(db, secret, email, pending, now);
  const sent = await sendMail(ready, { to: email, ...loginEmail({ code, link, plate: pending?.plate }) });
  if (!sent.ok) return fail(502, "email_failed");
  return json({ flow });
}

/** POST /api/account/verify  { flow, code } → сесийна бисквитка и адреса на гаража */
export async function handleVerify(request: Request, env: ReminderEnv | undefined, now = new Date()): Promise<Response> {
  const guarded = await guardPost(request, env);
  if (guarded instanceof Response) return guarded;
  const { env: ready, ip, body } = guarded;
  const db = ready.DB;

  const secret = await serverSecret(db);
  if (await overLimit(db, secret, LIMITS.codeIp, ip, now)) return fail(429, "rate_limited");
  await recordAttempt(db, secret, LIMITS.codeIp, ip, now);

  const verdict = await redeemCode(db, secret, body.flow, body.code, now);
  if (verdict.status === "wrong") return fail(400, "wrong_code");
  if (verdict.status !== "ok") return fail(410, "expired_code");
  const { token, carLimit } = await finishLogin(db, verdict.email, verdict.pending, now);
  return json({ next: carLimit ? "/garazh?n=palen" : "/garazh" }, 200, sessionCookies(token));
}
