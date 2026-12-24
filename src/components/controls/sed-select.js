// <sed-select> — custom drop-down menu (no native <select>). Options
// are declared as child elements or set as a property:
//
//   <sed-select value="front" aria-label="View">
//     <sed-option value="front">Front</sed-option>
//     <sed-option value="top" disabled>Top</sed-option>
//   </sed-select>
//   select.options = [{ value, label, disabled }, ...];
//
// value property/attribute, input + change events with detail
// { value }. Keyboard: arrows/Home/End/PageUp/PageDown move the
// highlight, Enter/Space picks, Escape closes, typing jumps by label
// prefix. The menu is position:fixed (computed from the trigger on
// open, flipped up near the viewport bottom), so it never clips
// inside pane headers or scrolling panels.

import { SedControl, baseStyles, buttonFaceStyles, clamp, emit } from './base.js';

// Declarative option data. Rendered nowhere itself (display:none in
// css/style.css); <sed-select> reads value/disabled/label from it.
export class SedOption extends HTMLElement {
  get value() { return this.getAttribute('value') ?? this.textContent.trim(); }
  set value(next) { this.setAttribute('value', next); }
  get disabled() { return this.hasAttribute('disabled'); }
  set disabled(next) { this.toggleAttribute('disabled', Boolean(next)); }
  get label() { return this.textContent.trim(); }
}

const styles = `
  ${baseStyles}
  ${buttonFaceStyles}
  :host {
    display: inline-flex;
    vertical-align: middle;
    /* Stable width like a native select (sized by its options, not by
       the current label); hosts may override the token. */
    min-width: var(--sed-select-min-width, 8.5em);
  }
  .trigger {
    justify-content: space-between;
    padding: 3px 5px 3px 7px;
    text-align: left;
  }
  .trigger .label {
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .chevron {
    flex: none;
    width: 8px;
    height: 8px;
    border-right: 1.6px solid var(--sed-muted, #93a1b8);
    border-bottom: 1.6px solid var(--sed-muted, #93a1b8);
    transform: rotate(45deg) translateY(-1px);
  }
  :host([open]) .chevron { transform: rotate(225deg) translateY(-1px); }
  .menu {
    position: fixed;
    z-index: 1000;
    box-sizing: border-box;
    max-height: min(320px, 80vh);
    overflow-y: auto;
    padding: 4px;
    background: var(--sed-panel, #1c222d);
    border: 1px solid var(--sed-border, #333d4f);
    border-radius: var(--sed-radius, 8px);
    box-shadow: 0 10px 28px rgb(0 0 0 / 0.5);
    font-size: 12.5px;
  }
  .menu[hidden] { display: none; }
  .option {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 5px 8px;
    border-radius: 5px;
    cursor: pointer;
    white-space: nowrap;
    color: var(--sed-text, #dbe4f5);
  }
  .option .tick {
    flex: none;
    width: 12px;
    text-align: center;
    color: var(--sed-accent, #ffb454);
    visibility: hidden;
  }
  .option[aria-selected="true"] .tick { visibility: visible; }
  .option.highlighted { background: var(--sed-surface-hover, #2b3547); color: var(--sed-text, #dbe4f5); }
  .option[aria-selected="true"] { color: var(--sed-accent, #ffb454); }
  .option.highlighted[aria-selected="true"] { color: var(--sed-accent-hover, #ffc478); }
  .option[aria-disabled="true"] {
    opacity: 0.65;
    cursor: default;
  }
`;

let menuSeq = 0;

export class SedSelect extends SedControl {
  static observedAttributes = [...SedControl.observedAttributes, 'value', 'name'];

  constructor() {
    super({ delegatesFocus: true });
    this._menuId = `sed-select-menu-${++menuSeq}`;
    this.shadowRoot.innerHTML = `
      <style>${styles}</style>
      <span class="face trigger focusable" part="trigger" role="combobox"
        tabindex="0" aria-haspopup="listbox" aria-expanded="false"
        aria-controls="${this._menuId}">
        <span class="label"></span>
        <span class="chevron" aria-hidden="true"></span>
      </span>
      <span class="menu" part="menu" id="${this._menuId}" role="listbox" hidden></span>
      <slot hidden></slot>`;
    this._trigger = this.shadowRoot.querySelector('.trigger');
    this._label = this.shadowRoot.querySelector('.label');
    this._menu = this.shadowRoot.querySelector('.menu');
    this._options = [];
    this._optionsFromProperty = false;
    this._value = '';
    this._highlight = -1;
    this._typeBuffer = '';
    this._typeTimer = 0;

    this._trigger.addEventListener('click', () => {
      if (this.disabled) return;
      if (this.open) this.closeMenu();
      else this.openMenu();
    });
    // A <label> click is forwarded to the host, not the trigger.
    this.addEventListener('click', (event) => {
      if (!this.isHostActivation(event) || this.disabled) return;
      this._trigger.focus();
      if (this.open) this.closeMenu();
      else this.openMenu();
    });
    this._trigger.addEventListener('keydown', (event) => this.onKeyDown(event));
    this.addEventListener('focusout', (event) => {
      if (this.open && !this.shadowRoot.contains(event.relatedTarget)) this.closeMenu();
    });
    this._menu.addEventListener('pointermove', (event) => {
      const index = this.optionIndexFromEvent(event);
      if (index >= 0) this.setHighlight(index, { scroll: false });
    });
    this._menu.addEventListener('pointerdown', (event) => {
      // Keep focus on the trigger; selection happens on click.
      event.preventDefault();
    });
    this._menu.addEventListener('click', (event) => {
      const index = this.optionIndexFromEvent(event);
      if (index >= 0) this.pick(index);
    });
    this._onOutsidePointer = (event) => {
      if (!event.composedPath().includes(this)) this.closeMenu();
    };
    this._onReposition = () => { if (this.open) this.positionMenu(); };
  }

