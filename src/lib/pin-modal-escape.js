// ESCAPE ON AN OPEN PIN: the same as ×, so what was typed is kept.
//
// The page and memory listen for Escape on the window, and were there first:
// left to them, the pin closed with its edit in it. So this hears the key on
// its way down when the focus is outside the pin. Inside it, whatever has the
// focus hears it first, and an Escape spent there closes nothing.

/** Svelte action for a pin editor's outermost element.
 *  @param {HTMLElement} node  @param {() => void} close */
export function escapeCloses(node, close) {
  const take = (e) => {
    if (e.key !== "Escape" || e.defaultPrevented || e.isComposing) return;
    e.preventDefault();
    e.stopPropagation();
    close();
  };
  const outside = (e) => { if (!node.contains(e.target)) take(e); };
  node.addEventListener("keydown", take);
  window.addEventListener("keydown", outside, true);
  return { destroy() { node.removeEventListener("keydown", take); window.removeEventListener("keydown", outside, true); } };
}
