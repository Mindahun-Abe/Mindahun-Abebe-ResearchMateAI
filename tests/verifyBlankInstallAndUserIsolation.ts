import assert from 'assert';
import fs from 'fs';
import path from 'path';
import { ReviewProject } from '../src/types';
import {
  getDeviceInstallWorkspaceId,
  getWorkspaceRequestHeaders,
  purgeLegacyUnscopedCaches,
  setActiveWorkspaceAuth,
} from '../src/utils/workspaceScope';
import {
  cacheProjectsOffline,
  enqueueOfflineSyncOp,
  loadCachedOfflineProjects,
  loadOfflineQueue,
  loadWorkspaceUiState,
  mergeProjectsPreservingData,
  saveWorkspaceUiState,
} from '../src/utils/syncEngine';
import { loadProtocolVaultMap } from '../src/utils/protocolVault';

const BASE_URL = 'http://localhost:3000';
const DEV_PROJECT_ID_GULLY = 'rev-1795212485270-kle7';
const DEV_PROJECT_ID_UAV = 'rev-1794544112951';

function createMockLocalStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

function makeDummyProject(id: string, title: string): ReviewProject {
  return {
    id,
    title,
    subtitle: 'Scoped Test Review',
    scope: 'Test scope',
    databaseFolderName: id,
    discipline: 'Environmental Science',
    publicationYears: '2020-2026',
    articleTypes: 'Journal Articles',
    geographicEligibility: 'Global',
    methodologyFocus: 'Empirical',
    picoc: {
      population: 'Test population',
      intervention: 'Test intervention',
      comparison: 'Test comparison',
      outcome: 'Test outcome',
      context: 'Test context',
    },
    researchQuestions: [],
    inclusionCriteria: [],
    standardExclusionReasons: ['Not relevant to topic'],
    uncertainCasesGuidance: 'Escalate to full-text screening',
    booleanQuery: '(isolation) AND (review)',
    articles: [
      {
        id: `${id}-art-1`,
        projectId: id,
        title: `Isolated Study for ${title}`,
        authors: ['Tester, A.'],
        year: 2025,
        journal: 'Journal of Isolation',
        abstract: 'Scoped test abstract.',
        sourceDatabase: 'Manual',
        screeningStage: 'title_abstract',
        decision: 'unscreened',
        evidenceCitations: [],
      },
    ],
    updatedAt: new Date().toISOString(),
  };
}

