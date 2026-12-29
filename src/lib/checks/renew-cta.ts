/**
 * Връзката „какво да направя сега“ под реда с резултат (изтичащ или липсващ
 * срок). Целта идва от src/data/renew-links.ts; при партньорска връзка се
 * добавят rel="sponsored" и видимо разкритие под нея.
 */
import { renewLink, RENEW_LINKS, type RenewKind, type RenewLinkConfig } from "../../data/renew-links.ts";

const RENEW_KIND: Record<string, RenewKind> = { vignette: "vignette", insurance: "go", inspection: "gtp" };

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function renewCtaHtml(checkKind: string, links: Record<RenewKind, RenewLinkConfig> = RENEW_LINKS): string {
  const kind = RENEW_KIND[checkKind];
  if (!kind) return "";
  const link = renewLink(kind, links);
  const attrs = link.partner ? ' target="_blank" rel="sponsored nofollow noopener"' : "";
  const disclosure = link.disclosure ? `<span class="mt-1 block text-sm text-white" data-partner-disclosure>${esc(link.disclosure)}</span>` : "";
  return `<a href="${esc(link.href)}" class="sign-link"${attrs}>${esc(link.label)}</a>${disclosure}`;
}
