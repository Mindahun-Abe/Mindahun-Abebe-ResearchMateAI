import assert from 'assert';
import fs from 'fs';
import path from 'path';
import { Article, ReviewProject } from '../src/types';
import { computeAuthoritativePrismaCounts } from '../src/utils/deterministicScreeningEngine';
import { computePrismaFlowAndReconciliation } from '../src/utils/prismaReconciliation';

function assertFlowInvariants(project: ReviewProject, label: string) {
  const auth = computeAuthoritativePrismaCounts(project);
  const flow = computePrismaFlowAndReconciliation(project);

  assert.strictEqual(flow.totalIdentified, auth.totalRecords, `${label}: totalIdentified === auth.totalRecords`);
  assert.strictEqual(flow.duplicates, auth.duplicatesExcluded, `${label}: duplicates === auth.duplicatesExcluded`);
  assert.strictEqual(flow.uniqueScreened, auth.uniqueRecords, `${label}: uniqueScreened === auth.uniqueRecords`);
  assert.strictEqual(flow.pendingCount, auth.pendingRecords, `${label}: pendingCount === auth.pendingRecords`);
  assert.strictEqual(flow.screenedCount, auth.screenedRecords, `${label}: screenedCount === auth.screenedRecords`);
  assert.strictEqual(
    flow.titleAbstractExcluded,
    auth.excludedAtTitleAbstract,
    `${label}: titleAbstractExcluded === auth.excludedAtTitleAbstract`
  );
  assert.strictEqual(
    flow.reportsSought,
    auth.reportsSoughtForRetrieval,
    `${label}: reportsSought === auth.reportsSoughtForRetrieval`
  );
  assert.strictEqual(
    flow.reportsNotRetrieved,
    auth.reportsNotRetrieved,
    `${label}: reportsNotRetrieved === auth.reportsNotRetrieved`
  );
  assert.strictEqual(
    flow.fullTextAssessed,
    auth.reportsAssessedForEligibility,
    `${label}: fullTextAssessed === auth.reportsAssessedForEligibility`
  );
  assert.strictEqual(
    flow.fullTextExcluded,
    auth.excludedAtFullText,
    `${label}: fullTextExcluded === auth.excludedAtFullText`
  );
  assert.strictEqual(flow.uncertainCount, auth.uncertainRecords, `${label}: uncertainCount === auth.uncertainRecords`);
  assert.strictEqual(flow.includedCount, auth.includedStudies, `${label}: includedCount === auth.includedStudies`);

  assert.strictEqual(
    flow.totalIdentified - flow.duplicates,
    flow.uniqueScreened,
    `${label}: dedup identity`
  );
  assert.strictEqual(
    flow.screenedCount + flow.pendingCount,
    flow.uniqueScreened,
    `${label}: screened + pending === unique`
  );
  assert.strictEqual(
    flow.screenedCount - flow.titleAbstractExcluded,
    flow.reportsSought,
    `${label}: reportsSought equation`
  );
  assert.strictEqual(
    flow.reportsSought - flow.reportsNotRetrieved,
    flow.fullTextAssessed,
    `${label}: fullTextAssessed equation`
  );
  assert.strictEqual(
    flow.fullTextAssessed - flow.fullTextExcluded - flow.uncertainCount,
    flow.includedCount,
    `${label}: final included equation`
  );
  assert.strictEqual(
    flow.cleanPassCount + flow.anyFlaggedCount,
    flow.uniqueScreened,
    `${label}: cleanPass + anyFlagged === unique`
  );
  assert.strictEqual(
    flow.reconciliation.includedClean.length + flow.reconciliation.includedWithFlags.length,
    flow.includedCount,
    `${label}: includedClean + includedWithFlags === includedCount`
  );
  assert.strictEqual(
    flow.reconciliation.includedClean.length +
      flow.reconciliation.cleanButExcluded.length +
      flow.reconciliation.cleanButUncertain.length +
      flow.reconciliation.cleanButPending.length,
    flow.cleanPassCount,
    `${label}: clean-pass partition sum === cleanPassCount`
  );
  assert.strictEqual(
    flow.reconciliation.uncertainDeducted.length,
    flow.uncertainCount,
    `${label}: uncertainDeducted length === uncertainCount`
  );
  assert.ok(auth.prismaEquationsValid, `${label}: authoritative equations must pass`);
  return { auth, flow };
}

