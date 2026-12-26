"use strict";

window.CopyConnection = (() => {
  // Un solo QR por sentido, con la descripción WebRTC y todos los candidatos locales.
  async function signalCode(description) {
    const encoded = new Blob([description.sdp]).stream().pipeThrough(new CompressionStream("deflate"));
    const bytes = new Uint8Array(await new Response(encoded).arrayBuffer());
    const base = location.protocol === "https:" ? location.origin + location.pathname : "";
    return base + "#lm1" + description.type[0] + "." + btoa(String.fromCharCode(...bytes));
  }

  async function decodeCode(code, type) {
    const payload = code.trim().split("#lm1" + type[0] + ".")[1];
    if (!payload || payload.length > 12000) throw Error("Código incorrecto.");
    const bytes = Uint8Array.from(atob(payload), c => c.charCodeAt(0));
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate"));
    const sdp = await new Response(stream).text();
    return { type, sdp };
  }

  function requireDirect(sdp) {
    if (!sdp.startsWith("v=0") || !sdp.includes("m=application") || /m=(audio|video)/.test(sdp)) {
      throw Error("Código incorrecto.");
    }
    const candidates = sdp.split(/[\r\n]+/).filter(line => /^\s*a=candidate:/i.test(line));
    if (!candidates.length) throw Error("No se encontró una dirección local. Revisá la red.");
    for (const line of candidates) {
      const fields = line.trim().split(/\s+/);
      if (fields[6] !== "typ" || fields[7] !== "host") {
        throw Error("Solo se permiten conexiones directas entre equipos. Generá otro QR.");
      }
    }
  }

  async function prepareDescription(peer) {
    await peer.setLocalDescription(peer.remoteDescription ? await peer.createAnswer() : await peer.createOffer());
    if (peer.iceGatheringState !== "complete") {
      await new Promise(resolve => {
        const timer = setTimeout(resolve, 5000);
        peer.onicegatheringstatechange = () => {
          if (peer.iceGatheringState === "complete") {
            clearTimeout(timer);
            resolve();
          }
        };
      });
    }
    requireDirect(peer.localDescription.sdp);
  }

  function createPeer(fail) {
    if (!window.RTCPeerConnection || !window.CompressionStream) throw Error("Usá un navegador actualizado o la terminal.");
    const peer = new RTCPeerConnection({ iceServers: [] });
    peer.onconnectionstatechange = () => {
      if (peer.connectionState === "failed") fail(Error("No hay conexión directa. Revisá si la red permite la comunicación entre dispositivos."));
    };
    return peer;
  }

  // El enlace lleva la clave fuera de la URL que recibe el servidor HTTP.
  function newSecret() {
    return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
  }

  function connect({ room, secret, host, multiple = false, onReady, onConnecting, onChannel, onError, onPeerError }) {
    const receiver = room + "-r";
    const id = host ? room : receiver + (multiple ? "-" + crypto.randomUUID() : "");
    const key = crypto.subtle.importKey("raw", Uint8Array.from(atob(secret), c => c.charCodeAt(0)),
      { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
    const peers = new Map();
    const timers = new Set();
    const ws = new WebSocket("wss://0.peerjs.com/peerjs?key=peerjs&id=" + encodeURIComponent(id) +
      "&token=" + crypto.randomUUID() + "&version=1.5.5");
    let heartbeat, stopped = false;
    const timeout = setTimeout(disconnected, host ? 8000 : 30000);

    function stop() {
      stopped = true;
      clearTimeout(timeout);
      clearInterval(heartbeat);
      ws.close();
    }

    function disconnected() {
      if (stopped) return;
      stop();
      onError(Error("No se pudo conectar. Volvé a empezar con un QR nuevo."));
    }

    function open(remote) {
      const pc = createPeer(drop);
      peers.set(remote, pc);
      const timer = setTimeout(() => drop(Error("Se agotó el tiempo de conexión.")), 30000);
      timers.add(timer);
      function drop(error) {
        if (peers.get(remote) !== pc) return;
        pc.close();
        remove();
        if (host && multiple) onPeerError?.(error);
        else onError(error);
      }
      function remove() {
        clearTimeout(timer);
        timers.delete(timer);
        peers.delete(remote);
      }
      pc.addEventListener("connectionstatechange", () => {
        if (pc.connectionState === "closed") remove();
      });
      function channel(dc) {
        if (dc.label !== "file") return dc.close();
        function ready() {
          clearTimeout(timer);
          timers.delete(timer);
          if (!host || !multiple) stop();
          dc.addEventListener("close", () => { remove(); pc.close(); });
          onChannel(dc, pc);
        }
        if (dc.readyState === "open") ready();
        else dc.onopen = ready;
      }
      if (host) pc.ondatachannel = e => channel(e.channel);
      else channel(pc.createDataChannel("file", { ordered: true }));
      return pc;
    }

    async function sendDescription(pc, dst) {
      await prepareDescription(pc);
      const sdp = pc.localDescription;
      const signature = await crypto.subtle.sign("HMAC", await key, new TextEncoder().encode(sdp.sdp));
      const payload = {
        type: "data", connectionId: "dc_" + room, label: "file", reliable: true, serialization: "raw",
        sdp, metadata: btoa(String.fromCharCode(...new Uint8Array(signature)))
      };
      if (!stopped) ws.send(JSON.stringify({ type: host ? "ANSWER" : "OFFER", dst, payload }));
    }

    async function message(event) {
      const msg = JSON.parse(event.data);
      if (msg.type === "OPEN") {
        heartbeat = setInterval(() => ws.send('{"type":"HEARTBEAT"}'), 5000);
        clearTimeout(timeout);
        if (host) onReady?.();
        else await sendDescription(open(room), room);
        return;
      }
      if (["ERROR", "ID-TAKEN", "EXPIRE"].includes(msg.type)) return disconnected();
      const remote = msg.src;
      if (msg.type !== (host ? "OFFER" : "ANSWER")) return;
      if (!host && remote !== room) return;
      if (host && (multiple ? !remote.startsWith(receiver + "-") : remote !== receiver)) return;
      const { sdp: description, metadata } = msg.payload;
      const signature = Uint8Array.from(atob(metadata), c => c.charCodeAt(0));
      if (description.type !== (host ? "offer" : "answer") ||
          !await crypto.subtle.verify("HMAC", await key, signature, new TextEncoder().encode(description.sdp))) {
        throw Error("El enlace no coincide con esta conexión.");
      }
      requireDirect(description.sdp);
      if (stopped || (host ? peers.has(remote) : peers.get(remote)?.remoteDescription)) return;
      if (host) onConnecting?.();
      const pc = host ? open(remote) : peers.get(remote);
      await pc.setRemoteDescription(description);
      if (host) await sendDescription(pc, remote);
    }

    ws.onclose = disconnected;
    ws.onmessage = event => {
      if (!stopped) message(event).catch(error => {
        if (stopped) return;
        if (host && multiple) onPeerError?.(error);
        else onError(error);
      });
    };
    return {
      close() {
        stop();
        for (const timer of timers) clearTimeout(timer);
        timers.clear();
        for (const pc of peers.values()) pc.close();
        peers.clear();
      }
    };
  }

  return { connect, newSecret, createPeer, requireDirect, prepareDescription, signalCode, decodeCode };
})();
