// Pure contextual tool-options model: derive the slim options
// bar under the top menu from a plain snapshot of store state.
// No DOM here — tool-options-bar.js renders the descriptor and
// wires each item id back to the existing store action, so the
// bar, menus, sidebar and keyboard can never diverge.
//
// Context precedence (one drag tool at a time, as in the store):
// armed cleave > armed inset > transform gizmo > edit mode.
// The grid group (show/snap/cell/settings) is always present at
// the right end; it moved here from the top toolbar so grid
// controls live in exactly one place.

import {
  normalizeUnitSystem, unitSystemShortLabel,
} from '../model/units.js';

const MODE_LABELS = {
  object: 'Object mode',
  vertex: 'Vertex mode',
  edge: 'Edge mode',
  face: 'Face mode',
};

const GIZMO_LABELS = {
  move: 'Move gizmo',
  rotate: 'Rotate gizmo',
  scale: 'Scale gizmo',
};

// Snap behaviour per gizmo, for the bar's hint text. Mirrors the
// controller: Move snaps to grid/vertices, Rotate to 15° steps,
// Scale to 0.1 steps — all gated by the Snap toggle.
const GIZMO_SNAP_HINTS = {
  move: 'Snap: grid + vertices · Shift aligns',
  rotate: 'Snap: 15° steps',
  scale: 'Snap: 0.1 steps',
};

const plural = (count, noun) => `${count} ${noun}${count === 1 ? '' : 's'}`;

// "No selection" / "Box" / "3 objects" / "2 faces" /
// "1 object · 2 faces". A single selected node shows its name;
// element-only selections count by kind.
export const selectionSummary = (selection) => {
  const nodes = selection?.nodes ?? [];
  const elements = selection?.elements ?? [];
  if (!nodes.length && !elements.length) return 'No selection';
  const parts = [];
  if (nodes.length === 1 && !elements.length && nodes[0].name) {
    parts.push(nodes[0].name);
  } else if (nodes.length) {
    parts.push(plural(nodes.length, 'object'));
  }
  for (const [kind, noun, nouns] of [
    ['vertex', 'vertex', 'vertices'],
    ['edge', 'edge', 'edges'],
    ['face', 'face', 'faces'],
  ]) {
    const count = elements.filter((el) => el.kind === kind).length;
    if (count) parts.push(`${count} ${count === 1 ? noun : nouns}`);
  }
  return parts.join(' · ');
};

// Plain snapshot of everything the bar reads, extracted from the
// store so buildToolOptions stays testable without a Store.
export const toolOptionsStateFromStore = (store) => ({
  unitSystem: normalizeUnitSystem(store.unitSystem),
  mode: store.mode,
  gizmoMode: store.gizmoMode,
  view: store.view,
  grid: { ...store.grid },
  extrudeDistance: store.extrudeDistance,
  insetDistance: store.insetDistance,
  insetArmed: store.insetArmed
    ? { amount: store.insetArmed.amount }
    : null,
  cleaveArmed: Boolean(store.cleaveArmed),
  cleaveHasPoint: Boolean(store.cleavePoint),
  pivotEnabled: Boolean(store.pivot?.enabled),
  selection: {
    nodes: store.selection.nodes.map((id) => ({
      id,
      name: store.scene.nodes[id]?.name ?? null,
      kind: store.scene.nodes[id]?.kind ?? null,
    })),
    elements: store.selection.elements.map((el) => ({ kind: el.kind })),
    hasFace: Boolean(store.selection.face),
    faceCount: store.selection.elements
      .filter((el) => el.kind === 'face').length,
  },
});

// Length item: value stays internal metres; the bar formats it
// (and parses edits) in the current unit system.
const numberItem = (id, label, value, { min, step, title }, unitSystem) => ({
  id, kind: 'number', label, value, min, step,
  unit: unitSystemShortLabel(unitSystem), unitSystem, title,
});

const buttonItem = (id, label, {
  disabled = false, pressed = false, shortcut = null, title = null,
} = {}) => ({
  id, kind: 'button', label, disabled, pressed, shortcut, title,
});

const toggleItem = (id, label, checked, title) => ({
  id, kind: 'toggle', label, checked: Boolean(checked), title,
});

const textItem = (id, text) => ({ id, kind: 'text', text });

