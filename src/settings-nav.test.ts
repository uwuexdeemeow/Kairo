import { beforeEach, describe, expect, it, vi } from "vitest";
import { wireSettingsNav } from "./settings-nav";
import { dashboardBody as markup } from "./test-dashboard";

const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const links = () => [...document.querySelectorAll<HTMLButtonElement>("#settings-nav button")];
const link = (name: string) => links().find((b) => b.textContent === name)!;
const current = () => links().filter((b) => b.getAttribute("aria-current") === "location").map((b) => b.textContent);
const heading = (name: string) => [...document.querySelectorAll<HTMLElement>(".settings-group h3")].find((h) => h.textContent === name)!;
const block = (name: string) => heading(name).closest<HTMLElement>(".block")!;

/// Lays the sections out 300px apart, scrolled so the named one is at the top of the window.
function scrolledTo(name: string, y: number) {
  const blocks = [...document.querySelectorAll<HTMLElement>(".settings-group .block")];
  const at = blocks.indexOf(block(name));
  blocks.forEach((b, i) => (b.getBoundingClientRect = () => ({ top: (i - at) * 300 + 20 }) as DOMRect));
  Object.defineProperty(window, "scrollY", { value: y, configurable: true });
  window.dispatchEvent(new Event("scroll"));
}

let refresh: () => void;

beforeEach(() => {
  document.body.innerHTML = markup;
  Element.prototype.scrollIntoView = vi.fn();
  Object.defineProperty(window, "scrollY", { value: 0, configurable: true });
  Object.defineProperty(document.documentElement, "scrollHeight", { value: 10_000, configurable: true });
  refresh = wireSettingsNav();
});

describe("the settings sidebar", () => {
  it("names each group, with its sections under it", () => {
    const groups = [...document.querySelectorAll("#settings-nav > div")].map((g) => [...g.children].flatMap((c) => (c.tagName === "UL" ? [...c.querySelectorAll("button")].map((b) => b.textContent) : [c.textContent])));
    expect(groups).toEqual([
      ["Look and upkeep", "Appearance", "Start with Windows", "Updates"],
      ["Palette and ring", "Command palette", "App ring"],
      ["Commands and automation", "Your commands", "Window layouts", "Scripts", "Move your setup"],
      ["Capture and scanning", "Capture", "VirusTotal"],
      ["Data and computers", "Your data", "Combine computers"],
      ["Your apps"],
    ]);
  });

  it("goes to a section: scrolled to the top, its heading focused, its link marked", () => {
    link("Scripts").click();
    expect(vi.mocked(Element.prototype.scrollIntoView).mock.contexts).toEqual([block("Scripts")]);
    expect(Element.prototype.scrollIntoView).toHaveBeenCalledWith({ block: "start", behavior: "instant" });
    expect(document.activeElement).toBe(heading("Scripts"));
    expect(current()).toEqual(["Scripts"]);
  });

  it("goes to a group with no section names by the group's own name", () => {
    link("Your apps").click();
    expect(document.activeElement).toBe($("#group-apps h2"));
    expect(current()).toEqual(["Your apps"]);
  });

  it("marks the section being read as the page scrolls", () => {
    scrolledTo("Capture", 900);
    expect(current()).toEqual(["Capture"]);
    scrolledTo("Appearance", 0);
    expect(current()).toEqual(["Appearance"]);
  });

  it("marks the last section once the page is at its end", () => {
    Object.defineProperty(document.documentElement, "scrollHeight", { value: 2000, configurable: true });
    scrolledTo("Your data", 2000 - window.innerHeight);
    expect(current()).toEqual(["Your apps"]);
  });

  it("keeps the clicked section marked when the page ends before it reaches the top", () => {
    scrolledTo("Your data", 900);
    link("Combine computers").click();
    window.dispatchEvent(new Event("scroll"));
    expect(current()).toEqual(["Combine computers"]);
    scrolledTo("Capture", 600);
    expect(current()).toEqual(["Capture"]);
  });

  it("narrows with a search, to the sections and groups still shown", () => {
    for (const b of document.querySelectorAll<HTMLElement>(".settings-group .block")) b.hidden = b !== block("Scripts");
    for (const g of document.querySelectorAll<HTMLElement>(".settings-group")) g.hidden = g.id !== "group-commands";
    refresh();
    const seen = links().filter((b) => !b.closest("[hidden]:not(#tab-settings)"));
    expect(seen.map((b) => b.textContent)).toEqual(["Scripts"]);
    expect([...document.querySelectorAll<HTMLElement>("#settings-nav > div:not([hidden]) p")].map((p) => p.textContent)).toEqual(["Commands and automation"]);
    expect(current()).toEqual(["Scripts"]);
  });
});

describe("the sidebar in a short window", () => {
  it("shows the search again once the first section is marked", () => {
    const side = $(".settings-side");
    side.scrollTop = 80;
    scrolledTo("Appearance", 0);
    expect(side.scrollTop).toBe(0);
  });
});