function buildScenario256Project(): ReviewProject {
  const articles: Article[] = [];
  const makeCleanIncluded = (idx: number): Article => ({
    id: `inc-clean-${idx}`,
    projectId: 'proj-256',
    title: `Gully Erosion Susceptibility Mapping Using Machine Learning in Ethiopia (${idx})`,
    authors: ['Author A.'],
    year: 2023,
    journal: 'Catena',
    abstract:
      'Empirical field survey evaluating gully erosion susceptibility in Ethiopia with AUC = 0.91 and field validation.',
    fullText:
      'Full text empirical study of gully erosion susceptibility modeling in Ethiopian highlands using random forest and AUC validation over 1200 characters. '.repeat(
        10
      ),
    sourceDatabase: 'Scopus',
    accessStatus: 'downloadable',
    pdfUrl: 'https://example.org/paper.pdf',
    decision: 'include',
    screeningStage: 'final_included',
    decisionReason: 'Matches PICOC and full-text eligibility criteria.',
    isDuplicate: false,
    isStarred: false,
    evidenceCitations: [],
  });

  // 27 clean included
  for (let i = 0; i < 27; i++) {
    articles.push(makeCleanIncluded(i + 1));
  }
  // 5 included despite PRISMA diagnostic flags (e.g., abstract_only metadata / manual override)
  for (let i = 0; i < 5; i++) {
    articles.push({
      id: `inc-flagged-${i + 1}`,
      projectId: 'proj-256',
      title: `Gully Erosion Risk Modeling in Ethiopia (${i + 1})`,
      authors: ['Author B.'],
      year: 2024,
      journal: 'Geomorphology',
      abstract:
        'Empirical gully erosion susceptibility evaluation in Ethiopia achieving AUC = 0.88 and validation metrics.',
      sourceDatabase: 'Web of Science',
      accessStatus: 'abstract_only',
      decision: 'include',
      screeningStage: 'final_included',
      manualOverride: true,
      reviewerNotes: 'Verified full-text relevance via institutional repository.',
      isDuplicate: false,
      isStarred: false,
      evidenceCitations: [],
    });
  }
  // 2 uncertain (held for review iteration -> deducted from 34 -> 32)
  for (let i = 0; i < 2; i++) {
    articles.push({
      id: `uncertain-${i + 1}`,
      projectId: 'proj-256',
      title: `Preliminary Watershed Soil Loss Assessment in East Africa (${i + 1})`,
      authors: ['Author C.'],
      year: 2023,
      journal: 'Land Degradation & Development',
      abstract: 'Preliminary erosion notes awaiting confirmation of gully-specific validation metrics.',
      sourceDatabase: 'Scopus',
      accessStatus: 'abstract_only',
      decision: 'uncertain',
      screeningStage: 'full_text',
      decisionReason: 'Awaiting full-text check to confirm gully vs sheet erosion focus.',
      isDuplicate: false,
      isStarred: false,
      evidenceCitations: [],
    });
  }
  // 195 full-text exclusions
  for (let i = 0; i < 195; i++) {
    articles.push({
      id: `excl-${i + 1}`,
      projectId: 'proj-256',
      title: `Clinical Oncology Biomarker Trial (${i + 1})`,
      authors: ['Author D.'],
      year: 2022,
      journal: 'Clinical Oncology',
      abstract: 'Unrelated clinical hospital trial outside remote sensing / erosion scope.',
      sourceDatabase: 'PubMed',
      accessStatus: 'abstract_only',
      decision: 'exclude',
      screeningStage: 'excluded',
      decisionReason: 'Not relevant to topic / wrong domain',
      isDuplicate: false,
      isStarred: false,
      evidenceCitations: [],
    });
  }
  // 27 duplicates
  for (let i = 0; i < 27; i++) {
    articles.push({
      ...articles[i],
      id: `dup-${i + 1}`,
      sourceDatabase: 'Google Scholar',
      isDuplicate: true,
      duplicateOfId: articles[i].id,
      decision: 'exclude',
      screeningStage: 'excluded',
    });
  }

  return {
    id: 'proj-256',
    title: 'Gully Erosion Susceptibility Mapping in Ethiopia',
    subtitle: 'Reconciliation Fixture',
    scope: 'Gully erosion susceptibility empirical modeling',
    articleTypes: 'Original Research',
    uncertainCasesGuidance: 'Hold ambiguous papers for review iteration',
    booleanQuery: '("gully erosion") AND "Ethiopia"',
    discipline: 'Geomorphology & Remote Sensing',
    methodologyFocus: 'Machine Learning Susceptibility Mapping',
    publicationYears: '2015-2026',
    geographicEligibility: 'Ethiopia',
    geographicTargetScale: 'country',
    geographicSelections: { continent: 'Africa', country: 'Ethiopia' },
    picoc: {
      population: 'Gully-affected catchments in Ethiopia',
      intervention: 'Susceptibility models and remote sensing',
      comparison: 'Baseline statistical / ML models',
      outcome: 'AUC / accuracy validation',
      context: 'Ethiopia',
    },
    researchQuestions: [],
    inclusionCriteria: [],
    standardExclusionReasons: [],
    articles,
  };
}

