/**
 * Гаражът: колите на един профил и сроковете им. Състоянието идва от
 * регистрите (винетка и ГО се проверяват сами, ГТП — след код от потребителя)
 * или е вписано на ръка.
 */
import { checkInsurance } from "../checks/insurance.ts";
import { checkVignette } from "../checks/vignette.ts";
import type { CheckResult } from "../checks/types.ts";
import { addDays, daysBetween, expiryDate, MAX_LEAD_DAYS, sofiaDate } from "./dates.ts";
import { REMINDER_KINDS, type Car, type CarRow, type D1Like, type DeadlineRow, type ReminderKind } from "./types.ts";

export const MAX_CARS = 10;
export const MAX_LABEL = 30;
/** Толкова назад приемаме вписана на ръка дата (вече изтекъл преглед) */
const MAX_PAST_DAYS = 5 * 366;

/** Справките, които сървърът прави сам. Подменят се в тестовете. */
export interface Registers {
  vignette(plate: string): Promise<CheckResult>;
  /** onDate: пита за бъдеща дата — има ли вече полица за деня след изтичането */
  insurance(plate: string, onDate?: string): Promise<CheckResult>;
}

export const REGISTERS: Registers = { vignette: checkVignette, insurance: checkInsurance };

export async function listCars(db: D1Like, userId: number): Promise<Car[]> {
  const [cars, deadlines] = (await db.batch([
    db.prepare("SELECT * FROM cars WHERE user_id = ? ORDER BY id").bind(userId),
    db.prepare("SELECT d.* FROM deadlines d JOIN cars c ON c.id = d.car_id WHERE c.user_id = ?").bind(userId),
  ])) as [{ results: CarRow[] }, { results: DeadlineRow[] }];
  return cars.results.map((car) => ({
    ...car,
    deadlines: Object.fromEntries(deadlines.results.filter((d) => d.car_id === car.id).map((d) => [d.kind, d])),
  }));
}

export async function findCar(db: D1Like, userId: number, carId: unknown): Promise<CarRow | null> {
  const id = Number(carId);
  if (!Number.isInteger(id) || id <= 0) return null;
  return db.prepare("SELECT * FROM cars WHERE id = ? AND user_id = ?").bind(id, userId).first<CarRow>();
}

/** Добавя кола. Вече добавена кола не е грешка; над MAX_CARS връща null. */
export async function addCar(db: D1Like, userId: number, plate: string, now: Date): Promise<CarRow | null> {
  await db
    .prepare(
      `INSERT INTO cars (user_id, plate, created_at)
       SELECT ?1, ?2, ?3 WHERE (SELECT COUNT(*) FROM cars WHERE user_id = ?1) < ?4
       ON CONFLICT (user_id, plate) DO NOTHING`,
    )
    .bind(userId, plate, now.toISOString(), MAX_CARS)
    .run();
  return db.prepare("SELECT * FROM cars WHERE user_id = ? AND plate = ?").bind(userId, plate).first<CarRow>();
}

export async function removeCar(db: D1Like, userId: number, carId: number): Promise<void> {
  await db.prepare("DELETE FROM cars WHERE id = ? AND user_id = ?").bind(carId, userId).run();
}

export function cleanLabel(value: unknown): string | null {
  const label = typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim() : "";
  return label ? label.slice(0, MAX_LABEL) : null;
}

export async function setLabel(db: D1Like, userId: number, carId: number, label: string | null): Promise<void> {
  await db.prepare("UPDATE cars SET label = ? WHERE id = ? AND user_id = ?").bind(label, carId, userId).run();
}

export interface DeadlineFacts {
  kind: ReminderKind;
  /** ГГГГ-ММ-ДД; null = регистърът не показва валиден */
  validTo: string | null;
  validFrom?: string | null;
  detail?: string | null;
  source: "register" | "manual";
}

/**
 * Записва последно известното състояние. При нова дата отметките за изпратени
 * писма се нулират и known_since става днес; при същата се сменя само денят на справката.
 */
export async function saveDeadline(db: D1Like, carId: number, f: DeadlineFacts, now: Date): Promise<void> {
  const today = sofiaDate(now);
  const same = "deadlines.valid_to IS excluded.valid_to";
  await db
    .prepare(
      `INSERT INTO deadlines (car_id, kind, valid_from, valid_to, source, detail, checked_on, known_since, tried_on)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7, ?7)
       ON CONFLICT (car_id, kind) DO UPDATE SET
         known_since = CASE WHEN ${same} THEN deadlines.known_since ELSE excluded.known_since END,
         sent_14_at = CASE WHEN ${same} THEN deadlines.sent_14_at END,
         sent_3_at = CASE WHEN ${same} THEN deadlines.sent_3_at END,
         sent_1_at = CASE WHEN ${same} THEN deadlines.sent_1_at END,
         send_failures = CASE WHEN ${same} THEN deadlines.send_failures ELSE 0 END,
         valid_from = excluded.valid_from, valid_to = excluded.valid_to, source = excluded.source,
         detail = excluded.detail, checked_on = excluded.checked_on, tried_on = excluded.tried_on`,
    )
    .bind(carId, f.kind, f.validFrom ?? null, f.validTo, f.source, f.detail ?? null, today)
    .run();
}

