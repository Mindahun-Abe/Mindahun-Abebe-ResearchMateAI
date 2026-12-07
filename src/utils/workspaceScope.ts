/**
 * Strict Workspace & Tenant Scope Isolation
 *
 * Guarantees that:
 * 1. Every new device installation gets a fresh random device workspace ID
 *    with zero inherited developer or previous-user folders/caches.
 * 2. Every registered/signed-in web user gets an isolated storage & API scope
 *    strictly keyed to `user:<uid>`, completely partitioned from guest/device
 *    caches and other users' workspaces.
 * 3. Legacy unscoped browser caches are purged so stale developer/user data can
 *    never bleed into a new session or account.
 */

const DEVICE_WORKSPACE_STORAGE_KEY = 'researchmate_device_workspace_id_v1';
const LEGACY_PURGED_MARKER_KEY = 'researchmate_legacy_unscoped_purged_v1';

const LEGACY_UNSCOPED_KEYS = [
  'researchmate_offline_sync_queue_v1',
  'researchmate_project_versions_v1',
  'researchmate_offline_projects_v1',
  'researchmate_workspace_ui_v1',
  'researchmate_deleted_article_ids_v1',
  'researchmate_protocol_vault_v1',
  'researchmate_protocol_revisions_v1',
  'slr_custom_database_sources',
];

const VALID_WORKSPACE_ID_RE = /^[a-zA-Z0-9_-]{12,80}$/;

let activeAuthUid: string | null = null;
let activeAuthToken: string | null = null;
let fallbackNodeDeviceId: string | null = null;

function hasLocalStorage(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage !== null;
  } catch {
    return false;
  }
}

function generateRandomWorkspaceId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return `dev_${crypto.randomUUID().replace(/-/g, '')}`;
    }
  } catch {
    // fallback below
  }
  const randA = Math.random().toString(36).slice(2, 10);
  const randB = Math.random().toString(36).slice(2, 10);
  return `dev_${Date.now().toString(36)}_${randA}${randB}`;
}

export function purgeLegacyUnscopedCaches(): void {
  if (!hasLocalStorage()) return;
  try {
    if (localStorage.getItem(LEGACY_PURGED_MARKER_KEY) === '1') return;
    for (const key of LEGACY_UNSCOPED_KEYS) {
      localStorage.removeItem(key);
    }
    // Remove legacy unscoped search history entries `slr_search_history_<projectId>`
    const toRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith('slr_search_history_') && !k.startsWith('slr_search_history::')) {
        toRemove.push(k);
      }
    }
    for (const k of toRemove) {
      localStorage.removeItem(k);
    }
    localStorage.setItem(LEGACY_PURGED_MARKER_KEY, '1');
  } catch {
    // Ignore storage access errors
  }
}

export function getDeviceInstallWorkspaceId(): string {
  if (!hasLocalStorage()) {
    if (!fallbackNodeDeviceId) {
      fallbackNodeDeviceId = generateRandomWorkspaceId();
    }
    return fallbackNodeDeviceId;
  }

  purgeLegacyUnscopedCaches();

  try {
    const existing = localStorage.getItem(DEVICE_WORKSPACE_STORAGE_KEY);
    if (existing && VALID_WORKSPACE_ID_RE.test(existing)) {
      return existing;
    }
    const created = generateRandomWorkspaceId();
    localStorage.setItem(DEVICE_WORKSPACE_STORAGE_KEY, created);
    return created;
  } catch {
    if (!fallbackNodeDeviceId) {
      fallbackNodeDeviceId = generateRandomWorkspaceId();
    }
    return fallbackNodeDeviceId;
  }
}

export function setActiveWorkspaceAuth(params: { uid?: string | null; token?: string | null }): void {
  activeAuthUid = params.uid ? String(params.uid).trim() || null : null;
  activeAuthToken = params.token ? String(params.token).trim() || null : null;
}

export function getActiveAuthUid(): string | null {
  return activeAuthUid;
}

export function getActiveStorageScope(scopeOverride?: string): string {
  if (scopeOverride && scopeOverride.trim()) {
    return scopeOverride.trim();
  }
  if (activeAuthUid) {
    return `user:${activeAuthUid}`;
  }
  return `device:${getDeviceInstallWorkspaceId()}`;
}

export function scopedStorageKey(baseKey: string, scopeOverride?: string): string {
  return `${baseKey}::${getActiveStorageScope(scopeOverride)}`;
}

export function getWorkspaceRequestHeaders(extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = {
    ...(extra || {}),
    'X-Workspace-Id': getDeviceInstallWorkspaceId(),
  };
  if (activeAuthToken) {
    headers.Authorization = `Bearer ${activeAuthToken}`;
  }
  return headers;
}
