const CACHE_NAME = "mvrv-pwa-v7";
const APP_SHELL = [
  "./",
  "./index.html",
  "./styles.css?v=7",
  "./app.js?v=7",
  "./manifest.webmanifest",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/icon-maskable-512.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== CACHE_NAME)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;

  const url = new URL(req.url);

  // Cache-first / stale-while-revalidate pour Plotly et Google Fonts (hors-ligne après 1ère visite)
  if (
    url.hostname === "cdn.plot.ly" ||
    url.hostname === "fonts.googleapis.com" ||
    url.hostname === "fonts.gstatic.com"
  ) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(req);
        const fetchPromise = fetch(req)
          .then((res) => {
            if (res && (res.ok || res.type === "opaque")) {
              cache.put(req, res.clone());
            }
            return res;
          })
          .catch(() => null);
        return cached || (await fetchPromise);
      })
    );
    return;
  }

  // Ignorer les autres origines externes
  if (url.origin !== self.location.origin) return;

  const isDataAsset =
    url.pathname.endsWith("/data/mvrv.json") ||
    url.pathname.endsWith("/data/btc_mvrv_zscore.csv");

  // Network-first pour les fichiers de données pré-calculés (fallback hors-ligne vers le cache)
  if (isDataAsset) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const canonicalKey = new URL(url.pathname, self.location.origin).toString();
        try {
          const networkRes = await fetch(req);
          if (networkRes && networkRes.ok) {
            cache.put(canonicalKey, networkRes.clone());
          }
          return networkRes;
        } catch (_err) {
          const cached = (await cache.match(canonicalKey)) || (await cache.match(req));
          if (cached) return cached;
          throw _err;
        }
      })
    );
    return;
  }

  // Network-first pour l'app shell (mises à jour immédiates en ligne, fallback cache hors-ligne)
  event.respondWith(
    caches.open(CACHE_NAME).then(async (cache) => {
      try {
        const networkRes = await fetch(req);
        if (networkRes && networkRes.ok) {
          cache.put(req, networkRes.clone());
        }
        return networkRes;
      } catch (_err) {
        const cached = await cache.match(req);
        if (cached) return cached;
        return caches.match("./index.html");
      }
    })
  );
});
