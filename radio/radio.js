window.Mp3Radio = (function () {
  "use strict";

  // Subir solo ante cambios incompatibles en los mensajes de Radio. CopyConnection compara
  // esta versión en el saludo y avisa con onMismatch.
  const appVersion = 1;

  function send(channel, msg) {
    if (channel.readyState === "open") channel.send(JSON.stringify(msg));
  }

  // join: { code, secret } para entrar con el QR o el código, { offer } con dos QR, nada para emitir.
  function startRadio(join, tracks, namespace, ui, transfer, stun) {
    const receiving = !!join;
    const room = receiving ? join.code : String(100000 + Math.floor(Math.random() * 900000));
    let secret = join?.secret;
    const ctx = new AudioContext();
    // Sin un toque previo el navegador puede bloquear el sonido: se conecta igual y cualquier toque lo habilita.
    const unlock = () => ctx.resume();
    const gestures = ["click", "touchend", "keydown"];
    for (const type of gestures) addEventListener(type, unlock, true);
    ctx.onstatechange = () => {
      if (closed || ctx.state !== "running") return;
      if (buffer) status();
      schedule();
    };
    const listeners = new Set();
    const manuals = new Set();
    const now = () => performance.now();
    let connection, link, state, buffer, source, request, started, offset = 0, trim = 0;
    let samples = [], closed = false, ready = false, online = false;
    // Solo al entrar a una sala. Con dos QR, el emisor tarda lo que lleve escanear la respuesta.
    const timeout = join?.code && setTimeout(() => leave("No se pudo conectar. Revisá el código y la red."), 16000);

    function leave(message) {
      if (closed) return;
      closed = true;
      clearTimeout(timeout);
      clearInterval(timer);
      for (const type of gestures) removeEventListener(type, unlock, true);
      if (request) request.abort();
      if (receiving) transfer?.allow(false);
      if (connection) connection.close();
      for (const pair of manuals) pair.close();
      ctx.close();
      ui.exit(message);
    }

    function status() {
      ui.status(receiving ? (ctx.state === "running" ? "Recibiendo · " : "Tocá la pantalla para escuchar · ") + (room || "sin Internet")
        : "Oyentes " + listeners.size + (online ? "" : " · sin Internet"));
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
      if (!buffer || !state.playing || (receiving && !samples.length) || ctx.state !== "running") return;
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
      ui.linked();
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

    // El emisor sigue al aire sin señalización: los oyentes pueden entrar con dos QR.
    function begin() {
      if (ready) return;
      clearTimeout(timeout);
      ready = true;
      ui.connected(room, secret);
      command(ui.id, ui.pos, ui.active);
    }

    function mismatch(info) {
      clearTimeout(timeout);
      ui.mismatch(info);
    }

    const handlers = { appVersion, onChannel: receiving ? listen : accept, onMismatch: mismatch };
    Promise.resolve().then(() => {
      if (closed) return;
      if (join?.offer) {
        connection = CopyConnection.manual({ ...handlers, host: false, onError: error => leave(error.message) });
        return connection.receive(join.offer).then(answer => closed || ui.answer(answer));
      }
      if (!receiving) secret = CopyConnection.newSecret();
      // Identificador estable entre versiones: no cambiarlo. Las versiones se comparan en el saludo.
      connection = CopyConnection.connect({
        ...handlers, room: namespace + "-copy-" + room, secret, code: room,
        host: !receiving, multiple: true, stun,
        onReady() {
          online = true;
          begin();
        },
        onError(error) {
          if (receiving) return leave(error.message);
          online = false;
          begin();
          status();
        }
      });
    // Un TypeError indica archivos de versiones distintas en la caché del navegador.
    }).catch(error => leave(error instanceof TypeError ? "No se pudo iniciar la radio. Recargá la página." : error.message));

    return {
      receiving,
      leave,
      get online() { return online; },
      // Emisor: un intercambio de dos QR por oyente, sin servidores.
      pair(onError) {
        const pair = CopyConnection.manual({
          ...handlers, host: true, onError,
          onChannel(control, pc) {
            ui.linked();
            accept(control, pc);
          }
        });
        manuals.add(pair);
        return pair;
      },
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
    const { tracks = [], namespace = "mp3-radio", pageURL = location.href, stun = ["stun:stun.l.google.com:19302"] } = options;
    if (!tracks.length && !options.transfer) return;
    // Leer QR y conectar con dos QR solo donde se cargó el lector (la biblioteca de Radio).
    const scanner = !!window.jsQR;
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
      <button type="button" data-qr hidden title="Mostrar el QR"></button>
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
        <button type="button" data-copy hidden>Copiar código</button>
        <button type="button" data-close>Cerrar</button>
      </dialog>`;
    const el = name => container.querySelector("[data-" + name + "]");
    const dialog = container.querySelector("dialog");
    const title = dialog.querySelector("strong");
    const allow = el("allow");
    allow.hidden = !options.transfer;
    allow.onclick = () => allow.setAttribute("aria-pressed", allow.getAttribute("aria-pressed") !== "true");
    let session, camera;

    function status(text) {
      el("status").textContent = text;
      options.resize?.();
    }

    // Un solo diálogo para invitaciones, QR, escaneo y actualizaciones.
    function show(heading, content, action, onAction, code) {
      title.textContent = heading;
      el("image").replaceChildren(content);
      el("join").hidden = !action;
      el("join").textContent = action || "";
      el("join").onclick = onAction;
      el("copy").hidden = !code;
      el("copy").onclick = () => navigator.clipboard.writeText(code).catch(() => prompt("Copiá el código", code));
      if (!dialog.open) dialog.showModal();
    }

    function qr(text, label, level) {
      try {
        const canvas = document.createElement("canvas");
        canvas.setAttribute("role", "img");
        canvas.setAttribute("aria-label", label);
        CopyQR.draw(canvas, text, level);
        return canvas;
      } catch {
        return "El código no entra en un QR. Copialo al otro equipo.";
      }
    }

    function stopCamera() {
      camera?.getTracks().forEach(track => track.stop());
      camera = null;
    }
    dialog.addEventListener("close", stopCamera);

    // Lee un QR con la cámara. Sin cámara se puede pegar el código.
    async function scan(heading, found) {
      const video = document.createElement("video");
      video.muted = video.playsInline = true;
      show(heading, video, "Escribir código", () => {
        const text = prompt("Escribí los 6 números de la sala o pegá el código");
        if (text) {
          stopCamera();
          found(text);
        }
      });
      let stream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 } } });
        if (!dialog.open || !video.isConnected) return stream.getTracks().forEach(track => track.stop());
        camera = video.srcObject = stream;
        await video.play();
      } catch {
        if (video.isConnected) el("image").replaceChildren("La cámara no está disponible. Podés escribir o pegar el código.");
        return;
      }
      (function tick() {
        if (camera !== stream) return;
        const text = video.readyState >= 2 && CopyQR.readQR(video, video.videoWidth, video.videoHeight);
        if (!text) return setTimeout(tick, 180);
        stopCamera();
        found(text);
      })();
    }

    // Enlace del QR (?radio=código#secreto), código de 6 números u oferta de dos QR (#lm1o.).
    function invitation(text) {
      text = text.trim();
      if (text.includes("#lm1o.")) return { offer: text };
      if (/^\d{6}$/.test(text)) return { code: text };
      const link = text.match(/[?&]radio=(\d{6})[^#]*(?:#(.*))?$/);
      if (link) return { code: link[1], secret: /^[A-Za-z0-9+/]{43}=$/.test(link[2]) ? link[2] : undefined };
    }

    function showQR(room, secret) {
      const url = new URL(pageURL, location.href);
      url.searchParams.set("radio", room);
      url.hash = secret;
      const content = session.online ? qr(url.href, "Escaneá para recibir la sala " + room, "M")
        : scanner ? "Sin Internet: sumá cada oyente con dos QR." : "Sin Internet no se pueden sumar oyentes.";
      show("Sala " + room, content, scanner ? "Conectar sin Internet" : "", pairListener);
    }

    async function pairListener() {
      let pair;
      const failed = error => {
        pair?.close();
        show("No se pudo conectar", error.message);
      };
      try {
        pair = session.pair(failed);
        const offer = await pair.offer();
        show("1 de 2 · Escaneá este QR", qr(offer, "Código para el oyente"), "Escanear respuesta", () => {
          scan("2 de 2 · Escaneá la respuesta", answer => {
            show("Conectando…", "");
            pair.receive(answer).catch(failed);
          });
        }, offer);
      } catch (error) {
        failed(error);
      }
    }

    // Otra versión de Radio: con permiso de ambos, la copia más nueva pasa radio.html por el mismo canal.
    // Nunca se abre ni reemplaza nada solo.
    function mismatch({ newer, dc, pc }) {
      const heading = "Otra versión de Radio";
      const file = newer && options.appFile?.();
      if (!window.CopyTransfer || (newer && !file)) {
        dc.close();
        return show(heading, "El otro equipo usa una versión distinta. Actualizá la página o pasá una copia reciente de Radio.");
      }
      if (newer) {
        return show(heading, "El otro equipo usa una versión anterior. ¿Le pasás tu copia de Radio?", "Enviar radio.html", () => {
          show("Enviando radio.html…", "");
          CopyTransfer.bind(dc, {
            file, maxMessageSize: pc.sctp?.maxMessageSize,
            onDone: () => show("radio.html enviado", "Al abrirlo, el otro equipo puede entrar de nuevo."),
            onError: () => show("No se pudo enviar radio.html", "")
          });
        });
      }
      show(heading, "Tu versión es anterior. El otro equipo puede pasarte radio.html.");
      CopyTransfer.bind(dc, {
        onOffer({ name, size }, accept) {
          if (name !== "radio.html") return dc.close();
          show("Recibir radio.html", Math.round(size / 1024) + " KB. Abrilo solo si confiás en quien lo envía.", "Recibir", () => {
            const parts = [];
            show("Recibiendo radio.html…", "");
            accept({
              write(bytes) { parts.push(bytes); },
              close() {
                const file = new File(parts, name, { type: "text/html" });
                show("radio.html recibido", "", "Guardar radio.html", () => CopyShare.share(file, "Radio"));
              }
            });
          });
        },
        onError() {}
      });
    }

    function enter(join) {
      if (session) return;
      const initial = options.beforeStart?.(join) || {};
      el("modes").hidden = true;
      el("leave").hidden = false;
      el("trim").hidden = !join;
      el("delay").textContent = "0 ms";
      status("Conectando…");
      session = startRadio(join, tracks, namespace, {
        id: initial.id ?? 0, pos: initial.pos ?? 0, active: initial.active ?? true,
        downloadsAllowed: !allow.hidden && allow.getAttribute("aria-pressed") === "true",
        connected(room, secret) {
          el("qr").textContent = "Sala " + room;
          el("qr").hidden = false;
          el("qr").onclick = () => showQR(room, secret);
          options.lock?.(false);
          showQR(room, secret);
        },
        answer(code) {
          show("2 de 2 · Mostrá este QR al emisor", qr(code, "Respuesta para el emisor"), "", null, code);
        },
        linked() { dialog.close(); },
        mismatch,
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
      }, options.transfer?.(!!join), stun);
      options.lock?.(true);
      options.start?.(session);
    }

    function use(text) {
      const join = invitation(text);
      if (!join) return el("image").replaceChildren("Ese código no es de una sala de Radio.");
      dialog.close();
      enter(join);
    }

    el("broadcast").onclick = () => enter();
    el("listen").onclick = () => {
      if (scanner) return scan("Escaneá el QR del emisor", use);
      const code = prompt("Ingresá los 6 números de la sala")?.trim();
      if (!code) return;
      if (!/^\d{6}$/.test(code)) return status("El código debe tener 6 números.");
      enter({ code });
    };
    el("leave").onclick = () => session.leave();
    el("earlier").onclick = () => { el("delay").textContent = session.adjust(-5) + " ms"; };
    el("later").onclick = () => { el("delay").textContent = session.adjust(5) + " ms"; };
    el("close").onclick = () => dialog.close();
    window.addEventListener("pagehide", () => session?.leave());

    // Invitación al abrir la página desde un QR: enlace de sala u oferta de dos QR.
    const join = invitation(location.href);
    if (join) {
      const url = new URL(location.href);
      url.searchParams.delete("radio");
      url.hash = "";
      history.replaceState(history.state, "", url);
      // Después de que la página termine de montar el reproductor.
      setTimeout(() => enter(join));
    }
    options.resize?.();
  }

  return { mount };
})();
