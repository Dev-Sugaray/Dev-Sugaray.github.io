const CACHE_NAME = 'operation-miracle-cache-v1';

const ASSET_EXTENSIONS = /\.(?:js|css|woff2?|jpg|jpeg|png|webp|svg|ico|mp3|mp4)$/i;

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k !== CACHE_NAME)
            .map((k) => caches.delete(k))
        )
      )
      .then(() => self.clients.claim())
  );
});

async function buildRangeResponse(request, fullResponse) {
  const rangeHeader = request.headers.get('range');
  if (!rangeHeader) return fullResponse;

  const buffer = await fullResponse.arrayBuffer();
  const total = buffer.byteLength;
  const match = /bytes=(\d+)-(\d*)/.exec(rangeHeader);
  if (!match) return new Response(buffer, { status: 200, headers: fullResponse.headers });

  const start = Number(match[1]);
  const end = match[2] ? Math.min(Number(match[2]), total - 1) : total - 1;

  if (start >= total || start > end) {
    return new Response(null, {
      status: 416,
      headers: { 'Content-Range': `bytes */${total}` },
    });
  }

  const sliced = buffer.slice(start, end + 1);
  const headers = new Headers(fullResponse.headers);
  headers.set('Content-Range', `bytes ${start}-${end}/${total}`);
  headers.set('Content-Length', String(sliced.byteLength));
  headers.set('Accept-Ranges', 'bytes');

  return new Response(sliced, {
    status: 206,
    statusText: 'Partial Content',
    headers,
  });
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Never interfere with Vite HMR / dev websocket endpoints
  if (url.pathname.startsWith('/@') || url.pathname.includes('__vite')) return;

  // Cache-first for all static assets, fonts, images, audio & video
  if (
    ASSET_EXTENSIONS.test(url.pathname) ||
    url.pathname.startsWith('/assets/') ||
    url.pathname.startsWith('/src/assets/')
  ) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE_NAME);
        const cacheKey = new Request(url.href, { method: 'GET' });
        const cached = await cache.match(cacheKey);
        if (cached) {
          return request.headers.has('range')
            ? buildRangeResponse(request, cached.clone())
            : cached;
        }

        // Fetch full resource once and store in persistent cache
        const networkResponse = await fetch(cacheKey);
        if (networkResponse && networkResponse.ok && networkResponse.status === 200) {
          cache.put(cacheKey, networkResponse.clone()).catch(() => {});
          return request.headers.has('range')
            ? buildRangeResponse(request, networkResponse)
            : networkResponse;
        }
        return fetch(request);
      })()
    );
    return;
  }

  // Network-first with offline cache fallback for HTML navigation
  if (request.mode === 'navigate') {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE_NAME);
        try {
          const response = await fetch(request);
          if (response && response.ok) {
            cache.put(request, response.clone()).catch(() => {});
          }
          return response;
        } catch {
          const cached = await cache.match(request);
          return cached || (await cache.match('/')) || Response.error();
        }
      })()
    );
  }
});
