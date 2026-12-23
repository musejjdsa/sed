// <scene-outliner> — tree of objects/groups/reference planes. Click
// selects, Shift-click toggles (for grouping). Selecting a group
// selects its whole subtree for moving/rotating; selecting a child
// inside a group is allowed here even though viewport clicks pick the
// top-level ancestor. Every row carries the tri-state eye
// (On -> Ghost -> Off -> On; model/visibility.js): Ghost/Off rows
// stay selectable here while viewport clicks pass through them.
// Reference rows also carry the lock toggle.

import {
  EYE_GHOST_ICON, EYE_ICON, EYE_OFF_ICON, LOCK_ICON, REFERENCE_ICON,
  UNLOCK_ICON,
} from './icons.js';
import {
  VISIBILITY_LABELS, effectiveVisibility, nextVisibility, nodeVisibility,
} from '../model/visibility.js';

import { escapeHtml } from './escape-html.js';

const EYE_ICONS = { on: EYE_ICON, ghost: EYE_GHOST_ICON, off: EYE_OFF_ICON };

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
        ? `<span class="swatch" style="background:${escapeHtml(node.color)}"></span>`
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
        ? `Mask for ${maskTarget.name} — hidden in Rendered panes, cuts its target there`
        : node.kind === 'reference'
          ? `Reference plane${node.locked ? ' (locked — viewport clicks pass through)' : ''}`
            + ' — Shift-click to add to selection'
          : `${node.kind === 'group' ? 'Group' : 'Object'} — Shift-click to add to selection`;
      const ownVisibility = nodeVisibility(node);
      const effective = effectiveVisibility(store.scene, id);
      const next = nextVisibility(ownVisibility);
      const eyeTitle = `Visibility: ${VISIBILITY_LABELS[ownVisibility]}`
        + (effective !== ownVisibility
          ? ` (effective ${VISIBILITY_LABELS[effective]} via group)`
          : '')
        + ` — click for ${VISIBILITY_LABELS[next]}`;
      const eye = `
          <sed-tooltip text="${escapeHtml(eyeTitle)}">
            <sed-button variant="icon" data-visibility="${escapeHtml(id)}"
              data-visibility-state="${ownVisibility}"
              data-effective-visibility="${effective}"
              class="visibility-eye visibility-${ownVisibility}"
              data-focus-key="eye-${escapeHtml(id)}"
              aria-label="${escapeHtml(`${node.name} visibility ${VISIBILITY_LABELS[ownVisibility]}`
                + (effective !== ownVisibility
                  ? `, effective ${VISIBILITY_LABELS[effective]} via group`
                  : '')
                + `; activate for ${VISIBILITY_LABELS[next]}`)}">
              ${EYE_ICONS[ownVisibility]}</sed-button>
          </sed-tooltip>`;
      const lock = node.kind === 'reference' ? `
          <sed-tooltip text="${node.locked ? 'Unlock (viewport clicks select it)' : 'Lock (viewport clicks pass through)'}">
            <sed-button variant="icon" toggle data-ref-locked="${escapeHtml(id)}"
              data-focus-key="lock-${escapeHtml(id)}" ${node.locked ? 'pressed' : ''}
              aria-label="${node.locked ? 'Unlock' : 'Lock'} ${escapeHtml(node.name)}">
              ${node.locked ? LOCK_ICON : UNLOCK_ICON}</sed-button>
          </sed-tooltip>` : '';
      const toggles = eye + lock;
      return `
        <li>
          <div class="outliner-row-wrap">
            <sed-button variant="row" toggle data-node="${escapeHtml(id)}"
              class="outliner-row${effective !== 'on' ? ` outliner-${effective}` : ''}" ${selected ? 'pressed' : ''}
              style="--depth:${depth}" title="${escapeHtml(title)}">
              ${swatch}<span>${escapeHtml(label)}</span>
              <span class="kind">${escapeHtml(node.kind)}</span>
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
    this.querySelectorAll('[data-visibility]').forEach((button) => {
      button.addEventListener('click', () => {
        store.cycleVisibility(button.dataset.visibility);
      });
    });
    this.querySelectorAll('[data-ref-locked]').forEach((button) => {
      button.addEventListener('click', () => {
        const id = button.dataset.refLocked;
        const node = store.scene.nodes[id];
        store.updateReference(id, { locked: !node.locked });
        store.setStatus(`${node.name}: locked ${node.locked ? 'on' : 'off'}`);
      });
    });
    if (focusKey) this.querySelector(`[data-focus-key="${CSS.escape(focusKey)}"]`)?.focus();
  }
}
