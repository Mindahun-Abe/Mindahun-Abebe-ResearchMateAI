import React, { useState, useMemo, useRef, useEffect } from 'react';
import {
  AppraisalItem,
  AppraisalRating,
  Article,
  ModuleQaRescanRecord,
  ReviewProject,
  WorkbenchModuleId,
} from '../types';
import { defaultAppraisalTemplate } from '../data/sampleProjects';
import {
  CheckCircle2,
  Copy,
  RotateCcw,
  Sparkles,
  ClipboardCheck,
  Check,
  FileDown,
  FileText,
  FileSpreadsheet,
  Search,
  Play,
  StopCircle,
  Eye,
  ChevronLeft,
  ChevronRight,
  ShieldCheck,
  Layers,
} from 'lucide-react';
import { apiService } from '../services/apiService';
import { AutoSaveStatusInfo, ModuleWorkbenchControls } from './ModuleWorkbenchControls';

interface AppraisalWorksheetProps {
  project?: ReviewProject;
  article: Article;
  onUpdateArticle: (updated: Article) => void;
  onUpdateArticles?: (updatedArticles: Article[]) => void;
  articles: Article[];
  onSelectArticle: (articleId: string) => void;
  autoSaveStatus?: AutoSaveStatusInfo;
  onResetWorkbenchModule?: (params: {
    target: WorkbenchModuleId;
    resetArticleFields?: boolean;
    deleteArticlesMode?: 'none' | 'excluded' | 'uncertain' | 'unscreened' | 'duplicates';
  }) => Promise<any>;
  onDirectAddDataFiles?: (
    files: FileList,
    options?: { autoScreen?: boolean; rescanQuery?: string; moduleId?: WorkbenchModuleId }
  ) => Promise<{ addedCount: number }>;
  onRescanWithQueryQA?: (
    moduleId: WorkbenchModuleId,
    query: string,
    applyScreeningUpdates: boolean
  ) => Promise<{ record: ModuleQaRescanRecord; updatedCount?: number }>;
  onDeleteQaEntry?: (moduleId: WorkbenchModuleId, recordId: string) => void;
  onOpenBulkImporter?: () => void;
}

const escapeHtml = (value: string | number | undefined | null): string => {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
};

const getArticleWorksheet = (art: Article): AppraisalItem[] => {
  return art.appraisalWorksheet && art.appraisalWorksheet.length === 13
    ? art.appraisalWorksheet
    : defaultAppraisalTemplate;
};

const isArticleAppraised = (art: Article): boolean => {
  if (art.appraisalScore !== undefined) return true;
  if (art.appraisalWorksheet && art.appraisalWorksheet.some((i) => i.rating !== 'Unclear')) return true;
  return false;
};

const computeAppraisalSummary = (art: Article) => {
  const items = getArticleWorksheet(art);
  const yesCount = items.filter((i) => i.rating === 'Yes').length;
  const partialCount = items.filter((i) => i.rating === 'Partial').length;
  const noCount = items.filter((i) => i.rating === 'No').length;
  const unclearCount = items.filter((i) => i.rating === 'Unclear').length;
  const ratedCount = 13 - unclearCount;
  const scorePct = Math.round(((yesCount + partialCount * 0.5) / 13) * 100);

  let riskOfBias = art.riskOfBiasAssessment;
  if (!riskOfBias) {
    if (ratedCount === 0) riskOfBias = 'Moderate';
    else if (yesCount >= 10 || scorePct >= 77) riskOfBias = 'Low';
    else if (yesCount >= 6 || scorePct >= 50) riskOfBias = 'Moderate';
    else riskOfBias = 'High';
  }

  return {
    items,
    yesCount,
    partialCount,
    noCount,
    unclearCount,
    ratedCount,
    scorePct,
    riskOfBias,
  };
};

const upsertAiAppraisalNote = (existingNotes: string | undefined, summary: string): string => {
  const cleanSummary = summary.trim();
  const baseLines = (existingNotes || '')
    .split(/\r?\n/)
    .filter((line) => !line.trim().startsWith('AI Appraisal:'));
  return [...baseLines, `AI Appraisal: ${cleanSummary}`].filter(Boolean).join('\n');
};

const computeRiskOfBiasFromItems = (
  items: AppraisalItem[]
): 'Low' | 'Moderate' | 'High' | 'Critical' => {
  const yesCount = items.filter((i) => i.rating === 'Yes').length;
  const noCount = items.filter((i) => i.rating === 'No').length;
  if (yesCount >= 10 && noCount <= 1) return 'Low';
  if (yesCount >= 6 && noCount <= 3) return 'Moderate';
  if (noCount >= 6) return 'Critical';
  return 'High';
};

type CohortFilter = 'all' | 'included' | 'excluded' | 'uncertain' | 'unappraised';
type InspectionFilter = 'all_appraised' | 'pending_inspect' | 'inspected' | 'high_mod_risk' | 'low_risk';

