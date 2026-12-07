/**
 * Service Worker mínimo y seguro para MusicKids (ETAPA PWA 2).
 *
 * Política de seguridad y privacidad:
 * - Orientado estrictamente a la red (network-first / network-only).
 * - Cache Storage restringido EXCLUSIVAMENTE a una lista blanca explícita de
 *   recursos estáticos públicos no sensibles (manifiesto, iconos y aviso offline genérico).
 * - NUNCA almacena HTML dinámico, bundles JS/CSS de la app, datos de usuarios,
 *   Firebase Auth, Firestore, Cloud Functions, Firebase Storage, Google OAuth,
 *   Google Meet ni respuestas de APIs externas.
 * - Sin Background Sync, sin Push Notifications y sin almacenamiento local de datos personales.
 */

const CACHE_PREFIX = 'musickids-public-static-';
const CACHE_NAME = `${CACHE_PREFIX}v1`;
const OFFLINE_FALLBACK_URL = '/offline.html';

const PUBLIC_STATIC_ALLOWLIST = new Set([
  OFFLINE_FALLBACK_URL,
  '/manifest.webmanifest',
  '/apple-touch-icon.png',
  '/icons/icon-192x192.png',
  '/icons/icon-512x512.png',
  '/icons/icon-512x512-maskable.png',
]);

const OFFLINE_TEXT_FALLBACK_HTML =
  '<!doctype html><html lang="es-AR"><head><meta charset="UTF-8" />' +
  '<meta name="viewport" content="width=device-width,initial-scale=1" />' +
  '<title>Sin conexión — MusicKids</title></head>' +
  '<body style="font-family:sans-serif;text-align:center;padding:40px;background:#F0F4F8;color:#00537A;">' +
  '<h1>Sin conexión a Internet</h1>' +
  '<p>MusicKids necesita conexión a Internet para funcionar. Verificá tu conexión y volvé a intentarlo.</p>' +
  '</body></html>';

function hasSensitiveAuthQueryParams(searchParams) {
  return (
    searchParams.has('code') ||
    searchParams.has('state') ||
    searchParams.has('access_token') ||
    searchParams.has('id_token') ||
    searchParams.has('oobCode') ||
    searchParams.has('apiKey')
  );
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) =>
        Promise.all(
          Array.from(PUBLIC_STATIC_ALLOWLIST).map((assetUrl) =>
            cache
              .add(new Request(assetUrl, { cache: 'reload' }))
              .catch(() => undefined)
          )
        )
      )
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((cacheNames) =>
        Promise.all(
          cacheNames
            .filter((name) => name.startsWith(CACHE_PREFIX) && name !== CACHE_NAME)
            .map((obsoleteName) => caches.delete(obsoleteName))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;

  // 1. Nunca interceptar métodos distintos de GET (escrituras, autenticación, etc.)
  if (request.method !== 'GET') {
    return;
  }

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }

  // 2. Nunca interceptar orígenes externos (Firebase, Google OAuth, Google Meet, Storage, CDN, APIs)
  if (url.origin !== self.location.origin) {
    return;
  }

  // 3. Nunca interceptar rutas reservadas de autenticación/API ni solicitudes con cabecera Authorization
  if (
    url.pathname.startsWith('/__/') ||
    url.pathname.startsWith('/api/') ||
    request.headers.has('authorization')
  ) {
    return;
  }

  // 4. Navegaciones de página: siempre desde la red (nunca cachear HTML dinámico);
  //    ante ausencia de conexión, mostrar exclusivamente el aviso genérico estático.
  if (request.mode === 'navigate') {
    if (hasSensitiveAuthQueryParams(url.searchParams)) {
      return;
    }

    event.respondWith(
      fetch(request).catch(async () => {
        const cache = await caches.open(CACHE_NAME);
        const offlineResponse = await cache.match(OFFLINE_FALLBACK_URL);
        if (offlineResponse) {
          return offlineResponse;
        }
        return new Response(OFFLINE_TEXT_FALLBACK_HTML, {
          status: 503,
          statusText: 'Service Unavailable',
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        });
      })
    );
    return;
  }

  // 5. Recursos estáticos públicos estrictamente incluidos en la lista blanca (sin query params):
  //    estrategia network-first con respaldo del caché público no sensible.
  if (url.search === '' && PUBLIC_STATIC_ALLOWLIST.has(url.pathname)) {
    event.respondWith(
      fetch(request)
        .then((networkResponse) => {
          if (
            networkResponse &&
            networkResponse.status === 200 &&
            networkResponse.type === 'basic'
          ) {
            const responseClone = networkResponse.clone();
            caches
              .open(CACHE_NAME)
              .then((cache) => cache.put(url.pathname, responseClone))
              .catch(() => undefined);
          }
          return networkResponse;
        })
        .catch(async () => {
          const cache = await caches.open(CACHE_NAME);
          const cachedResponse = await cache.match(url.pathname);
          if (cachedResponse) {
            return cachedResponse;
          }
          return Response.error();
        })
    );
    return;
  }

  // 6. Cualquier otro recurso (bundles JS/CSS de Vite, datos, etc.) pasa directo a la red sin interceptarse.
});
