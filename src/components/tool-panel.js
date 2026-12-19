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
      if (['mode', 'selection', 'scene', 'cleave'].includes(detail.kind)) this.render();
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
          <sed-button data-action="add-cylinder" title="Add Cylinder (Y)">Cylinder<kbd>Y</kbd></sed-button>
          <sed-button data-action="duplicate" ${hasSelection ? '' : 'disabled'}>
            Duplicate<kbd>Ctrl+D</kbd></sed-button>
          <sed-button data-action="delete" ${hasSelection ? '' : 'disabled'}
            title="${{
              object: 'Delete selected item(s) (Del)',
              vertex: 'Vertex delete not available (Del)',
              edge: 'Dissolve selected edge(s) (Del)',
              face: 'Delete selected face(s) (Del)',
            }[store.mode]}">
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
          <sed-button data-action="cleave" toggle
            ${store.cleaveArmed ? 'pressed' : ''}
            ${(store.mode === 'face' && selection.face)
              || (store.mode === 'object' && hasSelection) ? '' : 'disabled'}
            title="Cleave (C): Face mode click two edge points; Object mode drag a line in an ortho view (Shift snaps to vertices)">
            Cleave<kbd>C</kbd></sed-button>
        </div>
        <p class="hint">Negative distance extrudes inward.</p>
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
      `;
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
      cleave: () => store.toggleCleave(),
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
