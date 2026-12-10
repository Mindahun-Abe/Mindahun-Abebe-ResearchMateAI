/**
 * Client-side Google Drive v3 & Drive Activity API Service
 * Uses in-memory OAuth access tokens obtained via Firebase GoogleAuthProvider.
 * Never persists OAuth access tokens to localStorage or sessionStorage.
 */

export class DriveAuthExpiredError extends Error {
  constructor(message = 'Google Drive session expired. Please sign in with Google again.') {
    super(message);
    this.name = 'DriveAuthExpiredError';
  }
}

export interface DriveUserAbout {
  user?: {
    displayName?: string;
    emailAddress?: string;
    photoLink?: string;
  };
  storageQuota?: {
    limit?: string;
    usage?: string;
    usageInDrive?: string;
    usageInDriveTrash?: string;
  };
}

export interface DriveFileItem {
  id: string;
  name: string;
  mimeType: string;
  size?: string;
  modifiedTime?: string;
  createdTime?: string;
  starred?: boolean;
  trashed?: boolean;
  shared?: boolean;
  parents?: string[];
  webViewLink?: string;
  iconLink?: string;
  description?: string;
  owners?: { displayName?: string; emailAddress?: string }[];
  capabilities?: {
    canRename?: boolean;
    canTrash?: boolean;
    canDelete?: boolean;
    canEdit?: boolean;
  };
}

export interface DriveActivityEntry {
  timestamp: string;
  actionLabel: string;
  targetTitle: string;
  actorLabel: string;
}

export type DriveFilterCategory =
  | 'all'
  | 'folders'
  | 'pdfs'
  | 'docs_sheets'
  | 'backups'
  | 'starred'
  | 'shared'
  | 'trash';

const DRIVE_API_BASE = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD_BASE = 'https://www.googleapis.com/upload/drive/v3';
const DRIVE_ACTIVITY_ENDPOINT = 'https://driveactivity.googleapis.com/v2/activity:query';
export const DRIVE_FOLDER_MIME = 'application/vnd.google-apps.folder';

function escapeDriveQueryValue(val: string): string {
  return String(val || '')
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .trim();
}

export function sanitizeSafeExternalUrl(url?: string): string | undefined {
  if (!url || typeof url !== 'string') return undefined;
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
    return undefined;
  } catch {
    return undefined;
  }
}

async function parseDriveResponse<T>(res: Response): Promise<T> {
  if (res.status === 401) {
    throw new DriveAuthExpiredError();
  }
  const text = await res.text();
  let json: any = null;
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
  }
  if (!res.ok) {
    const msg =
      json?.error?.message ||
      json?.error_description ||
      `Google Drive API request failed (${res.status})`;
    throw new Error(msg);
  }
  return (json ?? {}) as T;
}