async function runHttpIsolationTests() {
  console.log('\n=== 1. Server-Side New Device & Multi-Tenant Isolation Tests ===');
  const ts = Date.now();
  const freshDeviceHeaders = { 'X-Workspace-Id': `fresh_device_${ts}` };
  const deviceAHeaders = { 'X-Workspace-Id': `test_device_alpha_${ts}` };
  const deviceBHeaders = { 'X-Workspace-Id': `test_device_beta_${ts}` };
  const tempProjectId = `test-iso-proj-${ts}`;

  try {
    // 1A. Headerless / Unauthenticated requests MUST return empty [] and 401 on folder routes
    const noHdrProjectsRes = await fetch(`${BASE_URL}/api/projects`);
    assert.strictEqual(noHdrProjectsRes.status, 200);
    const noHdrProjectsJson: any = await noHdrProjectsRes.json();
    assert.deepStrictEqual(
      noHdrProjectsJson.projects,
      [],
      'Headerless GET /api/projects must return 0 folders'
    );

    const noHdrPaths: Array<{ method: string; url: string; body?: any }> = [
      { method: 'GET', url: `/api/projects/${DEV_PROJECT_ID_GULLY}/articles` },
      { method: 'GET', url: `/api/projects/${DEV_PROJECT_ID_UAV}/articles` },
      { method: 'POST', url: '/api/projects', body: { project: { id: `unauth-${ts}`, title: 'Should Fail' } } },
      { method: 'GET', url: `/api/quant-synthesis/${DEV_PROJECT_ID_GULLY}/state` },
      { method: 'GET', url: `/api/protocols/${DEV_PROJECT_ID_GULLY}` },
    ];
    for (const reqSpec of noHdrPaths) {
      const res = await fetch(`${BASE_URL}${reqSpec.url}`, {
        method: reqSpec.method,
        headers: reqSpec.body ? { 'Content-Type': 'application/json' } : undefined,
        body: reqSpec.body ? JSON.stringify(reqSpec.body) : undefined,
      });
      assert.strictEqual(
        res.status,
        401,
        `Expected 401 for unauthenticated/headerless ${reqSpec.method} ${reqSpec.url}, got ${res.status}`
      );
    }
    console.log('  [PASS] 1A. Unauthenticated/headerless requests receive [] and HTTP 401');

    // 1B. Brand new device installation receives 0 folders (no developer folders)
    const freshRes = await fetch(`${BASE_URL}/api/projects`, { headers: freshDeviceHeaders });
    assert.strictEqual(freshRes.status, 200);
    const freshJson: any = await freshRes.json();
    assert.deepStrictEqual(
      freshJson.projects,
      [],
      `Fresh device install must have 0 folders, got ${freshJson.projects?.length}`
    );
    console.log('  [PASS] 1B. Brand-new device workspace starts completely blank (0 folders)');

    // 1C. Device A creates a temporary review folder and saves an article
    const createRes = await fetch(`${BASE_URL}/api/projects`, {
      method: 'POST',
      headers: { ...deviceAHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        project: {
          id: tempProjectId,
          title: 'Device Alpha Isolated Review',
          databaseFolderName: tempProjectId,
          discipline: 'Hydrology',
          publicationYears: '2020-2026',
          picoc: { population: 'P', intervention: 'I', comparison: 'C', outcome: 'O', context: 'C' },
          inclusionCriteria: [],
          standardExclusionReasons: [],
          searchStrings: [],
          articles: [],
        },
      }),
    });
    assert.strictEqual(createRes.status, 200, `Device A failed to create folder: ${createRes.status}`);

    const bulkRes = await fetch(`${BASE_URL}/api/projects/${tempProjectId}/articles/bulk`, {
      method: 'POST',
      headers: { ...deviceAHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        articles: [
          {
            id: 'alpha-art-1',
            projectId: tempProjectId,
            title: 'Alpha Private Article',
            authors: ['Alpha, A.'],
            year: 2025,
            journal: 'Alpha Journal',
            abstract: 'Only Device Alpha should see this.',
            sourceDatabase: 'Manual',
            screeningStage: 'title_abstract',
            decision: 'unscreened',
            evidenceCitations: [],
          },
        ],
      }),
    });
    assert.strictEqual(bulkRes.status, 200);

    const listARes = await fetch(`${BASE_URL}/api/projects`, { headers: deviceAHeaders });
    assert.strictEqual(listARes.status, 200);
    const listAJson: any = await listARes.json();
    assert.strictEqual(listAJson.projects.length, 1, 'Device A must see exactly its 1 created folder');
    assert.strictEqual(listAJson.projects[0].id, tempProjectId);
    assert.strictEqual(listAJson.projects[0].articles.length, 1);
    console.log('  [PASS] 1C. Device A sees only its own created folder & article');

    // 1D. Device B starts blank and gets 403 on Device A's folder AND developer folders
    const listBRes = await fetch(`${BASE_URL}/api/projects`, { headers: deviceBHeaders });
    assert.strictEqual(listBRes.status, 200);
    const listBJson: any = await listBRes.json();
    assert.deepStrictEqual(
      listBJson.projects,
      [],
      'Device B must receive [] and must never see Device A or developer folders'
    );

    const protectedTargets = [tempProjectId, DEV_PROJECT_ID_GULLY, DEV_PROJECT_ID_UAV];
    for (const targetId of protectedTargets) {
      const checks: Array<{ method: string; url: string; body?: any }> = [
        { method: 'GET', url: `/api/projects/${targetId}/articles` },
        { method: 'POST', url: `/api/projects/${targetId}/articles/bulk`, body: { articles: [] } },
        { method: 'PUT', url: `/api/projects/${targetId}/articles`, body: { articles: [] } },
        { method: 'DELETE', url: `/api/projects/${targetId}` },
        { method: 'GET', url: `/api/projects/${targetId}/protocol-vault` },
        { method: 'GET', url: `/api/projects/${targetId}/online-search-sessions` },
        { method: 'GET', url: `/api/projects/${targetId}/screening/state` },
        { method: 'GET', url: `/api/projects/${targetId}/recovery/state` },
        { method: 'POST', url: `/api/projects/${targetId}/pdfs/export-summary`, body: { articleIds: [] } },
        { method: 'GET', url: `/api/quant-synthesis/${targetId}/state` },
        { method: 'GET', url: `/api/protocols/${targetId}` },
        { method: 'POST', url: '/api/ai/rescan-qa', body: { projectId: targetId, query: 'erosion' } },
        {
          method: 'POST',
          url: '/api/export/notebook-bundle',
          body: { project: { id: targetId }, articles: [{ id: 'probe-1', title: 'Probe' }] },
        },
      ];

      for (const c of checks) {
        const res = await fetch(`${BASE_URL}${c.url}`, {
          method: c.method,
          headers: { ...deviceBHeaders, ...(c.body ? { 'Content-Type': 'application/json' } : {}) },
          body: c.body ? JSON.stringify(c.body) : undefined,
        });
        assert.strictEqual(
          res.status,
          403,
          `Device B must get 403 for ${c.method} ${c.url}, got ${res.status}`
        );
      }
    }
    console.log('  [PASS] 1D. Device B gets [] and HTTP 403 across all protected endpoints for Device A & developer folders');
  } finally {
    await fetch(`${BASE_URL}/api/projects/${encodeURIComponent(tempProjectId)}`, {
      method: 'DELETE',
      headers: deviceAHeaders,
    }).catch(() => {});
  }
}

