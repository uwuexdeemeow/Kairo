import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NoteStyle } from "./api";
import { FONTS, SIZES, TINTS, mountStyle, styleOf } from "./note-style";
import { useDropdowns } from "./dropdown";

const USUAL: NoteStyle = { font: "mono", size: "medium", tint: "usual" };

let style: NoteStyle;
let set: ReturnType<typeof vi.fn>;
beforeEach(() => {
  document.body.innerHTML = `<div id="bar"></div><button id="elsewhere">Elsewhere</button>`;
  style = { ...USUAL };
  set = vi.fn((s: NoteStyle) => (style = s));
});

const mount = () => {
  const m = mountStyle(() => style, set as unknown as (s: NoteStyle) => void);
  document.getElementById("bar")!.append(m.el);
  return m;
};
const button = () => document.querySelector<HTMLButtonElement>(".note-style-button")!;
const panel = () => document.querySelector<HTMLElement>(".note-style-panel")!;
const pick = (label: string) => panel().querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)!;
const press = (el: Element, key: string) => el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));

describe("what a note's style can be", () => {
  it("names the fonts, text sizes and paper colours, the usual one first", () => {
    expect(FONTS.map(([v, t]) => `${v}:${t}`)).toEqual(["mono:Mono", "sans:Sans", "serif:Serif"]);
    expect(SIZES.map(([v, t]) => `${v}:${t}`)).toEqual(["small:Small", "medium:Medium", "large:Large"]);
    expect(TINTS.map(([v]) => v)).toEqual(["usual", "cream", "sage", "sky", "rose"]);
  });

  it("reads a value it doesn't know as the usual one", () => {
    expect(styleOf({ font: "comic", size: "huge", tint: "plaid" } as never)).toEqual(USUAL);
    expect(styleOf({ font: "serif", size: "large", tint: "rose" } as never)).toEqual({ font: "serif", size: "large", tint: "rose" });
    expect(styleOf({} as never)).toEqual(USUAL);
  });
});

describe("the Style button", () => {
  it("is a button called Style, closed to begin with", () => {
    mount();
    expect(button().textContent).toContain("Style");
    expect(button().getAttribute("aria-expanded")).toBe("false");
    expect(button().getAttribute("aria-controls")).toBe(panel().id);
    expect(panel().hidden).toBe(true);
  });

  it("opens a panel of three labelled choices, and closes on a second press", () => {
    mount();
    button().click();
    expect(panel().hidden).toBe(false);
    expect(button().getAttribute("aria-expanded")).toBe("true");
    expect(["Font", "Text size", "Paper colour"].map((l) => [...pick(l).options].map((o) => o.text).join())).toEqual(["Mono,Sans,Serif", "Small,Medium,Large", "Usual,Cream,Sage,Sky,Rose"]);
    // Each has a visible label as well as a name for a screen reader.
    expect([...panel().querySelectorAll("label .note-style-name")].map((l) => l.textContent)).toEqual(["Font", "Text size", "Paper colour"]);
    button().click();
    expect(panel().hidden).toBe(true);
  });

  it("show() opens it, with the choices as they are now", () => {
    style = { font: "serif", size: "large", tint: "sky" };
    const m = mount();
    m.show();
    expect(panel().hidden).toBe(false);
    expect([pick("Font").value, pick("Text size").value, pick("Paper colour").value]).toEqual(["serif", "large", "sky"]);
  });

  it("puts a choice through once, keeping the others", () => {
    mount();
    button().click();
    pick("Text size").value = "large";
    pick("Text size").dispatchEvent(new Event("change", { bubbles: true }));
    expect(set).toHaveBeenCalledTimes(1);
    expect(set).toHaveBeenCalledWith({ font: "mono", size: "large", tint: "usual" });
    pick("Paper colour").value = "rose";
    pick("Paper colour").dispatchEvent(new Event("change", { bubbles: true }));
    expect(set).toHaveBeenLastCalledWith({ font: "mono", size: "large", tint: "rose" });
  });

  it("takes the choices as a newer copy has them when it's opened again", () => {
    mount();
    button().click();
    button().click();
    style = { font: "sans", size: "small", tint: "sage" };
    button().click();
    expect([pick("Font").value, pick("Text size").value, pick("Paper colour").value]).toEqual(["sans", "small", "sage"]);
  });

  it("closes on Esc and gives the focus back to the button", () => {
    mount();
    button().click();
    pick("Font").focus();
    press(pick("Font"), "Escape");
    expect(panel().hidden).toBe(true);
    expect(button().getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(button());
  });

  it("lets Esc through when nothing is open", () => {
    mount();
    const seen = vi.fn();
    document.body.addEventListener("keydown", seen);
    press(button(), "Escape");
    expect(seen).toHaveBeenCalled();
    document.body.removeEventListener("keydown", seen);
  });

  it("keeps Esc from going on to the window when it closes the panel", () => {
    mount();
    button().click();
    const seen = vi.fn();
    document.body.addEventListener("keydown", seen);
    press(pick("Font"), "Escape");
    expect(seen).not.toHaveBeenCalled();
    document.body.removeEventListener("keydown", seen);
  });

  it("closes when a click lands outside it, but not inside it", () => {
    mount();
    button().click();
    panel().dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(panel().hidden).toBe(false);
    document.getElementById("elsewhere")!.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(panel().hidden).toBe(true);
  });

  it("stays open while a dropdown's own list is chosen from", () => {
    mount();
    button().click();
    const list = document.createElement("div");
    list.className = "dropdown-list";
    document.body.append(list);
    list.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(panel().hidden).toBe(false);
    list.remove();
  });

  it("keeps to the room under the button in a short window, scrolling inside", () => {
    const was = window.innerHeight;
    window.innerHeight = 200;
    const m = mount();
    button().getBoundingClientRect = () => ({ top: 40, bottom: 70, left: 10, right: 40, width: 30, height: 30, x: 10, y: 40, toJSON: () => ({}) });
    m.show();
    expect(parseFloat(panel().style.top) + parseFloat(panel().style.maxHeight)).toBeLessThanOrEqual(200 - 8);
    window.innerHeight = was;
  });

  it("closes when the focus tabs out of it", () => {
    mount();
    button().click();
    pick("Paper colour").focus();
    pick("Paper colour").dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: document.getElementById("elsewhere") }));
    expect(panel().hidden).toBe(true);
  });

  it("works through Kairo's dropdowns", async () => {
    useDropdowns();
    mount();
    button().click();
    await vi.waitFor(() => expect([...panel().querySelectorAll(".dropdown-button")].map((b) => b.getAttribute("aria-label"))).toEqual(["Font", "Text size", "Paper colour"]));
  });
});

