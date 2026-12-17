// <scene-outliner> — tree of objects/groups/reference planes. Click
// selects, Shift-click toggles (for grouping). Selecting a group
// selects its whole subtree for moving/rotating; selecting a child
// inside a group is allowed here even though viewport clicks pick the
// top-level ancestor. Reference rows carry eye (visible) and lock
// toggles — a locked plane is selectable here (to unlock) even though
// viewport clicks pass through it.

import {
  EYE_ICON, EYE_OFF_ICON, LOCK_ICON, REFERENCE_ICON, UNLOCK_ICON,
} from './icons.js';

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
    const focusKey = this.contains(document.activeElement)
      ? document.activeElement.dataset?.focusKey : null;
    const row = (id, depth) => {
      const node = store.scene.nodes[id];
      const selected = store.selection.nodes.includes(id);
      const swatch = node.kind === 'object'
        ? `<span class="swatch" style="background:${node.color}"></span>`
        : node.kind === 'reference'
          ? `<span class="swatch reference-swatch">${REFERENCE_ICON}</span>`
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
      const title = maskTarget
        ? `Mask for ${escapeHtml(maskTarget.name)} — hidden in Rendered panes, cuts its target there`
        : node.kind === 'reference'
          ? `Reference plane${node.locked ? ' (locked — viewport clicks pass through)' : ''}`
            + ' — Shift-click to add to selection'
          : `${node.kind === 'group' ? 'Group' : 'Object'} — Shift-click to add to selection`;
      const toggles = node.kind === 'reference' ? `
          <sed-tooltip text="${node.visible ? 'Hide reference plane' : 'Show reference plane'}">
            <sed-button variant="icon" toggle data-ref-visible="${id}"
              data-focus-key="eye-${id}" ${node.visible ? 'pressed' : ''}
              aria-label="${node.visible ? 'Hide' : 'Show'} ${escapeHtml(node.name)}">
              ${node.visible ? EYE_ICON : EYE_OFF_ICON}</sed-button>
          </sed-tooltip>
          <sed-tooltip text="${node.locked ? 'Unlock (viewport clicks select it)' : 'Lock (viewport clicks pass through)'}">
            <sed-button variant="icon" toggle data-ref-locked="${id}"
              data-focus-key="lock-${id}" ${node.locked ? 'pressed' : ''}
              aria-label="${node.locked ? 'Unlock' : 'Lock'} ${escapeHtml(node.name)}">
              ${node.locked ? LOCK_ICON : UNLOCK_ICON}</sed-button>
          </sed-tooltip>` : '';
      return `
        <li>
          <div class="outliner-row-wrap">
            <sed-button variant="row" toggle data-node="${id}"
              class="outliner-row" ${selected ? 'pressed' : ''}
              style="--depth:${depth}" title="${title}">
              ${swatch}<span>${escapeHtml(label)}</span>
              <span class="kind">${node.kind}</span>
            </sed-button>
            ${toggles}
          </div>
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
    const wireToggle = (selector, field, label) => {
      this.querySelectorAll(selector).forEach((button) => {
        button.addEventListener('click', () => {
          const id = button.dataset.refVisible ?? button.dataset.refLocked;
          const node = store.scene.nodes[id];
          store.updateReference(id, { [field]: !node[field] });
          store.setStatus(`${node.name}: ${label} ${node[field] ? 'on' : 'off'}`);
        });
      });
    };
    wireToggle('[data-ref-visible]', 'visible', 'visible');
    wireToggle('[data-ref-locked]', 'locked', 'locked');
    if (focusKey) this.querySelector(`[data-focus-key="${focusKey}"]`)?.focus();
  }
}
