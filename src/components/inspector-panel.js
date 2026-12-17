// <inspector-panel> — numeric position / rotation for the selected object
// or group, vertical move buttons, and a readout of the selected
// vertex/edge/face. Position/rotation are local to the parent group
// (world when at the root), matching the scene model.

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
      // Don't clobber a value the user is typing. The focused element
      // is the <sed-input> host (its field lives in shadow DOM).
      if (this.contains(document.activeElement)
        && document.activeElement?.tagName === 'SED-INPUT') return;
      this.render();
    });
    this.render();
  }

  render() {
    const store = this._store;
    if (!store) return;
    const { selection, scene } = store;
    if (selection.nodes.length !== 1) {
      this.innerHTML = `
        <h2>Inspector</h2>
        <p class="hint">${selection.nodes.length === 0
          ? 'Select an object or group to edit its position and rotation.'
          : `${selection.nodes.length} items selected — Group them to move/rotate as a unit.`}</p>`;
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
            .filter((n) => n.id !== node.id)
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
    this.innerHTML = `
      <h2>Inspector</h2>
      <p class="inspector-name">${escapeHtml(node.name)} <span class="kind">${node.kind}</span></p>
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
  }
}
