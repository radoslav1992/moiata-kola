interface Window {
  /** ?plate= от споделен линк, махнат от адреса в layouts/Base.astro */
  __plate?: string;
  /** Google tag — има го само след съгласие за бисквитки */
  gtag?: (...args: unknown[]) => void;
}
