const playerAssets = new URL(".", document.currentScript.src || location.href);
// En el radio.html autónomo (CopyShare) las imágenes viajan dentro del propio archivo.
const playerAsset = name => window.CopyShare?.files?.[name] || playerAssets + name;

function mountPlayer(options) {
  "use strict";
  document.body.insertAdjacentHTML("afterbegin", `
    <video class="ambient-video" id="ambientVideo" muted loop playsinline preload="auto" poster="${playerAsset("tocadiscos.jpg")}" aria-hidden="true" tabindex="-1">
      <source src="${playerAsset("tocadiscos.mp4")}" type="video/mp4">
    </video>
    <header id="header">
      <div class="header-content">
        <div class="logo"></div>
        <div class="subtitle"></div>
        <div class="now-title" id="nowTitle">Tocá ▶ o un tema</div>
        <div class="progress" id="progress">
          <span class="progress-time" id="progressTime" aria-hidden="true">0:00 / 0:00</span>
          <input type="range" class="progress-bar" id="progressBar" min="0" max="1000" step="1" value="0" aria-label="Posición de la canción" disabled>
        </div>
        <div class="controls">
          <button type="button" class="control-btn" id="prevBtn" aria-label="Anterior">
            <svg viewBox="0 0 24 24"><path d="M6 5h2v14H6zM20 5v14L9 12z"/></svg>
          </button>
          <button type="button" class="control-btn play-pause-btn" id="playPauseBtn" aria-label="Reproducir / pausar">
            <svg class="icon-play" viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>
            <svg class="icon-pause" viewBox="0 0 24 24"><path d="M6 5h4v14H6zM14 5h4v14h-4z"/></svg>
          </button>
          <button type="button" class="control-btn" id="nextBtn" aria-label="Siguiente">
            <svg viewBox="0 0 24 24"><path d="M16 5h2v14h-2zM4 5v14l11-7z"/></svg>
          </button>
        </div>
        <div class="radio" id="radio"></div>
      </div>
    </header>

    <audio id="globalAudio" preload="metadata"></audio>
  `);
  document.querySelector(".logo").textContent = options.title;
  document.querySelector(".subtitle").innerHTML = options.subtitle;
  var album = document.title;
  var tracks = options.tracks;
  var rowEls = document.querySelectorAll("#trackList [data-i]");
  var inPlaylist = options.inPlaylist || function () { return true; };
  var current = -1;
  var initialSelection = true;
  var scrubbing = false;
  var playbackRequested = false;
  var loadFailures = 0;

  var $ = function (id) { return document.getElementById(id); };
  var header = $("header");
  var list = $("trackList");
  var nowTitle = $("nowTitle");
  var playPauseBtn = $("playPauseBtn");
  var progressBar = $("progressBar");
  var progressTime = $("progressTime");
  var localAudio = $("globalAudio");
  var audio = localAudio;
  var savedPosition;
  var ambientVideo = $("ambientVideo");

  function fitHeader() {
    document.body.style.paddingTop = header.offsetHeight + "px";
    document.documentElement.style.setProperty("--header-height", header.offsetHeight + "px");
  }

  function safePlay() {
    initialSelection = false;
    playbackRequested = true;
    var p = audio.play();
    if (p && typeof p.then === "function") p.then(null, function () {});
  }

  function pausePlayback() {
    playbackRequested = false;
    audio.pause();
  }

  function formatTime(seconds) {
    return Math.floor(seconds / 60) + ":" + ("0" + Math.floor(seconds % 60)).slice(-2);
  }

  function updateProgress() {
    var ready = isFinite(audio.duration) && audio.duration > 0;
    progressBar.disabled = !ready || !!audio.receiving;
    if (!scrubbing) progressBar.value = ready ? Math.min(audio.currentTime / audio.duration, 1) * 1000 : 0;
    progressBar.style.setProperty("--position", (progressBar.value / 10) + "%");
    var currentTime = formatTime(ready ? (scrubbing ? progressBar.value / 1000 * audio.duration : audio.currentTime) : 0);
    var totalTime = formatTime(ready ? audio.duration : 0);
    progressTime.textContent = currentTime + " / " + totalTime;
    progressBar.setAttribute("aria-valuetext", ready
      ? currentTime + " de " + totalTime
      : "Sin canción cargada");
  }

  function endSeek() {
    if (scrubbing && audio !== localAudio) audio.currentTime = progressBar.value / 1000 * audio.duration;
    scrubbing = false;
    updateProgress();
  }

  function updateMediaSession(tr) {
    if (!("mediaSession" in navigator) || typeof MediaMetadata === "undefined") return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({ title: tr.t, artist: tr.a, album: album });
    } catch (e) {}
  }

  function setPlaybackState(state) {
    if (!("mediaSession" in navigator)) return;
    try { navigator.mediaSession.playbackState = state; } catch (e) {}
  }

  // barra de progreso en pantalla bloqueada, notificación y auto
  function updatePosition() {
    if (!("mediaSession" in navigator) || !navigator.mediaSession.setPositionState) return;
    if (!isFinite(audio.duration) || audio.duration <= 0) return;
    try {
      navigator.mediaSession.setPositionState({
        duration: audio.duration,
        playbackRate: audio.playbackRate || 1,
        position: Math.min(audio.currentTime, audio.duration)
      });
    } catch (e) {}
  }

  function scrollToRow(el) {
    if (options.scrollToRow) return options.scrollToRow(el);
    var r = el.getBoundingClientRect();
    var act = el.closest("section")?.querySelector(".act");
    var top = header.offsetHeight + (act ? act.offsetHeight : 0) + 12;
    if (r.top < top || r.bottom > window.innerHeight - 12) {
      var y = (window.pageYOffset || document.documentElement.scrollTop) + r.top - top;
      window.scrollTo(0, y);
    }
  }

  function playTrack(index, scroll, autoplay) {
    if (!tracks[index]) return;
    if (audio !== localAudio) return audio.select(index, autoplay !== false);
    playbackRequested = autoplay !== false;
    localAudio.src = options.src(tracks[index]);
    if (playbackRequested) safePlay();
    else setPlaybackState("paused");
    showTrack(index, scroll);
  }

  function showTrack(index, scroll) {
    if (current >= 0) rowEls[current].className = rowEls[current].className.replace(" playing", "");
    current = index;
    var tr = tracks[index];
    var row = rowEls[index];
    row.className += " playing";

    nowTitle.textContent = tr.e ? tr.e + " " + tr.t : tr.t;
    document.title = nowTitle.textContent + " - " + options.title;
    scrubbing = false;
    progressBar.value = 0;
    progressBar.disabled = true;
    progressBar.style.setProperty("--position", "0%");
    progressTime.textContent = "0:00 / 0:00";
    progressBar.setAttribute("aria-valuetext", "Cargando canción");
    updateMediaSession(tr);
    if (options.trackId) {
      var url = new URL(window.location.href);
      url.searchParams.set("tema", options.trackId(tr));
      window.history.replaceState(null, "", url.href);
    }
    if (scroll) scrollToRow(row);
  }

  function togglePlayPause() {
    if (current < 0) playNext();
    else if (audio.paused) safePlay();
    else pausePlayback();
  }

  function selectInitialTrack() {
    for (var i = 0; i < tracks.length; i++) {
      if (inPlaylist(tracks[i])) {
        playTrack(i, false, false);
        return;
      }
    }
  }

  function playAutoNext() {
    for (var index = current + 1; index < tracks.length; index++) {
      if (inPlaylist(tracks[index])) {
        playTrack(index, true);
        return;
      }
    }
    pausePlayback();
  }

  function playNext() { if (tracks.length) playTrack((current + 1) % tracks.length, true); }
  function playPrev() {
    // como en cualquier reproductor: si ya avanzó, vuelve al inicio del tema
    if (current >= 0 && audio.currentTime > 3) { audio.currentTime = 0; return; }
    playTrack((Math.max(current, 0) - 1 + tracks.length) % tracks.length, true);
  }

  function rowFromEvent(e) {
    var el = e.target || e.srcElement;
    while (el && el !== list) {
      if (el.getAttribute && el.getAttribute("data-i") !== null) return el;
      el = el.parentNode;
    }
    return null;
  }

  function sparkle(row, e) {
    if (e.clientX === undefined || (e.clientX === 0 && e.clientY === 0)) return;
    var r = row.getBoundingClientRect();
    var star = document.createElement("span");
    star.className = "sparkle";
    star.textContent = "✨";
    star.style.left = (e.clientX - r.left - 8) + "px";
    star.style.top = (e.clientY - r.top - 10) + "px";
    row.appendChild(star);
    setTimeout(function () { if (star.parentNode) star.parentNode.removeChild(star); }, 650);
  }

  fitHeader();
  window.addEventListener("resize", fitHeader);
  window.addEventListener("load", fitHeader); // por si la fuente cambia la altura

  header.addEventListener("click", function (e) {
    if (current < 0 || e.target.closest("a, button, input, label, dialog")) return;
    scrollToRow(rowEls[current]);
  });

  list.addEventListener("click", function (e) {
    var row = rowFromEvent(e);
    if (!row) return;
    playTrack(+row.getAttribute("data-i"), false);
    sparkle(row, e);
  });
  list.addEventListener("keydown", function (e) {
    if (e.keyCode !== 13 && e.keyCode !== 32) return;
    var row = rowFromEvent(e);
    if (!row) return;
    e.preventDefault();
    playTrack(+row.getAttribute("data-i"), false);
  });

  $("prevBtn").addEventListener("click", playPrev);
  $("nextBtn").addEventListener("click", playNext);
  playPauseBtn.addEventListener("click", togglePlayPause);

  function showPlayback(playing) {
    playPauseBtn.classList.toggle("is-playing", playing);
    setPlaybackState(playing ? "playing" : "paused");
    if (!playing) showList();
    else if (hideAfterPlay) {
      hideAfterPlay = false;
      clearTimeout(calmTimer);
      calmTimer = setTimeout(function () { document.body.classList.add("calm"); }, 3000);
    }
    if (!playing) return ambientVideo.pause();
    var p = ambientVideo.play();
    if (p && typeof p.then === "function") p.then(null, function () {});
  }

  // La lista se esconde 3 s después de tocar ▶. Un toque fuera del reproductor la vuelve
  // a mostrar, sin elegir tema, y queda visible hasta el próximo ▶.
  var calmTimer;
  var hideAfterPlay = false;
  playPauseBtn.addEventListener("click", function () { hideAfterPlay = true; });
  function showList() {
    hideAfterPlay = false;
    clearTimeout(calmTimer);
    document.body.classList.remove("calm");
  }
  document.addEventListener("click", function (e) {
    if (header.contains(e.target)) return;
    if (document.body.classList.contains("calm")) {
      e.stopPropagation();
      e.preventDefault();
    }
    showList();
  }, true);

  localAudio.addEventListener("play", function () { if (audio === localAudio) showPlayback(true); });
  localAudio.addEventListener("pause", function () { if (audio === localAudio) showPlayback(false); });
  localAudio.addEventListener("playing", function () { loadFailures = 0; });
  localAudio.addEventListener("seeked", updatePosition);
  localAudio.addEventListener("ended", function () { if (audio === localAudio) playAutoNext(); });
  localAudio.addEventListener("error", function () {
    if (audio !== localAudio || current < 0 || !audio.getAttribute("src")) return;
    if (playbackRequested && inPlaylist(tracks[current])) loadFailures++;
    if (playbackRequested && loadFailures < tracks.filter(inPlaylist).length) {
      playAutoNext();
      return;
    }
    pausePlayback();
    nowTitle.textContent = "⚠️ No se pudo cargar " + tracks[current].t;
  });
  localAudio.addEventListener("loadedmetadata", updatePosition);
  localAudio.addEventListener("loadedmetadata", updateProgress);

  localAudio.addEventListener("timeupdate", updateProgress);

  progressBar.addEventListener("input", function () {
    if (!isFinite(audio.duration) || audio.duration <= 0) return;
    scrubbing = true;
    if (audio === localAudio) audio.currentTime = progressBar.value / 1000 * audio.duration;
    updateProgress();
  });
  progressBar.addEventListener("change", endSeek);
  progressBar.addEventListener("blur", endSeek);
  progressBar.addEventListener("pointercancel", endSeek);

  if ("mediaSession" in navigator) {
    var handlers = {
      play: function () { if (current < 0) playNext(); else safePlay(); },
      pause: pausePlayback,
      previoustrack: playPrev,
      nexttrack: playNext,
      seekto: function (d) {
        if (!audio.duration || !d || !isFinite(d.seekTime)) return;
        audio.currentTime = Math.max(0, Math.min(d.seekTime, audio.duration));
        updatePosition();
      }
      // sin seekforward/seekbackward a propósito: en iPhone reemplazan
      // los botones de tema anterior/siguiente por "±10 segundos"
    };
    for (var action in handlers) {
      try { navigator.mediaSession.setActionHandler(action, handlers[action]); } catch (e) {}
    }
  }

  var sharedTrack = new URL(window.location.href).searchParams.get("tema");
  for (var i = 0; i < tracks.length; i++) {
    if (options.trackId && options.trackId(tracks[i]) === sharedTrack) {
      initialSelection = false;
      playTrack(i, true, false);
      break;
    }
  }
  if (current < 0) selectInitialTrack();

  function lock(locked) {
    list.inert = locked;
    if (!tracks.length && !locked) nowTitle.textContent = "Elegí un MP3 o una sala";
    $("prevBtn").disabled = playPauseBtn.disabled = $("nextBtn").disabled = locked || !tracks.length;
    var broadcast = $("radio").querySelector("[data-broadcast]");
    if (broadcast) broadcast.disabled = !tracks.length;
    if (options.lock) options.lock(locked);
  }

  if (window.Mp3Radio) {
    Mp3Radio.mount($("radio"), {
      namespace: options.namespace,
      pageURL: options.pageURL,
      tracks: options.radioTracks,
      transfer: options.transfer,
      appFile: options.appFile,
      beforeStart: function (code) {
        var initial = { id: current, pos: localAudio.ended ? 0 : localAudio.currentTime, active: !localAudio.paused };
        savedPosition = initial.pos;
        if (options.session) options.session(true, !!code);
        pausePlayback();
        showPlayback(false);
        initialSelection = false;
        return initial;
      },
      start: function (session) { audio = session; },
      lock: lock,
      select: function (id) {
        if (audio.receiving && options.transfer) return;
        if (id !== current) showTrack(id, true);
      },
      playing: showPlayback, progress: updateProgress, ended: playAutoNext, resize: fitHeader,
      exit: function (position) {
        var receiver = audio.receiving;
        audio = localAudio;
        showPlayback(false);
        if (options.session) options.session(false);
        if (current >= 0) {
          playTrack(current, false, false);
          audio.currentTime = receiver && options.transfer ? savedPosition : position;
        } else updateProgress();
      }
    });
  }
  lock(false);
  return {
    filterChanged: function () {
      loadFailures = 0;
      if (initialSelection) selectInitialTrack();
    },
    refresh: function (updated) {
      var previous = tracks[current];
      loadFailures = 0;
      tracks = updated;
      rowEls = list.querySelectorAll("[data-i]");
      current = tracks.indexOf(previous);
      if (current >= 0) rowEls[current].classList.add("playing");
      else {
        pausePlayback();
        localAudio.removeAttribute("src");
        localAudio.load();
        nowTitle.textContent = "Tocá ▶ o un tema";
        document.title = album;
        updateProgress();
        selectInitialTrack();
      }
      lock(false);
    }
  };
}
