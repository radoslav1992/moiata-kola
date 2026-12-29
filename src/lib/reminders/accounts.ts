/**
 * Вход по имейл, без парола. Човекът получава писмо с шестцифрен код и с
 * връзка; кодът се пише в същия браузър, а връзката работи и в друг (само с
 * натискане на бутон — скенерите на пощите отварят връзките предварително).
 *
 * В базата са само хешове: на сесията, на ключа на браузъра, на кода и на връзката.
 */
import { hashToken, hmacHex, isTokenShaped, newCode, newToken, timingSafeEqual } from "./crypto.ts";
import { HINT_COOKIE, SESSION_COOKIE } from "./cookies.ts";
import { sofiaDate } from "./dates.ts";
import { addCar, parseManualDate, saveDeadline } from "./garage.ts";
import { ago, LOGIN_TTL_MINUTES } from "./store.ts";
import type { D1Like, UserRow } from "./types.ts";

export { HINT_COOKIE, SESSION_COOKIE };
export const SESSION_DAYS = 180;
export const MAX_CODE_TRIES = 5;

const DAY = 86_400_000;

/** Колата от проверката, от която е поискан входът. */
export interface PendingCar {
  plate: string;
  /** ГГГГ-ММ-ДД от справката за ГТП, която човекът току-що е направил */
  gtp?: string;
}

export interface LoginStart {
  /** Остава в браузъра, поискал кода */
  flow: string;
  code: string;
  link: string;
}

const codeHash = (secret: string, flow: string, code: string) => hmacHex(secret, `login:${flow}:${code}`);

export async function startLogin(db: D1Like, secret: string, email: string, pending: PendingCar | null, now: Date): Promise<LoginStart> {
  const start = { flow: newToken(), code: newCode(), link: newToken() };
  await db
    .prepare("INSERT INTO login_codes (flow_hash, email, code_hash, link_hash, pending, created_at) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(
      await hashToken(start.flow),
      email,
      await codeHash(secret, start.flow, start.code),
      await hashToken(start.link),
      pending ? JSON.stringify(pending) : null,
      now.toISOString(),
    )
    .run();
  return start;
}

interface LoginRow {
  flow_hash: string;
  email: string;
  code_hash: string;
  pending: string | null;
}

const freshAfter = (now: Date) => ago(now, LOGIN_TTL_MINUTES * 60);

export type CodeVerdict = { status: "ok"; email: string; pending: PendingCar | null } | { status: "wrong" | "expired" };

/** Проверява кода. Опитът се брои преди сравнението, така че паралелни заявки не дават повече опити. */
export async function redeemCode(db: D1Like, secret: string, flow: unknown, code: unknown, now: Date): Promise<CodeVerdict> {
  if (!isTokenShaped(flow)) return { status: "expired" };
  const flowHash = await hashToken(flow);
  const row = await db
    .prepare("UPDATE login_codes SET tries = tries + 1 WHERE flow_hash = ? AND created_at > ? AND tries < ? RETURNING *")
    .bind(flowHash, freshAfter(now), MAX_CODE_TRIES)
    .first<LoginRow>();
  if (!row) return { status: "expired" };
  const digits = typeof code === "string" ? code.replace(/\D/g, "") : "";
  if (!timingSafeEqual(await codeHash(secret, flow, digits), row.code_hash)) return { status: "wrong" };
  return (await claim(db, "flow_hash", flowHash)) ?? { status: "expired" };
}

/** За страницата /vhod: чия е връзката, без да я изразходва. */
export async function peekLink(db: D1Like, link: unknown, now: Date): Promise<string | null> {
  if (!isTokenShaped(link)) return null;
  const row = await db
    .prepare("SELECT email FROM login_codes WHERE link_hash = ? AND created_at > ?")
    .bind(await hashToken(link), freshAfter(now))
    .first<{ email: string }>();
  return row?.email ?? null;
}

export async function redeemLink(db: D1Like, link: unknown, now: Date): Promise<CodeVerdict> {
  if (!(await peekLink(db, link, now))) return { status: "expired" };
  return (await claim(db, "link_hash", await hashToken(link as string))) ?? { status: "expired" };
}

/** Редът се трие със самото прочитане — кодът и връзката важат общо един път. */
async function claim(db: D1Like, column: "flow_hash" | "link_hash", hash: string): Promise<CodeVerdict | null> {
  const row = await db.prepare(`DELETE FROM login_codes WHERE ${column} = ? RETURNING email, pending`).bind(hash).first<LoginRow>();
  return row ? { status: "ok", email: row.email, pending: row.pending ? (JSON.parse(row.pending) as PendingCar) : null } : null;
}

