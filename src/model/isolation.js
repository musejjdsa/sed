// Isolated view (View > Isolate Selection, Alt+I): editor state
// only — never scene JSON/autosave, never node visibility. The
// isolated set is fixed at entry (selection changes do not widen
// it; Re-isolate Selection replaces it), while descendants are
// resolved live so dragging an item into an isolated group, or
// editing/grouping inside it, keeps working. Nodes created while
// isolated join the set (store mutate diff) so a duplicate/add
// does not vanish the moment it is made.
//
// Roots are the selected nodes plus element owners (a selected
// face/edge/vertex isolates its whole object). Ancestor groups
// are NOT roots: render traversal still walks through them, but
// only root subtrees draw/pick. Isolated leaves display as On
// even when their own/ancestor visibility is Ghost/Off — the
// point is a focused view of the selection — and exit restores
// the exact prior display because visibility was never mutated.

import { descendantsOf, normalizeNodeSelection } from './scene-model.js';

export const isolationRootIds = (scene, selection) => {
  const nodes = selection?.nodes ?? [];
  const owners = (selection?.elements ?? []).map((el) => el?.nodeId);
  // Element owners are already mirrored into selection.nodes, but
  // accept either shape (tests / stale selections).
  return normalizeNodeSelection(scene, [...nodes, ...owners]);
};

export const createIsolation = (scene, selection) => {
  const rootIds = isolationRootIds(scene, selection);
  if (!rootIds.length) return null;
  const names = rootIds.map((id) => scene.nodes[id]?.name ?? id);
  return {
    rootIds,
    label: names.length === 1
      ? names[0]
      : `${names.length} items (${names.join(', ')})`,
  };
};

// Every node id that may draw/pick: roots + their live
// descendants. Missing roots (deleted, or an undo away) simply
// contribute nothing until they exist again.
export const isolatedNodeIds = (scene, isolation) => {
  const ids = new Set();
  for (const rootId of isolation?.rootIds ?? []) {
    if (!scene?.nodes?.[rootId]) continue;
    ids.add(rootId);
    for (const id of descendantsOf(scene, rootId)) ids.add(id);
  }
  return ids;
};

export const isIsolatedNode = (scene, isolation, id) => (
  !isolation || isolatedNodeIds(scene, isolation).has(id)
);

// Display visibility under isolation: non-isolated nodes vanish
// ('off' for render/pick purposes); isolated nodes show On
// regardless of their stored tri-state.
export const isolationDisplayVisibility = (
  scene, isolation, id, effective,
) => {
  if (!isolation) return effective;
  return isolatedNodeIds(scene, isolation).has(id) ? 'on' : 'off';
};

// Nodes created by an edit while isolated join as new roots
// (descendants of existing roots are already covered live).
export const addCreatedToIsolation = (scene, isolation, createdIds) => {
  if (!isolation || !createdIds?.length) return isolation;
  const covered = isolatedNodeIds(scene, isolation);
  const additions = [...new Set(createdIds)].filter(
    (id) => scene.nodes[id] && !covered.has(id),
  );
  if (!additions.length) return isolation;
  return {
    ...isolation,
    rootIds: normalizeNodeSelection(
      scene, [...isolation.rootIds, ...additions],
    ),
  };
};

// --- pane camera snapshot / restore -------------------------------------
// Plain-data snapshot of one CameraRig (view type + ortho centre/
// frustum + perspective orbit). modeler-app snapshots every pane
// plus the layout before isolating and restores it verbatim on
// exit, so the regular view returns with the same camera angles
// even though the active pane was framed on the selection and
// other panes were orbited/panned while isolated.

const vectorArray = (vector) => (
  Array.isArray(vector) ? [...vector] : vector.toArray()
);

export const snapshotCameraRig = (rig) => ({
  view: rig.view,
  center: vectorArray(rig.center),
  frustumHeight: rig.frustumHeight,
  orbitTarget: vectorArray(rig.orbitTarget),
  orbitRadius: rig.orbitRadius,
  orbitTheta: rig.orbitTheta,
  orbitPhi: rig.orbitPhi,
});

const restoreVector = (vector, values) => {
  if (Array.isArray(vector)) {
    vector.splice(0, vector.length, ...values);
  } else if (typeof vector.set === 'function') {
    vector.set(...values);
  } else if (typeof vector.copy === 'function') {
    vector.copy({ x: values[0], y: values[1], z: values[2] });
  }
};

export const restoreCameraRig = (rig, snapshot) => {
  if (!rig || !snapshot) return rig;
  rig.view = snapshot.view;
  restoreVector(rig.center, snapshot.center);
  rig.frustumHeight = snapshot.frustumHeight;
  restoreVector(rig.orbitTarget, snapshot.orbitTarget);
  rig.orbitRadius = snapshot.orbitRadius;
  rig.orbitTheta = snapshot.orbitTheta;
  rig.orbitPhi = snapshot.orbitPhi;
  rig.update?.();
  return rig;
};