function run() {
  console.log('Running PRISMA Flow & Protocol-vs-Framework Reconciliation Tests...');

  // 1. Verify exact 256 / 27 dup / 229 unique / 195 excl / 2 uncertain / 32 included scenario
  const proj256 = buildScenario256Project();
  const { flow } = assertFlowInvariants(proj256, 'Scenario-256');
  assert.strictEqual(flow.totalIdentified, 256);
  assert.strictEqual(flow.duplicates, 27);
  assert.strictEqual(flow.uniqueScreened, 229);
  assert.strictEqual(flow.reportsSought, 229, 'Reports sought must be 229, NOT 34');
  assert.strictEqual(flow.fullTextAssessed, 229, 'Full texts assessed must be 229, NOT 34');
  assert.strictEqual(flow.fullTextExcluded, 195);
  assert.strictEqual(flow.uncertainCount, 2);
  assert.strictEqual(flow.includedCount, 32);
  assert.strictEqual(flow.cleanPassCount, 27);
  assert.strictEqual(flow.anyFlaggedCount, 202);
  assert.strictEqual(flow.reconciliation.includedClean.length, 27);
  assert.strictEqual(flow.reconciliation.includedWithFlags.length, 5);
  assert.strictEqual(flow.reconciliation.uncertainDeducted.length, 2);
  assert.ok(flow.reconciliation.stageDeductionEquation.includes('Assessed (229) − Full-Text Excluded (195) − Uncertain / Held (2) = Final Included (32)'));
  assert.ok(flow.reconciliation.cleanPassGapEquation.includes('Clean on 8 Checks (27) + Included Despite Flag(s) (+5)'));
  console.log('  ✓ Scenario-256 passed (229 sought/assessed, 195 excl + 2 uncertain deducted -> 32 included, 27 clean + 5 flagged-included)');

  // 2. Verify read-only parity on existing persisted review folders if present
  const reviewsRoot = path.join(process.cwd(), 'database', 'reviews');
  if (fs.existsSync(reviewsRoot)) {
    for (const folderName of fs.readdirSync(reviewsRoot)) {
      const pFile = path.join(reviewsRoot, folderName, 'project.json');
      const aFile = path.join(reviewsRoot, folderName, 'articles.json');
      if (fs.existsSync(pFile) && fs.existsSync(aFile)) {
        const meta = JSON.parse(fs.readFileSync(pFile, 'utf-8'));
        const arts = JSON.parse(fs.readFileSync(aFile, 'utf-8'));
        const proj: ReviewProject = { ...meta, articles: arts };
        const res = assertFlowInvariants(proj, `Folder:${folderName}`);
        console.log(
          `  ✓ Read-only folder "${folderName}" invariants passed: Identified=${res.flow.totalIdentified}, Unique=${res.flow.uniqueScreened}, Sought=${res.flow.reportsSought}, Assessed=${res.flow.fullTextAssessed}, Included=${res.flow.includedCount}, Clean=${res.flow.cleanPassCount}, IncludedWithFlags=${res.flow.reconciliation.includedWithFlags.length}, Uncertain=${res.flow.uncertainCount}`
        );
      }
    }
  }

  console.log('All PRISMA flow & reconciliation checks passed!');
}

run();
