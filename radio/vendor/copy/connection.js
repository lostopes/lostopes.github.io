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
      if (fields[6] !== "typ" || !["host", "srflx", "prflx"].includes(fields[7])) {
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

  function createPeer(fail, stun = []) {
    if (!window.RTCPeerConnection || !window.CompressionStream) throw Error("Usá un navegador actualizado o la terminal.");
    const peer = new RTCPeerConnection({ iceServers: stun.map(urls => ({ urls })) });
    peer.onconnectionstatechange = () => {
      if (peer.connectionState === "failed") fail(Error("La red impide una conexión directa. Probá conectar los dos equipos a la misma WiFi."));
    };
    return peer;
  }

  // El enlace lleva la clave fuera de la URL que recibe el servidor HTTP.
  function newSecret() {
    return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
  }

  const protocol = 1;

  // Este primer mensaje se mantiene estable incluso si cambia el protocolo de la app.
  function greet(dc, pc, options, auth, fail) {
    const local = { copy: protocol, app: options.appVersion ?? 1 };
    const timer = setTimeout(legacy, 10000);
    function clear() {
      clearTimeout(timer);
      dc.removeEventListener("close", legacy);
      dc.onmessage = null;
    }
    function legacy() {
      clear();
      fail(Error("El otro equipo no reconoció el saludo. Comprobá que ambos tengan una versión reciente."));
    }
    dc.addEventListener("close", legacy);
    dc.onmessage = event => {
      let remote;
      try { remote = JSON.parse(event.data); } catch { return legacy(); }
      if (!Number.isSafeInteger(remote?.copy) || !Number.isSafeInteger(remote.app) ||
          remote.copy < 1 || remote.app < 1) return legacy();
      clear();
      if (remote.copy === local.copy && remote.app === local.app) {
        options.onChannel(dc, pc, auth);
        return;
      }
      if (!options.onMismatch) return fail(Error("Las versiones son incompatibles. Actualizá la copia más antigua."));
      const newer = local.copy !== remote.copy ? local.copy > remote.copy : local.app > remote.app;
      options.onMismatch({ local, remote, newer, dc, pc, auth });
    };
    dc.send(JSON.stringify(local));
  }

  function controlChannel(pc, initiator, ready) {
    if (initiator) {
      const dc = pc.createDataChannel("file", { ordered: true });
      dc.onopen = () => ready(dc);
    } else {
      pc.ondatachannel = ({ channel }) => {
        if (channel.label !== "file") return channel.close();
        if (channel.readyState === "open") ready(channel);
        else channel.onopen = () => ready(channel);
      };
    }
  }

  // Una sesión por cada par de QR. No abre WebSockets ni consulta servidores STUN.
  function manual(options) {
    const { host, onError } = options;
    let timer, closed = false;
    const pc = createPeer(fail);
    function close() {
      closed = true;
      clearTimeout(timer);
      pc.close();
    }
    function fail(error) {
      if (closed) return;
      close();
      onError(error);
    }
    function ready(dc) {
      clearTimeout(timer);
      greet(dc, pc, options, "manual", fail);
      dc.addEventListener("close", close);
    }
    controlChannel(pc, host, ready);
    async function local() {
      await prepareDescription(pc);
      return signalCode(pc.localDescription);
    }
    return {
      close,
      offer: local,
      async receive(code) {
        const description = await decodeCode(code, host ? "answer" : "offer");
        requireDirect(description.sdp);
        await pc.setRemoteDescription(description);
        if (!host) return local();
        if (!closed && pc.connectionState !== "connected") {
          timer = setTimeout(() => fail(Error("No se pudo conectar. Revisá la red local.")), 30000);
        }
      }
    };
  }

  function signingKey(bytes) {
    return crypto.subtle.importKey("raw", bytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
  }

  function connect(options) {
    const { room, secret, code, host, multiple = false, stun = [], onReady, onConnecting, onError, onPeerError } = options;
    if (!Array.isArray(stun) || !stun.every(url => typeof url === "string" && /^stuns?:[^\s,]+$/i.test(url))) {
      throw Error("Solo se admiten direcciones STUN.");
    }
    if (code !== undefined && (typeof code !== "string" || !/^\d{6}$/.test(code))) throw Error("Usá un código de seis dígitos.");
    if (!secret && !code) throw Error("Falta el secreto o el código.");
    const keys = {};
    if (secret) keys.secret = signingKey(Uint8Array.from(atob(secret), c => c.charCodeAt(0)));
    if (code && (host || !secret)) keys.code = signingKey(new TextEncoder().encode(code));
    const receiver = room + "-r";
    const id = host ? room : receiver + (multiple ? "-" + crypto.randomUUID() : "");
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

    function open(remote, auth) {
      const pc = createPeer(drop, stun);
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
      controlChannel(pc, !host, dc => {
        clearTimeout(timer);
        timers.delete(timer);
        if (!host || !multiple) stop();
        greet(dc, pc, options, auth, drop);
        dc.addEventListener("close", () => { remove(); pc.close(); });
      });
      return pc;
    }

    async function sendDescription(pc, dst, auth) {
      await prepareDescription(pc);
      const sdp = pc.localDescription;
      const signature = await crypto.subtle.sign("HMAC", await keys[auth], new TextEncoder().encode(sdp.sdp));
      const payload = {
        type: "data", connectionId: "dc_" + room, label: "file", reliable: true, serialization: "raw",
        sdp, auth, metadata: btoa(String.fromCharCode(...new Uint8Array(signature)))
      };
      if (!stopped) ws.send(JSON.stringify({ type: host ? "ANSWER" : "OFFER", dst, payload }));
    }

    async function message(event) {
      const msg = JSON.parse(event.data);
      if (msg.type === "OPEN") {
        heartbeat = setInterval(() => ws.send('{"type":"HEARTBEAT"}'), 5000);
        clearTimeout(timeout);
        if (host) onReady?.();
        else {
          const auth = secret ? "secret" : "code";
          await sendDescription(open(room, auth), room, auth);
        }
        return;
      }
      if (["ERROR", "ID-TAKEN", "EXPIRE"].includes(msg.type)) return disconnected();
      const remote = msg.src;
      if (msg.type !== (host ? "OFFER" : "ANSWER")) return;
      if (!host && remote !== room) return;
      if (host && (multiple ? !remote.startsWith(receiver + "-") : remote !== receiver)) return;
      const { sdp: description, metadata, auth = "secret" } = msg.payload;
      if ((auth !== "secret" && auth !== "code") || !keys[auth]) throw Error("Acceso a sala inválido.");
      const signature = Uint8Array.from(atob(metadata), c => c.charCodeAt(0));
      if (description.type !== (host ? "offer" : "answer") ||
          !await crypto.subtle.verify("HMAC", await keys[auth], signature, new TextEncoder().encode(description.sdp))) {
        throw Error("El enlace no coincide con esta conexión.");
      }
      requireDirect(description.sdp);
      if (stopped || (host ? peers.has(remote) : peers.get(remote)?.remoteDescription)) return;
      if (host) onConnecting?.();
      const pc = host ? open(remote, auth) : peers.get(remote);
      await pc.setRemoteDescription(description);
      if (host) await sendDescription(pc, remote, auth);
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

  return { connect, manual, protocol, newSecret, requireDirect };
})();
