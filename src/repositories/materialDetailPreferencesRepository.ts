import {
  getDefaultMaterialDetailPreferences,
  type MaterialDetailPreferences,
  type MaterialStructureItem,
} from '../lib/bookshelfMaterialDetails';

const STORAGE_PREFIX = 'studyplanner:material-detail:v1';

function getStorageKey(userId: string, materialId: string): string {
  return `${STORAGE_PREFIX}:${userId}:${materialId}`;
}

function normalizeNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function normalizeStructureItem(value: unknown): MaterialStructureItem | null {
  if (!value || typeof value !== 'object') {
    return null;
  }

  const source = value as Partial<MaterialStructureItem>;
  const id = typeof source.id === 'string' ? source.id.trim() : '';
  const title = typeof source.title === 'string' ? source.title.trim() : '';

  if (!id || !title) {
    return null;
  }

  const children = Array.isArray(source.children)
    ? source.children
        .map(normalizeStructureItem)
        .filter((item): item is MaterialStructureItem => item !== null)
    : undefined;

  return {
    id,
    title,
    startUnit: normalizeNumber(source.startUnit),
    endUnit: normalizeNumber(source.endUnit),
    progressRate: normalizeNumber(source.progressRate),
    ...(children && children.length > 0 ? { children } : {}),
  };
}

export function loadMaterialDetailPreferences(
  userId: string,
  materialId: string,
): MaterialDetailPreferences {
  if (typeof window === 'undefined' || !window.localStorage) {
    return getDefaultMaterialDetailPreferences();
  }

  return readMaterialPreferenceSnapshot(userId, materialId).preferences;
}

export type MaterialPreferenceSource = 'missing' | 'stored' | 'unreadable';

interface PreferenceSnapshot {
  preferences: MaterialDetailPreferences;
  source: MaterialPreferenceSource;
}

// Keep a missing key distinct from a read failure. A fallback is for display,
// not evidence that a fresh record can safely be written.
export function readMaterialPreferenceSnapshot(
  userId: string,
  materialId: string,
): PreferenceSnapshot {
  const unavailable = (): PreferenceSnapshot => ({
    preferences: getDefaultMaterialDetailPreferences(),
    source: 'unreadable',
  });
  try {
    if (typeof window === 'undefined') return unavailable();
    const storage = window.localStorage;
    if (!storage) return unavailable();
    const stored = storage.getItem(getStorageKey(userId, materialId));
    if (stored === null) {
      return { preferences: getDefaultMaterialDetailPreferences(), source: 'missing' };
    }

    const parsed = JSON.parse(stored) as Partial<MaterialDetailPreferences>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return unavailable();
    const structureItems = Array.isArray(parsed.structureItems)
      ? parsed.structureItems
          .map(normalizeStructureItem)
          .filter((item): item is MaterialStructureItem => item !== null)
      : [];

    return {
      source: 'stored',
      preferences: {
        structureEnabled: parsed.structureEnabled === true,
        structureVisible: parsed.structureVisible !== false,
        favorite: parsed.favorite === true,
        structureItems,
      },
    };
  } catch {
    return unavailable();
  }
}

export function saveMaterialDetailPreferences(
  userId: string,
  materialId: string,
  preferences: MaterialDetailPreferences,
  favoriteEdit?: { source: MaterialPreferenceSource },
): boolean {
  if (typeof window === 'undefined') {
    return false;
  }

  try {
    const storage = window.localStorage;
    if (!storage) return false;
    const key = getStorageKey(userId, materialId);
    let next: unknown = preferences;
    if (favoriteEdit) {
      // An unrelated chapter edit may already have committed in another view.
      // Preserve the latest raw fields, never replace them with display defaults.
      const stored = storage.getItem(key);
      if (stored === null) {
        if (favoriteEdit.source !== 'missing') return false;
      } else {
        const current: unknown = JSON.parse(stored);
        if (!current || typeof current !== 'object' || Array.isArray(current)) return false;
        next = { ...current, favorite: preferences.favorite };
      }
    }
    storage.setItem(key, JSON.stringify(next));
    return true;
  } catch {
    return false;
  }
}
