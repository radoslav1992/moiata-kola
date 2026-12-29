/**
 * Сутрешната задача (cron trigger → src/worker.ts):
 *
 *   1. трие старите кодове, сесии и записи;
 *   2. събира сроковете, чийто ден за писмо е дошъл, по хора;
 *   3. преди да пише, пита регистрите отново: подновеното само се записва и
 *      писмо не тръгва, а останалото отива в едно писмо на човек;
 *   4. проверява пак изтеклите и липсващите винетки и полици, за да влязат
 *      новите дати сами — и следващото напомняне да е за тях.
 *
 * Пуска се няколко пъти сутрин: изпратеното се отбелязва и не тръгва повторно.
 */
import { addDays, daysBetween, dueStep, sofiaDate, type ReminderStep } from "./dates.ts";
import { FATAL_SEND_ERRORS, reminderEmail, sendMail, type DueItem } from "./email.ts";
import { serverSecret, signUser } from "./crypto.ts";
import { factsFrom, refreshCar, REGISTERS, saveDeadline, staleDeadlines, type Registers } from "./garage.ts";
import { cleanupAccounts, cleanupLeads, type CleanupResult } from "./store.ts";
import { accountsReady, type D1Like, type DeadlineRow, type ReminderEnv, type ReminderKind } from "./types.ts";
import type { RenewLinkConfig } from "../../data/renew-links.ts";

/** Хора на едно пускане. Всеки струва 2–4 заявки към регистри; четирите пускания сутрин дават 240 на ден. */
export const MAX_USERS_PER_RUN = 60;
/** Повторни справки за изтекли и липсващи срокове на едно пускане */
export const MAX_RECHECKS_PER_RUN = 40;
export const MAX_SEND_FAILURES = 3;

export interface DailyResult {
  cleaned?: Partial<CleanupResult>;
  /** Хора, на които днес им се полага писмо */
  due: number;
  sent: number;
  failed: number;
  /** Срокове, които се оказаха подновени и не стигнаха до писмо */
  renewed: number;
  rechecked: number;
  stopped?: string;
}

type DueRow = DeadlineRow & { user_id: number; email: string; plate: string; label: string | null };

interface DueUser {
  userId: number;
  email: string;
  rows: { row: DueRow; step: ReminderStep }[];
}

/** Хората със срок, за който днес трябва да тръгне писмо; най-близките срокове първи. */
export async function dueUsers(db: D1Like, today: string, limit: number): Promise<DueUser[]> {
  const { results } = await db
    .prepare(
      `SELECT d.*, c.plate, c.label, u.id AS user_id, u.email FROM deadlines d
         JOIN cars c ON c.id = d.car_id
         JOIN users u ON u.id = c.user_id
       WHERE u.mail_off_at IS NULL AND d.send_failures < ?1 AND d.valid_to >= ?2 AND d.valid_to <= ?3
       ORDER BY d.valid_to, u.id`,
    )
    .bind(MAX_SEND_FAILURES, today, addDays(today, 14))
    .all<DueRow>();
  const users = new Map<number, DueUser>();
  for (const row of results) {
    const step = dueStep({ ...row, valid_to: row.valid_to! }, today);
    if (!step) continue;
    const user = users.get(row.user_id);
    if (user) user.rows.push({ row, step });
    else if (users.size < limit) users.set(row.user_id, { userId: row.user_id, email: row.email, rows: [{ row, step }] });
  }
  return [...users.values()];
}

/**
 * Пита регистъра преди писмото. Ако датата вече е друга, записва я и връща
 * "renewed" — писмо за стария срок не тръгва. Иначе връща какво да каже писмото.
 */
async function verify(db: D1Like, row: DueRow, registers: Registers, now: Date): Promise<DueItem["state"] | "renewed"> {
  if (row.kind === "gtp") return "manual";
  // За ГО питаме за деня след изтичането: полица за него значи, че човекът вече е подновил
  const result = await (row.kind === "go" ? registers.insurance(row.plate, addDays(row.valid_to!, 1)) : registers.vignette(row.plate));
  const facts = factsFrom(row.kind, result);
  if (!facts) return "unverified";
  if (facts.validTo && facts.validTo !== row.valid_to) {
    await saveDeadline(db, row.car_id, facts, now);
    return "renewed";
  }
  return row.kind === "go" || facts.validTo ? "confirmed" : "missing";
}

const SENT_COLUMN: Record<ReminderStep, string> = { "14": "sent_14_at", "3": "sent_3_at", "1": "sent_1_at" };

const update = (db: D1Like, set: string, row: DueRow, ...values: unknown[]) =>
  db.prepare(`UPDATE deadlines SET ${set} WHERE car_id = ? AND kind = ?`).bind(...values, row.car_id, row.kind);

export async function runDaily(
  env: ReminderEnv | undefined,
  now = new Date(),
  opts: { renewLinks?: Record<ReminderKind, RenewLinkConfig>; limit?: number; registers?: Registers } = {},
): Promise<DailyResult> {
  const result: DailyResult = { due: 0, sent: 0, failed: 0, renewed: 0, rechecked: 0 };
  if (!env?.DB) return { ...result, stopped: "no_db" };
  const db = env.DB;
  // Формата за фирми работи и без профилите, затова нейните записи се чистят винаги
  result.cleaned = { leads: await cleanupLeads(db, now) };
  if (!(await accountsReady(env))) return { ...result, stopped: "accounts_off" };
  Object.assign(result.cleaned, await cleanupAccounts(db, now));

  const today = sofiaDate(now);
  const registers = opts.registers ?? REGISTERS;
  const configured = Number(env.REMINDERS_PER_RUN);
  const limit = opts.limit ?? (Number.isInteger(configured) && configured > 0 ? configured : MAX_USERS_PER_RUN);
  const secret = await serverSecret(db);
  const users = await dueUsers(db, today, limit);
  result.due = users.length;

  for (const user of users) {
    const items: DueItem[] = [];
    const sentRows: { row: DueRow; step: ReminderStep }[] = [];
    for (const { row, step } of user.rows) {
      const state = await verify(db, row, registers, now);
      if (state === "renewed") {
        result.renewed++;
        continue;
      }
      sentRows.push({ row, step });
      items.push({
        kind: row.kind,
        plate: row.plate,
        label: row.label,
        validTo: row.valid_to!,
        checkedOn: row.checked_on,
        daysLeft: daysBetween(today, row.valid_to!),
        state,
      });
    }
    if (!items.length) continue;

    const mail = reminderEmail({ items, signedUser: await signUser(secret, user.userId), renewLinks: opts.renewLinks });
    const sent = await sendMail(env, { to: user.email, ...mail });
    if (sent.ok) {
      result.sent++;
      await db.batch(sentRows.map(({ row, step }) => update(db, `${SENT_COLUMN[step]} = ?, send_failures = 0`, row, now.toISOString())));
    } else {
      result.failed++;
      // Домейнът не е настроен или дневният лимит е изчерпан: спираме, следващото пускане опитва пак.
      if (FATAL_SEND_ERRORS.has(sent.code)) return { ...result, stopped: sent.code };
      // Проблем с конкретния получател: до 3 опита, после срокът се пропуска.
      await db.batch(sentRows.map(({ row }) => update(db, "send_failures = send_failures + 1", row)));
    }
  }

  for (const stale of await staleDeadlines(db, today, MAX_RECHECKS_PER_RUN)) {
    result.rechecked++;
    await refreshCar(db, stale, now, registers, [stale.kind]);
  }
  return result;
}