  connectedCallback() {
    if (!this._optionsFromProperty) this.readChildOptions();
    this._observer = new MutationObserver(() => {
      if (!this._optionsFromProperty) this.readChildOptions();
    });
    this._observer.observe(this, {
      childList: true, subtree: true, attributes: true, characterData: true,
    });
    this.syncAriaLabel(this.getAttribute('aria-label'));
    this.syncDisabled();
    this.syncValue();
  }

  disconnectedCallback() {
    this._observer?.disconnect();
    this.closeMenu();
  }

  get open() { return this.hasAttribute('open'); }

  get value() { return this._value; }

  set value(next) {
    const value = next ?? '';
    if (value === this._value) {
      this.syncValue();
      return;
    }
    this._value = String(value);
    this.syncValue();
  }

  get options() { return this._options.map((option) => ({ ...option })); }

  set options(next) {
    this._optionsFromProperty = true;
    this._options = (next ?? []).map((option) => ({
      value: String(option.value ?? ''),
      label: String(option.label ?? option.value ?? ''),
      disabled: Boolean(option.disabled),
    }));
    this.renderMenu();
    this.syncValue();
  }

  get selectedIndex() {
    return this._options.findIndex((option) => option.value === this._value);
  }

  attributeChangedCallback(name, old, value) {
    super.attributeChangedCallback(name, old, value);
    if (name === 'value') this.value = value ?? '';
  }

  syncAriaLabel(value) {
    if (value) this._trigger.setAttribute('aria-label', value);
    else this._trigger.removeAttribute('aria-label');
  }

  syncDisabled() {
    this._trigger.tabIndex = this.disabled ? -1 : 0;
    if (this.disabled) {
      this._trigger.setAttribute('aria-disabled', 'true');
      this.closeMenu();
    } else {
      this._trigger.removeAttribute('aria-disabled');
    }
  }

  focus(options) { this._trigger.focus(options); }
  blur() { this._trigger.blur(); }

  readChildOptions() {
    // Read attributes/text directly, not the <sed-option> getters:
    // this element upgrades (and connects) before its children do,
    // so their properties may not exist yet on first read.
    this._options = [...this.querySelectorAll(':scope > sed-option')].map((el) => ({
      value: el.getAttribute('value') ?? el.textContent.trim(),
      label: el.textContent.trim(),
      disabled: el.hasAttribute('disabled'),
      selected: el.hasAttribute('selected'),
    }));
    const preselected = this._options.find((option) => option.selected);
    if (preselected && !this.hasAttribute('value')) this._value = preselected.value;
    this.renderMenu();
    this.syncValue();
  }

  renderMenu() {
    this._menu.replaceChildren(...this._options.map((option, index) => {
      const el = document.createElement('span');
      el.className = 'option';
      el.id = `${this._menuId}-${index}`;
      el.setAttribute('role', 'option');
      el.dataset.index = index;
      if (option.disabled) el.setAttribute('aria-disabled', 'true');
      const tick = document.createElement('span');
      tick.className = 'tick';
      tick.textContent = '✓';
      tick.setAttribute('aria-hidden', 'true');
      const text = document.createElement('span');
      text.textContent = option.label;
      el.append(tick, text);
      return el;
    }));
    this.syncMenuState();
  }

  syncValue() {
    const selected = this._options[this.selectedIndex];
    this._label.textContent = selected?.label ?? '';
    this._trigger.setAttribute('aria-valuetext', selected?.label ?? '');
    this.setFormValue(this._value);
    this.syncMenuState();
  }

  syncMenuState() {
    [...this._menu.children].forEach((el, index) => {
      el.setAttribute('aria-selected', String(index === this.selectedIndex));
      el.classList.toggle('highlighted', index === this._highlight);
    });
    if (this.open && this._highlight >= 0) {
      this._trigger.setAttribute(
        'aria-activedescendant', `${this._menuId}-${this._highlight}`,
      );
    } else {
      this._trigger.removeAttribute('aria-activedescendant');
    }
  }

  openMenu() {
    if (this.disabled || this.open) return;
    this.setAttribute('open', '');
    this._trigger.setAttribute('aria-expanded', 'true');
    this._menu.hidden = false;
    this.setHighlight(
      this.selectedIndex >= 0 ? this.selectedIndex : this.firstEnabled(),
      { scroll: true },
    );
    this.positionMenu();
    document.addEventListener('pointerdown', this._onOutsidePointer, true);
    window.addEventListener('resize', this._onReposition);
    window.addEventListener('scroll', this._onReposition, true);
  }

