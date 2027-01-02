// Pure menu model for the top menu bar (File / Edit / Model /
// View / Preferences). menu-bar.js renders this and dispatches
// 'menu-action' with the item id; modeler-app owns what each id
// does. Keeping the structure + enabled/checked logic here makes
// it unit-testable without a DOM.
//
// Item shape: { id, label, shortcut?, disabled?, checked?,
//               kind?: 'checkbox'|'radio', submenu?: [items] }
// Separator:  { separator: true }

const item = (id, label, extra = {}) => ({ id, label, ...extra });
const sep = () => ({ separator: true });

// Align / Center in the active ortho view. Center items move
// only the active (last-selected) node to the other selected
// nodes' combined bbox (references never move); edge items
// (Left/Right/Bottom/Top) move almost every selected item to
// the extreme item's screen edge, which stays. Depth is always
// untouched. Shared by the Edit and Model menus (same ids).
const alignSubmenu = (state) => item('align', 'Align', {
  disabled: !state.canAlign,
  submenu: [
    item('align-center', 'Center in View', { disabled: !state.canAlign }),
    sep(),
    item('align-horizontal-min', 'Align Left', { disabled: !state.canAlign }),
    item('align-horizontal-center', 'Align Center Horizontally', {
      disabled: !state.canAlign,
    }),
    item('align-horizontal-max', 'Align Right', { disabled: !state.canAlign }),
    sep(),
    item('align-vertical-min', 'Align Bottom', { disabled: !state.canAlign }),
    item('align-vertical-center', 'Align Center Vertically', {
      disabled: !state.canAlign,
    }),
    item('align-vertical-max', 'Align Top', { disabled: !state.canAlign }),
    sep(),
    // Distribute centres: 3+ items, outermost two unmoved.
    item('distribute-horizontal', 'Distribute Horizontally', {
      disabled: !state.canDistribute,
    }),
    item('distribute-vertical', 'Distribute Vertically', {
      disabled: !state.canDistribute,
    }),
  ],
});

