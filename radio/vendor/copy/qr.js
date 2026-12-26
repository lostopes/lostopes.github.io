"use strict";

window.CopyQR = (() => {
  function draw(canvas, code, level = "L") {
    const qr = qrcode(0, level);
    qr.addData(code);
    qr.make();
    const n = qr.getModuleCount();
    const scale = Math.max(2, Math.floor(Math.min(340, innerWidth - 84) / (n + 8)));
    canvas.width = canvas.height = (n + 8) * scale;
    canvas.style.maxWidth = canvas.width + "px";
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = "black";
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      if (qr.isDark(y, x)) ctx.fillRect((x + 4) * scale, (y + 4) * scale, scale, scale);
    }
  }

  const frame = document.createElement("canvas");
  const context = frame.getContext("2d", { willReadFrequently: true });
  function readQR(source, width, height) {
    const scale = Math.min(1, 1280 / Math.max(width, height));
    frame.width = width * scale;
    frame.height = height * scale;
    context.drawImage(source, 0, 0, frame.width, frame.height);
    const data = context.getImageData(0, 0, frame.width, frame.height);
    return jsQR(data.data, data.width, data.height, { inversionAttempts: "dontInvert" })?.data;
  }

  return { draw, readQR };
})();
