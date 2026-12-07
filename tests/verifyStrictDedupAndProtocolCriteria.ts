import assert from 'assert';
import {
  areAllTitleWordsSimilar,
  areStrictDuplicates,
  buildStrictDuplicateKey,
  normalizeStrictDoi,
} from '../src/utils/strictDuplicateMatcher';
import { assessGeographicEligibility } from '../src/utils/geographicSensing';
import { detectPrismaExclusionDiagnostics, PRISMA_DIAGNOSTIC_CATEGORIES } from '../src/utils/slrDetectionEngine';
import { evaluateArticleClient } from '../src/services/apiService';
import { Article, ReviewProject } from '../src/types';

function makeBaseArticle(overrides: Partial<Article> = {}): Article {
  return {
    id: 'art-test-1',
    projectId: 'proj-strict-test',
    title: 'Gully Erosion Susceptibility Mapping Using Random Forest and Conditioning Factors',
    authors: ['Tesfaye, A.'],
    year: 2024,
    journal: 'Catena',
    doi: '10.1016/j.catena.2024.107001',
    abstract:
      'This empirical study evaluates gully erosion susceptibility mapping using random forest, topographic wetness index conditioning factors, and ROC-AUC cross-validation metrics.',
    sourceDatabase: 'Scopus',
    screeningStage: 'title_abstract',
    decision: 'unscreened',
    evidenceCitations: [],
    ...overrides,
  };
}

function makeBaseProject(overrides: Partial<ReviewProject> = {}): ReviewProject {
  return {
    id: 'proj-strict-test',
    title: 'Gully Erosion Susceptibility Mapping Using Machine Learning',
    subtitle: 'Systematic Literature Review Protocol',
    scope: 'Gully erosion susceptibility mapping using machine learning, conditioning factors, and validation metrics',
    discipline: 'Geomorphology & Machine Learning',
    publicationYears: 'All Years',
    articleTypes: 'Peer-reviewed empirical studies',
    geographicEligibility: 'Global',
    methodologyFocus: 'Machine learning susceptibility modeling with quantitative validation',
    frameworkType: 'PICOC',
    picoc: {
      population: 'Catchment gullies and erosion-prone landscapes',
      intervention: 'Random Forest and machine learning susceptibility modeling',
      comparison: 'Baseline statistical models',
      outcome: 'ROC-AUC accuracy and susceptibility maps',
      context: 'Operational or empirical research setting',
    },
    researchQuestions: [
      {
        code: 'RQ1',
        question: 'Which conditioning factors and machine learning algorithms improve gully erosion susceptibility mapping?',
        mainEvidenceToCollect: 'Conditioning factors, random forest models, and ROC-AUC validation',
      },
    ],
    inclusionCriteria: [
      {
        id: 'crit-1',
        dimension: 'Focus',
        includeRule: 'Empirical gully erosion susceptibility mapping using machine learning and conditioning factors with validation',
        excludeRule: 'Narrative review or clinical study',
        category: 'inclusion',
      },
      {
        id: 'crit-geo',
        dimension: 'Geographic Location',
        includeRule: 'Unspecified',
        excludeRule: 'None',
        category: 'inclusion',
      },
    ],
    standardExclusionReasons: [
      'Methodology: Non-empirical paper, editorial, opinion, or narrative review without original data',
      'Duplicate / Out of Scope: Outside predefined PICOC boundaries or publication year window',
    ],
    uncertainCasesGuidance: '',
    booleanQuery: '("gully erosion susceptibility") AND ("machine learning")',
    articles: [],
    ...overrides,
  };
}

