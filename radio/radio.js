window.Mp3Radio = (function () {
  "use strict";

  // CopyConnection firma la señalización con un secreto compartido. Se deriva del código de
  // sala para que siga alcanzando con escribir los 6 números: protege lo mismo que el código.
  async function roomSecret(room) {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(room));
    return btoa(String.fromCharCode(...new Uint8Array(digest)));
  }

  function send(channel, msg) {
    if (channel.readyState === "open") channel.send(JSON.stringify(msg));
  }

  function startRadio(code, tracks, namespace, ui, transfer) {
    const receiving = !!code;
    const room = code || String(100000 + Math.floor(Math.random() * 900000));
    const ctx = new AudioContext();
    const listeners = new Set();
    const now = () => performance.now();
    let connection, link, state, buffer, source, request, started, offset = 0, trim = 0;
    let samples = [], closed = false, ready = false;
    const timeout = setTimeout(() => leave("No se pudo conectar. Revisá el código y la red."), 16000);

    function leave(message) {
      if (closed) return;
      closed = true;
      clearTimeout(timeout);
      clearInterval(timer);
      if (request) request.abort();
      if (receiving) transfer?.allow(false);
      if (connection) connection.close();
      ctx.close();
      ui.exit(message);
    }

    function status() {
      ui.status(receiving ? "Recibiendo · " + room : "Sala " + room + " · Oyentes " + listeners.size);
    }

    // Todo el grupo usa milisegundos del reloj monotónico del emisor.
    function position() {
      if (!state) return 0;
      const elapsed = state.playing ? Math.max(0, now() + offset - state.at) : 0;
      return Math.min(buffer ? buffer.duration : Infinity, state.pos + elapsed / 1000);
    }

    function outputTime() {
      const stamp = ctx.getOutputTimestamp && ctx.getOutputTimestamp();
      if (stamp && stamp.performanceTime && stamp.contextTime) {
        return stamp.contextTime + (now() - stamp.performanceTime) / 1000;
      }
      return ctx.currentTime - (ctx.outputLatency || 0) - (ctx.baseLatency || 0);
    }

    function stop(when = 0) {
      if (!source) return;
      source.onended = null;
      source.stop(when);
      source = null;
    }

    function schedule() {
      if (!buffer || !state.playing || (receiving && !samples.length)) return;
      // Si el MP3 llegó tarde, entrar en el compás actual en lugar de empezar de cero.
      const origin = outputTime() + (state.at - now() - offset + trim) / 1000 - state.pos;
      const when = Math.max(ctx.currentTime + 0.06, origin + state.pos);
      const skip = when - origin;
      if (skip >= buffer.duration) {
        if (!source && !receiving) ui.ended();
        return;
      }
      // En un reajuste, empalmar ambas fuentes en la misma muestra.
      stop(when);
      started = origin;
      source = ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(ctx.destination);
      if (!receiving) source.onended = () => {
        source = null;
        ui.ended();
      };
      source.start(when, skip);
    }

    async function apply(next) {
      const changed = !state || state.id !== next.id;
      state = next;
      stop();
      if (changed) {
        buffer = null;
        if (request) request.abort();
        request = new AbortController();
        ui.select?.(next.id);
      }
      ui.playing?.(next.playing);
      if (changed) {
        const signal = request.signal;
        ui.status("Preparando audio…");
        try {
          const response = transfer ? await transfer.load(next.id)
            : await fetch(tracks[next.id], { signal });
          if (!response.ok) return leave("No se pudo descargar el MP3 (HTTP " + response.status + ").");
          const decoded = await ctx.decodeAudioData(await response.arrayBuffer());
          if (signal.aborted) return;
          buffer = decoded;
          status();
        } catch (err) {
          if (!signal.aborted) leave(err.name === "EncodingError"
            ? "El navegador no pudo decodificar el MP3."
            : "No se pudo descargar el MP3. Revisá la conexión.");
          return;
        }
      }
      schedule();
    }

    function command(id, pos, playing) {
      if (receiving || closed || !ready) return;
      const delay = !state || state.id !== id ? 1200 : 300;
      const next = { id, pos, playing, at: now() + delay };
      for (const conn of listeners) sendState(conn, next);
      apply(next);
    }

    function sendState(listener, next) {
      send(listener.control, next);
      transfer?.send(listener, next.id);
    }

    // Emisor: un canal de control JSON por oyente; los MP3 van por canales aparte (transfer.js).
    function accept(control, pc) {
      const listener = { control, pc };
      control.onmessage = event => {
        let msg;
        try { msg = JSON.parse(event.data); } catch { return; }
        if (!Number.isFinite(msg)) return;
        // El primer mensaje avisa que el oyente ya espera los canales de archivos.
        if (!listeners.has(listener)) {
          listeners.add(listener);
          status();
          if (ui.downloadsAllowed) send(control, { downloadsAllowed: true });
          sendState(listener, state);
        }
        send(control, { ping: msg, clock: now() });
      };
      control.addEventListener("close", () => {
        listeners.delete(listener);
        if (!closed) status();
      });
    }

    // Oyente: preparar los canales de archivos antes de saludar por el de control.
    function listen(control, pc) {
      link = control;
      if (transfer) pc.ondatachannel = event => transfer.receiveChannel(event.channel);
      control.onmessage = event => {
        try { receive(JSON.parse(event.data)); } catch {}
      };
      control.addEventListener("close", () => leave("Terminó la transmisión."));
      send(control, now());
    }

    function receive(msg) {
      if (!msg || closed) return;
      if (Number.isFinite(msg.ping) && Number.isFinite(msg.clock)) {
        const rtt = now() - msg.ping;
        samples.push({ rtt, shift: msg.clock - msg.ping - rtt / 2 });
        if (samples.length > 10) samples.shift();
        offset = samples.reduce((a, b) => a.rtt < b.rtt ? a : b).shift;
        if (samples.length === 1 && buffer) schedule();
        return;
      }
      if (transfer && transfer.receive(msg)) return;
      if (Number.isInteger(msg.id) && msg.id >= 0 && (transfer || tracks[msg.id]) && Number.isFinite(msg.at) &&
          Number.isFinite(msg.pos) && msg.pos >= 0 && typeof msg.playing === "boolean") {
        clearTimeout(timeout);
        apply(msg);
      }
    }

    let ticks = 0;
    const timer = setInterval(() => {
      if (link && (samples.length < 5 || ticks % 8 === 0)) send(link, now());
      ui.progress?.();
      // Corregir la deriva acumulada entre el reloj de audio y el de la sala.
      if (++ticks % 8 || !source || ctx.state !== "running") return;
      const error = outputTime() - started - position() + trim / 1000;
      if (Math.abs(error) > 0.018 && position() > state.pos + 1) schedule();
    }, 250);

    // Separar estas salas de las versiones anteriores, que usaban PeerJS completo.
    const id = namespace + "-copy-" + room;
    Promise.all([ctx.resume(), roomSecret(id)]).then(([, secret]) => {
      if (closed) return;
      connection = CopyConnection.connect({
        room: id, secret, host: !receiving, multiple: true,
        onReady() {
          clearTimeout(timeout);
          ready = true;
          ui.connected(room);
          command(ui.id, ui.pos, ui.active);
        },
        onChannel: receiving ? listen : accept,
        onError: error => leave(error.message)
      });
    }).catch(() => leave("No se pudo iniciar la radio. Revisá la conexión a Internet."));

    return {
      receiving,
      leave,
      get index() { return state?.id; },
      get duration() { return buffer ? buffer.duration : 0; },
      get paused() { return !state || !state.playing; },
      get currentTime() { return position(); },
      set currentTime(pos) { if (state) command(state.id, pos, state.playing); },
      play() { if (state && !state.playing) command(state.id, buffer && position() >= buffer.duration - 0.05 ? 0 : position(), true); },
      pause() { if (state) command(state.id, position(), false); },
      select(id, playing) { command(id, 0, playing); },
      adjust(ms) {
        trim = Math.max(-300, Math.min(300, trim + ms));
        schedule();
        return trim;
      }
    };
  }

  function mount(container, options) {
    if (!window.AudioContext || !window.RTCPeerConnection) return;
    const { tracks = [], namespace = "mp3-radio", pageURL = location.href } = options;
    if (!tracks.length && !options.transfer) return;
    container.innerHTML = `
      <span data-modes>
        <button type="button" data-broadcast>Transmitir</button>
        <button type="button" data-allow hidden aria-label="Permitir descargas" aria-pressed="true" title="Permitir descargas">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4"/>
            <path d="M3 3l18 18"/>
          </svg>
        </button>
        <button type="button" data-listen>Recibir</button>
      </span>
      <span data-status role="status"></span>
      <button type="button" data-qr hidden>Ver QR</button>
      <button type="button" data-leave hidden>Salir</button>
      <div data-trim hidden>
        <button type="button" data-earlier>Adelantar</button>
        <output data-delay>0 ms</output>
        <button type="button" data-later>Retrasar</button>
      </div>
      <dialog>
        <strong></strong>
        <div data-image></div>
        <button type="button" data-join>Recibir</button>
        <button type="button" data-close>Cerrar</button>
      </dialog>`;
    const el = name => container.querySelector("[data-" + name + "]");
    const dialog = container.querySelector("dialog");
    const title = dialog.querySelector("strong");
    const allow = el("allow");
    allow.hidden = !options.transfer;
    allow.onclick = () => allow.setAttribute("aria-pressed", allow.getAttribute("aria-pressed") !== "true");
    let session;

    function status(text) {
      el("status").textContent = text;
      options.resize?.();
    }

    function showQR(room) {
      const url = new URL(pageURL, location.href);
      url.searchParams.set("radio", room);
      title.textContent = "Sala " + room;
      el("join").hidden = true;
      const image = el("image");
      try {
        const canvas = document.createElement("canvas");
        canvas.setAttribute("role", "img");
        canvas.setAttribute("aria-label", "Escaneá para recibir la sala " + room);
        CopyQR.draw(canvas, url.href, "M");
        image.replaceChildren(canvas);
      } catch {
        image.textContent = "Usá el código de la sala para entrar.";
      }
      dialog.showModal();
    }

    function enter(code) {
      if (session) return;
      const initial = options.beforeStart?.(code) || {};
      el("modes").hidden = true;
      el("leave").hidden = false;
      el("trim").hidden = !code;
      el("delay").textContent = "0 ms";
      status("Conectando…");
      session = startRadio(code, tracks, namespace, {
        id: initial.id ?? 0, pos: initial.pos ?? 0, active: initial.active ?? true,
        downloadsAllowed: !allow.hidden && allow.getAttribute("aria-pressed") === "true",
        connected(room) {
          el("qr").hidden = false;
          el("qr").onclick = () => showQR(room);
          options.lock?.(false);
        },
        status,
        select: options.select,
        playing: options.playing,
        progress: options.progress,
        ended() {
          if (options.ended) return options.ended();
          if (session.index + 1 < tracks.length) session.select(session.index + 1, true);
          else session.pause();
        },
        exit(message) {
          dialog.close();
          el("modes").hidden = false;
          allow.setAttribute("aria-pressed", "true");
          el("qr").hidden = el("leave").hidden = el("trim").hidden = true;
          const pos = session.currentTime;
          session = null;
          options.lock?.(false);
          options.exit?.(pos);
          status(message || "");
        }
      }, options.transfer?.(!!code));
      options.lock?.(true);
      options.start?.(session);
    }

    el("broadcast").onclick = () => enter("");
    el("listen").onclick = () => {
      const code = prompt("Ingresá los 6 números de la sala")?.trim();
      if (!code) return;
      if (!/^\d{6}$/.test(code)) return status("El código debe tener 6 números.");
      enter(code);
    };
    el("leave").onclick = () => session.leave();
    el("earlier").onclick = () => { el("delay").textContent = session.adjust(-5) + " ms"; };
    el("later").onclick = () => { el("delay").textContent = session.adjust(5) + " ms"; };
    el("close").onclick = () => dialog.close();
    window.addEventListener("pagehide", () => session?.leave());

    const url = new URL(location.href);
    const invitation = url.searchParams.get("radio");
    if (/^\d{6}$/.test(invitation)) {
      url.searchParams.delete("radio");
      history.replaceState(history.state, "", url);
      title.textContent = "Escuchar la sala " + invitation;
      el("join").onclick = () => {
        dialog.close();
        enter(invitation);
      };
      dialog.showModal();
    }
    options.resize?.();
  }

  return { mount };
})();
