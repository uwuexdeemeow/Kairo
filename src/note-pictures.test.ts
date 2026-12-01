import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Note } from "./api";
import * as pictures from "./note-pictures";
import { cached, fit, MAX_PICTURE_BYTES, pictureLine } from "./note-pictures";
import { openNoteSession, type NoteSession, type SessionActions } from "./note-session";
import { selectIn, textIn, typeIn, viewIn } from "./note-test-helpers";

// Only to hold a redraw back; every other test has the real one.
vi.mock("./note-pictures", async (original) => {
  const all = await original<typeof import("./note-pictures")>();
  return { ...all, fit: vi.fn(all.fit) };
});

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG = [0xff, 0xd8, 0xff, 0xe0];

/// A picture of `size` bytes that begins as `head` does; named `name`.
function file(size: number, head = PNG, name = "shot.png"): File {
  const bytes = new Uint8Array(size);
  bytes.set(head);
  return new File([bytes], name, { type: "image/png" });
}

const decode = (data: string) => Uint8Array.from(atob(data), (c) => c.charCodeAt(0));

describe("fitting a picture", () => {
  it("passes one of the largest size through untouched", async () => {
    const redraw = vi.fn();
    const f = file(MAX_PICTURE_BYTES);
    const out = await fit(f, redraw);
    expect(MAX_PICTURE_BYTES).toBe(512_000);
    expect(redraw).not.toHaveBeenCalled();
    expect(out.ok && decode(out.data).length).toBe(512_000);
    expect(out.ok && decode(out.data)[1]).toBe(0x50);
  });

  it("redraws a larger one, smaller each time, until it fits", async () => {
    const sizes = [600_000, 550_000, 520_000, 513_000, 400_000];
    const redraw = vi.fn(async (_file: Blob, _side: number, _quality: number) => file(sizes.shift()!, JPEG, "x.jpg"));
    const out = await fit(file(512_001), redraw);
    expect(redraw.mock.calls.map(([, side, quality]) => [side, quality])).toEqual([
      [1600, 0.85],
      [1600, 0.7],
      [1600, 0.5],
      [1200, 0.5],
      [800, 0.5],
    ]);
    expect(out.ok && decode(out.data).length).toBe(400_000);
  });

  it("stops at the first that fits", async () => {
    const redraw = vi.fn(async () => file(100, JPEG));
    const out = await fit(file(900_000), redraw);
    expect(redraw).toHaveBeenCalledTimes(1);
    expect(redraw).toHaveBeenCalledWith(expect.anything(), 1600, 0.85);
    expect(out.ok && decode(out.data)[0]).toBe(0xff);
  });

  it("gives up when none fits, or the picture can't be drawn", async () => {
    const big = vi.fn(async () => file(600_000, JPEG));
    expect(await fit(file(700_000), big)).toEqual({ ok: false, why: "That picture couldn't be added." });
    expect(big).toHaveBeenCalledTimes(5);
    const broken = vi.fn(async () => Promise.reject(new Error("decode")));
    expect(await fit(file(700_000), broken)).toEqual({ ok: false, why: "That picture couldn't be added." });
  });

  it("refuses what isn't a PNG, JPEG, GIF or WebP, SVG included", async () => {
    const not = { ok: false, why: "That isn't a PNG, JPEG, GIF or WebP picture." };
    const redraw = vi.fn();
    expect(await fit(new File(["<svg xmlns='http://www.w3.org/2000/svg'/>"], "a.svg", { type: "image/svg+xml" }), redraw)).toEqual(not);
    // Its name and type don't make it one.
    expect(await fit(new File(["<svg/>"], "a.png", { type: "image/png" }), redraw)).toEqual(not);
    expect(await fit(new File(["hello"], "a.txt", { type: "text/plain" }), redraw)).toEqual(not);
    expect(await fit(new File([], "a.png", { type: "image/png" }), redraw)).toEqual(not);
    expect(redraw).not.toHaveBeenCalled();
  });

  it("accepts all four kinds, told by their first bytes", async () => {
    const gif = [...new TextEncoder().encode("GIF89a"), 0, 0];
    const webp = [...new TextEncoder().encode("RIFF"), 0, 0, 0, 0, ...new TextEncoder().encode("WEBP")];
    for (const head of [PNG, JPEG, gif, webp]) expect((await fit(file(40, head))).ok).toBe(true);
  });
});

