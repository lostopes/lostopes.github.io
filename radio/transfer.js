// Un canal ordenado por oyente. Solo se envían el tema actual y el siguiente.
function fileTransfer(tracks, receiving) {
  const queues = new WeakMap();
  const incoming = new Map();
  let current = -1;
  const chunkSize = 12 * 1024;

  async function pump(conn, queue) {
    queue.busy = true;
    try {
      while (conn.open && queue.pending.length) {
        const id = queue.pending[0];
        const track = tracks[id];
        conn.send({ file: id, title: track.t, name: track.file.name, size: track.file.size });
        for (let i = 0; i < track.file.size; i += chunkSize) {
          while (conn.open && conn.dataChannel.bufferedAmount > 128 * 1024) {
            await new Promise(resolve => setTimeout(resolve, 15));
          }
          const chunk = await track.file.slice(i, i + chunkSize).arrayBuffer();
          if (!conn.open || queue.pending[0] !== id) break;
          conn.send({ file: id, chunk });
        }
        if (queue.pending[0] === id) {
          queue.pending.shift();
          queue.sent.add(id);
        }
      }
    } catch {
      conn.close();
    } finally {
      queue.busy = false;
    }
  }

  function send(conn, id) {
    if (!queues.has(conn)) queues.set(conn, { sent: new Set(), pending: [] });
    const queue = queues.get(conn);
    const wanted = tracks[id + 1] ? [id, id + 1] : [id];
    for (const sent of queue.sent) if (!wanted.includes(sent)) queue.sent.delete(sent);
    queue.pending = wanted.filter(i => !queue.sent.has(i));
    if (!queue.busy) pump(conn, queue);
  }

  function download(id) {
    if (!incoming.has(id)) {
      const item = {};
      item.ready = new Promise(resolve => { item.finish = resolve; });
      incoming.set(id, item);
    }
    return incoming.get(id);
  }

  function showTitle(item) {
    document.getElementById("nowTitle").textContent = item.title || "Recibiendo MP3…";
    if (item.title && "mediaSession" in navigator && window.MediaMetadata) {
      navigator.mediaSession.metadata = new MediaMetadata({ title: item.title });
    }
  }

  let allowed = false;
  let hintTimer;
  const link = document.createElement("a");
  const hint = document.createElement("div");
  hint.className = "download-hint";
  hint.setAttribute("role", "status");
  link.textContent = "↓";
  link.title = "Descargar MP3";
  link.setAttribute("aria-label", link.title);

  function updateDownload() {
    clearTimeout(hintTimer);
    hint.remove();
    hint.replaceChildren();
    link.remove();
    if (link.href) URL.revokeObjectURL(link.href);
    link.removeAttribute("href");
    const file = incoming.get(current)?.file;
    if (!allowed || !file) return;
    link.href = URL.createObjectURL(file);
    link.download = file.name;
    document.getElementById("nowTitle").append(link);
  }

  link.onclick = () => {
    const files = [incoming.get(current).file];
    hint.textContent = "Revisá Descargas. En iPhone, buscá en Archivos.";
    if (navigator.share && navigator.canShare?.({ files })) {
      const share = document.createElement("button");
      share.textContent = "Compartir";
      share.onclick = async () => {
        try { await navigator.share({ files }); }
        catch (error) {
          if (error.name !== "AbortError") hint.textContent = "Probá abrir la sala en el navegador del teléfono.";
        }
      };
      hint.append(share);
    }
    document.getElementById("header").append(hint);
    clearTimeout(hintTimer);
    hintTimer = setTimeout(() => hint.remove(), 10000);
  };

  function allow(value) {
    allowed = value;
    updateDownload();
  }

  async function load(id) {
    if (!receiving) return new Response(tracks[id].file);
    current = id;
    for (const key of incoming.keys()) if (key !== id && key !== id + 1) incoming.delete(key);
    const item = download(id);
    showTitle(item);
    updateDownload();
    return new Response(await item.ready);
  }

  function receive(msg) {
    if (typeof msg.downloadsAllowed === "boolean") {
      allow(msg.downloadsAllowed);
      return true;
    }
    if (!Number.isInteger(msg.file)) return false;
    if (msg.file !== current && msg.file !== current + 1) return true;
    const item = download(msg.file);
    if (typeof msg.title === "string" && Number.isSafeInteger(msg.size) && msg.size > 0) {
      item.title = msg.title;
      item.name = typeof msg.name === "string" && /\.mp3$/i.test(msg.name) ? msg.name : msg.title + ".mp3";
      item.parts = [];
      item.remaining = msg.size;
      if (msg.file === current) showTitle(item);
    } else if (item.parts && msg.chunk instanceof ArrayBuffer && msg.chunk.byteLength <= item.remaining) {
      item.parts.push(msg.chunk);
      item.remaining -= msg.chunk.byteLength;
      if (!item.remaining) {
        item.file = new File(item.parts, item.name, { type: "audio/mpeg" });
        item.finish(item.file);
        item.parts = null;
        if (msg.file === current) updateDownload();
      }
    }
    return true;
  }

  return { send, receive, load, allow };
}