// The bar descriptor: { context, title, summary, items, grid }.
// `items` are the contextual controls (left/centre); `grid` is
// the always-present grid group (right). Item ids are the wiring
// contract with tool-options-bar.js.
export const buildToolOptions = (state) => {
  const { selection } = state;
  const unitSystem = normalizeUnitSystem(state.unitSystem);
  const unitLabel = unitSystemShortLabel(unitSystem);
  const summary = selectionSummary(selection);
  const grid = [
    toggleItem('grid-show', 'Grid', state.grid.show !== false,
      'Show grid in active pane'),
    toggleItem('grid-snap', 'Snap', state.grid.snap,
      'Snap dragging to grid'),
    numberItem('grid-cell', 'Cell', state.grid.cell, {
      min: 0.05, step: 0.25, title: `Grid cell size (${unitLabel})`,
    }, unitSystem),
  ];

  if (state.cleaveArmed) {
    const faceMode = state.mode === 'face';
    return {
      context: 'cleave',
      title: 'Cleave',
      summary,
      grid,
      items: [
        textItem('cleave-state', faceMode
          ? (state.cleaveHasPoint
            ? 'Click the second edge point'
            : 'Click an edge point · Shift vertices · Alt intersections')
          : 'Drag a line across the object · Shift/Alt snap'),
        buttonItem('cancel-cleave', 'Cancel', {
          shortcut: 'Esc', title: 'Cancel cleave (Escape)',
        }),
      ],
    };
  }

  if (state.insetArmed) {
    return {
      context: 'inset',
      title: 'Inset',
      summary,
      grid,
      items: [
        numberItem('inset-distance', 'Amount', state.insetArmed.amount, {
          min: 0.001, step: 0.05, title: `Inset amount (${unitLabel})`,
        }, unitSystem),
        buttonItem('commit-inset', 'Commit', {
          shortcut: 'Enter',
          title: 'Commit inset (click in a pane or Enter)',
        }),
        buttonItem('cancel-inset', 'Cancel', {
          shortcut: 'Esc', title: 'Cancel inset (Escape)',
        }),
      ],
    };
  }

  if (state.gizmoMode) {
    const items = [textItem('gizmo-snap-hint',
      GIZMO_SNAP_HINTS[state.gizmoMode] ?? '')];
    if (state.gizmoMode !== 'move') {
      items.push(toggleItem('pivot', 'Custom pivot', state.pivotEnabled,
        'Rotate/scale about the custom pivot instead of the centroid'));
    }
    return {
      context: `gizmo-${state.gizmoMode}`,
      title: GIZMO_LABELS[state.gizmoMode] ?? 'Gizmo',
      summary,
      grid,
      items,
    };
  }

  const title = MODE_LABELS[state.mode] ?? 'Object mode';
  let items;
  if (state.mode === 'face') {
    items = [
      numberItem('extrude-distance', 'Extrude', state.extrudeDistance, {
        step: 0.25,
        title: `Extrude distance (${unitLabel}) — negative extrudes inward`,
      }, unitSystem),
      buttonItem('extrude', 'Extrude', {
        disabled: !selection.hasFace, shortcut: 'X',
        title: 'Extrude selected face along its normal (X)',
      }),
      numberItem('inset-distance', 'Inset', state.insetDistance, {
        min: 0.001, step: 0.05, title: `Inset distance (${unitLabel})`,
      }, unitSystem),
      buttonItem('inset', 'Inset', {
        disabled: !selection.faceCount, shortcut: 'I',
        title: 'Inset selected face(s) (I): drag to adjust, click/Enter commits',
      }),
      buttonItem('split-face', 'Split', {
        disabled: !selection.hasFace, shortcut: 'S',
        title: 'Split selected face across opposite edge midpoints (S)',
      }),
      buttonItem('cleave', 'Cleave', {
        disabled: !selection.hasFace, shortcut: 'C',
        title: 'Cleave (C): click two edge points',
      }),
      buttonItem('join-faces', 'Join', {
        disabled: selection.faceCount < 2, shortcut: 'J',
        title: 'Join Faces (J): merge selected adjacent coplanar '
          + 'faces of one object into one face',
      }),
    ];
  } else if (state.mode === 'vertex' || state.mode === 'edge') {
    const count = selection.elements.length;
    items = [
      buttonItem('create-face', 'Create Face', {
        disabled: count < 3, shortcut: 'Shift+F',
        title: 'Create a face from the selected vertices/edges (Shift+F)',
      }),
      buttonItem('delete', 'Delete', {
        disabled: !count, shortcut: 'Del',
        title: state.mode === 'vertex'
          ? 'Dissolve selected vertex/vertices (Delete)'
          : 'Dissolve selected edge(s) (Delete)',
      }),
    ];
  } else {
    const count = selection.nodes.length;
    items = [
      buttonItem('duplicate', 'Duplicate', {
        disabled: !count, title: 'Duplicate selected item(s)',
      }),
      buttonItem('group', 'Group', {
        disabled: count < 2, title: 'Group selected items',
      }),
      buttonItem('cleave', 'Cleave', {
        disabled: !count, shortcut: 'C',
        title: 'Cleave (C): drag a line across the selected object(s)',
      }),
      buttonItem('delete', 'Delete', {
        disabled: !count, shortcut: 'Del',
        title: 'Delete selected item(s) (Delete)',
      }),
    ];
  }
  return {
    context: `mode-${state.mode}`, title, summary, grid, items,
  };
};
