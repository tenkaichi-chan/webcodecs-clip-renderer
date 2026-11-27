// webcodecs-clip-renderer
// Cut a clip out of an MP4/MOV in the browser and re-render it (vertical crop, captions, anything you
// can draw on a canvas) frame by frame with WebCodecs. Unlike MediaRecorder it doesn't play the video in
// real time, so it stays smooth when the tab is in the background, the window is covered, or the
// computer is slow. Nothing is uploaded.
//
// Needs mp4box.js (window.MP4Box + window.DataStream) and mp4-muxer (window.Mp4Muxer), or pass them in
// as options. MIT licence.

const US = 1e6;

/** True if this browser has everything renderClip needs. */
export function isSupported() {
  return typeof window !== "undefined" && !!(window.VideoDecoder && window.VideoEncoder && window.AudioDecoder &&
    window.AudioEncoder && window.VideoFrame && window.AudioData && "ondequeue" in VideoEncoder.prototype);
}

/** Read a file's track index only (no full decode). Reuse the result for several clips from one file. */
export async function openMp4(file, { MP4Box = globalThis.MP4Box } = {}) {
  if (!MP4Box) throw new Error("mp4box.js isn't loaded");
  const mp = MP4Box.createFile();
  mp.discardMdatData = true;
  let info = null, err = null;
  mp.onReady = i => { info = i; };
  mp.onError = e => { err = e; };
  const CHUNK = 4 * 1048576;
  let pos = 0, guard = 0;
  while (!info && !err && pos < file.size && guard++ < 20000) {
    const buf = await file.slice(pos, Math.min(file.size, pos + CHUNK)).arrayBuffer();
    buf.fileStart = pos;
    const next = mp.appendBuffer(buf);
    pos = typeof next === "number" && next > pos ? next : pos + buf.byteLength;
  }
  if (!info) throw new Error(err ? String(err) : "No MP4 index found (is this an MP4 or MOV?)");
  const video = info.videoTracks[0];
  if (!video) throw new Error("No video track");
  const m = video.matrix || [];
  if (m[1] || m[3]) throw new Error("Rotated video isn't supported yet");
  return { file, mp, info, video, audio: info.audioTracks[0] || null, duration: info.duration / info.timescale };
}

function trackDescription(mp, id, isAudio, DataStream) {
  for (const e of mp.getTrackById(id).mdia.minf.stbl.stsd.entries) {
    if (isAudio) { try { const d = e.esds.esd.descs[0].descs[0].data; if (d) return d; } catch (_) {} continue; }
    const box = e.avcC || e.hvcC || e.vpcC || e.av1C;
    if (box) { const s = new DataStream(undefined, 0, DataStream.BIG_ENDIAN); box.write(s); return new Uint8Array(s.buffer, 8); }
  }
  return undefined;
}

async function firstSupported(Cls, configs) {
  for (const c of configs) { try { if ((await Cls.isConfigSupported(c)).supported) return c; } catch (_) {} }
  return null;
}

/** Default draw: fill the canvas with the centre of the frame (cover crop). */
export function coverCrop(ctx, frame, t, { width, height }) {
  const vw = frame.displayWidth, vh = frame.displayHeight, s = Math.max(width / vw, height / vh);
  ctx.drawImage(frame, (width - vw * s) / 2, (height - vh * s) / 2, vw * s, vh * s);
}

/**
 * Render [start, start+duration) of an MP4/MOV into a new H.264/AAC MP4.
 * @param {File|Blob|object} source  a File/Blob, or the object returned by openMp4
 * @param {object} o
 * @param {number} o.start           seconds
 * @param {number} o.duration        seconds
 * @param {number} [o.width=1080]    output width (even number)
 * @param {number} [o.height=1920]   output height (even number)
 * @param {number} [o.fps=30]
 * @param {number} [o.bitrate]       video bits per second (default 8 Mbps at 1080p, 5 Mbps below)
 * @param {boolean} [o.audio=true]   keep the original sound
 * @param {(ctx, frame, t, info) => void} [o.draw]  draw one output frame; t = seconds into the clip
 * @param {(fraction: number) => void} [o.onProgress]
 * @param {HTMLCanvasElement|OffscreenCanvas} [o.canvas]  canvas to draw on (shows progress live)
 * @returns {Promise<Blob>} video/mp4
 */
