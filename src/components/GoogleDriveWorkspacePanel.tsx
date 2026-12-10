import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Article, ReviewProject } from '../types';
import { useAuth } from '../contexts/AuthContext';
import {
  DRIVE_FOLDER_MIME,
  DriveActivityEntry,
  DriveAuthExpiredError,
  DriveFileItem,
  DriveFilterCategory,
  DriveUserAbout,
  createDriveFolder,
  deleteDriveFilePermanently,
  downloadDriveFileAsBrowserFile,
  ensureDriveFolder,
  findDriveFileByName,
  getDriveAbout,
  listDriveActivity,
  listDriveFiles,
  sanitizeSafeExternalUrl,
  updateDriveFileMetadata,
  uploadOrUpdateDriveFile,
} from '../services/googleDriveService';
import { computeAuthoritativePrismaCounts } from '../utils/deterministicScreeningEngine';
import { sanitizeAuthorsList } from '../utils/citationFormatter';
import {
  AlertTriangle,
  ArchiveRestore,
  CheckCircle2,
  ChevronRight,
  Clock,
  Download,
  ExternalLink,
  FileJson,
  FileSpreadsheet,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  HardDrive,
  History,
  Loader2,
  Pencil,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  Sparkles,
  Star,
  Trash2,
  Upload,
  Users,
  X,
} from 'lucide-react';

interface GoogleDriveWorkspacePanelProps {
  project?: ReviewProject;
  onImportFilesToProject?: (
    files: File[],
    options?: { autoScreen?: boolean }
  ) => Promise<{ addedCount: number }>;
  onRestoreProjectBackup?: (restoredProject: ReviewProject) => void;
  onCreateNewReview?: () => void;
}

type ConfirmDialogState =
  | {
      kind: 'trash';
      items: DriveFileItem[];
    }
  | {
      kind: 'permanent_delete';
      items: DriveFileItem[];
    }
  | {
      kind: 'restore_trash';
      item: DriveFileItem;
    }
  | {
      kind: 'rename';
      item: DriveFileItem;
      nextName: string;
    }
  | {
      kind: 'overwrite_upload';
      existingFile: DriveFileItem;
      targetFolderId: string;
      fileName: string;
      mimeType: string;
      content: Blob | string;
      description?: string;
    };

interface BreadcrumbNode {
  id: string;
  name: string;
}

function formatBytes(val?: string | number): string {
  const num = typeof val === 'string' ? Number(val) : val || 0;
  if (!Number.isFinite(num) || num <= 0) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let idx = 0;
  let size = num;
  while (size >= 1024 && idx < units.length - 1) {
    size /= 1024;
    idx++;
  }
  return `${size.toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`;
}

