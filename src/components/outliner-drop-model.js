// Pure drop-target resolution for outliner drag-and-drop
// (scene-outliner.js supplies the visible rows' geometry; this
// decides what a pointer height means). Keeping it DOM-free makes
// the before/after/into zones unit-testable, like
// outliner-menu-model.js.
//
// Rows: [{ id, parentId, kind, siblingIndex, top, bottom }] in
// display order (collapsed groups' children are absent). The
// result is a reparent instruction for store.moveNodesToParent:
//   { kind: 'before'|'after', targetId, parentId, index }
//     insert among targetId's siblings at index (pre-move terms);
//   { kind: 'into', targetId, parentId: targetId, index: null }
//     append inside the group.
// Validity (cycle, no-op) is planReparent's job, not this file's:
// the component paints the indicator from that verdict.

export const resolveOutlinerDrop = (rows, y) => {
  if (!rows?.length || !Number.isFinite(y)) return null;
  let row = rows.find((entry) => y >= entry.top && y < entry.bottom);
  if (!row) {
    // Above the first row inserts before it; below the last row
    // inserts after it (the component's root drop zone sits below
    // the list and handles "out to root" explicitly).
    row = y < rows[0].top ? rows[0] : rows[rows.length - 1];
    const before = y < rows[0].top;
    return {
      kind: before ? 'before' : 'after',
      targetId: row.id,
      parentId: row.parentId ?? null,
      index: row.siblingIndex + (before ? 0 : 1),
    };
  }
  const height = Math.max(1, row.bottom - row.top);
  const fraction = (y - row.top) / height;
  if (row.kind === 'group' && fraction >= 0.25 && fraction <= 0.75) {
    return {
      kind: 'into', targetId: row.id, parentId: row.id, index: null,
    };
  }
  const before = row.kind === 'group' ? fraction < 0.25 : fraction < 0.5;
  return {
    kind: before ? 'before' : 'after',
    targetId: row.id,
    parentId: row.parentId ?? null,
    index: row.siblingIndex + (before ? 0 : 1),
  };
};
