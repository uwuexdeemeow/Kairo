/// Small drawn icons for Ledger and its notes, in the 24-unit stroke the palette's and the
/// sidebar's icons use (`.icon`: no fill, round caps, the text's colour), in place of emoji and
/// symbol characters that each system draws its own way.

const PATHS = {
  bell: '<path d="M6 16v-5a6 6 0 0 1 12 0v5l1.5 2h-15z" /><path d="M10 20.5a2 2 0 0 0 4 0" />',
  note: '<path d="M6 3h8l4 4v14H6z" /><path d="M14 3v4h4M9 12h6M9 16h4" />',
  repeat: '<path d="M17 3l3 3-3 3" /><path d="M4 11V9a3 3 0 0 1 3-3h13" /><path d="M7 21l-3-3 3-3" /><path d="M20 13v2a3 3 0 0 1-3 3H4" />',
  play: '<path class="fill" d="M8 5.5v13l10.5-6.5z" />',
  pencil: '<path d="M4 20l1.2-4.2L15.5 5.5l3 3L8.2 18.8z" /><path d="M13.5 7.5l3 3" />',
  box: '<rect x="4" y="4" width="16" height="16" rx="3" /><path d="M8.5 12.5l2.5 2.5 4.5-5.5" />',
  // A frame with a hill and a sun: the note's Picture button.
  picture: '<rect x="3.5" y="5" width="17" height="14" rx="2.5" /><circle cx="9" cy="10" r="1.5" /><path d="M4 17l5-4.5 3.5 3L16 12l4 4" />',
  close: '<path d="M7 7l10 10M17 7L7 17" />',
  list: '<path d="M5 7h14M5 12h14M5 17h14" />',
  pin: '<path d="M9 4h6l-1 5 3 3H7l3-3z" /><path d="M12 12v8" />',
  // One window floating over another: the note pop-out's "keep above other windows", apart from a pinned note.
  float: '<rect x="3.5" y="9.5" width="11" height="11" rx="2" /><path d="M9.5 6.5v-1a2 2 0 0 1 2-2h7a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-1" />',
  open: '<path d="M14 4h6v6M20 4l-9 9" /><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" />',
  out: '<path d="M9 6h9v9M18 6L6 18" />',
  up: '<path d="M12 19V5M6 11l6-6 6 6" />',
  down: '<path d="M12 5v14M6 13l6 6 6-6" />',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5" />',
  trash: '<path d="M5 7h14M10 7V5h4v2" /><path d="M7 7l1 13h8l1-13M10.5 11v5M13.5 11v5" />',
  more: '<circle cx="6" cy="12" r="1.2" /><circle cx="12" cy="12" r="1.2" /><circle cx="18" cy="12" r="1.2" />',
  // The scan window's verdicts, each a stamp: a ring with its mark inside.
  "seal-clean": '<circle cx="12" cy="12" r="9.5" /><path d="M8 12.4l2.7 2.7 5.3-6" />',
  "seal-bad": '<circle cx="12" cy="12" r="9.5" /><path d="M9 9l6 6M15 9l-6 6" />',
  "seal-odd": '<circle cx="12" cy="12" r="9.5" /><path d="M12 7.5v5.5M12 16.3v.2" />',
  // A lone engine's flag is a false alarm more often than not: the tick in a ring left open at the top right, calmer than a clean one.
  "seal-fine": '<path d="M12 2.5A9.5 9.5 0 1 0 21.5 12" /><path d="M8 12.4l2.7 2.7 5.3-6" />',
  // Couldn't check: a question, not a finding.
  "seal-error": '<circle cx="12" cy="12" r="9.5" /><path d="M9.6 9.6a2.6 2.6 0 1 1 3.7 2.3c-.8.4-1.3.9-1.3 1.8M12 16.6v.2" />',
  "seal-none": '<circle cx="12" cy="12" r="9.5" /><path d="M8.5 12h7" />',
} as const;

export type Glyph = keyof typeof PATHS;

/// An icon as an element, hidden from screen readers: the control it sits in carries the words.
export function glyph(name: Glyph): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", `icon glyph-${name}`);
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.innerHTML = PATHS[name];
  return svg;
}
