// <sed-tooltip text="Front view (1)"> — themed tooltip for icon
// buttons, replacing the native `title` tooltip so appearance stays
// under our control (--sed-* tokens, same family as the other
// controls).
//
// Usage: wrap the control —
//   <sed-tooltip text="Wireframe"><sed-button …>…</sed-button></sed-tooltip>
// Shows after a short hover delay (attribute `delay`, ms, default
// 400) and on keyboard focus; hides on leave, blur, Escape or click.
// The bubble lives in a fixed-position element appended to <body>, so
// it never clips inside pane headers/panels; it flips below the
// anchor near the top of the viewport and clamps horizontally.
// pointer-events: none throughout. The bubble host carries
// role="tooltip" and the anchor gets aria-describedby pointing at it
// (the anchor should also carry an aria-label, since icon buttons
// have no text).

let nextId = 0;

export class SedTooltip extends HTMLElement {
  static observedAttributes = ['text', 'delay'];

  constructor() {
    super();
    this.attachShadow({ mode: 'open' });
    this.shadowRoot.innerHTML = `
      <style>:host { display: inline-flex; }</style>
      <slot></slot>`;
    this._timer = null;
    this._suppressed = false; // after click/Escape, until leave/blur
    this._bubble = null;

    this.addEventListener('mouseenter', () => this.schedule());
    this.addEventListener('mouseleave', () => this.hide({ resetSuppression: true }));
    this.addEventListener('focusin', () => this.schedule());
    this.addEventListener('focusout', () => this.hide({ resetSuppression: true }));
    this.addEventListener('click', () => {
      this._suppressed = true;
      this.hide();
    });
    this.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        this._suppressed = true;
        this.hide();
      }
    });
  }

  connectedCallback() {
    // Bubble host in <body>: fixed positioning escapes pane overflow,
    // and aria-describedby can reference it from the anchor.
    this._bubble = document.createElement('div');
    this._bubble.id = `sed-tooltip-${nextId += 1}`;
    this._bubble.setAttribute('role', 'tooltip');
    // Styled directly on the bubble host (tokens still drive the
    // look) so the fixed-position bubble paints above pane chrome.
    this._bubble.style.cssText = [
      'position:fixed', 'left:0', 'top:0', 'z-index:9999',
      'pointer-events:none', 'opacity:0', 'visibility:hidden',
      'transition:opacity 120ms ease',
      'background:var(--sed-surface, #232b38)',
      'color:var(--sed-text, #dbe4f5)',
      'border:1px solid var(--sed-border, #333d4f)',
      'border-radius:6px', 'padding:3px 8px',
      'font:12px/1.4 system-ui, "Segoe UI", sans-serif',
      'white-space:nowrap',
      'box-shadow:0 4px 14px rgb(0 0 0 / 0.45)',
    ].join(';');
    this._bubbleText = this._bubble;
    document.body.append(this._bubble);
    this.syncText();
    this.syncDescribedBy();
  }

  disconnectedCallback() {
    this.hide();
    this._bubble?.remove();
    this._bubble = null;
  }

  attributeChangedCallback(name) {
    if (name === 'text') this.syncText();
  }

  get text() { return this.getAttribute('text') ?? ''; }

  set text(value) { this.setAttribute('text', value); }

  get delay() {
    const value = Number.parseInt(this.getAttribute('delay'), 10);
    return Number.isFinite(value) && value >= 0 ? value : 400;
  }

  get anchor() {
    return this.shadowRoot.querySelector('slot')
      .assignedElements()[0] ?? this;
  }

  syncText() {
    if (this._bubbleText) this._bubbleText.textContent = this.text;
  }

  syncDescribedBy() {
    const anchor = this.anchor;
    if (anchor !== this && this._bubble) {
      anchor.setAttribute('aria-describedby', this._bubble.id);
    }
  }

  schedule() {
    if (this._suppressed || !this.text) return;
    clearTimeout(this._timer);
    this._timer = setTimeout(() => this.show(), this.delay);
  }

  show() {
    if (!this._bubble || this._suppressed || !this.text) return;
    const anchorRect = this.anchor.getBoundingClientRect();
    const bubble = this._bubble;
    // Measure while invisible, then place: centred above the anchor,
    // flipped below when there is no room, clamped to the viewport.
    bubble.style.visibility = 'hidden';
    bubble.style.opacity = '0';
    const { width, height } = bubble.getBoundingClientRect();
    const margin = 4;
    const gap = 6;
    let top = anchorRect.top - height - gap;
    if (top < margin) top = anchorRect.bottom + gap;
    const left = Math.min(
      Math.max(anchorRect.left + anchorRect.width / 2 - width / 2, margin),
      Math.max(margin, window.innerWidth - width - margin),
    );
    bubble.style.left = `${left}px`;
    bubble.style.top = `${top}px`;
    bubble.style.visibility = 'visible';
    bubble.style.opacity = '1';
    this._visible = true;
  }

  hide({ resetSuppression = false } = {}) {
    clearTimeout(this._timer);
    this._timer = null;
    if (resetSuppression) this._suppressed = false;
    if (this._bubble) {
      this._bubble.style.opacity = '0';
      this._bubble.style.visibility = 'hidden';
    }
    this._visible = false;
  }

  get visible() { return Boolean(this._visible); }
}
