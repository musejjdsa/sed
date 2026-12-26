// <tool-panel> — contextual sidebar sections: Face operations
// (Face mode only) and the Materials library, collapsed to a
// swatch row until expanded. Modes/gizmos/grid live in the top
// toolbar; object actions live in the Edit/Model menus.

import { escapeHtml } from './escape-html.js';

const hasSelectionForMaterial = (store) => (
  store.selection.elements.length > 0 || store.selection.nodes.length > 0
);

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
    const faceSection = store.mode === 'face' ? `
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
            ${selection.elements.some((el) => el.kind === 'face') ? '' : 'disabled'}
            title="Inset selected face(s) (I): drag to adjust amount, click/Enter commits, Escape cancels">
            Inset<kbd>I</kbd></sed-button>
          <sed-button data-action="cleave" toggle
            ${store.cleaveArmed ? 'pressed' : ''}
            ${selection.face ? '' : 'disabled'}
            title="Cleave (C): click two edge points (Shift snaps to vertices, Alt to edge intersections)">
            Cleave<kbd>C</kbd></sed-button>
        </div>
        <p class="hint">Negative distance extrudes inward.</p>
      </section>` : '';
    this.innerHTML = `
      ${faceSection}
      <section>
        <h2>Materials</h2>
        ${this.materialsCollapsedRow()}
        ${this.materialsExpanded ? this.materialsSection() : ''}
      </section>`;
    const actions = {
      split: () => store.splitSelectedFace(),
      extrude: () => store.extrudeSelectedFace(),
      inset: () => (store.insetArmed ? store.commitInset() : store.armInset()),
      cleave: () => store.toggleCleave(),
    };
    this.querySelectorAll('[data-action]').forEach((button) => {
      button.addEventListener('click', actions[button.dataset.action]);
    });
    this.querySelector('[data-materials-toggle]')
      .addEventListener('click', () => {
        this.materialsExpanded = !this.materialsExpanded;
        this.render();
      });
    this.querySelector('[data-extrude-distance]')
      ?.addEventListener('change', (event) => {
        const value = Number.parseFloat(event.target.value);
        if (Number.isFinite(value) && value !== 0) store.setExtrudeDistance(value);
        else event.target.value = store.extrudeDistance;
      });
    this.querySelector('[data-inset-distance]')
      ?.addEventListener('change', (event) => {
        const value = Number.parseFloat(event.target.value);
        if (Number.isFinite(value) && value > 0) store.setInsetDistance(value);
        else event.target.value = store.insetDistance;
      });
    this.wireMaterials();
  }

  // Collapsed materials: swatch strip (click selects) + selected
  // name + expand toggle. The full editor renders only expanded.
  materialsCollapsedRow() {
    const store = this._store;
    const materials = Object.values(store.scene.materials ?? {});
    const selected = store.scene.materials?.[store.selectedMaterialId] ?? null;
    const swatches = materials.map((material) => `
      <sed-button variant="icon" toggle data-material="${escapeHtml(material.id)}"
        ${material.id === store.selectedMaterialId ? 'pressed' : ''}
        aria-label="Select material ${escapeHtml(material.name)}"
        title="${escapeHtml(material.name)}">
        <span class="swatch" style="background:${escapeHtml(material.color)}"></span>
      </sed-button>`).join('');
    return `
      <div class="materials-row">
        <div class="materials-swatches">${swatches}</div>
        <span class="material-name">${selected
          ? escapeHtml(selected.name) : 'No materials'}</span>
        <sed-button data-materials-toggle toggle
          ${this.materialsExpanded ? 'pressed' : ''}
          aria-expanded="${Boolean(this.materialsExpanded)}"
          aria-label="${this.materialsExpanded ? 'Collapse' : 'Expand'} materials editor">
          ${this.materialsExpanded ? '▾' : '▸'}
        </sed-button>
      </div>`;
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
