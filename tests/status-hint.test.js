// Status-bar contextual hints (v1.53.0, UX 6/8).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { statusHintFor } from '../src/components/status-hint-model.js';

test('hint: each edit mode names its main actions', () => {
  assert.match(statusHintFor({ mode: 'object' }), /^Object ·/);
  assert.match(statusHintFor({ mode: 'object' }), /C cleave/);
  assert.match(statusHintFor({ mode: 'vertex' }), /Shift add\/align/);
  assert.match(statusHintFor({ mode: 'edge' }), /Shift add\/align/);
  assert.match(statusHintFor({ mode: 'face' }), /Shift align · Ctrl drill · X extrude · I inset/);
  // Ctrl/Cmd group drill is named in every edit mode.
  for (const mode of ['object', 'vertex', 'edge', 'face']) {
    assert.match(statusHintFor({ mode }), /Ctrl drill/, mode);
  }
  assert.equal(statusHintFor(), statusHintFor({ mode: 'object' }));
  assert.equal(statusHintFor({ mode: 'junk' }), statusHintFor({ mode: 'object' }));
});

test('hint: gizmo tools beat the mode, Q returns to select', () => {
  assert.match(statusHintFor({ mode: 'face', gizmoMode: 'move' }),
    /^Move gizmo · .*Shift align · Q select$/);
  assert.match(statusHintFor({ gizmoMode: 'rotate' }), /^Rotate gizmo · drag ring/);
  assert.match(statusHintFor({ gizmoMode: 'scale' }), /^Scale gizmo · drag handle/);
});

test('hint: armed cleave/inset beat gizmo and mode', () => {
  assert.match(statusHintFor({ mode: 'face', cleaveArmed: true, gizmoMode: 'move' }),
    /^Cleave · click edge · Shift align · Alt intersect · Esc$/);
  assert.match(statusHintFor({
    mode: 'face', cleaveArmed: true, cleavePointPlaced: true,
  }), /click second edge/);
  assert.match(statusHintFor({ mode: 'object', cleaveArmed: true }),
    /^Cleave · drag line/);
  assert.match(statusHintFor({ mode: 'face', insetArmed: true }),
    /^Inset · drag adjust · click\/Enter commit · Esc cancel$/);
});

test('hint: isolation appends the exit key, tool hint stays', () => {
  const hint = statusHintFor({ mode: 'face', isolated: true });
  assert.match(hint, /^Face ·/);
  assert.match(hint, /Alt\+I exit isolation$/);
  assert.match(statusHintFor({ cleaveArmed: true, isolated: true }),
    /Alt\+I exit isolation$/);
});

test('hint: every line stays one short line', () => {
  for (const mode of ['object', 'vertex', 'edge', 'face']) {
    for (const gizmoMode of [null, 'move', 'rotate', 'scale']) {
      for (const extra of [{}, { cleaveArmed: true }, { insetArmed: true },
        { isolated: true }]) {
        const hint = statusHintFor({ mode, gizmoMode, ...extra });
        assert.ok(!hint.includes('\n'), hint);
        assert.ok(hint.length <= 80, hint);
      }
    }
  }
});

test('wiring: hint is persistent, status messages keep the left', () => {
  const app = readFileSync(
    new URL('../src/components/modeler-app.js', import.meta.url), 'utf8',
  );
  assert.match(app, /data-status-hint/);
  assert.match(app, /statusHintFor\(\{/);
  // Refreshes on every state change that can alter the hint.
  for (const kind of ['mode', 'gizmo', 'cleave', 'inset', 'isolation']) {
    assert.match(app, new RegExp(`kind === '${kind}'`), kind);
  }
  assert.match(app, /updateStatusHint\(\)/);
  const css = readFileSync(new URL('../css/style.css', import.meta.url), 'utf8');
  assert.match(css, /\.status-hint \{/);
});
