/**
 * Ограничение на честотата, еднократност на ALTCHA решенията и почистване на
 * старите редове в D1. Функциите приемат `now` отвън, за да се тестват с
 * фиксиран часовник.
 */
import { fingerprint } from "./crypto.ts";
import { sofiaDate } from "./dates.ts";
import type { D1Like } from "./types.ts";

export const LOGIN_TTL_MINUTES = 20;
export const IDLE_ACCOUNT_YEARS = 3;
export const LEAD_TTL_DAYS = 730;

const iso = (at: Date) => at.toISOString();
export const ago = (at: Date, seconds: number) => new Date(at.getTime() - seconds * 1000).toISOString();

/* Ограничение на честотата (отпечатъци, не сурови IP/имейли) */

export interface Limit {
  kind: string;
  max: number;
  seconds: number;
}

const HOUR = 60 * 60;

export const LIMITS = {
  /** Поискани кодове за вход */
  loginIp: { kind: "login_ip", max: 10, seconds: HOUR },
  loginEmail: { kind: "login_email", max: 5, seconds: HOUR },
  loginEmailDay: { kind: "login_email", max: 10, seconds: 24 * HOUR },
  /** Опити за въвеждане на код */
  codeIp: { kind: "code_ip", max: 30, seconds: HOUR },
  leadIp: { kind: "lead_ip", max: 5, seconds: HOUR },
} satisfies Record<string, Limit>;

export async function overLimit(db: D1Like, secret: string, limit: Limit, value: string, now: Date): Promise<boolean> {
  const row = await db
    .prepare("SELECT COUNT(*) AS n FROM attempts WHERE kind = ? AND key = ? AND created_at > ?")
    .bind(limit.kind, await fingerprint(secret, limit.kind, value), ago(now, limit.seconds))
    .first<{ n: number }>();
  return (row?.n ?? 0) >= limit.max;
}

export async function recordAttempt(db: D1Like, secret: string, limit: Limit, value: string, now: Date): Promise<void> {
  await db
    .prepare("INSERT INTO attempts (kind, key, created_at) VALUES (?, ?, ?)")
    .bind(limit.kind, await fingerprint(secret, limit.kind, value), iso(now))
    .run();
}

/** ALTCHA решението важи веднъж: връща false, ако този challenge вече е ползван. */
export async function claimChallenge(db: D1Like, challenge: string, now: Date): Promise<boolean> {
  const key = challenge.slice(0, 64);
  const seen = await db.prepare("SELECT 1 AS x FROM attempts WHERE kind = 'pow' AND key = ?").bind(key).first();
  if (seen) return false;
  await db.prepare("INSERT INTO attempts (kind, key, created_at) VALUES ('pow', ?, ?)").bind(key, iso(now)).run();
  return true;
}

/* Почистване (cron) */

export interface CleanupResult {
  codes: number;
  sessions: number;
  accounts: number;
  leads: number;
}

const changes = (r: unknown) => (r as { meta?: { changes?: number } })?.meta?.changes ?? 0;

/** Формата за фирми иска само миграция 0001, затова се чисти отделно от профилите. */
export async function cleanupLeads(db: D1Like, now: Date): Promise<number> {
  const results = await db.batch([
    db.prepare("DELETE FROM business_leads WHERE created_at < ?").bind(ago(now, LEAD_TTL_DAYS * 86_400)),
    db.prepare("DELETE FROM attempts WHERE created_at < ?").bind(ago(now, 24 * HOUR)),
  ]);
  return changes(results[0]);
}

/** Изтрива изтеклите кодове и сесии и профилите, които не са отваряни 3 години. */
export async function cleanupAccounts(db: D1Like, now: Date): Promise<Omit<CleanupResult, "leads">> {
  const today = sofiaDate(now);
  const idleBefore = `${Number(today.slice(0, 4)) - IDLE_ACCOUNT_YEARS}${today.slice(4)}`;
  const results = await db.batch([
    db.prepare("DELETE FROM login_codes WHERE created_at < ?").bind(ago(now, LOGIN_TTL_MINUTES * 60)),
    db.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(iso(now)),
    // колите, сроковете и сесиите си отиват с профила (ON DELETE CASCADE)
    db.prepare("DELETE FROM users WHERE seen_on < ?").bind(idleBefore),
  ]);
  return { codes: changes(results[0]), sessions: changes(results[1]), accounts: changes(results[2]) };
}
