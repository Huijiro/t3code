// oxlint-disable effecttsgo/node-builtin-import -- tmux is asked about once, at startup, outside any Effect runtime
import * as NodeChildProcess from "node:child_process";
import jpeg from "jpeg-js";
import { PNG } from "pngjs";
import { createImage, drawImage, type Frame, type Image, type Rect } from "tui";

export type Picture =
  | { readonly state: "loading" }
  | { readonly state: "ready"; readonly image: Image }
  | { readonly state: "failed" };

/** Past this many pixels on a side an image is scaled down first: a pane is never that sharp. */
const MAX_SIDE = 1024;
const KEPT = 40;

const LOADING: Picture = { state: "loading" };
const FAILED: Picture = { state: "failed" };

/** Images by key, newest last, so the oldest goes first when there are too many. */
const pictures = new Map<string, Picture>();

/** The image under `key`, loading it the first time it's asked for and calling `done` once it's in. */
export function picture(key: string, load: () => Promise<Uint8Array>, done: () => void): Picture {
  const known = pictures.get(key);
  if (known) {
    pictures.delete(key);
    pictures.set(key, known);
    return known;
  }
  pictures.set(key, LOADING);
  while (pictures.size > KEPT) pictures.delete(pictures.keys().next().value!);
  load()
    .then((bytes) => {
      if (pictures.has(key)) pictures.set(key, { state: "ready", image: decode(bytes) });
    })
    .catch(() => {
      if (pictures.has(key)) pictures.set(key, FAILED);
    })
    .finally(done);
  return LOADING;
}

/** A PNG or a JPEG, told apart by their first bytes rather than by a name that may lie. */
function decode(bytes: Uint8Array): Image {
  const png = bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  const jpg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (!png && !jpg) throw new Error("Only PNG and JPEG images can be drawn.");
  const decoded = png
    ? PNG.sync.read(Buffer.from(bytes))
    : jpeg.decode(bytes, { useTArray: true, formatAsRGBA: true, maxMemoryUsageInMB: 256 });
  return scaled(decoded.data, decoded.width, decoded.height);
}

/** Pixels no larger than a pane can show sharp, averaged down from the source. */
function scaled(data: Uint8Array, sourceWidth: number, sourceHeight: number): Image {
  const step = Math.ceil(Math.max(sourceWidth, sourceHeight) / MAX_SIDE);
  if (step <= 1) return createImage(new Uint8Array(data), sourceWidth, sourceHeight);
  // Each pixel kept is the average of the `step` × `step` block it stands for.
  const width = Math.floor(sourceWidth / step);
  const height = Math.floor(sourceHeight / step);
  const out = new Uint8Array(width * height * 4);
  const area = step * step;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let dy = 0; dy < step; dy++) {
        let i = ((y * step + dy) * sourceWidth + x * step) * 4;
        for (let dx = 0; dx < step; dx++, i += 4) {
          r += data[i]!;
          g += data[i + 1]!;
          b += data[i + 2]!;
          a += data[i + 3]!;
        }
      }
      const o = (y * width + x) * 4;
      out[o] = r / area;
      out[o + 1] = g / area;
      out[o + 2] = b / area;
      out[o + 3] = a / area;
    }
  }
  return createImage(out, width, height);
}

/**
 * Whether tmux can pass kitty graphics through to the terminal around it. tui 0.4.1 turns images
 * off under tmux and never wraps them for passthrough, so this does both until tui does.
 */
const tmuxPassthrough = (() => {
  if (!process.env.TMUX || !/^(truecolor|24bit)$/.test(process.env.COLORTERM ?? "")) return false;
  const pane = process.env.TMUX_PANE ? ["-t", process.env.TMUX_PANE] : [];
  const ask = (command: string, ...args: string[]) => {
    try {
      return NodeChildProcess.execFileSync("tmux", [command, ...pane, ...args], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 1000,
      }).trim();
    } catch {
      return "";
    }
  };
  return (
    /^xterm-(kitty|ghostty)$/.test(ask("display", "-p", "#{client_termname}")) &&
    /^(on|all)$/.test(ask("show", "-Apv", "allow-passthrough"))
  );
})();

/** Draws an image, through tmux to the terminal around it when tmux lets it. */
export function drawPicture(frame: Frame, rect: Rect, image: Image) {
  if (!tmuxPassthrough) return drawImage(frame, rect, image);
  frame.graphics = true;
  const from = frame.graphicsOut.length;
  drawImage(frame, rect, image);
  for (let at = from; at < frame.graphicsOut.length; at++) {
    frame.graphicsOut[at] = throughTmux(frame.graphicsOut[at]!);
  }
}

/** Each kitty escape (ESC _ … ESC \\) in its own tmux passthrough, its ESCs doubled. */
function throughTmux(bytes: Uint8Array): Uint8Array {
  const open = [27, 80, 116, 109, 117, 120, 59];
  const out: number[] = [];
  let inside = false;
  for (let at = 0; at < bytes.length; at++) {
    const byte = bytes[at]!;
    if (!inside) {
      out.push(...open);
      inside = true;
    }
    if (byte === 27) out.push(27);
    out.push(byte);
    if (byte === 92 && bytes[at - 1] === 27) {
      out.push(27, 92);
      inside = false;
    }
  }
  return Uint8Array.from(out);
}
