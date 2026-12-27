// The Pages hostname is a thin facade over the existing NPS Worker.
// Do not copy any database credentials or create a second email job processor.
const publicHost = 'npsservices.pages.dev';
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.hostname !== publicHost) {
      return new Response('Not found', {status:404,headers:{'Cache-Control':'no-store'}});
    }
    if (url.pathname === '/api/internal' || url.pathname.startsWith('/api/internal/')) {
      return new Response('Not found', {status:404,headers:{'Cache-Control':'no-store'}});
    }
    if (!env.NPS_ORIGIN) {
      return new Response('NPS Service Hub is temporarily unavailable.', {status:503,headers:{'Cache-Control':'no-store'}});
    }
    try {
      // Preserve path, query, headers, original method, body and authentic client origin.
      // The existing Worker remains responsible for all auth, intake and rate limits.
      return await env.NPS_ORIGIN.fetch(request);
    } catch {
      return new Response('NPS Service Hub is temporarily unavailable.', {status:503,headers:{'Cache-Control':'no-store'}});
    }
  }
};
