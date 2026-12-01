import type { Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import type { Pictures } from "./note-preview";
import { IS_MAC } from "./ui";

/// Getting a picture into a note: taken from a paste, a drop or the file chooser, checked, drawn
/// smaller when it's too large to keep, and turned into the line the note holds. Kairo keeps it
/// (`addNotePicture`); this only prepares it.

/// The most a kept picture may hold; Kairo refuses more.
export const MAX_PICTURE_BYTES = 512_000;

/// The kinds of picture a note keeps, as the file chooser is told.
export const PICTURE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];

export const NOT_A_PICTURE = "That isn't a PNG, JPEG, GIF or WebP picture.";
export const NOT_ADDED = "That picture couldn't be added.";

/// A larger picture drawn again with its longest side `side` pixels at most, as a JPEG of this
/// `quality`.
export type Redraw = (file: Blob, side: number, quality: number) => Promise<Blob>;

/// What's tried for a picture too large to keep, one after another until it fits: smaller
/// quality first, then smaller size.
const STEPS: [number, number][] = [
  [1600, 0.85],
  [1600, 0.7],
  [1600, 0.5],
  [1200, 0.5],
  [800, 0.5],
];

function bytesOf(blob: Blob): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(blob);
  });
}

/// Whether the first bytes are a PNG, JPEG, GIF or WebP: what a file is called says nothing.
function isPicture(b: Uint8Array): boolean {
  const at = (i: number, text: string) => [...text].every((c, k) => b[i + k] === c.charCodeAt(0));
  return (
    (b[0] === 0x89 && at(1, "PNG") && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) ||
    (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) ||
    at(0, "GIF87a") ||
    at(0, "GIF89a") ||
    (at(0, "RIFF") && at(8, "WEBP"))
  );
}

function base64(bytes: Uint8Array): string {
  let out = "";
  // In pieces: one call with all of it would overflow the stack.
  for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(out);
}

/// The picture as a canvas draws it: on white, never enlarged, as a JPEG.
const canvasRedraw: Redraw = async (file, side, quality) => {
  const image = await createImageBitmap(file);
  try {
    const scale = Math.min(1, side / Math.max(image.width, image.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    const draw = canvas.getContext("2d");
    if (!draw) throw new Error("no canvas");
    // Transparency becomes white: a JPEG has none.
    draw.fillStyle = "#fff";
    draw.fillRect(0, 0, canvas.width, canvas.height);
    draw.drawImage(image, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("no picture"))), "image/jpeg", quality));
  } finally {
    image.close();
  }
};

/// A picture ready to be kept, as base64: as it is when it's small enough, else drawn smaller.
export async function fit(file: Blob, redraw: Redraw = canvasRedraw): Promise<{ ok: true; data: string } | { ok: false; why: string }> {
  try {
    const bytes = await bytesOf(file);
    if (!isPicture(bytes)) return { ok: false, why: NOT_A_PICTURE };
    if (bytes.length <= MAX_PICTURE_BYTES) return { ok: true, data: base64(bytes) };
    for (const [side, quality] of STEPS) {
      const smaller = await redraw(file, side, quality);
      if (smaller.size <= MAX_PICTURE_BYTES) return { ok: true, data: base64(await bytesOf(smaller)) };
    }
  } catch {
    // Not drawn: it can't be read, or this web view can't draw it.
  }
  return { ok: false, why: NOT_ADDED };
}

/// `![name](picture:id)`: nothing in the name that would end it early or break the line.
export function pictureLine(name: string, id: string): string {
  const clean = name
    .replace(/[\[\]()]/g, "")
    .replace(/[\r\n]+/g, " ")
    .trim();
  return `![${clean || "picture"}](picture:${id})`;
}

/// What a file is called without its ending: the words a picture is read out as.
export function nameOf(file: Blob): string {
  return ((file as File).name ?? "").replace(/\.[^.]*$/, "");
}

/// A picture sent as base64 (the clipboard's), as a file.
export function blobOf(data: string, type = "image/png"): Blob {
  return new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], { type });
}

/// `pictures`, asking for each picture once while it's found. One that isn't here is asked for
/// again, as it may arrive. Kept for as long as the note is open.
/// `stale()` says whether it has handed out something that may have changed since: a picture that
/// wasn't there, one only on this computer, or one that failed to load.
export function cached(pictures: Pictures): Pictures & { stale(): boolean } {
  const found = new Map<string, NonNullable<Awaited<ReturnType<Pictures["load"]>>>>();
  let stale = false;
  return {
    load: async (id) => {
      const had = found.get(id);
      if (had) return had;
      let got;
      try {
        got = await pictures.load(id);
      } catch (e) {
        stale = true;
        throw e;
      }
      if (got) found.set(id, got);
      if (!got || got.localOnly) stale = true;
      return got;
    },
    stale: () => stale,
  };
}

const onLinux = () => !IS_MAC && /linux/i.test(navigator.userAgent);

/// The files a paste or a drop carries.
function filesIn(data: DataTransfer | null): File[] {
  if (!data) return [];
  const fromItems = [...(data.items ?? [])].filter((i) => i.kind === "file").flatMap((i) => i.getAsFile() ?? []);
  return fromItems.length ? fromItems : [...(data.files ?? [])];
}

/// Pictures pasted or dropped onto the editor. A paste with text pastes the text, whatever else it
/// carries. On Linux a paste with neither text nor files may still hold a picture the web view
/// doesn't pass on: `clipboard` is told, to ask for it.
export function pictureEvents(got: { files(files: Blob[]): void; clipboard(): void }): Extension {
  return EditorView.domEventHandlers({
    paste(e) {
      if (e.clipboardData?.getData("text/plain")) return false;
      const files = filesIn(e.clipboardData);
      if (files.length) {
        e.preventDefault();
        got.files(files);
        return true;
      }
      // The editor's own paste has nothing to take from it: no text.
      if (onLinux()) got.clipboard();
      return false;
    },
    dragover(e) {
      if (!e.dataTransfer || ![...(e.dataTransfer.types ?? [])].includes("Files")) return false;
      // Without this the web view wouldn't take the drop.
      e.preventDefault();
      return true;
    },
    drop(e) {
      const files = filesIn(e.dataTransfer);
      if (!files.length) return false;
      e.preventDefault();
      got.files(files);
      return true;
    },
  });
}
