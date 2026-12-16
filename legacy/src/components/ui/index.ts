/**
 * The component layer, as far as this branch keeps it.
 *
 * The rewrite built 23 components (`rewrite-ui` tag, `docs/ui-rewrite.md`). None
 * of the layout components survived: the shell and its two navigation surfaces
 * were reverted with the rest, and the prototype shell (`src/ui/PrototypeShell`)
 * owns navigation now. What remains here are the two small primitives the
 * current pages actually import.
 */

export { default as Progress } from './Progress';
export { default as Tooltip } from './Tooltip';
