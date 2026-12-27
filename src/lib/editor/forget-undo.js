// Undo belongs to one page. The editor outlives a page switch, and each load
// is a step like any other, so ctrl+z on a page just opened took the load
// back: the page before it was put in its place, and the save wrote it over
// this page's words. Called once the new page is in.

/** Empty the undo history, leaving the document and the caret as they are. */
export function forgetUndo(editor) {
  const plugin = editor?.state?.plugins?.find((p) => p.key === "history$");
  if (!plugin) return false; // no history here: nothing to take back
  // The history plugin takes whatever state its own meta hands it, which is
  // how its undo and redo work; its init is the empty one.
  editor.view.dispatch(editor.state.tr.setMeta(plugin, {
    historyState: plugin.spec.state.init(), redo: false,
  }));
  return true;
}
