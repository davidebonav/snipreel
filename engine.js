/* Snipreel — the editor's engine: turns a project into pictures and sound.
 * The preview (editor.js) and the export both draw with renderFrame(), so they look the same.
 *
 * A project is plain data, which makes undo simple:
 *   format   "original", "9:16", …
 *   library  media ids shown in the media panel
 *   video    [{ id, mediaId, in, out, fit, x, y, scale, opacity, volume }]   played one after the other
 *   texts    [{ id, start, end, text, x, y, size, color, font, style }]
 *   audio    [{ id, mediaId, start, in, out, volume, fadeIn, fadeOut }]
 * Times are in seconds. x and y go from 0 to 1. Text size is in pixels on a 1080-pixel-wide frame. */
Snip.engine = (() => {
  "use strict";

  const { MB, clamp } = Snip;
  const SAMPLE_RATE = 48000;

  // ---------- timing ----------

  const lengthOf = (item) => (item.in !== undefined ? item.out - item.in : item.end - item.start);

  /** Video clips with their place on the timeline: [{ item, start, end }] */
  function videoLayout(project) {
    let t = 0;
    return project.video.map((item) => ({ item, start: t, end: (t += lengthOf(item)) }));
  }

  /** The video track decides the length. Without one, the last text or sound does. */
  function duration(project) {
    if (project.video.length) return project.video.reduce((sum, item) => sum + lengthOf(item), 0);
    return [...project.texts, ...project.audio].reduce((max, i) => Math.max(max, i.start + lengthOf(i)), 0);
  }

  /** The clip shown at time t. At the very end it is still the last one. */
  const clipAt = (layout, t) => layout.find((c) => t < c.end - 1e-6) || layout[layout.length - 1] || null;

  /** Volume of an audio item, `t` seconds after it starts, with its fades. */
  function gainAt(item, t) {
    const left = lengthOf(item) - t;
    const fadeIn = item.fadeIn ? clamp(t / item.fadeIn, 0, 1) : 1;
    const fadeOut = item.fadeOut ? clamp(left / item.fadeOut, 0, 1) : 1;
    return item.volume * fadeIn * fadeOut;
  }

  function frameSize(project, media, short) {
    const first = project.video[0] && media.get(project.video[0].mediaId);
    if (project.format !== "original") return Snip.outputSize(project.format, 1080, 1080, short || 1080);
    if (!first) return Snip.outputSize("9:16", 1080, 1080, short || 1080);
    // "Original" takes the shape of the first clip, and its size unless another one is asked for.
    const k = short ? short / Math.min(first.w, first.h) : 1;
    return Snip.outputSize("original", first.w * k, first.h * k);
  }

  // ---------- text ----------

  const FONTS = {
    sans: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
    serif: 'Georgia, "Times New Roman", serif',
    mono: "ui-monospace, Menlo, Consolas, monospace",
    impact: 'Impact, "Arial Narrow Bold", "Oswald", sans-serif',
  };

  /** Wraps a text and finds its box, in pixels of a W×H frame. */
  function layoutText(ctx, item, W, H) {
    const size = item.size * Math.min(W, H) / 1080;
    ctx.font = `${item.font === "impact" ? 400 : 700} ${size}px ${FONTS[item.font] || FONTS.sans}`;
    const maxWidth = W * 0.9, lines = [];
    for (const paragraph of item.text.split("\n")) {
      let line = "";
      for (const word of paragraph.split(" ")) {
        const longer = line ? `${line} ${word}` : word;
        if (line && ctx.measureText(longer).width > maxWidth) { lines.push(line); line = word; }
        else line = longer;
      }
      lines.push(line);
    }
    const lineHeight = size * 1.15, padding = item.style === "box" ? size * 0.3 : 0;
    const w = Math.max(size * 0.5, ...lines.map((l) => ctx.measureText(l).width)) + padding * 2;
    const h = lines.length * lineHeight + padding * 2;
    return { size, lines, lineHeight, padding, x: item.x * W - w / 2, y: item.y * H - h / 2, w, h };
  }

  function drawText(ctx, item, W, H) {
    if (!item.text.trim()) return;
    ctx.save();
    const box = layoutText(ctx, item, W, H);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    // Black on light colors, white on dark ones.
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(item.color.slice(i, i + 2), 16));
    const contrast = 0.299 * r + 0.587 * g + 0.114 * b > 110 ? "0,0,0" : "255,255,255";
    if (item.style === "box") {
      ctx.fillStyle = `rgba(${contrast},.72)`;
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(box.x, box.y, box.w, box.h, box.size * 0.22); else ctx.rect(box.x, box.y, box.w, box.h);
      ctx.fill();
    }
    box.lines.forEach((line, i) => {
      const x = item.x * W, y = box.y + box.padding + (i + 0.5) * box.lineHeight;
      if (item.style === "outline") {
        ctx.lineJoin = "round";
        ctx.lineWidth = box.size * 0.16;
        ctx.strokeStyle = `rgb(${contrast})`;
        ctx.strokeText(line, x, y);
      } else if (item.style === "shadow") {
        ctx.shadowColor = `rgba(${contrast},.6)`;
        ctx.shadowBlur = box.size * 0.18;
        ctx.shadowOffsetY = box.size * 0.04;
      }
      ctx.fillStyle = item.color;
      ctx.fillText(line, x, y);
    });
    ctx.restore();
  }

  /** Texts on screen at time t. The very end still shows the last moment, like clipAt(). */
  function textsAt(project, t) {
    t = Math.min(t, duration(project) - 0.001);
    return project.texts.filter((x) => t >= x.start && t < x.end);
  }

  /** Draws the project at time t. `source` is the current picture of `item`, the clip on screen. */
  function renderFrame(ctx, project, t, item, source, W, H) {
    Snip.clearFrame(ctx, W, H);
    if (item && source) Snip.drawLayer(ctx, source, W, H, item);
    for (const text of textsAt(project, t)) drawText(ctx, text, W, H);
  }

  // ---------- sound ----------

  /** Reads one item's sound piece by piece, so that long files do not fill the memory. */
  class SoundReader {
    constructor(media, item, start, gain) {
      Object.assign(this, { item, start, end: start + lengthOf(item), gain, chunks: [], input: Snip.openInput(media.file) });
    }

    async open() {
      const track = await this.input.getPrimaryAudioTrack();
      if (!track || !(await track.canDecode())) return false;
      this.rate = await track.getSampleRate();
      this.iterator = new MB.AudioBufferSink(track).buffers(this.item.in, this.item.out + 0.1);
      return true;
    }

    /** Adds this item's sound to left and right, which start at output sample `first`. */
    async mixInto(left, right, first) {
      const from = Math.max(first, Math.ceil(this.start * SAMPLE_RATE));
      const to = Math.min(first + left.length, Math.floor(this.end * SAMPLE_RATE));
      if (to <= from) return;
      const position = (n) => (n / SAMPLE_RATE - this.start + this.item.in) * this.rate;
      const lo = Math.floor(position(from)), hi = Math.ceil(position(to)) + 1;

      while (!this.finished && (!this.chunks.length || this.chunks[this.chunks.length - 1].end < hi)) {
        const { value, done } = await this.iterator.next();
        if (done) { this.finished = true; break; }
        const at = Math.round(value.timestamp * this.rate);
        this.chunks.push({ at, end: at + value.buffer.length, buffer: value.buffer });
      }
      this.chunks = this.chunks.filter((c) => c.end > lo);

      const l = new Float32Array(hi - lo + 1), r = new Float32Array(hi - lo + 1);
      for (const { at, end, buffer } of this.chunks) {
        const a = Math.max(at, lo), b = Math.min(end, hi + 1);
        if (b <= a) continue;
        const add = (target, channel, k) => {
          const data = buffer.getChannelData(channel);
          for (let i = a; i < b; i++) target[i - lo] += data[i - at] * k;
        };
        const n = buffer.numberOfChannels;
        add(l, 0, 1);
        add(r, n > 1 ? 1 : 0, 1);
        if (n >= 6) { // 5.1: fold the center and the surrounds into stereo
          add(l, 2, 0.707); add(r, 2, 0.707); add(l, 4, 0.707); add(r, 5, 0.707);
        }
      }
      for (let n = from; n < to; n++) {
        const p = position(n) - lo, i = Math.floor(p), k = p - i;
        const gain = this.gain(n / SAMPLE_RATE - this.start);
        left[n - first] += (l[i] + (l[i + 1] - l[i]) * k) * gain;
        right[n - first] += (r[i] + (r[i + 1] - r[i]) * k) * gain;
      }
    }

    close() {
      this.iterator?.return?.();
      this.input.dispose?.();
      this.chunks = [];
    }
  }

  /** Everything that can be heard, in order of appearance. */
  function soundItems(project, media) {
    const list = [];
    for (const { item, start } of videoLayout(project)) {
      const m = media.get(item.mediaId);
      if (m.hasAudio && item.volume > 0) list.push({ item, media: m, start, gain: () => item.volume });
    }
    for (const item of project.audio) {
      if (item.volume > 0) list.push({ item, media: media.get(item.mediaId), start: item.start, gain: (t) => gainAt(item, t) });
    }
    return list.sort((a, b) => a.start - b.start);
  }

  // ---------- export ----------

  /** Encodes the project. Returns { buffer, audioLost }, or null if it was cancelled. */
  async function exportProject(project, media, { container, quality, short, fps }, job) {
    const total = duration(project), frames = Math.max(1, Math.round(total * fps));
    const [W, H] = frameSize(project, media, short);
    const format = container === "webm" ? new MB.WebMOutputFormat() : new MB.Mp4OutputFormat({ fastStart: "in-memory" });
    const q = MB[Snip.QUALITIES[quality]];
    const codec = await MB.getFirstEncodableVideoCodec(format.getSupportedVideoCodecs(), { width: W, height: H, quality: q });
    if (!codec) throw new Error("This browser cannot encode this video size. Try a smaller size, the other format, or Chrome or Edge.");

    const canvas = Snip.makeCanvas(W, H), ctx = canvas.getContext("2d", { alpha: false });
    const target = new MB.BufferTarget(), output = new MB.Output({ format, target });
    const pictures = new MB.CanvasSource(canvas, { codec, quality: q });
    output.addVideoTrack(pictures, { frameRate: fps });

    const waiting = soundItems(project, media).filter((s) => s.start < total);
    let readers = [], sound = null, audioLost = false;
    if (waiting.length) {
      const audioCodec = await MB.getFirstEncodableAudioCodec(
        format.getSupportedAudioCodecs(), { numberOfChannels: 2, sampleRate: SAMPLE_RATE, quality: q });
      if (audioCodec) {
        sound = new MB.AudioSampleSource({ codec: audioCodec, quality: q });
        output.addAudioTrack(sound);
      } else audioLost = true;
    }

    const layout = videoLayout(project), totalSamples = Math.round(total * SAMPLE_RATE);
    let mixed = 0;   // output samples written so far
    async function mixUntil(seconds) {
      while (mixed < totalSamples && mixed / SAMPLE_RATE < seconds) {
        const n = Math.min(SAMPLE_RATE / 2, totalSamples - mixed), data = new Float32Array(n * 2);
        const left = data.subarray(0, n), right = data.subarray(n);
        while (waiting.length && waiting[0].start * SAMPLE_RATE < mixed + n) {
          const s = waiting.shift(), reader = new SoundReader(s.media, s.item, s.start, s.gain);
          readers.push(reader);
          if (!(await reader.open())) { audioLost = true; readers.pop(); reader.close(); }
        }
        for (const r of readers) await r.mixInto(left, right, mixed);
        readers = readers.filter((r) => r.end * SAMPLE_RATE > mixed + n || r.close());
        for (let i = 0; i < data.length; i++) data[i] = clamp(data[i], -1, 1);
        const sample = new MB.AudioSample({ data, format: "f32-planar", numberOfChannels: 2, sampleRate: SAMPLE_RATE, timestamp: mixed / SAMPLE_RATE });
        await sound.add(sample);
        sample.close();
        mixed += n;
      }
    }

    let finished = false;
    try {
      await output.start();
      let f = 0;
      const drawNext = async (item, source) => {
        const t = f / fps;
        if (sound) await mixUntil(t + 0.5);
        renderFrame(ctx, project, t, item, source, W, H);
        await pictures.add(t, 1 / fps);
        job.progress(++f / frames);
      };
      for (const clip of layout) {
        const m = media.get(clip.item.mediaId), times = [];
        const isLast = clip === layout[layout.length - 1];
        for (let n = f; n < frames && (isLast || n / fps < clip.end - 1e-6); n++) times.push(n / fps - clip.start + clip.item.in);
        if (!times.length) continue;
        if (m.kind === "image") {
          for (let i = 0; i < times.length && !job.cancelled; i++) await drawNext(clip.item, m.source);
        } else {
          for await (const { source } of Snip.framesAt(m.file, times)) {
            if (job.cancelled) break;
            await drawNext(clip.item, source);
          }
        }
        if (job.cancelled) return null;
      }
      while (f < frames) {   // a project with only text or sound
        if (job.cancelled) return null;
        await drawNext(null, null);
      }
      if (sound) await mixUntil(Infinity);
      if (job.cancelled) return null;
      await output.finalize();
      finished = true;
      return { buffer: target.buffer, audioLost };
    } finally {
      readers.forEach((r) => r.close());
      if (!finished) await output.cancel().catch(() => {});
    }
  }

  return { FONTS, lengthOf, videoLayout, duration, clipAt, gainAt, frameSize, layoutText, textsAt, renderFrame, exportProject };
})();
