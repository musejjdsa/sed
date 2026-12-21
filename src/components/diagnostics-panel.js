// <diagnostics-panel> — View > Diagnostics: the session action
// log (app/diagnostics.js) docked above the status bar, newest
// first. Copy puts the whole log (oldest first, as exported) on
// the clipboard for pasting into a bug report; Export downloads
// it as a text file; Clear empties it. Settings (enabled,
// history size) live in Preferences > All Preferences >
// Diagnostics.

import { escapeHtml } from './escape-html.js';
import { formatDiagnosticEntry } from '../app/diagnostics.js';

export class DiagnosticsPanel extends HTMLElement {
  set store(store) {
    this._store = store;
    store.addEventListener('change', ({ detail }) => {
      if (detail.kind === 'diagnostics') this.render();
    });
    this.render();
  }

  render() {
    const store = this._store;
    if (!store?.diagnosticsOpen) {
      this.innerHTML = '';
      this.hidden = true;
      return;
    }
    this.hidden = false;
    const entries = [...store.diagnostics].reverse(); // newest first
    const rows = entries.length
      ? entries.map((entry) => `
        <div class="diagnostics-row diagnostics-${escapeHtml(entry.outcome)}">
          ${escapeHtml(formatDiagnosticEntry(entry))}
        </div>`).join('')
      : '<div class="diagnostics-empty">No diagnostic entries yet'
        + (store.diagnosticSettings.enabled
          ? ' — actions will appear here.'
          : ' — diagnostics are disabled in Preferences.')
        + '</div>';
    this.innerHTML = `
      <section class="diagnostics-panel" aria-label="Diagnostics">
        <div class="diagnostics-header">
          <span class="diagnostics-title">Diagnostics</span>
          <span class="diagnostics-count">${entries.length} entr${entries.length === 1 ? 'y' : 'ies'}</span>
          <span class="diagnostics-actions">
            <sed-button data-diag-copy ${entries.length ? '' : 'disabled'}>Copy</sed-button>
            <sed-button data-diag-export ${entries.length ? '' : 'disabled'}>Export</sed-button>
            <sed-button data-diag-clear ${entries.length ? '' : 'disabled'}>Clear</sed-button>
            <sed-button data-diag-close aria-label="Close diagnostics">✕</sed-button>
          </span>
        </div>
        <div class="diagnostics-list" role="log" aria-label="Diagnostic entries">
          ${rows}
        </div>
      </section>`;
    this.querySelector('[data-diag-close]')?.addEventListener('click', () => {
      store.setDiagnosticsOpen(false);
    });
    this.querySelector('[data-diag-clear]')?.addEventListener('click', () => {
      store.clearDiagnostics();
    });
    this.querySelector('[data-diag-copy]')?.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(store.diagnosticsText());
        store.setStatus('Diagnostics copied to clipboard');
      } catch {
        store.setStatus('Copy failed — use Export instead');
      }
    });
    this.querySelector('[data-diag-export]')?.addEventListener('click', () => {
      const blob = new Blob([`${store.diagnosticsText()}\n`], {
        type: 'text/plain',
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'sed-diagnostics.txt';
      link.click();
      URL.revokeObjectURL(url);
      store.setStatus('Diagnostics exported as sed-diagnostics.txt');
    });
  }
}
