// <tool-panel> — edit modes, object actions, face operations, grouping,
// and grid settings (cell size + snap toggle).

import { MODE_ICONS } from './icons.js';
import { loadReferenceImageFile } from '../app/reference-image.js';

const MODES = [
  ['object', 'Object', 'O'],
  ['vertex', 'Vertex', 'V'],
  ['edge', 'Edge', 'E'],
  ['face', 'Face', 'A'],
];

export class ToolPanel extends HTMLElement {
  set store(store) {
    this._store = store;
    store.addEventListener('change', ({ detail }) => {
      if (['mode', 'selection', 'scene'].includes(detail.kind)) this.render();
    });
    this.render();
  }

  render() {
    const store = this._store;
    if (!store) return;
    const { selection } = store;
    const hasSelection = selection.nodes.length > 0;
    const singleGroup = selection.nodes.length === 1
      && store.scene.nodes[selection.nodes[0]]?.kind === 'group';
    const modeButtons = MODES.map(([mode, label, key]) => `
      <sed-tooltip text="${label} mode (${key})">
        <sed-button toggle data-mode="${mode}"
          ${store.mode === mode ? 'pressed' : ''}
          aria-label="${label} mode (key ${key})">${MODE_ICONS[mode]}${label}<kbd>${key}</kbd></sed-button>
      </sed-tooltip>`).join('');
    this.innerHTML = `
      <section>
        <h2>Edit mode</h2>
        <div class="button-grid">${modeButtons}</div>
      </section>
      <section>
        <h2>Objects</h2>
        <div class="button-grid">
          <sed-button data-action="add" title="Add Box (B)">Add Box<kbd>B</kbd></sed-button>
          <sed-button data-action="add-sphere" title="Add Sphere (P)">Sphere<kbd>P</kbd></sed-button>
          <sed-button data-action="add-cylinder" title="Add Cylinder (C)">Cylinder<kbd>C</kbd></sed-button>
          <sed-button data-action="duplicate" ${hasSelection ? '' : 'disabled'}>
            Duplicate<kbd>Ctrl+D</kbd></sed-button>
          <sed-button data-action="delete" ${hasSelection ? '' : 'disabled'}>
            Delete<kbd>Del</kbd></sed-button>
          <sed-button data-action="group"
            ${selection.nodes.length >= 2 ? '' : 'disabled'}
            title="Group selected top-level items (Ctrl+G)">Group<kbd>Ctrl+G</kbd></sed-button>
          <sed-button data-action="ungroup" ${singleGroup ? '' : 'disabled'}
            title="Ungroup (Ctrl+Shift+G)">Ungroup</sed-button>
          <sed-file-button data-add-reference accept="image/png,image/jpeg"
            title="Add a reference image plane facing the active pane's view">
            Add Reference Image…</sed-file-button>
        </div>
        <p class="hint">Reference images are flat planes in the scene:
          they pan/zoom with the environment, can be dragged (Object
          mode), sized in metres, faded, layered behind/in front of the
          model, and locked so clicks pass through — see the inspector
          when one is selected, eye/lock toggles in the Scene list.</p>
        <p class="hint">Shift-click objects (viewport or outliner) to select
          several, then Group. Shift-drag an object to add it to the
          selection and move the whole selection together.</p>
        <p class="hint">Masks: select an object and set “Mask for” in the
          inspector — Rendered panes cut its volume out of the target
          (e.g. sphere inside a cube leaves the corners); Solids/Wireframe
          keep showing the mask ghosted so you can position it.</p>
      </section>
      <section>
        <h2>Face operations</h2>
        <label class="field">
          <span>Extrude distance (m)</span>
          <sed-input type="number" step="0.25" data-extrude-distance
            aria-label="Extrude distance (m)"
            value="${store.extrudeDistance}"></sed-input>
        </label>
        <div class="button-grid">
          <sed-button data-action="split" ${selection.face ? '' : 'disabled'}
            title="Split selected face across opposite edge midpoints (S)">
            Split Face<kbd>S</kbd></sed-button>
          <sed-button data-action="extrude" ${selection.face ? '' : 'disabled'}
            title="Extrude selected face along its normal (X)">
            Extrude<kbd>X</kbd></sed-button>
        </div>
        <p class="hint">Select a face in Face mode first. Negative distance extrudes inward.</p>
      </section>
      <section>
        <h2>Grid</h2>
        <label class="field">
          <span>Cell size (m)</span>
          <sed-input type="number" min="0.05" step="0.25" data-grid-cell
            aria-label="Grid cell size (m)" value="${store.grid.cell}"></sed-input>
        </label>
        <sed-checkbox data-grid-snap ${store.grid.snap ? 'checked' : ''}>
          Snap dragging to grid
        </sed-checkbox>
      </section>
      <section>
        <h2>Layout</h2>
        <p class="hint">Four panes: three stacked left, one large right.
          Each pane's header icon buttons choose its view (duplicates
          allowed) and, after the separator, its rendering — Rendered
          (lit), Solids (flat fill) or Wireframe (edges only); hover an
          icon for its name. Zoom/frame buttons sit at the top-right.
          Click a pane to make it active — keys 1–6 and Frame act on
          the active pane. Drag the separators
          to resize; double-click one to reset it. Layout and rendering
          modes are remembered.</p>
      </section>`;
    this.querySelectorAll('[data-mode]').forEach((button) => {
      button.addEventListener('click', () => store.setMode(button.dataset.mode));
    });
    const actions = {
      add: () => store.addBox(),
      'add-sphere': () => store.addSphere(),
      'add-cylinder': () => store.addCylinder(),
      duplicate: () => store.duplicateSelected(),
      delete: () => store.deleteSelected(),
      group: () => store.groupSelected(),
      ungroup: () => store.ungroupSelected(),
      split: () => store.splitSelectedFace(),
      extrude: () => store.extrudeSelectedFace(),
    };
    this.querySelectorAll('[data-action]').forEach((button) => {
      button.addEventListener('click', actions[button.dataset.action]);
    });
    this.querySelector('[data-add-reference]').addEventListener('change', async (event) => {
      const [file] = event.detail.files;
      if (!file) return;
      try {
        store.addReferencePlane(await loadReferenceImageFile(file));
      } catch (error) {
        store.setStatus(`Reference image failed: ${error.message}`);
      }
    });
    this.querySelector('[data-extrude-distance]').addEventListener('change', (event) => {
      const value = Number.parseFloat(event.target.value);
      if (Number.isFinite(value) && value !== 0) store.setExtrudeDistance(value);
      else event.target.value = store.extrudeDistance;
    });
    this.querySelector('[data-grid-cell]').addEventListener('change', (event) => {
      const value = Number.parseFloat(event.target.value);
      if (Number.isFinite(value) && value > 0) store.setGrid({ cell: value });
      else event.target.value = store.grid.cell;
    });
    this.querySelector('[data-grid-snap]').addEventListener('change', (event) => {
      store.setGrid({ snap: event.target.checked });
    });
  }
}