  closeMenu() {
    if (!this.open) return;
    this.removeAttribute('open');
    this._trigger.setAttribute('aria-expanded', 'false');
    this._menu.hidden = true;
    this._highlight = -1;
    this.syncMenuState();
    document.removeEventListener('pointerdown', this._onOutsidePointer, true);
    window.removeEventListener('resize', this._onReposition);
    window.removeEventListener('scroll', this._onReposition, true);
  }

  // Fixed positioning from the trigger rect: menu at least as wide as
  // the trigger, clamped into the viewport, flipped above the trigger
  // when there is not enough room below.
  positionMenu() {
    const rect = this._trigger.getBoundingClientRect();
    const menu = this._menu;
    menu.style.minWidth = `${rect.width}px`;
    menu.style.maxWidth = `${Math.min(340, window.innerWidth - 16)}px`;
    menu.style.left = '0px';
    menu.style.top = '0px';
    const width = menu.offsetWidth;
    const height = menu.offsetHeight;
    const left = clamp(rect.left, 8, Math.max(8, window.innerWidth - width - 8));
    const below = window.innerHeight - rect.bottom - 4;
    const top = height <= below || rect.top < height + 4
      ? rect.bottom + 4
      : rect.top - height - 4;
    menu.style.left = `${left}px`;
    menu.style.top = `${Math.max(8, top)}px`;
  }

  firstEnabled() {
    return this._options.findIndex((option) => !option.disabled);
  }

  setHighlight(index, { scroll = true } = {}) {
    if (index < 0 || index >= this._options.length) return;
    if (this._options[index].disabled) return;
    this._highlight = index;
    this.syncMenuState();
    if (scroll) {
      this._menu.children[index]?.scrollIntoView({ block: 'nearest' });
    }
  }

  moveHighlight(delta) {
    if (!this._options.length) return;
    let index = this._highlight;
    const direction = Math.sign(delta) || 1;
    for (let step = 0; step < Math.abs(delta); step += 1) {
      let next = index;
      do {
        next = (next + direction + this._options.length) % this._options.length;
      } while (this._options[next].disabled && next !== index);
      index = next;
    }
    this.setHighlight(index);
  }

  pick(index) {
    const option = this._options[index];
    if (!option || option.disabled) return;
    const changed = option.value !== this._value;
    this.value = option.value;
    this.closeMenu();
    if (changed) {
      emit(this, 'input', { value: this._value });
      emit(this, 'change', { value: this._value });
    }
  }

  optionIndexFromEvent(event) {
    const el = event.target.closest?.('.option');
    return el ? Number(el.dataset.index) : -1;
  }

  typeAhead(char) {
    clearTimeout(this._typeTimer);
    this._typeBuffer += char.toLowerCase();
    this._typeTimer = setTimeout(() => { this._typeBuffer = ''; }, 600);
    const start = this.open ? this._highlight + 1 : this.selectedIndex + 1;
    const ordered = this._options.map((_, i) => (start + i) % this._options.length);
    const match = ordered.find((i) => !this._options[i].disabled
      && this._options[i].label.toLowerCase().startsWith(this._typeBuffer));
    if (match === undefined) return;
    if (this.open) this.setHighlight(match);
    else this.pick(match);
  }

  onKeyDown(event) {
    if (this.disabled) return;
    const { key } = event;
    const handled = () => {
      event.preventDefault();
      event.stopPropagation();
    };
    if (!this.open) {
      if (['ArrowDown', 'ArrowUp', 'Enter', ' ', 'Home', 'End'].includes(key)) {
        handled();
        this.openMenu();
        if (key === 'Home') this.setHighlight(this.firstEnabled());
        if (key === 'End') {
          const last = this._options.map((o, i) => (o.disabled ? -1 : i));
          this.setHighlight(Math.max(...last));
        }
      } else if (key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
        handled();
        this.typeAhead(key);
      }
      return;
    }
    switch (key) {
      case 'ArrowDown': handled(); this.moveHighlight(1); break;
      case 'ArrowUp': handled(); this.moveHighlight(-1); break;
      case 'PageDown': handled(); this.moveHighlight(5); break;
      case 'PageUp': handled(); this.moveHighlight(-5); break;
      case 'Home': handled(); this.setHighlight(this.firstEnabled()); break;
      case 'End': {
        handled();
        const last = this._options.map((o, i) => (o.disabled ? -1 : i));
        this.setHighlight(Math.max(...last));
        break;
      }
      case 'Enter':
      case ' ':
        handled();
        if (this._highlight >= 0) this.pick(this._highlight);
        break;
      case 'Escape':
        handled();
        this.closeMenu();
        break;
      case 'Tab':
        this.closeMenu(); // let focus move on naturally
        break;
      default:
        if (key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
          handled();
          this.typeAhead(key);
        }
        break;
    }
  }
}