/** Вписана на ръка дата: истинска, не по-стара от 5 години и не по-далеч от 3. */
export function parseManualDate(value: unknown, today: string): string | null {
  const date = typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) ? expiryDate(value) : null;
  if (!date) return null;
  const lead = daysBetween(today, date);
  return lead <= MAX_LEAD_DAYS && lead >= -MAX_PAST_DAYS ? date : null;
}

/** Резултат от регистъра → запис. null, когато регистърът не е отговорил. */
export function factsFrom(kind: ReminderKind, result: CheckResult): DeadlineFacts | null {
  if (result.status !== "ok") return null;
  const usable = result.valid || result.startsLater;
  return {
    kind,
    validTo: usable ? expiryDate(result.validTo) : null,
    validFrom: usable ? expiryDate(result.validFrom) : null,
    detail: usable ? (result.detail ?? null) : null,
    source: "register",
  };
}

/**
 * Пита БГ ТОЛ и Гаранционния фонд за колата и записва отговорите. Ако регистър
 * не отговори, старото състояние остава, а tried_on отбелязва опита.
 */
export async function refreshCar(
  db: D1Like,
  car: { id: number; plate: string },
  now: Date,
  registers: Registers = REGISTERS,
  kinds: readonly ReminderKind[] = ["vignette", "go"],
): Promise<{ failed: ReminderKind[] }> {
  const failed: ReminderKind[] = [];
  await Promise.all(
    kinds.map(async (kind) => {
      if (kind === "gtp") return;
      const facts = factsFrom(kind, await (kind === "vignette" ? registers.vignette(car.plate) : registers.insurance(car.plate)));
      if (facts) return saveDeadline(db, car.id, facts, now);
      failed.push(kind);
      await db.prepare("UPDATE deadlines SET tried_on = ? WHERE car_id = ? AND kind = ?").bind(sofiaDate(now), car.id, kind).run();
    }),
  );
  return { failed };
}

/** Ако човекът е влязъл и колата е в гаража му, резултатът от ГТП се записва там. */
export async function saveInspection(db: D1Like, userId: number, plate: string, validTo: string, now: Date): Promise<boolean> {
  const car = await db.prepare("SELECT id FROM cars WHERE user_id = ? AND plate = ?").bind(userId, plate).first<{ id: number }>();
  if (!car) return false;
  await saveDeadline(db, car.id, { kind: "gtp", validTo, source: "register" }, now);
  return true;
}

/* За cron-а */

/** След толкова дни изтекъл или липсващ срок се проверява пак — така подновеното влиза само. */
export const RECHECK_EXPIRED_DAYS = 3;
export const RECHECK_MISSING_DAYS = 7;

/** Колите, чиято винетка или ГО е изтекла, липсва или никога не е проверена успешно. */
export async function staleDeadlines(db: D1Like, today: string, limit: number): Promise<{ id: number; plate: string; kind: ReminderKind }[]> {
  const { results } = await db
    .prepare(
      `SELECT c.id, c.plate, k.kind FROM cars c
         JOIN users u ON u.id = c.user_id AND u.mail_off_at IS NULL
         JOIN (SELECT 'vignette' AS kind UNION ALL SELECT 'go') k
         LEFT JOIN deadlines d ON d.car_id = c.id AND d.kind = k.kind
       WHERE d.car_id IS NULL
          OR (d.valid_to < ?1 AND d.tried_on <= ?2)
          OR (d.valid_to IS NULL AND d.tried_on <= ?3)
       ORDER BY COALESCE(d.tried_on, ''), c.id LIMIT ?4`,
    )
    .bind(today, addDays(today, -RECHECK_EXPIRED_DAYS), addDays(today, -RECHECK_MISSING_DAYS), limit)
    .all<{ id: number; plate: string; kind: ReminderKind }>();
  return results;
}

/** Най-близкият предстоящ срок в гаража. */
export function nextDeadline(cars: Car[], today: string): { car: Car; kind: ReminderKind; validTo: string; left: number } | null {
  let best: { car: Car; kind: ReminderKind; validTo: string; left: number } | null = null;
  for (const car of cars) {
    for (const kind of REMINDER_KINDS) {
      const validTo = car.deadlines[kind]?.valid_to;
      if (!validTo) continue;
      const left = daysBetween(today, validTo);
      if (left >= 0 && (!best || left < best.left)) best = { car, kind, validTo, left };
    }
  }
  return best;
}
