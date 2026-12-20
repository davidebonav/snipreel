# ✂️ Snipreel

**Cut long videos into short clips, right in your browser.** Record one long take, then mark the moments you want and export each one as its own file, ready for Instagram Reels, TikTok, YouTube Shorts and other social apps.

- **Nothing is uploaded.** The video never leaves your computer.
- **No install, no server, no account.** It's a single web page. Open `index.html` and start.
- **Handles long files.** The video is read in pieces as needed, not loaded into memory all at once.
- **Clips can be any length.** Mark start and end points by hand, or split the whole video automatically.
- **Fast export.** Clips are re-encoded with your browser's hardware video encoder (WebCodecs), usually much faster than real time.
- **Light and dark theme.** It follows your system setting, and you can switch with the button in the top bar.

## How to use it

1. Open the app (see below) and drop a video onto the page.
2. Make clips:
   - **By hand:** play or scrub the video, press <kbd>I</kbd> to set the start and <kbd>O</kbd> to set the end, then press <kbd>Enter</kbd> to add the clip.
   - **Automatically:** click **Auto-split**, pick a clip length (for example 30 s) and confirm. Under "Overlapping clips" you can make clips overlap.
3. Click a clip in the list to edit it: rename it (the name becomes the file name), type exact times, or set the start or end to the current position. ▶ plays the clip in a loop.
4. Export one clip with its ⬇ button, or every clip with **Export all**. Choose MP4 or WebM and the quality. In Chrome and Edge, **Export all** asks for a folder and writes the files there.

Your clips are saved in the browser for each video file. Open the same file later and they come back.

### Keyboard shortcuts

| Key | Action |
| --- | --- |
| <kbd>Space</kbd> | Play / pause |
| <kbd>I</kbd> / <kbd>O</kbd> | Set clip start / end at the current position |
| <kbd>Enter</kbd> | Add the marked clip |
| <kbd>←</kbd> / <kbd>→</kbd> | Back / forward 1 s (with <kbd>Shift</kbd>: 5 s) |
| <kbd>,</kbd> / <kbd>.</kbd> | Back / forward one frame |
| <kbd>Del</kbd> | Remove the selected clip |
| <kbd>Esc</kbd> | Clear the marks, deselect and stop the preview loop |

## Running it

- **Online:** enable GitHub Pages for this repository (Settings → Pages → Deploy from branch → `main` / root). The app is then at `https://<user>.github.io/<repo>/`.
- **Offline:** download the repository and double-click `index.html`. Everything it needs is in the folder, so no internet connection is required.

There is no build step and nothing to install. To change the app, edit `index.html`, `style.css` or `app.js` and reload the page.

## Browser support

Use a recent **Chrome** or **Edge** for the best results. **Firefox** and **Safari** also work if they support [WebCodecs](https://caniuse.com/webcodecs) and the video's codec. A browser can only cut a video that it can also play.

The audio in exported MP4 files is AAC when the browser can encode AAC (Chrome and Edge on Windows and macOS). Otherwise it is Opus, for example in Chrome on Linux. Most apps accept both.

## How it works

The app is plain HTML, CSS and JavaScript, with no framework. Video cutting is handled by [Mediabunny](https://mediabunny.dev), a pure-JavaScript media toolkit. A copy is included in `vendor/` under the MPL-2.0 license (see `vendor/MEDIABUNNY-LICENSE.txt`). To update it, download `dist/bundles/mediabunny.min.cjs` from the [npm package](https://www.npmjs.com/package/mediabunny) and save it as `vendor/mediabunny.min.js`.

```
index.html   page layout
style.css    styles
app.js       all the app logic
vendor/      Mediabunny (video reading, encoding, MP4/WebM writing)
```

## License

MIT © [davidebonav](https://github.com/davidebonav). See [LICENSE](LICENSE). Icons from [Lucide](https://lucide.dev) (ISC).
