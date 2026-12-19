// <tool-panel> — edit modes, object actions, face operations,
// materials library, grouping, and grid settings (cell size + snap).

import { MODE_ICONS, GIZMO_ICONS } from './icons.js';
import { loadReferenceImageFile } from '../app/reference-image.js';
import { escapeHtml } from './escape-html.js';

const hasSelectionForMaterial = (store) => (
  store.selection.elements.length > 0 || store.selection.nodes.length > 0
);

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
      if (!['mode', 'selection', 'scene', 'cleave', 'materials', 'gizmo', 'inset']
        .includes(detail.kind)) return;
      // Don't clobber a material field being edited / slider being
      // dragged (edits stream transient scene changes).
      if (this.contains(document.activeElement)
        && ['SED-INPUT', 'SED-SLIDER', 'INPUT']
          .includes(document.activeElement?.tagName)) return;
      this.render();
    });
    this.render();
  }

  materialsSection() {
    const store = this._store;
    const materials = Object.values(store.scene.materials ?? {});
    const selected = store.scene.materials?.[store.selectedMaterialId] ?? null;
    const rows = materials.map((material) => `
      <sed-button variant="row" toggle data-material="${escapeHtml(material.id)}"
        ${material.id === store.selectedMaterialId ? 'pressed' : ''}
        aria-label="Select material ${escapeHtml(material.name)}">
        <span class="swatch" style="background:${escapeHtml(material.color)}"></span>
        <span class="material-name">${escapeHtml(material.name)}</span>
      </sed-button>`).join('');
    const slider = (field, label) => `
      <label class="field">
        <span>${label} <span data-material-${field}-out>${
          Math.round(selected[field] * 100)}%</span></span>
        <sed-slider min="0" max="1" step="0.01" data-material-${field}
          aria-label="Material ${label.toLowerCase()}"
          value="${selected[field]}"></sed-slider>
      </label>`;
    const colorField = (field, label) => `
      <label class="field material-color-field">
        <span>${label}</span>
        <span class="material-color-row">
          <input type="color" data-material-${field}
            aria-label="Material ${label.toLowerCase()}"
            value="${escapeHtml(selected[field])}">
          <span class="material-color-value" data-material-${field}-value>${
            escapeHtml(selected[field])}</span>
        </span>
      </label>`;
    return `
      <div class="material-list">${rows || '<p class="hint">No materials.</p>'}</div>
      <div class="button-grid">
        <sed-button data-material-action="new">New Material</sed-button>
        <sed-button data-material-action="duplicate"
          ${selected ? '' : 'disabled'}>Duplicate</sed-button>
        <sed-button data-material-action="apply"
          ${selected && hasSelectionForMaterial(store) ? '' : 'disabled'}
          title="Apply to selected faces/objects (edges/vertices: adjacent faces)">
          Apply to Selection</sed-button>
        <sed-button data-material-action="delete" variant="danger"
          ${selected ? '' : 'disabled'}>Delete</sed-button>
      </div>
      ${selected ? `
      <label class="field">
        <span>Name</span>
        <sed-input type="text" data-material-name aria-label="Material name"
          value="${escapeHtml(selected.name)}"></sed-input>
      </label>
      ${colorField('color', 'Color')}
      ${slider('roughness', 'Roughness')}
      ${slider('metalness', 'Metalness')}
      ${slider('opacity', 'Opacity')}
      ${colorField('emissive', 'Emissive')}` : ''}`;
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
    const gizmoButtons = [
      ['select', 'Select', 'Q', null],
      ['move', 'Move', 'W', 'move'],
      ['rotate', 'Rotate', 'R', 'rotate'],
      ['scale', 'Scale', 'T', 'scale'],
    ].map(([icon, label, key, gizmoMode]) => `
      <sed-tooltip text="${label} gizmo (${key})">
        <sed-button toggle data-gizmo="${gizmoMode ?? ''}"
          ${store.gizmoMode === gizmoMode ? 'pressed' : ''}
          aria-label="${label} gizmo (key ${key})">${GIZMO_ICONS[icon]}${label}<kbd>${key}</kbd></sed-button>
      </sed-tooltip>`).join('');
    this.innerHTML = `
      <section>
        <h2>Edit mode</h2>
        <div class="button-grid">${modeButtons}</div>
      </section>
      <section>
        <h2>Transform</h2>
        <div class="button-grid">${gizmoButtons}</div>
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
          <sed-button data-action="merge-weld"
            ${store.mode === 'object' && store.mergeableObjectCount() ? '' : 'disabled'}
            title="Merge selected objects into one and weld coincident vertices (one object: weld cleanup)">
            Merge &amp; Weld</sed-button>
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
        <label class="field">
          <span>Inset distance (m)</span>
          <sed-input type="number" min="0.001" step="0.05" data-inset-distance
            aria-label="Inset distance (m)"
            value="${store.insetDistance}"></sed-input>
        </label>
        <div class="button-grid">
          <sed-button data-action="split" ${selection.face ? '' : 'disabled'}
            title="Split selected face across opposite edge midpoints (S)">
            Split Face<kbd>S</kbd></sed-button>
          <sed-button data-action="extrude" ${selection.face ? '' : 'disabled'}
            title="Extrude selected face along its normal (X)">
            Extrude<kbd>X</kbd></sed-button>
          <sed-button data-action="inset" toggle
            ${store.insetArmed ? 'pressed' : ''}
            ${store.mode === 'face' && selection.elements.some((el) => el.kind === 'face') ? '' : 'disabled'}
            title="Inset selected face(s) (I): drag to adjust amount, click/Enter commits, Escape cancels">
            Inset<kbd>I</kbd></sed-button>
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
        <h2>Materials</h2>
        ${this.materialsSection()}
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
    this.querySelectorAll('[data-gizmo]').forEach((button) => {
      button.addEventListener('click', () => {
        store.setGizmoMode(button.dataset.gizmo || null);
      });
    });
    const actions = {
      add: () => store.addBox(),
      'add-sphere': () => store.addSphere(),
      'add-cylinder': () => store.addCylinder(),
      duplicate: () => store.duplicateSelected(),
      delete: () => store.deleteSelected(),
      group: () => store.groupSelected(),
      ungroup: () => store.ungroupSelected(),
      'merge-weld': () => store.mergeAndWeldSelected(),
      split: () => store.splitSelectedFace(),
      extrude: () => store.extrudeSelectedFace(),
      inset: () => (store.insetArmed ? store.commitInset() : store.armInset()),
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
    this.querySelector('[data-inset-distance]').addEventListener('change', (event) => {
      const value = Number.parseFloat(event.target.value);
      if (Number.isFinite(value) && value > 0) store.setInsetDistance(value);
      else event.target.value = store.insetDistance;
    });
    this.querySelector('[data-grid-cell]').addEventListener('change', (event) => {
      const value = Number.parseFloat(event.target.value);
      if (Number.isFinite(value) && value > 0) store.setGrid({ cell: value });
      else event.target.value = store.grid.cell;
    });
    this.querySelector('[data-grid-snap]').addEventListener('change', (event) => {
      store.setGrid({ snap: event.target.checked });
    });
    this.wireMaterials();
  }

  wireMaterials() {
    const store = this._store;
    this.querySelectorAll('[data-material]').forEach((button) => {
      button.addEventListener('click', () => {
        store.selectMaterial(button.dataset.material);
      });
    });
    const actions = {
      new: () => store.createMaterial(),
      duplicate: () => store.duplicateMaterial(),
      apply: () => store.applyMaterial(),
      delete: () => store.deleteMaterial(),
    };
    this.querySelectorAll('[data-material-action]').forEach((button) => {
      button.addEventListener('click', actions[button.dataset.materialAction]);
    });
    const materialId = store.selectedMaterialId;
    if (!store.scene.materials?.[materialId]) return;
    this.querySelector('[data-material-name]')?.addEventListener('change', (event) => {
      const name = event.target.value.trim();
      if (name) store.updateMaterial(materialId, { name });
      else event.target.value = store.scene.materials[materialId].name;
    });
    // Colour + slider edits stream transiently (live preview on
    // every assigned face); history begins once per drag/pick so
    // the whole edit is one undo step.
    let historyBegun = false;
    const beginOnce = () => {
      if (!historyBegun) {
        store.beginHistory();
        historyBegun = true;
      }
    };
    for (const field of ['color', 'emissive']) {
      const input = this.querySelector(`[data-material-${field}]`);
      input?.addEventListener('input', () => {
        beginOnce();
        const out = this.querySelector(`[data-material-${field}-value]`);
        if (out) out.textContent = input.value;
        store.updateMaterial(materialId, { [field]: input.value },
          { transient: true });
      });
      input?.addEventListener('change', () => { historyBegun = false; });
    }
    for (const field of ['roughness', 'metalness', 'opacity']) {
      const sliderEl = this.querySelector(`[data-material-${field}]`);
      sliderEl?.addEventListener('input', () => {
        beginOnce();
        const value = Number.parseFloat(sliderEl.value);
        const out = this.querySelector(`[data-material-${field}-out]`);
        if (out) out.textContent = `${Math.round(value * 100)}%`;
        store.updateMaterial(materialId, { [field]: value },
          { transient: true });
      });
      sliderEl?.addEventListener('change', () => { historyBegun = false; });
    }
  }
}