// ---------- the paper colours, as the stylesheet draws them ----------

const fs = (await import(/* @vite-ignore */ ["node", "fs"].join(":"))) as { readFileSync(path: string, encoding: "utf8"): string };
const css = fs.readFileSync("src/styles.css", "utf8");
const design = fs.readFileSync("DESIGN.md", "utf8");

/// The declarations of the first block whose selector is exactly `selector`.
function block(selector: string): string {
  const at = css.indexOf(`${selector} {`);
  expect(at, `${selector} in styles.css`).toBeGreaterThanOrEqual(0);
  return css.slice(at, css.indexOf("}", at));
}

type Rgb = [number, number, number];
const hexOf = (b: string, token: string) => b.match(new RegExp(`--${token}: #([0-9a-f]{6});`))?.[1];
const rgb = (h: string): Rgb => [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as Rgb;
const luminance = (c: Rgb) => {
  const [r, g, b] = c.map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: Rgb, b: Rgb) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
/// `over` laid on `under` at `alpha`: what color-mix(in srgb, over alpha%, transparent) on it comes to.
const lay = (under: Rgb, over: Rgb, alpha: number): Rgb => under.map((v, i) => v * (1 - alpha) + over[i] * alpha) as Rgb;

describe("each paper colour holds its contrast, in both themes and every ground", () => {
  const dark = block(":root");
  const light = block(':root[data-theme="light"]');
  const grounds: [string, string, string, boolean][] = [
    ["ink", dark, dark, false],
    ["paper", light, light, true],
    ...["graphite", "walnut", "baize", "midnight"].map((g): [string, string, string, boolean] => [g, block(`:root[data-ground="${g}"]`), dark, false]),
    ...["linen", "sage"].map((g): [string, string, string, boolean] => [g, block(`:root[data-ground="${g}"]`), light, true]),
  ];
  const tints = ["usual", "cream", "sage", "sky", "rose"];
  const cases = grounds.flatMap(([name, own, set, isLight]) => tints.map((tint): [string, string, string, string, boolean] => [`${name} / ${tint}`, tint, own, set, isLight]));

  it.each(cases)("%s", (_, tint, own, set, isLight) => {
    // A token may name another (`--ribbon-ink: var(--ribbon)`), the ground's own before its set's.
    const token = (t: string): Rgb => {
      for (const b of [own, set, dark]) {
        const found = hexOf(b, t) ?? b.match(new RegExp(`--${t}: var\(--([a-z0-9-]+)\);`))?.[1];
        if (found) return /^[0-9a-f]{6}$/.test(found) ? rgb(found) : token(found);
      }
      throw new Error(`no --${t}`);
    };
    const sheet = tint === "usual" ? token("raised") : rgb(hexOf(set, `tint-${tint}`)!);
    const ink = token("ink");
    const ledger = token("ledger");
    // What the stylesheet gives each kind of text; on paper the app's ink is deepened with the text ink.
    const link = isLight ? lay(ledger, ink, 0.35) : ledger;
    const faint = lay(token("faint"), ink, 0.4);
    const texts: [string, Rgb][] = [
      ["body", ink],
      ["faint", faint],
      ["link and heading", link],
      ["quote", token("ink-2")],
      ["done", token("muted")],
    ];
    // What can lie under it: the sheet, a ruled or grid line across it, and the tints on it.
    const rule = lay(sheet, ledger, 0.12);
    const codeband = lay(sheet, token("line"), 0.3);
    const grounds2: [string, Rgb][] = [
      ["sheet", sheet],
      ["rule", rule],
      ["code", lay(sheet, token("line"), 0.4)],
      ["code block", lay(codeband, token("line"), 0.4)],
      ["table head", lay(sheet, token("line"), 0.25)],
    ];
    const bad: string[] = [];
    for (const [under, bg] of grounds2) {
      for (const [what, fg] of texts) {
        const r = contrast(fg, bg);
        if (r < 4.5) bad.push(`${what} on ${under} ${r.toFixed(2)}`);
      }
    }
    // The highlight is drawn under words in full ink, whatever they are.
    const hl = lay(sheet, token("ribbon"), 0.28);
    for (const [under, bg] of [["highlight", hl], ["highlight on a rule", lay(rule, token("ribbon"), 0.28)]] as [string, Rgb][]) {
      const r = contrast(ink, bg);
      if (r < 4.5) bad.push(`ink on ${under} ${r.toFixed(2)}`);
    }
    // Controls: the focus ring and a task box's edge, which on a tinted sheet is deepened with the ink.
    for (const [what, fg] of [["focus ring", token("ledger")], ["box edge", tint === "usual" ? token("edge") : lay(token("edge"), ink, 0.3)]] as [string, Rgb][]) {
      const r = contrast(fg, sheet);
      if (r < 3) bad.push(`${what} on the sheet ${r.toFixed(2)}`);
    }
    expect(bad).toEqual([]);
  });

  it("gives every colour a light and a dark value, in the stylesheet and in DESIGN.md", () => {
    for (const tint of tints.slice(1)) {
      const d = hexOf(dark, `tint-${tint}`);
      const l = hexOf(light, `tint-${tint}`);
      expect(d, `${tint} dark`).toBeTruthy();
      expect(l, `${tint} light`).toBeTruthy();
      expect(design, `${tint}-dark in DESIGN.md`).toContain(`${tint}-note-dark: "#${d}"`);
      expect(design, `${tint}-light in DESIGN.md`).toContain(`${tint}-note-light: "#${l}"`);
      expect(design).toContain(`**${tint[0].toUpperCase()}${tint.slice(1)}**`);
    }
  });

  it("pins code to mono in any font, and folds the small window's tools below 410px", () => {
    expect(block(".md-c")).toContain("font-family: var(--mono)");
    expect(block("[data-paper] .note-editor .cm-line.md-codeline")).toContain("font-family: var(--mono)");
    expect(css).toMatch(/@media \(max-width: 409px\) \{\s+\.note-bar \{/);
  });

  it("draws the sheet from the colour chosen, in the editor and what's on it", () => {
    expect(css).toMatch(/\[data-tint="rose"\] \.note-editor\s*\{[^}]*--note-sheet: var\(--tint-rose\)/);
    expect(block(".note-editor")).toContain("--note-sheet: var(--raised)");
    expect(block(".note-editor .cm-content")).toContain("background-color: var(--note-sheet)");
    expect(block(".note-editor .cm-line")).toContain("background-color: var(--note-sheet)");
  });
});
