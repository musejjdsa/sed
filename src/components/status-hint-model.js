// Status-bar contextual hint (pure, tested).
//
// One short line naming the current tool and its main modifier,
// shown at the right of the status bar while transient status
// messages keep the left. Priority mirrors what a press would
// do next: armed cleave/inset first, then the gizmo, then the
// edit mode. Isolation appends its exit key rather than
// replacing the tool hint — editing continues inside it.

const MODE_HINTS = {
  object: 'Object · drag move · Shift add · C cleave',
  vertex: 'Vertex · drag pull · Shift add · Shift+F create face',
  edge: 'Edge · drag pull · Shift add · Shift+F create face',
  face: 'Face · X extrude · I inset · C cleave',
};

const GIZMO_HINTS = {
  move: 'Move gizmo · drag handle · Shift align · Q select',
  rotate: 'Rotate gizmo · drag ring · Q select',
  scale: 'Scale gizmo · drag handle · Q select',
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
      ? 'Walkthrough · WASD fly · Space/C up/down · F walk · Esc exit'
      : 'Walkthrough · WASD move · Space jump · Shift sprint · F fly · Esc exit';
  } else if (cleaveArmed) {
    hint = mode === 'face'
      ? (cleavePointPlaced
        ? 'Cleave · click second edge · Alt intersection · Esc cancel'
        : 'Cleave · click edge point · Alt intersection · Esc cancel')
      : 'Cleave · drag line · Alt intersection · Esc cancel';
  } else if (insetArmed) {
    hint = 'Inset · drag adjust · click/Enter commit · Esc cancel';
  } else if (GIZMO_HINTS[gizmoMode]) {
    hint = GIZMO_HINTS[gizmoMode];
  } else {
    hint = MODE_HINTS[mode] ?? MODE_HINTS.object;
  }
  return isolated && !walkthrough ? `${hint} · Alt+I exit isolation` : hint;
};
