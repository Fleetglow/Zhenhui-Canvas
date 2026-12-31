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
  return {
    builtin: [...(favorites?.builtin || [])],
    skills: [...(favorites?.skills || [])],
  };
}

function normalizeSources(sources) {
  return Array.isArray(sources)
    ? sources.filter(entry => typeof entry?.id === 'string' && entry.id && entry.id !== 'test-source')
      .map(({ id, name, enabled }) => ({ id, ...(typeof name === 'string' ? { name } : {}), enabled: enabled !== false }))
    : [];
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
  storage.setItem(STORAGE_KEYS.inspirationFavorites, JSON.stringify(serializeFavorites(favorites)));
  storage.setItem(STORAGE_KEYS.inspirationSourcePreferences, JSON.stringify(normalizeSources(sources)));
}

export async function saveInspirationPreferences({ favorites, sources }, storage = localStorage) {
  const payload = { favorites: serializeFavorites(favorites), sources: normalizeSources(sources) };
  try {
    restoreInspirationBackup(payload, storage);
  } catch {}
  try {
    await fetch('/api/inspiration/preferences', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  } catch {}
  return payload;
}

export async function loadInspirationPreferences(storage = localStorage) {
  try {
    const response = await fetch('/api/inspiration/preferences');
    if (!response.ok) return null;
    const data = await response.json();
    if (data?.exists) {
      const favorites = {
        builtin: new Set(stringIds(data.favorites?.builtin)),
        skills: new Set(stringIds(data.favorites?.skills)),
      };
      const sources = normalizeSources(data.sources);
      try {
        restoreInspirationBackup({ favorites, sources }, storage);
      } catch {}
      return { favorites, sources };
    }
    const local = readInspirationBackup(storage);
    if (local.favorites.builtin.length || local.favorites.skills.length || local.sources.length) {
      void saveInspirationPreferences(local, storage);
    }
  } catch {}
  return null;
}
