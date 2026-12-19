// Cassa Pro — modalità offline
// Pagina: prima prova la rete (così vedi sempre l'ultima versione), senza rete usa la copia salvata.
// File dell'app (/static/...): hanno un nome che cambia a ogni versione, quindi si possono riusare dalla copia.
const CACHE_NAME = "cassa-pro-v2";

self.addEventListener("install", event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(["/", "/manifest.json"]))
      .catch(() => {})
  );
  self.skipWaiting();
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

const salva = (req, res) => {
  if (res && res.status === 200 && res.type === "basic") {
    const copia = res.clone();
    caches.open(CACHE_NAME).then(cache => cache.put(req, copia));
  }
  return res;
};

self.addEventListener("fetch", event => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // Google, librerie esterne: sempre dalla rete

  // Pagina principale: rete prima, copia salvata se offline
  if (req.mode === "navigate") {
    event.respondWith(
      fetch(req).then(res => salva("/", res))
        .catch(() => caches.match("/").then(r => r || caches.match(req)))
    );
    return;
  }

  // File dell'app: copia salvata prima, altrimenti rete
  event.respondWith(
    caches.match(req).then(r => r || fetch(req).then(res => salva(req, res)))
  );
});
