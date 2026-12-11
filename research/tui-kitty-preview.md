# In-terminal preview pane via Kitty graphics: research notes

Ticket: [Research an in-terminal preview pane via Kitty graphics (#20)](https://github.com/Huijiro/t3code/issues/20), map [#10](https://github.com/Huijiro/t3code/issues/10).
Read against `tui@0.4.1` (`node_modules/.pnpm/tui@0.4.1/node_modules/tui/scriptc`) and this repo at `0acde588be`. Benchmarks: Node 26.7.0, Ryzen 5 5600 (12 threads), Linux, 2026-12-11.

## Answer

**Feasible, and cheaper than the ticket assumed.** tui already draws images through the kitty graphics protocol with Unicode placeholders, and falls back to half blocks everywhere else. A preview pane is a `PreviewStreamClient` (already shared in `client-runtime`), a JPEG decoder, and one small custom image primitive that sends frames by shared memory or temp file instead of base64. Dialogs, resizing and z-order come free, because placeholder cells are ordinary text.

The cost is in bytes, not CPU: tui's `updateImage` path re-sends the whole frame as base64 RGBA, about 4 MiB per frame for a 1280×800 pane. That rules out live video over SSH and is wasteful locally. Locally, the fix is `t=s`/`t=t` transmission, which kitty and Ghostty both implement.

## What tui already does

From `scriptc/draw/image.ts` and `scriptc/app/app.ts`:

- `createImage(pixels, w, h)` takes RGBA. `drawImage(frame, rect, image)`:
  - **With graphics:** sends `a=t,f=32,t=d` (direct, base64, 4096-byte chunks), then a virtual placement `a=p,U=1,c=,r=`. It fills `rect` with `U+10EEEE` plus row/column diacritics, with the image id in the 24-bit foreground color.
  - **Without graphics:** downsamples into a half-block canvas, so each cell is two pixels.
- `updateImage` marks the image unsent, so the next draw re-sends every pixel under the same id. `freeImage` sends `a=d,d=I`.
- Image data and placements go out inside the same synchronized update as the frame's cells (`app.ts:1072`), so a frame never shows a replaced but unplaced image.
- **Detection is environment-only** (`graphicsOf`): `TERM` must be `xterm-kitty` or `xterm-ghostty`, truecolor is required, and `TMUX` or `TERM=screen*` turns graphics off. There is no `a=q` query.
- **Placement limit:** 297 rows/columns (`DIACRITICS.length`), so a pane larger than that is clipped.
- `frame.cellSize` and `frame.pixelSize` come from `CSI 14t`/`CSI 16t`. The pane's size in device pixels is `rect.columns × cellSize.width` by `rect.rows × cellSize.height`, and that is what to pass to `setFrameCap` so the server never sends more pixels than the pane shows.
- **Mouse:** `?1003h ?1006h` (SGR, cell coordinates). `keys.ts` parses `x;y` as cells. Mode 1016 (pixels) is never enabled.
- **Keyboard:** flag 1 (disambiguate) by default; flags 27 (1|2|8|16: press/repeat/release, all keys as escapes, text) with `keyEvents`.

So `createImage` **speaks kitty (placeholders only), not Sixel or iTerm2.** Placement, moving, covering and deleting under the text grid are already solved:

- **Move:** draw the placeholders in another rect.
- **Resize:** a new `c`/`r` triggers a fresh `a=p`. The pixels are not re-sent.
- **A dialog on top:** its cells overwrite the placeholder cells, so that part of the image is gone. No z-index handling is needed.
- **Pane hidden:** stop drawing the placeholders, then `freeImage`.

## Terminal support

Checked in each terminal's source or docs (links in Sources).

| Terminal | Kitty graphics | Unicode placeholders | `t=s`/`t=t` (local) | Mouse 1016 (pixels) | Notes |
| --- | --- | --- | --- | --- | --- |
| kitty | yes (reference) | yes (0.28+) | yes | yes | |
| Ghostty | yes | yes | yes (file, temp file, shm) | yes | Also implements `a=f`/`a=c` animation frames |
| WezTerm | yes (`enable_kitty_graphics`) | **no** (no `U` key in its parser) | temp file; shm behind `kitty-shm` feature | yes | Last release 2024-02. tui's placeholder path renders nothing useful here, so it needs the fallback |
| Konsole | partial | **no** | **no** (anything but `t=d` → `ENOTSUPPORTED`) | not checked | Has Sixel and the kitty keyboard protocol |
| iTerm2 | kitty page lists it | not confirmed | not confirmed | not confirmed | Own `OSC 1337 File=`, which takes any macOS image format, so JPEG with no decode |
| foot, xterm, Windows Terminal | no | n/a | n/a | xterm yes | Sixel only |
| tmux 3.8a (current release, 2026-12-09) | no | passes through as text | n/a | **no** (no 1016 case in `input.c`) | `allow-passthrough on` lets `\ePtmux;…\e\\` reach the outer terminal (inner ESCs doubled) |
| tmux master (3.9, unreleased) | **native** ("receive and display images using the Kitty graphics protocol", `--enable-images`) | n/a | unknown | no | Changes the tmux answer once it ships |

**Under tmux today:** placeholders survive tmux because they are just text with a foreground color, which is why the protocol has them. The transmit and placement commands have to go through DCS passthrough, which needs the user to set `allow-passthrough on`. tui turns graphics off under `TMUX`, so tmux users get half blocks. Passthrough would be a later, opt-in extension; tmux 3.9's native support may make it unnecessary.

Sixel is not worth a path. It needs per-frame palette quantisation, tui doesn't speak it, and every Sixel-only terminal already gets half blocks.

## Frame cost (measured)

Throwaway benchmarks in the scratch space, not committed. The JPEGs are quality 70 (the server's `DEFAULT_QUALITY`) of page-like synthetic frames: a header, a sidebar, text, and a gradient. Real pages with photos compress worse than this.

| Frame | JPEG | sharp decode | base64 RGB (Buffer) | base64 size RGB (f=24) | zlib-1 + base64 | PNG-1 + base64 |
| --- | --- | --- | --- | --- | --- | --- |
| 800×500 | 49 KiB | 2.6 ms | 0.5 ms | 1.5 MiB | 5 ms → 324 KiB | 3.5 ms → 370 KiB |
| 1280×800 | 106 KiB | 4.3 ms | 0.5 ms | 3.9 MiB | 11 ms → 678 KiB | 6.7 ms → 781 KiB |
| 1920×1200 | 191 KiB | 7.3 ms | 1.4 ms | 8.8 MiB | 19 ms → 1.1 MiB | 12 ms → 1.3 MiB |
| 2560×1600 | 272 KiB | 10.4 ms | 2.4 ms | 15.6 MiB | 24 ms → 1.4 MiB | 14 ms → 1.6 MiB |

- **tui's own base64 loop** (pure JS, RGBA): 6.5 ms at 1280×800 and 21 ms at 2560×1600. `Buffer.toString("base64")` takes 0.9 and 4.4 ms. Writing the raw RGBA to `/dev/shm` takes 1.2 and 7.4 ms.
- **Decoder choice matters.** 960×1000 frame: pure-JS `jpeg-js` takes 84–94 ms per frame (about 10 fps at best, blocking the event loop), while `sharp` (libvips) takes 9–22 ms. sharp is a native dependency the TUI doesn't have yet (only `scripts/` and `apps/marketing` use it), which affects packaging ([#13](https://github.com/Huijiro/t3code/issues/13)).

**What this means:**

- **Client CPU is fine.** Decode plus transmit costs about 5–15 ms per frame at pane sizes, so 30 fps fits within a single core.
- **Local, direct base64 (tui as-is):** 4–9 MiB of escape bytes per frame. At the server's ~30 fps cap (`FRAME_INTERVAL_MS = 33`) that is 120–260 MiB/s through the pty, and the terminal must base64-decode and upload all of it. It works for a static page but wastes resources on scrolling and video.
- **Local, `t=s` shared memory or `t=t` temp file:** the escape is about 100 bytes, and the terminal reads the pixels straight from memory. This is the route kitty's spec recommends for local clients, and kitty and Ghostty both implement it.
- **Not measured:** the terminal's own ingest and GPU-upload time per frame. Validate it in kitty and Ghostty with the prototype before promising a frame rate.
- **Over SSH (later):** only `t=d` works. Even zlib or PNG is 0.3–1.5 MiB per frame, so a 50 Mbit/s link carries about 4–20 fps and a 10 Mbit/s link about 1–4 fps. To get further:
  - **Partial updates:** the protocol's `a=f` with `x,y,s,v` on the root frame (`r=1`) rewrites a sub-rectangle in place. Ghostty and WezTerm implement it. Server frames are full JPEGs, so the TUI would diff consecutive decoded frames by row to find the dirty rectangle. A caret blink or a small hover is then a few KiB; a scroll is still most of the frame.
  - **Fewer frames:** the server's ack window (`PreviewFrameWindow`) already sends one frame at a time on slow links, so a slow terminal naturally gets a lower frame rate instead of a backlog.
  - **Server-side PNG:** an alternative is letting the server send PNG (CDP `Page.startScreencast` accepts `format: "png"`) and passing it through as `f=100` without any client decode. That trades the native decoder for larger frames and Chromium-side PNG encode time, which wasn't measured.

## Input mapping

- **Pointer:** `PreviewStreamInput` takes page CSS px.
  - With SGR cell reports, map the cell centre: `x = (col − rect.x + 0.5) × cellW × (viewportW / framePixelW)`, and the same for `y`. The precision is one cell (about 8×16 device px), which is enough for clicking links, buttons and fields, scrolling (wheel → `wheel` with `deltaY = ±rows × cellH`) and coarse drags. It is too coarse for fine text selection or canvas drawing.
  - Pixel-precise input needs mode 1016, which kitty, Ghostty, WezTerm and xterm all implement. tui's `mouseKey` treats `x;y` as cells, though, and its hit-testing everywhere depends on that. Turning 1016 on would need a tui change that converts back to cells for everything except the preview. That is not worth it for v1.
  - tmux has no 1016 at all.
- **Keyboard:** the preview needs a "focus the page" mode, where keys go to the page until an escape chord, the same idea as the web panel's control.
  - With tui's default flag 1, the TUI can send printable characters as `text` input and map named keys (Enter, Backspace, arrows, Tab, Esc, modifiers) to `key` down+up pairs with `key`/`code`/`keyCode`.
  - With `keyEvents` (flags 27), real press/release and modifier-only keys are available. Use them when the terminal supports them, for games and shortcuts that care about held keys.
  - Inside tmux, tui gets legacy bytes (settled elsewhere), so Ctrl+Shift combinations and key release are lost. Acceptable for a local-first feature.
- **Everything else the web panel handles:** JS dialogs, `selectMenu`, file chooser, downloads and the URL bar come through the same `PreviewStreamClient` events. They become ordinary tui dialogs and inputs drawn over the image. Because the image sits in placeholder cells, those dialogs just cover it.

## Device panel

Same route. The device hub serves `stream.mjpeg` (`apps/server/src/device/DeviceHubProxy.ts`, `mjpegStillFrame.ts`), which is JPEG parts. The pane's input is "a stream of JPEG frames", so the decoder and transmit path are shared, and only the source and the input mapping (taps and swipes instead of mouse and keys) differ.

## Prior art

- **awrit** (Chromium/Electron via kitty graphics, BSD-3): closest to this design. Archived 2026-04-25 by its author, who cited lack of time and security issues. Proves the idea works in kitty, but there's no code worth taking.
- **Carbonyl** (patched Chromium, half blocks plus real text glyphs, BSD-3): 60 fps and 0% idle CPU because it hooks Chromium's software output device and gets text as text. It uses cell-coordinate SGR mouse and plain key bytes. Last push 2024-07. It's the reference for what the half-block fallback could become, but its trick needs a forked Chromium, which T3's server browser won't have.
- **Browsh** (headless Firefox plus WebExtension, text/blocks, LGPL-2.1): active. It optimises for SSH/mosh bandwidth by sending text rather than pixels.

None of them uses shared-memory transmission from a separate client process, so the local `t=s` path is unproven in prior art, though it is the medium the spec recommends.

## Recommendation

**Feasible. Build it as a later feature, local-only, for kitty and Ghostty first.**

Smallest first version:

1. A "Preview" pane in the TUI that opens the thread's existing preview tab through `createPreviewStreamClient` (already in `client-runtime`, no server changes). It calls `setFrameCap` to the pane's device-pixel size from `frame.cellSize`, and pauses the stream when the pane is hidden.
2. Decode each JPEG with sharp (or another native decoder) to RGB, keeping only the newest frame while one is being drawn, as `createPreviewFramePainter` already does on the web.
3. A small custom primitive next to tui's `drawImage`. It reuses tui's placeholder cells but transmits with `t=s` (POSIX shm) or `t=t` (a temp file whose name contains `tty-graphics-protocol`), `f=24`, under one fixed image id. Fall back to tui's own `t=d` path when the shm transmission gets an error reply. The current `graphicsOf` gate (kitty/Ghostty, not tmux) stays.
4. Input:
   - Clicks and wheel are mapped at cell precision.
   - A focus mode sends keys to the page, with a visible "Esc Esc to leave" hint.
   - Dialogs, select menus and the URL bar are tui overlays.
   - Downloads and file pickers say "open in the browser" for v1.

**Cost:**

- About 400–700 lines in `apps/tui`, plus a decoder dependency (sharp adds a native libvips binary to packaging; pure JS is too slow).
- Per frame: about 5–15 ms of TUI CPU and a few MiB of memory-to-memory copy. Network traffic is unchanged from the web panel.
- Unmeasured: terminal-side ingest time, which the prototype must check first.

**Fallback:**

- **Everywhere graphics are off** (tmux, WezTerm, Konsole, iTerm2, Sixel terminals, SSH): tui's built-in half-block rendering of the same frames at a low frame cap (e.g. `setFrameCap` to `columns × 2·rows` pixels). It's good enough to see that the page changed, plus an OSC 8 link that opens the preview in the web app.
- **Later:** pass-through for tmux users who set `allow-passthrough`, or tmux 3.9 native support; `t=d` with zlib and dirty rectangles for SSH. iTerm2's own protocol would also work, since it takes JPEG with no decode.

## Sources

- Kitty graphics protocol: https://sw.kovidgoyal.net/kitty/graphics-protocol/ (transmission media, local vs remote, Unicode placeholders, animation `a=f`/`a=c`, querying with `a=q`, implementers list).
- Kitty keyboard protocol: https://sw.kovidgoyal.net/kitty/keyboard-protocol/ (flags 1/2/4/8/16, push/pop).
- kitty mouse: `kitty/mouse.c` (`SGR_PIXEL_PROTOCOL`), https://github.com/kovidgoyal/kitty/blob/master/kitty/mouse.c
- Ghostty: https://ghostty.org/docs/features; `src/terminal/kitty/graphics_image.zig` (file, temp file and shm media), `graphics_unicode.zig` (placeholder `0x10EEEE`), `graphics_exec.zig` (animation frames), `src/terminal/modes.zig` (`mouse_format_sgr_pixels = 1016`), https://github.com/ghostty-org/ghostty
- WezTerm: `term/src/terminalstate/kitty.rs`, `wezterm-escape-parser/src/apc.rs` (no `U` key; shm behind `kitty-shm`), `term/src/terminalstate/mod.rs` (`SGRPixelsMouse`), https://github.com/wezterm/wezterm; https://wezterm.org/imgcat.html; https://wezterm.org/escape-sequences.html
- Konsole: `src/Vt102Emulation.cpp` (APC `G` handling, `ENOTSUPPORTED` for `t≠d`, Sixel, kitty keyboard), https://invent.kde.org/utilities/konsole
- iTerm2 images: https://iterm2.com/documentation-images.html
- xterm control sequences (1016 "SGR Mouse PixelMode", Sixel): https://invisible-island.net/xterm/ctlseqs/ctlseqs.html
- foot: https://codeberg.org/dnkl/foot
- tmux: https://raw.githubusercontent.com/tmux/tmux/master/tmux.1 (`allow-passthrough`), https://raw.githubusercontent.com/tmux/tmux/master/CHANGES (3.4 Sixel and passthrough `all`; 3.9 kitty images), `input.c` (mouse modes 1000–1006, no 1016); latest release 3.8a per GitHub releases.
- awrit: https://github.com/chase/awrit · Carbonyl: https://github.com/fathyb/carbonyl, https://fathy.fr/carbonyl · Browsh: https://github.com/browsh-org/browsh
- This repo: `packages/client-runtime/src/preview/serverBrowserStream.ts`, `apps/server/src/preview/ServerBrowserStream.ts` (`DEFAULT_QUALITY = 70`), `apps/server/src/preview/ServerBrowser.ts` (`Page.startScreencast` JPEG), `apps/server/src/preview/PreviewFrameWindow.ts`, `apps/server/src/device/DeviceHubProxy.ts`.
- tui 0.4.1: `scriptc/draw/image.ts`, `scriptc/app/app.ts` (`graphicsOf`, frame flush), `scriptc/terminal/terminal.ts` (mouse and keyboard modes), `scriptc/terminal/keys.ts`.