export async function getDriveAbout(accessToken: string): Promise<DriveUserAbout> {
  const params = new URLSearchParams({
    fields: 'user(displayName,emailAddress,photoLink),storageQuota(limit,usage,usageInDrive,usageInDriveTrash)',
  });
  const res = await fetch(`${DRIVE_API_BASE}/about?${params.toString()}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  return parseDriveResponse<DriveUserAbout>(res);
}

export async function listDriveFiles(
  accessToken: string,
  options: {
    folderId?: string;
    searchQuery?: string;
    category?: DriveFilterCategory;
    pageToken?: string;
    pageSize?: number;
  } = {}
): Promise<{ files: DriveFileItem[]; nextPageToken?: string }> {
  const {
    folderId = 'root',
    searchQuery = '',
    category = 'all',
    pageToken,
    pageSize = 40,
  } = options;

  const clauses: string[] = [];

  if (category === 'trash') {
    clauses.push('trashed = true');
  } else {
    clauses.push('trashed = false');
  }

  const cleanSearch = escapeDriveQueryValue(searchQuery);
  if (cleanSearch) {
    clauses.push(`name contains '${cleanSearch}'`);
  } else if (
    category !== 'starred' &&
    category !== 'shared' &&
    category !== 'trash' &&
    category !== 'backups'
  ) {
    const safeFolderId = escapeDriveQueryValue(folderId || 'root');
    clauses.push(`'${safeFolderId}' in parents`);
  }

  if (category === 'folders') {
    clauses.push(`mimeType = '${DRIVE_FOLDER_MIME}'`);
  } else if (category === 'pdfs') {
    clauses.push(`mimeType = 'application/pdf'`);
  } else if (category === 'docs_sheets') {
    clauses.push(
      `(mimeType = 'application/vnd.google-apps.document' or mimeType = 'application/vnd.google-apps.spreadsheet' or mimeType = 'application/vnd.google-apps.presentation' or mimeType = 'text/csv' or mimeType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')`
    );
  } else if (category === 'backups') {
    clauses.push(
      `(mimeType = 'application/json' or name contains 'slr-backup' or name contains 'ResearchMate')`
    );
  } else if (category === 'starred') {
    clauses.push('starred = true');
  } else if (category === 'shared') {
    clauses.push('sharedWithMe = true');
  }

  const params = new URLSearchParams({
    q: clauses.join(' and '),
    pageSize: String(Math.min(Math.max(pageSize, 1), 100)),
    orderBy: 'folder,modifiedTime desc',
    supportsAllDrives: 'true',
    includeItemsFromAllDrives: 'true',
    fields:
      'nextPageToken,files(id,name,mimeType,size,modifiedTime,createdTime,starred,trashed,shared,parents,webViewLink,iconLink,description,owners(displayName,emailAddress),capabilities(canRename,canTrash,canDelete,canEdit))',
  });
  if (pageToken) {
    params.set('pageToken', pageToken);
  }

  const res = await fetch(`${DRIVE_API_BASE}/files?${params.toString()}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const data = await parseDriveResponse<{ files?: DriveFileItem[]; nextPageToken?: string }>(res);
  return {
    files: Array.isArray(data.files) ? data.files : [],
    nextPageToken: data.nextPageToken,
  };
}

export async function findDriveFileByName(
  accessToken: string,
  name: string,
  parentFolderId = 'root',
  mimeType?: string
): Promise<DriveFileItem | null> {
  const clauses = [
    `trashed = false`,
    `name = '${escapeDriveQueryValue(name)}'`,
    `'${escapeDriveQueryValue(parentFolderId)}' in parents`,
  ];
  if (mimeType) {
    clauses.push(`mimeType = '${escapeDriveQueryValue(mimeType)}'`);
  }
  const params = new URLSearchParams({
    q: clauses.join(' and '),
    pageSize: '1',
    fields: 'files(id,name,mimeType,size,modifiedTime,webViewLink,parents)',
  });
  const res = await fetch(`${DRIVE_API_BASE}/files?${params.toString()}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const data = await parseDriveResponse<{ files?: DriveFileItem[] }>(res);
  return data.files && data.files.length > 0 ? data.files[0] : null;
}

export async function createDriveFolder(
  accessToken: string,
  name: string,
  parentFolderId = 'root'
): Promise<DriveFileItem> {
  const cleanName = name.trim() || 'ResearchMate AI Backups';
  const res = await fetch(`${DRIVE_API_BASE}/files?fields=id,name,mimeType,modifiedTime,webViewLink,parents`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      name: cleanName,
      mimeType: DRIVE_FOLDER_MIME,
      parents: [parentFolderId || 'root'],
    }),
  });
  return parseDriveResponse<DriveFileItem>(res);
}

export async function ensureDriveFolder(
  accessToken: string,
  folderName = 'ResearchMate AI Backups',
  parentFolderId = 'root'
): Promise<DriveFileItem> {
  const existing = await findDriveFileByName(accessToken, folderName, parentFolderId, DRIVE_FOLDER_MIME);
  if (existing) return existing;
  return createDriveFolder(accessToken, folderName, parentFolderId);
}

