/// <reference types="vite/client" />
/**
 * Registro controlado y seguro del Service Worker de MusicKids (ETAPA PWA 2).
 *
 * Condiciones de activación:
 * - Solo en compilaciones de producción (`import.meta.env.PROD`).
 * - Solo en navegadores compatibles con Service Worker y en contexto seguro (`window.isSecureContext`).
 * - Protegido contra registros duplicados y fallos silenciosos si el navegador bloquea SW.
 * - Mantiene scope `/` y `updateViaCache: 'none'` para asegurar actualizaciones limpias.
 */

const SW_URL = '/sw.js';
const SW_SCOPE = '/';

let registrationAttempted = false;

async function performServiceWorkerRegistration(): Promise<void> {
  try {
    const existingRegistration = await navigator.serviceWorker.getRegistration(SW_SCOPE);

    if (existingRegistration) {
      const scriptUrl =
        existingRegistration.active?.scriptURL ||
        existingRegistration.installing?.scriptURL ||
        existingRegistration.waiting?.scriptURL ||
        '';

      const expectedUrl = new URL(SW_URL, window.location.origin).href;
      if (scriptUrl === expectedUrl) {
        existingRegistration.update().catch(() => undefined);
        return;
      }
    }

    await navigator.serviceWorker.register(SW_URL, {
      scope: SW_SCOPE,
      updateViaCache: 'none',
    });
  } catch {
    // No interrumpir el arranque ni la experiencia de MusicKids si el entorno restringe Service Workers
  }
}

export function registerServiceWorker(): void {
  if (registrationAttempted) return;
  if (!import.meta.env.PROD) return;
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return;
  if (!('serviceWorker' in navigator)) return;
  if (!window.isSecureContext) return;

  registrationAttempted = true;

  if (document.readyState === 'complete') {
    void performServiceWorkerRegistration();
    return;
  }

  window.addEventListener(
    'load',
    () => {
      void performServiceWorkerRegistration();
    },
    { once: true }
  );
}
