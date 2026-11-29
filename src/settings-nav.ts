// Kairo's settings sidebar: each group's name with its sections under it. A name jumps to its
// section on the one long page, and the one being read stays marked as the page scrolls.

/// How far down the window a section's top can be and still count as the one being read.
const READING_LINE = 120;

type Entry = { block: HTMLElement; heading: HTMLElement; link: HTMLButtonElement };

/// Builds the sidebar from the page's own headings. Call what it returns after sections are hidden
/// or shown (a search), so the sidebar matches.
export function wireSettingsNav(): () => void {
  const nav = document.querySelector<HTMLElement>("#settings-nav")!;
  const entries: Entry[] = [];
  const groups: { group: HTMLElement; item: HTMLElement }[] = [];
  /// The section clicked, kept marked while the page stays where the click left it: one near the
  /// end can't be scrolled to the top.
  let pinned: { entry: Entry; y: number } | null = null;

  const shown = (e: Entry) => !e.block.hidden && !e.block.closest<HTMLElement>(".settings-group")!.hidden;

  function mark(now: Entry | undefined) {
    for (const e of entries) {
      if (e === now) e.link.setAttribute("aria-current", "location");
      else e.link.removeAttribute("aria-current");
    }
    if (!now) return;
    // A short window scrolls the sidebar itself; the marked name stays within it.
    const side = nav.parentElement!;
    // At the first, all the way up, so the search shows too.
    if (now === entries.find(shown)) return void (side.scrollTop = 0);
    const [link, box] = [now.link.getBoundingClientRect(), side.getBoundingClientRect()];
    if (link.top < box.top) side.scrollTop -= box.top - link.top;
    else if (link.bottom > box.bottom) side.scrollTop += link.bottom - box.bottom;
  }

  function follow() {
    if (pinned && shown(pinned.entry) && window.scrollY === pinned.y) return mark(pinned.entry);
    pinned = null;
    const seen = entries.filter(shown);
    const atEnd = window.scrollY > 0 && window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2;
    const read = seen.filter((e) => e.block.getBoundingClientRect().top <= READING_LINE);
    mark(atEnd ? seen[seen.length - 1] : (read[read.length - 1] ?? seen[0]));
  }

  function entry(block: HTMLElement, heading: HTMLElement): HTMLButtonElement {
    const link = document.createElement("button");
    link.type = "button";
    link.textContent = heading.textContent;
    const e = { block, heading, link };
    entries.push(e);
    link.addEventListener("click", () => {
      block.scrollIntoView({ block: "start", behavior: "instant" });
      // The keyboard goes with the eye: the next Tab is the section's first control.
      heading.tabIndex = -1;
      heading.focus({ preventScroll: true });
      pinned = { entry: e, y: window.scrollY };
      mark(e);
    });
    return link;
  }

  nav.replaceChildren(
    ...[...document.querySelectorAll<HTMLElement>(".settings-group")].map((group) => {
      const item = document.createElement("div");
      groups.push({ group, item });
      const title = group.querySelector<HTMLElement>(".settings-group-title")!;
      const blocks = [...group.querySelectorAll<HTMLElement>(".block")];
      const named = blocks.flatMap((block) => {
        const heading = block.querySelector<HTMLElement>("h3");
        return heading ? [{ block, heading }] : [];
      });
      // A group with no section names of its own is reached by the group's name.
      if (!named.length) {
        const link = entry(blocks[0], title);
        link.className = "settings-nav-group";
        item.append(link);
        return item;
      }
      const name = document.createElement("p");
      name.className = "settings-nav-group";
      name.textContent = title.textContent;
      const list = document.createElement("ul");
      list.append(
        ...named.map(({ block, heading }) => {
          const li = document.createElement("li");
          li.append(entry(block, heading));
          return li;
        }),
      );
      item.append(name, list);
      return item;
    }),
  );

  const refresh = () => {
    for (const { group, item } of groups) item.hidden = group.hidden;
    for (const e of entries) (e.link.closest("li") ?? e.link).hidden = e.block.hidden;
    follow();
  };
  window.addEventListener("scroll", follow, { passive: true });
  window.addEventListener("resize", follow);
  refresh();
  return refresh;
}
