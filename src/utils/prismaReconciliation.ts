import { Article, ReviewProject } from '../types';
import {
  analyzeArticleForMatrix,
  ArticleMatrixAnalysis,
  NotPrimarySubType,
  PrismaDiagnosticCode,
} from './slrDetectionEngine';

export interface ReconciledArticleEntry {
  article: Article;
  analysis: ArticleMatrixAnalysis;
  triggeredFlagCodes: PrismaDiagnosticCode[];
  triggeredFlagLabels: string[];
  frameworkRationale: string;
  hasAccessOrMetadataOnlyFlags: boolean;
}

export interface PrismaProtocolReconciliation {
  includedClean: ReconciledArticleEntry[];
  includedWithFlags: ReconciledArticleEntry[];
  cleanButExcluded: ReconciledArticleEntry[];
  cleanButUncertain: ReconciledArticleEntry[];
  cleanButPending: ReconciledArticleEntry[];
  flaggedExcluded: ReconciledArticleEntry[];
  flaggedUncertain: ReconciledArticleEntry[];
  flaggedPending: ReconciledArticleEntry[];
  uncertainDeducted: ReconciledArticleEntry[];
  notRetrievedEntries: ReconciledArticleEntry[];
  cleanPassGapEquation: string;
  stageDeductionEquation: string;
}

export interface PrismaFlowAndReconciliationSummary {
  totalIdentified: number;
  dbCounts: Record<string, number>;
  includedDbCounts: Record<string, number>;
  duplicates: number;
  duplicateOverlapPairs: Record<string, number>;
  uniqueScreened: number;
  pendingCount: number;
  screenedCount: number;
  titleAbstractExcluded: number;
  reportsSought: number;
  reportsNotRetrieved: number;
  fullTextAssessed: number;
  fullTextExcluded: number;
  uncertainCount: number;
  exclusionReasonBreakdown: Record<string, number>;
  includedCount: number;
  identifiedOriginal: number;
  identifiedReviews: number;
  screenedOriginal: number;
  screenedReviews: number;
  includedOriginal: number;
  includedReviews: number;
  diagnosticCounts: Record<PrismaDiagnosticCode, number>;
  sumDiagnosticTagHits: number;
  notPrimarySubCounts: Record<NotPrimarySubType, number>;
  anyFlaggedCount: number;
  cleanPassCount: number;
  retrievalCounts: {
    downloadable: number;
    needsInstitution: number;
    institutionConfirmed: number;
    notAccessible: number;
    abstractOnly: number;
  };
  reconciliation: PrismaProtocolReconciliation;
}

const ACCESS_OR_METADATA_ONLY_CODES = new Set<PrismaDiagnosticCode>([
  'abstract_only',
  'not_accessible',
]);

function buildFrameworkRationale(article: Article, analysis: ArticleMatrixAnalysis): string {
  const customReason = (
    article.reviewerNotes ||
    article.decisionReason ||
    article.aiReason ||
    ''
  ).trim();
  const score = analysis.codeDetailAnalysis.protocolAlignmentScore;
  const pillars = analysis.conceptAlignment?.pillarsMatchedCount;
  const scoreBadge =
    typeof pillars === 'number' ? `${score}% match · ${pillars}/4 pillars` : `${score}% match`;

  if (article.decision === 'include') {
    if (article.manualOverride) {
      return `Manual Override (Human Precedence, ${scoreBadge}): ${
        customReason || 'Included by reviewer judgment'
      }`;
    }
    return `Screening Framework (${scoreBadge}): ${
      customReason || 'Aligned with PICOC & inclusion criteria'
    }`;
  }

  if (article.decision === 'uncertain') {
    return `${
      article.manualOverride ? 'Reviewer Hold / Review Iteration' : 'Framework Ambiguity'
    } (${scoreBadge}): ${
      customReason || 'Held for full-text verification or second-pass assessment'
    }`;
  }

  if (article.decision === 'exclude') {
    return `${article.manualOverride ? 'Manual Exclusion' : 'Screening Exclusion'} (${scoreBadge}): ${
      customReason ||
      analysis.prismaDiagnostics.primaryExclusionSummary ||
      'Did not meet eligibility criteria'
    }`;
  }

  return `Pending screening (${scoreBadge})`;
}

