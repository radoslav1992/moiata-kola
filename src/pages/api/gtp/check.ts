import type { APIRoute } from "astro";
import { normalizePlate } from "@/lib/checks/types";
import { submitCheck, type GtpResult } from "@/lib/checks/gtp-relay";
import { isRateLimited, clientIp } from "@/lib/checks/rate-limit";
import { daysUntil } from "@/lib/checks/types";
import { logCheck, type CheckOutcome } from "@/lib/checks/stats";
import { runtimeEnv } from "@/lib/runtime-env";
import { sameOrigin } from "@/lib/reminders/api";
import { currentUser } from "@/lib/reminders/accounts";
import { saveInspection } from "@/lib/reminders/garage";
import { accountsReady, REMINDERS_HEADER } from "@/lib/reminders/types";

export const prerender = false;

const json = (body: unknown, status = 200, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...extra },
  });

export const POST: APIRoute = async ({ request }) => {
  // Вградената проверка на Astro за произхода е изключена (astro.config.mjs), затова я правим тук.
  if (!sameOrigin(request)) return json({ error: "forbidden" }, 403);
  if (isRateLimited(clientIp(request))) {
    return json({ error: "rate_limited", message: "Твърде много заявки. Опитайте отново след минута." }, 429);
  }

  let body: { session?: string; plate?: string; captcha?: string };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return json({ error: "bad_request" }, 400);
  }

  const session = body.session ?? "";
  const plate = normalizePlate(body.plate ?? "");
  const captcha = (body.captcha ?? "").trim();
  if (!session || !plate || !captcha) {
    return json({ error: "missing_fields" }, 400);
  }

  const result = await submitCheck(session, plate, captcha);
  const outcome = gtpOutcome(result);
  if (outcome) void logCheck("inspection", outcome);

  // x-reminders: on → клиентът предлага напомняне под резултата
  const env = await runtimeEnv();
  if (!(await accountsReady(env))) return json(result);
  // Влязъл потребител с тази кола в гаража: датата влиза там сама
  let saved = false;
  if (result.status === "ok" && result.validTo) {
    const now = new Date();
    const session = await currentUser(request, env!.DB!, now);
    if (session) saved = await saveInspection(env!.DB!, session.user.id, plate, result.validTo, now);
  }
  return json({ ...result, ...(saved ? { saved } : {}) }, 200, { [REMINDERS_HEADER]: "on" });
};

/** captcha_error е грешно преписан код, не завършена проверка — не се брои. */
function gtpOutcome(result: GtpResult): CheckOutcome | undefined {
  if (result.status === "ok") {
    if (!result.valid) return "invalid";
    return result.validTo && daysUntil(result.validTo) <= 7 ? "expiring" : "valid";
  }
  if (result.status === "not_found") return "invalid";
  if (result.status === "error") return "upstream-error";
  return undefined;
}
