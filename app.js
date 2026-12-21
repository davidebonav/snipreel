/* Snipreel — Cut mode: mark clips in a long video, then export them or send them to the editor.
 * https://github.com/davidebonav — MIT License
 *
 * No build step: this file is loaded with a plain <script> tag, so the app also works from file://.
 * Video cutting is done by Mediabunny (vendor/mediabunny.min.js, global `Mediabunny`). */
(() => {
  "use strict";

  const {
    MB, $, pad, clamp, uid, escapeHtml, icon, plural, stripExt, anyDialogOpen,
    formatTime, formatLength, parseTime, fileTime, safeFileName, toast,
    QUALITIES, outputSize, elementSource, drawLayer, clearFrame,
  } = Snip;
  const FRAME = 1 / 30;                 // frame-step size for , and .
  const SPEEDS = [1, 1.5, 2, 0.5];

  const el = {
    fileInput: $("file-input"), btnOpen: $("btn-open"), btnChoose: $("btn-choose"), fileName: $("file-name"),
    btnHelp: $("btn-help"), btnTheme: $("btn-theme"), themeIcon: $("theme-icon"),
    welcome: $("welcome"), cutter: $("cutter"), video: $("video"),
    wrap: $("cut-wrap"), device: $("cut-device"), screen: $("cut-screen"), canvas: $("cut-canvas"),
    format: $("cut-format"), fit: $("cut-fit"), deviceKind: $("cut-device-kind"), cutHint: $("cut-hint"),
    btnFrame: $("btn-frame"), btnFrames: $("btn-frames"), dlgFrames: $("dlg-frames"),
    framesRange: $("frames-range"), framesStep: $("frames-step"), framesType: $("frames-type"),
    framesSummary: $("frames-summary"), btnFramesGo: $("btn-frames-go"), btnEditAll: $("btn-edit-all"),
    timeline: $("timeline"), tlClips: $("tl-clips"), tlPending: $("tl-pending"), tlPlayhead: $("tl-playhead"), tlHover: $("tl-hover"),
    btnBack: $("btn-back"), btnPlay: $("btn-play"), playIcon: $("play-icon"), btnFwd: $("btn-fwd"),
    timeCurrent: $("time-current"), timeTotal: $("time-total"),
    btnIn: $("btn-in"), btnOut: $("btn-out"), btnAdd: $("btn-add"), markDisplay: $("mark-display"),
    btnSpeed: $("btn-speed"), btnMute: $("btn-mute"), muteIcon: $("mute-icon"),
    clipSummary: $("clip-summary"), clipList: $("clip-list"), clipsEmpty: $("clips-empty"),
    btnSplit: $("btn-split"), btnMenu: $("btn-menu"), menu: $("menu"), btnCopy: $("btn-copy"), btnClear: $("btn-clear"),
    btnExportAll: $("btn-export-all"), exportAllLabel: $("export-all-label"),
    dlgSplit: $("dlg-split"), splitLen: $("split-len"), splitStep: $("split-step"), splitSummary: $("split-summary"),
    splitPresets: $("split-presets"), btnSplitGo: $("btn-split-go"),
    dlgExport: $("dlg-export"), exportTitle: $("export-title"), exportQuality: $("export-quality"),
    exportNote: $("export-note"), btnExportGo: $("btn-export-go"),
    dlgHelp: $("dlg-help"),
  };

  const state = {
    file: null,
    url: null,
    duration: 0,
    clips: [],          // { id, start, end, title, customTitle, x?, y? }, kept sorted by start
    selected: null,     // id of the clip open for editing
    markIn: null,
    markOut: null,
    loop: null,         // clip being previewed in a loop
    exportQueue: [],    // clips waiting for the export dialog
    view: { format: "original", fit: "cover", device: "none", x: 0.5, y: 0.5 },
  };

  const baseName = () => stripExt(state.file.name);
  const getClip = (id) => state.clips.find((c) => c.id === id);

  // ---------- theme ----------

  function applyTheme(theme) {
    document.documentElement.dataset.theme = theme;
    el.themeIcon.setAttribute("href", theme === "dark" ? "#i-sun" : "#i-moon");
  }
  applyTheme(document.documentElement.dataset.theme || "dark");
  el.btnTheme.addEventListener("click", () => {
    const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    localStorage.setItem("snipreel:theme", next);
    applyTheme(next);
  });

  el.btnHelp.addEventListener("click", () => el.dlgHelp.showModal());

  // ---------- persistence (clips are remembered per video file) ----------

  const storageKey = () => `snipreel:${state.file.name}:${state.file.size}`;

  function save() {
    try { localStorage.setItem(storageKey(), JSON.stringify(state.clips)); } catch { /* storage full or disabled */ }
  }

  function load() {
    try {
      // Saved data is treated as untrusted: keep only well-formed clips with the expected types.
      const data = JSON.parse(localStorage.getItem(storageKey()) || "[]");
      if (!Array.isArray(data)) return [];
      return data
        .filter((c) => c && Number.isFinite(c.start) && Number.isFinite(c.end) && c.end > c.start)
        .map((c) => ({
          id: uid(), start: c.start, end: c.end,
          title: typeof c.title === "string" ? c.title.slice(0, 200) : "",
          customTitle: c.customTitle === true && typeof c.title === "string",
          ...(Number.isFinite(c.x) && Number.isFinite(c.y) ? { x: clamp(c.x, 0, 1), y: clamp(c.y, 0, 1) } : {}),
        }));
    } catch { return []; }
  }

  // ---------- loading a video ----------

  function openFile(file) {
    if (!file) return;
    if (state.url) URL.revokeObjectURL(state.url);
    Object.assign(state, {
      file, url: URL.createObjectURL(file), duration: 0,
      markIn: null, markOut: null, loop: null, selected: null,
    });
    Object.assign(state.view, { x: 0.5, y: 0.5 });
    state.clips = load();
    state.clips.forEach(retitle);

    el.fileName.textContent = file.name;
    el.fileName.title = file.name;
    el.video.src = state.url;
    Snip.setMode("cut");
    renderAll();
  }

  el.video.addEventListener("loadedmetadata", async () => {
    let d = el.video.duration;
    if (!isFinite(d) || d <= 0) {
      // Some WebM/MKV files (e.g. screen recordings) do not store their duration.
      try {
        const input = Snip.openInput(state.file);
        d = await input.computeDuration();
        input.dispose?.();
      } catch { d = 0; }
    }
    state.duration = d;
    el.timeTotal.textContent = formatTime(d);
    renderAll();
    layoutView();
  });

  el.video.addEventListener("error", () => {
    if (state.file) toast("This browser can't play this video. Try Chrome or Edge, or a different file format.", true);
  });

  const pickFile = () => el.fileInput.click();
  el.btnOpen.addEventListener("click", pickFile);
  el.btnChoose.addEventListener("click", pickFile);
  el.fileInput.addEventListener("change", () => {
    openFile(el.fileInput.files[0]);
    el.fileInput.value = "";
  });

  // Drag & drop anywhere on the page
  let dragDepth = 0;
  window.addEventListener("dragenter", (e) => { e.preventDefault(); dragDepth++; document.body.classList.add("dragging"); });
  window.addEventListener("dragleave", () => { if (--dragDepth <= 0) { dragDepth = 0; document.body.classList.remove("dragging"); } });
  window.addEventListener("dragover", (e) => e.preventDefault());
  window.addEventListener("drop", (e) => {
    e.preventDefault();
    dragDepth = 0;
    document.body.classList.remove("dragging");
    if (Snip.mode === "edit") return Snip.editor.importFiles([...(e.dataTransfer?.files || [])]);
    const file = [...(e.dataTransfer?.files || [])].find((f) => f.type.startsWith("video/") || /\.(mkv|mov|mp4|webm|m4v)$/i.test(f.name));
    if (file) openFile(file);
    else toast("Drop a video file.", true);
  });

  // ---------- playback ----------

  function seek(t) {
    el.video.currentTime = clamp(t, 0, state.duration || el.video.duration || 0);
  }

  function togglePlay() {
    if (el.video.paused) el.video.play().catch(() => {}); else el.video.pause();
  }

  function tick() {
    requestAnimationFrame(tick);
    if (Snip.mode !== "cut" || !state.file) return;
    const t = el.video.currentTime;
    if (state.loop && !el.video.paused && t >= state.loop.end) seek(state.loop.start);
    if (state.duration) el.tlPlayhead.style.left = `${(t / state.duration) * 100}%`;
    el.timeCurrent.textContent = formatTime(t);
    if (viewDirty || !el.video.paused) drawView();
  }
  requestAnimationFrame(tick);

  const syncPlayIcon = () => el.playIcon.setAttribute("href", el.video.paused ? "#i-play" : "#i-pause");
  el.video.addEventListener("play", syncPlayIcon);
  el.video.addEventListener("pause", syncPlayIcon);

  // Seeking outside the clip being previewed ends the loop.
  el.video.addEventListener("seeked", () => {
    const l = state.loop;
    if (l && (el.video.currentTime < l.start - 0.1 || el.video.currentTime > l.end + 0.1)) {
      state.loop = null;
      renderAll();
    }
  });

  el.btnPlay.addEventListener("click", togglePlay);
  el.btnBack.addEventListener("click", () => seek(el.video.currentTime - 5));
  el.btnFwd.addEventListener("click", () => seek(el.video.currentTime + 5));
  el.btnSpeed.addEventListener("click", () => {
    const next = SPEEDS[(SPEEDS.indexOf(el.video.playbackRate) + 1) % SPEEDS.length] || 1;
    el.video.playbackRate = next;
    el.btnSpeed.textContent = `${next}×`;
  });
  el.btnMute.addEventListener("click", () => {
    el.video.muted = !el.video.muted;
    el.muteIcon.setAttribute("href", el.video.muted ? "#i-mute" : "#i-volume");
  });

  // ---------- preview: output format, position and device ----------

  let viewDirty = true;
  const videoSource = () => elementSource(el.video, el.video.videoWidth, el.video.videoHeight);
  const viewSize = () => outputSize(state.view.format, el.video.videoWidth, el.video.videoHeight);
  const reframing = () => state.view.format !== "original";

  // A clip can have its own position. Clips without one follow the position of the whole video.
  const activeClip = () => state.loop || getClip(state.selected);
  const layerFor = (clip) => ({ fit: state.view.fit, x: clip?.x ?? state.view.x, y: clip?.y ?? state.view.y });

  /** Draws a source as it will be exported. */
  function drawReframed(ctx, src, W, H, clip) {
    clearFrame(ctx, W, H);
    drawLayer(ctx, src, W, H, layerFor(clip));
  }

  function layoutView() {
    if (!el.video.videoWidth) return;
    const size = viewSize();
    Snip.layoutPreview(el.wrap, el.device, el.screen, state.view.device, size[0] / size[1]);
    el.canvas.hidden = !reframing();
    el.screen.classList.toggle("reframed", reframing());
    el.fit.disabled = !reframing();
    if (reframing()) Snip.sizeCanvas(el.canvas, el.screen, size);
    el.cutHint.textContent = !reframing() ? "" :
      activeClip() ? "Drag the picture to position this clip" : "Drag the picture to position it";
    viewDirty = true;
  }

  function drawView() {
    if (!reframing()) { viewDirty = false; return; }
    if (el.video.readyState < 2 || !el.video.videoWidth) return;
    viewDirty = false;
    drawReframed(el.canvas.getContext("2d"), videoSource(), el.canvas.width, el.canvas.height, activeClip());
  }

  new ResizeObserver(layoutView).observe(el.wrap);
  for (const ev of ["seeked", "loadeddata"]) el.video.addEventListener(ev, () => (viewDirty = true));
  for (const [select, key] of [[el.format, "format"], [el.fit, "fit"], [el.deviceKind, "device"]]) {
    select.value = state.view[key];   // browsers may restore an old choice on reload
    select.addEventListener("change", () => { state.view[key] = select.value; select.blur(); layoutView(); });
  }

  // Click plays or pauses. With an output format chosen, dragging moves the picture.
  let grab = null;
  el.screen.addEventListener("pointerdown", (e) => {
    if (e.button) return;
    el.screen.setPointerCapture(e.pointerId);
    grab = { startX: e.clientX, startY: e.clientY, at: Snip.canvasPoint(el.canvas, e), moved: false };
  });
  el.screen.addEventListener("pointermove", (e) => {
    if (!grab) return;
    if (!grab.moved && Math.hypot(e.clientX - grab.startX, e.clientY - grab.startY) < 4) return;
    grab.moved = true;
    if (!reframing() || !el.video.videoWidth) return;
    const at = Snip.canvasPoint(el.canvas, e), clip = activeClip();
    Object.assign(clip || state.view, Snip.panLayer(videoSource(), el.canvas.width, el.canvas.height, layerFor(clip), at.x - grab.at.x, at.y - grab.at.y));
    grab.at = at;
    viewDirty = true;
  });
  el.screen.addEventListener("pointerup", () => {
    if (grab && !grab.moved) togglePlay();
    else if (grab) save();
    grab = null;
  });
  el.screen.addEventListener("pointercancel", () => (grab = null));

  // ---------- timeline: click or drag to seek ----------

  const timeAt = (clientX) => {
    const r = el.timeline.getBoundingClientRect();
    return clamp((clientX - r.left) / r.width, 0, 1) * state.duration;
  };

  el.timeline.addEventListener("pointerdown", (e) => {
    if (!state.duration) return;
    el.timeline.setPointerCapture(e.pointerId);
    seek(timeAt(e.clientX));
  });
  el.timeline.addEventListener("pointermove", (e) => {
    if (!state.duration) return;
    const t = timeAt(e.clientX);
    if (el.timeline.hasPointerCapture(e.pointerId)) seek(t);
    const r = el.timeline.getBoundingClientRect();
    el.tlHover.hidden = false;
    el.tlHover.textContent = formatTime(t);
    el.tlHover.style.left = `${clamp(e.clientX - r.left, 34, r.width - 34)}px`;
  });
  el.timeline.addEventListener("pointerleave", () => (el.tlHover.hidden = true));

  // ---------- marking clips ----------

  function setIn() {
    state.markIn = el.video.currentTime;
    if (state.markOut != null && state.markOut <= state.markIn) state.markOut = null;
    renderMarks();
  }

  function setOut() {
    state.markOut = el.video.currentTime;
    if (state.markIn != null && state.markIn >= state.markOut) state.markIn = null;
    // Only an end? Start where the previous clip ends (or at 0).
    if (state.markIn == null) {
      state.markIn = state.clips.reduce((best, c) => (c.end <= state.markOut && c.end > best ? c.end : best), 0);
    }
    renderMarks();
  }

  // Clips keep an automatic title (used as file name) until the user types their own.
  function retitle(clip) {
    if (!clip.customTitle) clip.title = `${baseName()} ${fileTime(clip.start)}-${fileTime(clip.end)}`;
  }

  function addClip(start, end) {
    start = clamp(start, 0, state.duration);
    end = clamp(end, 0, state.duration);
    if (end - start < 0.1) return null;
    const clip = { id: uid(), start, end, title: "", customTitle: false };
    state.clips.push(clip);
    return clip;
  }

  function addMarkedClip() {
    if (state.markIn == null || state.markOut == null || state.markOut <= state.markIn) return;
    const clip = addClip(state.markIn, state.markOut);
    state.markIn = state.markOut = null;
    commit();
    if (clip) scrollToClip(clip.id);
  }

  function commit() {
    state.clips.forEach(retitle);
    state.clips.sort((a, b) => a.start - b.start || a.end - b.end);
    save();
    renderAll();
  }

  el.btnIn.addEventListener("click", setIn);
  el.btnOut.addEventListener("click", setOut);
  el.btnAdd.addEventListener("click", addMarkedClip);

  // ---------- auto split ----------

  function splitPlan() {
    const d = state.duration;
    const len = parseFloat(el.splitLen.value);
    const step = parseFloat(el.splitStep.value) || len;
    if (!d || !(len >= 1) || !(step >= 1)) return null;
    const ranges = [];
    for (let t = 0; t < d - 0.5; t += step) {
      const end = Math.min(t + len, d);
      ranges.push([t, end]);
      if (end >= d) break;
    }
    return { len, ranges };
  }

  function updateSplitDialog() {
    const len = parseFloat(el.splitLen.value);
    el.splitPresets.querySelectorAll(".chip").forEach((c) => c.classList.toggle("on", Number(c.dataset.len) === len));
    const plan = splitPlan();
    el.btnSplitGo.disabled = !plan?.ranges.length;
    if (!plan) { el.splitSummary.textContent = "Clip length and interval must be at least 1 second."; return; }
    const n = plan.ranges.length;
    const last = plan.ranges[n - 1];
    const short = last && last[1] - last[0] < plan.len - 0.05 ? ` The last one is ${formatLength(last[1] - last[0])}.` : "";
    el.splitSummary.textContent = `Adds ${n} clip${n === 1 ? "" : "s"} of ${formatLength(plan.len)}.${short}`;
  }

  el.btnSplit.addEventListener("click", () => {
    if (!state.duration) return;
    updateSplitDialog();
    el.dlgSplit.showModal();
  });
  el.splitPresets.addEventListener("click", (e) => {
    const chip = e.target.closest(".chip");
    if (chip) { el.splitLen.value = chip.dataset.len; updateSplitDialog(); }
  });
  el.splitLen.addEventListener("input", updateSplitDialog);
  el.splitStep.addEventListener("input", updateSplitDialog);
  el.dlgSplit.addEventListener("close", () => {
    if (el.dlgSplit.returnValue !== "ok") return;
    const plan = splitPlan();
    if (!plan) return;
    let added = 0;
    for (const [s, e] of plan.ranges) if (addClip(s, e)) added++;
    commit();
    toast(`Added ${plural(added, "clip")}.`);
  });

  // ---------- rendering ----------

  function renderMarks() {
    const { markIn, markOut } = state;
    el.markDisplay.textContent = `${markIn != null ? formatTime(markIn) : "—"} → ${markOut != null ? formatTime(markOut) : "—"}`;
    el.markDisplay.classList.toggle("set", markIn != null);
    el.btnAdd.disabled = !(markIn != null && markOut != null && markOut > markIn);
    const show = markIn != null && state.duration > 0;
    el.tlPending.hidden = !show;
    if (show) {
      el.tlPending.style.left = `${(markIn / state.duration) * 100}%`;
      el.tlPending.style.width = `${(((markOut ?? markIn) - markIn) / state.duration) * 100}%`;
    }
  }

  // Draws clips on the timeline; overlapping clips go on separate lanes.
  function renderTimeline() {
    const d = state.duration;
    if (!d) return el.tlClips.replaceChildren();
    const laneEnds = [];
    const placed = state.clips.map((c) => {
      let lane = laneEnds.findIndex((end) => end <= c.start + 0.01);
      if (lane === -1) { lane = laneEnds.length; laneEnds.push(0); }
      laneEnds[lane] = c.end;
      return { c, lane };
    });
    const lanes = Math.min(Math.max(laneEnds.length, 1), 4);
    el.tlClips.replaceChildren(...placed.map(({ c, lane }) => {
      const div = document.createElement("div");
      div.className = "tl-clip" + (state.selected === c.id ? " selected" : "") + (state.loop?.id === c.id ? " playing" : "");
      div.style.left = `${(c.start / d) * 100}%`;
      div.style.width = `${((c.end - c.start) / d) * 100}%`;
      div.style.top = `${((lane % lanes) / lanes) * 100}%`;
      div.style.height = `calc(${100 / lanes}% - ${lanes > 1 ? 2 : 0}px)`;
      return div;
    }));
  }

  function renderList() {
    const n = state.clips.length;
    const total = state.clips.reduce((s, c) => s + (c.end - c.start), 0);
    el.clipSummary.textContent = n ? `${n} clip${n === 1 ? "" : "s"} · ${formatLength(total)} total` : "None yet";
    el.clipsEmpty.hidden = n > 0;
    el.clipList.hidden = n === 0;
    el.btnExportAll.disabled = el.btnEditAll.disabled = n === 0;
    el.exportAllLabel.textContent = n > 1 ? `Export all ${n} clips` : "Export clip";
    el.btnCopy.disabled = el.btnClear.disabled = n === 0;

    el.clipList.replaceChildren(...state.clips.map((c, i) => {
      const selected = state.selected === c.id, playing = state.loop?.id === c.id;
      const li = document.createElement("li");
      li.className = "clip" + (selected ? " selected" : "") + (playing ? " playing" : "");
      li.dataset.id = c.id;
      li.innerHTML = `
        <div class="clip-row">
          <button class="clip-main" data-act="select" title="Click to edit">
            <span class="clip-num">${i + 1}</span>
            <span class="clip-info">
              <span class="clip-name">${escapeHtml(c.title)}</span>
              <span class="clip-range mono">${formatTime(c.start)} – ${formatTime(c.end)} · ${formatLength(c.end - c.start)}</span>
            </span>
          </button>
          <div class="clip-tools">
            <button class="icon-btn ${playing ? "active keep" : ""}" data-act="play" title="${playing ? "Stop preview" : "Preview in a loop"}">${icon(playing ? "stop" : "play")}</button>
            <button class="icon-btn" data-act="edit" title="Send to the editor">${icon("layers")}</button>
            <button class="icon-btn" data-act="export" title="Export this clip">${icon("download")}</button>
            <button class="icon-btn del" data-act="delete" title="Remove (Del)">${icon("trash")}</button>
          </div>
        </div>
        ${selected ? `
        <div class="clip-edit">
          <label class="full">Name (also the file name)<input data-field="title" spellcheck="false" /></label>
          <label>Start
            <span class="with-btn"><input class="mono" data-field="start" />
            <button class="icon-btn" data-act="start-here" title="Set to current position">${icon("target")}</button></span>
          </label>
          <label>End
            <span class="with-btn"><input class="mono" data-field="end" />
            <button class="icon-btn" data-act="end-here" title="Set to current position">${icon("target")}</button></span>
          </label>
        </div>` : ""}`;
      if (selected) {
        li.querySelector('[data-field="title"]').value = c.title;
        li.querySelector('[data-field="start"]').value = formatTime(c.start);
        li.querySelector('[data-field="end"]').value = formatTime(c.end);
      }
      return li;
    }));
  }

  function renderAll() {
    renderMarks();
    renderTimeline();
    renderList();
    layoutView();
  }

  function scrollToClip(id) {
    el.clipList.querySelector(`[data-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "nearest" });
  }

  // ---------- clip list interactions ----------

  function selectClip(id) {
    state.selected = state.selected === id ? null : id;
    const clip = getClip(id);
    if (state.selected && clip && !state.loop) { el.video.pause(); seek(clip.start); }
    renderAll();
    if (state.selected) scrollToClip(id);
  }

  function previewClip(clip) {
    if (state.loop?.id === clip.id) {
      state.loop = null;
      el.video.pause();
    } else {
      state.loop = clip;
      seek(clip.start);
      el.video.play().catch(() => {});
    }
    renderAll();
  }

  function removeClip(clip) {
    if (state.loop?.id === clip.id) state.loop = null;
    if (state.selected === clip.id) state.selected = null;
    state.clips = state.clips.filter((c) => c !== clip);
    commit();
  }

  el.clipList.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-act]");
    const clip = btn && getClip(btn.closest(".clip")?.dataset.id);
    if (!clip) return;
    const t = el.video.currentTime;
    switch (btn.dataset.act) {
      case "select": return selectClip(clip.id);
      case "play": return previewClip(clip);
      case "edit": return Snip.editor.addClips(state.file, [clip], state.view);
      case "export": return openExport([clip]);
      case "delete": return removeClip(clip);
      case "start-here":
        if (t >= clip.end) return toast("The start must be before the end.", true);
        clip.start = t;
        return commit();
      case "end-here":
        if (t <= clip.start) return toast("The end must be after the start.", true);
        clip.end = t;
        return commit();
    }
  });

  el.clipList.addEventListener("input", (e) => {
    if (e.target.dataset.field !== "title") return;
    const clip = getClip(e.target.closest(".clip")?.dataset.id);
    if (!clip) return;
    clip.title = e.target.value;
    clip.customTitle = e.target.value.trim() !== "";
    e.target.closest(".clip").querySelector(".clip-name").textContent = clip.title;
    save();
  });

  el.clipList.addEventListener("change", (e) => {
    const field = e.target.dataset.field;
    const clip = getClip(e.target.closest(".clip")?.dataset.id);
    if (!clip) return;
    if (field === "title") { if (!clip.customTitle) commit(); return; }
    if (field !== "start" && field !== "end") return;
    const v = parseTime(e.target.value);
    const start = field === "start" ? v : clip.start;
    const end = field === "end" ? v : clip.end;
    if (!isFinite(v) || start < 0 || end > state.duration + 0.05 || end - start < 0.1) {
      e.target.classList.add("invalid");
      return toast("Invalid time. Use mm:ss.s, and keep the start before the end and inside the video.", true);
    }
    clip.start = start;
    clip.end = Math.min(end, state.duration);
    commit();
  });

  // ---------- "more" menu ----------

  el.btnMenu.addEventListener("click", (e) => { e.stopPropagation(); el.menu.hidden = !el.menu.hidden; });
  document.addEventListener("click", (e) => { if (!el.menu.contains(e.target)) el.menu.hidden = true; });

  el.btnClear.addEventListener("click", () => {
    el.menu.hidden = true;
    if (!confirm(`Remove all ${state.clips.length} clips?`)) return;
    state.clips = [];
    state.loop = state.selected = null;
    commit();
  });

  el.btnCopy.addEventListener("click", async () => {
    el.menu.hidden = true;
    const text = state.clips
      .map((c, i) => `${pad(i + 1)}  ${formatTime(c.start)} – ${formatTime(c.end)}  (${formatLength(c.end - c.start)})  ${c.title}`)
      .join("\n");
    try {
      await navigator.clipboard.writeText(`${state.file.name}\n\n${text}\n`);
      toast("List copied to the clipboard.");
    } catch {
      toast("Could not access the clipboard.", true);
    }
  });

  // ---------- keyboard shortcuts ----------

  document.addEventListener("keydown", (e) => {
    if (Snip.mode !== "cut" || !state.file || anyDialogOpen() || e.ctrlKey || e.metaKey || e.altKey) return;
    const tag = e.target.tagName;
    if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") {
      if (e.key === "Enter" || e.key === "Escape") e.target.blur();
      return;
    }
    const t = el.video.currentTime;
    const sel = getClip(state.selected);
    const actions = {
      " ": togglePlay,
      i: setIn, I: setIn,
      o: setOut, O: setOut,
      Enter: addMarkedClip,
      f: saveFrame, F: saveFrame,
      ArrowLeft: () => seek(t - (e.shiftKey ? 5 : 1)),
      ArrowRight: () => seek(t + (e.shiftKey ? 5 : 1)),
      ",": () => { el.video.pause(); seek(t - FRAME); },
      ".": () => { el.video.pause(); seek(t + FRAME); },
      Delete: () => sel && removeClip(sel),
      Backspace: () => sel && removeClip(sel),
      Escape: () => { state.markIn = state.markOut = null; state.loop = state.selected = null; el.menu.hidden = true; renderAll(); },
    };
    const fn = actions[e.key];
    if (fn) { e.preventDefault(); fn(); }
  });

  // ---------- export ----------

  const exportFormat = () => el.dlgExport.querySelector('input[name="format"]:checked').value;

  // Remember the last export settings.
  try {
    const saved = JSON.parse(localStorage.getItem("snipreel:export") || "{}");
    const radio = [...el.dlgExport.querySelectorAll('input[name="format"]')].find((r) => r.value === saved.format);
    if (radio) radio.checked = true;
    if (QUALITIES[saved.quality]) el.exportQuality.value = saved.quality;
  } catch { /* ignore */ }

  function openExport(clips) {
    if (!clips.length) return;
    if (!MB) return toast("Exporting is unavailable: vendor/mediabunny.min.js did not load.", true);
    state.exportQueue = clips;
    el.exportTitle.textContent = clips.length === 1 ? `Export "${clips[0].title}"` : `Export ${clips.length} clips`;
    const format = reframing() ? `The video will be ${state.view.format}, ${viewSize().join(" × ")} pixels. ` : "";
    el.exportNote.textContent = format + (clips.length > 1
      ? (window.showDirectoryPicker ? "Next you'll choose a folder to save the clips in." : "Each clip is downloaded as a separate file. Your browser may ask to allow multiple downloads.")
      : "");
    el.dlgExport.showModal();
  }

  el.btnExportAll.addEventListener("click", () => openExport(state.clips.slice()));
  el.btnEditAll.addEventListener("click", () => Snip.editor.addClips(state.file, state.clips, state.view));
  el.btnExportGo.addEventListener("click", () => {
    localStorage.setItem("snipreel:export", JSON.stringify({ format: exportFormat(), quality: el.exportQuality.value }));
    el.dlgExport.close();
    exportClips(state.exportQueue);
  });

  /** Conversion options that redraw every frame in the chosen output format. */
  function reframeOptions(clip) {
    const [W, H] = viewSize();
    const canvas = Snip.makeCanvas(W, H), ctx = canvas.getContext("2d");
    return {
      processedWidth: W, processedHeight: H,
      process: (sample) => {
        const src = { w: sample.displayWidth, h: sample.displayHeight, draw: (c, ...box) => sample.draw(c, ...box) };
        drawReframed(ctx, src, W, H, clip);
        return canvas;
      },
    };
  }

  /** Cuts one clip out of the source file into `target` (a Mediabunny BufferTarget or StreamTarget). */
  async function convertClip(clip, target, job) {
    const input = Snip.openInput(state.file);
    try {
      const format = exportFormat() === "webm"
        ? new MB.WebMOutputFormat()
        : new MB.Mp4OutputFormat({ fastStart: "in-memory" });
      const output = new MB.Output({ format, target });
      const quality = MB[QUALITIES[el.exportQuality.value]];
      const conversion = await MB.Conversion.init({
        input, output,
        trim: { start: clip.start, end: clip.end },
        video: { quality, ...(reframing() ? reframeOptions(clip) : {}) },
        audio: { quality },
      });
      const lost = conversion.discardedTracks.filter((d) => d.reason !== "discarded_by_user");
      if (!conversion.isValid) {
        throw new Error("This browser cannot encode this video" +
          (lost.length ? ` (${lost.map((d) => `${d.track.type}: ${d.reason}`).join(", ")})` : "") +
          ". Try Chrome or Edge, or the other format.");
      }
      job.onCancel = () => conversion.cancel();
      conversion.onProgress = job.progress;
      if (job.cancelled) return null;
      await conversion.execute();
      return lost.some((d) => d.track.type === "audio") ? "audio" : null;
    } finally {
      job.onCancel = null;
      input.dispose?.();
    }
  }

  async function exportClips(clips) {
    if (!clips.length) return;
    const ext = exportFormat();

    // Several clips: on Chrome/Edge, ask for a folder and write the files there directly.
    const dir = clips.length > 1 ? await Snip.pickFolder() : null;
    if (dir === undefined) return;

    el.video.pause();
    const job = Snip.startJob();
    const usedNames = new Set();
    let done = 0, audioLost = false;

    try {
      for (let i = 0; i < clips.length && !job.cancelled; i++) {
        const clip = clips[i];
        let name = `${safeFileName(clip.title)}.${ext}`;
        for (let k = 2; usedNames.has(name); k++) name = `${safeFileName(clip.title)} (${k}).${ext}`;
        usedNames.add(name);

        job.step(name, clips.length > 1 ? `Exporting clip ${i + 1} of ${clips.length}` : "Exporting");

        if (dir) {
          const handle = await dir.getFileHandle(name, { create: true });
          const writable = await handle.createWritable();
          try {
            if ((await convertClip(clip, new MB.StreamTarget(writable, { chunked: true }), job)) === "audio") audioLost = true;
          } catch (err) {
            await writable.abort().catch(() => {});
            await dir.removeEntry(name).catch(() => {});
            throw err;
          }
        } else {
          const target = new MB.BufferTarget();
          if ((await convertClip(clip, target, job)) === "audio") audioLost = true;
          if (!job.cancelled) Snip.download(target.buffer, name);
        }
        if (!job.cancelled) done++;
      }
      if (!job.cancelled) {
        toast(clips.length > 1 ? `Exported ${done} clips${dir ? ` to "${dir.name}"` : ""}.` : "Clip exported.");
      }
      if (audioLost) toast("Exported, but this browser could not encode the audio track. Try the other format.", true);
    } catch (err) {
      if (!(err instanceof MB.ConversionCanceledError) && !job.cancelled) {
        console.error(err);
        toast(`Export failed: ${err.message || err}`, true);
      }
    } finally {
      job.end();
      if (job.cancelled) toast(done ? `Cancelled after ${plural(done, "clip")}.` : "Export cancelled.");
    }
  }

  // ---------- images ----------

  const imageType = () => el.framesType.value;
  const frameSize = () => (reframing() ? viewSize() : [el.video.videoWidth, el.video.videoHeight]);

  /** Draws one image, in the chosen output format. Without a format it is the original frame, pixel for pixel. */
  function drawStill(canvas, src, clip) {
    const ctx = canvas.getContext("2d");
    if (reframing()) drawReframed(ctx, src, canvas.width, canvas.height, clip);
    else src.draw(ctx, 0, 0, canvas.width, canvas.height);
  }

  async function saveFrame() {
    if (el.video.readyState < 2 || !el.video.videoWidth) return toast("Wait for the video to load.", true);
    try {
      const canvas = Snip.makeCanvas(...frameSize()), type = imageType(), t = el.video.currentTime;
      drawStill(canvas, videoSource(), activeClip());
      const name = `${safeFileName(`${baseName()} ${fileTime(t, true)}`)}.${type}`;
      Snip.download(await Snip.canvasBlob(canvas, type), name);
      toast(`Saved the frame at ${formatTime(t)} (${canvas.width} × ${canvas.height}).`);
    } catch (err) {
      toast(`Could not save the frame: ${err.message || err}`, true);
    }
  }
  el.btnFrame.addEventListener("click", saveFrame);

  const MAX_FRAMES = 2000;

  function framesPlan() {
    const step = parseFloat(el.framesStep.value);
    if (!(step >= 0.04)) return null;
    const selected = getClip(state.selected);
    const ranges = el.framesRange.value === "clips" ? state.clips
      : el.framesRange.value === "selected" && selected ? [selected]
      : [{ start: 0, end: state.duration }];
    const shots = [];
    for (const r of ranges) {
      for (let i = 0; r.start + i * step < r.end - 0.001; i++) {
        if (shots.length > MAX_FRAMES) return shots;
        shots.push({ time: r.start + i * step, clip: r.id ? r : null });
      }
    }
    return shots;
  }

  function updateFramesDialog() {
    const shots = framesPlan();
    el.btnFramesGo.disabled = !shots?.length || shots.length > MAX_FRAMES;
    el.framesSummary.textContent = !shots ? "The interval must be at least 0.04 seconds."
      : shots.length > MAX_FRAMES ? `That is more than ${MAX_FRAMES} images. Use a longer interval.`
      : `Saves ${plural(shots.length, "image")} of ${frameSize().join(" × ")} pixels${window.showDirectoryPicker ? " in a folder you choose" : " in one .zip file"}.`;
  }
  for (const input of [el.framesRange, el.framesStep, el.framesType]) input.addEventListener("input", updateFramesDialog);

  el.btnFrames.addEventListener("click", () => {
    if (!state.duration || !el.video.videoWidth) return;
    const [, selected, clips] = el.framesRange.options;
    selected.disabled = !getClip(state.selected);
    clips.disabled = !state.clips.length;
    el.framesRange.value = selected.disabled ? "all" : "selected";
    updateFramesDialog();
    el.dlgFrames.showModal();
  });

  el.btnFramesGo.addEventListener("click", async () => {
    const shots = framesPlan(), type = imageType();
    el.dlgFrames.close();
    // Overlapping clips can ask for the same moment twice.
    const names = new Set();
    const unique = shots.map((s) => ({ ...s, name: `${safeFileName(`${baseName()} ${fileTime(s.time, true)}`)}.${type}` }))
      .filter((s) => !names.has(s.name) && names.add(s.name));
    const dir = await Snip.pickFolder();
    if (dir === undefined) return;

    el.video.pause();
    const job = Snip.startJob(), files = [];
    let done = 0;
    job.step(baseName(), `Saving ${plural(unique.length, "image")}`);
    try {
      const canvas = Snip.makeCanvas(...frameSize());
      for await (const { source } of Snip.framesAt(state.file, unique.map((s) => s.time))) {
        if (job.cancelled) break;
        const { name, clip } = unique[done];
        if (source) {
          drawStill(canvas, source, clip);
          const blob = await Snip.canvasBlob(canvas, type);
          if (dir) {
            const writable = await (await dir.getFileHandle(name, { create: true })).createWritable();
            await writable.write(blob);
            await writable.close();
          } else files.push({ name, blob });
        }
        job.progress(++done / unique.length);
      }
      if (job.cancelled) return toast(dir && done ? `Cancelled after ${plural(done, "image")}.` : "Cancelled.");
      if (!dir) Snip.download(await Snip.zip(files), `${safeFileName(baseName())} frames.zip`);
      toast(`Saved ${plural(done, "image")}.`);
    } catch (err) {
      console.error(err);
      toast(`Could not save the images: ${err.message || err}`, true);
    } finally {
      job.end();
    }
  });

  // ---------- modes ----------

  Snip.modes.cut = {
    enter() {
      el.welcome.hidden = !!state.file;
      el.cutter.hidden = !state.file;
      el.fileName.hidden = el.btnOpen.hidden = !state.file;
      layoutView();
    },
    leave() {
      el.video.pause();
      el.welcome.hidden = el.cutter.hidden = el.fileName.hidden = el.btnOpen.hidden = true;
    },
  };
  Snip.openVideo = openFile;
  Snip.setMode("cut");

  for (const b of document.querySelectorAll("[data-mode-tab]")) b.addEventListener("click", () => Snip.setMode(b.dataset.modeTab));
  $("btn-open-editor").addEventListener("click", () => Snip.setMode("edit"));
})();
