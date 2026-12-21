/* Snipreel — code shared by the two modes: Cut (app.js) and Edit (editor.js).
 * Plain <script>, no modules, so the app also works from file://. Everything lives in the global `Snip`. */
window.Snip = (() => {
  "use strict";

  const MB = window.Mediabunny;
  const $ = (id) => document.getElementById(id);

  // ---------- small helpers ----------

  const pad = (n, len = 2) => String(n).padStart(len, "0");
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const uid = () => Math.random().toString(36).slice(2, 10);
  const escapeHtml = (s) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const icon = (name) => `<svg class="ic"><use href="#i-${name}"/></svg>`;
  const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
  const stripExt = (name) => name.replace(/\.[^.]+$/, "");
  const anyDialogOpen = () => !!document.querySelector("dialog[open]");

  function formatTime(s, tenths = true) {
    if (!isFinite(s) || s < 0) s = 0;
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = Math.floor(s % 60);
    let out = (h ? `${h}:${pad(m)}` : pad(m)) + `:${pad(sec)}`;
    if (tenths) out += "." + Math.floor((s % 1) * 10);
    return out;
  }

  // Short duration label: 9.5 -> "9.5 s", 75 -> "1:15", 3725 -> "1:02:05"
  function formatLength(s) {
    return s < 60 ? `${s.toFixed(1).replace(/\.0$/, "")} s` : formatTime(s, false).replace(/^0(\d:)/, "$1");
  }

  // Accepts "75", "75.5", "1:15", "1:15.5", "0:01:15.5".
  function parseTime(str) {
    const parts = String(str).trim().replace(",", ".").split(":");
    if (parts.length > 3 || parts.some((p) => p === "" || isNaN(Number(p)))) return NaN;
    return parts.reduce((acc, p) => acc * 60 + Number(p), 0);
  }

  // Compact time for file names: 90 -> "01m30s", 3725 -> "1h02m05s". With ms: "01m30s250".
  function fileTime(s, ms = false) {
    const total = ms ? Math.round(s * 1000) : Math.floor(s) * 1000;
    const sec = Math.floor(total / 1000), h = Math.floor(sec / 3600);
    return (h ? `${h}h` : "") + `${pad(Math.floor((sec % 3600) / 60))}m${pad(sec % 60)}s` + (ms ? pad(total % 1000, 3) : "");
  }

  function safeFileName(name) {
    return name.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "-").replace(/\s+/g, " ").trim().slice(0, 120) || "clip";
  }

  let toastTimer;
  function toast(msg, isError = false) {
    const el = $("toast");
    el.textContent = msg;
    el.classList.toggle("error", isError);
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (el.hidden = true), isError ? 7000 : 2800);
  }

  // ---------- modes ----------

  const modes = {};   // name -> { enter, leave }, filled in by app.js and editor.js
  let mode = "cut";

  function setMode(next) {
    if (next !== mode) modes[mode]?.leave();
    mode = next;
    document.body.dataset.mode = next;
    for (const b of document.querySelectorAll("[data-mode-tab]")) {
      b.classList.toggle("on", b.dataset.modeTab === next);
      b.setAttribute("aria-pressed", String(b.dataset.modeTab === next));
    }
    modes[next]?.enter();
  }

  // ---------- output formats ----------

  const FORMATS = { original: null, "9:16": [9, 16], "4:5": [4, 5], "1:1": [1, 1], "16:9": [16, 9] };
  const QUALITIES = { "very-high": "QUALITY_VERY_HIGH", high: "QUALITY_HIGH", medium: "QUALITY_MEDIUM", low: "QUALITY_LOW" };
  const even = (n) => Math.max(2, Math.round(n / 2) * 2);   // H.264 needs even sizes

  /** Pixel size of the output. `short` is the shorter side; by default the source's, up to 1080. */
  function outputSize(format, srcW, srcH, short = Math.min(1080, srcW, srcH)) {
    const f = FORMATS[format];
    if (!f) return [even(srcW), even(srcH)];
    const r = f[0] / f[1];
    return r >= 1 ? [even(short * r), even(short)] : [even(short), even(short / r)];
  }

  // ---------- drawing (the same code draws previews, exported videos and images) ----------

  const makeCanvas = (w, h) => Object.assign(document.createElement("canvas"), { width: w, height: h });

  /** A "source" is anything with a size that can draw itself: { w, h, draw(ctx, x, y, w, h) }. */
  const elementSource = (el, w, h) => ({ w, h, draw: (ctx, ...box) => ctx.drawImage(el, ...box) });

  // Blur by shrinking and enlarging. Unlike ctx.filter, this works in every browser.
  const blurA = makeCanvas(1, 1), blurB = makeCanvas(1, 1);
  function drawBlurred(ctx, src, W, H) {
    const resize = (c, div) => {
      const w = Math.max(2, Math.round(W / div)), h = Math.max(2, Math.round(H / div));
      if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
      const x = c.getContext("2d");
      x.imageSmoothingQuality = "high";
      return x;
    };
    // Relative to a 1080 px frame, so that the small preview and the export look alike.
    const unit = Math.min(W, H) / 1080;
    const a = resize(blurA, 16 * unit), b = resize(blurB, 64 * unit);
    const k = Math.max(blurA.width / src.w, blurA.height / src.h);
    a.fillRect(0, 0, blurA.width, blurA.height);
    src.draw(a, (blurA.width - src.w * k) / 2, (blurA.height - src.h * k) / 2, src.w * k, src.h * k);
    b.drawImage(blurA, 0, 0, blurB.width, blurB.height);
    a.drawImage(blurB, 0, 0, blurA.width, blurA.height);
    ctx.drawImage(blurA, 0, 0, W, H);
    ctx.fillStyle = "rgba(0,0,0,.28)";
    ctx.fillRect(0, 0, W, H);
  }

  /** Where a source lands in a W×H frame. x and y (0–1) work like CSS object-position. */
  function placeLayer(src, W, H, { fit = "cover", x = 0.5, y = 0.5, scale = 1 }) {
    const k = (fit === "cover" ? Math.max(W / src.w, H / src.h) : Math.min(W / src.w, H / src.h)) * scale;
    const w = src.w * k, h = src.h * k;
    return { x: (W - w) * x, y: (H - h) * y, w, h };
  }

  function drawLayer(ctx, src, W, H, opts) {
    ctx.save();
    ctx.globalAlpha = opts.opacity ?? 1;
    ctx.imageSmoothingQuality = "high";
    if (opts.fit === "blur") drawBlurred(ctx, src, W, H);
    const b = placeLayer(src, W, H, opts);
    src.draw(ctx, b.x, b.y, b.w, b.h);
    ctx.restore();
  }

  function clearFrame(ctx, W, H) {
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, W, H);
  }

  /** Moves a layer by a drag of (dx, dy) pixels in a W×H frame. Returns the new { x, y }. */
  function panLayer(src, W, H, opts, dx, dy) {
    const b = placeLayer(src, W, H, opts);
    const move = (pos, d, room) => (Math.abs(room) < 1 ? pos : clamp(pos + d / room, 0, 1));
    return { x: move(opts.x ?? 0.5, dx, W - b.w), y: move(opts.y ?? 0.5, dy, H - b.h) };
  }

  // ---------- preview with an optional device around it (never exported) ----------

  /** Sizes `device` and `screen` inside `wrap` for a video of the given aspect ratio. */
  function layoutPreview(wrap, device, screen, kind, aspect) {
    const availW = wrap.clientWidth - 24, availH = wrap.clientHeight - 44;
    if (availW <= 0 || availH <= 0 || !(aspect > 0)) return;
    device.className = `device ${kind}${kind === "phone" && aspect > 1 ? " landscape" : ""}`;
    // Everything is a fraction of the screen's shorter side: bezel on each side, plus the laptop's base.
    const ratio = kind === "phone" ? (aspect > 1 ? 19.5 / 9 : 9 / 19.5) : kind === "laptop" ? 16 / 10 : aspect;
    const bezel = kind === "phone" ? 0.04 : kind === "laptop" ? 0.03 : 0;
    const base = kind === "laptop" ? 0.09 : 0, side = kind === "laptop" ? 0.12 : 0;
    const unitW = Math.max(ratio, 1), unitH = Math.max(1 / ratio, 1);   // screen size when its short side is 1
    const k = Math.min(availW / (unitW + 2 * bezel + 2 * side), availH / (unitH + 2 * bezel + base));
    screen.style.width = `${unitW * k}px`;
    screen.style.height = `${unitH * k}px`;
    device.style.padding = `${bezel * k}px`;
    device.style.marginBottom = `${base * k}px`;
    device.style.borderRadius = kind === "phone" ? `${0.14 * k}px` : kind === "laptop" ? `${0.05 * k}px ${0.05 * k}px 0 0` : "";
    screen.style.borderRadius = kind === "phone" ? `${0.105 * k}px` : kind === "laptop" ? `${0.02 * k}px` : "";
  }

  /** Converts a pointer event to coordinates in a canvas shown with object-fit: contain. */
  function canvasPoint(canvas, e) {
    const r = canvas.getBoundingClientRect();
    const k = Math.min(r.width / canvas.width, r.height / canvas.height);
    return {
      x: (e.clientX - r.left - (r.width - canvas.width * k) / 2) / k,
      y: (e.clientY - r.top - (r.height - canvas.height * k) / 2) / k,
    };
  }

  /** Gives the preview canvas as many pixels as it shows on screen, never more than the output has. */
  function sizeCanvas(canvas, box, [outW, outH]) {
    const k = Math.min(1, (Math.min(box.clientWidth / outW, box.clientHeight / outH) || 1) * (window.devicePixelRatio || 1));
    const w = Math.max(2, Math.round(outW * k)), h = Math.max(2, Math.round(outH * k));
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  }

  // ---------- saving files ----------

  function download(data, name) {
    const url = URL.createObjectURL(data instanceof Blob ? data : new Blob([data]));
    const a = Object.assign(document.createElement("a"), { href: url, download: name });
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }

  /** Asks for a folder on Chrome and Edge. null: not available here. undefined: the user cancelled. */
  async function pickFolder() {
    if (!window.showDirectoryPicker) return null;
    try {
      return await window.showDirectoryPicker({ id: "snipreel", mode: "readwrite" });
    } catch (err) {
      return err.name === "AbortError" ? undefined : null;
    }
  }

  const IMAGE_TYPES = { png: "image/png", jpg: "image/jpeg" };
  function canvasBlob(canvas, type) {
    return new Promise((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("The image could not be created."))), IMAGE_TYPES[type], 0.92));
  }

  const CRC = Uint32Array.from({ length: 256 }, (_, n) => {
    for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
    return n >>> 0;
  });

  /** Packs [{ name, blob }] into a .zip without compression: images are already compressed. */
  async function zip(files) {
    const parts = [], central = [];
    let offset = 0, centralSize = 0;
    for (const { name, blob } of files) {
      const data = new Uint8Array(await blob.arrayBuffer()), nameBytes = new TextEncoder().encode(name);
      let crc = 0xffffffff;
      for (const byte of data) crc = CRC[(crc ^ byte) & 255] ^ (crc >>> 8);
      crc = (crc ^ 0xffffffff) >>> 0;
      // Fields shared by the local and the central header, from "version needed" to "extra length".
      const common = new DataView(new ArrayBuffer(26));
      [[0, 20], [2, 0x0800], [4, 0], [6, 0], [8, 0x21]].forEach(([at, v]) => common.setUint16(at, v, true));
      common.setUint32(10, crc, true);
      common.setUint32(14, data.length, true);
      common.setUint32(18, data.length, true);
      common.setUint16(22, nameBytes.length, true);
      parts.push(new Uint8Array([0x50, 0x4b, 3, 4]), common, nameBytes, blob);
      const tail = new DataView(new ArrayBuffer(14));
      tail.setUint32(10, offset, true);
      central.push(new Uint8Array([0x50, 0x4b, 1, 2, 20, 0]), common, tail, nameBytes);
      offset += 30 + nameBytes.length + data.length;
      centralSize += 46 + nameBytes.length;
    }
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, files.length, true);
    end.setUint16(10, files.length, true);
    end.setUint32(12, centralSize, true);
    end.setUint32(16, offset, true);
    return new Blob([...parts, ...central, end], { type: "application/zip" });
  }

  // ---------- progress dialog ----------

  let job = null;   // the running export: { cancelled, onCancel }

  function startJob() {
    job = { cancelled: false, onCancel: null, step: (title, step) => {
      $("ov-title").textContent = title;
      $("ov-step").textContent = step;
      job?.progress(0);
    }, progress: (p) => {
      const pct = Math.round(clamp(p, 0, 1) * 100);
      $("ov-bar").style.width = `${pct}%`;
      $("ov-pct").textContent = `${pct}%`;
    }, end: () => { job = null; $("dlg-progress").close(); } };
    $("dlg-progress").showModal();
    return job;
  }

  function cancelJob() {
    if (!job) return;
    job.cancelled = true;
    job.onCancel?.();
  }
  $("btn-cancel").addEventListener("click", cancelJob);
  $("dlg-progress").addEventListener("cancel", (e) => { e.preventDefault(); cancelJob(); }); // Esc

  // ---------- reading media ----------

  const openInput = (file) => new MB.Input({ formats: MB.ALL_FORMATS, source: new MB.BlobSource(file) });

  /** Exact frames of a video file, in order: yields { source, time } for each requested time. */
  async function* framesAt(file, times) {
    const input = openInput(file);
    try {
      const track = await input.getPrimaryVideoTrack();
      if (!track || !(await track.canDecode())) throw new Error("This browser cannot decode this video.");
      const first = await track.getFirstTimestamp();
      const sink = new MB.CanvasSink(track, { poolSize: 2 });
      let i = 0, last = null;
      // The tiny offset keeps rounding errors from picking the frame before the requested one.
      for await (const frame of sink.canvasesAtTimestamps(times.map((t) => Math.max(first, t + 0.0005)))) {
        if (frame) last = elementSource(frame.canvas, frame.canvas.width, frame.canvas.height);
        yield { source: last, time: times[i++] };
      }
    } finally {
      input.dispose?.();
    }
  }

  return {
    MB, $, pad, clamp, uid, escapeHtml, icon, plural, stripExt, anyDialogOpen,
    formatTime, formatLength, parseTime, fileTime, safeFileName, toast,
    modes, setMode, get mode() { return mode; },
    FORMATS, QUALITIES, outputSize, makeCanvas, elementSource,
    placeLayer, drawLayer, clearFrame, panLayer, layoutPreview, canvasPoint, sizeCanvas,
    download, pickFolder, canvasBlob, zip, startJob, openInput, framesAt,
  };
})();
