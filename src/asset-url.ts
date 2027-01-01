// Resolves app-relative asset paths (e.g. 'ready/index.json', 'guide.html')
// against the page's own base URL so the app works at '/' and in any subfolder such as '/ohmigami/'.
export function assetUrl(relativePath: string): string {
  const clean = relativePath.replace(/^\/+/, '');
  const envBase = (import.meta as { env?: { BASE_URL?: string } }).env?.BASE_URL;
  if (envBase && envBase !== './' && envBase !== '.') {
    return `${envBase.endsWith('/') ? envBase : `${envBase}/`}${clean}`;
  }
  if (typeof document !== 'undefined' && document.baseURI) {
    return new URL(clean, document.baseURI).href;
  }
  if (typeof self !== 'undefined' && 'location' in self && self.location?.href) {
    return new URL(clean, self.location.href).href;
  }
  return `./${clean}`;
}