function run() {
  console.log('\n=== Running Strict Deduplication & Protocol/Framework Criteria Specs ===');

  // 1. Strict Duplicate Matching: BOTH valid DOI AND all normalized title words must match
  assert.strictEqual(
    normalizeStrictDoi('https://doi.org/10.1016/J.CATENA.2024.107001.'),
    '10.1016/j.catena.2024.107001'
  );
  assert.strictEqual(
    areAllTitleWordsSimilar(
      'Gully Erosion Susceptibility Mapping: Using Random Forest!',
      'gully erosion susceptibility mapping using random forest'
    ),
    true
  );
  assert.strictEqual(
    areAllTitleWordsSimilar(
      'Gully Erosion Susceptibility Mapping Using Random Forest',
      'Gully Erosion Susceptibility Mapping Using XGBoost'
    ),
    false,
    'Even one differing word must fail all-word title similarity'
  );

  const recA = {
    title: 'Gully Erosion Susceptibility Mapping: Using Random Forest!',
    doi: 'https://doi.org/10.1016/J.CATENA.2024.107001',
  };
  const recExactDup = {
    title: 'gully erosion susceptibility mapping using random forest',
    doi: 'doi:10.1016/j.catena.2024.107001',
  };
  const recSameDoiDiffTitle = {
    title: 'Gully Erosion Susceptibility Mapping Using Support Vector Machines',
    doi: '10.1016/j.catena.2024.107001',
  };
  const recSameTitleDiffDoi = {
    title: 'Gully Erosion Susceptibility Mapping Using Random Forest',
    doi: '10.1016/j.catena.2024.999999',
  };
  const recSameTitleNoDoi = {
    title: 'Gully Erosion Susceptibility Mapping Using Random Forest',
    doi: '',
  };

  assert.strictEqual(areStrictDuplicates(recA, recExactDup), true, 'Matching DOI + all title words must match');
  assert.strictEqual(
    areStrictDuplicates(recA, recSameDoiDiffTitle),
    false,
    'Same DOI with differing title words must NOT be marked duplicate'
  );
  assert.strictEqual(
    areStrictDuplicates(recA, recSameTitleDiffDoi),
    false,
    'Same title words with differing DOI must NOT be marked duplicate'
  );
  assert.strictEqual(
    areStrictDuplicates(recA, recSameTitleNoDoi),
    false,
    'Same title words without valid DOI must NOT be marked duplicate'
  );
  assert.strictEqual(buildStrictDuplicateKey(recSameTitleNoDoi), '', 'Missing DOI must return empty strict key');
  console.log('  [PASS] 1. Strict deduplication enforces BOTH exact normalized DOI and all-word title similarity');

  // 2. Unspecified geographic options / Global scope / "Outside predefined PICOC boundaries" never restrict inclusion
  for (const geoOpt of ['Global', 'Unspecified', 'Not specified', 'None', '']) {
    const project = makeBaseProject({ geographicEligibility: geoOpt });
    const articleNoPlace = makeBaseArticle({
      title: 'Gully Erosion Susceptibility Mapping Using Random Forest and Conditioning Factors',
      abstract:
        'Empirical gully erosion susceptibility modeling evaluated conditioning factors with random forest and achieved ROC-AUC = 0.91.',
    });

    const geo = assessGeographicEligibility(articleNoPlace, project);
    assert.strictEqual(geo.isStrictGeographicScope, false, `Geo "${geoOpt}" must not impose strict geographic scope`);
    assert.strictEqual(geo.isEligible, true, `Geo "${geoOpt}" must remain eligible`);

    const evalRes = evaluateArticleClient(articleNoPlace, project);
    assert.strictEqual(
      evalRes.decision,
      'include',
      `Article aligned with Protocol & Framework under geo="${geoOpt}" should be INCLUDED, got ${evalRes.decision} (${evalRes.primaryReason})`
    );
    assert.ok(
      !evalRes.primaryReason.toLowerCase().includes('wrong study area') &&
        !evalRes.primaryReason.toLowerCase().includes('study area unspecified'),
      `Must not cite Wrong Study Area or Study Area Unspecified: ${evalRes.primaryReason}`
    );

    const diag = detectPrismaExclusionDiagnostics(articleNoPlace, project);
    const protocolFlag = diag.flags.find((f) => f.code === 'wrong_study_area');
    assert.strictEqual(protocolFlag?.detected, false, `Diagnostic wrong_study_area must be false for "${geoOpt}"`);
  }
  console.log('  [PASS] 2. Unspecified / Global geographic options & "Outside predefined PICOC boundaries" never restrict inclusion');

  // 3. Explicit Protocol & Framework config includes qualifying papers even if paper study site is unspecified
  {
    const projectWithCountry = makeBaseProject({
      geographicEligibility: 'Ethiopia',
      geographicTargetScale: 'country',
      geographicSelections: { country: 'Ethiopia' },
    });
    const articleUnspecifiedSite = makeBaseArticle({
      title: 'Gully Erosion Susceptibility Mapping Using Random Forest Models',
      abstract:
        'This study builds a random forest gully erosion susceptibility model with slope and drainage conditioning factors, validated via ROC-AUC.',
    });
    const evalRes = evaluateArticleClient(articleUnspecifiedSite, projectWithCountry);
    assert.strictEqual(
      evalRes.decision,
      'include',
      `Unspecified paper location fulfilling Protocol & Framework should NOT be blocked as Study Area Unspecified (got ${evalRes.decision}: ${evalRes.primaryReason})`
    );
    const diag = detectPrismaExclusionDiagnostics(articleUnspecifiedSite, projectWithCountry);
    const protocolFlag = diag.flags.find((f) => f.code === 'wrong_study_area');
    assert.strictEqual(protocolFlag?.detected, false, 'Unspecified article site must not trigger protocol boundary flag');
  }
  console.log('  [PASS] 3. Unspecified paper location passes cleanly when Protocol & Framework Criteria are fulfilled');

  // 4. Label replacement verification: "Wrong Study Area" replaced with "Does Not Fulfill PRISMA Protocol"
  {
    const meta = PRISMA_DIAGNOSTIC_CATEGORIES.find((c) => c.code === 'wrong_study_area');
    assert.strictEqual(meta?.shortLabel, 'Does Not Fulfill PRISMA Protocol');
    assert.ok(
      meta?.label.toLowerCase().includes('does not fulfill prisma protocol'),
      `Expected updated label, got "${meta?.label}"`
    );

    const projectWithCountry = makeBaseProject({
      geographicEligibility: 'Ethiopia',
      geographicTargetScale: 'country',
      geographicSelections: { country: 'Ethiopia' },
    });
    const conflictArticle = makeBaseArticle({
      title: 'Gully Erosion Susceptibility Mapping in Germany Using Random Forest',
      abstract:
        'Empirical study conducted in Bavaria, Germany assessing gully erosion susceptibility using random forest and ROC-AUC.',
    });
    const evalConflict = evaluateArticleClient(conflictArticle, projectWithCountry);
    assert.strictEqual(evalConflict.decision, 'exclude');
    assert.ok(
      evalConflict.primaryReason.includes('Does Not Fulfill PRISMA Protocol'),
      `Conflict reason must cite "Does Not Fulfill PRISMA Protocol", got "${evalConflict.primaryReason}"`
    );
    assert.ok(
      !evalConflict.primaryReason.includes('Wrong Study Area'),
      `Reason must not contain legacy "Wrong Study Area": ${evalConflict.primaryReason}`
    );
  }
  console.log('  [PASS] 4. PRISMA protocol boundary violation uses "Does Not Fulfill PRISMA Protocol" instead of "Wrong Study Area"');

  console.log('\nALL STRICT DEDUPLICATION & PROTOCOL/FRAMEWORK CRITERIA SPECS PASSED.\n');
}

run();
