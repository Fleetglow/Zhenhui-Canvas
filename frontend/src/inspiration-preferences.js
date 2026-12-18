import { STORAGE_KEYS } from './storageKeys.js';

const stringIds = value => Array.isArray(value) ? value.filter(id => typeof id === 'string') : [];

export function readSourcePreferences(storage = localStorage) {
  try {
    const saved = JSON.parse(storage.getItem(STORAGE_KEYS.inspirationSourcePreferences) || 'null');
    if (Array.isArray(saved)) {
      return saved.filter(entry => typeof entry?.id === 'string' && entry.id && entry.id !== 'test-source')
        .map(({ id, name, enabled }) => ({ id, name: typeof name === 'string' ? name : undefined, enabled: enabled !== false }));
    }
    const hidden = storage.getItem(STORAGE_KEYS.inspirationHiddenSource);
    if (hidden && hidden !== 'test-source') return [{ id: hidden, enabled: false }];
  } catch {}
  return [];
}

export function readLocalFavorites(storage = localStorage) {
  let parsed;
  try {
    parsed = JSON.parse(storage.getItem(STORAGE_KEYS.inspirationFavorites) || '{}');
  } catch {}
  return { builtin: new Set(stringIds(parsed?.builtin)), skills: new Set(stringIds(parsed?.skills)) };
}

function serializeFavorites(favorites) {
  return { builtin: [...favorites.builtin], skills: [...favorites.skills] };
}

export function writeLocalFavorites(favorites, storage = localStorage) {
  try {
    storage.setItem(STORAGE_KEYS.inspirationFavorites, JSON.stringify(serializeFavorites(favorites)));
  } catch {}
}

export function readInspirationBackup(storage = localStorage) {
  return { favorites: serializeFavorites(readLocalFavorites(storage)), sources: readSourcePreferences(storage) };
}

export function restoreInspirationBackup({ favorites, sources }, storage = localStorage) {
  storage.setItem(STORAGE_KEYS.inspirationFavorites, JSON.stringify(favorites));
  storage.setItem(STORAGE_KEYS.inspirationSourcePreferences, JSON.stringify(sources));
}
