// The app's document schema, for checks made where no editor is open (the
// pins panel, memory, the pin modal): built once from READONLY_EXTENSIONS,
// which holds every node any editor in the app can write. Lazy, so a module
// that imports this costs nothing until a check is made.
import { getSchema } from "@tiptap/core";
import { READONLY_EXTENSIONS } from "./render/shared-extensions.js";
import { canHold } from "./content-format.js";
import { migrateDoc } from "./extensions/migrate-doc.js";

let cached = null;

/** @returns {import('@tiptap/pm/model').Schema} */
export function appSchema() {
  if (!cached) cached = getSchema(READONLY_EXTENSIONS);
  return cached;
}

/** Can this build hold a stored doc as every loader loads it (migrated)? */
export function appCanHold(docJSON) {
  return canHold(migrateDoc(docJSON), appSchema());
}