function formatDateShort(iso?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

function isImportableDriveFile(item: DriveFileItem): boolean {
  if (item.mimeType === DRIVE_FOLDER_MIME) return false;
  const lower = (item.name || '').toLowerCase();
  if (
    item.mimeType === 'application/pdf' ||
    item.mimeType === 'application/vnd.google-apps.document' ||
    item.mimeType === 'application/vnd.google-apps.spreadsheet' ||
    item.mimeType === 'application/vnd.google-apps.presentation' ||
    item.mimeType === 'application/json' ||
    item.mimeType === 'text/csv' ||
    item.mimeType === 'text/plain'
  ) {
    return true;
  }
  return /\.(pdf|ris|bib|csv|tsv|xlsx|enw|nbib|ciw|txt|md|json|xml)$/i.test(lower);
}

function formatAuthorsLabel(authors?: string[]): string {
  const clean = sanitizeAuthorsList(authors);
  return clean.length > 0 ? clean.join(', ') : 'Unspecified Authors';
}

function buildReviewCsvContent(project: ReviewProject): string {
  const activeArticles = (project.articles || []).filter((a) => !a.isDuplicate);
  const escapeCsv = (val: unknown) => {
    const s = String(val ?? '').replace(/"/g, '""');
    return `"${s}"`;
  };
  const header = [
    'ID',
    'Title',
    'Authors',
    'Year',
    'Journal',
    'DOI',
    'Source Database',
    'Screening Stage',
    'Decision',
    'Exclusion / Decision Reason',
  ].join(',');

  const rows = activeArticles.map((art: Article) =>
    [
      escapeCsv(art.id),
      escapeCsv(art.title),
      escapeCsv(formatAuthorsLabel(art.authors)),
      escapeCsv(art.year ?? ''),
      escapeCsv(art.journal || ''),
      escapeCsv(art.doi || ''),
      escapeCsv(art.sourceDatabase || ''),
      escapeCsv(art.screeningStage || ''),
      escapeCsv(art.decision || ''),
      escapeCsv(art.decisionReason || ''),
    ].join(',')
  );
  return [header, ...rows].join('\n');
}

function buildReviewMarkdownReport(project: ReviewProject): string {
  const prisma = computeAuthoritativePrismaCounts(project);
  const included = (project.articles || []).filter(
    (a) => !a.isDuplicate && a.decision === 'include'
  );
  const lines: string[] = [
    `# ${project.title || 'Systematic Literature Review Report'}`,
    '',
    `- **Discipline**: ${project.discipline || 'Unspecified'}`,
    `- **Framework**: ${project.frameworkType || 'PICOC'}`,
    `- **Publication Years**: ${project.publicationYears || 'All years'}`,
    `- **Generated**: ${new Date().toISOString()}`,
    '',
    '## Scope & Protocol',
    project.scope || 'No scope summary recorded yet.',
    '',
    '## PRISMA 2020 Screening Summary',
    `- Identified Records: ${prisma.totalRecords}`,
    `- Duplicates Excluded: ${prisma.duplicatesExcluded}`,
    `- Unique Screened Records: ${prisma.uniqueRecords}`,
    `- Full-Text Assessed: ${prisma.reportsAssessedForEligibility}`,
    `- Final Included Studies: ${prisma.includedStudies}`,
    '',
    `## Included Studies (${included.length})`,
    ...included.map(
      (a, idx) =>
        `${idx + 1}. **${a.title}** (${a.year || 'n.d.'}) — ${formatAuthorsLabel(a.authors)}. *${a.journal || 'Unspecified Venue'}*${a.doi ? ` · DOI: ${a.doi}` : ''}`
    ),
    '',
  ];
  return lines.join('\n');
}

export const GoogleDriveWorkspacePanel: React.FC<GoogleDriveWorkspacePanelProps> = ({
  project,
  onImportFilesToProject,
  onRestoreProjectBackup,
  onCreateNewReview,
}) => {
  const {
    user,
    driveAccessToken,
    authError,
    connectGoogleDrive,
    clearDriveAccessToken,
  } = useAuth();

  const [about, setAbout] = useState<DriveUserAbout | null>(null);
  const [files, setFiles] = useState<DriveFileItem[]>([]);
  const [nextPageToken, setNextPageToken] = useState<string | undefined>(undefined);
  const [category, setCategory] = useState<DriveFilterCategory>('all');
  const [breadcrumbs, setBreadcrumbs] = useState<BreadcrumbNode[]>([{ id: 'root', name: 'My Drive' }]);
  const [searchInput, setSearchInput] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  const [isAuthorizing, setIsAuthorizing] = useState(false);
  const [isLoadingFiles, setIsLoadingFiles] = useState(false);
  const [isActionRunning, setIsActionRunning] = useState(false);
  const [autoScreenOnImport, setAutoScreenOnImport] = useState(false);
  const [showNewFolderInput, setShowNewFolderInput] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [showActivity, setShowActivity] = useState(false);
  const [activities, setActivities] = useState<DriveActivityEntry[]>([]);
  const [loadingActivity, setLoadingActivity] = useState(false);

  const [renameDrafts, setRenameDrafts] = useState<Record<string, string>>({});
  const [renamingItemId, setRenamingItemId] = useState<string | null>(null);
  const [confirmDialog, setConfirmDialog] = useState<ConfirmDialogState | null>(null);
  const [statusBanner, setStatusBanner] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const localUploadRef = useRef<HTMLInputElement | null>(null);
  const currentFolder = breadcrumbs[breadcrumbs.length - 1] || { id: 'root', name: 'My Drive' };

  const handleDriveError = useCallback(
    (err: unknown, fallback: string) => {
      if (err instanceof DriveAuthExpiredError) {
        clearDriveAccessToken();
        setStatusBanner({
          type: 'error',
          text: err.message,
        });
        return;
      }
      const msg = err instanceof Error ? err.message : fallback;
      setStatusBanner({ type: 'error', text: msg || fallback });
    },
    [clearDriveAccessToken]
  );

  const fetchFiles = useCallback(
    async (opts?: { pageToken?: string; append?: boolean }) => {
      if (!driveAccessToken) return;
      setIsLoadingFiles(true);
      try {
        const res = await listDriveFiles(driveAccessToken, {
          folderId: currentFolder.id,
          searchQuery: appliedSearch,
          category,
          pageToken: opts?.pageToken,
          pageSize: 40,
        });
        setFiles((prev) => (opts?.append ? [...prev, ...res.files] : res.files));
        setNextPageToken(res.nextPageToken);
        if (!opts?.append) {
          setSelectedIds(new Set());
        }
      } catch (err) {
        handleDriveError(err, 'Failed to list files from Google Drive.');
      } finally {
        setIsLoadingFiles(false);
      }
    },
    [driveAccessToken, currentFolder.id, appliedSearch, category, handleDriveError]
  );

  useEffect(() => {
    if (!driveAccessToken) {
      setAbout(null);
      setFiles([]);
      setNextPageToken(undefined);
      setActivities([]);
      return;
    }
    getDriveAbout(driveAccessToken)
      .then((info) => setAbout(info))
      .catch((err) => handleDriveError(err, 'Could not load Google Drive account info.'));
  }, [driveAccessToken, handleDriveError]);

  useEffect(() => {
    if (!driveAccessToken) return;
    void fetchFiles();
  }, [driveAccessToken, fetchFiles]);

  const handleConnectDrive = async () => {
    setIsAuthorizing(true);
    setStatusBanner(null);
    try {
      const tok = await connectGoogleDrive(true);
      if (tok) {
        setStatusBanner({
          type: 'success',
          text: 'Connected to Google Drive. You can now browse, import, and back up review files.',
        });
      }
    } finally {
      setIsAuthorizing(false);
    }
  };

  const handleLoadActivity = async () => {
    if (!driveAccessToken) return;
    setShowActivity((prev) => !prev);
    if (!showActivity) {
      setLoadingActivity(true);
      try {
        const list = await listDriveActivity(driveAccessToken, currentFolder.id);
        setActivities(list);
      } catch (err) {
        handleDriveError(err, 'Could not load Drive activity.');
      } finally {
        setLoadingActivity(false);
      }
    }
  };

  const handleOpenFolder = (folder: DriveFileItem) => {
    setCategory('all');
    setAppliedSearch('');
    setSearchInput('');
    setBreadcrumbs((prev) => [...prev, { id: folder.id, name: folder.name }]);
  };

  const handleBreadcrumbClick = (idx: number) => {
    setCategory('all');
    setAppliedSearch('');
    setSearchInput('');
    setBreadcrumbs((prev) => prev.slice(0, idx + 1));
  };

  const handleCreateFolder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!driveAccessToken || !newFolderName.trim()) return;
    setIsActionRunning(true);
    setStatusBanner(null);
    try {
      const created = await createDriveFolder(driveAccessToken, newFolderName.trim(), currentFolder.id);
      setNewFolderName('');
      setShowNewFolderInput(false);
      setStatusBanner({
        type: 'success',
        text: `Created Google Drive folder "${created.name}".`,
      });
      await fetchFiles();
    } catch (err) {
      handleDriveError(err, 'Failed to create Google Drive folder.');
    } finally {
      setIsActionRunning(false);
    }
  };

  const saveContentToDriveWithOverwriteCheck = async (params: {
    fileName: string;
    mimeType: string;
    content: Blob | string;
    targetFolderId: string;
    description?: string;
  }) => {
    if (!driveAccessToken) return;
    setIsActionRunning(true);
    setStatusBanner(null);
    try {
      const existing = await findDriveFileByName(
        driveAccessToken,
        params.fileName,
        params.targetFolderId
      );
      if (existing) {
        setConfirmDialog({
          kind: 'overwrite_upload',
          existingFile: existing,
          targetFolderId: params.targetFolderId,
          fileName: params.fileName,
          mimeType: params.mimeType,
          content: params.content,
          description: params.description,
        });
        setIsActionRunning(false);
        return;
      }

      const uploaded = await uploadOrUpdateDriveFile(driveAccessToken, {
        name: params.fileName,
        mimeType: params.mimeType,
        content: params.content,
        parentFolderId: params.targetFolderId,
        description: params.description,
      });
      setStatusBanner({
        type: 'success',
        text: `Saved "${uploaded.name}" to Google Drive.`,
      });
      await fetchFiles();
    } catch (err) {
      handleDriveError(err, `Failed to upload "${params.fileName}" to Google Drive.`);
    } finally {
      setIsActionRunning(false);
    }
  };

  const handleSaveProjectFileToDrive = async (kind: 'backup_json' | 'included_csv' | 'report_md') => {
    if (!driveAccessToken || !project) return;
    setIsActionRunning(true);
    setStatusBanner(null);
    try {
      // Save inside current Drive folder if user navigated into a subfolder, else use ResearchMate AI Backups
      const targetFolderId =
        currentFolder.id !== 'root'
          ? currentFolder.id
          : (await ensureDriveFolder(driveAccessToken, 'ResearchMate AI Backups', 'root')).id;

      const dateStamp = new Date().toISOString().slice(0, 10);
      if (kind === 'backup_json') {
        const activeArticles = (project.articles || []).filter(
          (a) => !a.projectId || a.projectId === project.id
        );
        const backupData = {
          format: 'ResearchMate-SLR-Backup',
          version: '1.3',
          exportedAt: new Date().toISOString(),
          project: {
            ...project,
            articles: activeArticles,
          },
        };
        await saveContentToDriveWithOverwriteCheck({
          fileName: `${project.id}-complete-slr-backup-${dateStamp}.json`,
          mimeType: 'application/json',
          content: JSON.stringify(backupData, null, 2),
          targetFolderId,
          description: `ResearchMate AI full SLR review backup for "${project.title}"`,
        });
      } else if (kind === 'included_csv') {
        await saveContentToDriveWithOverwriteCheck({
          fileName: `${project.id}-study-library-${dateStamp}.csv`,
          mimeType: 'text/csv',
          content: buildReviewCsvContent(project),
          targetFolderId,
          description: `ResearchMate AI screening & bibliographic dataset for "${project.title}"`,
        });
      } else {
        await saveContentToDriveWithOverwriteCheck({
          fileName: `${project.id}-prisma-synthesis-${dateStamp}.md`,
          mimeType: 'text/markdown',
          content: buildReviewMarkdownReport(project),
          targetFolderId,
          description: `ResearchMate AI PRISMA 2020 synthesis report for "${project.title}"`,
        });
      }
    } catch (err) {
      handleDriveError(err, 'Failed to prepare Google Drive export.');
      setIsActionRunning(false);
    }
  };

  const handleLocalFilesUploadToDrive = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = e.target.files;
    if (!fileList || fileList.length === 0 || !driveAccessToken) return;
    const picked = Array.from(fileList);
    e.target.value = '';

    if (picked.length === 1) {
      await saveContentToDriveWithOverwriteCheck({
        fileName: picked[0].name,
        mimeType: picked[0].type || 'application/octet-stream',
        content: picked[0],
        targetFolderId: currentFolder.id,
      });
      return;
    }

    setIsActionRunning(true);
    setStatusBanner(null);
    let uploadedCount = 0;
    let skippedExisting = 0;
    try {
      for (const f of picked) {
        const existing = await findDriveFileByName(driveAccessToken, f.name, currentFolder.id);
        if (existing) {
          skippedExisting++;
          continue;
        }
        await uploadOrUpdateDriveFile(driveAccessToken, {
          name: f.name,
          mimeType: f.type || 'application/octet-stream',
          content: f,
          parentFolderId: currentFolder.id,
        });
        uploadedCount++;
      }
      setStatusBanner({
        type: uploadedCount > 0 ? 'success' : 'error',
        text:
          skippedExisting > 0
            ? `Uploaded ${uploadedCount} file(s) to Google Drive. Skipped ${skippedExisting} existing file(s) (upload individually to confirm overwrite).`
            : `Uploaded ${uploadedCount} file(s) to Google Drive.`,
      });
      await fetchFiles();
    } catch (err) {
      handleDriveError(err, 'Failed to upload files to Google Drive.');
    } finally {
      setIsActionRunning(false);
    }
  };

  const handleImportDriveItems = async (targetItems: DriveFileItem[]) => {
    if (!driveAccessToken || targetItems.length === 0) return;
    setIsActionRunning(true);
    setStatusBanner(null);
    try {
      const importable = targetItems.filter(isImportableDriveFile);
      if (importable.length === 0) {
        setStatusBanner({
          type: 'error',
          text: 'Select PDFs, Google Docs/Sheets, RIS/BibTeX/CSV/XLSX reference files, or ResearchMate .json backups to import.',
        });
        setIsActionRunning(false);
        return;
      }

      const downloadedFiles: File[] = [];
      let restoredBackupCount = 0;
      let totalArticlesAdded = 0;

      for (const item of importable) {
        const browserFile = await downloadDriveFileAsBrowserFile(driveAccessToken, item);
        if (/\.json$/i.test(browserFile.name)) {
          try {
            const rawText = await browserFile.text();
            const parsed = JSON.parse(rawText);
            const candidateProj =
              parsed?.project || (parsed?.articles && parsed?.id ? parsed : null);
            if (candidateProj && Array.isArray(candidateProj.articles) && onRestoreProjectBackup) {
              onRestoreProjectBackup(candidateProj);
              restoredBackupCount++;
              continue;
            }
          } catch {
            // Fall back to regular JSON article array parsing below
          }
        }
        downloadedFiles.push(browserFile);
      }

      if (downloadedFiles.length > 0) {
        if (!project || !onImportFilesToProject) {
          setStatusBanner({
            type: 'error',
            text:
              restoredBackupCount > 0
                ? `Restored ${restoredBackupCount} review backup(s). Create or select a Review Folder to import individual PDFs/reference files.`
                : 'Create or open a Review Folder first before importing PDFs or reference files.',
          });
          setIsActionRunning(false);
          return;
        }
        const res = await onImportFilesToProject(downloadedFiles, {
          autoScreen: autoScreenOnImport,
        });
        totalArticlesAdded += res.addedCount;
      }

      const summaryParts: string[] = [];
      if (restoredBackupCount > 0) {
        summaryParts.push(`Restored ${restoredBackupCount} review backup folder(s)`);
      }
      if (totalArticlesAdded > 0) {
        summaryParts.push(
          `Imported ${totalArticlesAdded} record(s) from Google Drive into "${project?.title}"`
        );
      }
      setStatusBanner({
        type: summaryParts.length > 0 ? 'success' : 'error',
        text:
          summaryParts.length > 0
            ? `${summaryParts.join(' · ')}.`
            : 'No readable bibliographic records or PDFs were detected in the selected Drive file(s).',
      });
      setSelectedIds(new Set());
    } catch (err) {
      handleDriveError(err, 'Failed to import selected Google Drive files.');
    } finally {
      setIsActionRunning(false);
    }
  };

  const handleDownloadToDevice = async (item: DriveFileItem) => {
    if (!driveAccessToken || item.mimeType === DRIVE_FOLDER_MIME) return;
    setIsActionRunning(true);
    try {
      const file = await downloadDriveFileAsBrowserFile(driveAccessToken, item);
      const url = URL.createObjectURL(file);
      const link = document.createElement('a');
      link.href = url;
      link.download = file.name;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      handleDriveError(err, `Failed to download "${item.name}".`);
    } finally {
      setIsActionRunning(false);
    }
  };

  const executeConfirmedAction = async () => {
    if (!driveAccessToken || !confirmDialog) return;
    const action = confirmDialog;
    setConfirmDialog(null);
    setIsActionRunning(true);
    setStatusBanner(null);

    try {
      if (action.kind === 'trash') {
        for (const item of action.items) {
          await updateDriveFileMetadata(driveAccessToken, item.id, { trashed: true });
        }
        setStatusBanner({
          type: 'success',
          text: `Moved ${action.items.length} item(s) to Google Drive Trash.`,
        });
        setSelectedIds(new Set());
        await fetchFiles();
      } else if (action.kind === 'permanent_delete') {
        for (const item of action.items) {
          await deleteDriveFilePermanently(driveAccessToken, item.id);
        }
        setStatusBanner({
          type: 'success',
          text: `Permanently deleted ${action.items.length} item(s) from Google Drive.`,
        });
        setSelectedIds(new Set());
        await fetchFiles();
      } else if (action.kind === 'restore_trash') {
        await updateDriveFileMetadata(driveAccessToken, action.item.id, { trashed: false });
        setStatusBanner({
          type: 'success',
          text: `Restored "${action.item.name}" from Google Drive Trash.`,
        });
        await fetchFiles();
      } else if (action.kind === 'rename') {
        const updated = await updateDriveFileMetadata(driveAccessToken, action.item.id, {
          name: action.nextName,
        });
        setRenamingItemId(null);
        setStatusBanner({
          type: 'success',
          text: `Renamed "${action.item.name}" to "${updated.name}".`,
        });
        await fetchFiles();
      } else if (action.kind === 'overwrite_upload') {
        const updated = await uploadOrUpdateDriveFile(driveAccessToken, {
          name: action.fileName,
          mimeType: action.mimeType,
          content: action.content,
          existingFileId: action.existingFile.id,
          description: action.description,
        });
        setStatusBanner({
          type: 'success',
          text: `Overwrote "${updated.name}" in Google Drive.`,
        });
        await fetchFiles();
      }
    } catch (err) {
      handleDriveError(err, 'Google Drive operation failed.');
    } finally {
      setIsActionRunning(false);
    }
  };

  const selectedItems = useMemo(
    () => files.filter((f) => selectedIds.has(f.id)),
    [files, selectedIds]
  );

  const toggleSelectId = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAllVisible = () => {
    if (selectedIds.size === files.length && files.length > 0) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(files.map((f) => f.id)));
    }
  };

  // Unauthenticated / Token Refresh View (Official "Sign in with Google" Material Button)
  if (!driveAccessToken) {
    return (
      <div className="max-w-3xl mx-auto py-8 px-2">
        <div className="bg-slate-900 border border-slate-800 rounded-3xl p-8 shadow-xl space-y-6 text-center">
          <div className="w-14 h-14 mx-auto rounded-2xl bg-indigo-500/15 border border-indigo-500/30 flex items-center justify-center text-indigo-300">
            <HardDrive className="w-7 h-7" />
          </div>

          <div className="space-y-2">
            <h2 className="text-xl font-extrabold text-white">
              Connect Google Drive to ResearchMate AI
            </h2>
            <p className="text-xs sm:text-sm text-slate-400 max-w-xl mx-auto leading-relaxed">
              {user
                ? `Signed in as ${user.email || user.displayName}. Authorize Google Drive access for this session to browse folders, import PDFs, Docs, Sheets, and RIS/BibTeX libraries directly into your review, and back up your PRISMA 2020 review folders to Drive.`
                : 'Sign in with your Google account and grant Google Drive permission to import PDFs, spreadsheets, and reference files directly into your review folders, or save complete SLR backups to your Drive.'}
            </p>
          </div>

          {authError && (
            <div className="p-3 bg-rose-950/50 border border-rose-500/40 rounded-xl text-xs text-rose-200 max-w-lg mx-auto">
              {authError}
            </div>
          )}

          {statusBanner && (
            <div
              className={`p-3 rounded-xl text-xs max-w-lg mx-auto ${
                statusBanner.type === 'error'
                  ? 'bg-rose-950/50 border border-rose-500/40 text-rose-200'
                  : 'bg-emerald-950/50 border border-emerald-500/40 text-emerald-200'
              }`}
            >
              {statusBanner.text}
            </div>
          )}

          <div className="flex flex-col items-center gap-3 pt-1">
            <button
              type="button"
              onClick={handleConnectDrive}
              disabled={isAuthorizing}
              className="gsi-material-button inline-flex items-center justify-center gap-3 px-5 py-2.5 rounded-full bg-white hover:bg-slate-100 text-slate-800 font-semibold text-sm border border-slate-300 shadow-md transition cursor-pointer disabled:opacity-60"
            >
              <div className="gsi-material-button-state" />
              <div className="gsi-material-button-content-wrapper flex items-center gap-3">
                <div className="gsi-material-button-icon w-5 h-5 shrink-0">
                  <svg
                    version="1.1"
                    xmlns="http://www.w3.org/2000/svg"
                    viewBox="0 0 48 48"
                    style={{ display: 'block' }}
                  >
                    <path
                      fill="#EA4335"
                      d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
                    />
                    <path
                      fill="#4285F4"
                      d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
                    />
                    <path
                      fill="#FBBC05"
                      d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
                    />
                    <path
                      fill="#34A853"
                      d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
                    />
                    <path fill="none" d="M0 0h48v48H0z" />
                  </svg>
                </div>
                <span className="gsi-material-button-contents">
                  {isAuthorizing ? 'Connecting Google Drive...' : 'Sign in with Google'}
                </span>
              </div>
            </button>

            <div className="flex items-center gap-2 text-[11px] text-slate-500">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
              <span>Access tokens stay strictly in memory for your active session and are never persisted to browser storage.</span>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-left pt-2">
            <div className="p-3.5 rounded-2xl bg-slate-950 border border-slate-800 space-y-1">
              <div className="text-xs font-bold text-indigo-300 flex items-center gap-1.5">
                <Download className="w-3.5 h-3.5" />
                <span>Direct Paper Import</span>
              </div>
              <p className="text-[11px] text-slate-400">
                Browse My Drive & Shared Drives to pull PDFs, Google Docs, Sheets, RIS, and BibTeX directly into your library.
              </p>
            </div>
            <div className="p-3.5 rounded-2xl bg-slate-950 border border-slate-800 space-y-1">
              <div className="text-xs font-bold text-emerald-300 flex items-center gap-1.5">
                <Upload className="w-3.5 h-3.5" />
                <span>Cloud SLR Backups</span>
              </div>
              <p className="text-[11px] text-slate-400">
                Save complete JSON review folders, included-study CSV datasets, and PRISMA synthesis reports directly to Drive.
              </p>
            </div>
            <div className="p-3.5 rounded-2xl bg-slate-950 border border-slate-800 space-y-1">
              <div className="text-xs font-bold text-amber-300 flex items-center gap-1.5">
                <ShieldCheck className="w-3.5 h-3.5" />
                <span>Safe Confirmations</span>
              </div>
              <p className="text-[11px] text-slate-400">
                Every file overwrite, rename, trash move, restore, or permanent deletion requires your explicit confirmation.
              </p>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const quotaUsed = Number(about?.storageQuota?.usageInDrive || about?.storageQuota?.usage || 0);
  const quotaLimit = Number(about?.storageQuota?.limit || 0);
  const quotaPercent = quotaLimit > 0 ? Math.min(100, Math.round((quotaUsed / quotaLimit) * 100)) : 0;

  return (
    <div className="space-y-5">
      {/* Drive Header Bar */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="flex items-center gap-3.5 min-w-0">
          <div className="w-11 h-11 rounded-xl bg-indigo-500/15 border border-indigo-500/30 flex items-center justify-center text-indigo-300 shrink-0">
            <HardDrive className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-base font-extrabold text-white">Google Drive Research Vault</h2>
              <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                Connected
              </span>
            </div>
            <p className="text-xs text-slate-400 truncate">
              {about?.user?.displayName || user?.displayName || 'Google Account'}
              {about?.user?.emailAddress || user?.email
                ? ` · ${about?.user?.emailAddress || user?.email}`
                : ''}
              {quotaLimit > 0
                ? ` · ${formatBytes(quotaUsed)} of ${formatBytes(quotaLimit)} used (${quotaPercent}%)`
                : quotaUsed > 0
                ? ` · ${formatBytes(quotaUsed)} used in Drive`
                : ''}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void fetchFiles()}
            disabled={isLoadingFiles || isActionRunning}
            className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isLoadingFiles ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>

          <button
            type="button"
            onClick={handleLoadActivity}
            disabled={isActionRunning}
            className={`px-3 py-1.5 rounded-xl border text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer ${
              showActivity
                ? 'bg-indigo-600/30 border-indigo-400 text-indigo-200'
                : 'bg-slate-800 hover:bg-slate-700 border-slate-700 text-slate-200'
            }`}
          >
            <History className="w-3.5 h-3.5" />
            <span>Recent Activity</span>
          </button>

          <button
            type="button"
            onClick={handleConnectDrive}
            disabled={isAuthorizing}
            className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Users className="w-3.5 h-3.5" />
            <span>Switch Google Account</span>
          </button>
        </div>
      </div>

      {/* Status Banner */}
      {statusBanner && (
        <div
          className={`p-3.5 rounded-2xl border text-xs flex items-center justify-between gap-3 ${
            statusBanner.type === 'error'
              ? 'bg-rose-950/50 border-rose-500/40 text-rose-200'
              : 'bg-emerald-950/50 border-emerald-500/40 text-emerald-200'
          }`}
        >
          <div className="flex items-center gap-2">
            {statusBanner.type === 'error' ? (
              <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
            ) : (
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            )}
            <span>{statusBanner.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setStatusBanner(null)}
            className="text-slate-400 hover:text-white cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Save Active Review to Google Drive Card */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1">
          <h3 className="text-sm font-bold text-white flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-teal-400" />
            <span>
              {project
                ? `Sync & Export Active Review: "${project.title}"`
                : 'No Active Review Folder Selected'}
            </span>
          </h3>
          <p className="text-xs text-slate-400">
            {project
              ? `Save a portable JSON backup, study library CSV, or PRISMA 2020 Markdown report directly to ${
                  currentFolder.id === 'root' ? '"ResearchMate AI Backups"' : `"${currentFolder.name}"`
                } in Google Drive.`
              : 'Restore a ResearchMate .json backup from Drive below, or create a new review folder to start importing papers from Drive.'}
          </p>
        </div>

        {project ? (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleSaveProjectFileToDrive('backup_json')}
              disabled={isActionRunning}
              className="px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <FileJson className="w-3.5 h-3.5" />
              <span>Save Full Backup (.json)</span>
            </button>
            <button
              type="button"
              onClick={() => void handleSaveProjectFileToDrive('included_csv')}
              disabled={isActionRunning}
              className="px-3.5 py-2 rounded-xl bg-teal-600 hover:bg-teal-500 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              <span>Export Dataset (.csv)</span>
            </button>
            <button
              type="button"
              onClick={() => void handleSaveProjectFileToDrive('report_md')}
              disabled={isActionRunning}
              className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-100 border border-slate-700 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <FileText className="w-3.5 h-3.5" />
              <span>Export PRISMA Report (.md)</span>
            </button>
          </div>
        ) : (
          onCreateNewReview && (
            <button
              type="button"
              onClick={onCreateNewReview}
              className="px-4 py-2 rounded-xl bg-gradient-to-r from-indigo-600 to-teal-600 hover:from-indigo-500 hover:to-teal-500 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer shrink-0"
            >
              <FolderPlus className="w-4 h-4" />
              <span>+ Create Review Folder</span>
            </button>
          )
        )}
      </div>

      {/* Drive Activity Drawer */}
      {showActivity && (
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-2.5">
          <div className="flex items-center justify-between">
            <h4 className="text-xs font-bold text-white flex items-center gap-1.5">
              <Clock className="w-3.5 h-3.5 text-indigo-400" />
              <span>Recent Google Drive Activity</span>
            </h4>
            <button
              type="button"
              onClick={() => setShowActivity(false)}
              className="text-xs text-slate-400 hover:text-white cursor-pointer"
            >
              Close
            </button>
          </div>
          {loadingActivity ? (
            <p className="text-xs text-slate-400 flex items-center gap-2">
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              <span>Loading Drive activity...</span>
            </p>
          ) : activities.length === 0 ? (
            <p className="text-xs text-slate-500">
              No recent Drive activity records returned for this location.
            </p>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
              {activities.map((act, i) => (
                <div
                  key={i}
                  className="p-2.5 rounded-xl bg-slate-950 border border-slate-800 text-xs flex items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <div className="font-semibold text-slate-200 truncate">{act.targetTitle}</div>
                    <div className="text-[11px] text-slate-400">
                      {act.actorLabel} · {act.actionLabel}
                    </div>
                  </div>
                  <span className="text-[10px] text-slate-500 shrink-0">
                    {formatDateShort(act.timestamp)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Browser Controls, Category Filters & Search */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-3.5">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          {/* Category Filters */}
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: 'all', label: 'My Drive' },
                { id: 'folders', label: 'Folders' },
                { id: 'pdfs', label: 'PDFs' },
                { id: 'docs_sheets', label: 'Docs & Sheets' },
                { id: 'backups', label: 'SLR Backups' },
                { id: 'starred', label: 'Starred' },
                { id: 'shared', label: 'Shared' },
                { id: 'trash', label: 'Trash' },
              ] as { id: DriveFilterCategory; label: string }[]
            ).map((cat) => (
              <button
                key={cat.id}
                type="button"
                onClick={() => {
                  setCategory(cat.id);
                  if (cat.id !== 'all' && cat.id !== 'folders' && cat.id !== 'pdfs' && cat.id !== 'docs_sheets') {
                    setBreadcrumbs([{ id: 'root', name: 'My Drive' }]);
                  }
                }}
                className={`px-3 py-1.5 rounded-xl text-xs font-semibold transition cursor-pointer ${
                  category === cat.id
                    ? 'bg-indigo-600 text-white'
                    : 'bg-slate-950 text-slate-400 hover:text-white border border-slate-800'
                }`}
              >
                {cat.label}
              </button>
            ))}
          </div>

          {/* Search & Folder / Upload Tools */}
          <div className="flex flex-wrap items-center gap-2">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                setAppliedSearch(searchInput.trim());
              }}
              className="relative flex items-center"
            >
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 pointer-events-none" />
              <input
                type="text"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Search Drive files..."
                className="pl-8 pr-3 py-1.5 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white placeholder-slate-500 focus:outline-none focus:border-indigo-500 w-44 sm:w-56"
              />
              {appliedSearch && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchInput('');
                    setAppliedSearch('');
                  }}
                  className="ml-1.5 px-2 py-1 text-[11px] text-slate-400 hover:text-white cursor-pointer"
                >
                  Clear
                </button>
              )}
            </form>

            <button
              type="button"
              onClick={() => setShowNewFolderInput((v) => !v)}
              className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <FolderPlus className="w-3.5 h-3.5 text-teal-400" />
              <span>New Folder</span>
            </button>

            <input
              ref={localUploadRef}
              type="file"
              multiple
              onChange={handleLocalFilesUploadToDrive}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => localUploadRef.current?.click()}
              disabled={isActionRunning}
              className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <Upload className="w-3.5 h-3.5 text-indigo-400" />
              <span>Upload File(s)</span>
            </button>
          </div>
        </div>

        {/* New Folder Inline Form */}
        {showNewFolderInput && (
          <form onSubmit={handleCreateFolder} className="flex items-center gap-2 pt-1">
            <input
              type="text"
              value={newFolderName}
              onChange={(e) => setNewFolderName(e.target.value)}
              placeholder={`Folder name inside "${currentFolder.name}"`}
              className="flex-1 max-w-sm px-3 py-1.5 bg-slate-950 border border-slate-700 rounded-xl text-xs text-white focus:outline-none focus:border-teal-500"
              required
            />
            <button
              type="submit"
              disabled={isActionRunning}
              className="px-3.5 py-1.5 rounded-xl bg-teal-600 hover:bg-teal-500 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
            >
              Create
            </button>
            <button
              type="button"
              onClick={() => {
                setShowNewFolderInput(false);
                setNewFolderName('');
              }}
              className="px-3 py-1.5 rounded-xl bg-slate-800 text-slate-300 text-xs cursor-pointer"
            >
              Cancel
            </button>
          </form>
        )}

        {/* Breadcrumbs & Bulk Import Controls */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-1 border-t border-slate-800/80">
          <div className="flex items-center gap-1 text-xs text-slate-400 flex-wrap">
            {breadcrumbs.map((crumb, idx) => (
              <React.Fragment key={crumb.id}>
                {idx > 0 && <ChevronRight className="w-3.5 h-3.5 text-slate-600" />}
                <button
                  type="button"
                  onClick={() => handleBreadcrumbClick(idx)}
                  className={`px-2 py-1 rounded-lg transition cursor-pointer ${
                    idx === breadcrumbs.length - 1
                      ? 'text-white font-bold bg-slate-800'
                      : 'hover:text-white hover:bg-slate-800/60'
                  }`}
                >
                  {crumb.name}
                </button>
              </React.Fragment>
            ))}
            {appliedSearch && (
              <span className="ml-2 text-indigo-300 font-semibold">
                · Search: "{appliedSearch}"
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-300 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={autoScreenOnImport}
                onChange={(e) => setAutoScreenOnImport(e.target.checked)}
                className="rounded border-slate-700 bg-slate-950 text-indigo-500"
              />
              <span>Auto-screen imported papers against Protocol</span>
            </label>

            {selectedItems.length > 0 && (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void handleImportDriveItems(selectedItems)}
                  disabled={isActionRunning}
                  className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <ArchiveRestore className="w-3.5 h-3.5" />
                  <span>Import Selected ({selectedItems.length})</span>
                </button>
                {category === 'trash' ? (
                  <button
                    type="button"
                    onClick={() =>
                      setConfirmDialog({ kind: 'permanent_delete', items: selectedItems })
                    }
                    disabled={isActionRunning}
                    className="px-3 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Delete Permanently ({selectedItems.length})</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmDialog({ kind: 'trash', items: selectedItems })}
                    disabled={isActionRunning}
                    className="px-3 py-1.5 rounded-xl bg-rose-950/70 hover:bg-rose-900 text-rose-200 border border-rose-500/40 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Move to Trash ({selectedItems.length})</span>
                  </button>
                )}
              </div>
            )}
          </div>
        </div>

        {/* File Table */}
        <div className="overflow-x-auto rounded-xl border border-slate-800 bg-slate-950">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-800 bg-slate-900/70 text-slate-400">
                <th className="py-2.5 px-3 w-9">
                  <input
                    type="checkbox"
                    checked={files.length > 0 && selectedIds.size === files.length}
                    onChange={toggleSelectAllVisible}
                    aria-label="Select all visible Drive files"
                    className="rounded border-slate-700 bg-slate-950 text-indigo-500"
                  />
                </th>
                <th className="py-2.5 px-3 font-semibold">Name</th>
                <th className="py-2.5 px-3 font-semibold hidden sm:table-cell">Size</th>
                <th className="py-2.5 px-3 font-semibold hidden md:table-cell">Modified</th>
                <th className="py-2.5 px-3 font-semibold text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {isLoadingFiles && files.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-12 text-center text-slate-400">
                    <Loader2 className="w-5 h-5 animate-spin mx-auto mb-2 text-indigo-400" />
                    <span>Loading files from Google Drive...</span>
                  </td>
                </tr>
              ) : files.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-12 text-center text-slate-500">
                    <FolderOpen className="w-7 h-7 mx-auto mb-2 text-slate-600" />
                    <span>No matching files in this Google Drive view.</span>
                  </td>
                </tr>
              ) : (
                files.map((item) => {
                  const isFolder = item.mimeType === DRIVE_FOLDER_MIME;
                  const importable = isImportableDriveFile(item);
                  const safeLink = sanitizeSafeExternalUrl(item.webViewLink);
                  const isChecked = selectedIds.has(item.id);
                  const isRenaming = renamingItemId === item.id;

                  return (
                    <tr
                      key={item.id}
                      className={`hover:bg-slate-900/60 transition ${
                        isChecked ? 'bg-indigo-950/25' : ''
                      }`}
                    >
                      <td className="py-2.5 px-3">
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={() => toggleSelectId(item.id)}
                          aria-label={`Select ${item.name}`}
                          className="rounded border-slate-700 bg-slate-950 text-indigo-500"
                        />
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="flex items-center gap-2.5 min-w-0">
                          {isFolder ? (
                            <Folder className="w-4 h-4 text-amber-400 shrink-0" />
                          ) : item.mimeType === 'application/pdf' ? (
                            <FileText className="w-4 h-4 text-rose-400 shrink-0" />
                          ) : item.mimeType === 'application/json' ? (
                            <FileJson className="w-4 h-4 text-indigo-400 shrink-0" />
                          ) : (
                            <FileSpreadsheet className="w-4 h-4 text-emerald-400 shrink-0" />
                          )}

                          {isRenaming ? (
                            <div className="flex items-center gap-1.5 flex-1">
                              <input
                                type="text"
                                value={renameDrafts[item.id] ?? item.name}
                                onChange={(e) =>
                                  setRenameDrafts((prev) => ({
                                    ...prev,
                                    [item.id]: e.target.value,
                                  }))
                                }
                                className="px-2 py-1 bg-slate-900 border border-indigo-500 rounded-lg text-xs text-white flex-1 max-w-xs"
                              />
                              <button
                                type="button"
                                onClick={() => {
                                  const nextName = (renameDrafts[item.id] ?? item.name).trim();
                                  if (!nextName || nextName === item.name) {
                                    setRenamingItemId(null);
                                    return;
                                  }
                                  setConfirmDialog({ kind: 'rename', item, nextName });
                                }}
                                className="px-2 py-1 rounded-lg bg-indigo-600 text-white text-[11px] font-bold cursor-pointer"
                              >
                                Save
                              </button>
                              <button
                                type="button"
                                onClick={() => setRenamingItemId(null)}
                                className="px-2 py-1 rounded-lg bg-slate-800 text-slate-300 text-[11px] cursor-pointer"
                              >
                                Cancel
                              </button>
                            </div>
                          ) : isFolder ? (
                            <button
                              type="button"
                              onClick={() => handleOpenFolder(item)}
                              className="font-semibold text-slate-100 hover:text-indigo-300 truncate text-left cursor-pointer"
                            >
                              {item.name}
                            </button>
                          ) : (
                            <span className="font-medium text-slate-200 truncate">
                              {item.name}
                            </span>
                          )}

                          {item.starred && (
                            <Star className="w-3.5 h-3.5 text-amber-400 fill-amber-400 shrink-0" />
                          )}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-slate-400 hidden sm:table-cell">
                        {isFolder ? 'Folder' : formatBytes(item.size)}
                      </td>
                      <td className="py-2.5 px-3 text-slate-400 hidden md:table-cell">
                        {formatDateShort(item.modifiedTime)}
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="flex items-center justify-end gap-1">
                          {importable && !item.trashed && (
                            <button
                              type="button"
                              onClick={() => void handleImportDriveItems([item])}
                              disabled={isActionRunning}
                              className="px-2.5 py-1 rounded-lg bg-emerald-600/20 hover:bg-emerald-600/35 text-emerald-300 border border-emerald-500/30 text-[11px] font-bold cursor-pointer disabled:opacity-50"
                              title={
                                /\.json$/i.test(item.name)
                                  ? 'Restore or import JSON into ResearchMate'
                                  : 'Import directly into active Review Library'
                              }
                            >
                              Import
                            </button>
                          )}

                          {!isFolder && !item.trashed && (
                            <button
                              type="button"
                              onClick={() => void handleDownloadToDevice(item)}
                              disabled={isActionRunning}
                              title="Download file to device"
                              className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
                            >
                              <Download className="w-3.5 h-3.5" />
                            </button>
                          )}

                          {safeLink && (
                            <a
                              href={safeLink}
                              target="_blank"
                              rel="noopener noreferrer"
                              title="Open in Google Drive"
                              className="p-1.5 rounded-lg text-slate-400 hover:text-indigo-300 hover:bg-slate-800"
                            >
                              <ExternalLink className="w-3.5 h-3.5" />
                            </a>
                          )}

                          {item.trashed ? (
                            <>
                              <button
                                type="button"
                                onClick={() => setConfirmDialog({ kind: 'restore_trash', item })}
                                title="Restore from Trash"
                                className="p-1.5 rounded-lg text-slate-400 hover:text-emerald-300 hover:bg-slate-800 cursor-pointer"
                              >
                                <RotateCcw className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setConfirmDialog({ kind: 'permanent_delete', items: [item] })
                                }
                                title="Delete permanently"
                                className="p-1.5 rounded-lg text-slate-400 hover:text-rose-400 hover:bg-slate-800 cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </>
                          ) : (
                            <>
                              <button
                                type="button"
                                onClick={() => {
                                  setRenamingItemId(item.id);
                                  setRenameDrafts((prev) => ({ ...prev, [item.id]: item.name }));
                                }}
                                title="Rename"
                                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
                              >
                                <Pencil className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDialog({ kind: 'trash', items: [item] })}
                                title="Move to Trash"
                                className="p-1.5 rounded-lg text-slate-400 hover:text-rose-400 hover:bg-slate-800 cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {nextPageToken && (
          <div className="flex justify-center pt-1">
            <button
              type="button"
              onClick={() => void fetchFiles({ pageToken: nextPageToken, append: true })}
              disabled={isLoadingFiles}
              className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold border border-slate-700 cursor-pointer disabled:opacity-50"
            >
              {isLoadingFiles ? 'Loading...' : 'Load More Files'}
            </button>
          </div>
        )}
      </div>

      {/* Explicit Confirmation Modal for Mutating / Destructive Drive Actions */}
      {confirmDialog && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/80 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="max-w-md w-full bg-slate-900 border border-slate-700 rounded-2xl p-6 shadow-2xl space-y-4">
            <div className="flex items-start gap-3">
              <div
                className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                  confirmDialog.kind === 'permanent_delete' || confirmDialog.kind === 'trash'
                    ? 'bg-rose-500/15 text-rose-400 border border-rose-500/30'
                    : 'bg-amber-500/15 text-amber-400 border border-amber-500/30'
                }`}
              >
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div className="space-y-1">
                <h3 className="text-sm font-extrabold text-white">
                  {confirmDialog.kind === 'trash'
                    ? `Move ${confirmDialog.items.length} file(s) to Google Drive Trash?`
                    : confirmDialog.kind === 'permanent_delete'
                    ? `Permanently delete ${confirmDialog.items.length} file(s) from Google Drive?`
                    : confirmDialog.kind === 'restore_trash'
                    ? `Restore "${confirmDialog.item.name}" from Trash?`
                    : confirmDialog.kind === 'rename'
                    ? `Rename file in Google Drive?`
                    : `Overwrite "${confirmDialog.fileName}" in Google Drive?`}
                </h3>
                <p className="text-xs text-slate-300 leading-relaxed">
                  {confirmDialog.kind === 'trash' && (
                    <>
                      The following item(s) will be moved to your Google Drive Trash:{' '}
                      <span className="font-semibold text-white">
                        {confirmDialog.items
                          .slice(0, 5)
                          .map((i) => `"${i.name}"`)
                          .join(', ')}
                        {confirmDialog.items.length > 5
                          ? ` and ${confirmDialog.items.length - 5} more`
                          : ''}
                      </span>
                      .
                    </>
                  )}
                  {confirmDialog.kind === 'permanent_delete' && (
                    <>
                      This permanently deletes{' '}
                      <span className="font-semibold text-white">
                        {confirmDialog.items
                          .slice(0, 5)
                          .map((i) => `"${i.name}"`)
                          .join(', ')}
                        {confirmDialog.items.length > 5
                          ? ` and ${confirmDialog.items.length - 5} more`
                          : ''}
                      </span>{' '}
                      from Google Drive. This action cannot be undone.
                    </>
                  )}
                  {confirmDialog.kind === 'restore_trash' && (
                    <>
                      "{confirmDialog.item.name}" will be restored from Google Drive Trash back into your Drive.
                    </>
                  )}
                  {confirmDialog.kind === 'rename' && (
                    <>
                      Rename <span className="font-semibold text-white">"{confirmDialog.item.name}"</span> to{' '}
                      <span className="font-semibold text-white">"{confirmDialog.nextName}"</span> in Google Drive?
                    </>
                  )}
                  {confirmDialog.kind === 'overwrite_upload' && (
                    <>
                      A file named{' '}
                      <span className="font-semibold text-white">"{confirmDialog.fileName}"</span>{' '}
                      already exists in this Google Drive folder. Continuing will replace its contents.
                    </>
                  )}
                </p>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setConfirmDialog(null)}
                className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void executeConfirmedAction()}
                className={`px-4 py-2 rounded-xl text-white text-xs font-bold cursor-pointer ${
                  confirmDialog.kind === 'permanent_delete' || confirmDialog.kind === 'trash'
                    ? 'bg-rose-600 hover:bg-rose-500'
                    : 'bg-indigo-600 hover:bg-indigo-500'
                }`}
              >
                {confirmDialog.kind === 'permanent_delete'
                  ? 'Delete Permanently'
                  : confirmDialog.kind === 'trash'
                  ? 'Move to Trash'
                  : confirmDialog.kind === 'restore_trash'
                  ? 'Restore File'
                  : confirmDialog.kind === 'rename'
                  ? 'Confirm Rename'
                  : 'Overwrite File'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