function runClientScopeIsolationTests() {
  console.log('\n=== 2. Client Browser Storage & Auth Registration Scope Isolation Tests ===');
  const mockStorage = createMockLocalStorage();
  (globalThis as any).localStorage = mockStorage;

  // Simulate pre-existing legacy unscoped developer caches on an upgraded browser
  mockStorage.setItem('researchmate_offline_projects_v1', JSON.stringify([makeDummyProject('legacy-dev', 'Legacy Dev Review')]));
  mockStorage.setItem('researchmate_protocol_vault_v1', JSON.stringify({ 'legacy-dev': { title: 'Legacy' } }));
  mockStorage.setItem('researchmate_workspace_ui_v1', JSON.stringify({ currentProjectId: 'legacy-dev' }));
  mockStorage.setItem('slr_search_history_legacy-dev', JSON.stringify([{ query: 'gully' }]));

  setActiveWorkspaceAuth({ uid: null, token: null });
  purgeLegacyUnscopedCaches();
  const deviceId = getDeviceInstallWorkspaceId();
  assert.ok(deviceId.startsWith('dev_'), `Expected generated device ID, got ${deviceId}`);
  assert.strictEqual(mockStorage.getItem('researchmate_offline_projects_v1'), null, 'Legacy unscoped projects key must be purged');
  assert.strictEqual(mockStorage.getItem('researchmate_protocol_vault_v1'), null, 'Legacy unscoped vault key must be purged');
  assert.strictEqual(mockStorage.getItem('slr_search_history_legacy-dev'), null, 'Legacy unscoped search history must be purged');

  // Fresh install device starts with 0 cached projects, 0 vaulted protocols, 0 UI state, 0 offline queue
  assert.deepStrictEqual(loadCachedOfflineProjects(), []);
  assert.deepStrictEqual(loadProtocolVaultMap(), {});
  assert.deepStrictEqual(loadWorkspaceUiState(), {});
  assert.deepStrictEqual(loadOfflineQueue(), []);
  console.log('  [PASS] 2A. Legacy unscoped caches purged & fresh device client caches are 100% empty');

  // Populate data on anonymous device scope
  const deviceProject = makeDummyProject('device-proj-1', 'Anonymous Device Project');
  cacheProjectsOffline([deviceProject]);
  saveWorkspaceUiState({ currentProjectId: 'device-proj-1', currentTab: 'articles' });
  enqueueOfflineSyncOp('device-proj-1', 'update_project', 'Device local edit');
  assert.strictEqual(loadCachedOfflineProjects().length, 1);

  // User A logs in and stores data under user:user_alpha
  setActiveWorkspaceAuth({ uid: 'user_alpha', token: 'tok_alpha' });
  assert.deepStrictEqual(loadCachedOfflineProjects(), [], 'Signed-in User A must NOT inherit anonymous device projects');
  assert.deepStrictEqual(loadProtocolVaultMap(), {}, 'Signed-in User A must NOT inherit anonymous device protocol vault');
  assert.deepStrictEqual(loadWorkspaceUiState(), {}, 'Signed-in User A must NOT inherit anonymous device UI state');
  assert.deepStrictEqual(loadOfflineQueue(), [], 'Signed-in User A must NOT inherit anonymous device sync queue');

  const userAProject = makeDummyProject('user-alpha-proj', 'User Alpha Cloud Review');
  cacheProjectsOffline([userAProject]);
  saveWorkspaceUiState({ currentProjectId: 'user-alpha-proj', currentTab: 'prisma' });
  enqueueOfflineSyncOp('user-alpha-proj', 'update_project', 'User Alpha edit');
  assert.strictEqual(loadCachedOfflineProjects().length, 1);
  assert.strictEqual(getWorkspaceRequestHeaders().Authorization, 'Bearer tok_alpha');

  // Brand-new web user registers -> auth switches to user:brand_new_registered_user
  setActiveWorkspaceAuth({ uid: 'brand_new_registered_user', token: 'tok_new_user' });
  const newUserCached = loadCachedOfflineProjects();
  const newUserVault = loadProtocolVaultMap();
  const newUserUi = loadWorkspaceUiState();
  const newUserQueue = loadOfflineQueue();
  assert.deepStrictEqual(newUserCached, [], 'Newly registered user must start with 0 cached projects');
  assert.deepStrictEqual(newUserVault, {}, 'Newly registered user must start with 0 vaulted protocols');
  assert.deepStrictEqual(newUserUi, {}, 'Newly registered user must start with empty UI state');
  assert.deepStrictEqual(newUserQueue, [], 'Newly registered user must start with empty offline queue');

  const mergedForNewUser = mergeProjectsPreservingData([], newUserCached, []);
  assert.deepStrictEqual(
    mergedForNewUser,
    [],
    'Merged startup workspace for newly registered user must be 100% empty []'
  );
  console.log('  [PASS] 2B. New web user registration receives 0 device/user/developer records');

  // Verify User A's scoped data remains untouched when User A signs back in
  setActiveWorkspaceAuth({ uid: 'user_alpha', token: 'tok_alpha' });
  assert.strictEqual(loadCachedOfflineProjects().length, 1);
  assert.strictEqual(loadCachedOfflineProjects()[0].id, 'user-alpha-proj');

  // Logout returns to device scope (which only has the device's own project, never User A's)
  setActiveWorkspaceAuth({ uid: null, token: null });
  const deviceProjectsAfterLogout = loadCachedOfflineProjects();
  assert.strictEqual(deviceProjectsAfterLogout.length, 1);
  assert.strictEqual(deviceProjectsAfterLogout[0].id, 'device-proj-1');
  console.log('  [PASS] 2C. Account switch & logout cleanly partition user and device scopes');
}

