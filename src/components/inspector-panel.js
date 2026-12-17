// <inspector-panel> — numeric position / rotation for the selected
// object, group or reference plane, vertical move buttons, mask
// assignment (objects), reference-plane settings, and a readout of
// the selected vertex/edge/face. Position/rotation are local to the
// parent group (world when at the root), matching the scene model.

import { loadReferenceImageFile } from '../app/reference-image.js';
import { referenceHeight } from '../model/reference.js';

const ALIGN_VIEWS = [
  ['front', 'Front'], ['right', 'Right'], ['rear', 'Rear'],
  ['left', 'Left'], ['top', 'Top'],
];

const AXES = ['X', 'Y', 'Z'];
const round = (v) => Math.round(v * 1000) / 1000;
const escapeHtml = (text) => String(text)
  .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;');

export class InspectorPanel extends HTMLElement {
  set store(store) {
    this._store = store;
    store.addEventListener('change', ({ detail }) => {
      if (!['scene', 'selection'].includes(detail.kind)) return;
      // Don't clobber a value the user is typing or a slider being
      // dragged (opacity streams transient scene changes). The focused
      // element is the control host (its field lives in shadow DOM).
      if (this.contains(document.activeElement)
        && ['SED-INPUT', 'SED-SLIDER'].includes(document.activeElement?.tagName)) return;
      this.render();
    });
    this.render();
  }