/** Създава профила при първо влизане, добавя колата от проверката и отваря сесия. */
export async function finishLogin(
  db: D1Like,
  email: string,
  pending: PendingCar | null,
  now: Date,
): Promise<{ user: UserRow; token: string; carLimit: boolean }> {
  const today = sofiaDate(now);
  const user = await db
    .prepare(
      `INSERT INTO users (email, created_at, seen_on) VALUES (?1, ?2, ?3)
       ON CONFLICT (email) DO UPDATE SET seen_on = excluded.seen_on RETURNING *`,
    )
    .bind(email, now.toISOString(), today)
    .first<UserRow>();
  if (!user) throw new Error("users: upsert returned no row");

  let carLimit = false;
  if (pending) {
    const car = await addCar(db, user.id, pending.plate, now);
    const gtp = parseManualDate(pending.gtp, today);
    if (car && gtp) await saveDeadline(db, car.id, { kind: "gtp", validTo: gtp, source: "manual" }, now);
    // Човекът току-що поиска да му пишем за тази кола
    if (user.mail_off_at) await setMail(db, user.id, true, now);
    carLimit = !car;
  }

  const token = newToken();
  await db
    .prepare("INSERT INTO sessions (hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)")
    .bind(await hashToken(token), user.id, now.toISOString(), new Date(now.getTime() + SESSION_DAYS * DAY).toISOString())
    .run();
  return { user, token, carLimit };
}

/* Сесия */

export function readCookie(request: Request, name: string): string | null {
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const eq = part.indexOf("=");
    if (eq > 0 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return null;
}

export function sessionCookies(token: string): string[] {
  const age = `Max-Age=${SESSION_DAYS * 86_400}`;
  return [
    `${SESSION_COOKIE}=${token}; Path=/; ${age}; HttpOnly; Secure; SameSite=Lax`,
    `${HINT_COOKIE}=1; Path=/; ${age}; Secure; SameSite=Lax`,
  ];
}

export const clearedCookies = (): string[] => [
  `${SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`,
  `${HINT_COOKIE}=; Path=/; Max-Age=0; Secure; SameSite=Lax`,
];

/** Влезлият потребител или null. Сесията се удължава при ползване, по веднъж на ден. */
export async function currentUser(request: Request, db: D1Like, now: Date): Promise<{ user: UserRow; token: string; renewed: boolean } | null> {
  const token = readCookie(request, SESSION_COOKIE);
  if (!isTokenShaped(token)) return null;
  const hash = await hashToken(token);
  const user = await db
    .prepare("SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.hash = ? AND s.expires_at > ?")
    .bind(hash, now.toISOString())
    .first<UserRow>();
  if (!user) return null;
  const today = sofiaDate(now);
  const renewed = user.seen_on !== today;
  if (renewed) {
    await db.batch([
      db.prepare("UPDATE users SET seen_on = ? WHERE id = ?").bind(today, user.id),
      db.prepare("UPDATE sessions SET expires_at = ? WHERE hash = ?").bind(new Date(now.getTime() + SESSION_DAYS * DAY).toISOString(), hash),
    ]);
  }
  return { user, token, renewed };
}

export async function endSession(db: D1Like, token: string): Promise<void> {
  await db.prepare("DELETE FROM sessions WHERE hash = ?").bind(await hashToken(token)).run();
}

/* Настройки на профила */

export async function findUser(db: D1Like, id: number): Promise<UserRow | null> {
  return db.prepare("SELECT * FROM users WHERE id = ?").bind(id).first<UserRow>();
}

export async function setMail(db: D1Like, userId: number, on: boolean, now: Date): Promise<void> {
  await db.prepare("UPDATE users SET mail_off_at = ? WHERE id = ?").bind(on ? null : now.toISOString(), userId).run();
}

/** Изтрива всичко за имейла: профила с колите и сесиите, чакащите кодове и запитванията от /za-firmi. */
export async function deleteAccount(db: D1Like, user: UserRow): Promise<void> {
  await db.batch([
    db.prepare("DELETE FROM users WHERE id = ?").bind(user.id),
    db.prepare("DELETE FROM login_codes WHERE email = ?").bind(user.email),
    db.prepare("DELETE FROM business_leads WHERE email = ?").bind(user.email),
  ]);
}

/** ivan.petrov@example.com → iv…@example.com */
export function maskEmail(email: string): string {
  const [name = "", domain = ""] = email.split("@");
  return `${name.slice(0, 2)}…@${domain}`;
}
