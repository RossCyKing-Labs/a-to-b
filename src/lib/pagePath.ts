/**
 * The canonical path of a page from Astro.url.pathname: no trailing slash,
 * no ".html". With build.format 'file', Astro reports '/about.html' at build
 * time while the live URL (and the canonical we want) is '/about'.
 */
export function pagePath(pathname: string): string {
  const p = pathname
    .replace(/\/+$/, '')
    .replace(/\.html$/, '')
    .replace(/\/index$/, '');
  return p || '/';
}