  render() {
    const store = this._store;
    if (!store) return;
    // Rebuilding innerHTML drops keyboard focus; restore it to the
    // control with the same data-focus-key so toggling a checkbox or
    // pressing an align button doesn't strand keyboard users.
    const focusKey = this.contains(document.activeElement)
      ? document.activeElement.dataset?.focusKey : null;
    const restoreFocus = () => {
      if (focusKey) this.querySelector(`[data-focus-key="${focusKey}"]`)?.focus();
    };
    const { selection, scene } = store;
    if (selection.nodes.length !== 1) {
      this.innerHTML = `
        <h2>Inspector</h2>
        <p class="hint">${selection.nodes.length === 0
          ? 'Select an object, group or reference plane to edit it.'
          : `${selection.nodes.length} items selected — Group them to move/rotate as a unit.`}</p>`;
      restoreFocus();
      return;
    }
    const node = scene.nodes[selection.nodes[0]];
    const vectorFields = (label, values, step, dataAttr) => `
      <fieldset>
        <legend>${label}</legend>
        <div class="vector-fields">
          ${values.map((value, axis) => `
            <label><span>${AXES[axis]}</span>
              <sed-input type="number" step="${step}" ${dataAttr}="${axis}"
                aria-label="${label} ${AXES[axis]}"
                value="${round(value)}"></sed-input>
            </label>`).join('')}
        </div>
      </fieldset>`;
    const elementInfo = selection.vertex
      ? `Vertex #${selection.vertex.index} of ${scene.nodes[selection.vertex.nodeId].name} `
        + `at (${scene.nodes[selection.vertex.nodeId].mesh.vertices[selection.vertex.index]
          .map(round).join(', ')}) local`
      : selection.edge
        ? `Edge ${selection.edge.a}–${selection.edge.b} of `
          + `${scene.nodes[selection.edge.nodeId].name}`
        : selection.face
          ? `Face #${selection.face.index} (${scene.nodes[selection.face.nodeId]
            .mesh.faces[selection.face.index].length} sides) of `
            + `${scene.nodes[selection.face.nodeId].name}`
          : null;
    // Mask assignment (objects only): this object cuts its target in
    // Rendered panes. Targets may be objects or groups.
    const maskField = node.kind === 'object' ? `
      <label class="field">
        <span>Mask for (cut in Rendered panes)</span>
        <sed-select data-mask-for aria-label="Mask for"
          value="${node.maskFor ?? ''}">
          <sed-option value="">None — not a mask</sed-option>
          ${Object.values(scene.nodes)
            .filter((n) => n.id !== node.id && n.kind !== 'reference')
            .map((n) => `<sed-option value="${n.id}">`
              + `${escapeHtml(n.name)} (${n.kind})</sed-option>`).join('')}
        </sed-select>
      </label>
      <p class="hint">As a mask, this object is hidden in Rendered panes
        and its volume is cut out of the target there. Solids/Wireframe
        panes keep showing it (ghosted magenta) for positioning.</p>`
      : '';
    const maskedBy = Object.values(scene.nodes)
      .filter((n) => n.kind === 'object' && n.maskFor === node.id)
      .map((n) => n.name);
    // Reference plane settings. Height is derived (width / aspect).
    const checkbox = (attr, label, checked) => `
      <sed-checkbox data-ref-${attr} data-focus-key="ref-${attr}"
        ${checked ? 'checked' : ''}>${label}</sed-checkbox>`;
    const referenceField = node.kind === 'reference' ? `
      <fieldset>
        <legend>Reference image</legend>
        <sed-file-button data-ref-replace accept="image/png,image/jpeg">
          Replace image…</sed-file-button>
        <label class="field">
          <span>Width (m) <span>height ${round(referenceHeight(node))} m</span></span>
          <sed-input type="number" min="0.01" step="0.25" data-ref-width
            aria-label="Reference width (m)" value="${round(node.width)}"></sed-input>
        </label>
        <label class="field">
          <span>Opacity <span data-ref-opacity-out>${Math.round(node.opacity * 100)}%</span></span>
          <sed-slider min="0" max="1" step="0.01" data-ref-opacity
            aria-label="Reference opacity" value="${node.opacity}"></sed-slider>
        </label>
        <label class="field">
          <span>Depth</span>
          <sed-select data-ref-depth data-focus-key="ref-depth"
            aria-label="Reference depth" value="${node.depth}">
            <sed-option value="behind">Behind model</sed-option>
            <sed-option value="normal">Normal (3D occlusion)</sed-option>
            <sed-option value="front">In front (tracing)</sed-option>
          </sed-select>
        </label>
        <label class="field">
          <span>Side</span>
          <sed-select data-ref-side data-focus-key="ref-side"
            aria-label="Reference side" value="${node.side}">
            <sed-option value="front">Front only</sed-option>
            <sed-option value="both">Both sides</sed-option>
          </sed-select>
        </label>
        <div class="checkbox-stack">
          ${checkbox('perspective', 'Show in Perspective', node.showInPerspective)}
          ${checkbox('flip-h', 'Flip Horizontal', node.flipH)}
          ${checkbox('flip-v', 'Flip Vertical', node.flipV)}
          ${checkbox('locked', 'Locked (clicks pass through)', node.locked)}
          ${checkbox('visible', 'Visible', node.visible)}
        </div>
        <p class="hint">Align to view (keeps position):</p>
        <div class="button-grid">
          ${ALIGN_VIEWS.map(([view, label]) => `
            <sed-button data-ref-align="${view}" data-focus-key="align-${view}">${label}</sed-button>`).join('')}
        </div>
      </fieldset>`
      : '';
    this.innerHTML = `
      <h2>Inspector</h2>
      <p class="inspector-name">${escapeHtml(node.name)} <span class="kind">${node.kind}</span></p>
      ${referenceField}
      ${maskField}
      ${maskedBy.length
        ? `<p class="hint">Masked by: ${maskedBy.map(escapeHtml).join(', ')}</p>` : ''}
      ${vectorFields('Position (m)', node.position, 0.25, 'data-position-axis')}
      ${vectorFields('Rotation (degrees)', node.rotationDeg, 5, 'data-rotation-axis')}
      <div class="button-grid">
        <sed-button data-move-y="1" title="Move up one grid cell (PageUp)">
          Move Up<kbd>PgUp</kbd></sed-button>
        <sed-button data-move-y="-1" title="Move down one grid cell (PageDown)">
          Move Down<kbd>PgDn</kbd></sed-button>
      </div>
      ${elementInfo ? `<p class="hint">${elementInfo}</p>` : ''}`;
    const bindVector = (selector, apply) => {
      this.querySelectorAll(selector).forEach((input) => {
        input.addEventListener('change', () => {
          const value = Number.parseFloat(input.value);
          if (!Number.isFinite(value)) {
            this.render();
            return;
          }
          const axis = Number(input.dataset.positionAxis ?? input.dataset.rotationAxis);
          apply(axis, value);
        });
      });
    };
    bindVector('[data-position-axis]', (axis, value) => {
      const position = [...node.position];
      position[axis] = value;
      store.setNodeTransform(node.id, { position });
    });
    bindVector('[data-rotation-axis]', (axis, value) => {
      const rotationDeg = [...node.rotationDeg];
      rotationDeg[axis] = value;
      store.setNodeTransform(node.id, { rotationDeg });
    });
    this.querySelector('[data-mask-for]')?.addEventListener('change', (event) => {
      store.setMaskFor(node.id, event.target.value || null);
      event.target.blur();
    });
    this.querySelectorAll('[data-move-y]').forEach((button) => {
      button.addEventListener('click', () => {
        const step = store.grid.snap ? store.grid.cell : 0.25;
        store.moveSelectedWorld([0, step * Number(button.dataset.moveY), 0]);
      });
    });
    if (node.kind === 'reference') this.wireReference(node);
    restoreFocus();
  }

