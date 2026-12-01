import type { Font, Note, NoteStyle, TextSize, Tint } from "./api";
import { h } from "./ui";

/// A note's font, text size and paper colour, as the Style panel in the note's bar lists them. The
/// first of each is what a note has to begin with. The stylesheet draws them from the box's
/// data-font, data-size and data-tint, so a choice costs the editor no work of its own.

export const FONTS: [Font, string][] = [
  ["mono", "Mono"],
  ["sans", "Sans"],
  ["serif", "Serif"],
];
export const SIZES: [TextSize, string][] = [
  ["small", "Small"],
  ["medium", "Medium"],
  ["large", "Large"],
];
export const TINTS: [Tint, string][] = [
  ["usual", "Usual"],
  ["cream", "Cream"],
  ["sage", "Sage"],
  ["sky", "Sky"],
  ["rose", "Rose"],
];

/// `value` if it's one of `choices`, else `usual`: a choice from a newer Kairo shows as the usual.
function known<T extends string>(choices: [T, string][], value: unknown, usual: T): T {
  return choices.find(([v]) => v === value)?.[0] ?? usual;
}

/// The style a note has, whatever its fields hold.
export function styleOf(note: Pick<Note, "font" | "size" | "tint">): NoteStyle {
  return { font: known(FONTS, note.font, "mono"), size: known(SIZES, note.size, "medium"), tint: known(TINTS, note.tint, "usual") };
}

/// Draws a style on the box the editor is in.
export function drawStyle(box: HTMLElement, style: NoteStyle): void {
  box.dataset.font = style.font;
  box.dataset.size = style.size;
  box.dataset.tint = style.tint;
}

let panels = 0;

/// The Style button and the small panel it opens: three labelled choices. `get` is what the note
/// has now (read each time the panel opens, and on `refresh`), `set` is told of a choice. Esc closes
/// it, and so does a click or the focus going elsewhere; the focus returns to the button.
export function mountStyle(get: () => NoteStyle, set: (style: NoteStyle) => void): { el: HTMLElement; show(): void; refresh(): void } {
  const id = `note-style-panel-${++panels}`;
  const button = h(
    "button",
    { class: "note-tool note-style-button", type: "button", title: "Style: font, text size and paper colour", "aria-label": "Style", "aria-haspopup": "dialog", "aria-expanded": "false", "aria-controls": id },
    h("span", { class: "note-style-aa", "aria-hidden": "true" }, "Aa"),
    h("span", { class: "note-style-word" }, "Style"),
  ) as HTMLButtonElement;
  const row = <T extends string>(name: string, field: keyof NoteStyle, choices: [T, string][]) => {
    const select = h("select", { "aria-label": name, "data-field": field }) as HTMLSelectElement;
    select.replaceChildren(...choices.map(([value, text]) => h("option", { value }, text)));
    select.addEventListener("change", () => set({ ...get(), [field]: select.value }));
    // The label wraps the select so that pressing its words presses the dropdown's button.
    return { select, label: h("label", { class: "note-style-row" }, h("span", { class: "note-style-name" }, name), select) };
  };
  const rows = [row("Font", "font", FONTS), row("Text size", "size", SIZES), row("Paper colour", "tint", TINTS)];
  const panel = h("div", { class: "note-style-panel", id, role: "group", "aria-label": "Style", hidden: "" }, ...rows.map((r) => r.label));
  const el = h("span", { class: "note-style" }, button, panel);

  const refresh = () => {
    const style = get();
    for (const { select } of rows) {
      const value = style[select.dataset.field as keyof NoteStyle];
      if (select.value !== value) select.value = value;
    }
  };
  /// Under the button, by the window's edge if it would run past it; the panel is fixed so that no
  /// bar around it clips it, and as wide as the window allows.
  const place = () => {
    const r = button.getBoundingClientRect();
    const room = window.innerWidth - 16;
    panel.style.maxWidth = `${room}px`;
    const top = r.bottom + 6;
    panel.style.top = `${top}px`;
    // In a short window the panel takes the room under the button and scrolls inside it, so no
    // row is cut off with nothing to reach it by.
    panel.style.maxHeight = `${Math.max(window.innerHeight - top - 8, 60)}px`;
    const left = Math.min(r.left, window.innerWidth - panel.offsetWidth - 8);
    panel.style.left = `${Math.max(left, 8)}px`;
  };
  const close = (refocus: boolean) => {
    if (panel.hidden) return;
    panel.hidden = true;
    button.setAttribute("aria-expanded", "false");
    document.removeEventListener("pointerdown", outside, true);
    window.removeEventListener("resize", onResize);
    if (refocus) button.focus();
  };
  const onResize = () => close(false);
  // A click anywhere else closes it; one on the panel, or on a dropdown's list (which floats
  // apart from it), doesn't.
  const outside = (e: Event) => {
    const t = e.target as Element | null;
    if (!t || el.contains(t) || t.closest?.(".dropdown-list")) return;
    close(false);
  };
  const show = () => {
    if (!panel.hidden) return;
    refresh();
    panel.hidden = false;
    button.setAttribute("aria-expanded", "true");
    place();
    document.addEventListener("pointerdown", outside, true);
    window.addEventListener("resize", onResize);
    // The first choice, as a button the dropdown drew or the select itself.
    (panel.querySelector<HTMLElement>(".dropdown-button") ?? rows[0].select).focus();
  };

  button.addEventListener("mousedown", (e) => e.preventDefault());
  button.addEventListener("click", () => (panel.hidden ? show() : close(true)));
  el.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || panel.hidden) return;
    e.preventDefault();
    e.stopPropagation();
    close(true);
  });
  // Tabbing out of the panel (not to its own button, which toggles it) closes it.
  el.addEventListener("focusout", (e) => {
    const next = (e as FocusEvent).relatedTarget as Node | null;
    if (!panel.hidden && next && !el.contains(next)) close(false);
  });
  return { el, show, refresh };
}
