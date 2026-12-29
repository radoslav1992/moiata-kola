// Страници, които worker-ът рендерира при заявка (prerender = false): build-ът не
// записва .html файл за тях. Съдържанието им се проверява от tests/on-demand.test.mjs
// и scripts/check-worker.mjs.

/** Индексируеми: в sitemap-а са и към тях има линкове */
export const ON_DEMAND_PAGES = ["/za-firmi"];
/** Лични: извън sitemap-а и с noindex */
export const PRIVATE_PAGES = ["/garazh", "/vhod", "/napomnyane/otpisvane"];
