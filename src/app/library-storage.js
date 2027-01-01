// Browser-local library: items saved in localStorage so they
// are one click away in future scenes (Insert from Library),
// alongside portable JSON files for backup/sharing. Storage is
// injected (window.localStorage in the app, a stub in tests);
// every operation degrades to empty/no-op when storage is
// unavailable or corrupt — the library never breaks startup.

import {
  normalizeLibraryItem, parseLibraryFile,
} from '../model/library-item.js';

export const LIBRARY_STORAGE_KEY = 'sed-library-v1';

export const loadLocalLibrary = (storage) => {
  try {
    const raw = storage?.getItem(LIBRARY_STORAGE_KEY);
    if (!raw) return [];
    const data = JSON.parse(raw);
    const items = Array.isArray(data) ? data : data?.items;
    if (!Array.isArray(items)) return [];
    const loaded = [];
    for (const entry of items) {
      try {
        loaded.push(normalizeLibraryItem(entry));
      } catch { /* skip corrupt entries, keep the rest */ }
    }
    return loaded;
  } catch {
    return [];
  }
};

const persist = (storage, items) => {
  try {
    storage?.setItem(
      LIBRARY_STORAGE_KEY, JSON.stringify({ items }),
    );
    return true;
  } catch {
    return false;
  }
};

// Insert or replace by metadata.id. Returns the full list.
export const saveToLocalLibrary = (storage, rawItem) => {
  const item = normalizeLibraryItem(rawItem);
  const items = loadLocalLibrary(storage)
    .filter((entry) => entry.metadata.id !== item.metadata.id);
  items.push(item);
  items.sort((a, b) => a.metadata.name.localeCompare(b.metadata.name));
  persist(storage, items);
  return items;
};

export const saveManyToLocalLibrary = (storage, rawItems) => {
  let items = loadLocalLibrary(storage);
  for (const raw of rawItems ?? []) {
    const item = normalizeLibraryItem(raw);
    items = items.filter(
      (entry) => entry.metadata.id !== item.metadata.id,
    );
    items.push(item);
  }
  items.sort((a, b) => a.metadata.name.localeCompare(b.metadata.name));
  persist(storage, items);
  return items;
};

export const deleteFromLocalLibrary = (storage, itemId) => {
  const items = loadLocalLibrary(storage)
    .filter((entry) => entry.metadata.id !== itemId);
  persist(storage, items);
  return items;
};

// Search/filter for the picker: query matches name/category/
// tags/description; category filters exactly ('' = all).
export const filterLocalLibrary = (items, query = '', category = '') => {
  const needle = String(query).trim().toLowerCase();
  return (items ?? []).filter((item) => {
    const { metadata } = item;
    if (category && metadata.category !== category) return false;
    if (!needle) return true;
    const haystack = [
      metadata.name, metadata.category, metadata.description,
      ...metadata.tags,
    ].join(' ').toLowerCase();
    return needle.split(/\s+/).every((word) => haystack.includes(word));
  });
};

export const localLibraryCategories = (items) => [...new Set(
  (items ?? []).map((item) => item.metadata.category).filter(Boolean),
)].sort();

// Re-exported for the app's import path convenience.
export { parseLibraryFile };