  wireReference(node) {
    const store = this._store;
    this.querySelector('[data-ref-replace]').addEventListener('change', async (event) => {
      const [file] = event.detail.files;
      if (!file) return;
      try {
        const { image, aspect } = await loadReferenceImageFile(file);
        store.updateReference(node.id, { image, aspect });
        store.setStatus(`Replaced image on ${node.name} (width kept, height refit)`);
      } catch (error) {
        store.setStatus(`Reference image failed: ${error.message}`);
      }
    });
    this.querySelector('[data-ref-width]').addEventListener('change', (event) => {
      const value = Number.parseFloat(event.target.value);
      if (Number.isFinite(value) && value > 0) {
        store.updateReference(node.id, { width: value });
      } else event.target.value = round(node.width);
    });
    // Opacity streams transiently during the drag; history is begun
    // once, on the first input, so the whole drag is one undo step.
    let opacityHistoryBegun = false;
    const opacitySlider = this.querySelector('[data-ref-opacity]');
    opacitySlider.addEventListener('input', () => {
      if (!opacityHistoryBegun) {
        store.beginHistory();
        opacityHistoryBegun = true;
      }
      const value = Number.parseFloat(opacitySlider.value);
      this.querySelector('[data-ref-opacity-out]').textContent =
        `${Math.round(value * 100)}%`;
      store.updateReference(node.id, { opacity: value }, { transient: true });
    });
    opacitySlider.addEventListener('change', () => { opacityHistoryBegun = false; });
    const select = (selector, field, label) => {
      this.querySelector(selector).addEventListener('change', (event) => {
        store.updateReference(node.id, { [field]: event.target.value });
        store.setStatus(`${node.name}: ${label} ${event.target.value}`);
      });
    };
    select('[data-ref-depth]', 'depth', 'depth');
    select('[data-ref-side]', 'side', 'side');
    const toggle = (selector, field, label) => {
      this.querySelector(selector).addEventListener('change', (event) => {
        store.updateReference(node.id, { [field]: event.target.checked });
        store.setStatus(`${node.name}: ${label} ${event.target.checked ? 'on' : 'off'}`);
      });
    };
    toggle('[data-ref-perspective]', 'showInPerspective', 'show in Perspective');
    toggle('[data-ref-flip-h]', 'flipH', 'flip horizontal');
    toggle('[data-ref-flip-v]', 'flipV', 'flip vertical');
    toggle('[data-ref-locked]', 'locked', 'locked');
    toggle('[data-ref-visible]', 'visible', 'visible');
    this.querySelectorAll('[data-ref-align]').forEach((button) => {
      button.addEventListener('click', () => {
        store.alignReference(node.id, button.dataset.refAlign);
      });
    });
  }
}
