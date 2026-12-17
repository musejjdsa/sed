// <scene-outliner> — tree of objects/groups. Click selects, Shift-click
// toggles (for grouping). Selecting a group selects its whole subtree for
// moving/rotating; selecting a child inside a group is allowed here even
// though viewport clicks pick the top-level ancestor.

const escapeHtml = (text) => String(text)
  .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;');

export class SceneOutliner extends HTMLElement {
  set store(store) {
    this._store = store;
    store.addEventListener('change', ({ detail }) => {
      if (['scene', 'selection'].includes(detail.kind)) this.render();
    });
    this.render();
  }

  render() {
    const store = this._store;
    if (!store) return;
    const row = (id, depth) => {
      const node = store.scene.nodes[id];
      const selected = store.selection.nodes.includes(id);
      const swatch = node.kind === 'object'
        ? `<span class="swatch" style="background:${node.color}"></span>`
        : '<span class="swatch group-swatch"></span>';
      const children = node.kind === 'group'
        ? node.children.map((child) => row(child, depth + 1)).join('')
        : '';
      const maskTarget = node.kind === 'object' && node.maskFor
        ? store.scene.nodes[node.maskFor]
        : null;
      const label = maskTarget
        ? `${node.name} — mask → ${maskTarget.name}`
        : node.name;
      return `
        <li>
          <sed-button variant="row" toggle data-node="${id}"
            class="outliner-row" ${selected ? 'pressed' : ''}
            style="--depth:${depth}"
            title="${maskTarget
              ? `Mask for ${escapeHtml(maskTarget.name)} — hidden in Rendered panes, cuts its target there`
              : `${node.kind === 'group' ? 'Group' : 'Object'} — Shift-click to add to selection`}">
            ${swatch}<span>${escapeHtml(label)}</span>
            <span class="kind">${node.kind}</span>
          </sed-button>
          ${children ? `<ul>${children}</ul>` : ''}
        </li>`;
    };
    this.innerHTML = `
      <h2>Scene</h2>
      ${store.scene.roots.length
        ? `<ul class="outliner">${store.scene.roots.map((id) => row(id, 0)).join('')}</ul>`
        : '<p class="hint">Empty scene — add a primitive to begin.</p>'}`;
    this.querySelectorAll('[data-node]').forEach((button) => {
      button.addEventListener('click', (event) => {
        if (event.shiftKey) store.toggleNode(button.dataset.node);
        else store.selectNodes([button.dataset.node]);
      });
    });
  }
}
