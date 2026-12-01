// jsdom, which runs the web code's tests, lays nothing out, so it has no scrolling to do.
Element.prototype.scrollIntoView = function () {};

// Or boxes around a stretch of text, which the note editor measures.
Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
Range.prototype.getBoundingClientRect = () => ({ x: 0, y: 0, width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0, toJSON: () => ({}) });

// Nor does it know the system's colors; the tests see a dark system.
window.matchMedia = (query: string) =>
  ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList;
