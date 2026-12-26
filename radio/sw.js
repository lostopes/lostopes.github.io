const cacheName = "radio-mp3-v1";
const shell = [
  "./", "index.html", "player.css", "library.css", "player.js", "library.js", "radio.js", "transfer.js",
  "vendor/copy/connection.js", "vendor/copy/transfer.js", "vendor/copy/qrcode.js", "vendor/copy/jsQR.js", "vendor/copy/qr.js",
  "vendor/copy/share.js", "manifest.webmanifest", "icon-192.png", "icon-512.png", "topes-fraunces.woff2",
  "tocadiscos.jpg", "tocadiscos.mp4"
].map(path => new URL(path, self.location).href);

self.addEventListener("install", event => {
  // "reload" saltea la caché HTTP (10 minutos en GitHub Pages) para no mezclar archivos de dos versiones.
  event.waitUntil(caches.open(cacheName).then(cache => cache.addAll(shell.map(href => new Request(href, { cache: "reload" })))));
});

// La app abre siempre desde lo guardado. Al abrirla se pregunta, en segundo plano, si cambió
// la huella (ETag) de cada archivo; si cambió alguno, se guardan todos los nuevos juntos y se
// usan en la próxima apertura. Sin Internet no se hace nada.
async function update() {
  const cache = await caches.open(cacheName);
  const fresh = [];
  for (const href of shell) {
    const saved = await cache.match(href);
    const etag = saved && saved.headers.get("ETag");
    const response = await fetch(href, { cache: "no-store", headers: etag ? { "If-None-Match": etag } : {} });
    if (response.status === 304) continue;
    if (!response.ok) return;
    fresh.push([href, response]);
  }
  for (const [href, response] of fresh) await cache.put(href, response);
}

self.addEventListener("fetch", event => {
  const url = new URL(event.request.url);
  if (event.request.mode === "navigate") url.search = "";
  if (!shell.includes(url.href)) return;
  if (event.request.mode === "navigate") event.waitUntil(update().catch(() => {}));
  event.respondWith((async () => {
    const cache = await caches.open(cacheName);
    if (!url.pathname.endsWith(".mp4")) {
      return (await cache.match(url.href)) || fetch(event.request);
    }
    const video = await cache.match(url.href);
    const range = /^bytes=(\d+)-(\d*)$/.exec(event.request.headers.get("Range"));
    if (!range) return video;
    const blob = await video.blob();
    const start = Number(range[1]);
    const end = Math.min(Number(range[2] || blob.size - 1), blob.size - 1);
    if (start > end) return new Response(null, { status: 416 });
    return new Response(blob.slice(start, end + 1), {
      status: 206,
      headers: {
        "Content-Type": "video/mp4", "Accept-Ranges": "bytes",
        "Content-Range": "bytes " + start + "-" + end + "/" + blob.size,
        "Content-Length": String(end - start + 1)
      }
    });
  })());
});
