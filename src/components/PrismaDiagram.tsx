import React, { useMemo, useState } from 'react';
import {
  Article,
  GeographicScaleTier,
  ModuleQaRescanRecord,
  ReviewProject,
  WorkbenchModuleId,
} from '../types';
import {
  analyzeArticleForMatrix,
  ArticleMatrixAnalysis,
  NOT_PRIMARY_SUBTYPE_LABELS,
  NotPrimarySubType,
  PRISMA_DIAGNOSTIC_CATEGORIES,
  PrismaDiagnosticCode,
} from '../utils/slrDetectionEngine';
import { summarizeProjectGeographicOutcomes } from '../utils/geographicSensing';
import {
  ArrowDown,
  Building2,
  Check,
  CheckCircle,
  Code2,
  Database,
  Download,
  Edit3,
  ExternalLink,
  FileCheck2,
  FileSpreadsheet,
  Filter,
  GitFork,
  Globe,
  History,
  Lock,
  MapPin,
  RotateCcw,
  Search,
  ShieldAlert,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { ArticleCodeDetailModal } from './ArticleCodeDetailModal';
import { AutoSaveStatusInfo, ModuleWorkbenchControls } from './ModuleWorkbenchControls';
import { GeographicEligibilitySelector } from './GeographicEligibilitySelector';
import {
  applyManualScreeningDecision,
  computeAuthoritativePrismaCounts,
} from '../utils/deterministicScreeningEngine';
import { computePrismaFlowAndReconciliation } from '../utils/prismaReconciliation';

interface PrismaDiagramProps {
  project: ReviewProject;
  onUpdateProject?: (updated: ReviewProject) => void;
  onUpdateArticle?: (article: Article) => void;
  onOpenSynthesis?: (mode: 'qualitative' | 'quantitative') => void;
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
  onOpenRecovery?: () => void;
}

export const PrismaDiagram: React.FC<PrismaDiagramProps> = ({
  project,
  onUpdateProject,
  onUpdateArticle,
  onOpenSynthesis,
  autoSaveStatus,
  onResetWorkbenchModule,
  onDirectAddDataFiles,
  onRescanWithQueryQA,
  onDeleteQaEntry,
  onOpenBulkImporter,
  onOpenRecovery,
}) => {
  const [copiedText, setCopiedText] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [selectedDiagnosticFilter, setSelectedDiagnosticFilter] = useState<
    'all' | 'flagged' | 'clean' | 'duplicates' | PrismaDiagnosticCode
  >('all');
  const [selectedNotPrimarySubFilter, setSelectedNotPrimarySubFilter] = useState<
    'all' | NotPrimarySubType
  >('all');
  const [selectedGeoTierFilter, setSelectedGeoTierFilter] = useState<
    'all' | GeographicScaleTier
  >('all');
  const [selectedProtocolFilter, setSelectedProtocolFilter] = useState<
    | 'all'
    | 'included'
    | 'excluded_archived'
    | 'needs_iteration'
    | 'has_iterations'
    | 'included_with_flags'
    | 'uncertain_deducted'
    | 'clean_not_included'
  >('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [detailArticleId, setDetailArticleId] = useState<string | null>(null);
  const [showGeoEditor, setShowGeoEditor] = useState(false);
  const [expandedIterationArticleId, setExpandedIterationArticleId] = useState<string | null>(null);
  const [iterationNoteDrafts, setIterationNoteDrafts] = useState<Record<string, string>>({});

  const showToast = (msg: string) => {
    setStatusMessage(msg);
    setTimeout(() => setStatusMessage(null), 4000);
  };

  const handlePrismaIterationAction = (
    art: Article,
    targetDecision: 'include' | 'exclude' | 'uncertain',
    prismaStatus: 'included' | 'excluded_archived' | 'needs_iteration',
    defaultReason: string
  ) => {
    if (!onUpdateArticle) return;
    const nowIso = new Date().toISOString();
    const prevList = Array.isArray(art.reviewIterations) ? art.reviewIterations : [];
    const customReason = (iterationNoteDrafts[art.id] || '').trim();
    const resolvedReason = customReason || defaultReason;
    const nextEntry = {
      id: `iter-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      iterationNumber: prevList.length + 1,
      timestamp: nowIso,
      actor: 'Reviewer (PRISMA Protocol)',
      previousDecision: art.decision,
      newDecision: targetDecision,
      prismaStatus,
      reason: resolvedReason,
      stage: targetDecision === 'include' ? 'final_included' : targetDecision === 'exclude' ? 'excluded' : 'full_text',
    };

    const stamped = applyManualScreeningDecision(art, project, {
      decision: targetDecision,
      screeningStage:
        targetDecision === 'include'
          ? 'final_included'
          : targetDecision === 'exclude'
          ? 'excluded'
          : 'full_text',
      reason: resolvedReason,
    });

    onUpdateArticle({
      ...stamped,
      prismaProtocolStatus: prismaStatus,
      lastReviewedIterationAt: nowIso,
      reviewIterations: [...prevList, nextEntry],
    });
    setIterationNoteDrafts((prev) => ({ ...prev, [art.id]: '' }));
    showToast(
      `Iteration #${nextEntry.iterationNumber} saved (data preserved): "${art.title.slice(0, 38)}..." → ${
        prismaStatus === 'included'
          ? 'Included in PRISMA'
          : prismaStatus === 'excluded_archived'
          ? 'Excluded in PRISMA (Preserved)'
          : 'Queued for Review Iteration'
      }`
    );
  };

  // Precompute protocol-adaptive analysis + 8-point PRISMA diagnostics for all project articles
  const analysisMap = useMemo(() => {
    const map = new Map<string, ArticleMatrixAnalysis>();
    for (const art of project.articles) {
      map.set(art.id, analyzeArticleForMatrix(art, project));
    }
    return map;
  }, [project]);

  const geoOutcomeSummary = useMemo(() => {
    const geoMap = new Map(
      Array.from(analysisMap.entries()).map(([id, analysis]) => [id, analysis.geographicAssessment])
    );
    return summarizeProjectGeographicOutcomes(project, geoMap);
  }, [project, analysisMap]);

  const authoritativeCounts = useMemo(
    () => computeAuthoritativePrismaCounts(project),
    [project]
  );

  // Compute authoritative PRISMA flow metrics, 8-point diagnostics, and protocol-vs-framework reconciliation
  const liveCounts = useMemo(
    () => computePrismaFlowAndReconciliation(project, analysisMap),
    [project, analysisMap]
  );

  const databaseAnalysisSummary = useMemo(() => {
    const entries = Object.entries(liveCounts.dbCounts)
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([database, identifiedCount]) => {
        const includedCount = liveCounts.includedDbCounts[database] || 0;
        const sharePct =
          liveCounts.totalIdentified > 0
            ? Number(((identifiedCount / liveCounts.totalIdentified) * 100).toFixed(1))
            : 0;
        return {
          database,
          identifiedCount,
          includedCount,
          sharePct,
        };
      });

    const sumIdentifiedByDatabases = entries.reduce((sum, r) => sum + r.identifiedCount, 0);
    const sumIncludedByDatabases = entries.reduce((sum, r) => sum + r.includedCount, 0);
    const identificationEquation =
      entries.length > 0
        ? `${entries.map((r) => `${r.database} (${r.identifiedCount})`).join(' + ')} = ${sumIdentifiedByDatabases}`
        : 'No database records yet';

    const searchDbMap = new Map<
      string,
      {
        database: string;
        sessionsCount: number;
        externalReported: number;
        actuallyRetrieved: number;
      }
    >();
    let sumSearchSaved = 0;
    for (const s of project.onlineSearchSessions || []) {
      sumSearchSaved += Number(s.successfullySavedCount || 0);
      const sourceEntries =
        s.database === 'all' && s.sourceStats && Object.keys(s.sourceStats).length > 0
          ? Object.entries(s.sourceStats).filter(([, cnt]) => Number(cnt) > 0)
          : null;

      if (sourceEntries && sourceEntries.length > 0) {
        for (const [src, cnt] of sourceEntries) {
          const existing = searchDbMap.get(src) || {
            database: src,
            sessionsCount: 0,
            externalReported: 0,
            actuallyRetrieved: 0,
          };
          existing.sessionsCount += 1;
          existing.externalReported += Number(s.totalHitsBySource?.[src] || 0);
          existing.actuallyRetrieved += Number(cnt || 0);
          searchDbMap.set(src, existing);
        }
      } else {
        const dbName = (s.databaseLabel || s.database || 'Other').trim() || 'Other';
        const existing = searchDbMap.get(dbName) || {
          database: dbName,
          sessionsCount: 0,
          externalReported: 0,
          actuallyRetrieved: 0,
        };
        existing.sessionsCount += 1;
        existing.externalReported += Number(s.externalReportedCount || 0);
        existing.actuallyRetrieved += Number(s.actuallyRetrievedCount || 0);
        searchDbMap.set(dbName, existing);
      }
    }

    const searchedDatabases = Array.from(searchDbMap.values()).sort(
      (a, b) => b.actuallyRetrieved - a.actuallyRetrieved || a.database.localeCompare(b.database)
    );
    const sumSearchExternalReported = searchedDatabases.reduce((sum, d) => sum + d.externalReported, 0);
    const sumSearchRetrieved = searchedDatabases.reduce((sum, d) => sum + d.actuallyRetrieved, 0);

    return {
      entries,
      databaseCount: entries.length,
      sumIdentifiedByDatabases,
      sumIncludedByDatabases,
      identificationEquation,
      searchedDatabases,
      sumSearchExternalReported,
      sumSearchRetrieved,
      sumSearchSaved,
    };
  }, [liveCounts.dbCounts, liveCounts.includedDbCounts, liveCounts.totalIdentified, project.onlineSearchSessions]);

  const filteredAuditArticles = useMemo(() => {
    return project.articles.filter((art) => {
      if (selectedDiagnosticFilter === 'duplicates') {
        if (!art.isDuplicate) return false;
      } else if (art.isDuplicate) {
        return false;
      }

      const analysis = analysisMap.get(art.id)!;
      const diag = analysis.prismaDiagnostics;

      if (selectedDiagnosticFilter === 'flagged' && diag.detectedCodes.length === 0) return false;
      if (selectedDiagnosticFilter === 'clean' && diag.detectedCodes.length > 0) return false;
      if (
        selectedDiagnosticFilter !== 'all' &&
        selectedDiagnosticFilter !== 'flagged' &&
        selectedDiagnosticFilter !== 'clean' &&
        selectedDiagnosticFilter !== 'duplicates'
      ) {
        if (!diag.detectedCodes.includes(selectedDiagnosticFilter)) return false;
        if (
          selectedDiagnosticFilter === 'not_primary_research' &&
          selectedNotPrimarySubFilter !== 'all' &&
          diag.notPrimarySubType !== selectedNotPrimarySubFilter
        ) {
          return false;
        }
      }

      if (
        selectedGeoTierFilter !== 'all' &&
        analysis.geographicAssessment.detectedScale !== selectedGeoTierFilter
      ) {
        return false;
      }

      if (selectedProtocolFilter !== 'all') {
        if (selectedProtocolFilter === 'included' && art.decision !== 'include') return false;
        if (selectedProtocolFilter === 'excluded_archived' && art.decision !== 'exclude') return false;
        if (
          selectedProtocolFilter === 'needs_iteration' &&
          art.decision !== 'uncertain' &&
          art.prismaProtocolStatus !== 'needs_iteration'
        ) {
          return false;
        }
        if (
          selectedProtocolFilter === 'has_iterations' &&
          !(Array.isArray(art.reviewIterations) && art.reviewIterations.length > 0)
        ) {
          return false;
        }
        if (
          selectedProtocolFilter === 'included_with_flags' &&
          !(art.decision === 'include' && diag.detectedCodes.length > 0)
        ) {
          return false;
        }
        if (
          selectedProtocolFilter === 'uncertain_deducted' &&
          art.decision !== 'uncertain'
        ) {
          return false;
        }
        if (
          selectedProtocolFilter === 'clean_not_included' &&
          !(diag.detectedCodes.length === 0 && art.decision !== 'include')
        ) {
          return false;
        }
      }

      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const hay = [
          art.title,
          (art.authors || []).join(' '),
          art.journal,
          String(art.year),
          analysis.sourceProvenance.database,
          analysis.paperType.category,
          diag.primaryExclusionSummary,
          analysis.geographicAssessment.primaryPlaceLabel,
          analysis.geographicAssessment.detectedScaleLabel,
          analysis.geographicAssessment.interpretiveSummary,
          art.decisionReason || '',
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }

      return true;
    });
  }, [
    project.articles,
    analysisMap,
    selectedDiagnosticFilter,
    selectedNotPrimarySubFilter,
    selectedGeoTierFilter,
    selectedProtocolFilter,
    searchQuery,
  ]);

  const detailArticle = useMemo(
    () => project.articles.find((a) => a.id === detailArticleId) || null,
    [project.articles, detailArticleId]
  );
  const detailAnalysis = useMemo(
    () => (detailArticle ? analysisMap.get(detailArticle.id) || null : null),
    [detailArticle, analysisMap]
  );

  const copyPrismaSummary = () => {
    const summary = `PRISMA 2020 FLOW DIAGRAM & DIAGNOSTIC REPORT
==================================================
Review: ${project.title}
Discipline / Focus: ${project.discipline} | ${project.methodologyFocus}
Eligible Years: ${project.publicationYears} | Geography: ${project.geographicEligibility}

1. IDENTIFICATION
Records identified from databases (n = ${liveCounts.totalIdentified}):
  - Paper Types Identified: Original Research (n = ${liveCounts.identifiedOriginal}) | Review Papers (n = ${liveCounts.identifiedReviews})
${databaseAnalysisSummary.entries
  .map(
    (r) =>
      `  - ${r.database}: n = ${r.identifiedCount} (${r.sharePct}% of total; Included: ${r.includedCount})`
  )
  .join('\n') || '  - None recorded'}
  - Sum of All Databases (${databaseAnalysisSummary.databaseCount} source(s)): n = ${databaseAnalysisSummary.sumIdentifiedByDatabases} (${databaseAnalysisSummary.identificationEquation})${
      databaseAnalysisSummary.searchedDatabases.length > 0
        ? `\n  - Online Search Retrieval by Database (Individual & Sum):\n${databaseAnalysisSummary.searchedDatabases
            .map(
              (d) =>
                `    * ${d.database}: Retrieved = ${d.actuallyRetrieved} | Ext. Available = ${d.externalReported}`
            )
            .join('\n')}\n    * Sum Across Searched Databases: Retrieved = ${databaseAnalysisSummary.sumSearchRetrieved} | Ext. Available = ${databaseAnalysisSummary.sumSearchExternalReported} | Saved = ${databaseAnalysisSummary.sumSearchSaved}`
        : ''
    }

2. DUPLICATE REMOVAL (CROSS-DATABASE OVERLAP)
Duplicates removed prior to screening: n = ${liveCounts.duplicates}
${Object.entries(liveCounts.duplicateOverlapPairs)
  .map(([pair, cnt]) => `  - ${pair}: n = ${cnt}`)
  .join('\n') || '  - None recorded'}

3. TITLE & ABSTRACT SCREENING + 8-POINT PROTOCOL DIAGNOSTICS
Records in unique screening pool: n = ${liveCounts.uniqueScreened} (Screened: n = ${liveCounts.screenedCount}, Pending: n = ${liveCounts.pendingCount} | Original Research: n = ${liveCounts.screenedOriginal}, Reviews: n = ${liveCounts.screenedReviews})
Actual records excluded at Title/Abstract screening: n = ${liveCounts.titleAbstractExcluded}
8-Point Protocol Diagnostic Breakdown (Unique Pool = ${liveCounts.cleanPassCount} Clean + ${liveCounts.anyFlaggedCount} Flagged with >=1 overlapping tag; Total tag hits = ${liveCounts.sumDiagnosticTagHits}):
${PRISMA_DIAGNOSTIC_CATEGORIES.map((cat) => {
  const count = liveCounts.diagnosticCounts[cat.code] || 0;
  if (cat.code === 'not_primary_research') {
    const subs = (Object.keys(NOT_PRIMARY_SUBTYPE_LABELS) as NotPrimarySubType[])
      .map((s) => `${NOT_PRIMARY_SUBTYPE_LABELS[s]}: ${liveCounts.notPrimarySubCounts[s] || 0}`)
      .join(', ');
    return `  - ${cat.label}: n = ${count} (${subs})`;
  }
  return `  - ${cat.label}: n = ${count}`;
}).join('\n')}
Records passing all 8 protocol checks (0 flags): n = ${liveCounts.cleanPassCount}

3b. MULTI-SCALE GEOGRAPHIC ELIGIBILITY & SPATIAL SCALE REPORT
Target Scope: ${project.geographicEligibility || 'Global'} (Target Scale: ${project.geographicTargetScale || 'Auto-detected'})
Interpretive Outcome: ${geoOutcomeSummary.interpretiveHeadline}
${geoOutcomeSummary.interpretiveNarrative}
Spatial Scale Distribution (Globally -> Continental -> Country -> Regional -> Zonal -> Woreda -> Watershed):
${geoOutcomeSummary.tierBreakdown
  .map(
    (t) =>
      `  - ${t.shortLabel}: n = ${t.count} (${t.percentage}%) · Eligible: ${t.eligibleCount}, Flagged: ${t.mismatchCount}${
        t.topPlaces.length > 0 ? ` | Places: ${t.topPlaces.map((p) => `${p.name} (${p.count})`).join(', ')}` : ''
      }`
  )
  .join('\n')}

4. FULL-TEXT RETRIEVAL & ELIGIBILITY ASSESSMENT
Reports sought for retrieval: n = ${liveCounts.reportsSought} (Screened ${liveCounts.screenedCount} - Title/Abstract Excl ${liveCounts.titleAbstractExcluded})
Reports not retrieved: n = ${liveCounts.reportsNotRetrieved}
  - Downloadable / Retrieved Full Text: n = ${liveCounts.retrievalCounts.downloadable} (Institution Confirmed: n = ${liveCounts.retrievalCounts.institutionConfirmed})
  - Needs Institutional Confirmation: n = ${liveCounts.retrievalCounts.needsInstitution}
  - Reports Not Retrieved / Not Accessible: n = ${liveCounts.retrievalCounts.notAccessible}
  - Abstract-Only Records: n = ${liveCounts.retrievalCounts.abstractOnly}
Reports assessed for eligibility: n = ${liveCounts.fullTextAssessed} (Reports Sought ${liveCounts.reportsSought} - Not Retrieved ${liveCounts.reportsNotRetrieved})
Full-text exclusions with explicit reasons (n = ${liveCounts.fullTextExcluded}):
${Object.entries(liveCounts.exclusionReasonBreakdown)
  .sort((a, b) => b[1] - a[1])
  .map(([reason, count]) => `  - ${reason}: n = ${count}`)
  .join('\n') || '  - None recorded'}
Uncertain / Held for Review Iteration deducted before inclusion (n = ${liveCounts.uncertainCount}):
${liveCounts.reconciliation.uncertainDeducted
  .map((u) => `  - ${u.article.title} (${u.article.year}): ${u.frameworkRationale}`)
  .join('\n') || '  - None'}
Eligibility Equation: ${liveCounts.reconciliation.stageDeductionEquation}

5. INCLUDED IN THE SYSTEMATIC REVIEW & PROTOCOL VS FRAMEWORK RECONCILIATION
Total included studies: n = ${liveCounts.includedCount}
  - Clean on all 8 PRISMA checks & Included: n = ${liveCounts.reconciliation.includedClean.length}
  - Included by Screening Framework despite 1+ PRISMA Flag(s): n = ${liveCounts.reconciliation.includedWithFlags.length}
  - Clean-Pass vs Final Included Bridge: ${liveCounts.reconciliation.cleanPassGapEquation}
${
  liveCounts.reconciliation.includedWithFlags.length > 0
    ? `  - Evidence for Included Studies with Flags:\n${liveCounts.reconciliation.includedWithFlags
        .map(
          (e) =>
            `    * ${e.article.title} (${e.article.year}) | Flags: [${e.triggeredFlagLabels.join(', ')}] | Reason: ${e.frameworkRationale}`
        )
        .join('\n')}\n`
    : ''
}  - Original Research Papers Included: n = ${liveCounts.includedOriginal}
  - Review Papers Included: n = ${liveCounts.includedReviews}
  - Included Sources Breakdown: ${Object.entries(liveCounts.includedDbCounts).map(([db, c]) => `${db}: ${c}`).join(', ') || 'None'}
  - Studies included in qualitative synthesis: n = ${liveCounts.includedCount}
  - Studies included in quantitative synthesis: n = ${project.articles.filter((a) => a.includedInQuantitativeSynthesis).length}
==================================================`;

    navigator.clipboard.writeText(summary);
    setCopiedText(true);
    setTimeout(() => setCopiedText(false), 2500);
  };

  const downloadPrismaAuditCsv = () => {
    const csvCell = (val: unknown) =>
      `"${String(val ?? '').replace(/\r?\n/g, ' ').replace(/"/g, '""')}"`;

    const headers = [
      'Article ID',
      'Title',
      'Year',
      'Journal',
      'Paper Category',
      'Paper Sub-Type',
      'Database Found',
      'Screening Stage',
      'Decision',
      'Retrieval / Access Status',
      'Institution Confirmed',
      'Protocol Alignment (%)',
      'Not Relevant to Topic',
      'Not Primary Research',
      'Not Primary Sub-Type',
      'Not-English Language',
      'Does Not Fulfill PRISMA Protocol',
      'Detected Geographic Scale',
      'Detected Study Place / Hierarchy',
      'Geographic Eligibility Verdict',
      'Geographic Interpretive Outcome',
      'Not Accessible Paper',
      'Outside Publication Year',
      'Abstract-Only Paper',
      'Lack Clear Assessment to Title',
      'Diagnostic Summary',
      'Software / Code Tools',
      'Code Analysis Notes',
    ];

    const rows = project.articles
      .filter((a) => !a.isDuplicate)
      .map((art) => {
        const analysis = analysisMap.get(art.id)!;
        const diag = analysis.prismaDiagnostics;
        const geo = analysis.geographicAssessment;
        const flagMap = Object.fromEntries(diag.flags.map((f) => [f.code, f.detected ? 'YES' : 'No']));
        const derivedAccessStatus = art.institutionConfirmed
          ? 'downloadable (institution_confirmed)'
          : art.accessStatus || (flagMap.not_accessible === 'YES' ? 'not_accessible' : flagMap.abstract_only === 'YES' ? 'abstract_only' : art.pdfUrl || art.openAccessUrl || art.fullText ? 'downloadable' : 'needs_institution_confirmation');
        return [
          csvCell(art.id),
          csvCell(art.title),
          csvCell(art.year),
          csvCell(art.journal),
          csvCell(analysis.paperType.category),
          csvCell(analysis.paperType.subType),
          csvCell(analysis.sourceProvenance.database),
          csvCell(art.screeningStage),
          csvCell(art.decision),
          csvCell(derivedAccessStatus),
          csvCell(art.institutionConfirmed ? 'YES' : 'No'),
          csvCell(analysis.codeDetailAnalysis.protocolAlignmentScore),
          csvCell(flagMap.not_relevant_topic),
          csvCell(flagMap.not_primary_research),
          csvCell(diag.notPrimarySubLabel || ''),
          csvCell(flagMap.not_english),
          csvCell(flagMap.wrong_study_area),
          csvCell(geo.detectedScaleLabel),
          csvCell(geo.primaryPlaceLabel),
          csvCell(geo.verdictLabel),
          csvCell(geo.interpretiveSummary),
          csvCell(flagMap.not_accessible),
          csvCell(flagMap.outside_publication_year),
          csvCell(flagMap.abstract_only),
          csvCell(flagMap.lack_clear_assessment),
          csvCell(diag.primaryExclusionSummary),
          csvCell(analysis.extracted.softwareTools || ''),
          csvCell(art.codeAnalysisNotes || ''),
        ].join(',');
      });

    const csvContent = `\uFEFF${[headers.join(','), ...rows].join('\n')}`;
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${project.id}-prisma-2020-diagnostics.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast(`Exported ${rows.length} screened records to PRISMA 2020 Diagnostic CSV.`);
  };

  return (
    <div className="space-y-6">
      <ModuleWorkbenchControls
        project={project}
        moduleId="prisma"
        moduleLabel="PRISMA 2020 Flow & Diagnostics"
        autoSaveStatus={autoSaveStatus}
        resetFieldsLabel="Clear PRISMA Exclusion Flags"
        deleteModes={['excluded', 'duplicates', 'uncertain']}
        onResetModule={onResetWorkbenchModule}
        onAddDataFiles={onDirectAddDataFiles}
        onOpenBulkImporter={onOpenBulkImporter}
        onRescanQueryQA={onRescanWithQueryQA}
        onDeleteQaEntry={onDeleteQaEntry}
      />
      {project.workbenchState?.protocolBuilder?.activeProtocol && (() => {
        const activeProto = project.workbenchState.protocolBuilder!.activeProtocol!;
        const executedCount = (activeProto.databaseSearchStrategies || []).filter((s) => s.executedByResearcher).length;
        return (
          <div className="bg-indigo-950/60 border border-indigo-500/30 rounded-xl px-4 py-3 text-xs text-indigo-100 flex flex-wrap items-center justify-between gap-2">
            <div>
              <span className="font-bold text-white">
                Protocol v{activeProto.versionNumber} ({activeProto.reviewMethodRecommendation.reportingGuideline})
              </span>
              <span className="mx-2 text-indigo-300">·</span>
              <span>
                Planned Search Databases: {(activeProto.databaseSearchStrategies || []).length} ({executedCount} researcher-executed)
              </span>
              <span className="mx-2 text-indigo-300">·</span>
              <span className="text-indigo-200">
                PRISMA flow counts below strictly reflect actual screened library records (never inferred from protocol).
              </span>
            </div>
          </div>
        );
      })()}
      {project.workbenchState?.recovery?.prismaHistoricalLog && (
        <div className="bg-slate-900 border border-teal-500/30 rounded-xl px-4 py-3 text-xs text-slate-200 flex flex-wrap items-center justify-between gap-2">
          <div>
            <span className="font-semibold text-teal-300">
              Verified PRISMA Historical Log Linked
            </span>
            <span className="mx-2 text-slate-500">·</span>
            <span className="font-mono tabular-nums text-slate-300">
              Last Reconciled: {project.workbenchState.recovery.lastReconciledAt ? new Date(project.workbenchState.recovery.lastReconciledAt).toLocaleString() : 'Active'}
            </span>
            {(project.workbenchState.recovery.prismaHistoricalLog.verifiedByResearcher ||
              project.workbenchState.recovery.prismaHistoricalLog.lastVerifiedAt) && (
              <>
                <span className="mx-2 text-slate-500">·</span>
                <span className="text-emerald-300">
                  Confirmed by Researcher
                  {project.workbenchState.recovery.prismaHistoricalLog.lastVerifiedAt
                    ? ` (${new Date(project.workbenchState.recovery.prismaHistoricalLog.lastVerifiedAt).toLocaleDateString()})`
                    : ''}
                </span>
              </>
            )}
          </div>
          {onOpenRecovery && (
            <button
              type="button"
              onClick={onOpenRecovery}
              className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-teal-300 font-semibold transition cursor-pointer"
            >
              Inspect Recovery &amp; PRISMA Reconciliation
            </button>
          )}
        </div>
      )}
      {/* Top Banner */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6 shadow-sm flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <GitFork className="w-5 h-5 text-indigo-400" />
            <h2 className="text-base sm:text-lg font-bold text-white">PRISMA 2020 Flow Diagram &amp; Screening Diagnostics</h2>
            <span className="px-2 py-0.5 rounded text-[11px] font-mono bg-emerald-500/20 text-emerald-400 font-bold border border-emerald-500/30">
              8-Point Protocol Detection Active
            </span>
          </div>
          <p className="text-xs text-slate-400 mt-1 max-w-3xl">
            Tracks database provenance, Original Research vs Review classification, and protocol-adaptive screening exclusions (topic relevance, non-primary research sub-types, non-English, study area, accessibility, year range, abstract-only, and title assessment) with per-article Code &amp; Detail Analysis.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {statusMessage && (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-[11px] font-medium">
              <Check className="w-3.5 h-3.5" />
              <span>{statusMessage}</span>
            </span>
          )}
          {onOpenRecovery && (
            <button
              type="button"
              onClick={onOpenRecovery}
              className="px-3.5 py-1.5 text-xs font-semibold bg-slate-800 hover:bg-slate-700 border border-teal-500/40 text-teal-300 rounded-lg transition inline-flex items-center gap-1.5 shadow-sm cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Recover Provenance &amp; Reconcile PRISMA</span>
            </button>
          )}
          <button
            onClick={downloadPrismaAuditCsv}
            disabled={liveCounts.uniqueScreened === 0}
            className="px-3.5 py-1.5 text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white rounded-lg transition inline-flex items-center gap-1.5 shadow-sm cursor-pointer"
          >
            <FileSpreadsheet className="w-3.5 h-3.5" />
            <span>Export PRISMA Audit CSV</span>
          </button>
          <button
            onClick={copyPrismaSummary}
            className="px-3.5 py-1.5 text-xs font-semibold bg-indigo-600 hover:bg-indigo-500 text-white rounded-lg transition inline-flex items-center gap-1.5 shadow-sm cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span>{copiedText ? 'Copied Summary!' : 'Export PRISMA Counts'}</span>
          </button>
        </div>
      </div>

      {/* Authoritative PRISMA 2020 Equation Validation & Batch Sync Bar */}
      <div
        className={`rounded-xl border px-4 py-3 text-xs flex flex-col lg:flex-row lg:items-center justify-between gap-3 ${
          authoritativeCounts.prismaEquationsValid
            ? 'bg-emerald-950/25 border-emerald-500/35 text-emerald-100'
            : 'bg-rose-950/30 border-rose-500/40 text-rose-100'
        }`}
      >
        <div className="flex flex-wrap items-center gap-2">
          {authoritativeCounts.prismaEquationsValid ? (
            <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
          ) : (
            <ShieldAlert className="w-4 h-4 text-rose-400 shrink-0" />
          )}
          <span className="font-bold">
            PRISMA 2020 Equation Validation:{' '}
            {authoritativeCounts.prismaEquationsValid ? 'SYNCHRONIZED (PASS)' : 'DRIFT DETECTED'}
          </span>
          <span className="text-[11px] font-mono tabular-nums text-slate-300">
            Screened: {authoritativeCounts.screenedRecords} · Pending: {authoritativeCounts.pendingRecords} · Excl (T/A): {authoritativeCounts.excludedAtTitleAbstract} · Excl (FT): {authoritativeCounts.excludedAtFullText} · Included: {authoritativeCounts.includedStudies} · Manual Overrides: {authoritativeCounts.manualOverridesCount}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-mono tabular-nums">
          {authoritativeCounts.equationChecks.map((eq) => (
            <span
              key={eq.id}
              title={`${eq.label}: ${eq.detail}`}
              className={`px-2 py-0.5 rounded border ${
                eq.passed
                  ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300'
                  : 'bg-rose-500/15 border-rose-500/30 text-rose-300'
              }`}
            >
              {eq.passed ? 'PASS' : 'FAIL'} ({eq.detail})
            </span>
          ))}
        </div>
      </div>

      {/* Visual PRISMA 2020 Chart */}
      <div className="bg-slate-950 border border-slate-800 rounded-2xl p-6 space-y-6 overflow-x-auto">
        <div className="min-w-[650px] max-w-3xl mx-auto space-y-5">
          {/* STAGE 1: IDENTIFICATION */}
          <div className="relative">
            <div className="bg-slate-900 border-2 border-indigo-500/80 rounded-xl p-4 text-xs shadow-md space-y-3">
              <div className="flex items-center justify-between font-bold text-white uppercase tracking-wider text-xs border-b border-slate-800 pb-2">
                <span className="flex items-center gap-2">
                  <Database className="w-4 h-4 text-indigo-400" />
                  Identification: Database Searches &amp; Paper Classification
                </span>
                <span className="text-indigo-400 font-mono text-sm">
                  Total n = {liveCounts.totalIdentified}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2 text-[11px]">
                <span className="px-2.5 py-1 rounded-lg bg-cyan-500/15 border border-cyan-500/30 text-cyan-300 font-semibold font-mono">
                  Original Research Identified: n = {liveCounts.identifiedOriginal}
                </span>
                <span className="px-2.5 py-1 rounded-lg bg-amber-500/15 border border-amber-500/30 text-amber-300 font-semibold font-mono">
                  Review Papers Identified: n = {liveCounts.identifiedReviews}
                </span>
              </div>

              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-slate-300 font-medium">
                    Individual Database Counts &amp; Sum for Analysis ({databaseAnalysisSummary.databaseCount} database{databaseAnalysisSummary.databaseCount === 1 ? '' : 's'}):
                  </p>
                  <span className="px-2.5 py-0.5 rounded-lg bg-indigo-500/20 border border-indigo-400/40 text-indigo-200 font-mono text-[11px] font-bold">
                    Σ Sum of Databases = {databaseAnalysisSummary.sumIdentifiedByDatabases.toLocaleString()}
                  </span>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 pt-0.5 text-[11px]">
                  {databaseAnalysisSummary.entries.map((row) => (
                    <div
                      key={row.database}
                      className="bg-slate-950 p-2.5 rounded-lg border border-slate-800 space-y-0.5"
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-slate-300 font-semibold truncate">{row.database}</span>
                        <span className="text-[10px] font-mono text-indigo-300 shrink-0">
                          {row.sharePct}%
                        </span>
                      </div>
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="font-bold text-white font-mono">
                          n = {row.identifiedCount.toLocaleString()}
                        </span>
                        <span className="text-[10px] text-emerald-300 font-mono">
                          Incl: {row.includedCount}
                        </span>
                      </div>
                    </div>
                  ))}
                  <div className="bg-indigo-950/50 p-2.5 rounded-lg border border-indigo-500/60 space-y-0.5">
                    <span className="text-indigo-200 font-bold block">
                      Sum of Databases ({databaseAnalysisSummary.databaseCount})
                    </span>
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="font-bold text-white font-mono">
                        Σ n = {databaseAnalysisSummary.sumIdentifiedByDatabases.toLocaleString()}
                      </span>
                      <span className="text-[10px] text-emerald-300 font-mono">
                        Incl: {databaseAnalysisSummary.sumIncludedByDatabases}
                      </span>
                    </div>
                  </div>
                </div>

                {databaseAnalysisSummary.entries.length > 0 && (
                  <div className="px-2.5 py-1.5 rounded-lg bg-slate-950/90 border border-slate-800/80 text-[11px] text-slate-300 font-mono overflow-x-auto">
                    <span className="text-slate-400">Database Sum: </span>
                    <span className="text-indigo-200">{databaseAnalysisSummary.identificationEquation}</span>
                  </div>
                )}

                {databaseAnalysisSummary.searchedDatabases.length > 0 && (
                  <div className="pt-2 border-t border-slate-800/80 space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                      <span className="text-slate-300 font-semibold">
                        Online Database Search Results (Individual &amp; Sum):
                      </span>
                      <span className="text-teal-300 font-mono font-bold">
                        Sum Retrieved = {databaseAnalysisSummary.sumSearchRetrieved.toLocaleString()} / Ext.{' '}
                        {databaseAnalysisSummary.sumSearchExternalReported.toLocaleString()}
                      </span>
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-[11px]">
                      {databaseAnalysisSummary.searchedDatabases.map((d) => (
                        <div
                          key={d.database}
                          className="bg-slate-950/80 p-2 rounded-lg border border-slate-800/90 space-y-0.5"
                        >
                          <span className="text-slate-300 font-semibold block truncate">
                            {d.database}
                          </span>
                          <div className="text-[10px] font-mono text-slate-400">
                            Retrieved:{' '}
                            <strong className="text-teal-300">
                              {d.actuallyRetrieved.toLocaleString()}
                            </strong>
                            {d.externalReported > 0 && (
                              <> · Ext: {d.externalReported.toLocaleString()}</>
                            )}
                          </div>
                        </div>
                      ))}
                      <div className="bg-teal-950/35 p-2 rounded-lg border border-teal-600/50 space-y-0.5">
                        <span className="text-teal-200 font-bold block">
                          Sum of Searched DBs ({databaseAnalysisSummary.searchedDatabases.length})
                        </span>
                        <div className="text-[10px] font-mono text-teal-100">
                          Retrieved:{' '}
                          <strong>{databaseAnalysisSummary.sumSearchRetrieved.toLocaleString()}</strong>
                          {databaseAnalysisSummary.sumSearchExternalReported > 0 && (
                            <> · Ext: {databaseAnalysisSummary.sumSearchExternalReported.toLocaleString()}</>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </div>

            <div className="flex justify-center my-2 text-indigo-400">
              <ArrowDown className="w-5 h-5 animate-pulse" />
            </div>
          </div>

          {/* STAGE 2: DUPLICATE REMOVAL */}
          <div className="relative">
            <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
              <div className="md:col-span-8 bg-slate-900 border border-slate-800 rounded-xl p-4 text-xs">
                <span className="font-bold uppercase tracking-wider text-[11px] block text-slate-300 mb-1">
                  Records Screened by Title &amp; Abstract
                </span>
                <p className="text-sm font-bold text-emerald-400 font-mono">
                  n = {liveCounts.uniqueScreened}
                </p>
                <p className="text-[11px] text-slate-400 mt-1">
                  Original Research: <strong className="text-cyan-300 font-mono">n = {liveCounts.screenedOriginal}</strong> · Reviews: <strong className="text-amber-300 font-mono">n = {liveCounts.screenedReviews}</strong>
                </p>
              </div>

              <div className="md:col-span-4 bg-amber-950/30 border border-amber-800/60 rounded-xl p-4 text-xs space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-amber-300 uppercase tracking-wider text-[11px]">
                    Duplicates Removed
                  </span>
                  {liveCounts.duplicates > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedDiagnosticFilter('duplicates');
                        setSelectedNotPrimarySubFilter('all');
                      }}
                      className="text-[10px] font-semibold text-amber-200 underline hover:text-white cursor-pointer"
                    >
                      Inspect Cases
                    </button>
                  )}
                </div>
                <p className="text-sm font-bold text-amber-400 font-mono">
                  n = {liveCounts.duplicates}
                </p>
                {Object.keys(liveCounts.duplicateOverlapPairs).length > 0 ? (
                  <div className="space-y-0.5 pt-1 border-t border-amber-900/40 text-[10px] text-amber-200/85">
                    {Object.entries(liveCounts.duplicateOverlapPairs).map(([pair, cnt]) => (
                      <div key={pair} className="flex justify-between gap-1">
                        <span className="truncate">{pair}</span>
                        <span className="font-mono font-bold shrink-0">n = {cnt}</span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-[11px] text-amber-200/70 mt-1">
                    Cross-database duplicate records automatically tracked &amp; reported.
                  </p>
                )}
              </div>
            </div>

            <div className="flex justify-center my-2 text-indigo-400">
              <ArrowDown className="w-5 h-5 animate-pulse" />
            </div>
          </div>

          {/* STAGE 3: TITLE AND ABSTRACT SCREENING + 8-POINT DIAGNOSTIC BREAKDOWN */}
          <div className="relative">
            <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
              <div className="md:col-span-7 bg-slate-900 border border-slate-800 rounded-xl p-4 text-xs space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-white uppercase tracking-wider text-[11px]">
                    Reports Sought for Full-Text Retrieval (PRISMA 2020)
                  </span>
                  <span className="text-sm font-bold text-indigo-400 font-mono">
                    n = {liveCounts.reportsSought}
                  </span>
                </div>
                <p className="text-[11px] text-slate-300 font-mono">
                  Screened ({liveCounts.screenedCount}) − Title/Abstract Exclusions ({liveCounts.titleAbstractExcluded}) = {liveCounts.reportsSought}
                </p>
                {liveCounts.titleAbstractExcluded === 0 && liveCounts.fullTextExcluded > 0 && (
                  <p className="text-[10px] text-slate-400 leading-relaxed">
                    0 exclusions occurred at Title/Abstract; all {liveCounts.fullTextExcluded} exclusions were recorded at Full-Text Eligibility Assessment below.
                  </p>
                )}
                <div className="flex flex-wrap items-center gap-2 text-[11px]">
                  <span className="px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 font-mono">
                    Clean on all 8 checks: n = {liveCounts.cleanPassCount}
                  </span>
                  <span className="px-2 py-0.5 rounded bg-rose-500/15 border border-rose-500/30 text-rose-300 font-mono">
                    Flagged (≥1 check): n = {liveCounts.anyFlaggedCount}
                  </span>
                  <span className="text-[10px] text-slate-400 font-mono">
                    ({liveCounts.cleanPassCount} + {liveCounts.anyFlaggedCount} = {liveCounts.uniqueScreened} unique)
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-1.5 pt-1 border-t border-slate-800/80 text-[10px] font-mono">
                  <div className="px-2 py-1 rounded bg-emerald-950/40 border border-emerald-800/50 text-emerald-300 flex justify-between">
                    <span>Downloadable PDF:</span>
                    <strong>n = {liveCounts.retrievalCounts.downloadable}</strong>
                  </div>
                  <div className="px-2 py-1 rounded bg-amber-950/40 border border-amber-800/50 text-amber-300 flex justify-between">
                    <span>Needs Inst. Confirm:</span>
                    <strong>n = {liveCounts.retrievalCounts.needsInstitution}</strong>
                  </div>
                  <div className="px-2 py-1 rounded bg-rose-950/40 border border-rose-800/50 text-rose-300 flex justify-between">
                    <span>Not Accessible:</span>
                    <strong>n = {liveCounts.retrievalCounts.notAccessible}</strong>
                  </div>
                  <div className="px-2 py-1 rounded bg-slate-950 border border-slate-800 text-slate-300 flex justify-between">
                    <span>Abstract Only:</span>
                    <strong>n = {liveCounts.retrievalCounts.abstractOnly}</strong>
                  </div>
                </div>
                {liveCounts.reportsNotRetrieved > 0 && (
                  <div className="px-2.5 py-1.5 rounded bg-amber-950/40 border border-amber-700/50 text-[10px] text-amber-200 font-mono flex justify-between">
                    <span>Reports Not Retrieved (Deducted before Eligibility):</span>
                    <strong>−{liveCounts.reportsNotRetrieved}</strong>
                  </div>
                )}
              </div>

              <div className="md:col-span-5 bg-rose-950/30 border border-rose-800/60 rounded-xl p-4 text-xs space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-1 border-b border-rose-900/50 pb-1.5">
                  <span className="font-bold text-rose-300 uppercase tracking-wider text-[11px]">
                    T/A Excl. &amp; 8-Point Protocol Flags
                  </span>
                  <span className="font-bold text-rose-300 font-mono text-[11px]">
                    {liveCounts.titleAbstractExcluded} T/A excl. · {liveCounts.anyFlaggedCount} flagged
                  </span>
                </div>
                <p className="text-[10px] text-rose-200/80 leading-relaxed">
                  <strong className="text-white">{liveCounts.uniqueScreened}</strong> unique ={' '}
                  <strong className="text-emerald-300">{liveCounts.cleanPassCount}</strong> clean (0/8 checks) +{' '}
                  <strong className="text-rose-300">{liveCounts.anyFlaggedCount}</strong> with ≥1 overlapping flag (Σ {liveCounts.sumDiagnosticTagHits} total hits).
                </p>
                <div className="grid grid-cols-1 gap-0.5 text-[10px] text-rose-200/90">
                  {PRISMA_DIAGNOSTIC_CATEGORIES.map((cat) => (
                    <div key={cat.code} className="flex justify-between gap-2">
                      <span className="truncate">{cat.shortLabel}</span>
                      <span className="font-mono font-bold shrink-0">
                        n = {liveCounts.diagnosticCounts[cat.code] || 0}
                      </span>
                    </div>
                  ))}
                </div>
                <div className="pt-1.5 border-t border-rose-900/50 text-[10px] text-slate-300 font-mono flex flex-wrap gap-x-2 gap-y-0.5">
                  <span className="text-rose-200 font-semibold">Flagged Fate:</span>
                  <span>Excl: {liveCounts.reconciliation.flaggedExcluded.length}</span>
                  <span>·</span>
                  <span>Uncertain: {liveCounts.reconciliation.flaggedUncertain.length}</span>
                  <span>·</span>
                  <span className="text-emerald-300">
                    Included w/ Override/Fit: {liveCounts.reconciliation.includedWithFlags.length}
                  </span>
                  {liveCounts.reconciliation.flaggedPending.length > 0 && (
                    <>
                      <span>·</span>
                      <span>Pending: {liveCounts.reconciliation.flaggedPending.length}</span>
                    </>
                  )}
                </div>
              </div>
            </div>

            <div className="flex justify-center my-2 text-indigo-400">
              <ArrowDown className="w-5 h-5 animate-pulse" />
            </div>
          </div>

          {/* STAGE 4: FULL-TEXT ELIGIBILITY ASSESSMENT */}
          <div className="relative">
            <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
              <div className="md:col-span-6 bg-slate-900 border border-slate-800 rounded-xl p-4 text-xs space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-white uppercase tracking-wider text-[11px]">
                    Full Texts Assessed for Eligibility
                  </span>
                  <span className="text-sm font-bold text-white font-mono">
                    n = {liveCounts.fullTextAssessed}
                  </span>
                </div>
                <p className="text-[11px] text-slate-300 font-mono">
                  Reports Sought ({liveCounts.reportsSought}) − Not Retrieved ({liveCounts.reportsNotRetrieved}) = {liveCounts.fullTextAssessed}
                </p>
                <p className="text-[11px] text-slate-400">
                  Screened against predefined PICOC, methodology, year window ({project.publicationYears}), and study area ({project.geographicEligibility}).
                </p>
                <div className="pt-2 border-t border-slate-800/80 flex flex-wrap gap-1.5 text-[10px] font-mono">
                  <span className="px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-emerald-300">
                    Included: {liveCounts.includedCount}
                  </span>
                  <span className="px-2 py-0.5 rounded bg-rose-500/15 border border-rose-500/30 text-rose-300">
                    FT Excluded: {liveCounts.fullTextExcluded}
                  </span>
                  <span className="px-2 py-0.5 rounded bg-amber-500/15 border border-amber-500/30 text-amber-300">
                    Uncertain / Held: {liveCounts.uncertainCount}
                  </span>
                </div>
              </div>

              <div className="md:col-span-6 bg-rose-950/30 border border-rose-800/60 rounded-xl p-4 text-xs space-y-2">
                <div className="flex items-center justify-between border-b border-rose-900/50 pb-1.5">
                  <span className="font-bold text-rose-300 uppercase tracking-wider text-[11px]">
                    Eligibility Deductions (Exclusions + Uncertain)
                  </span>
                  <span className="font-bold text-rose-300 font-mono">
                    −{liveCounts.fullTextExcluded + liveCounts.uncertainCount} total
                  </span>
                </div>

                {/* Full-text exclusions */}
                <div className="space-y-1">
                  <div className="flex items-center justify-between text-[11px] font-semibold text-rose-200">
                    <span>1. Full-Text Exclusions</span>
                    <span className="font-mono text-rose-400">n = {liveCounts.fullTextExcluded}</span>
                  </div>
                  {Object.keys(liveCounts.exclusionReasonBreakdown).length > 0 ? (
                    <div className="space-y-1 max-h-36 overflow-y-auto pr-1">
                      {Object.entries(liveCounts.exclusionReasonBreakdown)
                        .sort((a, b) => b[1] - a[1])
                        .map(([reason, count]) => (
                          <div key={reason} className="text-[10px] text-rose-200/90 flex justify-between gap-2">
                            <span className="truncate" title={reason}>
                              • {reason}
                            </span>
                            <span className="font-mono font-bold shrink-0">n = {count}</span>
                          </div>
                        ))}
                    </div>
                  ) : (
                    <p className="text-[10px] text-rose-300/60 italic">
                      No full-text exclusions recorded.
                    </p>
                  )}
                </div>

                {/* Uncertain / Held for Review Iteration */}
                <div className="pt-1.5 border-t border-rose-900/50 space-y-1">
                  <div className="flex items-center justify-between text-[11px] font-semibold text-amber-200">
                    <span>2. Uncertain / Held for Review Iteration</span>
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-amber-300">n = {liveCounts.uncertainCount}</span>
                      {liveCounts.uncertainCount > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedDiagnosticFilter('all');
                            setSelectedNotPrimarySubFilter('all');
                            setSelectedProtocolFilter('uncertain_deducted');
                          }}
                          className="text-[10px] font-semibold text-amber-200 underline hover:text-white cursor-pointer"
                        >
                          Inspect ({liveCounts.uncertainCount})
                        </button>
                      )}
                    </div>
                  </div>
                  {liveCounts.reconciliation.uncertainDeducted.length > 0 ? (
                    <div className="space-y-1 max-h-28 overflow-y-auto pr-1">
                      {liveCounts.reconciliation.uncertainDeducted.map((u) => (
                        <div
                          key={u.article.id}
                          className="text-[10px] bg-amber-950/40 border border-amber-800/40 rounded px-2 py-1 text-amber-100/90"
                        >
                          <div className="font-semibold truncate" title={u.article.title}>
                            • {u.article.title} ({u.article.year})
                          </div>
                          <div className="text-[9px] text-amber-200/80 truncate" title={u.frameworkRationale}>
                            {u.frameworkRationale}
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-[10px] text-slate-400">
                      0 uncertain records held back from final inclusion.
                    </p>
                  )}
                </div>

                <div className="pt-1.5 border-t border-rose-900/50 text-[10px] font-mono text-emerald-200 bg-slate-950/60 px-2.5 py-1.5 rounded">
                  {liveCounts.reconciliation.stageDeductionEquation}
                </div>
              </div>
            </div>

            <div className="flex justify-center my-2 text-indigo-400">
              <ArrowDown className="w-5 h-5 animate-pulse" />
            </div>
          </div>

          {/* STAGE 5: INCLUDED STUDIES */}
          <div className="bg-gradient-to-r from-emerald-950/60 to-slate-900 border-2 border-emerald-500 rounded-xl p-5 text-xs shadow-lg space-y-3">
            <div className="flex items-center justify-between border-b border-emerald-900/60 pb-2">
              <span className="flex items-center gap-2 text-sm font-bold text-emerald-300 uppercase tracking-wider">
                <CheckCircle className="w-5 h-5 text-emerald-400" />
                Included in the Systematic Review
              </span>
              <span className="text-base font-bold text-emerald-400 font-mono">
                Total n = {liveCounts.includedCount}
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
              <div className="bg-slate-950/80 p-3 rounded-lg border border-emerald-900/40">
                <span className="text-slate-400 block text-[11px] flex items-center gap-1">
                  <FileCheck2 className="w-3.5 h-3.5 text-cyan-400" />
                  <span>Paper Type Classification</span>
                </span>
                <div className="mt-1 space-y-0.5 font-mono">
                  <div className="flex justify-between text-cyan-300 font-bold">
                    <span>Original Research:</span>
                    <span>n = {liveCounts.includedOriginal}</span>
                  </div>
                  <div className="flex justify-between text-amber-300 font-bold">
                    <span>Review Papers:</span>
                    <span>n = {liveCounts.includedReviews}</span>
                  </div>
                </div>
              </div>

              <div
                onClick={() => onOpenSynthesis?.('qualitative')}
                className={`bg-slate-950/80 p-3 rounded-lg border border-emerald-900/40 ${
                  onOpenSynthesis ? 'cursor-pointer hover:border-indigo-400/60 transition' : ''
                }`}
              >
                <span className="text-slate-400 block text-[11px]">Qualitative Synthesis</span>
                <span className="text-sm font-bold text-white font-mono">
                  n = {liveCounts.includedCount} Studies
                </span>
                <p className="text-[10px] text-slate-500 mt-0.5">
                  Extracted into evidence tables &amp; thematic matrix.
                </p>
              </div>

              <div
                onClick={() => onOpenSynthesis?.('quantitative')}
                className={`bg-slate-950/80 p-3 rounded-lg border border-emerald-900/40 ${
                  onOpenSynthesis ? 'cursor-pointer hover:border-teal-400/60 transition' : ''
                }`}
              >
                <span className="text-slate-400 block text-[11px]">Quantitative Synthesis / Meta-Analysis</span>
                <span className="text-sm font-bold text-white font-mono">
                  n = {
                    project.workbenchState?.quantSynthesis?.lastMetaAnalysis?.pooledAvailable
                      ? project.workbenchState.quantSynthesis.lastMetaAnalysis.k
                      : project.articles.filter((a) => a.includedInQuantitativeSynthesis).length
                  } Studies
                </span>
                <p className="text-[10px] text-slate-500 mt-0.5">
                  Comparable empirical metrics, forest/funnel plots &amp; FE/RE pooling.
                </p>
              </div>
            </div>

            {Object.keys(liveCounts.includedDbCounts).length > 0 && (
              <div className="bg-slate-950/70 p-3 rounded-lg border border-emerald-900/40 flex flex-wrap items-center gap-2 text-[11px]">
                <span className="text-slate-400 font-semibold">Included Studies Found In:</span>
                {Object.entries(liveCounts.includedDbCounts).map(([db, c]) => (
                  <span
                    key={db}
                    className="px-2 py-0.5 rounded bg-slate-900 border border-slate-800 text-emerald-300 font-mono"
                  >
                    {db}: n = {c}
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* 8-Point PRISMA Diagnostic Cards & Interactive Per-Article Screening Audit */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6 space-y-5 shadow-sm">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 border-b border-slate-800 pb-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <ShieldAlert className="w-5 h-5 text-rose-400" />
              <h3 className="text-sm sm:text-base font-bold text-white">
                Protocol-Adaptive PRISMA Exclusion Diagnostics &amp; Code Detail Inspector
              </h3>
            </div>
            <p className="text-xs text-slate-400">
              Automatically screens every record against <strong className="text-slate-200">{project.title}</strong> ({project.publicationYears} · {project.geographicEligibility}). Click any category card below to filter records and inspect Code &amp; Detail Analysis.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <button
              onClick={() => {
                setSelectedDiagnosticFilter('all');
                setSelectedNotPrimarySubFilter('all');
              }}
              className={`px-3 py-1.5 rounded-lg font-semibold border transition cursor-pointer ${
                selectedDiagnosticFilter === 'all'
                  ? 'bg-indigo-600 text-white border-indigo-500'
                  : 'bg-slate-950 text-slate-400 border-slate-800 hover:text-white'
              }`}
            >
              All Unique ({liveCounts.uniqueScreened})
            </button>
            <button
              onClick={() => {
                setSelectedDiagnosticFilter('flagged');
                setSelectedNotPrimarySubFilter('all');
              }}
              className={`px-3 py-1.5 rounded-lg font-semibold border transition cursor-pointer ${
                selectedDiagnosticFilter === 'flagged'
                  ? 'bg-rose-600 text-white border-rose-500'
                  : 'bg-slate-950 text-rose-300 border-slate-800 hover:border-rose-500/50'
              }`}
            >
              Flagged ({liveCounts.anyFlaggedCount})
            </button>
            <button
              onClick={() => {
                setSelectedDiagnosticFilter('clean');
                setSelectedNotPrimarySubFilter('all');
              }}
              className={`px-3 py-1.5 rounded-lg font-semibold border transition cursor-pointer ${
                selectedDiagnosticFilter === 'clean'
                  ? 'bg-emerald-600 text-white border-emerald-500'
                  : 'bg-slate-950 text-emerald-300 border-slate-800 hover:border-emerald-500/50'
              }`}
            >
              Clean Pass ({liveCounts.cleanPassCount})
            </button>
            <button
              onClick={() => {
                setSelectedDiagnosticFilter('duplicates');
                setSelectedNotPrimarySubFilter('all');
              }}
              className={`px-3 py-1.5 rounded-lg font-semibold border transition cursor-pointer ${
                selectedDiagnosticFilter === 'duplicates'
                  ? 'bg-amber-600 text-white border-amber-500'
                  : 'bg-slate-950 text-amber-300 border-slate-800 hover:border-amber-500/50'
              }`}
            >
              Duplicates ({liveCounts.duplicates})
            </button>
          </div>
        </div>

        {/* 8 PRISMA Diagnostic Category Filter Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {PRISMA_DIAGNOSTIC_CATEGORIES.map((cat) => {
            const count = liveCounts.diagnosticCounts[cat.code] || 0;
            const active = selectedDiagnosticFilter === cat.code;
            return (
              <button
                key={cat.code}
                onClick={() => {
                  setSelectedDiagnosticFilter(active ? 'all' : cat.code);
                  setSelectedNotPrimarySubFilter('all');
                }}
                className={`text-left p-3.5 rounded-xl border transition cursor-pointer flex flex-col justify-between gap-2 ${
                  active
                    ? 'bg-rose-950/50 border-rose-500 ring-1 ring-rose-500/40'
                    : count > 0
                    ? 'bg-slate-950 border-rose-900/50 hover:border-rose-500/60'
                    : 'bg-slate-950 border-slate-800 hover:border-slate-700'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <span className="text-xs font-bold text-white leading-snug">{cat.shortLabel}</span>
                  <span
                    className={`px-2 py-0.5 rounded font-mono text-xs font-bold shrink-0 ${
                      count > 0
                        ? 'bg-rose-500/20 text-rose-300 border border-rose-500/30'
                        : 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/20'
                    }`}
                  >
                    n = {count}
                  </span>
                </div>
                <p className="text-[10px] text-slate-400 leading-relaxed">{cat.description}</p>
              </button>
            );
          })}
        </div>

        {/* Non-Primary Research Sub-Type Breakdown Bar */}
        <div className="bg-slate-950 border border-slate-800 rounded-xl p-3.5 flex flex-wrap items-center gap-2 text-[11px]">
          <span className="font-bold text-amber-300 flex items-center gap-1.5 mr-1">
            <Filter className="w-3.5 h-3.5" />
            Not Primary Research Breakdown:
          </span>
          {(Object.keys(NOT_PRIMARY_SUBTYPE_LABELS) as NotPrimarySubType[]).map((subKey) => {
            const subCount = liveCounts.notPrimarySubCounts[subKey] || 0;
            const isSubActive =
              selectedDiagnosticFilter === 'not_primary_research' &&
              selectedNotPrimarySubFilter === subKey;
            return (
              <button
                key={subKey}
                onClick={() => {
                  if (isSubActive) {
                    setSelectedNotPrimarySubFilter('all');
                  } else {
                    setSelectedDiagnosticFilter('not_primary_research');
                    setSelectedNotPrimarySubFilter(subKey);
                  }
                }}
                className={`px-2.5 py-1 rounded-lg font-mono transition border cursor-pointer ${
                  isSubActive
                    ? 'bg-amber-600 text-white border-amber-500'
                    : subCount > 0
                    ? 'bg-amber-500/15 text-amber-300 border-amber-500/30 hover:bg-amber-500/25'
                    : 'bg-slate-900 text-slate-400 border-slate-800 hover:text-white'
                }`}
              >
                {NOT_PRIMARY_SUBTYPE_LABELS[subKey]}: n = {subCount}
              </button>
            );
          })}
        </div>

        {/* Multi-Scale Geographic Eligibility & Interpretive PRISMA Outcome Panel */}
        <div className="bg-slate-950 border border-teal-800/60 rounded-2xl p-4 space-y-3">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-2 border-b border-slate-800 pb-3">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <Globe className="w-4 h-4 text-teal-400" />
                <h4 className="text-xs font-bold text-white uppercase tracking-wider">
                  Multi-Scale Geographic Eligibility Sensing (PRISMA Spatial Report)
                </h4>
                <span className="px-2 py-0.5 rounded bg-teal-500/15 text-teal-300 border border-teal-500/30 text-[10px] font-mono">
                  Target: {project.geographicEligibility || 'Global'}
                  {project.geographicTargetScale && project.geographicTargetScale !== 'any'
                    ? ` · ${project.geographicTargetScale.toUpperCase()} tier`
                    : ''}
                </span>
              </div>
              <p className="text-[11px] text-slate-300 leading-relaxed">
                {geoOutcomeSummary.interpretiveNarrative}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {onUpdateProject && (
                <button
                  type="button"
                  onClick={() => setShowGeoEditor((v) => !v)}
                  className={`px-3 py-1.5 rounded-lg text-[11px] font-semibold inline-flex items-center gap-1.5 cursor-pointer border transition ${
                    showGeoEditor
                      ? 'bg-teal-600 text-white border-teal-500'
                      : 'bg-slate-900 hover:bg-slate-800 text-teal-300 border-teal-700/60'
                  }`}
                >
                  <Edit3 className="w-3.5 h-3.5" />
                  <span>{showGeoEditor ? 'Hide Area & Map Selector' : 'Select Area / Import Map'}</span>
                </button>
              )}
              {selectedGeoTierFilter !== 'all' && (
                <button
                  type="button"
                  onClick={() => setSelectedGeoTierFilter('all')}
                  className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-teal-300 border border-slate-700 text-[11px] font-semibold cursor-pointer"
                >
                  Show All Spatial Scales
                </button>
              )}
            </div>
          </div>

          {showGeoEditor && onUpdateProject && (
            <div className="bg-slate-900/90 border border-teal-700/40 rounded-xl p-3.5">
              <GeographicEligibilitySelector
                compact
                geographicEligibility={project.geographicEligibility || ''}
                geographicTargetScale={project.geographicTargetScale || 'any'}
                geographicSelections={project.geographicSelections}
                studyAreaBoundary={project.studyAreaBoundary}
                onChange={(patch) =>
                  onUpdateProject({
                    ...project,
                    geographicEligibility: patch.geographicEligibility,
                    geographicTargetScale: patch.geographicTargetScale,
                    geographicSelections: patch.geographicSelections,
                    studyAreaBoundary: patch.studyAreaBoundary,
                  })
                }
              />
            </div>
          )}

          {/* Interpretive Verdict Summary Pills */}
          <div className="flex flex-wrap items-center gap-2 text-[10px] font-mono">
            <span className="px-2.5 py-1 rounded-lg bg-emerald-500/15 border border-emerald-500/30 text-emerald-300">
              Eligible Total: n = {geoOutcomeSummary.eligibleCount}
            </span>
            <span className="px-2.5 py-1 rounded-lg bg-cyan-500/15 border border-cyan-500/30 text-cyan-300">
              Sub-Scale Contained (Watershed/Woreda/Zonal/Regional): n = {geoOutcomeSummary.subscaleContainedCount}
            </span>
            <span className="px-2.5 py-1 rounded-lg bg-indigo-500/15 border border-indigo-500/30 text-indigo-300">
              Exact / Global Scope: n = {geoOutcomeSummary.exactMatchCount + geoOutcomeSummary.globalScopeCount}
            </span>
            <span className="px-2.5 py-1 rounded-lg bg-rose-500/15 border border-rose-500/30 text-rose-300">
              Out-of-Area / Scale Mismatch: n = {geoOutcomeSummary.outOfAreaCount + geoOutcomeSummary.scaleMismatchCount}
            </span>
            <span className="px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-800 text-slate-400">
              Unspecified Locality: n = {geoOutcomeSummary.unspecifiedCount}
            </span>
          </div>

          {/* 8 Spatial Scale Tiers (Globally -> Continental -> Country -> Regional -> Zonal -> Woreda -> Watershed -> Unspecified) */}
          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-2">
            {geoOutcomeSummary.tierBreakdown.map((tierItem) => {
              const isActive = selectedGeoTierFilter === tierItem.tier;
              return (
                <button
                  key={tierItem.tier}
                  type="button"
                  onClick={() =>
                    setSelectedGeoTierFilter(isActive ? 'all' : tierItem.tier)
                  }
                  className={`text-left p-2.5 rounded-xl border transition cursor-pointer flex flex-col justify-between gap-1.5 ${
                    isActive
                      ? 'bg-teal-950/60 border-teal-400 ring-1 ring-teal-400/40'
                      : tierItem.count > 0
                      ? 'bg-slate-900 border-slate-700 hover:border-teal-500/60'
                      : 'bg-slate-900/40 border-slate-800/80 opacity-75 hover:opacity-100'
                  }`}
                  title={
                    tierItem.topPlaces.length > 0
                      ? `Detected ${tierItem.shortLabel} places: ${tierItem.topPlaces.map((p) => `${p.name} (${p.count})`).join(', ')}`
                      : tierItem.label
                  }
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-[11px] font-bold text-white truncate">
                      {tierItem.shortLabel}
                    </span>
                    <span
                      className={`px-1.5 py-0.5 rounded font-mono text-[10px] font-bold ${
                        tierItem.count > 0
                          ? 'bg-teal-500/20 text-teal-300'
                          : 'bg-slate-800 text-slate-500'
                      }`}
                    >
                      {tierItem.count}
                    </span>
                  </div>
                  <div className="text-[10px] text-slate-400 truncate">
                    {tierItem.topPlaces.length > 0
                      ? tierItem.topPlaces
                          .slice(0, 2)
                          .map((p) => p.name)
                          .join(', ')
                      : `${tierItem.percentage}% of unique`}
                  </div>
                  {tierItem.mismatchCount > 0 && (
                    <span className="text-[9px] font-mono text-rose-300">
                      {tierItem.mismatchCount} flagged
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {/* PRISMA 8-Point Protocol vs. Screening Framework (PICOC & Reviewer Decisions) Reconciliation */}
        <div className="bg-slate-950 border border-indigo-500/35 rounded-2xl p-4 space-y-3">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2 border-b border-slate-800 pb-3">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-indigo-400" />
                <h4 className="text-xs font-bold text-white uppercase tracking-wider">
                  PRISMA 8-Point Protocol vs. Screening Framework Reconciliation
                </h4>
                <span className="px-2 py-0.5 rounded bg-indigo-500/15 text-indigo-300 border border-indigo-500/30 text-[10px] font-mono">
                  Clean ({liveCounts.cleanPassCount}) vs Final Included ({liveCounts.includedCount})
                </span>
              </div>
              <p className="text-[11px] text-slate-300 leading-relaxed">
                Explains exact study-level reconciliation between automated 8-point PRISMA diagnostic flags and final Screening Framework verdicts (PICOC alignment, concept criteria, and manual reviewer overrides).
              </p>
            </div>
            <div className="px-3 py-1.5 rounded-lg bg-slate-900 border border-slate-800 text-[10px] font-mono text-emerald-300 shrink-0">
              {liveCounts.reconciliation.cleanPassGapEquation}
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-3 text-xs">
            {/* Column 1: Clean on all 8 checks & Included */}
            <div className="bg-slate-900/90 border border-emerald-800/50 rounded-xl p-3 space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="font-bold text-emerald-300 text-[11px]">
                  Clean on 8 Checks &amp; Included
                </span>
                <span className="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 font-mono font-bold text-[11px]">
                  n = {liveCounts.reconciliation.includedClean.length}
                </span>
              </div>
              <p className="text-[10px] text-slate-400 leading-relaxed">
                Zero PRISMA diagnostic warnings (0/8 flags) AND approved by the Screening Framework.
                {liveCounts.reconciliation.cleanButExcluded.length +
                  liveCounts.reconciliation.cleanButUncertain.length +
                  liveCounts.reconciliation.cleanButPending.length >
                  0 && (
                  <>
                    {' '}
                    ({liveCounts.reconciliation.cleanButExcluded.length} clean excluded,{' '}
                    {liveCounts.reconciliation.cleanButUncertain.length} clean uncertain,{' '}
                    {liveCounts.reconciliation.cleanButPending.length} clean pending.)
                  </>
                )}
              </p>
              {liveCounts.reconciliation.cleanButExcluded.length +
                liveCounts.reconciliation.cleanButUncertain.length +
                liveCounts.reconciliation.cleanButPending.length >
                0 && (
                <button
                  type="button"
                  onClick={() => {
                    setSelectedDiagnosticFilter('all');
                    setSelectedNotPrimarySubFilter('all');
                    setSelectedProtocolFilter('clean_not_included');
                  }}
                  className="text-[10px] font-semibold text-amber-300 underline hover:text-white cursor-pointer"
                >
                  Inspect Clean-Pass Not Included (
                  {liveCounts.reconciliation.cleanButExcluded.length +
                    liveCounts.reconciliation.cleanButUncertain.length +
                    liveCounts.reconciliation.cleanButPending.length}
                  )
                </button>
              )}
            </div>

            {/* Column 2: Included Despite 1+ PRISMA Flag(s) */}
            <div className="bg-slate-900/90 border border-indigo-700/60 rounded-xl p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="font-bold text-indigo-300 text-[11px]">
                  Included Despite PRISMA Flag(s)
                </span>
                <div className="flex items-center gap-2">
                  <span className="px-2 py-0.5 rounded bg-indigo-500/20 text-indigo-200 font-mono font-bold text-[11px]">
                    n = {liveCounts.reconciliation.includedWithFlags.length}
                  </span>
                  {liveCounts.reconciliation.includedWithFlags.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedDiagnosticFilter('all');
                        setSelectedNotPrimarySubFilter('all');
                        setSelectedProtocolFilter('included_with_flags');
                      }}
                      className="text-[10px] font-semibold text-indigo-300 underline hover:text-white cursor-pointer"
                    >
                      Inspect All
                    </button>
                  )}
                </div>
              </div>
              {liveCounts.reconciliation.includedWithFlags.length > 0 ? (
                <div className="space-y-1.5 max-h-40 overflow-y-auto pr-1">
                  {liveCounts.reconciliation.includedWithFlags.map((item) => (
                    <div
                      key={item.article.id}
                      className="bg-slate-950 border border-slate-800 rounded-lg p-2 text-[10px] space-y-1"
                    >
                      <div className="flex items-start justify-between gap-1.5">
                        <span className="font-semibold text-white truncate" title={item.article.title}>
                          {item.article.title} ({item.article.year})
                        </span>
                        <button
                          type="button"
                          onClick={() => setDetailArticleId(item.article.id)}
                          className="text-[9px] text-indigo-300 underline shrink-0 cursor-pointer"
                        >
                          Evidence
                        </button>
                      </div>
                      <div className="flex flex-wrap gap-1">
                        {item.triggeredFlagLabels.map((lbl) => (
                          <span
                            key={lbl}
                            className="px-1.5 py-0.2 rounded bg-rose-500/15 text-rose-300 border border-rose-500/25 text-[9px]"
                          >
                            PRISMA Flag: {lbl}
                          </span>
                        ))}
                      </div>
                      <p className="text-[9px] text-emerald-300/90 leading-snug">
                        {item.frameworkRationale}
                        {item.hasAccessOrMetadataOnlyFlags
                          ? ' (Retrieval/metadata availability warning; topic matches PICOC.)'
                          : ''}
                      </p>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-[10px] text-slate-400">
                  All included studies passed all 8 PRISMA checks with zero flags.
                </p>
              )}
            </div>

            {/* Column 3: Deducted at Eligibility (Uncertain / Held) */}
            <div className="bg-slate-900/90 border border-amber-700/60 rounded-xl p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="font-bold text-amber-300 text-[11px]">
                  Deducted as Uncertain / Held
                </span>
                <div className="flex items-center gap-2">
                  <span className="px-2 py-0.5 rounded bg-amber-500/20 text-amber-200 font-mono font-bold text-[11px]">
                    n = {liveCounts.reconciliation.uncertainDeducted.length}
                  </span>
                  {liveCounts.reconciliation.uncertainDeducted.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedDiagnosticFilter('all');
                        setSelectedNotPrimarySubFilter('all');
                        setSelectedProtocolFilter('uncertain_deducted');
                      }}
                      className="text-[10px] font-semibold text-amber-300 underline hover:text-white cursor-pointer"
                    >
                      Inspect All
                    </button>
                  )}
                </div>
              </div>
              {liveCounts.reconciliation.uncertainDeducted.length > 0 ? (
                <div className="space-y-1.5 max-h-40 overflow-y-auto pr-1">
                  {liveCounts.reconciliation.uncertainDeducted.map((item) => (
                    <div
                      key={item.article.id}
                      className="bg-slate-950 border border-slate-800 rounded-lg p-2 text-[10px] space-y-1"
                    >
                      <div className="flex items-start justify-between gap-1.5">
                        <span className="font-semibold text-white truncate" title={item.article.title}>
                          {item.article.title} ({item.article.year})
                        </span>
                        <button
                          type="button"
                          onClick={() => setDetailArticleId(item.article.id)}
                          className="text-[9px] text-amber-300 underline shrink-0 cursor-pointer"
                        >
                          Inspect
                        </button>
                      </div>
                      <p className="text-[9px] text-amber-200/90 leading-snug">
                        {item.frameworkRationale}
                      </p>
                      {item.triggeredFlagLabels.length > 0 && (
                        <div className="flex flex-wrap gap-1">
                          {item.triggeredFlagLabels.map((lbl) => (
                            <span
                              key={lbl}
                              className="px-1.5 py-0.2 rounded bg-rose-500/15 text-rose-300 border border-rose-500/25 text-[9px]"
                            >
                              {lbl}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-[10px] text-slate-400">
                  No assessed records are pending in Uncertain / Review Iteration status.
                </p>
              )}
            </div>
          </div>
        </div>

        {/* Search & PRISMA Protocol Iteration Filter Bar */}
        <div className="space-y-3">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
              <span className="text-slate-400 font-semibold mr-1">PRISMA Decision / Iteration:</span>
              {(
                [
                  { id: 'all', label: 'All Records' },
                  { id: 'included', label: `PRISMA Included (${liveCounts.includedCount})` },
                  {
                    id: 'included_with_flags',
                    label: `Included w/ Flags (${liveCounts.reconciliation.includedWithFlags.length})`,
                  },
                  {
                    id: 'uncertain_deducted',
                    label: `Uncertain / Deducted (${liveCounts.reconciliation.uncertainDeducted.length})`,
                  },
                  {
                    id: 'clean_not_included',
                    label: `Clean Not Included (${
                      liveCounts.reconciliation.cleanButExcluded.length +
                      liveCounts.reconciliation.cleanButUncertain.length +
                      liveCounts.reconciliation.cleanButPending.length
                    })`,
                  },
                  { id: 'excluded_archived', label: 'PRISMA Excluded (Preserved)' },
                  { id: 'needs_iteration', label: 'Review Iteration / Uncertain' },
                  { id: 'has_iterations', label: 'Has Iteration Log' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setSelectedProtocolFilter(tab.id)}
                  className={`px-2.5 py-1 rounded-lg font-semibold border transition cursor-pointer ${
                    selectedProtocolFilter === tab.id
                      ? 'bg-teal-600 text-white border-teal-500'
                      : 'bg-slate-950 text-slate-300 border-slate-800 hover:border-slate-700'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
            <span className="text-[10px] text-slate-400 font-mono">
              Showing {filteredAuditArticles.length} records (Non-destructive: excluded studies remain archived &amp; inspectable)
            </span>
          </div>

          <div className="relative">
            <Search className="w-4 h-4 text-slate-500 absolute left-3.5 top-2.5 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter PRISMA records by title, author, year, database, or exclusion flag..."
              className="w-full bg-slate-950 border border-slate-800 rounded-xl pl-10 pr-4 py-2 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-indigo-500"
            />
          </div>

          <div className="overflow-x-auto rounded-xl border border-slate-800">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="bg-slate-950 border-b border-slate-800 text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
                  <th className="py-3 px-3">Study / Year</th>
                  <th className="py-3 px-3">Type &amp; Database</th>
                  <th className="py-3 px-3">PRISMA Protocol &amp; Iterations</th>
                  <th className="py-3 px-3">PRISMA Retrieval / Access</th>
                  <th className="py-3 px-3">Detected PRISMA 8-Point Flags</th>
                  <th className="py-3 px-3">Protocol Fit</th>
                  <th className="py-3 px-3 text-right">Detail &amp; Code</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80 bg-slate-950/40">
                {filteredAuditArticles.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-8 text-center text-xs text-slate-400">
                      No records match the active PRISMA diagnostic filter.
                    </td>
                  </tr>
                ) : (
                  filteredAuditArticles.map((art) => {
                    const analysis = analysisMap.get(art.id)!;
                    const diag = analysis.prismaDiagnostics;
                    const detectedFlags = diag.flags.filter((f) => f.detected);
                    const effectiveAccess = art.institutionConfirmed
                      ? 'downloadable'
                      : art.accessStatus ||
                        (diag.detectedCodes.includes('not_accessible')
                          ? 'not_accessible'
                          : diag.detectedCodes.includes('abstract_only')
                          ? 'abstract_only'
                          : art.pdfUrl || art.openAccessUrl || art.fullText
                          ? 'downloadable'
                          : 'needs_institution_confirmation');

                    return (
                      <tr key={art.id} className="hover:bg-slate-950/80 transition">
                        <td className="py-3 px-3 max-w-[270px] space-y-1">
                          <p className="font-semibold text-white truncate" title={art.title}>
                            {art.title}
                          </p>
                          <p className="text-[10px] text-slate-400 truncate">
                            {art.authors?.slice(0, 2).join(', ')} ({art.year}) ·{' '}
                            <span className="italic">{art.journal}</span>
                          </p>
                          <div className="flex flex-wrap items-center gap-1 pt-0.5">
                            <span
                              className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[9px] font-mono border ${
                                analysis.geographicAssessment.isEligible
                                  ? 'bg-teal-500/10 text-teal-300 border-teal-500/30'
                                  : 'bg-rose-500/15 text-rose-300 border-rose-500/30'
                              }`}
                              title={analysis.geographicAssessment.interpretiveSummary}
                            >
                              <MapPin className="w-2.5 h-2.5 shrink-0" />
                              <span className="truncate max-w-[190px]">
                                {analysis.geographicAssessment.detectedScaleLabel}:{' '}
                                {analysis.geographicAssessment.primaryPlaceLabel}
                              </span>
                            </span>
                          </div>
                        </td>

                        <td className="py-3 px-3 whitespace-nowrap">
                          <div className="space-y-1">
                            <span
                              className={`inline-block px-2 py-0.5 rounded text-[10px] font-bold ${
                                analysis.paperType.category === 'Review'
                                  ? 'bg-amber-500/20 text-amber-300 border border-amber-500/30'
                                  : 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/30'
                              }`}
                            >
                              {analysis.paperType.category}
                            </span>
                            <span className="block text-[10px] text-slate-400 font-mono">
                              {analysis.sourceProvenance.database}
                            </span>
                          </div>
                        </td>

                        <td className="py-3 px-3 min-w-[230px]">
                          <div className="space-y-1.5">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span
                                className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                                  art.decision === 'include'
                                    ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                                    : art.decision === 'exclude'
                                    ? 'bg-rose-500/20 text-rose-300 border border-rose-500/30'
                                    : 'bg-amber-500/20 text-amber-300 border border-amber-500/30'
                                }`}
                              >
                                {art.decision === 'include'
                                  ? 'PRISMA Included'
                                  : art.decision === 'exclude'
                                  ? 'Excluded (Preserved)'
                                  : art.prismaProtocolStatus === 'needs_iteration'
                                  ? 'Review Iteration'
                                  : art.decision}
                              </span>
                              {Array.isArray(art.reviewIterations) && art.reviewIterations.length > 0 && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setExpandedIterationArticleId(
                                      expandedIterationArticleId === art.id ? null : art.id
                                    )
                                  }
                                  className="px-1.5 py-0.5 rounded bg-indigo-500/15 hover:bg-indigo-500/25 text-indigo-300 border border-indigo-500/30 text-[10px] font-mono inline-flex items-center gap-1 cursor-pointer"
                                  title="Inspect review iteration history"
                                >
                                  <History className="w-2.5 h-2.5" />
                                  Iter #{art.reviewIterations.length}
                                </button>
                              )}
                            </div>

                            {onUpdateArticle && (
                              <div className="space-y-1">
                                <div className="flex flex-wrap items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      handlePrismaIterationAction(
                                        art,
                                        'include',
                                        'included',
                                        'Verified eligible & included in PRISMA protocol'
                                      )
                                    }
                                    className={`px-1.5 py-0.5 rounded text-[10px] font-semibold border cursor-pointer transition inline-flex items-center gap-0.5 ${
                                      art.decision === 'include'
                                        ? 'bg-emerald-600 text-white border-emerald-500'
                                        : 'bg-slate-900 hover:bg-emerald-950/60 text-emerald-300 border-slate-700'
                                    }`}
                                    title="Include in PRISMA Protocol"
                                  >
                                    <Check className="w-2.5 h-2.5" /> Include
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      handlePrismaIterationAction(
                                        art,
                                        'exclude',
                                        'excluded_archived',
                                        diag.primaryExclusionSummary ||
                                          art.decisionReason ||
                                          'Excluded from PRISMA synthesis (data preserved)'
                                      )
                                    }
                                    className={`px-1.5 py-0.5 rounded text-[10px] font-semibold border cursor-pointer transition inline-flex items-center gap-0.5 ${
                                      art.decision === 'exclude'
                                        ? 'bg-rose-600 text-white border-rose-500'
                                        : 'bg-slate-900 hover:bg-rose-950/60 text-rose-300 border-slate-700'
                                    }`}
                                    title="Exclude in PRISMA (never deletes data)"
                                  >
                                    <XCircle className="w-2.5 h-2.5" /> Exclude
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      handlePrismaIterationAction(
                                        art,
                                        'uncertain',
                                        'needs_iteration',
                                        'Flagged for next review iteration / team re-check'
                                      )
                                    }
                                    className={`px-1.5 py-0.5 rounded text-[10px] font-semibold border cursor-pointer transition inline-flex items-center gap-0.5 ${
                                      art.prismaProtocolStatus === 'needs_iteration' || art.decision === 'uncertain'
                                        ? 'bg-amber-600 text-white border-amber-500'
                                        : 'bg-slate-900 hover:bg-amber-950/60 text-amber-300 border-slate-700'
                                    }`}
                                    title="Send to Review Iteration rather than deleting"
                                  >
                                    <RotateCcw className="w-2.5 h-2.5" /> Iterate
                                  </button>
                                </div>
                                <input
                                  type="text"
                                  value={iterationNoteDrafts[art.id] || ''}
                                  onChange={(e) =>
                                    setIterationNoteDrafts((prev) => ({
                                      ...prev,
                                      [art.id]: e.target.value,
                                    }))
                                  }
                                  placeholder="Optional iteration / exclusion note..."
                                  className="w-full bg-slate-900/90 border border-slate-800 focus:border-indigo-500 rounded px-2 py-0.5 text-[10px] text-slate-200 placeholder:text-slate-600 focus:outline-none"
                                />
                              </div>
                            )}

                            {expandedIterationArticleId === art.id &&
                              Array.isArray(art.reviewIterations) &&
                              art.reviewIterations.length > 0 && (
                                <div className="bg-slate-900 border border-indigo-500/30 rounded-lg p-2 space-y-1 text-[10px]">
                                  <span className="font-bold text-indigo-300 block">
                                    Iteration Audit Log:
                                  </span>
                                  {art.reviewIterations
                                    .slice()
                                    .reverse()
                                    .map((it) => (
                                      <div key={it.id} className="border-t border-slate-800 pt-1 text-slate-300">
                                        <span className="font-mono text-teal-300">#{it.iterationNumber}</span>{' '}
                                        <span>
                                          {it.previousDecision} → <strong>{it.newDecision}</strong>
                                        </span>
                                        <p className="text-slate-400 truncate" title={it.reason}>
                                          {it.reason}
                                        </p>
                                      </div>
                                    ))}
                                </div>
                              )}
                          </div>
                        </td>

                        <td className="py-3 px-3 whitespace-nowrap">
                          <div className="space-y-1">
                            <span
                              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold ${
                                effectiveAccess === 'downloadable'
                                  ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                                  : effectiveAccess === 'needs_institution_confirmation'
                                  ? 'bg-amber-500/15 text-amber-300 border border-amber-500/30'
                                  : effectiveAccess === 'not_accessible'
                                  ? 'bg-rose-500/15 text-rose-300 border border-rose-500/30'
                                  : 'bg-slate-800 text-slate-300 border border-slate-700'
                              }`}
                            >
                              {effectiveAccess === 'downloadable' && <FileCheck2 className="w-3 h-3" />}
                              {effectiveAccess === 'needs_institution_confirmation' && (
                                <Building2 className="w-3 h-3" />
                              )}
                              {effectiveAccess === 'not_accessible' && <Lock className="w-3 h-3" />}
                              <span>
                                {art.institutionConfirmed
                                  ? 'Inst. Confirmed'
                                  : effectiveAccess === 'downloadable'
                                  ? 'Downloadable PDF'
                                  : effectiveAccess === 'needs_institution_confirmation'
                                  ? 'Needs Inst. Confirm'
                                  : effectiveAccess === 'not_accessible'
                                  ? 'Not Accessible'
                                  : 'Abstract Only'}
                              </span>
                            </span>
                            {onUpdateArticle && (
                              <div className="flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => {
                                    const nextConfirmed = !art.institutionConfirmed;
                                    onUpdateArticle({
                                      ...art,
                                      institutionConfirmed: nextConfirmed,
                                      accessStatus: nextConfirmed
                                        ? 'downloadable'
                                        : 'needs_institution_confirmation',
                                    });
                                    showToast(
                                      nextConfirmed
                                        ? `Confirmed institutional access for "${art.title.slice(0, 35)}..."`
                                        : `Reset institutional confirmation for "${art.title.slice(0, 35)}..."`
                                    );
                                  }}
                                  className="px-1.5 py-0.5 rounded bg-slate-900 hover:bg-slate-800 text-[10px] text-amber-300 border border-slate-800 cursor-pointer"
                                  title="Toggle institutional access confirmation for PRISMA 2020"
                                >
                                  {art.institutionConfirmed ? 'Undo Inst.' : 'Confirm Inst.'}
                                </button>
                                {(art.pdfUrl || art.openAccessUrl) && (
                                  <a
                                    href={art.pdfUrl || art.openAccessUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="px-1.5 py-0.5 rounded bg-slate-900 hover:bg-slate-800 text-[10px] text-emerald-300 border border-slate-800 inline-flex items-center gap-0.5"
                                    title="Open PDF / Open-Access source"
                                  >
                                    <ExternalLink className="w-2.5 h-2.5" /> PDF
                                  </a>
                                )}
                              </div>
                            )}
                          </div>
                        </td>

                        <td className="py-3 px-3 max-w-[320px] space-y-1">
                          {detectedFlags.length === 0 ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-semibold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                              <ShieldCheck className="w-3 h-3" />
                              Passes all 8 protocol checks
                            </span>
                          ) : (
                            <div className="flex flex-wrap gap-1">
                              {detectedFlags.map((flag) => (
                                <span
                                  key={flag.code}
                                  title={flag.reason}
                                  className="px-2 py-0.5 rounded text-[10px] font-semibold bg-rose-500/20 text-rose-300 border border-rose-500/30"
                                >
                                  {flag.notPrimarySubLabel
                                    ? `${flag.shortLabel}: ${flag.notPrimarySubLabel}`
                                    : flag.shortLabel}
                                </span>
                              ))}
                            </div>
                          )}
                          {(art.reviewerNotes || art.decisionReason || art.aiReason) && (
                            <p
                              className={`text-[10px] leading-snug line-clamp-2 ${
                                art.decision === 'include'
                                  ? 'text-emerald-300/85'
                                  : art.decision === 'uncertain'
                                  ? 'text-amber-200/85'
                                  : 'text-slate-400'
                              }`}
                              title={art.reviewerNotes || art.decisionReason || art.aiReason}
                            >
                              {art.manualOverride ? 'Manual Override: ' : 'Framework: '}
                              {art.reviewerNotes || art.decisionReason || art.aiReason}
                            </p>
                          )}
                        </td>

                        <td className="py-3 px-3 whitespace-nowrap">
                          <span className="px-2 py-0.5 rounded bg-indigo-500/15 text-indigo-300 font-mono text-[10px] border border-indigo-500/20">
                            {analysis.codeDetailAnalysis.protocolAlignmentScore}% match
                          </span>
                        </td>

                        <td className="py-3 px-3 text-right whitespace-nowrap">
                          <button
                            onClick={() => setDetailArticleId(art.id)}
                            className="px-2.5 py-1.5 bg-indigo-600 hover:bg-indigo-500 text-white rounded-lg text-[11px] font-semibold inline-flex items-center gap-1 transition cursor-pointer"
                          >
                            <Code2 className="w-3.5 h-3.5" />
                            <span>Code &amp; Detail Analysis</span>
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

      {/* Shared Code & Detail Analysis + PRISMA 8-Point Modal */}
      <ArticleCodeDetailModal
        project={project}
        article={detailArticle}
        analysis={detailAnalysis}
        onClose={() => setDetailArticleId(null)}
        onUpdateArticle={(updated) => {
          if (onUpdateArticle) {
            onUpdateArticle(updated);
          }
        }}
        onSavedToast={showToast}
      />
    </div>
  );
};
