// <tool-panel> — the Materials library in the sidebar, collapsed
// to a swatch row until expanded. Face operations and grid
// controls live in the contextual tool options bar under the top
// menu (tool-options-bar.js); modes/gizmos in the top toolbar;
// object actions in the Edit/Model menus.

import { escapeHtml } from './escape-html.js';
import { loadReferenceImageFile } from '../app/reference-image.js';
import {
  formatLength, parseLengthToMetres,
} from '../model/units.js';
import {
  BUMP_PRESETS, bumpPreset, defaultMaterialBump, normalizeMaterialBump,
} from '../model/bump.js';

export class ToolPanel extends HTMLElement {
  set store(store) {
    this._store = store;
    store.addEventListener('change', ({ detail }) => {
      if (!['selection', 'scene', 'materials'].includes(detail.kind)) return;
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
        <span class="swatch" style="${material.texture?.image
          ? `background-image:url(&quot;${escapeHtml(material.texture.image)}&quot;);background-size:cover`
          : `background:${escapeHtml(material.color)}`}"></span>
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
        <sed-button data-material-action="delete" variant="danger"
          ${selected ? '' : 'disabled'}>Delete</sed-button>
      </div>
      <p class="hint">Select a material to edit it here; apply it
        from Inspector &gt; Material.</p>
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
      ${colorField('emissive', 'Emissive')}
      ${this.textureSection(selected)}
      ${this.bumpSection(selected)}` : ''}`;
  }

  // Material texture (textures.js): image + default tile size
  // only — offset/scale/rotation are per face (Inspector >
  // Texture). Upload embeds a data URL capped at 2048px, like
  // reference planes (loadReferenceImageFile).
  textureSection(material) {
    const store = this._store;
    const texture = material.texture ?? null;
    const unitLabel = store.unitSystem === 'imperial' ? 'ft/in' : 'm';
    return `
      <fieldset class="material-texture">
        <legend>Texture</legend>
        ${texture ? `
        <img class="material-texture-preview" alt=""
          src="${escapeHtml(texture.image)}">
        <p class="hint">${escapeHtml(texture.name || 'Embedded image')}
          — tiles every ${escapeHtml(formatLength(texture.size, store.unitSystem))}${store.unitSystem === 'imperial' ? '' : ' m'}</p>
        <label class="field">
          <span>Default size (${unitLabel}, tile width)</span>
          <sed-input type="text" unit="m" unit-system="${store.unitSystem}"
            data-material-texture-size aria-label="Texture default size (${unitLabel})"
            value="${escapeHtml(formatLength(texture.size, store.unitSystem))}"></sed-input>
        </label>` : `
        <p class="hint">No texture. Add an image; per-face
          offset/scale/rotation live in Inspector &gt; Texture.</p>`}
        <div class="button-grid">
          <sed-file-button data-material-texture-file
            accept="image/png,image/jpeg,image/webp,image/gif">
            ${texture ? 'Replace image…' : 'Add image…'}</sed-file-button>
          ${texture ? `<sed-button data-material-texture-remove
            variant="danger">Remove</sed-button>` : ''}
        </div>
      </fieldset>`;
  }

  // Procedural bump / relief (bump.js): preset heightfield over
  // the same world-space UVs as the image texture, so it works
  // with or without one. Rendered panes only. 'Custom' (own
  // image) is reserved and disabled for now.
  bumpSection(material) {
    const bump = normalizeMaterialBump(material.bump);
    const preset = bump ? bumpPreset(bump.preset) : null;
    const options = [
      '<sed-option value="">None</sed-option>',
      ...BUMP_PRESETS.map((entry) => (
        `<sed-option value="${escapeHtml(entry.id)}">`
        + `${escapeHtml(entry.label)}</sed-option>`
      )),
      '<sed-option value="custom" disabled>Custom (coming later)</sed-option>',
    ].join('');
    return `
      <fieldset class="material-bump">
        <legend>Bump / Relief</legend>
        <label class="field">
          <span>Preset</span>
          <sed-select data-material-bump-preset
            aria-label="Bump preset" value="${escapeHtml(bump?.preset ?? '')}">
            ${options}
          </sed-select>
        </label>
        ${bump ? `
        <p class="hint">${escapeHtml(preset.description)}.
          Rendered panes only.</p>
        <label class="field">
          <span>Strength <span data-material-bump-strength-out>${
            Math.round(bump.strength * 100)}%</span></span>
          <sed-slider min="0" max="1" step="0.01"
            data-material-bump-strength aria-label="Bump strength"
            value="${bump.strength}"></sed-slider>
        </label>
        <label class="field">
          <span>Scale <span data-material-bump-scale-out>${
            bump.scale}×</span></span>
          <sed-slider min="0.25" max="12" step="0.25"
            data-material-bump-scale aria-label="Bump scale"
            value="${bump.scale}"></sed-slider>
        </label>` : `
        <p class="hint">Optional relief texture (orange peel,
          grain, weave…) — no image needed.</p>`}
      </fieldset>`;
  }

  render() {
    const store = this._store;
    if (!store) return;
    this.innerHTML = `
      <section>
        <h2>Materials</h2>
        ${this.materialsCollapsedRow()}
        ${this.materialsExpanded ? this.materialsSection() : ''}
      </section>`;
    this.querySelector('[data-materials-toggle]')
      .addEventListener('click', () => {
        this.materialsExpanded = !this.materialsExpanded;
        this.render();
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
        <span class="swatch" style="${material.texture?.image
          ? `background-image:url(&quot;${escapeHtml(material.texture.image)}&quot;);background-size:cover`
          : `background:${escapeHtml(material.color)}`}"></span>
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
    this.querySelector('[data-material-texture-file]')
      ?.addEventListener('change', async (event) => {
        const [file] = event.detail.files;
        if (!file) {
          store.recordDiagnostic('Texture image', 'success', 'cancelled');
          return;
        }
        store.setStatus(`Texture image: selected ${file.name}, reading…`);
        store.recordDiagnostic('Texture image', 'success',
          `selected ${file.name} (${file.size} bytes), reading`);
        try {
          const { image, aspect } = await loadReferenceImageFile(file);
          store.recordDiagnostic('Texture image', 'success',
            `loaded ${file.name}, applying`);
          const current = store.scene.materials[materialId]?.texture;
          store.updateMaterial(materialId, {
            texture: {
              image,
              name: file.name,
              size: current?.size ?? 2,
              aspect,
            },
          });
          store.setStatus(`Texture ${current ? 'replaced' : 'added'} on `
            + `${store.scene.materials[materialId].name}`);
          store.recordDiagnostic('Texture image', 'success',
            `applied ${file.name} to `
            + `${store.scene.materials[materialId].name}`);
        } catch (error) {
          store.setStatus(`Texture image failed: ${error.message}`);
          store.recordDiagnostic('Texture image', 'failed',
            `${file.name} ${error.message}`);
        }
      });
    this.querySelector('[data-material-texture-remove]')
      ?.addEventListener('click', () => {
        store.updateMaterial(materialId, { texture: null });
        store.setStatus(`Texture removed from `
          + `${store.scene.materials[materialId].name}`);
      });
    this.querySelector('[data-material-texture-size]')
      ?.addEventListener('change', (event) => {
        const value = parseLengthToMetres(
          event.target.value, store.unitSystem,
        );
        const texture = store.scene.materials[materialId]?.texture;
        if (!texture || value === null || !(value > 0)) {
          this.render();
          return;
        }
        store.updateMaterial(materialId, {
          texture: { ...texture, size: value },
        });
      });
    this.querySelector('[data-material-bump-preset]')
      ?.addEventListener('change', (event) => {
        const presetId = event.target.value;
        store.updateMaterial(materialId, {
          bump: presetId ? defaultMaterialBump(presetId) : null,
        });
        const material = store.scene.materials[materialId];
        store.setStatus(presetId
          ? `Bump ${bumpPreset(presetId)?.label ?? presetId} on ${material.name}`
          : `Bump removed from ${material.name}`);
        this.render();
      });
    for (const field of ['strength', 'scale']) {
      const sliderEl = this.querySelector(`[data-material-bump-${field}]`);
      sliderEl?.addEventListener('input', () => {
        beginOnce();
        const bump = normalizeMaterialBump(
          store.scene.materials[materialId]?.bump,
        );
        if (!bump) return;
        const value = Number.parseFloat(sliderEl.value);
        const out = this.querySelector(
          `[data-material-bump-${field}-out]`,
        );
        if (out) {
          out.textContent = field === 'strength'
            ? `${Math.round(value * 100)}%` : `${value}×`;
        }
        store.updateMaterial(materialId, {
          bump: { ...bump, [field]: value },
        }, { transient: true });
      });
      sliderEl?.addEventListener('change', () => { historyBegun = false; });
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