describe("a picture's line", () => {
  it("is its name and id, with nothing in the name to break it", () => {
    expect(pictureLine("cat", "0123456789abcdef")).toBe("![cat](picture:0123456789abcdef)");
    expect(pictureLine("a [b](c)\r\nd\ne", "0123456789abcdef")).toBe("![a bc d e](picture:0123456789abcdef)");
    expect(pictureLine("", "0123456789abcdef")).toBe("![picture](picture:0123456789abcdef)");
    expect(pictureLine("[]()\n", "0123456789abcdef")).toBe("![picture](picture:0123456789abcdef)");
  });
});

describe("a cache that knows when it may be out of date", () => {
  it("is stale once a picture was missing, local only, or failed to load; and not when all were found", async () => {
    const found = { url: "data:x", localOnly: false };
    const c = cached({ load: async () => found });
    await c.load("a");
    expect(c.stale()).toBe(false);
    const missing = cached({ load: async () => null });
    await missing.load("a");
    expect(missing.stale()).toBe(true);
    const only = cached({ load: async () => ({ url: "data:x", localOnly: true }) });
    await only.load("a");
    expect(only.stale()).toBe(true);
    const failing = cached({ load: async () => Promise.reject(new Error("x")) });
    await failing.load("a").catch(() => {});
    expect(failing.stale()).toBe(true);
  });
});

describe("loading a picture once", () => {
  it("asks for each only once while it's found, and again while it isn't", async () => {
    const found = { url: "data:x", localOnly: false };
    const load = vi.fn(async (id: string) => (id === "a" ? found : null));
    const c = cached({ load });
    expect(await c.load("a")).toBe(found);
    expect(await c.load("a")).toBe(found);
    expect(load).toHaveBeenCalledTimes(1);
    await c.load("b");
    await c.load("b");
    expect(load).toHaveBeenCalledTimes(3);
  });
});

// ---------- in a note ----------

const note = (body: string): Note => ({ id: "a", title: body.split("\n")[0], body, createdMs: 0, editedMs: 0, pinned: false, paper: "lined", font: "mono", size: "medium", tint: "usual", tasks: [] });
const ID = "0123456789abcdef";
const ID2 = "fedcba9876543210";

let box: HTMLElement;
let s: NoteSession | undefined;
beforeEach(() => {
  document.body.innerHTML = `<div id="box"></div>`;
  box = document.getElementById("box")!;
});
afterEach(() => {
  vi.mocked(pictures.fit).mockClear();
  vi.restoreAllMocks();
  s?.close();
  s = undefined;
});

function open(body: string, extra: Partial<SessionActions> = {}) {
  const act: SessionActions = {
    save: vi.fn(async (_: string, b: string) => note(b)),
    setPaper: vi.fn(), setStyle: vi.fn(),
    syncSoon: vi.fn(),
    addPicture: vi.fn(async () => ID),
    pictures: { load: async () => null },
    clipboardPicture: vi.fn(async () => null),
    ...extra,
  };
  s = openNoteSession(box, note(body), act, { kept: vi.fn(), gone: vi.fn() });
  return act;
}

/// An event as a web view gives it, with a clipboard or a drag carrying `data`.
function event(type: "paste" | "drop" | "dragover", data: { text?: string; files?: File[] }) {
  const e = new Event(type, { bubbles: true, cancelable: true });
  const files = data.files ?? [];
  const transfer = {
    files,
    items: files.map((f) => ({ kind: "file", type: f.type, getAsFile: () => f })),
    types: [...(data.text ? ["text/plain"] : []), ...(files.length ? ["Files"] : [])],
    getData: (t: string) => (t === "text/plain" ? (data.text ?? "") : ""),
  };
  Object.defineProperty(e, type === "paste" ? "clipboardData" : "dataTransfer", { value: transfer });
  viewIn(box)!.contentDOM.dispatchEvent(e);
  return e;
}

