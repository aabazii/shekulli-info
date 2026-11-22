/**
 * Fetch a static HTML template from ASSETS without the visitor's conditional
 * headers (If-None-Match / If-Modified-Since). Passing the visitor's request
 * straight through can return 304 with an empty body, which the SSR handlers
 * would then rewrite into a blank 200 page.
 */
export async function fetchTemplate(env, request, pathname) {
  const url = new URL(pathname, request.url);
  return env.ASSETS.fetch(new Request(url.toString(), { method: 'GET' }));
}
