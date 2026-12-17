// Registers the SED control library. Called from
// src/components/register.js before the panels that use the controls,
// so panel templates upgrade with working elements.

import { SedButton } from './sed-button.js';
import { SedCheckbox } from './sed-checkbox.js';
import { SedSelect, SedOption } from './sed-select.js';
import { SedInput } from './sed-input.js';
import { SedSlider } from './sed-slider.js';
import { SedFileButton } from './sed-file-button.js';
import { SedTooltip } from './sed-tooltip.js';

const CONTROLS = {
  'sed-button': SedButton,
  'sed-checkbox': SedCheckbox,
  'sed-option': SedOption,
  'sed-select': SedSelect,
  'sed-input': SedInput,
  'sed-slider': SedSlider,
  'sed-file-button': SedFileButton,
  'sed-tooltip': SedTooltip,
};

export const registerControls = () => {
  for (const [tag, elementClass] of Object.entries(CONTROLS)) {
    if (!customElements.get(tag)) customElements.define(tag, elementClass);
  }
};
