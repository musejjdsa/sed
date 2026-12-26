// Shared submenu hover behaviour for the menu bar (Apply
// Transforms, Theme) and the outliner context menu (Visibility).
//
// Bug this fixes: moving the pointer diagonally from the parent
// item toward a submenu entry (e.g. Visibility -> Ghost) crosses
// the sibling item below the parent, and that sibling's
// mouseenter used to close the submenu instantly — before the
// pointer ever reached it. Now closing on sibling hover is
// deferred by a hover-intent delay, and entering the submenu
// (or its CSS pointer bridge) cancels the pending close, so the
// diagonal path works. Hovering a sibling and staying there
// still closes the submenu, just after the delay. Keyboard
// open/close is handled by the components and untouched.

export const SUBMENU_CLOSE_DELAY_MS = 350;

// Pure pending-close timer, injectable for tests.
export class SubmenuHoverIntent {
  constructor(delayMs = SUBMENU_CLOSE_DELAY_MS, timers = {}) {
    this.delayMs = delayMs;
    this._setTimeout = timers.setTimeout ?? setTimeout;
    this._clearTimeout = timers.clearTimeout ?? clearTimeout;
    this._timer = null;
  }

  get pending() { return this._timer !== null; }

  schedule(close) {
    this.cancel();
    this._timer = this._setTimeout(() => {
      this._timer = null;
      close();
    }, this.delayMs);
  }

  cancel() {
    if (this._timer !== null) {
      this._clearTimeout(this._timer);
      this._timer = null;
    }
  }
}

const directSubpanels = (panel) => [...panel.querySelectorAll(
  ':scope > .menu-submenu-wrap > .menu-subpanel',
)];

const setSubpanel = (subpanel, open) => {
  subpanel.hidden = !open;
  subpanel.closest('.menu-submenu-wrap')
    ?.querySelector(':scope > .menu-item')
    ?.setAttribute('aria-expanded', String(open));
};

const closeSubpanels = (panel, except = null) => {
  directSubpanels(panel).forEach((subpanel) => {
    if (subpanel !== except) setSubpanel(subpanel, false);
  });
};

// A submenu holding keyboard focus never closes on hover.
const focusInside = (panel) => directSubpanels(panel)
  .some((subpanel) => !subpanel.hidden
    && subpanel.contains(document.activeElement));

// Wire hover open/close for every .menu-item under root (a menu
// bar with several panels, or one context-menu panel). Returns
// the intent timer so callers/tests can inspect it.
export const attachSubmenuHover = (root, intent = new SubmenuHoverIntent()) => {
  root.querySelectorAll('.menu-subpanel').forEach((subpanel) => {
    // Pointer reached the submenu (or its bridge): keep it open.
    subpanel.addEventListener('mouseenter', () => intent.cancel());
  });
  root.querySelectorAll('.menu-panel:not(.menu-subpanel)')
    .forEach((panel) => {
      // Leaving the whole menu (submenu included — it is a DOM
      // descendant) closes submenus after the same delay;
      // re-entering cancels via the item handlers below.
      panel.addEventListener('mouseleave', () => {
        if (focusInside(panel)) return;
        if (directSubpanels(panel).some((sub) => !sub.hidden)) {
          intent.schedule(() => closeSubpanels(panel));
        }
      });
      panel.addEventListener('mouseenter', () => intent.cancel());
    });
  root.querySelectorAll('.menu-item').forEach((button) => {
    button.addEventListener('mouseenter', () => {
      const panel = button.closest('.menu-panel');
      if (!panel) return;
      // Inside a submenu: the pointer made it — cancel any
      // pending close and keep everything as-is.
      if (panel.classList.contains('menu-subpanel')) {
        intent.cancel();
        return;
      }
      const subpanel = button.parentElement.classList
        .contains('menu-submenu-wrap')
        ? button.nextElementSibling
        : null;
      if (subpanel) {
        intent.cancel();
        closeSubpanels(panel, subpanel);
        setSubpanel(subpanel, true);
      } else if (!focusInside(panel)
        && directSubpanels(panel).some((sub) => !sub.hidden)) {
        // Sibling hover: the pointer may just be crossing this
        // item diagonally toward the submenu — defer the close.
        intent.schedule(() => closeSubpanels(panel));
      }
    });
  });
  return intent;
};