/// This web view says it's on Linux, where a paste may hold a picture it doesn't pass on.
const onLinux = () => vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15");

const flush = () => new Promise((r) => setTimeout(r, 0));

describe("adding pictures to a note", () => {
  it("pastes a picture as a line of its own at the cursor", async () => {
    const act = open("Plan\nfirst\nlast");
    selectIn(box, 10);
    expect(event("paste", { files: [file(100, PNG, "shot.png")] }).defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(textIn(box)).toBe(`Plan\nfirst\n![shot](picture:${ID})\nlast`.replace("first\n", "first\n")));
    expect(act.addPicture).toHaveBeenCalledTimes(1);
    expect(typeof vi.mocked(act.addPicture).mock.calls[0][0]).toBe("string");
  });

  it("puts a line of its own in mid-line too, and after the last line", async () => {
    open("Plan\nfirst line");
    selectIn(box, 10);
    event("paste", { files: [file(100)] });
    await vi.waitFor(() => expect(textIn(box)).toBe(`Plan\nfirst\n![shot](picture:${ID})\n line`));
    selectIn(box, textIn(box)!.length);
    event("paste", { files: [file(100, JPEG, "b.jpg")] });
    await vi.waitFor(() => expect(textIn(box)).toBe(`Plan\nfirst\n![shot](picture:${ID})\n line\n![b](picture:${ID})\n`));
  });

  it("pastes only the text when it comes with a picture", async () => {
    const act = open("Plan\n");
    selectIn(box, 5);
    event("paste", { text: "words", files: [file(100)] });
    await flush();
    expect(act.addPicture).not.toHaveBeenCalled();
    expect(act.clipboardPicture).not.toHaveBeenCalled();
    expect(textIn(box)).toBe("Plan\nwords");
  });

  it("asks Kairo for the clipboard's picture when the paste has neither text nor files", async () => {
    onLinux();
    const png = btoa(String.fromCharCode(...PNG, 1, 2, 3));
    const act = open("Plan\n", { clipboardPicture: vi.fn(async () => png) });
    selectIn(box, 5);
    event("paste", {});
    await vi.waitFor(() => expect(textIn(box)).toBe(`Plan\n![picture](picture:${ID})\n`));
    expect(act.clipboardPicture).toHaveBeenCalledTimes(1);
  });

  it("adds nothing when the clipboard has no picture either", async () => {
    onLinux();
    const act = open("Plan\n");
    event("paste", {});
    await flush();
    expect(act.clipboardPicture).toHaveBeenCalledTimes(1);
    expect(act.addPicture).not.toHaveBeenCalled();
    expect(textIn(box)).toBe("Plan\n");
  });

  it("leaves the clipboard alone elsewhere than Linux", async () => {
    const act = open("Plan\n");
    event("paste", {});
    await flush();
    expect(act.clipboardPicture).not.toHaveBeenCalled();
  });

  it("takes dropped files, in order, one line each", async () => {
    const ids = [ID, ID2];
    const act = open("Plan\n", { addPicture: vi.fn(async () => ids.shift()!) });
    selectIn(box, 5);
    const over = event("dragover", { files: [file(100)] });
    expect(over.defaultPrevented).toBe(true);
    const e = event("drop", { files: [file(100, PNG, "one.png"), file(120, JPEG, "two.jpg")] });
    expect(e.defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(textIn(box)).toBe(`Plan\n![one](picture:${ID})\n![two](picture:${ID2})\n`));
    expect(act.addPicture).toHaveBeenCalledTimes(2);
  });

  it("leaves a drop of text to the editor", () => {
    open("Plan\n");
    expect(event("drop", { text: "words" }).defaultPrevented).toBe(false);
    expect(event("dragover", { text: "words" }).defaultPrevented).toBe(false);
  });

  it("says why a file is refused, and adds nothing", async () => {
    const act = open("Plan\n");
    event("drop", { files: [new File(["<svg/>"], "a.svg", { type: "image/svg+xml" })] });
    await vi.waitFor(() => expect(s!.foot.textContent).toContain("That isn't a PNG, JPEG, GIF or WebP picture."));
    expect(act.addPicture).not.toHaveBeenCalled();
    expect(textIn(box)).toBe("Plan\n");
    expect(s!.foot.querySelector('[role="status"]')!.textContent).toContain("That isn't a PNG");
  });

  it("goes on with the rest when one can't be kept", async () => {
    const add = vi.fn().mockRejectedValueOnce("full").mockResolvedValueOnce(ID2);
    open("Plan\n", { addPicture: add });
    selectIn(box, 5);
    event("drop", { files: [file(100, PNG, "one.png"), file(100, PNG, "two.png")] });
    await vi.waitFor(() => expect(textIn(box)).toBe(`Plan\n![two](picture:${ID2})\n`));
    expect(s!.foot.textContent).toContain("That picture couldn't be added.");
  });

  it("goes on adding after one add broke unexpectedly", async () => {
    open("Plan\n");
    selectIn(box, 5);
    vi.mocked(pictures.fit).mockRejectedValueOnce(new Error("boom"));
    await s!.addPictures([file(100, PNG, "one.png")]);
    await s!.addPictures([file(100, PNG, "two.png")]);
    expect(textIn(box)).toBe(`Plan\n![two](picture:${ID})\n`);
    expect(s!.foot.textContent).not.toContain("boom");
  });

  it("clears what it said once typing goes on", async () => {
    open("Plan\n");
    event("drop", { files: [new File(["x"], "a.txt")] });
    await vi.waitFor(() => expect(s!.foot.textContent).toContain("isn't a PNG"));
    typeIn(box, "Plan\nmore");
    expect(s!.foot.textContent).not.toContain("isn't a PNG");
  });

  it("changes no text anywhere when the note was closed before the picture was kept", async () => {
    let answer!: (id: string) => void;
    const act = open("Plan\n", { addPicture: vi.fn(() => new Promise<string>((r) => (answer = r))) });
    const view = viewIn(box)!;
    selectIn(box, 5);
    event("drop", { files: [file(100)] });
    await vi.waitFor(() => expect(act.addPicture).toHaveBeenCalled());
    const text = textIn(box);
    s!.close();
    answer(ID);
    await flush();
    await flush();
    expect(view.state.doc.toString()).toBe(text);
    expect(act.save).not.toHaveBeenCalled();
  });

  it("does not let a picture still being shrunk land in another note", async () => {
    let shrunk!: (r: Awaited<ReturnType<typeof fit>>) => void;
    vi.mocked(pictures.fit).mockImplementationOnce(() => new Promise((r) => (shrunk = r)));
    const first = open("One\n");
    const mine = s!;
    selectIn(box, 4);
    event("drop", { files: [file(900_000)] });
    // Another note opens in its place while the picture is being drawn smaller.
    mine.close();
    const second = open("Two\n");
    await vi.waitFor(() => expect(shrunk).toBeTypeOf("function"));
    shrunk({ ok: true, data: btoa("whatever") });
    await flush();
    await flush();
    expect(textIn(box)).toBe("Two\n");
    expect(first.addPicture).not.toHaveBeenCalled();
    expect(second.addPicture).not.toHaveBeenCalled();
  });

  it("refuses a picture past the note's room instead of cutting its line", async () => {
    open("Plan\n");
    typeIn(box, "x".repeat(99_990));
    event("drop", { files: [file(100)] });
    await vi.waitFor(() => expect(s!.foot.textContent).toContain("no room"));
    expect(textIn(box)).toBe("x".repeat(99_990));
  });
});