// `state` is a plain snapshot (menuStateFromStore below, or a
// literal in tests) so this stays free of store internals.
export const buildMenus = (state) => [
  {
    id: 'file',
    label: 'File',
    items: [
      item('scenes', 'Scenes…'),
      item('new-scene', 'New Scene'),
      sep(),
      item('import-scene', 'Import…'),
      item('export-scene', 'Export JSON…'),
      // Binary glTF for other tools (Blender/Unity/web viewers):
      // visible raw objects only, references excluded — see
      // src/model/gltf-export.js for the exact rules.
      item('export-glb', 'Export GLB…'),
      sep(),
      // Library items: reusable objects with metadata/variants.
      item('export-library-item', 'Export Library Item…', {
        disabled: !state.canExportLibraryItem,
      }),
      item('add-library-variant', 'Add Library Variant…', {
        disabled: !state.canExportLibraryItem,
      }),
      item('import-library-items', 'Import Library Item(s)…'),
      item('insert-from-library', 'Insert from Library…'),
    ],
  },
  {
    id: 'edit',
    label: 'Edit',
    items: [
      item('undo', 'Undo', { shortcut: 'Ctrl+Z', disabled: !state.canUndo }),
      item('redo', 'Redo', { shortcut: 'Ctrl+Shift+Z', disabled: !state.canRedo }),
      sep(),
      item('duplicate', 'Duplicate', {
        shortcut: 'Ctrl+D', disabled: !state.hasSelection,
      }),
      item('duplicate-linked', 'Duplicate Linked', {
        shortcut: 'Alt+D', disabled: !state.hasSelection,
      }),
      item('make-single-user', 'Make Single User', {
        disabled: !state.canMakeSingleUser,
      }),
      item('delete', state.deleteLabel, {
        shortcut: 'Del', disabled: !state.hasSelection,
      }),
      sep(),
      // Texture copy/paste (JED style): Object mode whole
      // object, Face mode selected face, Edge/Vertex adjacent
      // faces — material + per-face transform travel together.
      item('copy-texture', 'Copy Texture', {
        shortcut: 'Ctrl+Shift+C', disabled: !state.canCopyTexture,
      }),
      item('paste-texture', 'Paste Texture', {
        shortcut: 'Ctrl+Shift+V', disabled: !state.canPasteTexture,
      }),
      sep(),
      // Selection locks: locked items/groups cannot be selected
      // (clicks pass through); unlock from the Scene list.
      item('lock-selection', 'Lock Selection', {
        disabled: !state.hasSelection,
      }),
      item('unlock-all', 'Unlock All', {
        disabled: !state.hasLocked,
      }),
      sep(),
      item('group', 'Group', {
        shortcut: 'Ctrl+G', disabled: state.selectionCount < 2,
      }),
      item('ungroup', 'Ungroup', {
        shortcut: 'Ctrl+Shift+G', disabled: !(state.canUngroup ?? state.singleGroup),
      }),
      item('merge-weld', 'Merge & Weld', { disabled: !state.canMergeWeld }),
      item('union', 'Boolean Union', { disabled: !state.canUnion }),
      item('cleanup', 'Cleanup', { disabled: !state.canCleanup }),
      // Join Faces (Face mode): selected adjacent coplanar
      // faces of one object merge into one n-gon. Same id in
      // Edit and Model, like Align.
      item('join-faces', 'Join Faces', {
        shortcut: 'J', disabled: !state.canJoinFaces,
      }),
      alignSubmenu(state),
    ],
  },
  {
    id: 'model',
    label: 'Model',
    items: [
      item('add-box', 'Add Box', { shortcut: 'B' }),
      item('add-sphere', 'Add Sphere', { shortcut: 'P' }),
      item('add-cylinder', 'Add Cylinder', { shortcut: 'Y' }),
      item('add-plane', 'Add Plane', { shortcut: 'L' }),
      item('add-circle', 'Add Circle', { shortcut: 'K' }),
      item('add-reference', 'Add Reference Image…'),
      // Human scale figures: billboard silhouettes (adult 5'11",
      // child 4'8" by default) standing in the current view.
      item('add-adult-figure', 'Add Adult Figure'),
      item('add-child-figure', 'Add Child Figure'),
      // Wall In: generate wall/ceiling/floor boxes around the
      // selected object/group's world bounds (wall-in-dialog).
      item('wall-in', 'Wall In…', { disabled: !state.canWallIn }),
      sep(),
      item('cleave', 'Cleave', {
        shortcut: 'C', kind: 'checkbox',
        checked: state.cleaveArmed, disabled: !state.canCleave,
      }),
      item('inset', 'Inset', {
        shortcut: 'I', kind: 'checkbox',
        checked: state.insetArmed, disabled: !state.canInset,
      }),
      item('extrude', 'Extrude', {
        shortcut: 'X', disabled: !state.hasFace,
      }),
      item('split-face', 'Split Face', {
        shortcut: 'S', disabled: !state.hasFace,
      }),
      item('create-face', 'Create Face', {
        shortcut: 'Shift+F', disabled: !state.canCreateFace,
      }),
      item('join-faces', 'Join Faces', {
        shortcut: 'J', disabled: !state.canJoinFaces,
      }),
      sep(),
      item('bake-mask', 'Bake Mask', { disabled: !state.canBakeMask }),
      item('bake-intersection', 'Bake Intersection', {
        disabled: !state.canBakeIntersection,
      }),
      item('boolean-union', 'Boolean Union', { disabled: !state.canUnion }),
      item('model-cleanup', 'Cleanup', { disabled: !state.canCleanup }),
      alignSubmenu(state),
      sep(),
      // Bake local position/rotation into geometry (scale is
      // already baked by the inspector/gizmo, so no Scale item).
      item('apply-transforms', 'Apply Transforms', {
        disabled: !state.canApplyTransforms,
        submenu: [
          item('apply-rotation', 'Apply Rotation', {
            disabled: !state.canApplyTransforms,
          }),
          item('apply-position', 'Apply Position', {
            disabled: !state.canApplyTransforms,
          }),
          item('apply-all', 'Apply All', {
            disabled: !state.canApplyTransforms,
          }),
        ],
      }),
      sep(),
      // Custom pivot: rotate/scale about a placed point instead
      // of the selection centroid (drag its marker in a pane).
      item('pivot', 'Pivot', {
        submenu: [
          item('toggle-pivot', 'Custom Pivot', {
            kind: 'checkbox', checked: state.pivotEnabled,
          }),
          item('pivot-to-centroid', 'Set Pivot to Selection Centroid', {
            disabled: !state.hasSelection && !state.hasElements,
          }),
          item('pivot-reset', 'Reset Pivot', {
            disabled: !state.pivotEnabled,
          }),
          sep(),
          item('set-origin-to-pivot', 'Set Origin to Pivot', {
            disabled: !state.canSetOriginToPivot,
          }),
        ],
      }),
      sep(),
      item('flip-faces', 'Flip Faces', {
        shortcut: 'Shift+N', disabled: !state.canFlipFaces,
      }),
      item('recalculate-outside', 'Recalculate Outside', {
        shortcut: 'N', disabled: !state.canRecalculateOutside,
      }),
    ],
  },
  {
    id: 'view',
    label: 'View',
    items: [
      item('frame', 'Frame Selection', { shortcut: 'F' }),
      item('command-palette', 'Command Palette', { shortcut: 'Ctrl+K' }),
      // Radial mode/gizmo picker at the cursor (Q alone is the
      // Select gizmo, hence Alt+Q); flick + release Alt, or click.
      item('pie-menu', 'Mode / Gizmo Pie Menu', { shortcut: 'Alt+Q' }),
      // Isolated view: only the selection (group descendants /
      // element owners) renders and picks, framed in the active
      // pane; exit restores the pre-isolation cameras/layout.
      // I is Inset, hence Alt+I.
      item('toggle-isolation', 'Isolate Selection', {
        shortcut: 'Alt+I', kind: 'checkbox',
        checked: Boolean(state.isolated),
        disabled: !state.isolated && !state.canIsolate,
      }),
      item('re-isolate', 'Re-isolate Selection', {
        disabled: !state.isolated || !state.canIsolate,
      }),
      // First-person walkthrough: drop into the scene at eye
      // height (WASD/mouse, gravity, jump, collision; F fly).
      // W alone is the Move gizmo, hence Alt+W. Esc exits and
      // restores the editor cameras/layout.
      item('toggle-walkthrough', 'Walkthrough', {
        shortcut: 'Alt+W', kind: 'checkbox',
        checked: Boolean(state.walkthrough),
      }),
      sep(),
      item('toggle-normals', 'Normals', {
        kind: 'checkbox', checked: state.showNormals,
      }),
      item('toggle-perspective-camera',
        'Perspective Camera in Ortho Views', {
          kind: 'checkbox', checked: state.showPerspectiveCamera,
        }),
      item('toggle-nest-instances', 'Nest Instances in Outliner', {
        kind: 'checkbox', checked: state.nestInstancesInOutliner,
      }),
      item('toggle-grid', 'Grid', {
        kind: 'checkbox', checked: state.showGrid,
      }),
      item('toggle-snap', 'Snap to Grid', {
        kind: 'checkbox', checked: state.snap,
      }),
      sep(),
      item('toggle-diagnostics', 'Diagnostics', {
        kind: 'checkbox', checked: state.diagnosticsOpen,
      }),
      sep(),
      item('layout-reset', 'Reset Layout'),
    ],
  },
  {
    id: 'preferences',
    label: 'Preferences',
    items: [
      item('theme', 'Theme', {
        submenu: [
          // Light theme is not implemented yet (Sampson: keep it
          // disabled for now) — present but disabled, no theme code.
          item('theme-dark', 'Dark', { kind: 'radio', checked: true }),
          item('theme-light', 'Light', {
            kind: 'radio', checked: false, disabled: true,
          }),
        ],
      }),
      sep(),
      // Perspective floor grid only around the selection
      // (feathered disc); off = full floor grid.
      item('toggle-spotlight-grid', 'Spotlight Grid', {
        kind: 'checkbox', checked: state.spotlightGrid,
      }),
      sep(),
      item('all-preferences', 'All Preferences…', { shortcut: 'Ctrl+,' }),
    ],
  },
];

