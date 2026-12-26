// Pane cursor affordances (pure, tested).
//
// One priority order for every pane state, so the cursor always
// names the thing a press would do next:
//   active drag      grabbing (marquee/cleave: crosshair)
//   armed cleave     crosshair
//   armed inset      ew-resize (horizontal travel sets amount)
//   pivot/face arrow grab
//   gizmo handle     grab (move/rotate), nwse-resize (scale)
//   Space held       grab (pan is armed)
//   hovered item     grab (click selects, drag pulls — every mode)
//   otherwise        default
//
// The controller gathers the state; this module only decides.

export const cursorFor = ({
  dragType = null,
  cleaveArmed = false,
  insetArmed = false,
  overPivot = false,
  overFaceArrow = false,
  gizmoMode = null,
  overGizmoHandle = false,
  spaceDown = false,
  hoverKind = null,
} = {}) => {
  if (dragType) {
    return dragType === 'marquee' || dragType === 'cleave'
      ? 'crosshair'
      : 'grabbing';
  }
  if (cleaveArmed) return 'crosshair';
  if (insetArmed) return 'ew-resize';
  if (overPivot || overFaceArrow) return 'grab';
  if (overGizmoHandle) return gizmoMode === 'scale' ? 'nwse-resize' : 'grab';
  if (spaceDown) return 'grab';
  if (hoverKind) return 'grab';
  return 'default';
};
