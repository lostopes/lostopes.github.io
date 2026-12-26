// Solo se envían el tema actual y el siguiente, un MP3 por canal con CopyTransfer.
function fileTransfer(tracks, receiving) {
  const queues = new WeakMap();
  const incoming = new Map();
  let current = -1;

  function send(listener, id) {
    if (!queues.has(listener)) queues.set(listener, { sent: new Set(), wanted: [] });
    const queue = queues.get(listener);
    queue.wanted = tracks[id + 1] ? [id, id + 1] : [id];
    for (const sent of queue.sent) if (!queue.wanted.includes(sent)) queue.sent.delete(sent);
    // Cancelar el envío en curso si ya no es el tema actual ni el siguiente.
    if (queue.channel && !queue.wanted.includes(queue.id)) {
      const channel = queue.channel;
      queue.channel = null;
      channel.close();
    }
    pump(listener, queue);
  }

  function pump(listener, queue) {
    const id = queue.wanted.find(i => !queue.sent.has(i));
    if (queue.channel || id === undefined || listener.pc.connectionState !== "connected") return;
    const channel = listener.pc.createDataChannel("track");
    const finish = sent => {
      if (queue.channel !== channel) return;
      queue.channel = null;
      if (!sent) return;
      queue.sent.add(id);
      pump(listener, queue);
    };
    queue.channel = channel;
    queue.id = id;
    CopyTransfer.bind(channel, {
      file: tracks[id].file, meta: { id, title: tracks[id].t },
      maxMessageSize: listener.pc.sctp && listener.pc.sctp.maxMessageSize,
      onDone: () => finish(true), onError: () => finish(false)
    });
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
    if (typeof msg.downloadsAllowed !== "boolean") return false;
    allow(msg.downloadsAllowed);
    return true;
  }

  // Los canales no guardan orden entre sí: la oferta puede llegar antes que el cambio de tema,
  // por eso se acepta todo lo que manda el emisor y load() descarta lo que sobra.
  function receiveChannel(channel) {
    CopyTransfer.bind(channel, {
      onOffer({ name, size, meta }, accept) {
        const id = meta && meta.id;
        if (!Number.isInteger(id) || id < 0 || !size || download(id).file) return channel.close();
        const item = download(id);
        item.title = typeof meta.title === "string" ? meta.title : name;
        item.name = /\.mp3$/i.test(name) ? name : item.title + ".mp3";
        if (id === current) showTitle(item);
        const parts = [];
        accept({
          write(bytes) { parts.push(bytes); },
          close() {
            item.file = new File(parts, item.name, { type: "audio/mpeg" });
            item.finish(item.file);
            if (id === current) updateDownload();
          }
        });
      },
      onError() {}
    });
  }

  return { send, receive, receiveChannel, load, allow };
}