const DELETE_LABELS = {
  object: 'Delete',
  vertex: 'Dissolve Vertex/Vertices',
  edge: 'Dissolve Edge(s)',
  face: 'Delete Face(s)',
};

// Snapshot the store fields the menus depend on. Bake Mask is
// enabled when the single selected node is a mask (bake it) or a
// target with masks on it (bake all) — mirroring the inspector
// buttons, which stay as the contextual route.
export const menuStateFromStore = (store) => {
  const { selection } = store;
  const single = selection.nodes.length === 1
    ? store.scene.nodes[selection.nodes[0]]
    : null;
  const maskedTarget = single && Object.values(store.scene.nodes)
    .some((node) => node.kind !== 'reference' && node.kind !== 'figure'
      && node.maskFor === single.id);
  const intersectedTarget = single && Object.values(store.scene.nodes)
    .some((node) => node.kind !== 'reference' && node.kind !== 'figure'
      && node.intersectFor === single.id);
  return {
    canUndo: store.undoStack.length > 0,
    canRedo: store.redoStack.length > 0,
    hasSelection: selection.nodes.length > 0,
    hasLocked: store.hasLockedNodes(),
    selectionCount: store.selectedRootIds().length,
    singleGroup: single?.kind === 'group',
    canUngroup: selection.nodes.some(
      (id) => store.scene.nodes[id]?.kind === 'group',
    ),
    canMergeWeld: store.mode === 'object' && store.mergeableObjectCount() > 0,
    canUnion: store.canUnionSelected(),
    canCleanup: store.canCleanupSelected(),
    canJoinFaces: store.canJoinFacesSelected(),
    canWallIn: store.canWallInSelected(),
    canExportLibraryItem: store.canExportLibraryItem(),
    canCopyTexture: store.canCopyTexture(),
    canPasteTexture: store.canPasteTexture(),
    canAlign: store.canAlignSelected(),
    canDistribute: store.canDistributeSelected(),
    canMakeSingleUser: store.canMakeSingleUser(),
    deleteLabel: DELETE_LABELS[store.mode] ?? 'Delete',
    cleaveArmed: store.cleaveArmed,
    canCleave: (store.mode === 'face' && Boolean(selection.face))
      || (store.mode === 'object' && selection.nodes.length > 0)
      || store.cleaveArmed,
    insetArmed: Boolean(store.insetArmed),
    canInset: (store.mode === 'face'
      && selection.elements.some((el) => el.kind === 'face'))
      || Boolean(store.insetArmed),
    hasFace: Boolean(selection.face)
      || selection.elements.some((el) => el.kind === 'face'),
    // Enabled whenever a fill could be attempted; the store
    // refuses with a reason (open loop, multi-object, …).
    canCreateFace: (store.mode === 'vertex' || store.mode === 'edge')
      && selection.elements
        .filter((el) => el.kind === store.mode).length >= 3,
    canBakeMask: Boolean(single
      && ((!['reference', 'figure'].includes(single.kind) && single.maskFor) || maskedTarget)),
    canBakeIntersection: Boolean(single
      && ((!['reference', 'figure'].includes(single.kind) && single.intersectFor)
        || intersectedTarget)),
    canApplyTransforms: selection.nodes.length > 0,
    hasElements: selection.elements.length > 0,
    pivotEnabled: Boolean(store.pivot?.enabled),
    canSetOriginToPivot: store.canSetOriginToPivot(),
    canFlipFaces: store.canFlipFaces(),
    canRecalculateOutside: store.canRecalculateOutside(),
    isolated: Boolean(store.isolation),
    canIsolate: store.canIsolateSelection(),
    walkthrough: Boolean(store.walkthroughActive),
    showNormals: store.showNormals,
    showPerspectiveCamera: Boolean(store.showPerspectiveCamera),
    nestInstancesInOutliner: store.nestInstancesInOutliner !== false,
    // Active pane's grid (per-pane toggles live in pane headers).
    showGrid: store.grid.show !== false,
    snap: store.grid.snap,
    spotlightGrid: Boolean(store.spotlightGrid),
    diagnosticsOpen: Boolean(store.diagnosticsOpen),
  };
};
