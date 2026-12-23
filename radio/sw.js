const cacheName = "radio-mp3-v1";
const shell = [
  "./", "index.html", "player.css", "library.css", "player.js", "library.js", "radio.js", "transfer.js",
  "manifest.webmanifest", "icon-192.png", "icon-512.png", "topes-fraunces.woff2",
  "tocadiscos.jpg", "tocadiscos.mp4"
].map(path => new URL(path, self.location).href);

self.addEventListener("install", event => {
  event.waitUntil(caches.open(cacheName).then(cache => cache.addAll(shell)));
});

self.addEventListener("fetch", event => {
  const url = new URL(event.request.url);
  if (event.request.mode === "navigate") url.search = "";
  if (!shell.includes(url.href)) return;
  event.respondWith((async () => {
    const cache = await caches.open(cacheName);
    if (!url.pathname.endsWith(".mp4")) {
      try {
        const response = await fetch(event.request);
        if (response.ok) await cache.put(url.href, response.clone());
        return response;
      } catch {
        return cache.match(url.href);
      }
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
