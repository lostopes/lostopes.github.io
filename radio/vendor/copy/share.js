"use strict";

window.CopyShare = (() => {
  const embedded = document.getElementById("copy-files");
  const files = embedded ? JSON.parse(embedded.textContent) : null;

  async function dataURL(response) {
    const blob = await response.blob();
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  }

  async function collect(media) {
    if (files) return files;
    const base = new URL(".", location.href);
    async function read(name) {
      const url = new URL(name, base);
      const response = await caches.match(url);
      if (!response?.ok) throw Error("Falta guardar " + name);
      return response;
    }

    // Partir del HTML original, nunca del DOM con archivos o sesiones en curso.
    const html = await (await read("index.html")).text();
    const assets = { "index.html": html };
    for (const [, name] of html.matchAll(/<(?:script src|link rel="stylesheet" href)="([^"]+)"/g)) {
      assets[name] = await (await read(name)).text();
    }
    for (const name of media) assets[name] = await dataURL(await read(name));
    return assets;
  }

  function bundle(assets) {
    const json = JSON.stringify(assets).replace(/</g, "\\u003c");
    return assets["index.html"]
      .replace(/<link rel="manifest"[^>]*>/g, "")
      .replace(/<link rel="(icon|apple-touch-icon)" href="([^"]+)"[^>]*>/g,
        (_, rel, name) => assets[name] ? '<link rel="' + rel + '" href="' + assets[name] + '">' : "")
      .replace(/<link rel="stylesheet" href="([^"]+)">/g, (_, name) => {
        const css = assets[name].replace(/url\(["']?([^"')]+)["']?\)/g, (url, path) =>
          assets[path] ? 'url("' + assets[path] + '")' : url);
        return "<style>" + css + "</style>";
      })
      .replace("<body>", () => '<body><script id="copy-files" type="application/json">' + json + "</script>")
      .replace(/<script src="([^"]+)"><\/script>/g, (_, name) =>
        "<script>" + assets[name].replace(/<\/script/gi, "<\\/script") + "</script>");
  }

  async function prepare({ name, media = [] }) {
    return new File([bundle(await collect(media))], name, { type: "text/html" });
  }

  async function share(file, title) {
    const files = [file];
    if (navigator.share && navigator.canShare?.({ files })) {
      try {
        await navigator.share({ files, title });
        return "shared";
      } catch (error) {
        if (error.name === "AbortError") return "cancelled";
      }
    }
    const link = document.createElement("a");
    link.href = URL.createObjectURL(file);
    link.download = file.name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    return "download";
  }

  return { files, prepare, share };
})();