function verifyDeveloperDiskFoldersIntact() {
  console.log('\n=== 3. Developer Protected Disk Folders Integrity Check ===');
  const gullyPath = path.resolve(
    process.cwd(),
    'database/reviews/Systematic-ReviewGully-Erosion-Susceptibility/articles.json'
  );
  const uavPath = path.resolve(
    process.cwd(),
    'database/reviews/unmanned-aerial-vehicles-and-ultra-high-resolution-remot__rev-1794544112951/articles.json'
  );

  assert.ok(fs.existsSync(gullyPath), 'Gully developer folder articles.json must exist on disk');
  const gullyArticles = JSON.parse(fs.readFileSync(gullyPath, 'utf8'));
  assert.strictEqual(
    gullyArticles.length,
    256,
    `Gully developer folder must remain intact with 256 articles (got ${gullyArticles.length})`
  );

  assert.ok(fs.existsSync(uavPath), 'UAV developer folder articles.json must exist on disk');
  const uavArticles = JSON.parse(fs.readFileSync(uavPath, 'utf8'));
  assert.strictEqual(
    uavArticles.length,
    40,
    `UAV developer folder must remain intact with 40 articles (got ${uavArticles.length})`
  );
  console.log('  [PASS] 3. Both developer disk folders verified intact (256 and 40 articles)');
}

async function main() {
  try {
    await runHttpIsolationTests();
    runClientScopeIsolationTests();
    verifyDeveloperDiskFoldersIntact();
    console.log('\nALL BLANK INSTALL & MULTI-USER ISOLATION TESTS PASSED.\n');
  } catch (err) {
    console.error('\nISOLATION TEST FAILURE:', err);
    process.exit(1);
  }
}

main();
