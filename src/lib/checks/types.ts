import { daysBetween, expiryDate, sofiaDate } from "../reminders/dates.ts";

export type CheckKind = "vignette" | "insurance" | "inspection";

/** Резултат, който всеки адаптер връща и който клиентът рендерира. */
export type CheckResult =
  | {
      kind: CheckKind;
      status: "ok";
      valid: boolean;
      /** ISO дата, до която е валидна винетката/полицата/прегледът */
      validTo?: string;
      validFrom?: string;
      daysLeft?: number;
      /** Допълнителен ред под статуса, напр. вид винетка или застраховател */
      detail?: string;
      /** Купена предварително винетка: още не важи, започва на validFrom */
      startsLater?: boolean;
      /** Колата е освободена от винетна такса (ТЕЛК и др.) — според БГ ТОЛ */
      exempt?: boolean;
      checkedAt: string;
    }
  | {
      /** Официалната система изисква captcha/лични данни → водим потребителя стъпка по стъпка */
      kind: CheckKind;
      status: "manual";
      officialUrl: string;
      note: string;
      checkedAt: string;
      /** Техническа причина за fallback-а (status код/грешка) — за диагностика */
      reason?: string;
    }
  | {
      kind: CheckKind;
      status: "error";
      message: string;
      officialUrl: string;
      checkedAt: string;
    };

/**
 * Нормализира регистрационен номер: главни букви, без интервали,
 * кирилските букви от табелите се транслитерират към латинските им двойници.
 */
const CYR_TO_LAT: Record<string, string> = {
  А: "A", В: "B", Е: "E", К: "K", М: "M", Н: "H",
  О: "O", Р: "P", С: "C", Т: "T", У: "Y", Х: "X",
};

export function normalizePlate(raw: string): string {
  return raw
    .toUpperCase()
    .replace(/[\s-]/g, "")
    .replace(/[АВЕКМНОРСТУХ]/g, (ch) => CYR_TO_LAT[ch] ?? ch);
}

/** CB1234AB → „CB 1234 AB“ за по-четим вид */
export const prettyPlate = (plate: string): string => plate.replace(/^([A-Z]{1,2})(\d{4})([A-Z]{1,2})$/, "$1 $2 $3");

/** Български формат: 1–2 букви, 4 цифри, 1–2 букви (CB1234AB, A1234BC). */
export function isValidBgPlate(plate: string): boolean {
  return /^[ABEKMHOPCTYX]{1,2}\d{4}[ABEKMHOPCTYX]{1,2}$/.test(plate);
}

/** Календарни дни до датата по българско време: 0 = изтича днес, отрицателно = изтекло. */
export function daysUntil(validTo: string, now = new Date()): number {
  const date = expiryDate(validTo);
  return date ? daysBetween(sofiaDate(now), date) : Number.NaN;
}
