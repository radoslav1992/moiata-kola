import type { APIRoute } from "astro";
import { handleStart } from "@/lib/reminders/api";
import { runtimeEnv } from "@/lib/runtime-env";

export const prerender = false;

/** Праща код за вход по имейл. 404, докато профилите не са включени. */
export const POST: APIRoute = async ({ request }) => handleStart(request, await runtimeEnv());
