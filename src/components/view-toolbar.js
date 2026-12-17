// <view-toolbar> — sets the ACTIVE pane's view (5 ortho + perspective;
// each pane also has its own header buttons), Frame, undo/redo, the
// Normals checkbox (face-normal arrows in every pane), and scene
// export/import. The app listens for the bubbling 'set-active-view',
// 'frame', 'export-scene' and 'import-scene' events.

import { VIEW_DEFS } from '../view/cameras.js';
import { VIEWS } from '../app/store.js';

export class ViewToolbar extends HTMLElement {
  set store(store) {
    this._store = store;
    store.addEventListener('change', ({ detail }) => {
      if (['view', 'history'].includes(detail.kind)) this.render();
    });
    this.render();
  }

  render() {
    const { store } = { store: this._store };
    if (!store) return;
    const viewButtons = VIEWS.map((view) => `
      <sed-button toggle data-view="${view}"
        ${store.view === view ? 'pressed' : ''}
        title="Show ${VIEW_DEFS[view].label} in the active pane (key ${VIEW_DEFS[view].key})">
        ${VIEW_DEFS[view].label}<kbd>${VIEW_DEFS[view].key}</kbd>
      </sed-button>`).join('');
    this.innerHTML = `
      <div class="toolbar-group" role="group" aria-label="Views">${viewButtons}</div>
      <div class="toolbar-group">
        <sed-button data-action="frame" title="Frame scene in the active pane (F)">Frame<kbd>F</kbd></sed-button>
        <sed-button data-action="undo" ${store.undoStack.length ? '' : 'disabled'}
          title="Undo (Ctrl+Z)">Undo</sed-button>
        <sed-button data-action="redo" ${store.redoStack.length ? '' : 'disabled'}
          title="Redo (Ctrl+Shift+Z)">Redo</sed-button>
      </div>
      <div class="toolbar-group">
        <sed-checkbox data-normals ${store.showNormals ? 'checked' : ''}
          title="Show face normals">Normals</sed-checkbox>
      </div>
      <div class="toolbar-group">
        <sed-button data-action="export" title="Download scene as JSON">Export JSON</sed-button>
        <sed-file-button data-action="import" accept="application/json,.json"
          title="Load a scene JSON file">Import JSON</sed-file-button>
      </div>`;
    this.querySelectorAll('[data-view]').forEach((button) => {
      button.addEventListener('click', () => {
        this.dispatchEvent(new CustomEvent('set-active-view', {
          bubbles: true, detail: { view: button.dataset.view },
        }));
      });
    });
    this.querySelector('[data-action="frame"]').addEventListener('click', () => {
      this.dispatchEvent(new CustomEvent('frame', { bubbles: true }));
    });
    this.querySelector('[data-action="undo"]').addEventListener('click', () => store.undo());
    this.querySelector('[data-action="redo"]').addEventListener('click', () => store.redo());
    // No toolbar re-render on 'normals': the checkbox already shows
    // the state the user just set, and re-creating it would drop focus.
    this.querySelector('[data-normals]').addEventListener('change', (event) => {
      store.setShowNormals(event.target.checked);
    });
    this.querySelector('[data-action="export"]').addEventListener('click', () => {
      this.dispatchEvent(new CustomEvent('export-scene', { bubbles: true }));
    });
    this.querySelector('[data-action="import"]')
      .addEventListener('change', async ({ detail }) => {
        const [file] = detail.files;
        if (!file) return;
        this.dispatchEvent(new CustomEvent('import-scene', {
          bubbles: true,
          detail: { text: await file.text() },
        }));
      });
  }
}