export function isNotRetrievedExclusion(art: Article): boolean {
  if (art.decision !== 'exclude') return false;
  if (art.screeningStage === 'title_abstract') return false;
  return Boolean(
    art.fullTextStatusDetails?.classification === 'full_text_not_retrieved' ||
      (art.accessStatus === 'not_accessible' &&
        /not\s*accessible|not\s*retrieved|unavailable/i.test(art.decisionReason || ''))
  );
}

export function computePrismaFlowAndReconciliation(
  project: ReviewProject,
  existingAnalysisMap?: Map<string, ArticleMatrixAnalysis>
): PrismaFlowAndReconciliationSummary {
  const articles = Array.isArray(project?.articles) ? project.articles : [];
  const analysisMap = existingAnalysisMap || new Map<string, ArticleMatrixAnalysis>();
  if (!existingAnalysisMap) {
    for (const art of articles) {
      analysisMap.set(art.id, analyzeArticleForMatrix(art, project));
    }
  }

  let totalIdentified = articles.length;
  const dbCounts: Record<string, number> = {};
  const includedDbCounts: Record<string, number> = {};
  let duplicates = 0;
  const duplicateOverlapPairs: Record<string, number> = {};

  let pendingCount = 0;
  let titleAbstractExcluded = 0;
  let reportsNotRetrieved = 0;
  let fullTextExcluded = 0;
  let uncertainCount = 0;
  let includedCount = 0;
  const exclusionReasonBreakdown: Record<string, number> = {};

  let identifiedOriginal = 0;
  let identifiedReviews = 0;
  let screenedOriginal = 0;
  let screenedReviews = 0;
  let includedOriginal = 0;
  let includedReviews = 0;

  const diagnosticCounts: Record<PrismaDiagnosticCode, number> = {
    not_relevant_topic: 0,
    not_primary_research: 0,
    not_english: 0,
    wrong_study_area: 0,
    not_accessible: 0,
    outside_publication_year: 0,
    abstract_only: 0,
    lack_clear_assessment: 0,
  };

  const notPrimarySubCounts: Record<NotPrimarySubType, number> = {
    conference_abstract: 0,
    thesis: 0,
    review_article: 0,
    editorial_letter: 0,
    book_chapter: 0,
  };

  let anyFlaggedCount = 0;
  let cleanPassCount = 0;

  let retrievalDownloadable = 0;
  let retrievalNeedsInstitution = 0;
  let retrievalInstitutionConfirmed = 0;
  let retrievalNotAccessible = 0;
  let retrievalAbstractOnly = 0;

  const includedClean: ReconciledArticleEntry[] = [];
  const includedWithFlags: ReconciledArticleEntry[] = [];
  const cleanButExcluded: ReconciledArticleEntry[] = [];
  const cleanButUncertain: ReconciledArticleEntry[] = [];
  const cleanButPending: ReconciledArticleEntry[] = [];
  const flaggedExcluded: ReconciledArticleEntry[] = [];
  const flaggedUncertain: ReconciledArticleEntry[] = [];
  const flaggedPending: ReconciledArticleEntry[] = [];
  const uncertainDeducted: ReconciledArticleEntry[] = [];
  const notRetrievedEntries: ReconciledArticleEntry[] = [];

  const articleById = new Map(articles.map((a) => [a.id, a]));

  for (const art of articles) {
    const analysis = analysisMap.get(art.id) || analyzeArticleForMatrix(art, project);
    const sourceDb = analysis.sourceProvenance.database || 'Other';
    const paperType = analysis.paperType.category;

    dbCounts[sourceDb] = (dbCounts[sourceDb] || 0) + 1;
    if (paperType === 'Review') identifiedReviews++;
    else identifiedOriginal++;

    if (art.isDuplicate) {
      duplicates++;
      const matchedDbs =
        Array.isArray(art.duplicateMatchedDatabases) && art.duplicateMatchedDatabases.length >= 2
          ? [...art.duplicateMatchedDatabases].sort().join(' ↔ ')
          : art.duplicateOfId && articleById.get(art.duplicateOfId)
          ? [articleById.get(art.duplicateOfId)!.sourceDatabase || 'Other', sourceDb].sort().join(' ↔ ')
          : `${sourceDb} (Duplicate)`;
      duplicateOverlapPairs[matchedDbs] = (duplicateOverlapPairs[matchedDbs] || 0) + 1;
      continue;
    }

    // Account for Stage A consolidated multi-database duplicate events without creating duplicate rows
    if (Array.isArray(art.databaseSourceRecords) && art.databaseSourceRecords.length > 1) {
      for (const extraSrc of art.databaseSourceRecords.slice(1)) {
        const extraDbName = extraSrc.databaseName || 'Other';
        totalIdentified++;
        duplicates++;
        dbCounts[extraDbName] = (dbCounts[extraDbName] || 0) + 1;
        const pairLabel = [sourceDb, extraDbName].sort().join(' ↔ ');
        duplicateOverlapPairs[pairLabel] = (duplicateOverlapPairs[pairLabel] || 0) + 1;
      }
    }

    if (paperType === 'Review') screenedReviews++;
    else screenedOriginal++;

    const diag = analysis.prismaDiagnostics;
    const isCleanPass = diag.detectedCodes.length === 0;
    if (!isCleanPass) {
      anyFlaggedCount++;
      for (const code of diag.detectedCodes) {
        diagnosticCounts[code] = (diagnosticCounts[code] || 0) + 1;
      }
      if (diag.notPrimarySubType) {
        notPrimarySubCounts[diag.notPrimarySubType] =
          (notPrimarySubCounts[diag.notPrimarySubType] || 0) + 1;
      }
    } else {
      cleanPassCount++;
    }

    const isNotAccFlagged = diag.detectedCodes.includes('not_accessible');
    const isAbsOnlyFlagged = diag.detectedCodes.includes('abstract_only');
    const hasVerifiedDiskPdf = Boolean(
      art.pdfStorage?.storage_status === 'stored_disk' ||
        (art.file_path && art.pdfStorage?.storage_status !== 'missing_binary') ||
        art.fullTextStatusDetails?.pdfAccessible ||
        art.fullTextStatusDetails?.classification === 'pdf_attached_extraction_failed' ||
        art.fullTextStatusDetails?.classification === 'full_text_retrieved'
    );
    if (art.institutionConfirmed) {
      retrievalInstitutionConfirmed++;
      retrievalDownloadable++;
    } else if (hasVerifiedDiskPdf) {
      retrievalDownloadable++;
    } else if (art.accessStatus === 'not_accessible' || isNotAccFlagged) {
      if (art.accessStatus === 'needs_institution_confirmation') {
        retrievalNeedsInstitution++;
      } else {
        retrievalNotAccessible++;
      }
    } else if (art.accessStatus === 'needs_institution_confirmation') {
      retrievalNeedsInstitution++;
    } else if (art.accessStatus === 'abstract_only' || isAbsOnlyFlagged) {
      retrievalAbstractOnly++;
    } else if (
      art.accessStatus === 'downloadable' ||
      Boolean(art.fullText && art.fullText.trim().length > 150) ||
      Boolean(art.pdfUrl || art.openAccessUrl)
    ) {
      retrievalDownloadable++;
    } else {
      retrievalNeedsInstitution++;
    }

    const triggeredFlags = diag.flags.filter((f) => f.detected);
    const entry: ReconciledArticleEntry = {
      article: art,
      analysis,
      triggeredFlagCodes: diag.detectedCodes,
      triggeredFlagLabels: triggeredFlags.map((f) =>
        f.notPrimarySubLabel ? `${f.shortLabel}: ${f.notPrimarySubLabel}` : f.shortLabel
      ),
      frameworkRationale: buildFrameworkRationale(art, analysis),
      hasAccessOrMetadataOnlyFlags:
        diag.detectedCodes.length > 0 &&
        diag.detectedCodes.every((c) => ACCESS_OR_METADATA_ONLY_CODES.has(c)),
    };

    if (!art.decision || art.decision === 'unscreened') {
      pendingCount++;
      if (isCleanPass) cleanButPending.push(entry);
      else flaggedPending.push(entry);
    } else if (art.decision === 'include') {
      includedCount++;
      includedDbCounts[sourceDb] = (includedDbCounts[sourceDb] || 0) + 1;
      if (paperType === 'Review') includedReviews++;
      else includedOriginal++;
      if (isCleanPass) includedClean.push(entry);
      else includedWithFlags.push(entry);
    } else if (art.decision === 'uncertain') {
      uncertainCount++;
      uncertainDeducted.push(entry);
      if (isCleanPass) cleanButUncertain.push(entry);
      else flaggedUncertain.push(entry);
    } else if (art.decision === 'exclude') {
      if (isCleanPass) cleanButExcluded.push(entry);
      else flaggedExcluded.push(entry);

      if (art.screeningStage === 'title_abstract') {
        titleAbstractExcluded++;
      } else if (isNotRetrievedExclusion(art)) {
        reportsNotRetrieved++;
        notRetrievedEntries.push(entry);
      } else {
        fullTextExcluded++;
        const reason =
          art.decisionReason || diag.primaryExclusionSummary || 'Eligibility criteria violation';
        exclusionReasonBreakdown[reason] = (exclusionReasonBreakdown[reason] || 0) + 1;
      }
    }
  }

  const uniqueScreened = Math.max(0, totalIdentified - duplicates);
  const screenedCount = Math.max(0, uniqueScreened - pendingCount);
  const reportsSought = Math.max(0, screenedCount - titleAbstractExcluded);
  const fullTextAssessed = Math.max(0, reportsSought - reportsNotRetrieved);

  const sumDiagnosticTagHits = Object.values(diagnosticCounts).reduce((sum, n) => sum + n, 0);

  const cleanPassGapEquation = `Clean on 8 Checks (${cleanPassCount}) + Included Despite Flag(s) (+${includedWithFlags.length}) − Clean Excluded (−${cleanButExcluded.length}) − Clean Uncertain (−${cleanButUncertain.length}) − Clean Pending (−${cleanButPending.length}) = Final Included (${includedCount})`;

  const stageDeductionEquation = `Assessed (${fullTextAssessed}) − Full-Text Excluded (${fullTextExcluded}) − Uncertain / Held (${uncertainCount}) = Final Included (${includedCount})`;

  return {
    totalIdentified,
    dbCounts,
    includedDbCounts,
    duplicates,
    duplicateOverlapPairs,
    uniqueScreened,
    pendingCount,
    screenedCount,
    titleAbstractExcluded,
    reportsSought,
    reportsNotRetrieved,
    fullTextAssessed,
    fullTextExcluded,
    uncertainCount,
    exclusionReasonBreakdown,
    includedCount,
    identifiedOriginal,
    identifiedReviews,
    screenedOriginal,
    screenedReviews,
    includedOriginal,
    includedReviews,
    diagnosticCounts,
    sumDiagnosticTagHits,
    notPrimarySubCounts,
    anyFlaggedCount,
    cleanPassCount,
    retrievalCounts: {
      downloadable: retrievalDownloadable,
      needsInstitution: retrievalNeedsInstitution,
      institutionConfirmed: retrievalInstitutionConfirmed,
      notAccessible: retrievalNotAccessible,
      abstractOnly: retrievalAbstractOnly,
    },
    reconciliation: {
      includedClean,
      includedWithFlags,
      cleanButExcluded,
      cleanButUncertain,
      cleanButPending,
      flaggedExcluded,
      flaggedUncertain,
      flaggedPending,
      uncertainDeducted,
      notRetrievedEntries,
      cleanPassGapEquation,
      stageDeductionEquation,
    },
  };
}
