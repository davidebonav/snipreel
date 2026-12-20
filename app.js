/* Snipreel — cut long videos into clips, entirely in the browser.
 * https://github.com/davidebonav — MIT License
 *
 * No build step: this file is loaded with a plain <script> tag, so the app also works from file://.
 * Video cutting is done by Mediabunny (vendor/mediabunny.min.js, global `Mediabunny`). */
(() => {
  "use strict";

  const MB = window.Mediabunny;
  const $ = (id) => document.getElementById(id);
  const FRAME = 1 / 30;                 // frame-step size for , and .
  const SPEEDS = [1, 1.5, 2, 0.5];

  const el = {
    fileInput: $("file-input"), btnOpen: $("btn-open"), btnChoose: $("btn-choose"), fileName: $("file-name"),
    btnHelp: $("btn-help"), btnTheme: $("btn-theme"), themeIcon: $("theme-icon"),
    welcome: $("welcome"), dropzone: $("dropzone"), editor: $("editor"), video: $("video"),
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
    dlgProgress: $("dlg-progress"), ovStep: $("ov-step"), ovTitle: $("ov-title"), ovBar: $("ov-bar"), ovPct: $("ov-pct"),
    btnCancel: $("btn-cancel"), dlgHelp: $("dlg-help"), toast: $("toast"),
  };

  const state = {
    file: null,
    url: null,
    duration: 0,
    clips: [],          // { id, start, end, title, customTitle }, kept sorted by start
    selected: null,     // id of the clip open for editing
    markIn: null,
    markOut: null,
    loop: null,         // clip being previewed in a loop
    exportQueue: [],    // clips waiting for the export dialog
    conversion: null,   // running Mediabunny Conversion
    cancelled: false,
  };

  // ---------- helpers ----------

  const pad = (n) => String(n).padStart(2, "0");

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

  // Compact time for file names: 90 -> "01m30s", 3725 -> "1h02m05s"
  function fileTime(s) {
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = Math.floor(s % 60);
    return (h ? `${h}h` : "") + `${pad(m)}m${pad(sec)}s`;
  }

  function safeFileName(name) {
    return name.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "-").replace(/\s+/g, " ").trim().slice(0, 120) || "clip";
  }

  const escapeHtml = (s) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const icon = (name) => `<svg class="ic"><use href="#i-${name}"/></svg>`;
  const baseName = () => state.file.name.replace(/\.[^.]+$/, "");
  const uid = () => Math.random().toString(36).slice(2, 10);
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const getClip = (id) => state.clips.find((c) => c.id === id);
  const anyDialogOpen = () => !!document.querySelector("dialog[open]");

  let toastTimer;
  function toast(msg, isError = false) {
    el.toast.textContent = msg;
    el.toast.classList.toggle("error", isError);
    el.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (el.toast.hidden = true), isError ? 7000 : 2800);
  }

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
    state.clips = load();
    state.clips.forEach(retitle);

    el.fileName.textContent = file.name;
    el.fileName.title = file.name;
    el.fileName.hidden = false;
    el.btnOpen.hidden = false;
    el.welcome.hidden = true;
    el.editor.hidden = false;
    el.video.src = state.url;
    renderAll();
  }

  el.video.addEventListener("loadedmetadata", async () => {
    let d = el.video.duration;
    if (!isFinite(d) || d <= 0) {
      // Some WebM/MKV files (e.g. screen recordings) do not store their duration.
      try {
        const input = new MB.Input({ formats: MB.ALL_FORMATS, source: new MB.BlobSource(state.file) });
        d = await input.computeDuration();
        input.dispose?.();
      } catch { d = 0; }
    }
    state.duration = d;
    el.timeTotal.textContent = formatTime(d);
    renderAll();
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
    const t = el.video.currentTime;
    if (state.loop && !el.video.paused && t >= state.loop.end) seek(state.loop.start);
    if (state.duration) el.tlPlayhead.style.left = `${(t / state.duration) * 100}%`;
    el.timeCurrent.textContent = formatTime(t);
    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);

  const syncPlayIcon = () => el.playIcon.setAttribute("href", el.video.paused ? "#i-play" : "#i-pause");
  el.video.addEventListener("play", syncPlayIcon);
  el.video.addEventListener("pause", syncPlayIcon);
  el.video.addEventListener("click", togglePlay);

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
    toast(`Added ${added} clip${added === 1 ? "" : "s"}.`);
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
    el.btnExportAll.disabled = n === 0;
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
    if (!state.file || anyDialogOpen() || e.ctrlKey || e.metaKey || e.altKey) return;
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

  const QUALITIES = { "very-high": "QUALITY_VERY_HIGH", high: "QUALITY_HIGH", medium: "QUALITY_MEDIUM", low: "QUALITY_LOW" };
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
    el.exportNote.textContent = clips.length > 1
      ? (window.showDirectoryPicker ? "Next you'll choose a folder to save the clips in." : "Each clip is downloaded as a separate file. Your browser may ask to allow multiple downloads.")
      : "";
    el.dlgExport.showModal();
  }

  el.btnExportAll.addEventListener("click", () => openExport(state.clips.slice()));
  el.btnExportGo.addEventListener("click", () => {
    localStorage.setItem("snipreel:export", JSON.stringify({ format: exportFormat(), quality: el.exportQuality.value }));
    el.dlgExport.close();
    exportClips(state.exportQueue);
  });

  /** Cuts one clip out of the source file into `target` (a Mediabunny BufferTarget or StreamTarget). */
  async function convertClip(clip, target, onProgress) {
    const input = new MB.Input({ formats: MB.ALL_FORMATS, source: new MB.BlobSource(state.file) });
    try {
      const format = exportFormat() === "webm"
        ? new MB.WebMOutputFormat()
        : new MB.Mp4OutputFormat({ fastStart: "in-memory" });
      const output = new MB.Output({ format, target });
      const quality = MB[QUALITIES[el.exportQuality.value]];
      const conversion = await MB.Conversion.init({
        input, output,
        trim: { start: clip.start, end: clip.end },
        video: { quality },
        audio: { quality },
      });
      const lost = conversion.discardedTracks.filter((d) => d.reason !== "discarded_by_user");
      if (!conversion.isValid) {
        throw new Error("This browser cannot encode this video" +
          (lost.length ? ` (${lost.map((d) => `${d.track.type}: ${d.reason}`).join(", ")})` : "") +
          ". Try Chrome or Edge, or the other format.");
      }
      state.conversion = conversion;
      conversion.onProgress = onProgress;
      await conversion.execute();
      return lost.some((d) => d.track.type === "audio") ? "audio" : null;
    } finally {
      state.conversion = null;
      input.dispose?.();
    }
  }

  function download(buffer, name) {
    const url = URL.createObjectURL(new Blob([buffer]));
    const a = Object.assign(document.createElement("a"), { href: url, download: name });
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }

  async function exportClips(clips) {
    if (!clips.length) return;
    const ext = exportFormat();

    // Several clips: on Chrome/Edge, ask for a folder and write the files there directly.
    let dir = null;
    if (clips.length > 1 && window.showDirectoryPicker) {
      try {
        dir = await window.showDirectoryPicker({ id: "snipreel", mode: "readwrite" });
      } catch (err) {
        if (err.name === "AbortError") return;
      }
    }

    el.video.pause();
    state.cancelled = false;
    el.dlgProgress.showModal();
    const usedNames = new Set();
    let done = 0, audioLost = false;

    try {
      for (let i = 0; i < clips.length && !state.cancelled; i++) {
        const clip = clips[i];
        let name = `${safeFileName(clip.title)}.${ext}`;
        for (let k = 2; usedNames.has(name); k++) name = `${safeFileName(clip.title)} (${k}).${ext}`;
        usedNames.add(name);

        el.ovStep.textContent = clips.length > 1 ? `Exporting clip ${i + 1} of ${clips.length}` : "Exporting";
        el.ovTitle.textContent = name;
        const progress = (p) => {
          const pct = Math.round(clamp(p, 0, 1) * 100);
          el.ovBar.style.width = `${pct}%`;
          el.ovPct.textContent = `${pct}%`;
        };
        progress(0);

        if (dir) {
          const handle = await dir.getFileHandle(name, { create: true });
          const writable = await handle.createWritable();
          try {
            if ((await convertClip(clip, new MB.StreamTarget(writable, { chunked: true }), progress)) === "audio") audioLost = true;
          } catch (err) {
            await writable.abort().catch(() => {});
            await dir.removeEntry(name).catch(() => {});
            throw err;
          }
        } else {
          const target = new MB.BufferTarget();
          if ((await convertClip(clip, target, progress)) === "audio") audioLost = true;
          download(target.buffer, name);
        }
        done++;
      }
      if (!state.cancelled) {
        toast(clips.length > 1 ? `Exported ${done} clips${dir ? ` to "${dir.name}"` : ""}.` : "Clip exported.");
      }
      if (audioLost) toast("Exported, but this browser could not encode the audio track. Try the other format.", true);
    } catch (err) {
      if (!(err instanceof MB.ConversionCanceledError) && !state.cancelled) {
        console.error(err);
        toast(`Export failed: ${err.message || err}`, true);
      }
    } finally {
      el.dlgProgress.close();
      if (state.cancelled) toast(done ? `Cancelled after ${done} clip${done === 1 ? "" : "s"}.` : "Export cancelled.");
    }
  }

  function cancelExport() {
    state.cancelled = true;
    state.conversion?.cancel();
  }
  el.btnCancel.addEventListener("click", cancelExport);
  el.dlgProgress.addEventListener("cancel", (e) => { e.preventDefault(); cancelExport(); }); // Esc
})();
