// Status-bar contextual hint (pure, tested).
//
// One short line naming the current tool and its main modifier,
// shown at the right of the status bar while transient status
// messages keep the left. Priority mirrors what a press would
// do next: armed cleave/inset first, then the gizmo, then the
// edit mode. Isolation appends its exit key rather than
// replacing the tool hint — editing continues inside it.

// Modifier scheme (v1.57.0): no modifier = grid snap, Shift =
// alignment while dragging (add-to-selection at press), Alt =
// cleave intersection / camera navigation. Shift = fine where
// alignment has no meaning (Rotate/Scale/face arrow).
// Ctrl/Cmd+click (v1.63.0) drills into groups: it selects the
// item beneath the pointer instead of its top-level group, and
// Ctrl+Shift+click adds that item.
const MODE_HINTS = {
  object: 'Object · drag · Shift add/align · Ctrl drill · C cleave',
  vertex: 'Vertex · drag pull · Shift add/align · Ctrl drill',
  edge: 'Edge · drag pull · Shift add/align · Ctrl drill',
  face: 'Face · Shift align · Ctrl drill · X extrude · I inset',
};

const GIZMO_HINTS = {
  move: 'Move gizmo · drag handle · Shift align · Q select',
  rotate: 'Rotate gizmo · drag ring · Shift fine · Q select',
  scale: 'Scale gizmo · drag handle · Shift fine · Q select',
};

export const statusHintFor = ({
  mode = 'object',
  gizmoMode = null,
  cleaveArmed = false,
  cleavePointPlaced = false,
  insetArmed = false,
  isolated = false,
  walkthrough = false,
  walkFly = false,
} = {}) => {
  let hint;
  if (walkthrough) {
    hint = walkFly
      ? 'Walkthrough · WASD fly · Space/C up/down · F walk · [ ] scale · Esc'
      : 'Walkthrough · WASD move · Space jump · F fly · [ ] scale · Esc exit';
  } else if (cleaveArmed) {
    hint = mode === 'face'
      ? (cleavePointPlaced
        ? 'Cleave · click second edge · Shift align · Alt intersect'
        : 'Cleave · click edge · Shift align · Alt intersect · Esc')
      : 'Cleave · drag line · Shift align · Alt intersect · Esc';
  } else if (insetArmed) {
    hint = 'Inset · drag adjust · click/Enter commit · Esc cancel';
  } else if (GIZMO_HINTS[gizmoMode]) {
    hint = GIZMO_HINTS[gizmoMode];
  } else {
    hint = MODE_HINTS[mode] ?? MODE_HINTS.object;
  }
  return isolated && !walkthrough ? `${hint} · Alt+I exit isolation` : hint;
};
