// Escape a string for interpolation into innerHTML (text or a
// double-quoted attribute). Scene files are untrusted input:
// node/material names, ids and colours in a crafted import must
// never break out of the markup the panels build with template
// literals. Every interpolation of an imported string goes
// through here (defense in depth alongside id rekeying and
// colour normalization in the model layer).

export const escapeHtml = (text) => String(text ?? '')
  .replaceAll('&', '&amp;')
  .replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;')
  .replaceAll("'", '&#39;');
