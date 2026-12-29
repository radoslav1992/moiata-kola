import type { APIRoute } from "astro";
import { handleVerify } from "@/lib/reminders/api";
import { runtimeEnv } from "@/lib/runtime-env";

export const prerender = false;

/** Проверява кода от писмото и отваря сесия. 404, докато профилите не са включени. */
export const POST: APIRoute = async ({ request }) => handleVerify(request, await runtimeEnv());