export async function uploadOrUpdateDriveFile(
  accessToken: string,
  params: {
    name: string;
    mimeType: string;
    content: Blob | string;
    parentFolderId?: string;
    existingFileId?: string;
    description?: string;
  }
): Promise<DriveFileItem> {
  const boundary = `researchmate_drive_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const metadata: Record<string, any> = {
    name: params.name.trim(),
    mimeType: params.mimeType,
  };
  if (params.description) {
    metadata.description = params.description;
  }
  if (!params.existingFileId) {
    metadata.parents = [params.parentFolderId || 'root'];
  }

  const payloadBlob =
    typeof params.content === 'string'
      ? new Blob([params.content], { type: params.mimeType })
      : params.content;

  const multipartBody = new Blob(
    [
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n`,
      JSON.stringify(metadata),
      `\r\n--${boundary}\r\nContent-Type: ${params.mimeType}\r\n\r\n`,
      payloadBlob,
      `\r\n--${boundary}--`,
    ],
    { type: `multipart/related; boundary=${boundary}` }
  );

  const fields = 'id,name,mimeType,size,modifiedTime,webViewLink,parents,description';
  const url = params.existingFileId
    ? `${DRIVE_UPLOAD_BASE}/files/${encodeURIComponent(params.existingFileId)}?uploadType=multipart&fields=${encodeURIComponent(fields)}`
    : `${DRIVE_UPLOAD_BASE}/files?uploadType=multipart&fields=${encodeURIComponent(fields)}`;

  const res = await fetch(url, {
    method: params.existingFileId ? 'PATCH' : 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': `multipart/related; boundary=${boundary}`,
    },
    body: multipartBody,
  });
  return parseDriveResponse<DriveFileItem>(res);
}

