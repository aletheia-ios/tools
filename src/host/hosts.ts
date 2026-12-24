/** The scheme and authority of an absolute URL; the host is the first group. */
const AUTHORITY = /^[a-z][a-z\d+.-]*:\/\/(?:[^@/?#]*@)?(\[[^\]/?#]*\]|[^:/?#]+)/i;

/**
 * The lowercase host of an absolute URL, or null when it has none.
 *
 * The engines have no `URL`, so this reads the authority the way the app's `URL.host()` does
 * for the URLs a source builds: scheme, optional userinfo, then the host up to a port or path.
 */
export function hostOf(url: string): string | null {
  const host = AUTHORITY.exec(url)?.[1];
  return host === undefined ? null : host.toLowerCase();
}

/** Whether `host` is one of `hosts` or a subdomain of one, the way the app matches. */
export function declares(host: string, hosts: string[]): boolean {
  const lower = host.toLowerCase();
  return hosts.some((entry) => {
    const declared = entry.toLowerCase();
    return lower === declared || lower.endsWith(`.${declared}`);
  });
}