describe("a picture that arrives after its note", () => {
  const body = `Plan
![shot](picture:${ID})
more`;
  const flushAll = async () => {
    for (let i = 0; i < 5; i++) await flush();
  };

  it("is shown after a refresh once it can be found, with the text, the caret and the history left alone", async () => {
    let there = false;
    const load = vi.fn(async () => (there ? { url: "data:image/png;base64,AA==", localOnly: false } : null));
    const kept = vi.fn();
    const act: SessionActions = { save: vi.fn(async (_: string, b: string) => note(b)), setPaper: vi.fn(), setStyle: vi.fn(), syncSoon: vi.fn(), addPicture: vi.fn(async () => ID), pictures: { load }, clipboardPicture: vi.fn(async () => null) };
    s = openNoteSession(box, note(body), act, { kept, gone: vi.fn(), typed: kept });
    selectIn(box, 3);
    await flushAll();
    expect(box.querySelector(".md-picture")!.textContent).toBe("Picture not here: shot");
    // The same text comes again, as after a sync that brought the picture.
    expect(s.take(note(body))).toBe(true);
    await flushAll();
    expect(box.querySelector(".md-picture")!.textContent).toBe("Picture not here: shot");
    there = true;
    expect(s.take(note(body))).toBe(true);
    await vi.waitFor(() => expect(box.querySelector(".md-picture img")).not.toBeNull());
    expect(textIn(box)).toBe(body);
    expect(viewIn(box)!.state.selection.main.head).toBe(3);
    expect(kept).not.toHaveBeenCalled();
    expect(s.dirty()).toBe(false);
    // Found, so a later refresh leaves the drawn picture be.
    const img = box.querySelector(".md-picture img");
    s.take(note(body));
    await flushAll();
    expect(box.querySelector(".md-picture img")).toBe(img);
  });

  it("clears 'on this computer only' once the picture is up", async () => {
    let only = true;
    const load = vi.fn(async () => ({ url: "data:image/png;base64,AA==", localOnly: only }));
    open(body, { pictures: { load } });
    await vi.waitFor(() => expect(box.querySelector(".md-picture-note")).not.toBeNull());
    only = false;
    s!.take(note(body));
    await vi.waitFor(() => {
      expect(box.querySelector(".md-picture img")).not.toBeNull();
      expect(box.querySelector(".md-picture-note")).toBeNull();
    });
  });

  it("refreshes its pictures even while typing waits to be kept", async () => {
    let there = false;
    const load = vi.fn(async () => (there ? { url: "data:image/png;base64,AA==", localOnly: false } : null));
    open(body, { pictures: { load } });
    await flushAll();
    typeIn(box, body + "!");
    there = true;
    expect(s!.take(note(body))).toBe(false);
    await vi.waitFor(() => expect(box.querySelector(".md-picture img")).not.toBeNull());
    expect(textIn(box)).toBe(body + "!");
  });
});