export async function downloadDriveFileAsBrowserFile(
  accessToken: string,
  file: DriveFileItem
): Promise<File> {
  let fetchUrl = `${DRIVE_API_BASE}/files/${encodeURIComponent(file.id)}?alt=media`;
  let targetName = file.name || `drive-file-${file.id}`;
  let targetMime = file.mimeType || 'application/octet-stream';

  if (file.mimeType === 'application/vnd.google-apps.document') {
    targetMime = 'application/pdf';
    if (!/\.pdf$/i.test(targetName)) targetName = `${targetName}.pdf`;
    fetchUrl = `${DRIVE_API_BASE}/files/${encodeURIComponent(file.id)}/export?mimeType=${encodeURIComponent(targetMime)}`;
  } else if (file.mimeType === 'application/vnd.google-apps.spreadsheet') {
    targetMime = 'text/csv';
    if (!/\.csv$/i.test(targetName)) targetName = `${targetName}.csv`;
    fetchUrl = `${DRIVE_API_BASE}/files/${encodeURIComponent(file.id)}/export?mimeType=${encodeURIComponent(targetMime)}`;
  } else if (file.mimeType === 'application/vnd.google-apps.presentation') {
    targetMime = 'application/pdf';
    if (!/\.pdf$/i.test(targetName)) targetName = `${targetName}.pdf`;
    fetchUrl = `${DRIVE_API_BASE}/files/${encodeURIComponent(file.id)}/export?mimeType=${encodeURIComponent(targetMime)}`;
  }

  const res = await fetch(fetchUrl, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (res.status === 401) {
    throw new DriveAuthExpiredError();
  }
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Failed to download "${file.name}" from Google Drive (${res.status}): ${errText.slice(0, 180)}`);
  }

  const blob = await res.blob();
  return new File([blob], targetName, {
    type: blob.type || targetMime,
    lastModified: file.modifiedTime ? new Date(file.modifiedTime).getTime() : Date.now(),
  });
}

export async function updateDriveFileMetadata(
  accessToken: string,
  fileId: string,
  patch: {
    name?: string;
    starred?: boolean;
    trashed?: boolean;
    description?: string;
  }
): Promise<DriveFileItem> {
  const body: Record<string, any> = {};
  if (typeof patch.name === 'string' && patch.name.trim()) body.name = patch.name.trim();
  if (typeof patch.starred === 'boolean') body.starred = patch.starred;
  if (typeof patch.trashed === 'boolean') body.trashed = patch.trashed;
  if (typeof patch.description === 'string') body.description = patch.description;

  const res = await fetch(
    `${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?fields=id,name,mimeType,size,modifiedTime,starred,trashed,webViewLink,parents`,
    {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    }
  );
  return parseDriveResponse<DriveFileItem>(res);
}

export async function deleteDriveFilePermanently(
  accessToken: string,
  fileId: string
): Promise<void> {
  const res = await fetch(`${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (res.status === 401) {
    throw new DriveAuthExpiredError();
  }
  if (!res.ok && res.status !== 204) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data?.error?.message || `Failed to delete file (${res.status})`);
  }
}

export async function listDriveActivity(
  accessToken: string,
  folderId?: string
): Promise<DriveActivityEntry[]> {
  try {
    const body: Record<string, any> = {
      pageSize: 12,
    };
    if (folderId && folderId !== 'root') {
      body.ancestorName = `items/${folderId}`;
    }
    const res = await fetch(DRIVE_ACTIVITY_ENDPOINT, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    if (res.status === 401) throw new DriveAuthExpiredError();
    if (!res.ok) return [];
    const data = await res.json();
    const activities = Array.isArray(data?.activities) ? data.activities : [];
    return activities.map((act: any) => {
      const actionKey = Object.keys(act?.primaryActionDetail || {})[0] || 'activity';
      const targetTitle =
        act?.targets?.[0]?.driveItem?.title ||
        act?.targets?.[0]?.driveItem?.name ||
        'Drive Item';
      const actorKnown = act?.actors?.[0]?.user?.knownUser;
      const actorLabel = actorKnown?.isCurrentUser ? 'You' : actorKnown?.personName || 'Collaborator';
      const timestamp = act?.timestamp || act?.timeRange?.endTime || '';
      return {
        timestamp,
        actionLabel: actionKey.replace(/([A-Z])/g, ' $1').trim(),
        targetTitle,
        actorLabel,
      };
    });
  } catch (err) {
    if (err instanceof DriveAuthExpiredError) throw err;
    return [];
  }
}

export async function saveAppConfigToDriveAppData(
  accessToken: string,
  filename: string,
  jsonObj: unknown
): Promise<DriveFileItem> {
  const listParams = new URLSearchParams({
    spaces: 'appDataFolder',
    q: `name = '${escapeDriveQueryValue(filename)}' and trashed = false`,
    fields: 'files(id,name,modifiedTime)',
    pageSize: '1',
  });
  const listRes = await fetch(`${DRIVE_API_BASE}/files?${listParams.toString()}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const listed = await parseDriveResponse<{ files?: DriveFileItem[] }>(listRes);
  const existing = listed.files?.[0];

  return uploadOrUpdateDriveFile(accessToken, {
    name: filename,
    mimeType: 'application/json',
    content: JSON.stringify(jsonObj, null, 2),
    parentFolderId: existing ? undefined : 'appDataFolder',
    existingFileId: existing?.id,
    description: 'ResearchMate AI workspace preferences backup',
  });
}

export async function loadAppConfigFromDriveAppData<T = unknown>(
  accessToken: string,
  filename: string
): Promise<T | null> {
  const listParams = new URLSearchParams({
    spaces: 'appDataFolder',
    q: `name = '${escapeDriveQueryValue(filename)}' and trashed = false`,
    fields: 'files(id,name,modifiedTime)',
    pageSize: '1',
  });
  const listRes = await fetch(`${DRIVE_API_BASE}/files?${listParams.toString()}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const listed = await parseDriveResponse<{ files?: DriveFileItem[] }>(listRes);
  const existing = listed.files?.[0];
  if (!existing) return null;

  const dlRes = await fetch(`${DRIVE_API_BASE}/files/${encodeURIComponent(existing.id)}?alt=media`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (dlRes.status === 401) throw new DriveAuthExpiredError();
  if (!dlRes.ok) return null;
  return (await dlRes.json()) as T;
}
