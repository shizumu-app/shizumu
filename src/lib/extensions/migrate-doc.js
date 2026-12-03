// The load migrations, in the order every loader applies them: old
// taskList/bulletList/orderedList/taskItem to the unified list,
// algorithmBlock to recipeBlock, flat-paragraph qaBlocks to qaPairs. Each is
// idempotent on a migrated doc. One function so the editor's mount, its page
// switch and its sync pull cannot drift apart, and so the content-format
// check (src/lib/content-format.js) judges the doc the editor will actually
// load rather than the stored one.
import { migrateListSchema } from "./migrate-list-schema.js";
import { migrateRecipeSchema } from "./migrate-recipe-schema.js";
import { migrateQASchema } from "./migrate-qa-schema.js";

/** @param {any} json @returns {any} */
export function migrateDoc(json) {
  return migrateQASchema(migrateRecipeSchema(migrateListSchema(json)));
}
