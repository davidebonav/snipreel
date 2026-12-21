/* Snipreel — Edit mode: put clips, images, text and sound together on a timeline.
 * Drawing, sound mixing and export are in engine.js. */
(() => {
  "use strict";

  const { $, clamp, uid, escapeHtml, icon, plural, formatTime, formatLength, parseTime, toast, makeCanvas, elementSource } = Snip;
  const E = Snip.engine;
  const MIN = 0.1;              // shortest item, in seconds
  const LABEL_WIDTH = 44;       // track icons at the left of the timeline
  const FRAME = 1 / 30;

  const el = Object.fromEntries([
    "montage", "project-name", "media-input", "media-list", "media-empty", "sound-list", "sound-empty",
    "ed-format", "ed-device-kind", "ed-wrap", "ed-device", "ed-screen", "ed-canvas", "ed-empty",
    "ed-play", "ed-play-icon", "ed-prev", "ed-next", "ed-time", "ed-total", "ed-frame", "ed-full", "ed-export",
    "props", "tools-split", "tools-delete", "tools-copy", "tools-undo", "tools-redo", "zoom-in", "zoom-out", "zoom-fit",
    "tracks", "tracks-inner", "ruler", "track-video", "track-text", "track-audio", "ed-playhead", "after-end",
    "dlg-render", "render-size", "render-fps", "render-quality", "render-summary", "btn-render",
  ].map((id) => [id.replace(/-(.)/g, (_, c) => c.toUpperCase()), $(id)]));

  /** id -> { id, file, name, kind: "video"|"image"|"audio", url, duration, w, h, hasAudio, source? } */
  const media = new Map();
  let project = { format: "9:16", library: [], video: [], texts: [], audio: [] };
  let selected = null;          // id of the selected item
  let time = 0, playing = false;
  let zoom = 0;                 // pixels per second; 0 means "fit the window"
  let exported = true;          // false when there are changes that were never exported

  const TRACKS = ["video", "texts", "audio"];
  const trackOf = (id) => TRACKS.find((k) => project[k].some((i) => i.id === id));
  const getItem = (id) => TRACKS.flatMap((k) => project[k]).find((i) => i.id === id);
  const total = () => E.duration(project);

  // ---------- undo ----------

  const history = [JSON.stringify(project)];
  let historyAt = 0;

  /** Call after every finished change. */
  function commit() {
    const snapshot = JSON.stringify(project);
    if (snapshot !== history[historyAt]) {
      history.splice(historyAt + 1, Infinity, snapshot);
      if (history.length > 200) history.shift();
      historyAt = history.length - 1;
      exported = false;
    }
    render();
  }

  function travel(step) {
    if (!history[historyAt + step]) return;
    pause();
    project = JSON.parse(history[(historyAt += step)]);
    render();
  }

  // ---------- media library ----------

  const EXTENSIONS = { video: /\.(mp4|m4v|mov|mkv|webm)$/i, audio: /\.(mp3|m4a|aac|wav|ogg|oga|opus|flac)$/i, image: /\.(png|jpe?g|webp|gif|avif|bmp)$/i };
  const kindOf = (file) => Object.keys(EXTENSIONS).find((k) => file.type.startsWith(`${k}/`) || EXTENSIONS[k].test(file.name));

  /** Reads a file's size and length and puts it in the library. The same file is only added once. */
  async function addMedia(file) {
    const known = [...media.values()].find((m) => m.name === file.name && m.file.size === file.size && m.file.lastModified === file.lastModified);
    if (!known) {
      const m = { id: uid(), file, name: file.name, kind: kindOf(file), duration: 0, w: 0, h: 0, hasAudio: false };
      if (m.kind === "image") {
        const bitmap = await createImageBitmap(file);
        Object.assign(m, { w: bitmap.width, h: bitmap.height, source: elementSource(bitmap, bitmap.width, bitmap.height) });
      } else if (m.kind) {
        if (!Snip.MB) throw new Error("vendor/mediabunny.min.js did not load");
        const input = Snip.openInput(file);
        try {
          const picture = m.kind === "video" ? await input.getPrimaryVideoTrack() : null;
          const sound = await input.getPrimaryAudioTrack();
          if (picture && !(await picture.canDecode())) throw new Error("this browser cannot decode the video");
          if (!picture && !(sound && await sound.canDecode())) throw new Error("this browser cannot decode the sound");
          Object.assign(m, {
            kind: picture ? "video" : "audio", hasAudio: !!sound, duration: await input.computeDuration(),
            w: picture ? await picture.getDisplayWidth() : 0, h: picture ? await picture.getDisplayHeight() : 0,
          });
        } finally { input.dispose?.(); }
      } else throw new Error("this type of file is not supported");
      m.url = URL.createObjectURL(file);
      media.set(m.id, m);
      if (m.kind === "audio") readPeaks(m);
      project.library.push(m.id);
      return m;
    }
    if (!project.library.includes(known.id)) project.library.push(known.id);
    return known;
  }

  async function importFiles(files) {
    let added = 0;
    for (const file of files) {
      try {
        await addMedia(file);
        added++;
      } catch (err) {
        console.warn(err);
        toast(`Could not import "${file.name}": ${err.message || err}.`, true);
      }
    }
    if (added) {
      const last = media.get(project.library[project.library.length - 1]);
      showPanel(last?.kind === "audio" ? "audio" : "media");
      commit();
    }
  }

  function makeClip(m, more = {}) {
    return {
      id: uid(), mediaId: m.id, in: 0, out: m.kind === "image" ? 4 : m.duration,
      fit: "cover", x: 0.5, y: 0.5, scale: 1, opacity: 1, volume: 1, ...more,
    };
  }

  /** Puts a file from the library on the timeline. Pictures go last; sounds start at the playhead. */
  function addToTimeline(m) {
    let item;
    if (m.kind === "audio") {
      const end = total(), start = time < end - MIN ? time : 0;
      // Music longer than the video is cut to fit. The right edge can be dragged out again.
      const out = project.video.length ? Math.min(m.duration, end - start) : m.duration;
      item = { id: uid(), mediaId: m.id, start, in: 0, out, volume: 0.8, fadeIn: 0, fadeOut: 0 };
      project.audio.push(item);
    } else {
      item = makeClip(m);
      project.video.push(item);
      time = E.videoLayout(project).at(-1).start;
    }
    selected = item.id;
    commit();
  }

  /** Called by Cut mode. The clips stay linked to the whole file, so they can still be made longer. */
  async function addClips(file, clips, view) {
    clips = clips.map((c) => ({ ...c }));
    try {
      const m = await addMedia(file);
      if (!project.video.length) project.format = view.format;
      const items = clips.map((c) => makeClip(m, {
        in: c.start, out: Math.min(c.end, m.duration), fit: view.fit, x: c.x ?? view.x, y: c.y ?? view.y,
      })).filter((i) => i.out - i.in >= MIN);
      if (!items.length) return;
      const at = total();
      project.video.push(...items);
      time = project.video.length === items.length ? 0 : at;
      selected = items[0].id;
      Snip.setMode("edit");
      showPanel("media");
      commit();
      toast(`${plural(items.length, "clip")} added to the timeline.`);
    } catch (err) {
      console.error(err);
      toast(`Could not send to the editor: ${err.message || err}.`, true);
    }
  }

  function renderLibrary() {
    const all = project.library.map((id) => media.get(id));
    for (const [list, empty, items] of [
      [el.mediaList, el.mediaEmpty, all.filter((m) => m.kind !== "audio")],
      [el.soundList, el.soundEmpty, all.filter((m) => m.kind === "audio")],
    ]) {
      empty.hidden = items.length > 0;
      list.replaceChildren(...items.map((m) => {
        const li = document.createElement("li");
        li.dataset.id = m.id;
        li.innerHTML = `
          <button class="media-main" data-act="add" title="Add to the timeline">
            <span class="media-thumb">${m.kind === "audio" ? icon("music") : ""}</span>
            <span class="clip-info"><span class="clip-name">${escapeHtml(m.name)}</span>
            <span class="clip-range">${m.kind === "image" ? "Image" : formatLength(m.duration)}</span></span>
          </button>
          ${m.kind === "video" ? `<button class="icon-btn" data-act="cut" title="Open in Cut mode to find clips">${icon("scissors")}</button>` : ""}
          <button class="icon-btn" data-act="remove" title="Remove from the project">${icon("trash")}</button>`;
        if (m.kind !== "audio") {
          const thumb = getThumb(m, Math.min(1, m.duration / 4));
          if (thumb) {
            const c = makeCanvas(96, 64);
            Snip.drawLayer(c.getContext("2d"), thumb, 96, 64, {});
            li.querySelector(".media-thumb").append(c);
          }
        }
        return li;
      }));
    }
  }

  for (const list of [el.mediaList, el.soundList]) {
    list.addEventListener("click", (e) => {
      const act = e.target.closest("[data-act]")?.dataset.act, m = media.get(e.target.closest("li")?.dataset.id);
      if (!act || !m) return;
      if (act === "add") addToTimeline(m);
      if (act === "cut") Snip.openVideo(m.file);
      if (act === "remove") {
        project.library = project.library.filter((id) => id !== m.id);
        project.video = project.video.filter((i) => i.mediaId !== m.id);
        project.audio = project.audio.filter((i) => i.mediaId !== m.id);
        commit();
      }
    });
  }

  // ---------- thumbnails and waveforms ----------

  const thumbs = new Map();     // "mediaId@time" -> source, null while it is being made
  const thumbQueue = [];
  const thumbReaders = new Map();
  let thumbsRunning = false;

  /** A small picture of a video at time t, or null if it is not ready: the timeline is redrawn when it is. */
  function getThumb(m, t) {
    if (m.kind === "image") return m.source;
    t = Math.round(t * 2) / 2;
    const key = `${m.id}@${t}`;
    if (!thumbs.has(key)) {
      if (thumbs.size > 1500) thumbs.clear();
      thumbs.set(key, null);
      thumbQueue.push({ m, t, key });
      runThumbs();
    }
    return thumbs.get(key);
  }

  async function runThumbs() {
    if (thumbsRunning) return;
    thumbsRunning = true;
    let lastRedraw = performance.now();
    while (thumbQueue.length) {
      const { m, t, key } = thumbQueue.shift();
      try {
        if (!thumbReaders.has(m.id)) {
          thumbReaders.set(m.id, (async () => {
            const track = await Snip.openInput(m.file).getPrimaryVideoTrack();
            return { sink: new Snip.MB.CanvasSink(track, { width: 120 }), first: await track.getFirstTimestamp() };
          })());
        }
        const { sink, first } = await thumbReaders.get(m.id);
        const frame = await sink.getCanvas(clamp(t, first, Math.max(first, m.duration - 0.05)));
        if (frame) thumbs.set(key, elementSource(frame.canvas, frame.canvas.width, frame.canvas.height));
      } catch (err) { console.warn("No thumbnail", err); }
      if (performance.now() - lastRedraw > 400) { redrawPictures(); lastRedraw = performance.now(); }
    }
    thumbsRunning = false;
    redrawPictures();
  }

  function redrawPictures() {
    if (Snip.mode !== "edit") return;
    renderLibrary();
    if (!dragging) renderTracks();
  }

  const PEAKS_PER_SECOND = 20;
  async function readPeaks(m) {
    m.peaks = new Float32Array(Math.ceil(m.duration * PEAKS_PER_SECOND) + 1);
    const input = Snip.openInput(m.file);
    try {
      const sink = new Snip.MB.AudioBufferSink(await input.getPrimaryAudioTrack());
      for await (const { buffer, timestamp } of sink.buffers()) {
        const data = buffer.getChannelData(0);
        for (let i = 0; i < data.length; i += 16) {
          const p = Math.floor((timestamp + i / buffer.sampleRate) * PEAKS_PER_SECOND);
          if (Math.abs(data[i]) > m.peaks[p]) m.peaks[p] = Math.abs(data[i]);
        }
      }
    } catch (err) { console.warn("No waveform", err); } finally { input.dispose?.(); }
    redrawPictures();
  }

  // ---------- playback ----------
  // Every clip on screen, or about to be, has its own <video>; every sound has its own <audio>.
  // While a video clip plays it sets the time, so picture and sound cannot drift apart.

  const players = new Map();    // item id -> <video> or <audio>

  function playerFor(item, tag) {
    let p = players.get(item.id);
    if (!p) {
      const m = media.get(item.mediaId);
      p = document.createElement(tag);
      p.preload = "auto";
      p.playsInline = true;
      p.src = m.url;
      p.currentTime = item.in;
      if (tag === "video") for (const ev of ["seeked", "loadeddata"]) p.addEventListener(ev, () => { catchUp(p); requestDraw(); });
      p.addEventListener("error", () => { if (players.get(item.id) === p) toast(`This browser can't play "${m.name}".`, true); });
      players.set(item.id, p);
    }
    return p;
  }

  function dropPlayer(id) {
    const p = players.get(id);
    players.delete(id);
    p.pause();
    p.removeAttribute("src");
    p.load();
  }

  // Seeks one at a time: while one is running, only the latest position is kept.
  function seekPlayer(p, t) {
    p.wanted = t;
    if (!p.seeking) catchUp(p);
  }
  function catchUp(p) {
    if (p.wanted == null) return;
    const t = p.wanted;
    p.wanted = null;
    if (Math.abs(p.currentTime - t) > 0.001) p.currentTime = t;
  }

  function startPlayer(p) {
    p.play().catch((err) => {
      if (err.name !== "NotAllowedError") return;
      pause();
      toast("The browser blocked playback. Press play again.", true);
    });
  }

  /** Makes the players match the current time. Returns false while the picture is still loading. */
  function syncPlayers() {
    const layout = E.videoLayout(project), now = E.clipAt(layout, time), next = layout[layout.indexOf(now) + 1];
    const keep = new Set();
    let ready = true;

    for (const clip of [now, next]) {
      if (!clip || media.get(clip.item.mediaId).kind !== "video") continue;
      const { item } = clip, p = playerFor(item, "video");
      keep.add(item.id);
      p.volume = item.volume;
      if (clip === next) {
        if (!p.paused) p.pause();
        seekPlayer(p, item.in);
        continue;
      }
      const target = Math.min(item.in + time - clip.start, item.out - 0.01);
      if (!playing) {
        if (!p.paused) p.pause();
        seekPlayer(p, target);
      } else {
        if (p.paused && !p.ended) {
          if (Math.abs(p.currentTime - target) > 0.05) seekPlayer(p, target);
          startPlayer(p);
        }
        ready = p.readyState >= 2 && !p.seeking;
      }
    }

    for (const item of project.audio) {
      const t = time - item.start;
      if (t < -2 || t >= E.lengthOf(item)) continue;   // sounds starting soon are loaded in advance
      const p = playerFor(item, "audio");
      keep.add(item.id);
      p.volume = clamp(E.gainAt(item, Math.max(t, 0)), 0, 1);
      if (playing && ready && t >= 0) {
        if (Math.abs(p.currentTime - (item.in + t)) > 0.2 && !p.seeking) p.currentTime = item.in + t;
        if (p.paused && !p.ended) startPlayer(p);
      } else {
        if (!p.paused) p.pause();
        if (!playing || t < 0) seekPlayer(p, item.in + Math.max(t, 0));
      }
    }

    for (const id of [...players.keys()]) if (!keep.has(id)) dropPlayer(id);
    return { ready, now };
  }

  let lastTick = 0;
  function tick(stamp) {
    if (!playing) return;
    requestAnimationFrame(tick);
    const step = Math.min((stamp - lastTick) / 1000, 0.1);
    lastTick = stamp;
    const { ready, now } = syncPlayers();
    if (ready && step > 0) {
      const p = now && players.get(now.item.id);
      if (p) {
        time = Math.max(time, now.start + p.currentTime - now.item.in);
        if (p.ended || time >= now.end) time = now.end;
      } else time += step;
    }
    if (time >= total()) { time = total(); pause(); }
    showTime();
    draw();
  }

  function play() {
    if (playing || !total()) return;
    if (time >= total() - 0.02) time = 0;
    playing = true;
    lastTick = performance.now();
    el.edPlayIcon.setAttribute("href", "#i-pause");
    syncPlayers();   // right away, while the browser still sees the user's click
    requestAnimationFrame(tick);
  }

  function pause() {
    if (!playing) return;
    playing = false;
    el.edPlayIcon.setAttribute("href", "#i-play");
    syncPlayers();
    showTime();
    requestDraw();
  }

  function seek(t) {
    time = clamp(t, 0, total());
    // Restart the clip under the playhead from its new position.
    for (const p of players.values()) p.pause();
    syncPlayers();
    showTime();
    requestDraw();
  }

  document.addEventListener("visibilitychange", () => { if (document.hidden) pause(); });

  // ---------- drawing the preview ----------

  const outputSize = () => E.frameSize(project, media);

  /** The current picture of a clip: from its <video>, or the image itself. null if it is not ready. */
  function pictureOf(item) {
    const m = media.get(item.mediaId);
    if (m.kind === "image") return m.source;
    const p = players.get(item.id);
    return p && p.readyState >= 2 && p.videoWidth ? elementSource(p, p.videoWidth, p.videoHeight) : null;
  }

  let drawPending = false;
  function requestDraw() {
    if (drawPending) return;
    drawPending = true;
    requestAnimationFrame(() => { drawPending = false; draw(); });
  }

  function draw() {
    if (Snip.mode !== "edit") return;
    const canvas = el.edCanvas, ctx = canvas.getContext("2d");
    const now = E.clipAt(E.videoLayout(project), time), source = now && pictureOf(now.item);
    if (now && !source) return;   // keep the last picture until the new one is ready
    E.renderFrame(ctx, project, time, now?.item, source, canvas.width, canvas.height);
    const text = !playing && E.textsAt(project, time).find((x) => x.id === selected);
    if (text) {
      const b = E.layoutText(ctx, text, canvas.width, canvas.height);
      ctx.strokeStyle = "#7b6dff";
      ctx.lineWidth = Math.max(1.5, canvas.width / 300);
      ctx.setLineDash([ctx.lineWidth * 4, ctx.lineWidth * 3]);
      ctx.strokeRect(b.x - 4, b.y - 4, b.w + 8, b.h + 8);
      ctx.setLineDash([]);
    }
  }

  function layoutPreview() {
    if (Snip.mode !== "edit") return;
    const size = outputSize();
    Snip.layoutPreview(el.edWrap, el.edDevice, el.edScreen, el.edDeviceKind.value, size[0] / size[1]);
    Snip.sizeCanvas(el.edCanvas, el.edScreen, size);
    draw();
  }
  new ResizeObserver(layoutPreview).observe(el.edWrap);

  // Drag on the preview: moves the text under the pointer, or the picture inside its frame.
  let grab = null;
  el.edScreen.addEventListener("pointerdown", (e) => {
    if (e.button || !total()) return;
    pause();
    const at = Snip.canvasPoint(el.edCanvas, e), { width: W, height: H } = el.edCanvas, ctx = el.edCanvas.getContext("2d");
    const text = E.textsAt(project, time).reverse().find((x) => {
      const b = E.layoutText(ctx, x, W, H);
      return at.x >= b.x && at.x <= b.x + b.w && at.y >= b.y && at.y <= b.y + b.h;
    });
    const item = text || E.clipAt(E.videoLayout(project), time)?.item;
    if (!item) return;
    el.edScreen.setPointerCapture(e.pointerId);
    grab = { id: item.id, isText: !!text, at };
    select(item.id);
  });
  el.edScreen.addEventListener("pointermove", (e) => {
    const item = grab && getItem(grab.id);
    if (!item) return;
    const at = Snip.canvasPoint(el.edCanvas, e), { width: W, height: H } = el.edCanvas;
    const dx = at.x - grab.at.x, dy = at.y - grab.at.y;
    if (grab.isText) {
      item.x = clamp(item.x + dx / W, 0, 1);
      item.y = clamp(item.y + dy / H, 0, 1);
    } else {
      const source = pictureOf(item);
      if (source) Object.assign(item, Snip.panLayer(source, W, H, item, dx, dy));
    }
    grab.at = at;
    renderProps();
    requestDraw();
  });
  for (const ev of ["pointerup", "pointercancel"]) el.edScreen.addEventListener(ev, () => { if (grab) { grab = null; commit(); } });

  // ---------- timeline ----------

  /** Where the last item ends. Text and sound can go on after the video does. */
  const lastEnd = () => Math.max(total(), ...[...project.texts, ...project.audio].map((i) => i.start + E.lengthOf(i)));
  const scale = () => zoom || clamp((el.tracks.clientWidth - LABEL_WIDTH - 40) / Math.max(lastEnd(), 5), 0.5, 200);
  const timeAt = (clientX) => (clientX - el.tracksInner.getBoundingClientRect().left - LABEL_WIDTH) / scale();

  function setZoom(next, anchor = time) {
    const before = LABEL_WIDTH + anchor * scale() - el.tracks.scrollLeft;
    zoom = next && clamp(next, 0.5, 400);
    renderTracks();
    el.tracks.scrollLeft = LABEL_WIDTH + anchor * scale() - before;
  }

  function showTime() {
    const s = scale(), x = LABEL_WIDTH + time * s;
    el.edPlayhead.style.transform = `translateX(${x}px)`;
    el.edTime.textContent = formatTime(time);
    if (playing) {
      const { scrollLeft, clientWidth } = el.tracks;
      if (x > scrollLeft + clientWidth - 20 || x < scrollLeft) el.tracks.scrollLeft = x - LABEL_WIDTH - 40;
    }
  }

  function renderRuler(s, seconds) {
    const step = [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800].find((n) => n * s >= 64) || 3600;
    const ticks = [];
    for (let i = 0; i * step <= seconds; i++) {
      const tick = document.createElement("span");
      tick.style.left = `${LABEL_WIDTH + i * step * s}px`;
      tick.textContent = formatTime(i * step, step < 1);
      ticks.push(tick);
    }
    el.ruler.replaceChildren(...ticks);
  }

  /** Gives overlapping items their own row. Returns the number of rows. */
  function assignRows(items) {
    const ends = [], rows = new Map();
    for (const i of [...items].sort((a, b) => a.start - b.start)) {
      let row = ends.findIndex((end) => end <= i.start + 0.001);
      if (row < 0) row = ends.length;
      ends[row] = i.start + E.lengthOf(i);
      rows.set(i.id, row);
    }
    return { rows, count: Math.max(1, ends.length) };
  }

  function drawStrip(canvas, m, item, width) {
    const H = 52, W = canvas.width = Math.max(1, Math.min(Math.round(width), 8000));
    canvas.height = H;
    const ctx = canvas.getContext("2d"), tile = clamp(H * (m.w / m.h || 1), 30, 100);
    for (let x = 0; x < W; x += tile) {
      const thumb = getThumb(m, item.in + ((x + tile / 2) / width) * E.lengthOf(item));
      if (!thumb) continue;
      ctx.save();
      ctx.beginPath();
      ctx.rect(x, 0, tile, H);
      ctx.clip();
      ctx.translate(x, 0);
      Snip.drawLayer(ctx, thumb, tile, H, {});
      ctx.restore();
    }
  }

  function drawWave(canvas, m, item, width) {
    const H = 36, W = canvas.width = Math.max(1, Math.min(Math.round(width), 8000));
    canvas.height = H;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue("--ok");
    ctx.globalAlpha = 0.6;
    for (let x = 0; x < W; x += 3) {
      const t = (x / width) * E.lengthOf(item);
      const h = Math.max(1, (m.peaks?.[Math.floor((item.in + t) * PEAKS_PER_SECOND)] || 0) * E.gainAt(item, t) * (H - 6));
      ctx.fillRect(x, (H - h) / 2, 2, h);
    }
  }

  function renderTracks() {
    const s = scale(), end = total(), last = lastEnd();
    el.tracksInner.style.width = `${Math.max(LABEL_WIDTH + last * s + 40, el.tracks.clientWidth - 1)}px`;
    renderRuler(s, Math.max(last, (el.tracks.clientWidth - LABEL_WIDTH) / s));

    const block = (item, kind, start, label) => {
      const div = document.createElement("div");
      div.className = `item ${kind}${item.id === selected ? " selected" : ""}`;
      div.dataset.id = item.id;
      div.style.left = `${LABEL_WIDTH + start * s}px`;
      const width = Math.max(4, E.lengthOf(item) * s - (kind === "video" ? 2 : 0));
      div.style.width = `${width}px`;
      const m = media.get(item.mediaId);
      if (m) {
        const canvas = document.createElement("canvas");
        if (kind === "video") drawStrip(canvas, m, item, width); else drawWave(canvas, m, item, width);
        div.append(canvas);
      }
      const name = document.createElement("span");
      name.className = "item-name";
      name.textContent = label;
      div.title = `${label} · ${formatLength(E.lengthOf(item))}`;
      const handles = ["l", "r"].map((side) => {
        const h = document.createElement("i");
        h.className = `handle ${side}`;
        h.dataset.side = side;
        return h;
      });
      div.append(name, ...handles);
      return div;
    };

    const fill = (track, blocks) => {
      track.querySelectorAll(".item").forEach((n) => n.remove());
      track.append(...blocks);
    };
    fill(el.trackVideo, E.videoLayout(project).map(({ item, start }) => block(item, "video", start, media.get(item.mediaId).name)));
    for (const [track, items, kind, rowHeight] of [[el.trackText, project.texts, "text", 30], [el.trackAudio, project.audio, "audio", 40]]) {
      const { rows, count } = assignRows(items);
      track.style.height = `${count * rowHeight + 6}px`;
      fill(track, items.map((item) => {
        const div = block(item, kind, item.start, kind === "text" ? item.text.replace(/\s+/g, " ") || "Text" : media.get(item.mediaId).name);
        div.style.top = `${rows.get(item.id) * rowHeight + 3}px`;
        return div;
      }));
    }
    // Text and sound after the last clip are not part of the video.
    el.afterEnd.hidden = last <= end + 0.01;
    el.afterEnd.style.left = `${LABEL_WIDTH + end * s}px`;
    showTime();
  }

  // Nearby edges and the playhead attract text and sound that are being moved.
  function snap(t, ignore) {
    const points = [0, time, ...E.videoLayout(project).map((c) => c.end)];
    for (const i of [...project.texts, ...project.audio]) if (i.id !== ignore) points.push(i.start, i.start + E.lengthOf(i));
    const near = points.reduce((a, b) => (Math.abs(b - t) < Math.abs(a - t) ? b : a));
    return Math.abs(near - t) * scale() < 8 ? near : t;
  }

  let dragging = null;

  function trim(item, original, side, dt) {
    const m = media.get(item.mediaId);
    if (item.in === undefined) {                       // text
      if (side === "l") item.start = clamp(snap(original.start + dt, item.id), 0, original.end - MIN);
      else item.end = Math.max(original.start + MIN, snap(original.end + dt, item.id));
    } else if (m.kind === "image") {                   // images last as long as you like
      item.out = Math.max(MIN, original.out + (side === "l" ? -dt : dt));
    } else if (side === "r") {
      const wanted = item.start === undefined ? original.out + dt : snap(item.start + original.out - original.in + dt, item.id) - item.start + original.in;
      item.out = clamp(wanted, original.in + MIN, m.duration);
    } else {
      const lowest = item.start === undefined ? 0 : Math.max(0, original.in - original.start);
      item.in = clamp(original.in + dt, lowest, original.out - MIN);
      if (item.start !== undefined) item.start = original.start + item.in - original.in;
    }
  }

  el.tracks.addEventListener("pointerdown", (e) => {
    if (e.button || e.target === el.tracks) return;    // el.tracks itself: the scroll bar
    if (e.target.closest(".track-label")) return;
    const block = e.target.closest(".item");
    el.tracks.setPointerCapture(e.pointerId);
    if (!block) {
      dragging = { kind: "seek", wasPlaying: playing };
      pause();
      if (!e.target.closest("#ruler") && !e.target.closest("#ed-playhead")) select(null);
      return seek(timeAt(e.clientX));
    }
    pause();
    const item = getItem(block.dataset.id);
    select(item.id);
    dragging = { kind: e.target.dataset.side ? "trim" : "move", side: e.target.dataset.side, item, original: { ...item }, x: e.clientX, scale: scale(), moved: false };
  });

  el.tracks.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    if (dragging.kind === "seek") return seek(timeAt(e.clientX));
    const { item, original, side } = dragging, dx = e.clientX - dragging.x, dt = dx / dragging.scale;
    if (!dragging.moved && Math.abs(dx) < 4) return;
    if (!dragging.moved) {
      dragging.moved = true;
      if (!zoom) { zoom = dragging.scale; dragging.fit = true; }   // the scale must not change while dragging
    }
    if (dragging.kind === "trim") {
      trim(item, original, side, dt);
    } else if (original.start !== undefined) {
      const length = E.lengthOf(original);
      let start = snap(original.start + dt, item.id);
      if (start === original.start + dt) start = snap(start + length, item.id) - length;
      item.start = Math.max(0, start);
      if (item.end !== undefined) item.end = item.start + length;
    } else {
      // Clips change place when the pointer passes the middle of another clip.
      const others = E.videoLayout({ ...project, video: project.video.filter((i) => i !== item) });
      const t = timeAt(e.clientX);
      const at = others.filter((c) => t > (c.start + c.end) / 2).length;
      project.video = others.map((c) => c.item);
      project.video.splice(at, 0, item);
    }
    renderTracks();
    updateTotals();
    requestDraw();
  });

  for (const ev of ["pointerup", "pointercancel"]) {
    el.tracks.addEventListener(ev, () => {
      const d = dragging;
      dragging = null;
      if (!d) return;
      if (d.fit) zoom = 0;
      if (d.kind === "seek") { if (d.wasPlaying && ev === "pointerup") play(); return; }
      if (d.moved) commit();
    });
  }

  el.tracks.addEventListener("wheel", (e) => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    setZoom(scale() * Math.exp(-e.deltaY / 300), Math.max(0, timeAt(e.clientX)));
  }, { passive: false });
  new ResizeObserver(() => { if (Snip.mode === "edit" && !dragging) renderTracks(); }).observe(el.tracks);

  // ---------- editing ----------

  function select(id) {
    if (selected === id) return;
    selected = id;
    el.tracks.querySelectorAll(".item").forEach((n) => n.classList.toggle("selected", n.dataset.id === id));
    renderProps();
    updateButtons();
    requestDraw();
  }

  /** What "Split" acts on: the selected item if the playhead is on it, else the clip on screen. */
  function splitTarget() {
    const inside = (start, end) => time > start + MIN / 2 && time < end - MIN / 2;
    const clips = E.videoLayout(project);
    const item = getItem(selected);
    if (item?.start !== undefined && inside(item.start, item.start + E.lengthOf(item))) return { item, start: item.start };
    return clips.find((c) => inside(c.start, c.end)) || null;
  }

  function split() {
    const target = splitTarget();
    if (!target) return toast("Move the playhead inside a clip to split it.");
    pause();
    const { item, start } = target, offset = time - start, list = project[trackOf(item.id)];
    const second = { ...item, id: uid() };
    if (item.in === undefined) {
      item.end = second.start = time;
    } else {
      second.in = item.out = item.in + offset;
      if (media.get(item.mediaId).kind === "image") { second.in = 0; second.out -= offset; }
      if (item.start !== undefined) { second.start = time; item.fadeOut = 0; second.fadeIn = 0; }
    }
    list.splice(list.indexOf(item) + 1, 0, second);
    selected = second.id;
    commit();
  }

  function removeSelected() {
    const track = trackOf(selected);
    if (!track) return;
    pause();
    project[track] = project[track].filter((i) => i.id !== selected);
    selected = null;
    commit();
  }

  function duplicate() {
    const item = getItem(selected);
    if (!item) return;
    pause();
    const list = project[trackOf(selected)], copy = { ...item, id: uid() };
    if (copy.start !== undefined) {
      copy.start += E.lengthOf(item);
      if (copy.end !== undefined) copy.end += E.lengthOf(item);
    }
    list.splice(list.indexOf(item) + 1, 0, copy);
    selected = copy.id;
    commit();
  }

  const TEXT_PRESETS = {
    title: { text: "Your title", size: 120, y: 0.35, style: "shadow", font: "sans" },
    caption: { text: "Write a caption", size: 60, y: 0.78, style: "box", font: "sans" },
    bold: { text: "BIG WORDS", size: 150, y: 0.5, style: "outline", font: "impact" },
  };

  function addText(preset) {
    pause();
    const end = total(), start = end && time >= end - MIN ? Math.max(0, end - 3) : time;
    const item = {
      id: uid(), start, end: project.video.length ? Math.min(start + 3, end) : start + 3,
      x: 0.5, color: "#ffffff", ...TEXT_PRESETS[preset],
    };
    project.texts.push(item);
    selected = item.id;
    commit();
    const input = el.props.querySelector("textarea");
    input?.focus();
    input?.select();
  }

  // ---------- properties ----------

  const percent = (v) => `${Math.round(v * 100)}%`;
  const FIELDS = {
    video: [
      { title: "Picture" },
      { key: "fit", label: "Fit", options: { cover: "Fill (crop)", blur: "Blurred background", contain: "Black bars" } },
      { key: "scale", label: "Scale", min: 0.1, max: 4, step: 0.01, show: percent },
      { key: "x", label: "Horizontal", min: 0, max: 1, step: 0.01, show: percent },
      { key: "y", label: "Vertical", min: 0, max: 1, step: 0.01, show: percent },
      { key: "opacity", label: "Opacity", min: 0, max: 1, step: 0.01, show: percent },
      { title: "Sound", when: (m) => m.hasAudio },
      { key: "volume", label: "Volume", min: 0, max: 1, step: 0.01, show: percent, when: (m) => m.hasAudio },
      { title: "Trim", when: (m) => m.kind === "video" },
      { key: "in", label: "Start in file", time: true, when: (m) => m.kind === "video" },
      { key: "out", label: "End in file", time: true, when: (m) => m.kind === "video" },
      { title: "Time", when: (m) => m.kind === "image" },
      { key: "out", label: "Shown for", time: true, when: (m) => m.kind === "image" },
    ],
    texts: [
      { key: "text", label: "Text", area: true },
      { key: "style", label: "Style", options: { shadow: "Shadow", box: "Box", outline: "Outline", plain: "Plain" } },
      { key: "font", label: "Font", options: { sans: "Sans", serif: "Serif", mono: "Mono", impact: "Impact" } },
      { key: "color", label: "Color", color: true },
      { key: "size", label: "Size", min: 24, max: 320, step: 1, show: String },
      { key: "x", label: "Horizontal", min: 0, max: 1, step: 0.01, show: percent },
      { key: "y", label: "Vertical", min: 0, max: 1, step: 0.01, show: percent },
      { title: "Time" },
      { key: "start", label: "Start", time: true },
      { key: "end", label: "End", time: true },
    ],
    audio: [
      { key: "volume", label: "Volume", min: 0, max: 1, step: 0.01, show: percent },
      { key: "fadeIn", label: "Fade in", min: 0, max: 5, step: 0.1, show: formatLength },
      { key: "fadeOut", label: "Fade out", min: 0, max: 5, step: 0.1, show: formatLength },
      { title: "Time" },
      { key: "start", label: "Start", time: true },
      { key: "in", label: "Start in file", time: true },
      { key: "out", label: "End in file", time: true },
    ],
  };

  let propsFor;   // id of the item whose fields are shown

  function renderProps() {
    const item = getItem(selected), track = trackOf(selected);
    if (propsFor !== (item?.id ?? null) || !el.props.childElementCount) {
      propsFor = item?.id ?? null;
      if (!item) {
        el.props.innerHTML = `<h2>Properties</h2><p class="muted">Select a clip, a text or a sound to change it.</p>`;
        return;
      }
      const m = media.get(item.mediaId);
      const name = m ? m.name : "Text";
      el.props.innerHTML = `<h2 class="ellipsis" title="${escapeHtml(name)}">${escapeHtml(name)}</h2>` +
        FIELDS[track].filter((f) => !f.when || f.when(m)).map((f) => {
          if (f.title) return `<h3>${f.title}</h3>`;
          const data = `data-key="${f.key}" aria-label="${f.label}"`;
          if (f.area) return `<textarea ${data} rows="3" spellcheck="false"></textarea>`;
          if (f.options) return `<label class="prop"><span>${f.label}</span><select ${data}>${Object.entries(f.options).map(([v, l]) => `<option value="${v}">${l}</option>`).join("")}</select></label>`;
          if (f.color) return `<label class="prop"><span>${f.label}</span><input type="color" ${data} /></label>`;
          if (f.time) return `<label class="prop"><span>${f.label}</span><input class="mono" type="text" ${data} /></label>`;
          return `<label class="prop range"><span>${f.label}</span><output></output><input type="range" min="${f.min}" max="${f.max}" step="${f.step}" ${data} /></label>`;
        }).join("");
    }
    if (!item) return;
    for (const input of el.props.querySelectorAll("[data-key]")) {
      const f = fieldOf(input), value = f.time ? formatPrecise(item[f.key]) : String(item[f.key]);
      if (input.value !== value && !(document.activeElement === input && (f.area || f.time))) input.value = value;
      if (f.show) input.parentElement.querySelector("output").textContent = f.show(item[f.key]);
    }
  }

  const fieldOf = (input) => FIELDS[trackOf(selected)].find((f) => f.key === input.dataset.key);
  const formatPrecise = (t) => {
    const cs = Math.round(t * 100);
    return `${formatTime(Math.floor(cs / 100), false)}.${Snip.pad(cs % 100)}`;
  };

  el.props.addEventListener("input", (e) => {
    const item = getItem(selected), f = item && e.target.dataset.key && fieldOf(e.target);
    if (!f || f.time) return;
    item[f.key] = f.show ? Number(e.target.value) : e.target.value;
    renderProps();
    if (f.key === "volume") syncPlayers();
    if (f.area) renderTracks();
    requestDraw();
  });

  el.props.addEventListener("change", (e) => {
    const item = getItem(selected), f = item && e.target.dataset.key && fieldOf(e.target);
    if (!f) return;
    if (f.time) {
      const v = parseTime(e.target.value), next = { ...item, [f.key]: v }, m = media.get(item.mediaId);
      // Moving the start of a text moves the whole text.
      if (f.key === "start" && item.end !== undefined) next.end = v + E.lengthOf(item);
      const tooLong = m && m.kind !== "image" && next.out > m.duration + 0.02;
      if (!isFinite(v) || v < 0 || E.lengthOf(next) < MIN || tooLong) {
        e.target.value = formatPrecise(item[f.key]);
        return toast("Invalid time. Use mm:ss.s, and keep the start before the end and inside the file.", true);
      }
      if (m && m.kind !== "image") next.out = Math.min(next.out, m.duration);
      Object.assign(item, next);
      e.target.value = formatPrecise(item[f.key]);
    }
    if (e.target.type === "range" || e.target.tagName === "SELECT") e.target.blur();   // gives the keyboard back to the shortcuts
    commit();
  });

  // ---------- rendering ----------

  function updateTotals() {
    el.edTotal.textContent = formatTime(total());
  }

  function updateButtons() {
    const has = !!getItem(selected);
    el.toolsDelete.disabled = el.toolsCopy.disabled = !has;
    el.toolsSplit.disabled = !total();
    el.toolsUndo.disabled = historyAt === 0;
    el.toolsRedo.disabled = historyAt === history.length - 1;
    el.edExport.disabled = el.edPlay.disabled = el.edFrame.disabled = !total();
  }

  function render() {
    if (selected && !getItem(selected)) selected = null;
    time = clamp(time, 0, total());
    if (Snip.mode !== "edit") return;
    el.edFormat.value = project.format;
    el.edEmpty.hidden = total() > 0;
    renderLibrary();
    renderTracks();
    renderProps();
    updateTotals();
    updateButtons();
    syncPlayers();
    layoutPreview();
  }

  // ---------- panels and buttons ----------

  function showPanel(name) {
    for (const b of document.querySelectorAll("[data-panel]")) b.classList.toggle("on", b.dataset.panel === name);
    for (const p of document.querySelectorAll("[data-panel-body]")) p.hidden = p.dataset.panelBody !== name;
  }

  el.montage.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.dataset.panel) showPanel(b.dataset.panel);
    if (b.dataset.text) addText(b.dataset.text);
    if (b.dataset.import) { el.mediaInput.accept = b.dataset.import; el.mediaInput.click(); }
  });
  el.mediaInput.addEventListener("change", async () => {
    const files = [...el.mediaInput.files];
    el.mediaInput.value = "";
    await importFiles(files);
  });

  const toCut = (direction) => {
    const cuts = [0, ...E.videoLayout(project).map((c) => c.end), total()];
    seek(direction < 0 ? Math.max(0, ...cuts.filter((t) => t < time - 0.05)) : Math.min(total(), ...cuts.filter((t) => t > time + 0.05)));
  };
  const togglePlay = () => (playing ? pause() : play());

  el.edPlay.addEventListener("click", togglePlay);
  el.edPrev.addEventListener("click", () => toCut(-1));
  el.edNext.addEventListener("click", () => toCut(1));
  el.toolsSplit.addEventListener("click", split);
  el.toolsDelete.addEventListener("click", removeSelected);
  el.toolsCopy.addEventListener("click", duplicate);
  el.toolsUndo.addEventListener("click", () => travel(-1));
  el.toolsRedo.addEventListener("click", () => travel(1));
  el.zoomIn.addEventListener("click", () => setZoom(scale() * 1.5));
  el.zoomOut.addEventListener("click", () => setZoom(scale() / 1.5));
  el.zoomFit.addEventListener("click", () => setZoom(0));
  el.edFormat.addEventListener("change", () => { project.format = el.edFormat.value; el.edFormat.blur(); commit(); });
  el.edDeviceKind.value = "none";
  el.edDeviceKind.addEventListener("change", () => { el.edDeviceKind.blur(); layoutPreview(); });
  el.edFull.addEventListener("click", () => {
    if (document.fullscreenElement) document.exitFullscreen();
    else el.edWrap.requestFullscreen?.().catch(() => {});
  });

  document.addEventListener("keydown", (e) => {
    if (Snip.mode !== "edit" || Snip.anyDialogOpen() || e.altKey) return;
    if (["TEXTAREA", "SELECT", "INPUT"].includes(e.target.tagName)) {
      if (e.key === "Escape" || (e.key === "Enter" && e.target.tagName === "INPUT")) e.target.blur();
      return;
    }
    const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    const actions = e.ctrlKey || e.metaKey
      ? { z: () => travel(e.shiftKey ? 1 : -1), y: () => travel(1), d: duplicate }
      : {
        " ": togglePlay, s: split, f: saveFrame, Delete: removeSelected, Backspace: removeSelected,
        ArrowLeft: () => seek(time - (e.shiftKey ? 5 : 1)), ArrowRight: () => seek(time + (e.shiftKey ? 5 : 1)),
        ",": () => { pause(); seek(time - FRAME); }, ".": () => { pause(); seek(time + FRAME); },
        Home: () => seek(0), End: () => seek(total()), Escape: () => select(null),
      };
    if (actions[key]) { e.preventDefault(); actions[key](); }
  });

  // ---------- saving ----------

  const projectName = () => Snip.safeFileName(el.projectName.value.trim() || "My reel");

  async function saveFrame() {
    if (!total()) return;
    pause();
    const now = E.clipAt(E.videoLayout(project), time), source = now && pictureOf(now.item);
    if (now && !source) return toast("Wait for the picture to load.", true);
    const canvas = makeCanvas(...outputSize());
    E.renderFrame(canvas.getContext("2d"), project, time, now?.item, source, canvas.width, canvas.height);
    try {
      Snip.download(await Snip.canvasBlob(canvas, "png"), `${projectName()} ${Snip.fileTime(time, true)}.png`);
      toast(`Saved the frame at ${formatTime(time)} (${canvas.width} × ${canvas.height}).`);
    } catch (err) {
      toast(`Could not save the frame: ${err.message || err}`, true);
    }
  }
  el.edFrame.addEventListener("click", saveFrame);

  const renderFormat = () => el.dlgRender.querySelector('input[name="render-format"]:checked').value;
  const renderShort = () => Number(el.renderSize.value) || undefined;

  function updateRenderSummary() {
    el.renderSummary.textContent = `${E.frameSize(project, media, renderShort()).join(" × ")} pixels, ${formatLength(total())}.`;
  }
  el.renderSize.addEventListener("change", updateRenderSummary);
  el.edExport.addEventListener("click", () => {
    pause();
    updateRenderSummary();
    el.dlgRender.showModal();
  });

  el.btnRender.addEventListener("click", async () => {
    el.dlgRender.close();
    const container = renderFormat(), name = `${projectName()}.${container}`, job = Snip.startJob();
    job.step(name, "Exporting");
    try {
      const result = await E.exportProject(project, media, {
        container, quality: el.renderQuality.value, short: renderShort(), fps: Number(el.renderFps.value),
      }, job);
      if (!result) return toast("Export cancelled.");
      Snip.download(result.buffer, name);
      exported = true;
      if (result.audioLost) toast("Exported, but this browser could not process some of the sound. Try the other format.", true);
      else toast("Video exported.");
    } catch (err) {
      console.error(err);
      toast(`Export failed: ${err.message || err}`, true);
    } finally {
      job.end();
    }
  });

  // Projects are not saved, so ask before closing the page with unexported work.
  window.addEventListener("beforeunload", (e) => {
    if (!exported && total()) { e.preventDefault(); e.returnValue = ""; }
  });

  // ---------- modes ----------

  Snip.modes.edit = {
    enter() { el.montage.hidden = el.projectName.hidden = el.edExport.hidden = false; render(); },
    leave() { pause(); el.montage.hidden = el.projectName.hidden = el.edExport.hidden = true; },
  };
  Snip.editor = { addClips, importFiles };
  showPanel("media");
})();
