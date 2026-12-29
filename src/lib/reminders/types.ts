/**
 * Общи типове за профилите и напомнянията. Binding-ите са описани с минимални
 * интерфейси (както KVLike в checks/cache.ts) — без зависимост от @cloudflare/workers-types.
 *
 * Модулите в тази папка се импортират с относителни пътища и разширение .ts,
 * за да се зареждат и от тестовете (node --test), не само от Vite.
 */

export interface D1Statement {
  bind(...values: unknown[]): D1Statement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  run(): Promise<{ meta: { changes?: number } }>;
}

export interface D1Like {
  prepare(sql: string): D1Statement;
  batch(statements: D1Statement[]): Promise<unknown[]>;
}

/** Cloudflare Email Service (`send_email` binding). */
export interface EmailBinding {
  send(message: Record<string, unknown>): Promise<{ messageId?: string } | void>;
}

export interface ReminderEnv {
  DB?: D1Like;
  EMAIL?: EmailBinding;
  /** Адрес на подателя върху домейна с включено Email Sending, напр. no-reply@ponomer.com */
  EMAIL_FROM?: string;
  /** По желание: на колко души да се пише на едно пускане на cron-а (виж cron.ts) */
  REMINDERS_PER_RUN?: string;
}

export type ReadyEnv = ReminderEnv & { DB: D1Like; EMAIL: EmailBinding };

/** Готовите бази се помнят завинаги, неготовите — за минута (докато собственикът пусне миграцията). */
const ready = new WeakMap<D1Like, { ok: boolean; at: number }>();
const RECHECK_MS = 60_000;

/**
 * Профилите работят, когато има D1, има изпращане на имейли И миграция 0002 е
 * приложена. Така кодът може да се качи преди миграцията: дотогава сайтът е
 * само с проверките, а `wrangler d1 migrations apply ponomer --remote` включва всичко.
 */
export async function accountsReady(env: ReminderEnv | undefined, now = Date.now()): Promise<boolean> {
  if (!env?.DB || !env.EMAIL) return false;
  const known = ready.get(env.DB);
  if (known && (known.ok || now - known.at < RECHECK_MS)) return known.ok;
  let ok = false;
  try {
    ok = !!(await env.DB.prepare("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = 'deadlines'").first());
  } catch (err) {
    console.error("[accounts] D1:", err instanceof Error ? err.message : err);
  }
  ready.set(env.DB, { ok, at: now });
  return ok;
}

/** Заглавие в отговорите на проверките: "on", когато профилите са включени. */
export const REMINDERS_HEADER = "x-reminders";

/** Видовете срокове, както се пазят в базата, в реда, в който се показват. */
export type ReminderKind = "vignette" | "go" | "gtp";
export const REMINDER_KINDS: readonly ReminderKind[] = ["vignette", "go", "gtp"];

export interface UserRow {
  id: number;
  email: string;
  created_at: string;
  mail_off_at: string | null;
  seen_on: string;
}

export interface CarRow {
  id: number;
  user_id: number;
  plate: string;
  label: string | null;
  created_at: string;
}

export interface DeadlineRow {
  car_id: number;
  kind: ReminderKind;
  valid_from: string | null;
  valid_to: string | null;
  source: "register" | "manual";
  detail: string | null;
  checked_on: string;
  known_since: string;
  tried_on: string | null;
  sent_14_at: string | null;
  sent_3_at: string | null;
  sent_1_at: string | null;
  send_failures: number;
}

export interface Car extends CarRow {
  deadlines: Partial<Record<ReminderKind, DeadlineRow>>;
}