describe("the Picture button", () => {
  it("opens the system's file chooser for the four kinds of picture", () => {
    open("Plan\n");
    const tools = s!.tools();
    document.body.append(tools);
    const button = tools.querySelector<HTMLButtonElement>('[data-tool="picture"]')!;
    expect([button.title, button.getAttribute("aria-label")]).toEqual(["Add a picture", "Add a picture"]);
    const input = tools.querySelector<HTMLInputElement>('input[type="file"]')!;
    expect(input.accept.split(",").sort()).toEqual(["image/gif", "image/jpeg", "image/png", "image/webp"]);
    expect(input.multiple).toBe(true);
    const click = vi.spyOn(input, "click");
    button.click();
    expect(click).toHaveBeenCalledTimes(1);
  });

  it("adds what was chosen", async () => {
    open("Plan\n");
    const tools = s!.tools();
    document.body.append(tools);
    selectIn(box, 5);
    const input = tools.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input, "files", { value: [file(100, PNG, "pick.png")], configurable: true });
    input.dispatchEvent(new Event("change"));
    await vi.waitFor(() => expect(textIn(box)).toBe(`Plan\n![pick](picture:${ID})\n`));
  });

  it("is the same input in a redrawn bar", () => {
    open("Plan\n");
    expect(s!.tools().querySelector("input")).toBe(s!.tools().querySelector("input"));
  });
});