export const AppraisalWorksheet: React.FC<AppraisalWorksheetProps> = ({
  project,
  article,
  onUpdateArticle,
  onUpdateArticles,
  articles,
  onSelectArticle,
  autoSaveStatus,
  onResetWorkbenchModule,
  onDirectAddDataFiles,
  onRescanWithQueryQA,
  onDeleteQaEntry,
  onOpenBulkImporter,
}) => {
  const [copied, setCopied] = useState(false);
  const [isAiAppraising, setIsAiAppraising] = useState(false);
  const [aiError, setAiError] = useState('');
  const [exportScope, setExportScope] = useState<'included' | 'all'>('included');
  const [exportStatus, setExportStatus] = useState<string>('');

  // Multi-article selection, batch AI appraisal, and manual inspection state
  const [cohortFilter, setCohortFilter] = useState<CohortFilter>('included');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [batchSubTab, setBatchSubTab] = useState<'select' | 'inspect'>('select');
  const [inspectionFilter, setInspectionFilter] = useState<InspectionFilter>('all_appraised');
  const [batchProgress, setBatchProgress] = useState<{
    running: boolean;
    done: number;
    total: number;
    aiCount: number;
    localCount: number;
    currentLabel: string;
    lastCompletedIds: string[];
  }>({
    running: false,
    done: 0,
    total: 0,
    aiCount: 0,
    localCount: 0,
    currentLabel: '',
    lastCompletedIds: [],
  });
  const [batchStatusMsg, setBatchStatusMsg] = useState('');

  const cancelBatchRef = useRef(false);
  const latestArticlesRef = useRef<Article[]>(articles);
  latestArticlesRef.current = articles;
  const worksheetSectionRef = useRef<HTMLDivElement | null>(null);

  const includedArticles = useMemo(
    () => articles.filter((a) => !a.isDuplicate && a.decision === 'include'),
    [articles]
  );

  const excludedArticles = useMemo(
    () => articles.filter((a) => !a.isDuplicate && a.decision === 'exclude'),
    [articles]
  );

  const uncertainArticles = useMemo(
    () =>
      articles.filter(
        (a) => !a.isDuplicate && (a.decision === 'uncertain' || a.decision === 'unscreened')
      ),
    [articles]
  );

  const unappraisedArticles = useMemo(
    () => articles.filter((a) => !isArticleAppraised(a)),
    [articles]
  );

  const appraisedArticles = useMemo(
    () => articles.filter((a) => isArticleAppraised(a)),
    [articles]
  );

  // Clean selection if articles list shrinks/changes project
  useEffect(() => {
    const validIds = new Set(articles.map((a) => a.id));
    setSelectedIds((prev) => {
      let changed = false;
      const next = new Set<string>();
      prev.forEach((id) => {
        if (validIds.has(id)) next.add(id);
        else changed = true;
      });
      return changed ? next : prev;
    });
  }, [articles]);

  const filteredCohortArticles = useMemo(() => {
    let base: Article[];
    if (cohortFilter === 'included') base = includedArticles;
    else if (cohortFilter === 'excluded') base = excludedArticles;
    else if (cohortFilter === 'uncertain') base = uncertainArticles;
    else if (cohortFilter === 'unappraised') base = unappraisedArticles;
    else base = articles;

    const q = searchQuery.trim().toLowerCase();
    if (!q) return base;
    return base.filter((a) => {
      const hay = `${a.title || ''} ${(a.authors || []).join(' ')} ${a.year || ''} ${a.journal || ''} ${a.doi || ''}`.toLowerCase();
      return hay.includes(q);
    });
  }, [cohortFilter, includedArticles, excludedArticles, uncertainArticles, unappraisedArticles, articles, searchQuery]);

  const inspectionCohortArticles = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return appraisedArticles.filter((a) => {
      const summary = computeAppraisalSummary(a);
      if (inspectionFilter === 'pending_inspect' && a.appraisalInspected) return false;
      if (inspectionFilter === 'inspected' && !a.appraisalInspected) return false;
      if (
        inspectionFilter === 'high_mod_risk' &&
        summary.riskOfBias !== 'High' &&
        summary.riskOfBias !== 'Moderate' &&
        summary.riskOfBias !== 'Critical'
      ) {
        return false;
      }
      if (inspectionFilter === 'low_risk' && summary.riskOfBias !== 'Low') return false;
      if (!q) return true;
      const hay = `${a.title || ''} ${(a.authors || []).join(' ')} ${a.year || ''} ${a.journal || ''}`.toLowerCase();
      return hay.includes(q);
    });
  }, [appraisedArticles, inspectionFilter, searchQuery]);

  const exportArticles = useMemo(() => {
    if (exportScope === 'included' && includedArticles.length > 0) {
      return includedArticles;
    }
    return articles;
  }, [exportScope, includedArticles, articles]);

  // Get current worksheet or initialize from template
  const worksheet: AppraisalItem[] = getArticleWorksheet(article);

  // Count rated items (anything other than 'Unclear' or rated)
  const ratedCount = worksheet.filter((item) => item.rating !== 'Unclear').length;
  const yesCount = worksheet.filter((item) => item.rating === 'Yes').length;
  const activeSummary = computeAppraisalSummary(article);

  const navigationList = inspectionCohortArticles.length > 0 ? inspectionCohortArticles : articles;
  const activeIndexInNav = navigationList.findIndex((a) => a.id === article.id);

  const handleRatingChange = (id: number, rating: AppraisalRating) => {
    const updated = worksheet.map((item) => (item.id === id ? { ...item, rating } : item));
    const newYesCount = updated.filter((i) => i.rating === 'Yes').length;

    onUpdateArticle({
      ...article,
      appraisalWorksheet: updated,
      appraisalScore: newYesCount,
      riskOfBiasAssessment: computeRiskOfBiasFromItems(updated),
      appraisedAt: new Date().toISOString(),
    });
  };

  const handleNotesChange = (id: number, notes: string) => {
    const updated = worksheet.map((item) => (item.id === id ? { ...item, notes } : item));
    onUpdateArticle({
      ...article,
      appraisalWorksheet: updated,
    });
  };

  const handleRiskOfBiasOverride = (rob: 'Low' | 'Moderate' | 'High' | 'Critical') => {
    onUpdateArticle({
      ...article,
      riskOfBiasAssessment: rob,
    });
  };

  const handleToggleInspected = (targetArt: Article, nextState?: boolean) => {
    const inspectedVal = nextState !== undefined ? nextState : !targetArt.appraisalInspected;
    onUpdateArticle({
      ...targetArt,
      appraisalInspected: inspectedVal,
      appraisedAt: targetArt.appraisedAt || new Date().toISOString(),
    });
  };

  const handleInspectArticle = (targetId: string) => {
    onSelectArticle(targetId);
    setTimeout(() => {
      worksheetSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 50);
  };

  const handleReset = () => {
    const reset = defaultAppraisalTemplate.map((item) => ({ ...item, rating: 'Unclear' as const, notes: '' }));
    onUpdateArticle({
      ...article,
      appraisalWorksheet: reset,
      appraisalScore: 0,
      riskOfBiasAssessment: undefined,
      appraisalInspected: false,
      appraisalSummary: undefined,
    });
  };

  const handleCopyNotes = () => {
    const text = `13-POINT CRITICAL APPRAISAL ASSESSMENT
==================================================
Study: "${article.title}" (${article.year})
DOI: ${article.doi || 'N/A'}
Overall Quality: ${yesCount}/13 Criteria Met (${ratedCount}/13 Rated) | Risk of Bias: ${activeSummary.riskOfBias}

${worksheet
  .map(
    (item) =>
      `[${item.id}] ${item.category} - ${item.item}: ${item.rating.toUpperCase()}
Evidence Note: ${item.notes || 'None recorded'}`
  )
  .join('\n\n')}
==================================================`;

    navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2500);
  };

  const applyAppraisalResultToArticle = (
    art: Article,
    res: {
      ratings: any[];
      overallQualitySummary: string;
      riskOfBiasAssessment?: string;
      engineUsed?: string;
    }
  ): Article => {
    const baseTemplate = getArticleWorksheet(art);
    const updated = baseTemplate.map((item) => {
      const aiItem = (res.ratings || []).find((r: any) => Number(r.id) === item.id) as any;
      if (aiItem) {
        return {
          ...item,
          rating: aiItem.rating,
          notes: aiItem.evidence || aiItem.notes || item.notes || '',
        };
      }
      return item;
    });

    const newYes = updated.filter((i) => i.rating === 'Yes').length;
    const rawRob = String(res.riskOfBiasAssessment || '').trim();
    const validRob =
      rawRob === 'Low' || rawRob === 'Moderate' || rawRob === 'High' || rawRob === 'Critical'
        ? rawRob
        : computeRiskOfBiasFromItems(updated);

    return {
      ...art,
      appraisalWorksheet: updated,
      appraisalScore: newYes,
      riskOfBiasAssessment: validRob,
      appraisalInspected: false,
      appraisalEngine: res.engineUsed || 'ai-auto',
      appraisalSummary: res.overallQualitySummary,
      appraisedAt: new Date().toISOString(),
      reviewerNotes: upsertAiAppraisalNote(art.reviewerNotes, res.overallQualitySummary),
    };
  };

  const handleAiAppraise = async () => {
    setIsAiAppraising(true);
    setAiError('');
    try {
      const res = await apiService.appraiseArticle(article, {
        title: project?.title,
        discipline: project?.discipline,
        methodologyFocus: project?.methodologyFocus,
      });
      if (res.ratings && res.ratings.length > 0) {
        onUpdateArticle(applyAppraisalResultToArticle(article, res));
      }
    } catch (err: any) {
      setAiError(err.message || 'AI Appraisal analysis failed.');
    } finally {
      setIsAiAppraising(false);
    }
  };

  const handleSelectPreset = (mode: 'included' | 'excluded' | 'all' | 'unappraised' | 'clear') => {
    if (mode === 'clear') {
      setSelectedIds(new Set());
      return;
    }
    if (mode === 'included') {
      setCohortFilter('included');
      setSelectedIds(new Set(includedArticles.map((a) => a.id)));
      return;
    }
    if (mode === 'excluded') {
      setCohortFilter('excluded');
      setSelectedIds(new Set(excludedArticles.map((a) => a.id)));
      return;
    }
    if (mode === 'unappraised') {
      setCohortFilter('unappraised');
      setSelectedIds(new Set(unappraisedArticles.map((a) => a.id)));
      return;
    }
    setCohortFilter('all');
    setSelectedIds(new Set(articles.map((a) => a.id)));
  };

  const toggleSelectOne = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const allShownSelected =
    filteredCohortArticles.length > 0 &&
    filteredCohortArticles.every((a) => selectedIds.has(a.id));

  const toggleSelectAllShown = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allShownSelected) {
        filteredCohortArticles.forEach((a) => next.delete(a.id));
      } else {
        filteredCohortArticles.forEach((a) => next.add(a.id));
      }
      return next;
    });
  };

  const handleRunBatchAiAppraisal = async (overrideTargets?: Article[]) => {
    const targetList =
      overrideTargets && overrideTargets.length > 0
        ? overrideTargets
        : articles.filter((a) => selectedIds.has(a.id));
    if (targetList.length === 0) return;

    cancelBatchRef.current = false;
    setAiError('');
    setBatchStatusMsg('');
    const completedIds: string[] = [];
    let aiTotal = 0;
    let localTotal = 0;

    setBatchProgress({
      running: true,
      done: 0,
      total: targetList.length,
      aiCount: 0,
      localCount: 0,
      currentLabel: targetList[0]?.title || '',
      lastCompletedIds: [],
    });

    const CHUNK_SIZE = 5;
    try {
      for (let i = 0; i < targetList.length; i += CHUNK_SIZE) {
        if (cancelBatchRef.current) break;
        const chunk = targetList.slice(i, i + CHUNK_SIZE);
        setBatchProgress((prev) => ({
          ...prev,
          currentLabel:
            chunk.length === 1
              ? chunk[0].title
              : `${chunk[0].title.slice(0, 55)}... (+${chunk.length - 1} more)`,
        }));

        const res = await apiService.appraiseArticlesBatch(chunk, {
          title: project?.title,
          discipline: project?.discipline,
          methodologyFocus: project?.methodologyFocus,
        });

        const byId = new Map<string, any>();
        for (const r of res.results || []) {
          if (r?.articleId) byId.set(r.articleId, r);
        }

        aiTotal += res.aiCount || 0;
        localTotal += res.localCount || 0;

        // Atomically merge chunk updates against latestArticlesRef so nothing gets lost
        const currentSnapshot = latestArticlesRef.current;
        const updatedAll = currentSnapshot.map((art) => {
          const itemRes = byId.get(art.id);
          if (!itemRes) return art;
          completedIds.push(art.id);
          return applyAppraisalResultToArticle(art, itemRes);
        });
        latestArticlesRef.current = updatedAll;

        if (onUpdateArticles) {
          onUpdateArticles(updatedAll);
        } else {
          for (const art of updatedAll) {
            if (byId.has(art.id)) {
              onUpdateArticle(art);
            }
          }
        }

        const doneCount = Math.min(targetList.length, i + chunk.length);
        setBatchProgress({
          running: !cancelBatchRef.current && doneCount < targetList.length,
          done: doneCount,
          total: targetList.length,
          aiCount: aiTotal,
          localCount: localTotal,
          currentLabel: chunk[chunk.length - 1]?.title || '',
          lastCompletedIds: [...completedIds],
        });
      }

      const stoppedEarly = cancelBatchRef.current;
      setBatchProgress((prev) => ({ ...prev, running: false }));
      setBatchStatusMsg(
        stoppedEarly
          ? `Stopped batch appraisal after ${completedIds.length} of ${targetList.length} articles (completed results saved). Inspect outputs below.`
          : `Completed AI auto-appraisal for ${completedIds.length} article(s) (${aiTotal} via Gemini AI, ${localTotal} via structured fallback). Review and manually inspect the outputs below.`
      );
      if (completedIds.length > 0) {
        setBatchSubTab('inspect');
        setInspectionFilter('all_appraised');
        onSelectArticle(completedIds[0]);
      }
    } catch (err: any) {
      setBatchProgress((prev) => ({ ...prev, running: false }));
      setAiError(err?.message || 'Batch AI appraisal encountered an error.');
    }
  };

  // Group by category
  const categories = [
    'Study design',
    'Sensor and acquisition',
    'Model validation',
    'Operational readiness',
  ] as const;

  const getFileSlug = () => {
    const base = (project?.title || 'slr-review')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40);
    return base || 'slr-review';
  };

  const triggerDownload = (content: string, filename: string, mimeType: string) => {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  // Export Complete SLR Protocol-Compliant Study Appraisal Report (.doc Word Document)
  const handleExportWordDocument = () => {
    const targetList = exportArticles;
    const scopeLabel =
      exportScope === 'included' && includedArticles.length > 0
        ? `All Included Studies (n = ${targetList.length})`
        : `Screened Library Studies (n = ${targetList.length})`;

    const totalIdentified = articles.length;
    const duplicatesCount = articles.filter((a) => a.isDuplicate).length;
    const excludedCount = articles.filter((a) => a.decision === 'exclude' && !a.isDuplicate).length;
    const uncertainCount = articles.filter((a) => a.decision === 'uncertain').length;
    const unscreenedCount = articles.filter((a) => a.decision === 'unscreened' && !a.isDuplicate).length;

    const summaries = targetList.map((art) => ({
      art,
      summary: computeAppraisalSummary(art),
    }));

    const meanYes =
      summaries.length > 0
        ? (summaries.reduce((acc, s) => acc + s.summary.yesCount, 0) / summaries.length).toFixed(1)
        : '0.0';
    const meanPct =
      summaries.length > 0
        ? Math.round(summaries.reduce((acc, s) => acc + s.summary.scorePct, 0) / summaries.length)
        : 0;
    const lowRiskCount = summaries.filter((s) => s.summary.riskOfBias === 'Low').length;
    const modRiskCount = summaries.filter((s) => s.summary.riskOfBias === 'Moderate').length;
    const highRiskCount = summaries.filter((s) => s.summary.riskOfBias === 'High' || s.summary.riskOfBias === 'Critical').length;

    const categoryRowsHtml = categories
      .map((cat) => {
        const catItemIds = defaultAppraisalTemplate.filter((t) => t.category === cat).map((t) => t.id);
        let yesTotal = 0;
        let partialTotal = 0;
        let noTotal = 0;
        let unclearTotal = 0;
        summaries.forEach(({ summary }) => {
          summary.items
            .filter((i) => catItemIds.includes(i.id))
            .forEach((i) => {
              if (i.rating === 'Yes') yesTotal++;
              else if (i.rating === 'Partial') partialTotal++;
              else if (i.rating === 'No') noTotal++;
              else unclearTotal++;
            });
        });
        const totalCells = Math.max(1, summaries.length * catItemIds.length);
        const compliancePct = Math.round(((yesTotal + partialTotal * 0.5) / totalCells) * 100);
        return `<tr>
          <td><strong>${escapeHtml(cat)}</strong> (${catItemIds.length} items)</td>
          <td>${yesTotal}</td>
          <td>${partialTotal}</td>
          <td>${noTotal}</td>
          <td>${unclearTotal}</td>
          <td><strong>${compliancePct}%</strong></td>
        </tr>`;
      })
      .join('');

    const matrixHeaderCols = Array.from({ length: 13 }, (_, idx) => `<th style="text-align:center;">Q${idx + 1}</th>`).join('');
    const matrixRowsHtml = summaries
      .map(({ art, summary }, idx) => {
        const ratingCells = summary.items
          .map((item) => {
            const shortCode = item.rating === 'Yes' ? 'Y' : item.rating === 'Partial' ? 'P' : item.rating === 'No' ? 'N' : 'U';
            const bgColor =
              item.rating === 'Yes'
                ? '#dcfce7;color:#166534'
                : item.rating === 'Partial'
                ? '#fef3c7;color:#92400e'
                : item.rating === 'No'
                ? '#fee2e2;color:#991b1b'
                : '#f1f5f9;color:#475569';
            return `<td style="text-align:center;font-weight:bold;background:${bgColor};">${shortCode}</td>`;
          })
          .join('');
        return `<tr>
          <td>[${idx + 1}]</td>
          <td><strong>${escapeHtml(art.authors?.[0] || 'Unknown')} (${art.year})</strong><br/><span style="font-size:8.5pt;color:#475569;">${escapeHtml(art.title)}</span></td>
          ${ratingCells}
          <td style="text-align:center;"><strong>${summary.yesCount}/13</strong> (${summary.scorePct}%)</td>
          <td style="text-align:center;"><strong>${escapeHtml(summary.riskOfBias)}</strong></td>
        </tr>`;
      })
      .join('');

    const detailedWorksheetsHtml = summaries
      .map(({ art, summary }, idx) => {
        const itemRows = summary.items
          .map(
            (item) => `<tr>
              <td style="width:6%;text-align:center;"><strong>${item.id}</strong></td>
              <td style="width:18%;">${escapeHtml(item.category)}</td>
              <td style="width:36%;">${escapeHtml(item.item)}</td>
              <td style="width:10%;text-align:center;"><strong>${escapeHtml(item.rating)}</strong></td>
              <td style="width:30%;">${escapeHtml(item.notes || 'No working notes recorded.')}</td>
            </tr>`
          )
          .join('');

        return `<div style="margin-top:16pt;page-break-inside:avoid;">
          <h3>Study [${idx + 1}]: ${escapeHtml(art.title)} (${art.year})</h3>
          <p>
            <strong>Authors:</strong> ${escapeHtml((art.authors || []).join(', '))}<br/>
            <strong>Venue / Journal:</strong> <em>${escapeHtml(art.journal)}</em> |
            <strong>DOI:</strong> ${escapeHtml(art.doi || 'N/A')} |
            <strong>Source Database:</strong> ${escapeHtml(art.sourceDatabase)}<br/>
            <strong>Appraisal Score:</strong> ${summary.yesCount}/13 Yes (${summary.ratedCount}/13 Rated, ${summary.scorePct}% Weighted Compliance) |
            <strong>Risk of Bias:</strong> ${escapeHtml(summary.riskOfBias)}
          </p>
          ${art.reviewerNotes ? `<p><strong>Reviewer Notes:</strong> ${escapeHtml(art.reviewerNotes)}</p>` : ''}
          <table>
            <tr>
              <th style="width:6%;text-align:center;">#</th>
              <th style="width:18%;">Domain</th>
              <th style="width:36%;">Appraisal Criterion</th>
              <th style="width:10%;text-align:center;">Rating</th>
              <th style="width:30%;">Evidence &amp; Working Notes</th>
            </tr>
            ${itemRows}
          </table>
        </div>`;
      })
      .join('');

    const referencesHtml = summaries
      .map(
        ({ art }, idx) =>
          `<p class="reference-item">[${idx + 1}] ${escapeHtml((art.authors || []).join(', '))} (${art.year}). "${escapeHtml(art.title)}". <em>${escapeHtml(art.journal)}</em>. ${art.doi ? `DOI: https://doi.org/${escapeHtml(art.doi)}` : ''}</p>`
      )
      .join('');

    const picocSectionHtml = project
      ? `<h2>2. SLR Protocol Alignment: PICOC Scoping &amp; Eligibility (Booth et al., 2016)</h2>
         <table>
           <tr><th style="width:24%;">Protocol Parameter</th><th>Specification</th></tr>
           <tr><td><strong>Review Title</strong></td><td>${escapeHtml(project.title)}</td></tr>
           <tr><td><strong>Focus / Subtitle</strong></td><td>${escapeHtml(project.subtitle)}</td></tr>
           <tr><td><strong>Methodology Focus</strong></td><td>${escapeHtml(project.methodologyFocus)}</td></tr>
           <tr><td><strong>Publication Window</strong></td><td>${escapeHtml(project.publicationYears)}</td></tr>
           <tr><td><strong>Geographic Scope</strong></td><td>${escapeHtml(project.geographicEligibility)}</td></tr>
           <tr><td><strong>Article Types</strong></td><td>${escapeHtml(project.articleTypes)}</td></tr>
           <tr><td><strong>Population (P)</strong></td><td>${escapeHtml(project.picoc?.population)}</td></tr>
           <tr><td><strong>Intervention (I)</strong></td><td>${escapeHtml(project.picoc?.intervention)}</td></tr>
           <tr><td><strong>Comparison (C)</strong></td><td>${escapeHtml(project.picoc?.comparison)}</td></tr>
           <tr><td><strong>Outcome (O)</strong></td><td>${escapeHtml(project.picoc?.outcome)}</td></tr>
           <tr><td><strong>Context (C)</strong></td><td>${escapeHtml(project.picoc?.context)}</td></tr>
           <tr><td><strong>Boolean Search Query</strong></td><td><code>${escapeHtml(project.booleanQuery)}</code></td></tr>
         </table>
         ${
           project.researchQuestions && project.researchQuestions.length > 0
             ? `<h3>Systematic Research Questions</h3>
                <table>
                  <tr><th style="width:10%;">Code</th><th style="width:50%;">Research Question</th><th style="width:40%;">Evidence to Collect</th></tr>
                  ${project.researchQuestions
                    .map(
                      (rq) =>
                        `<tr><td><strong>${escapeHtml(rq.code)}</strong></td><td>${escapeHtml(rq.question)}</td><td>${escapeHtml(rq.mainEvidenceToCollect)}</td></tr>`
                    )
                    .join('')}
                </table>`
             : ''
         }
         ${
           project.inclusionCriteria && project.inclusionCriteria.length > 0
             ? `<h3>Inclusion &amp; Exclusion Eligibility Matrix</h3>
                <table>
                  <tr><th style="width:20%;">Dimension</th><th style="width:40%;">Inclusion Rule</th><th style="width:40%;">Exclusion Rule</th></tr>
                  ${project.inclusionCriteria
                    .map(
                      (c) =>
                        `<tr><td><strong>${escapeHtml(c.dimension)}</strong></td><td>${escapeHtml(c.includeRule)}</td><td>${escapeHtml(c.excludeRule)}</td></tr>`
                    )
                    .join('')}
                </table>`
             : ''
         }`
      : '';

    const html = `<html xmlns:o='urn:schemas-microsoft-com:office:office' xmlns:w='urn:schemas-microsoft-com:office:word' xmlns='http://www.w3.org/TR/REC-html40'>
<head>
  <meta charset='utf-8'>
  <title>${escapeHtml(project?.title || 'SLR Study Quality Appraisal Report')}</title>
  <!--[if gte mso 9]>
  <xml>
    <w:WordDocument>
      <w:View>Print</w:View>
      <w:Zoom>100</w:Zoom>
      <w:DoNotOptimizeForBrowser/>
    </w:WordDocument>
  </xml>
  <![endif]-->
  <style>
    @page Section1 { size: 8.5in 11.0in; margin: 0.75in; }
    div.Section1 { page: Section1; }
    body { font-family: 'Calibri', 'Segoe UI', Arial, sans-serif; font-size: 10.5pt; line-height: 1.45; color: #0f172a; }
    h1 { font-size: 18pt; color: #1e1b4b; border-bottom: 2pt solid #4338ca; padding-bottom: 6pt; margin-bottom: 10pt; }
    h2 { font-size: 13pt; color: #1e293b; border-bottom: 1pt solid #cbd5e1; padding-bottom: 3pt; margin-top: 16pt; margin-bottom: 8pt; }
    h3 { font-size: 11pt; color: #334155; margin-top: 12pt; margin-bottom: 4pt; }
    table { border-collapse: collapse; width: 100%; margin: 8pt 0 12pt 0; font-size: 9pt; }
    th, td { border: 1pt solid #cbd5e1; padding: 5pt 6pt; text-align: left; vertical-align: top; }
    th { background-color: #f1f5f9; font-weight: bold; color: #0f172a; }
    .callout { background-color: #f0fdf4; border-left: 4pt solid #16a34a; padding: 8pt 12pt; margin: 10pt 0; }
    .reference-item { margin-bottom: 6pt; padding-left: 20pt; text-indent: -20pt; font-size: 9.5pt; }
  </style>
</head>
<body>
  <div class="Section1">
    <h1>Study Quality Appraisal &amp; Risk-of-Bias Report (PRISMA 2020 SLR Protocol)</h1>
    <p><strong>Review Title:</strong> ${escapeHtml(project?.title || 'Systematic Literature Review')}</p>
    <p><strong>Report Scope:</strong> ${escapeHtml(scopeLabel)} | <strong>Generated:</strong> ${escapeHtml(new Date().toLocaleString())}</p>

    <div class="callout">
      <strong>SLR Protocol Compliance Summary:</strong>
      Identified Records = ${totalIdentified} | Duplicates = ${duplicatesCount} | Excluded = ${excludedCount} | Uncertain = ${uncertainCount} | Unscreened = ${unscreenedCount} | <strong>Included Studies = ${includedArticles.length}</strong><br/>
      <strong>Appraised Cohort (${targetList.length} studies):</strong> Mean Score = ${meanYes}/13 Yes (${meanPct}% compliance) | Risk of Bias: Low = ${lowRiskCount}, Moderate = ${modRiskCount}, High = ${highRiskCount}
    </div>

    <h2>1. Domain-Level Quality Compliance Summary</h2>
    <table>
      <tr>
        <th>Appraisal Domain</th>
        <th>Yes</th>
        <th>Partial</th>
        <th>No</th>
        <th>Unclear</th>
        <th>Compliance %</th>
      </tr>
      ${categoryRowsHtml}
    </table>

    ${picocSectionHtml}

    <h2>3. Cross-Study 13-Point Appraisal Matrix (${escapeHtml(scopeLabel)})</h2>
    <p style="font-size:9pt;color:#475569;">Legend: <strong>Y</strong> = Yes (Criterion Met), <strong>P</strong> = Partial, <strong>N</strong> = No, <strong>U</strong> = Unclear / Pending.</p>
    <table>
      <tr>
        <th>#</th>
        <th>Study &amp; Year</th>
        ${matrixHeaderCols}
        <th>Score</th>
        <th>Risk of Bias</th>
      </tr>
      ${matrixRowsHtml}
    </table>

    <h2>4. Individual Study Appraisal Worksheets &amp; Page Evidence</h2>
    ${detailedWorksheetsHtml}

    <h2>5. Included Studies Reference List</h2>
    ${referencesHtml}
  </div>
</body>
</html>`;

    const filename = `${getFileSlug()}-study-appraisal-slr-report.doc`;
    triggerDownload(html, filename, 'application/msword');
    setExportStatus(`Exported Word report "${filename}" covering ${targetList.length} article(s).`);
    setTimeout(() => setExportStatus(''), 5000);
  };

  const handleExportMarkdownReport = () => {
    const targetList = exportArticles;
    let md = `# Study Quality Appraisal & Risk-of-Bias Report (PRISMA 2020 SLR Protocol)\n\n`;
    md += `**Review Title:** ${project?.title || 'Systematic Literature Review'}\n`;
    md += `**Scope:** ${exportScope === 'included' && includedArticles.length > 0 ? `All Included Studies (n = ${targetList.length})` : `Library Studies (n = ${targetList.length})`}\n`;
    md += `**Generated:** ${new Date().toISOString()}\n\n`;

    if (project) {
      md += `## SLR Protocol Summary (Booth et al., 2016 PICOC)\n\n`;
      md += `- **Discipline:** ${project.discipline} | **Years:** ${project.publicationYears} | **Geography:** ${project.geographicEligibility}\n`;
      md += `- **Population (P):** ${project.picoc?.population}\n`;
      md += `- **Intervention (I):** ${project.picoc?.intervention}\n`;
      md += `- **Comparison (C):** ${project.picoc?.comparison}\n`;
      md += `- **Outcome (O):** ${project.picoc?.outcome}\n`;
      md += `- **Context (C):** ${project.picoc?.context}\n`;
      md += `- **Boolean Query:** \`${project.booleanQuery}\`\n\n`;
    }

    md += `## Cross-Study Appraisal Matrix\n\n`;
    md += `| # | Study (Year) | ${Array.from({ length: 13 }, (_, i) => `Q${i + 1}`).join(' | ')} | Score | Risk of Bias |\n`;
    md += `| :--- | :--- | ${Array.from({ length: 13 }, () => ':---:').join(' | ')} | :---: | :---: |\n`;
    targetList.forEach((art, idx) => {
      const s = computeAppraisalSummary(art);
      const qCols = s.items.map((i) => i.rating[0]).join(' | ');
      md += `| [${idx + 1}] | ${art.authors?.[0] || 'Unknown'} (${art.year}) — ${art.title} | ${qCols} | ${s.yesCount}/13 (${s.scorePct}%) | ${s.riskOfBias} |\n`;
    });

    md += `\n## Detailed Study Worksheets\n\n`;
    targetList.forEach((art, idx) => {
      const s = computeAppraisalSummary(art);
      md += `### [${idx + 1}] ${art.title} (${art.year})\n`;
      md += `- **Authors:** ${(art.authors || []).join(', ')} | **Journal:** *${art.journal}* | **DOI:** ${art.doi || 'N/A'}\n`;
      md += `- **Score:** ${s.yesCount}/13 Yes (${s.scorePct}%) | **Risk of Bias:** ${s.riskOfBias}\n\n`;
      s.items.forEach((item) => {
        md += `- **[Q${item.id} · ${item.category}]** ${item.item}: **${item.rating}**${item.notes ? ` — *${item.notes}*` : ''}\n`;
      });
      md += `\n`;
    });

    const filename = `${getFileSlug()}-study-appraisal-slr-report.md`;
    triggerDownload(md, filename, 'text/markdown;charset=utf-8');
    setExportStatus(`Exported Markdown report "${filename}" covering ${targetList.length} article(s).`);
    setTimeout(() => setExportStatus(''), 5000);
  };

  const handleExportCsvMatrix = () => {
    const targetList = exportArticles;
    const headers = [
      'Study_No',
      'Article_ID',
      'Title',
      'Authors',
      'Year',
      'Journal',
      'DOI',
      'Decision',
      'Yes_Score_Out_Of_13',
      'Compliance_Percent',
      'Risk_Of_Bias',
      ...defaultAppraisalTemplate.map((t) => `Q${t.id}_${t.category.replace(/\s+/g, '_')}`),
      ...defaultAppraisalTemplate.map((t) => `Q${t.id}_Notes`),
    ];

    const esc = (val: string | number) => `"${String(val ?? '').replace(/"/g, '""')}"`;
    const rows = targetList.map((art, idx) => {
      const s = computeAppraisalSummary(art);
      return [
        idx + 1,
        esc(art.id),
        esc(art.title),
        esc((art.authors || []).join('; ')),
        art.year,
        esc(art.journal),
        esc(art.doi || ''),
        esc(art.decision),
        s.yesCount,
        `${s.scorePct}%`,
        esc(s.riskOfBias),
        ...s.items.map((i) => esc(i.rating)),
        ...s.items.map((i) => esc(i.notes || '')),
      ].join(',');
    });

    const csv = [headers.join(','), ...rows].join('\n');
    const filename = `${getFileSlug()}-study-appraisal-matrix.csv`;
    triggerDownload(csv, filename, 'text/csv;charset=utf-8');
    setExportStatus(`Exported CSV appraisal matrix "${filename}" covering ${targetList.length} article(s).`);
    setTimeout(() => setExportStatus(''), 5000);
  };

  return (
    <div className="space-y-6">
      {project && (
        <ModuleWorkbenchControls
          project={project}
          moduleId="appraisal"
          moduleLabel="Quality Appraisal & Risk-of-Bias"
          autoSaveStatus={autoSaveStatus}
          resetFieldsLabel="Reset All 13-Pt Appraisals"
          deleteModes={['excluded', 'uncertain']}
          onResetModule={onResetWorkbenchModule}
          onAddDataFiles={onDirectAddDataFiles}
          onOpenBulkImporter={onOpenBulkImporter}
          onRescanQueryQA={onRescanWithQueryQA}
          onDeleteQaEntry={onDeleteQaEntry}
        />
      )}
      {project?.workbenchState?.protocolBuilder?.activeProtocol?.appraisalPlan &&
        project.workbenchState.protocolBuilder.activeProtocol.appraisalPlan.length > 0 && (() => {
          const activeProto = project.workbenchState!.protocolBuilder!.activeProtocol!;
          return (
            <div className="bg-indigo-950/35 border border-indigo-500/30 rounded-xl px-4 py-3 text-xs space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="px-2 py-0.5 rounded bg-indigo-500/20 text-indigo-300 font-bold text-[10px] whitespace-nowrap shrink-0">
                    Active Protocol v{activeProto.versionNumber}
                  </span>
                  <span className="text-slate-200 font-semibold">
                    Design-Specific Quality Appraisal Plan ({activeProto.appraisalPlan.length} study design profiles)
                  </span>
                </div>
                <span className="text-[11px] text-slate-400">
                  Conduct: {activeProto.reviewMethodRecommendation.methodologicalGuidance}
                </span>
              </div>
              <div className="flex flex-wrap gap-2">
                {activeProto.appraisalPlan.slice(0, 4).map((plan) => (
                  <div
                    key={plan.id}
                    className="px-2.5 py-1 rounded-lg bg-slate-900/90 border border-slate-800 text-[11px] text-slate-300"
                  >
                    <span className="font-semibold text-teal-300">{plan.studyDesign}:</span>{' '}
                    <span>{plan.recommendedInstrument}</span>
                  </div>
                ))}
              </div>
            </div>
          );
        })()}
      {/* Top Header Card */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6 shadow-sm">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-slate-800">
          <div>
            <div className="flex items-center gap-2">
              <ClipboardCheck className="w-5 h-5 text-indigo-400" />
              <h2 className="text-base sm:text-lg font-bold text-white">Study Appraisal Worksheet</h2>
              <span className="px-2.5 py-0.5 rounded-full text-xs font-mono bg-indigo-500/20 text-indigo-300 font-bold">
                {ratedCount}/13 rated
              </span>
            </div>
            <p className="text-xs text-slate-400 mt-1 max-w-2xl">
              Predefined critical-appraisal checklist tailored to remote-sensing, geospatial, and empirical machine learning experiments. Ratings are for working notes and risk-of-bias synthesis.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={handleAiAppraise}
              disabled={isAiAppraising}
              className="px-3.5 py-1.5 text-xs font-semibold bg-gradient-to-r from-teal-500 to-emerald-600 hover:from-teal-600 hover:to-emerald-700 text-white rounded-lg disabled:opacity-50 transition inline-flex items-center gap-1.5 cursor-pointer shadow-sm"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>{isAiAppraising ? 'Appraising with AI...' : 'AI Auto-Appraisal'}</span>
            </button>

            <button
              onClick={handleCopyNotes}
              className="px-3 py-1.5 text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-lg border border-slate-700 transition inline-flex items-center gap-1.5 cursor-pointer"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copied ? 'Copied Notes!' : 'Copy Appraisal Notes'}</span>
            </button>

            <button
              onClick={handleReset}
              className="px-3 py-1.5 text-xs font-medium bg-slate-800 hover:bg-rose-950 text-slate-400 hover:text-rose-300 rounded-lg border border-slate-700 transition inline-flex items-center gap-1 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Reset Ratings</span>
            </button>
          </div>
        </div>

        {/* Export SLR Protocol Appraisal Report Bar (All Included Articles) */}
        <div className="mt-4 p-3.5 rounded-xl bg-indigo-950/25 border border-indigo-800/50 flex flex-col lg:flex-row lg:items-center justify-between gap-3 text-xs">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-bold text-white">SLR Protocol Appraisal Report Export</span>
              <span className="px-2 py-0.5 rounded-md bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 font-mono text-[10px]">
                {includedArticles.length} Included / {articles.length} Total Articles
              </span>
            </div>
            <p className="text-[11px] text-slate-400">
              Exports a complete PRISMA 2020 &amp; PICOC protocol-compliant quality appraisal report (domain summary, 13-point matrix, risk-of-bias scores, evidence notes &amp; references) across all selected articles.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <select
              value={exportScope}
              onChange={(e) => setExportScope(e.target.value as 'included' | 'all')}
              className="bg-slate-950 border border-slate-700 text-slate-200 rounded-lg px-2.5 py-1.5 text-xs font-medium focus:outline-none cursor-pointer"
              title="Choose which articles to include in the exported appraisal report"
            >
              <option value="included">
                {includedArticles.length > 0
                  ? `All Included Articles (${includedArticles.length})`
                  : `All Library Articles (0 Included yet, ${articles.length} total)`}
              </option>
              <option value="all">All Library Articles ({articles.length})</option>
            </select>

            <button
              type="button"
              disabled={exportArticles.length === 0}
              onClick={handleExportWordDocument}
              className="px-3.5 py-1.5 text-xs font-bold bg-gradient-to-r from-indigo-600 to-teal-600 hover:from-indigo-500 hover:to-teal-500 disabled:opacity-40 text-white rounded-lg transition inline-flex items-center gap-1.5 cursor-pointer shadow-sm"
              title="Download Word-compatible SLR Study Quality Appraisal Report (.doc)"
            >
              <FileDown className="w-3.5 h-3.5" />
              <span>Export Report Document (.doc)</span>
            </button>

            <button
              type="button"
              disabled={exportArticles.length === 0}
              onClick={handleExportMarkdownReport}
              className="px-2.5 py-1.5 text-xs font-semibold bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-200 border border-slate-700 rounded-lg transition inline-flex items-center gap-1.5 cursor-pointer"
              title="Download Markdown Appraisal Report (.md)"
            >
              <FileText className="w-3.5 h-3.5 text-indigo-400" />
              <span>.MD</span>
            </button>

            <button
              type="button"
              disabled={exportArticles.length === 0}
              onClick={handleExportCsvMatrix}
              className="px-2.5 py-1.5 text-xs font-semibold bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-200 border border-slate-700 rounded-lg transition inline-flex items-center gap-1.5 cursor-pointer"
              title="Download 13-Point Appraisal Matrix (.csv)"
            >
              <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-400" />
              <span>.CSV</span>
            </button>
          </div>
        </div>

        {exportStatus && (
          <div className="mt-3 px-3 py-2 rounded-lg bg-emerald-950/50 border border-emerald-700/60 text-emerald-200 text-xs flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            <span>{exportStatus}</span>
          </div>
        )}

        {/* Multi-Article Batch Selection, AI Auto-Appraisal & Output Inspection Hub */}
        <div className="mt-4 bg-slate-950 border border-slate-800 rounded-xl p-4 space-y-4">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 border-b border-slate-800 pb-3">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <Layers className="w-4 h-4 text-teal-400" />
                <h3 className="text-xs sm:text-sm font-bold text-white">
                  Batch Article Selection, AI Auto-Appraisal &amp; Output Inspection
                </h3>
                <span className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 font-mono text-[10px]">
                  {appraisedArticles.length}/{articles.length} Appraised
                </span>
                <span className="px-2 py-0.5 rounded bg-indigo-500/15 text-indigo-300 font-mono text-[10px]">
                  {appraisedArticles.filter((a) => a.appraisalInspected).length} Manually Inspected
                </span>
              </div>
              <p className="text-[11px] text-slate-400 mt-0.5">
                Step 1: Select multiple articles (Included, Excluded, Unappraised, or All Library) · Step 2: Run AI Auto-Appraisal · Step 3: Manually inspect and refine outputs below.
              </p>
            </div>

            <div className="flex items-center gap-1.5 bg-slate-900 p-1 rounded-lg border border-slate-800 self-start">
              <button
                type="button"
                onClick={() => setBatchSubTab('select')}
                className={`px-3 py-1.5 rounded-md text-xs font-semibold transition cursor-pointer ${
                  batchSubTab === 'select'
                    ? 'bg-indigo-600 text-white shadow-sm'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                1–2. Select &amp; Batch Appraise ({selectedIds.size})
              </button>
              <button
                type="button"
                onClick={() => setBatchSubTab('inspect')}
                className={`px-3 py-1.5 rounded-md text-xs font-semibold transition cursor-pointer inline-flex items-center gap-1.5 ${
                  batchSubTab === 'inspect'
                    ? 'bg-teal-600 text-white shadow-sm'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                <Eye className="w-3.5 h-3.5" />
                <span>3. Inspect Outputs ({appraisedArticles.length})</span>
              </button>
            </div>
          </div>

          {/* Live Batch Progress & Status */}
          {batchProgress.running && (
            <div className="p-3 rounded-xl bg-teal-950/40 border border-teal-700/50 space-y-2 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-teal-200 font-semibold">
                  <Sparkles className="w-4 h-4 text-teal-400 animate-pulse" />
                  <span>
                    AI Auto-Appraising {batchProgress.done} of {batchProgress.total} studies...
                  </span>
                </div>
                <div className="flex items-center gap-3">
                  <span className="font-mono text-[11px] text-teal-300">
                    {Math.round((batchProgress.done / Math.max(1, batchProgress.total)) * 100)}%
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      cancelBatchRef.current = true;
                    }}
                    className="px-2.5 py-1 rounded-md bg-rose-900/70 hover:bg-rose-800 text-rose-100 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                  >
                    <StopCircle className="w-3.5 h-3.5" />
                    <span>Stop</span>
                  </button>
                </div>
              </div>
              <div className="w-full h-2 bg-slate-900 rounded-full overflow-hidden">
                <div
                  className="bg-gradient-to-r from-teal-500 to-emerald-400 h-full transition-all duration-300"
                  style={{
                    width: `${Math.round((batchProgress.done / Math.max(1, batchProgress.total)) * 100)}%`,
                  }}
                />
              </div>
              <p className="text-[11px] text-slate-400 truncate">
                Processing: {batchProgress.currentLabel}
              </p>
            </div>
          )}

          {batchStatusMsg && !batchProgress.running && (
            <div className="px-3 py-2 rounded-lg bg-emerald-950/45 border border-emerald-700/60 text-emerald-200 text-xs flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                <span>{batchStatusMsg}</span>
              </div>
              <button
                type="button"
                onClick={() => setBatchStatusMsg('')}
                className="text-[11px] text-emerald-300 hover:text-white cursor-pointer"
              >
                Dismiss
              </button>
            </div>
          )}

          {batchSubTab === 'select' ? (
            <div className="space-y-3">
              {/* Cohort Filter Tabs & Quick Multi-Select Presets */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                  {(
                    [
                      { key: 'included', label: `Included (${includedArticles.length})` },
                      { key: 'excluded', label: `Excluded (${excludedArticles.length})` },
                      { key: 'uncertain', label: `Uncertain / Unscreened (${uncertainArticles.length})` },
                      { key: 'unappraised', label: `Unappraised (${unappraisedArticles.length})` },
                      { key: 'all', label: `All Library (${articles.length})` },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.key}
                      type="button"
                      onClick={() => setCohortFilter(tab.key)}
                      className={`px-2.5 py-1 rounded-lg font-semibold border transition cursor-pointer ${
                        cohortFilter === tab.key
                          ? 'bg-indigo-600/25 border-indigo-500 text-indigo-200'
                          : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>

                <div className="relative min-w-[210px] flex-1 max-w-xs">
                  <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Filter title, author, year..."
                    className="w-full bg-slate-900 border border-slate-800 rounded-lg pl-8 pr-3 py-1 text-xs text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-indigo-500"
                  />
                </div>
              </div>

              {/* Bulk Preset Selection & Run Bar */}
              <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-900/70 p-2.5 rounded-lg border border-slate-800/80 text-[11px]">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-slate-400 font-medium mr-1">Quick Select:</span>
                  <button
                    type="button"
                    disabled={includedArticles.length === 0 || batchProgress.running}
                    onClick={() => handleSelectPreset('included')}
                    className="px-2 py-1 rounded bg-emerald-950/60 hover:bg-emerald-900/70 border border-emerald-700/50 text-emerald-300 font-semibold disabled:opacity-40 cursor-pointer"
                  >
                    + Included ({includedArticles.length})
                  </button>
                  <button
                    type="button"
                    disabled={excludedArticles.length === 0 || batchProgress.running}
                    onClick={() => handleSelectPreset('excluded')}
                    className="px-2 py-1 rounded bg-rose-950/50 hover:bg-rose-900/60 border border-rose-700/50 text-rose-300 font-semibold disabled:opacity-40 cursor-pointer"
                  >
                    + Excluded ({excludedArticles.length})
                  </button>
                  <button
                    type="button"
                    disabled={articles.length === 0 || batchProgress.running}
                    onClick={() => handleSelectPreset('all')}
                    className="px-2 py-1 rounded bg-indigo-950/60 hover:bg-indigo-900/70 border border-indigo-700/50 text-indigo-300 font-semibold disabled:opacity-40 cursor-pointer"
                  >
                    + All Library ({articles.length})
                  </button>
                  <button
                    type="button"
                    disabled={unappraisedArticles.length === 0 || batchProgress.running}
                    onClick={() => handleSelectPreset('unappraised')}
                    className="px-2 py-1 rounded bg-amber-950/50 hover:bg-amber-900/60 border border-amber-700/50 text-amber-300 font-semibold disabled:opacity-40 cursor-pointer"
                  >
                    + Unappraised ({unappraisedArticles.length})
                  </button>
                  {selectedIds.size > 0 && (
                    <button
                      type="button"
                      disabled={batchProgress.running}
                      onClick={() => handleSelectPreset('clear')}
                      className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
                    >
                      Clear ({selectedIds.size})
                    </button>
                  )}
                </div>

                <button
                  type="button"
                  disabled={selectedIds.size === 0 || batchProgress.running}
                  onClick={() => handleRunBatchAiAppraisal()}
                  className="px-3.5 py-1.5 rounded-lg bg-gradient-to-r from-teal-500 to-emerald-600 hover:from-teal-600 hover:to-emerald-700 disabled:opacity-40 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer shadow-sm"
                >
                  <Play className="w-3.5 h-3.5" />
                  <span>
                    {batchProgress.running
                      ? `Running (${batchProgress.done}/${batchProgress.total})...`
                      : `Run AI Auto-Appraisal (${selectedIds.size} Selected)`}
                  </span>
                </button>
              </div>

              {/* Multi-Select Checklist Table */}
              <div className="border border-slate-800 rounded-lg overflow-hidden">
                <div className="max-h-64 overflow-y-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead className="bg-slate-900 sticky top-0 z-10 border-b border-slate-800 text-[11px] text-slate-400">
                      <tr>
                        <th className="py-2 px-3 w-9">
                          <input
                            type="checkbox"
                            checked={allShownSelected}
                            onChange={toggleSelectAllShown}
                            disabled={filteredCohortArticles.length === 0 || batchProgress.running}
                            aria-label="Select all filtered articles"
                            className="rounded border-slate-600 bg-slate-950 text-teal-500 focus:ring-0 cursor-pointer"
                          />
                        </th>
                        <th className="py-2 px-2">Study</th>
                        <th className="py-2 px-2 w-28">Screening</th>
                        <th className="py-2 px-2 w-40">Appraisal Status</th>
                        <th className="py-2 px-3 w-24 text-right">Worksheet</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/70">
                      {filteredCohortArticles.length === 0 ? (
                        <tr>
                          <td colSpan={5} className="py-6 text-center text-slate-500 text-xs">
                            No articles match this cohort filter.
                          </td>
                        </tr>
                      ) : (
                        filteredCohortArticles.map((art) => {
                          const appraised = isArticleAppraised(art);
                          const sum = computeAppraisalSummary(art);
                          const isChecked = selectedIds.has(art.id);
                          const isCurrent = art.id === article.id;
                          return (
                            <tr
                              key={art.id}
                              className={`transition ${
                                isCurrent
                                  ? 'bg-indigo-950/35'
                                  : isChecked
                                  ? 'bg-teal-950/20'
                                  : 'hover:bg-slate-900/60'
                              }`}
                            >
                              <td className="py-2 px-3 align-top">
                                <input
                                  type="checkbox"
                                  checked={isChecked}
                                  disabled={batchProgress.running}
                                  onChange={() => toggleSelectOne(art.id)}
                                  aria-label={`Select ${art.title}`}
                                  className="rounded border-slate-600 bg-slate-950 text-teal-500 focus:ring-0 cursor-pointer mt-0.5"
                                />
                              </td>
                              <td className="py-2 px-2">
                                <div className="font-semibold text-slate-100 line-clamp-1">
                                  {art.title}
                                </div>
                                <div className="text-[11px] text-slate-400">
                                  {(art.authors || []).slice(0, 2).join(', ') || 'Unknown'} ({art.year || 'n.d.'}) ·{' '}
                                  <span className="text-slate-500">{art.journal || art.sourceDatabase}</span>
                                </div>
                              </td>
                              <td className="py-2 px-2">
                                <span
                                  className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                                    art.decision === 'include'
                                      ? 'bg-emerald-500/20 text-emerald-300'
                                      : art.decision === 'exclude'
                                      ? 'bg-rose-500/20 text-rose-300'
                                      : art.decision === 'uncertain'
                                      ? 'bg-amber-500/20 text-amber-300'
                                      : 'bg-slate-800 text-slate-400'
                                  }`}
                                >
                                  {art.decision}
                                </span>
                              </td>
                              <td className="py-2 px-2">
                                {appraised ? (
                                  <div className="flex flex-wrap items-center gap-1">
                                    <span className="px-1.5 py-0.5 rounded bg-teal-500/20 text-teal-300 font-mono text-[10px] font-bold">
                                      {sum.yesCount}/13 ({sum.scorePct}%)
                                    </span>
                                    <span
                                      className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                                        sum.riskOfBias === 'Low'
                                          ? 'bg-emerald-500/15 text-emerald-300'
                                          : sum.riskOfBias === 'Moderate'
                                          ? 'bg-amber-500/15 text-amber-300'
                                          : 'bg-rose-500/15 text-rose-300'
                                      }`}
                                    >
                                      {sum.riskOfBias} RoB
                                    </span>
                                    {art.appraisalInspected && (
                                      <span className="text-[10px] text-indigo-300 font-semibold">
                                        ✓ Inspected
                                      </span>
                                    )}
                                  </div>
                                ) : (
                                  <span className="text-[11px] text-slate-500">Not appraised</span>
                                )}
                              </td>
                              <td className="py-2 px-3 text-right">
                                <button
                                  type="button"
                                  onClick={() => handleInspectArticle(art.id)}
                                  className="px-2 py-1 rounded bg-slate-800 hover:bg-indigo-600 text-slate-200 hover:text-white text-[11px] font-semibold transition cursor-pointer"
                                >
                                  {isCurrent ? 'Active' : 'Open'}
                                </button>
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          ) : (
            /* Step 3: Manual Output Inspection Queue */
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                  {(
                    [
                      { key: 'all_appraised', label: `All Appraised (${appraisedArticles.length})` },
                      {
                        key: 'pending_inspect',
                        label: `Needs Manual Check (${appraisedArticles.filter((a) => !a.appraisalInspected).length})`,
                      },
                      {
                        key: 'inspected',
                        label: `Manually Inspected (${appraisedArticles.filter((a) => a.appraisalInspected).length})`,
                      },
                      {
                        key: 'high_mod_risk',
                        label: `Moderate / High RoB (${
                          appraisedArticles.filter((a) => {
                            const r = computeAppraisalSummary(a).riskOfBias;
                            return r === 'Moderate' || r === 'High' || r === 'Critical';
                          }).length
                        })`,
                      },
                      {
                        key: 'low_risk',
                        label: `Low RoB (${
                          appraisedArticles.filter((a) => computeAppraisalSummary(a).riskOfBias === 'Low').length
                        })`,
                      },
                    ] as const
                  ).map((f) => (
                    <button
                      key={f.key}
                      type="button"
                      onClick={() => setInspectionFilter(f.key)}
                      className={`px-2.5 py-1 rounded-lg font-semibold border transition cursor-pointer ${
                        inspectionFilter === f.key
                          ? 'bg-teal-600/25 border-teal-500 text-teal-200'
                          : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>

                <div className="relative min-w-[200px] flex-1 max-w-xs">
                  <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search appraised outputs..."
                    className="w-full bg-slate-900 border border-slate-800 rounded-lg pl-8 pr-3 py-1 text-xs text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-teal-500"
                  />
                </div>
              </div>

              <div className="border border-slate-800 rounded-lg overflow-hidden">
                <div className="max-h-72 overflow-y-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead className="bg-slate-900 sticky top-0 z-10 border-b border-slate-800 text-[11px] text-slate-400">
                      <tr>
                        <th className="py-2 px-3">Study &amp; AI Summary</th>
                        <th className="py-2 px-2 w-48">13-Point Profile (Q1–Q13)</th>
                        <th className="py-2 px-2 w-24">Score / RoB</th>
                        <th className="py-2 px-3 w-44 text-right">Manual Inspection</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/70">
                      {inspectionCohortArticles.length === 0 ? (
                        <tr>
                          <td colSpan={4} className="py-6 text-center text-slate-500 text-xs">
                            No appraised articles in this inspection filter yet. Select articles and run AI Auto-Appraisal first.
                          </td>
                        </tr>
                      ) : (
                        inspectionCohortArticles.map((art) => {
                          const sum = computeAppraisalSummary(art);
                          const isCurrent = art.id === article.id;
                          return (
                            <tr
                              key={art.id}
                              className={`transition ${
                                isCurrent ? 'bg-indigo-950/35' : 'hover:bg-slate-900/60'
                              }`}
                            >
                              <td className="py-2.5 px-3">
                                <div className="flex items-center gap-1.5">
                                  <span
                                    className={`px-1.5 py-0.5 rounded text-[9px] font-bold uppercase ${
                                      art.decision === 'include'
                                        ? 'bg-emerald-500/20 text-emerald-300'
                                        : art.decision === 'exclude'
                                        ? 'bg-rose-500/20 text-rose-300'
                                        : 'bg-amber-500/20 text-amber-300'
                                    }`}
                                  >
                                    {art.decision}
                                  </span>
                                  <span className="font-semibold text-slate-100 line-clamp-1">
                                    {art.title} ({art.year || 'n.d.'})
                                  </span>
                                </div>
                                {art.appraisalSummary && (
                                  <p className="text-[11px] text-slate-400 mt-0.5 line-clamp-2">
                                    {art.appraisalSummary}
                                  </p>
                                )}
                              </td>
                              <td className="py-2.5 px-2">
                                <div className="flex flex-wrap gap-0.5">
                                  {sum.items.map((item) => (
                                    <span
                                      key={item.id}
                                      title={`Q${item.id}: ${item.item} — ${item.rating}`}
                                      className={`w-4 h-4 rounded text-[9px] font-bold flex items-center justify-center ${
                                        item.rating === 'Yes'
                                          ? 'bg-emerald-600/80 text-white'
                                          : item.rating === 'Partial'
                                          ? 'bg-amber-600/80 text-white'
                                          : item.rating === 'No'
                                          ? 'bg-rose-600/80 text-white'
                                          : 'bg-slate-800 text-slate-400'
                                      }`}
                                    >
                                      {item.rating[0]}
                                    </span>
                                  ))}
                                </div>
                              </td>
                              <td className="py-2.5 px-2">
                                <div className="font-mono font-bold text-white text-[11px]">
                                  {sum.yesCount}/13 ({sum.scorePct}%)
                                </div>
                                <span
                                  className={`inline-block mt-0.5 px-1.5 py-0.5 rounded text-[10px] font-bold ${
                                    sum.riskOfBias === 'Low'
                                      ? 'bg-emerald-500/20 text-emerald-300'
                                      : sum.riskOfBias === 'Moderate'
                                      ? 'bg-amber-500/20 text-amber-300'
                                      : 'bg-rose-500/20 text-rose-300'
                                  }`}
                                >
                                  {sum.riskOfBias} RoB
                                </span>
                              </td>
                              <td className="py-2.5 px-3 text-right">
                                <div className="inline-flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => handleToggleInspected(art)}
                                    className={`px-2 py-1 rounded text-[11px] font-semibold border transition cursor-pointer inline-flex items-center gap-1 ${
                                      art.appraisalInspected
                                        ? 'bg-emerald-600/20 border-emerald-500/50 text-emerald-300'
                                        : 'bg-slate-900 border-slate-700 text-slate-300 hover:border-emerald-500/50'
                                    }`}
                                    title="Toggle manual inspection verification"
                                  >
                                    <ShieldCheck className="w-3 h-3" />
                                    <span>{art.appraisalInspected ? 'Inspected' : 'Verify'}</span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleInspectArticle(art.id)}
                                    className="px-2.5 py-1 rounded bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-semibold transition cursor-pointer"
                                  >
                                    {isCurrent ? 'Inspecting' : 'Inspect / Edit'}
                                  </button>
                                </div>
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Article Selector & Manual Inspection Stepper Bar */}
        <div
          ref={worksheetSectionRef}
          className="mt-4 flex flex-col gap-3 text-xs bg-slate-950 p-3.5 rounded-xl border border-slate-800"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 flex-1 min-w-[280px]">
              <span className="text-slate-400 font-medium whitespace-nowrap">Currently Appraising:</span>
              <select
                value={article.id}
                onChange={(e) => onSelectArticle(e.target.value)}
                className="bg-slate-900 border border-slate-700 text-white rounded-lg px-2.5 py-1.5 text-xs font-semibold flex-1 focus:outline-none"
              >
                {articles.map((art) => (
                  <option key={art.id} value={art.id}>
                    {art.title.slice(0, 75)}... ({art.year}) - [{art.decision.toUpperCase()}]
                    {isArticleAppraised(art) ? ` · ${computeAppraisalSummary(art).yesCount}/13` : ''}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={activeIndexInNav <= 0}
                onClick={() => {
                  if (activeIndexInNav > 0) onSelectArticle(navigationList[activeIndexInNav - 1].id);
                }}
                className="px-2 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-300 disabled:opacity-40 inline-flex items-center gap-1 cursor-pointer"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
                <span>Prev</span>
              </button>
              <span className="text-[11px] font-mono text-slate-400">
                {activeIndexInNav >= 0 ? `${activeIndexInNav + 1}/${navigationList.length}` : `1/${articles.length}`}
              </span>
              <button
                type="button"
                disabled={activeIndexInNav < 0 || activeIndexInNav >= navigationList.length - 1}
                onClick={() => {
                  if (activeIndexInNav >= 0 && activeIndexInNav < navigationList.length - 1) {
                    onSelectArticle(navigationList[activeIndexInNav + 1].id);
                  }
                }}
                className="px-2 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-300 disabled:opacity-40 inline-flex items-center gap-1 cursor-pointer"
              >
                <span>Next</span>
                <ChevronRight className="w-3.5 h-3.5" />
              </button>

              <button
                type="button"
                onClick={() => handleToggleInspected(article)}
                className={`px-2.5 py-1 rounded-lg font-semibold border transition inline-flex items-center gap-1.5 cursor-pointer ${
                  article.appraisalInspected
                    ? 'bg-emerald-600/20 border-emerald-500 text-emerald-300'
                    : 'bg-slate-900 border-slate-700 text-slate-300 hover:border-emerald-500/60 hover:text-emerald-200'
                }`}
              >
                <ShieldCheck className="w-3.5 h-3.5" />
                <span>{article.appraisalInspected ? 'Manually Inspected ✓' : 'Mark Inspected'}</span>
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-800/80">
            <div className="flex flex-wrap items-center gap-3">
              <span className="text-slate-400">
                Positive Compliance:{' '}
                <strong className="text-emerald-400">
                  {yesCount}/13 Yes ({activeSummary.scorePct}%)
                </strong>
              </span>
              <div className="w-28 bg-slate-800 h-2 rounded-full overflow-hidden">
                <div
                  className="bg-emerald-500 h-full transition-all duration-300"
                  style={{ width: `${(ratedCount / 13) * 100}%` }}
                />
              </div>
              {article.appraisalEngine && (
                <span className="px-2 py-0.5 rounded bg-slate-900 border border-slate-800 text-[10px] text-slate-400 font-mono">
                  Engine: {article.appraisalEngine}
                </span>
              )}
            </div>

            <div className="flex items-center gap-1.5">
              <span className="text-slate-400 text-[11px]">Risk of Bias:</span>
              {(['Low', 'Moderate', 'High', 'Critical'] as const).map((tier) => (
                <button
                  key={tier}
                  type="button"
                  onClick={() => handleRiskOfBiasOverride(tier)}
                  className={`px-2 py-0.5 rounded text-[11px] font-bold border transition cursor-pointer ${
                    activeSummary.riskOfBias === tier
                      ? tier === 'Low'
                        ? 'bg-emerald-600 text-white border-emerald-400'
                        : tier === 'Moderate'
                        ? 'bg-amber-600 text-white border-amber-400'
                        : 'bg-rose-600 text-white border-rose-400'
                      : 'bg-slate-900 text-slate-400 border-slate-800 hover:text-slate-200'
                  }`}
                >
                  {tier}
                </button>
              ))}
            </div>
          </div>

          {article.appraisalSummary && (
            <div className="text-[11px] text-slate-300 bg-slate-900/80 border border-slate-800 rounded-lg px-3 py-2">
              <strong className="text-teal-300">AI Appraisal Summary:</strong> {article.appraisalSummary}
            </div>
          )}
        </div>

        {aiError && (
          <div className="mt-3 text-xs text-rose-300 bg-rose-950/50 p-2.5 rounded-lg border border-rose-900">
            {aiError}
          </div>
        )}
      </div>

      {/* 4 Category Blocks */}
      <div className="space-y-6">
        {categories.map((category) => {
          const items = worksheet.filter((i) => i.category === category);
          return (
            <div
              key={category}
              className="bg-slate-900 border border-slate-800 rounded-2xl p-5 shadow-sm space-y-4"
            >
              <div className="flex items-center justify-between border-b border-slate-800 pb-2">
                <h3 className="font-bold text-white text-sm uppercase tracking-wider flex items-center gap-2">
                  <span className="w-2.5 h-2.5 rounded-full bg-indigo-500" />
                  {category}
                </h3>
                <span className="text-xs text-slate-400 font-mono">
                  {items.filter((i) => i.rating !== 'Unclear').length} of {items.length} rated
                </span>
              </div>

              <div className="space-y-4">
                {items.map((item) => (
                  <div
                    key={item.id}
                    className="p-4 bg-slate-950 rounded-xl border border-slate-800/80 text-xs space-y-3"
                  >
                    <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                      <div className="flex items-start gap-2.5 flex-1">
                        <span className="w-6 h-6 rounded-lg bg-slate-800 text-slate-300 font-bold flex items-center justify-center shrink-0 text-[11px]">
                          {item.id}
                        </span>
                        <p className="font-semibold text-white text-xs leading-snug">{item.item}</p>
                      </div>

                      {/* 4 Radio Option Buttons */}
                      <div className="flex items-center gap-1 shrink-0 self-end md:self-auto">
                        {(['Yes', 'Partial', 'No', 'Unclear'] as AppraisalRating[]).map((r) => (
                          <button
                            key={r}
                            onClick={() => handleRatingChange(item.id, r)}
                            className={`px-3 py-1.5 rounded-lg font-bold text-xs transition cursor-pointer ${
                              item.rating === r
                                ? r === 'Yes'
                                  ? 'bg-emerald-600 text-white ring-2 ring-emerald-400'
                                  : r === 'Partial'
                                  ? 'bg-amber-600 text-white ring-2 ring-amber-400'
                                  : r === 'No'
                                  ? 'bg-rose-600 text-white ring-2 ring-rose-400'
                                  : 'bg-slate-700 text-white ring-2 ring-slate-400'
                                : 'bg-slate-900 text-slate-400 hover:bg-slate-800 hover:text-slate-200 border border-slate-800'
                            }`}
                          >
                            {r}
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* Evidence & Working Notes Input */}
                    <div>
                      <input
                        type="text"
                        placeholder="Add working notes / page evidence (e.g. 'Reported at p.4, section 2.3')..."
                        value={item.notes || ''}
                        onChange={(e) => handleNotesChange(item.id, e.target.value)}
                        className="w-full bg-slate-900 border border-slate-800 rounded-lg px-3 py-1.5 text-xs text-slate-300 placeholder:text-slate-500 focus:outline-none focus:border-indigo-500"
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
