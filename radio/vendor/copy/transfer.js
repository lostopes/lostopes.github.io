"use strict";

window.CopyTransfer = (() => {
  // Un archivo por canal ordenado. La aplicación decide cuándo aceptar y dónde escribir.
  function bind(dc, { file, meta, onOffer, onStart, onProgress, onDone, onError, maxMessageSize }) {
    const block = 1024 * 1024;
    const chunk = Math.min(65536, maxMessageSize || 16384);
    let confirmed = 0, sent = 0, received = 0;
    let incoming, output, started = false, endSent = false, finished = false;
    dc.binaryType = "arraybuffer";

    function fail(error) {
      if (finished) return;
      finished = true;
      dc.close();
      onError(error);
    }

    function accept(writer) {
      if (!incoming || finished || output) return;
      output = writer;
      dc.send('{"ready":true}');
    }

    async function handle(data) {
      if (finished) return;
      if (typeof data !== "string") {
        if (!output || received + data.byteLength > incoming.size) throw Error("Tamaño inesperado.");
        await output.write(data);
        received += data.byteLength;
        if (received - confirmed >= block || received === incoming.size) {
          confirmed = received;
          dc.send(JSON.stringify({ ack: received }));
          onProgress?.(received, incoming.size);
        }
        return;
      }
      const msg = JSON.parse(data);
      if (file) {
        if (msg.ready && !started) {
          started = true;
          onStart?.();
          await pump();
        } else if (msg.done && endSent) {
          finished = true;
          dc.close();
          onDone?.();
        } else if (Number.isSafeInteger(msg.ack) && msg.ack > confirmed && msg.ack <= sent) {
          confirmed = msg.ack;
          onProgress?.(confirmed, file.size);
          await pump();
        }
      } else if (!incoming && typeof msg.name === "string" && Number.isSafeInteger(msg.size) && msg.size >= 0) {
        incoming = { name: msg.name.replace(/[\\/]/g, "_") || "archivo", size: msg.size, meta: msg.meta };
        await onOffer(incoming, accept);
      } else if (msg.end && output && received === incoming.size) {
        await output.close();
        dc.send('{"done":true}');
        finished = true;
        onDone?.();
      }
    }

    async function pump() {
      if (endSent) return;
      while (sent < file.size && sent - confirmed < 8 * block) {
        const bytes = await file.slice(sent, sent + block).arrayBuffer();
        for (let i = 0; i < bytes.byteLength; i += chunk) dc.send(bytes.slice(i, i + chunk));
        sent += bytes.byteLength;
      }
      if (sent === file.size) {
        endSent = true;
        dc.send('{"end":true}');
      }
    }

    let pending = Promise.resolve();
    dc.onmessage = event => {
      pending = pending.then(() => handle(event.data)).catch(fail);
    };
    dc.onclose = () => fail(Error("El otro equipo se desconectó."));
    dc.onerror = () => fail(Error("Se perdió la conexión con el otro equipo."));
    if (file) {
      const offer = () => dc.send(JSON.stringify({ name: file.name, size: file.size, meta }));
      if (dc.readyState === "open") offer();
      else dc.addEventListener("open", offer, { once: true });
    }
  }

  return { bind };
})();