export async function renderClip(source, o) {
  const MP4Box = o.MP4Box || globalThis.MP4Box, Mp4Muxer = o.Mp4Muxer || globalThis.Mp4Muxer, DataStream = o.DataStream || globalThis.DataStream;
  if (!Mp4Muxer) throw new Error("mp4-muxer isn't loaded");
  if (!isSupported()) throw new Error("This browser doesn't support WebCodecs (try Chrome or Edge)");
  const src = source && source.mp ? source : await openMp4(source, { MP4Box });
  const { file, mp, video: vt, audio: at } = src;
  const W = o.width || 1080, H = o.height || 1920, FPS = o.fps || 30;
  const start = o.start, len = o.duration, end = start + len;
  if (!(len > 0)) throw new Error("duration must be > 0");
  const draw = o.draw || coverCrop;
  const canvas = o.canvas || (typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(W, H) : Object.assign(document.createElement("canvas"), { width: W, height: H }));
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext("2d");

  // pick samples: video from the keyframe before the clip, audio inside it
  const sec = s => s.cts / s.timescale;
  const vs = mp.getTrackById(vt.id).samples;
  let i0 = 0;
  for (let i = 0; i < vs.length; i++) { if (sec(vs[i]) > start) break; if (vs[i].is_sync) i0 = i; }
  let i1 = i0;
  while (i1 < vs.length && vs[i1].dts / vs[i1].timescale <= end + 0.5) i1++;
  const vSel = vs.slice(i0, i1);
  const aSel = at && o.audio !== false ? mp.getTrackById(at.id).samples.filter(s => sec(s) >= start - 0.05 && sec(s) < end) : [];
  if (!vSel.length) throw new Error("No video frames in that range");
  const all = vSel.concat(aSel);
  const lo = Math.min(...all.map(s => s.offset)), hi = Math.max(...all.map(s => s.offset + s.size));
  const chunk = hi - lo <= 400 * 1048576 ? await file.slice(lo, hi).arrayBuffer() : null;
  const bytes = async s => chunk ? new Uint8Array(chunk, s.offset - lo, s.size) : new Uint8Array(await file.slice(s.offset, s.offset + s.size).arrayBuffer());

  // codec callbacks wake the loop (no timers, so background tabs aren't throttled)
  let wake = null, failure = null;
  const kick = () => { if (wake) { const w = wake; wake = null; w(); } };
  const sleep = () => new Promise(r => { wake = r; });
  const fail = e => { failure = failure || e; kick(); };

  const vcfg = { codec: vt.codec, codedWidth: vt.video.width, codedHeight: vt.video.height, description: trackDescription(mp, vt.id, false, DataStream) };
  if (!(await VideoDecoder.isConfigSupported(vcfg)).supported) throw new Error("Can't decode " + vt.codec);
  const bitrate = o.bitrate || (W * H >= 1920 * 1080 ? 8e6 : 5e6);
  const ecfg = await firstSupported(VideoEncoder, ["avc1.640028", "avc1.4d0028", "avc1.42e028"].map(codec => ({ codec, width: W, height: H, bitrate, framerate: FPS, avc: { format: "avc" } })));
  if (!ecfg) throw new Error("No H.264 encoder for " + W + "x" + H);

  // audio: decode the clip's samples, shift to t=0, re-encode as AAC
  let acfg = null; const audioOut = [];
  if (aSel.length) {
    const dcfg = { codec: at.codec, sampleRate: at.audio.sample_rate, numberOfChannels: at.audio.channel_count, description: trackDescription(mp, at.id, true, DataStream) };
    const okDec = (await AudioDecoder.isConfigSupported(dcfg).catch(() => ({}))).supported;
    acfg = okDec ? await firstSupported(AudioEncoder, [{ codec: "mp4a.40.2", sampleRate: dcfg.sampleRate, numberOfChannels: dcfg.numberOfChannels, bitrate: 160000 }]) : null;
    if (acfg) {
      const decoded = [];
      const adec = new AudioDecoder({ output: d => decoded.push(d), error: fail });
      adec.configure(dcfg);
      for (const s of aSel) adec.decode(new EncodedAudioChunk({ type: "key", timestamp: Math.round(sec(s) * US), duration: Math.round(s.duration / s.timescale * US), data: await bytes(s) }));
      await adec.flush(); adec.close();
      if (failure) throw failure;
      for (const d of decoded) {
        const ts = d.timestamp - Math.round(start * US);
        if (ts < 0 || ts >= len * US) { d.close(); continue; }
        const n = d.numberOfFrames, ch = d.numberOfChannels, buf = new Float32Array(n * ch);
        for (let c = 0; c < ch; c++) d.copyTo(buf.subarray(c * n, (c + 1) * n), { planeIndex: c, format: "f32-planar" });
        audioOut.push(new AudioData({ format: "f32-planar", sampleRate: d.sampleRate, numberOfFrames: n, numberOfChannels: ch, timestamp: ts, data: buf }));
        d.close();
      }
    }
  }

  const target = new Mp4Muxer.ArrayBufferTarget();
  const muxer = new Mp4Muxer.Muxer({ target, fastStart: "in-memory", firstTimestampBehavior: "cross-track-offset",
    video: { codec: "avc", width: W, height: H, frameRate: FPS },
    audio: acfg ? { codec: "aac", sampleRate: acfg.sampleRate, numberOfChannels: acfg.numberOfChannels } : undefined });
  if (acfg) {
    const aenc = new AudioEncoder({ output: (c, meta) => muxer.addAudioChunk(c, meta), error: fail });
    aenc.configure(acfg);
    for (const d of audioOut) { aenc.encode(d); d.close(); }
    await aenc.flush(); aenc.close();
    if (failure) throw failure;
  }

  const frames = [];
  const vdec = new VideoDecoder({ output: f => { frames.push(f); kick(); }, error: fail });
  vdec.ondequeue = kick; vdec.configure(vcfg);
  const venc = new VideoEncoder({ output: (c, meta) => muxer.addVideoChunk(c, meta), error: fail });
  venc.ondequeue = kick; venc.configure(ecfg);

  let si = 0, decDone = false, flushing = false;
  const feed = async () => {
    while (si < vSel.length && vdec.decodeQueueSize < 6 && frames.length < 12) {
      const s = vSel[si++];
      vdec.decode(new EncodedVideoChunk({ type: s.is_sync ? "key" : "delta", timestamp: Math.round(sec(s) * US), duration: Math.round(s.duration / s.timescale * US), data: await bytes(s) }));
    }
    if (si >= vSel.length && !flushing) { flushing = true; vdec.flush().then(() => { decDone = true; kick(); }, fail); }
  };
  const info = { width: W, height: H, fps: FPS, duration: len, start };
  const N = Math.max(1, Math.round(len * FPS));
  try {
    for (let k = 0; k < N; k++) {
      const tUs = Math.round((start + k / FPS) * US);
      for (;;) {
        if (failure) throw failure;
        while (frames.length >= 2 && frames[1].timestamp <= tUs) frames.shift().close();
        if (frames.length >= 2 || (decDone && frames.length)) break;
        if (decDone) throw new Error("Ran out of frames");
        await feed();
        if (frames.length >= 2 || decDone || failure) continue;
        await sleep();
      }
      ctx.save(); ctx.fillStyle = "#000"; ctx.fillRect(0, 0, W, H);
      draw(ctx, frames[0], k / FPS, info);
      ctx.restore();
      const vf = new VideoFrame(canvas, { timestamp: Math.round(k * US / FPS), duration: Math.round(US / FPS) });
      venc.encode(vf, { keyFrame: k % (FPS * 2) === 0 });
      vf.close();
      while (venc.encodeQueueSize > 4 && !failure) await sleep();
      if (o.onProgress && k % 6 === 0) o.onProgress(k / N);
    }
    await venc.flush();
    if (failure) throw failure;
  } finally {
    frames.forEach(f => f.close());
    try { vdec.close(); } catch (_) {}
    try { venc.close(); } catch (_) {}
  }
  muxer.finalize();
  if (o.onProgress) o.onProgress(1);
  return new Blob([target.buffer], { type: "video/mp4" });
}
