# ✂️ Snipreel

**Cut long videos into short clips and edit them, right in your browser.** Record one long take and mark the moments you want. Export each one as its own file, or put them together with text and music, ready for Instagram Reels, TikTok, YouTube Shorts and other social apps.

The app has two modes, and you can switch at any time:

- **Cut** finds clips in one long video.
- **Edit** joins clips, images, text and sound on a timeline.

- **Nothing is uploaded.** The video never leaves your computer.
- **No install, no server, no account.** It's a single web page. Open `index.html` and start.
- **Handles long files.** The video is read in pieces as needed, not loaded into memory all at once.
- **Clips can be any length.** Mark start and end points by hand, or split the whole video automatically.
- **Any shape.** Turn a landscape video into 9:16, 4:5, 1:1 or 16:9: crop it, or put it on a blurred background.
- **Images too.** Save the current frame, or one frame every few seconds.
- **Device preview.** See the video inside a phone or a laptop. The device is never exported.
- **Fast export.** Clips are re-encoded with your browser's hardware video encoder (WebCodecs), usually much faster than real time.
- **Light and dark theme.** It follows your system setting, and you can switch with the button in the top bar.

## Cut mode

1. Open the app (see below) and drop a video onto the page.
2. Make clips:
   - **By hand:** play or scrub the video, press <kbd>I</kbd> to set the start and <kbd>O</kbd> to set the end, then press <kbd>Enter</kbd> to add the clip.
   - **Automatically:** click **Auto-split**, pick a clip length (for example 30 s) and confirm. Under "Overlapping clips" you can make clips overlap.
3. Click a clip in the list to edit it: rename it (the name becomes the file name), type exact times, or set the start or end to the current position. ▶ plays the clip in a loop.
4. Export one clip with its ⬇ button, or every clip with **Export all**. Choose MP4 or WebM and the quality. In Chrome and Edge, **Export all** asks for a folder and writes the files there.

**Format, position and images.** Choose a format above the video, then drag the picture to choose what stays in the frame. If a clip is selected, only that clip moves. **Save frame** saves the current picture, and the button next to it saves many frames at once. Both use the format you chose; with *Original* you get the frames at full size.

**Send to the editor** with the layers button of a clip, or with **Send all to the editor**. The clips stay linked to the whole video, so you can still make them longer there.

Your clips are saved in the browser for each video file. Open the same file later and they come back.

## Edit mode

1. Import videos, images and audio, or send clips from Cut mode. Click a file to add it to the timeline.
2. Drag clips to change their order, drag their edges to trim them, and press <kbd>S</kbd> to split at the playhead. Text and sound can go anywhere, and overlapping ones get their own row.
3. Select something to change its properties: fit, scale, position, opacity, volume, fades, text style and so on. You can also drag the picture or the text on the preview.
4. Click **Export video** and choose the format, size, frame rate and quality.

The video track decides how long the result is. **Projects are not saved:** each time you open the page you start a new one.

### Keyboard shortcuts

| Key | Action |
| --- | --- |
| <kbd>Space</kbd> | Play / pause |
| <kbd>I</kbd> / <kbd>O</kbd> | Set clip start / end at the current position |
| <kbd>Enter</kbd> | Add the marked clip |
| <kbd>F</kbd> | Save the current frame as an image |
| <kbd>←</kbd> / <kbd>→</kbd> | Back / forward 1 s (with <kbd>Shift</kbd>: 5 s) |
| <kbd>,</kbd> / <kbd>.</kbd> | Back / forward one frame |
| <kbd>Del</kbd> | Remove the selected clip |
| <kbd>Esc</kbd> | Clear the marks, deselect and stop the preview loop |

Only in Edit mode:

| Key | Action |
| --- | --- |
| <kbd>S</kbd> | Split at the playhead |
| <kbd>Ctrl</kbd>+<kbd>Z</kbd> | Undo (with <kbd>Shift</kbd>: redo) |
| <kbd>Ctrl</kbd>+<kbd>D</kbd> | Duplicate the selected item |
| <kbd>Home</kbd> / <kbd>End</kbd> | Go to the start / end |

## Running it

- **Online:** enable GitHub Pages for this repository (Settings → Pages → Deploy from branch → `main` / root). The app is then at `https://<user>.github.io/<repo>/`.
- **Offline:** download the repository and double-click `index.html`. Everything it needs is in the folder, so no internet connection is required.

There is no build step and nothing to install. To change the app, edit the HTML, CSS or JavaScript files and reload the page.

## Browser support

Use a recent **Chrome** or **Edge** for the best results. **Firefox** and **Safari** also work if they support [WebCodecs](https://caniuse.com/webcodecs) and the video's codec. A browser can only cut a video that it can also play.

The audio in exported MP4 files is AAC when the browser can encode AAC (Chrome and Edge on Windows and macOS). Otherwise it is Opus, for example in Chrome on Linux. Most apps accept both.

## How it works

The app is plain HTML, CSS and JavaScript, with no framework. Video cutting is handled by [Mediabunny](https://mediabunny.dev), a pure-JavaScript media toolkit. A copy is included in `vendor/` under the MPL-2.0 license (see `vendor/MEDIABUNNY-LICENSE.txt`). To update it, download `dist/bundles/mediabunny.min.cjs` from the [npm package](https://www.npmjs.com/package/mediabunny) and save it as `vendor/mediabunny.min.js`.

```
index.html   page layout
style.css    shared styles and Cut mode
editor.css   Edit mode styles
common.js    code shared by both modes: drawing, formats, saving files
app.js       Cut mode
engine.js    Edit mode: draws and exports a project
editor.js    Edit mode: timeline, playback and properties
vendor/      Mediabunny (video reading, encoding, MP4/WebM writing)
```

## License

MIT © [davidebonav](https://github.com/davidebonav). See [LICENSE](LICENSE). Icons from [Lucide](https://lucide.dev) (ISC).
