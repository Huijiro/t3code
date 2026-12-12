import { PNG } from "pngjs";
import { createImage, type Image } from "tui";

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
      if (pictures.has(key)) pictures.set(key, { state: "ready", image: decodePng(bytes) });
    })
    .catch(() => {
      if (pictures.has(key)) pictures.set(key, FAILED);
    })
    .finally(done);
  return LOADING;
}

function decodePng(bytes: Uint8Array): Image {
  const png = PNG.sync.read(Buffer.from(bytes));
  const step = Math.ceil(Math.max(png.width, png.height) / MAX_SIDE);
  if (step <= 1) return createImage(new Uint8Array(png.data), png.width, png.height);
  // Each pixel kept is the average of the `step` × `step` block it stands for.
  const width = Math.floor(png.width / step);
  const height = Math.floor(png.height / step);
  const out = new Uint8Array(width * height * 4);
  const area = step * step;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let dy = 0; dy < step; dy++) {
        let i = ((y * step + dy) * png.width + x * step) * 4;
        for (let dx = 0; dx < step; dx++, i += 4) {
          r += png.data[i]!;
          g += png.data[i + 1]!;
          b += png.data[i + 2]!;
          a += png.data[i + 3]!;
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
