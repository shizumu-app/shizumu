// The heading levels every editor in the app is configured with
// (shared-extensions.js, both StarterKit configurations). Its own module so
// the content-format check (src/lib/content-format.js) can read the same
// list without importing every extension: a level outside it was written by
// a build that allows more.
export const HEADING_LEVELS = Object.freeze([1, 2, 3]);
