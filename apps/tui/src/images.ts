// oxlint-disable effecttsgo/node-builtin-import -- attached images are read from this computer's disk outside any Effect runtime
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
  type UploadChatImageAttachment,
} from "@t3tools/contracts";
import { t } from "gt-i18n";

/** An image on this computer, waiting in the message box to go out with the message. */
export interface LocalImage {
  readonly path: string;
  readonly name: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
}

const MIME_TYPES: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
};

export const isImagePath = (path: string) => NodePath.extname(path).toLowerCase() in MIME_TYPES;

/** A typed or pasted path: `~` expanded, relative to where `t3 tui` started. */
export const resolvePath = (path: string) =>
  NodePath.resolve(path === "~" || path.startsWith("~/") ? NodeOS.homedir() + path.slice(1) : path);

/** The image at a path, or why it can't be attached. */
export function localImage(path: string): LocalImage | string {
  const full = resolvePath(path);
  const mimeType = MIME_TYPES[NodePath.extname(full).toLowerCase()];
  if (!mimeType) return t`Only PNG, JPEG, GIF and WebP images can be attached.`;
  let sizeBytes: number;
  try {
    const stat = NodeFS.statSync(full);
    if (!stat.isFile()) return t`${{ name: NodePath.basename(full) }} isn't a file.`;
    sizeBytes = stat.size;
  } catch {
    return t`No file at ${{ path: full }}.`;
  }
  if (sizeBytes > PROVIDER_SEND_TURN_MAX_IMAGE_BYTES) {
    const megabytes = String(PROVIDER_SEND_TURN_MAX_IMAGE_BYTES / 1_000_000);
    return t`${{ name: NodePath.basename(full) }} is over ${{ megabytes }} MB.`;
  }
  return { path: full, name: NodePath.basename(full), mimeType, sizeBytes };
}

/**
 * Terminals paste a dropped file as its path: quoted, shell-escaped or as a file:// URL, one per
 * line or space-separated. The images, when every pasted path is one; otherwise null.
 */
export function pastedImages(text: string): ReadonlyArray<LocalImage> | null {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 4096) return null;
  const words =
    trimmed.match(/'[^']*'|"[^"]*"|file:\/\/\S+|(?:\\.|[^\s\\])+/g)?.map((word) => {
      const unquoted = /^(['"]).*\1$/.test(word) ? word.slice(1, -1) : word.replace(/\\(.)/g, "$1");
      return unquoted.startsWith("file://")
        ? decodeURIComponent(unquoted.slice("file://".length))
        : unquoted;
    }) ?? [];
  if (words.length === 0 || !words.every((word) => word.startsWith("/") || word.startsWith("~"))) {
    return null;
  }
  const images = words.map(localImage);
  return images.every((image) => typeof image !== "string") ? images : null;
}

/** Reads the images for sending; the server stores them before the turn starts. */
export async function uploadImages(
  images: ReadonlyArray<LocalImage>,
): Promise<UploadChatImageAttachment[]> {
  return Promise.all(
    images.map(async (image) => {
      const bytes = await NodeFSP.readFile(image.path);
      return {
        type: "image" as const,
        name: image.name,
        mimeType: image.mimeType,
        sizeBytes: bytes.byteLength,
        dataUrl: `data:${image.mimeType};base64,${bytes.toString("base64")}`,
      };
    }),
  );
}
