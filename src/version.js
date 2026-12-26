// SED version — single source of truth for the UI version link.
// Bump together with "version" in package.json (a unit test asserts
// they match), then tag the release vX.Y.Z on GitHub so RELEASE_URL
// resolves. See the Development section of the README.

export const VERSION = '1.41.0';

export const RELEASE_URL =
  `https://github.com/musejjdsa/sed/releases/tag/v${VERSION}`;
