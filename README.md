# webcodecs-clip-renderer

Cut a clip out of an MP4 **in the browser** and re-render it as a vertical 1080×1920 video (crop, captions, overlays, anything you can draw on a canvas), with the original sound. Nothing is uploaded.

It decodes and encodes **frame by frame with WebCodecs** instead of playing the video and recording it with `MediaRecorder`. That means:

- **smooth output even when the tab is in the background**, the window is covered or the computer is slow (real-time recording drops to a slideshow in those cases);
- often **faster than real time** (a 10 s 1080p clip renders in about 6 s on a normal laptop);
- a proper H.264/AAC MP4 that YouTube Shorts, TikTok and Reels accept.

Try the demo: open `index.html` from a local web server (`npx serve .`) in Chrome or Edge.

## Usage

```html
<script src="https://cdn.jsdelivr.net/npm/mp4box@0.5.2/dist/mp4box.all.min.js"></script>
<script src="https://cdn.jsdelivr.net/npm/mp4-muxer@5.2.2/build/mp4-muxer.js"></script>
<script type="module">
  import { renderClip, isSupported, coverCrop } from "./clip-renderer.js";

  const blob = await renderClip(file, {      // file = a File from <input type="file">
    start: 12, duration: 20,                 // seconds
    width: 1080, height: 1920, fps: 30,
    draw(ctx, frame, t, info) {              // called for every output frame
      coverCrop(ctx, frame, t, info);        // fill the canvas with the centre of the frame
      ctx.font = "900 90px system-ui"; ctx.fillStyle = "#fff"; ctx.textAlign = "center";
      ctx.fillText("WAIT FOR IT", info.width / 2, 300);
    },
    onProgress: p => console.log(Math.round(p * 100) + "%"),
  });
  // blob is a video/mp4: show it, or let the user download it
</script>
```

### API

| Function | What it does |
|---|---|
| `isSupported()` | `true` if the browser has WebCodecs (Chrome, Edge, recent Safari/Firefox) |
| `openMp4(file)` | Reads only the file's index. Pass the result to `renderClip` to cut several clips without re-reading. |
| `renderClip(source, options)` | Returns a `Promise<Blob>` (video/mp4) |
| `coverCrop(ctx, frame, t, info)` | Default `draw`: centre crop that fills the output |

`renderClip` options: `start`, `duration` (required), `width` (1080), `height` (1920), `fps` (30), `bitrate` (8 Mbps at 1080p), `audio` (true), `draw`, `onProgress`, `canvas` (to show the render live).

In `draw`, `frame` is a WebCodecs `VideoFrame`. Use `frame.displayWidth`/`displayHeight` for its size and draw it with `ctx.drawImage(frame, ...)`. `t` is seconds into the clip.

## Limits

- MP4 and MOV input (H.264, HEVC where the browser can decode it, AV1, VP9 in MP4). WebM isn't supported.
- Rotated phone videos (rotation metadata) throw an error; fall back to another method for those.
- Output is H.264 + AAC. If the browser can't encode AAC, `renderClip` throws.
- The clip's bytes are read into memory (fine for clips up to a few minutes).

## Credits

Built for [ReelMyGame](https://reelmygame.pages.dev), a free browser tool that turns gameplay recordings into Shorts. Uses [mp4box.js](https://github.com/gpac/mp4box.js) (BSD-3) for reading MP4s and [mp4-muxer](https://github.com/Vanilagy/mp4-muxer) (MIT) for writing them.

## Licence

MIT
