(async function () {
  "use strict";
  const $ = id => document.getElementById(id);
  const notice = $("notice");
  let db, player, editing = false;
  let tracks = [];
  let wakeLock;

  if (window.isSecureContext && location.protocol !== "file:" &&
      !matchMedia("(display-mode: standalone)").matches && !navigator.standalone) {
    const install = $("install");
    if (/iPhone|iPad|iPod/.test(navigator.userAgent) ||
        (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)) {
      install.hidden = false;
      install.onclick = () => alert("En Safari, tocá Compartir → Agregar a pantalla de inicio. Activá «Abrir como app web» si aparece y tocá Agregar.");
    }
    window.addEventListener("beforeinstallprompt", event => {
      event.preventDefault();
      install.hidden = false;
      install.onclick = () => {
        install.hidden = true;
        event.prompt();
      };
    });
    window.addEventListener("appinstalled", () => { install.hidden = true; });
  }

  function transaction(action, mode = "readwrite") {
    return new Promise((resolve, reject) => {
      const tx = db.transaction("lists", mode);
      const request = action(tx.objectStore("lists"));
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error);
    });
  }

  async function save(updated) {
    if (db) await transaction(store => {
      store.clear();
      return store.put(updated.map(t => t.file), "Mi música");
    });
    tracks = updated;
  }

  function track(file) {
    return { file, t: file.name.replace(/\.mp3$/i, ""), a: "" };
  }

  function render() {
    const list = $("trackList");
    list.replaceChildren();
    tracks.forEach((tr, index) => {
      const row = document.createElement("div");
      row.className = "row";
      row.innerHTML = '<div class="track" role="button" tabindex="0" data-i="' + index + '">' +
        '<div class="track-number">' + (index + 1) + '</div><div class="track-info">' +
        '<div class="track-title"></div><div class="track-meta">MP3 · ' +
        (tr.file.size / 1048576).toFixed(1) + ' MB</div></div></div>';
      row.querySelector(".track-title").textContent = tr.t;
      if (editing) {
        for (const [symbol, label, step] of [["↑", "Subir", -1], ["↓", "Bajar", 1], ["×", "Quitar", 0]]) {
          const button = document.createElement("button");
          button.textContent = symbol;
          button.setAttribute("aria-label", label + " " + tr.t);
          button.disabled = !tracks[index + step];
          button.onclick = () => change(async () => {
            const updated = tracks.slice();
            updated.splice(index, 1);
            if (step) updated.splice(index + step, 0, tr);
            await save(updated);
          });
          row.append(button);
        }
      }
      list.append(row);
    });
    $("empty").hidden = !!tracks.length;
    if (!tracks.length) editing = false;
    $("edit").hidden = !tracks.length;
    $("edit").textContent = editing ? "Listo" : "Editar";
    if (player) player.refresh(tracks);
  }

  async function change(action) {
    if (db) notice.textContent = "";
    document.querySelector("main").inert = true;
    $("radio").inert = true;
    try {
      await action();
      render();
    } catch {
      notice.textContent = "No se pudo guardar la lista. Revisá el espacio disponible.";
    } finally {
      document.querySelector("main").inert = false;
      $("radio").inert = false;
    }
  }

  try {
    db = await new Promise((resolve, reject) => {
      const request = indexedDB.open("radio-mp3", 1);
      request.onupgradeneeded = () => request.result.createObjectStore("lists");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    // Conservar también los temas de las listas creadas con la versión anterior.
    const lists = await transaction(store => store.getAll(), "readonly");
    tracks = lists.flat().map(track);
  } catch {
    db = null;
    notice.textContent = "Sin almacenamiento disponible. La música durará hasta cerrar la página.";
  }

  $("edit").onclick = () => { editing = !editing; render(); };
  $("add").onclick = () => $("files").click();
  $("files").onchange = () => change(async () => {
    const files = Array.from($("files").files);
    $("files").value = "";
    const valid = files.filter(f => /\.mp3$/i.test(f.name) && f.size);
    if (valid.length !== files.length) notice.textContent = "Se omitieron los archivos vacíos o sin extensión .mp3.";
    if (valid.length) await save(tracks.concat(valid.map(track)));
  });

  async function keepAwake() {
    if (!document.body.classList.contains("on-air") || document.hidden || !navigator.wakeLock || (wakeLock && !wakeLock.released)) return;
    try {
      wakeLock = await navigator.wakeLock.request("screen");
      if (!document.body.classList.contains("on-air")) wakeLock.release();
    } catch {}
  }
  document.addEventListener("visibilitychange", keepAwake);

  let objectURL, appFile;
  render();
  player = mountPlayer({
    title: "Radio", subtitle: "Tu música · En este dispositivo",
    tracks, namespace: "radio-mp3",
    scrollToRow(row) { row.scrollIntoView({ block: "nearest" }); },
    pageURL: !location.protocol.startsWith("http") || ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname)
      ? "https://lostopes.github.io/radio/" : location.pathname,
    src(tr) {
      if (objectURL) URL.revokeObjectURL(objectURL);
      objectURL = URL.createObjectURL(tr.file);
      return objectURL;
    },
    transfer: receiving => fileTransfer(tracks, receiving),
    appFile: () => appFile,
    session(active, receiving) {
      document.querySelector(".subtitle").textContent = active
        ? (receiving ? "Escuchando en vivo" : "Transmitiendo en vivo")
        : "Tu música · En este dispositivo";
      document.body.classList.toggle("on-air", active);
      document.body.classList.toggle("listening", !!receiving);
      if (active) keepAwake();
      else wakeLock?.release();
    }
  });
  if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
    navigator.serviceWorker.register("sw.js").catch(() => {
      notice.textContent = "No se pudo preparar el modo sin conexión.";
    });
  }

  // Pasar la app: CopyShare arma radio.html desde la caché o desde la copia autónoma.
  // Si falta algo el botón no aparece y el QR sigue llevando a GitHub.
  const saved = CopyShare.files ? Promise.resolve() : navigator.serviceWorker?.ready;
  saved?.then(() => CopyShare.prepare({ name: "radio.html", media: ["topes-fraunces.woff2", "tocadiscos.jpg", "icon-192.png"] }))
    .then(file => {
      appFile = file;
      $("shareApp").hidden = false;
      $("shareApp").onclick = async () => {
        if (await CopyShare.share(file, "Radio") === "download") {
          notice.textContent = "radio.html quedó en Descargas. Pasalo como cualquier archivo.";
        }
      };
    }, () => {});
})();
