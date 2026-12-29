import { OFFICIAL_SOURCES } from "../site.ts";
import { daysBetween, expiryDate, hasPassed } from "../reminders/dates.ts";
import { daysUntil, type CheckResult } from "./types.ts";

/**
 * Проверка на електронна винетка през публичния endpoint на check.bgtoll.bg —
 * същия, който официалната страница вика:
 *
 *   GET /check/vignette/plate/{държава}/{номер}
 *
 * Номерът се приема и без интервали (CB2951AM). Отговорът е проверен на
 * 29.12.2026: { ok, vignette: {…} | null, status: { code, message } }. Датите са
 * българско време без зона ("2027-01-27T23:59:59"), а вариантите „Formated“ —
 * "27.01.2027 23:59:59".
 *
 * При отказ или неочакван отговор връщаме "manual" резултат с дълбок линк
 * към официалната проверка и поле reason за диагностика — никога счупен екран.
 */

const ENDPOINT_BASE = "https://check.bgtoll.bg/check/vignette/plate";

interface BgTollVignette {
  validityDateFrom?: string;
  validityDateTo?: string;
  validityDateFromFormated?: string;
  validityDateToFormated?: string;
  /** true при освободените от винетна такса (напр. хора с ТЕЛК) */
  exempt?: boolean;
  /** "Активна" */
  status?: string;
  statusBoolean?: boolean;
}

/** "27.01.2027 23:59:59" или "27.01.2027" → ISO без зона (резервен вариант) */
export function parseFormatedDate(value: string | undefined, endOfDay: boolean): string | undefined {
  const m = value?.trim().match(/^(\d{2})\.(\d{2})\.(\d{4})(?:\s+(\d{2}:\d{2}:\d{2}))?$/);
  return m ? `${m[3]}-${m[2]}-${m[1]}T${m[4] ?? (endOfDay ? "23:59:59" : "00:00:00")}` : undefined;
}

/** БГ ТОЛ не връща вида на винетката — той се вижда от срока ѝ. */
export function vignetteType(from: string | undefined, to: string): string | undefined {
  const start = expiryDate(from);
  const end = expiryDate(to);
  if (!start || !end) return undefined;
  const days = daysBetween(start, end);
  if (days >= 360 && days <= 367) return "Годишна винетка";
  if (days >= 88 && days <= 93) return "Тримесечна винетка";
  if (days >= 27 && days <= 31) return "Месечна винетка";
  if (days >= 6 && days <= 7) return "Седмична винетка";
  if (days === 2 && new Date(`${start}T00:00:00Z`).getUTCDay() === 5) return "Уикенд винетка";
  if (days <= 1) return "Еднодневна винетка";
  return undefined;
}

export type VignetteParse =
  | { found: false }
  | { found: true; valid: boolean; validFrom?: string; validTo: string; startsLater?: boolean; exempt?: boolean; detail?: string };

/** Чете отговора на БГ ТОЛ. Хвърля при непозната форма — тогава показваме официалната проверка. */
export function parseVignette(data: unknown, now = new Date()): VignetteParse {
  const body = data as { vignette?: BgTollVignette | null } | null;
  if (!body || typeof body !== "object" || !("vignette" in body)) throw new Error("unexpected shape");
  const v = body.vignette;
  // Изричното vignette: null е официалното „няма валидна винетка“
  if (!v) return { found: false };

  const validTo = v.validityDateTo ?? parseFormatedDate(v.validityDateToFormated, true);
  if (!validTo || !expiryDate(validTo)) throw new Error("vignette without an end date");
  const validFrom = v.validityDateFrom ?? parseFormatedDate(v.validityDateFromFormated, false);

  if (v.exempt) {
    return { found: true, valid: !hasPassed(validTo, now), validFrom, validTo, exempt: true, detail: "Освободена от винетна такса" };
  }
  const detail = vignetteType(validFrom, validTo);
  if (validFrom && !hasPassed(validFrom, now)) {
    return { found: true, valid: false, startsLater: true, validFrom, validTo, detail };
  }
  // Регистърът решава: анулирана винетка не е валидна, дори датата да е напред
  const valid = !hasPassed(validTo, now) && v.statusBoolean !== false;
  return { found: true, valid, validFrom, validTo, detail };
}

const REQUEST_HEADERS = {
  accept: "application/json, text/plain, */*",
  "accept-language": "bg",
  referer: "https://check.bgtoll.bg/",
  "user-agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * check.bgtoll.bg е известен с нестабилност под натоварване (спорадични 5xx
 * и таймаути), затова правим до 3 опита с кратък backoff. Повтаряме само при
 * сървърни грешки/таймаути — не при 4xx (там отговорът е смислен).
 */
async function fetchVignette(url: string): Promise<Response> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) await sleep(300 * attempt);
    try {
      const res = await fetch(url, {
        headers: REQUEST_HEADERS,
        signal: AbortSignal.timeout(8000),
      });
      if (res.status >= 500) {
        lastErr = new Error(`upstream HTTP ${res.status}`);
        continue; // сървърна грешка → нов опит
      }
      return res;
    } catch (err) {
      lastErr = err; // таймаут/мрежа → нов опит
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error("upstream unreachable");
}

export async function checkVignette(plate: string): Promise<CheckResult> {
  const checkedAt = new Date().toISOString();

  try {
    const res = await fetchVignette(`${ENDPOINT_BASE}/BG/${plate}`);
    if (!res.ok) throw new Error(`upstream HTTP ${res.status}`);
    const parsed = parseVignette(await res.json());
    if (!parsed.found) return { kind: "vignette", status: "ok", valid: false, checkedAt };
    const { valid, validFrom, validTo, startsLater, exempt, detail } = parsed;
    return {
      kind: "vignette",
      status: "ok",
      valid,
      validFrom,
      validTo,
      daysLeft: Math.max(0, daysUntil(validTo)),
      detail,
      ...(startsLater ? { startsLater } : {}),
      ...(exempt ? { exempt } : {}),
      checkedAt,
    };
  } catch (err) {
    const reason = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
    // Видимо в Cloudflare → Workers → Logs (или `npx wrangler tail`). Без номера.
    console.error(`[vignette] БГ ТОЛ недостъпен: ${reason}`);
    return {
      kind: "vignette",
      status: "manual",
      officialUrl: OFFICIAL_SOURCES.bgtoll.checkUrl,
      note: "БГ ТОЛ не отговаря в момента. Опитайте пак или проверете направо в официалната система.",
      checkedAt,
      reason,
    };
  }
}
