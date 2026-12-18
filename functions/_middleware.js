import { isPlayApp, isPlayVideoWebOnlyPath } from '../shared/play-video-policy.js';

// The Android edition does not serve the web-only tools at all, not even via
// direct or localized links. Remove their complete catalog entries from app
// responses before they reach the WebView; no reviewer-specific logic.
export async function onRequest(context) {
  const app = isPlayApp(context.request.headers.get('User-Agent') || '');
  const path = new URL(context.request.url).pathname;
  if (app && isPlayVideoWebOnlyPath(path)) {
    return new Response('This tool is not available in the Android app.', {
      status: 403, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'private, no-store', 'Vary': 'User-Agent' }
    });
  }
  const response = await context.next();
  if (!response.headers.get('Content-Type')?.includes('text/html')) return response;
  const headers = new Headers(response.headers);
  headers.append('Vary', 'User-Agent');
  if (!app) return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  headers.set('Cache-Control', 'private, no-store');
  headers.delete('ETag');
  headers.delete('Content-Length');
  const remove = { element(element) { element.remove(); } };
  const rewriter = new HTMLRewriter()
    .on('[data-play-web-only]', remove)
    .on('a[href]', { element(element) {
      const href = element.getAttribute('href');
      if (href && isPlayVideoWebOnlyPath(href)) element.remove();
    }});
  return rewriter.transform(new Response(response.body, { status: response.status, statusText: response.statusText, headers }));
}
