import { StorageManager } from './modules/storage.js';
import { HistoryManager } from './modules/history.js';
import { CurlParser } from './modules/curl-parser.js';
import { ThemeManager } from './modules/theme.js';
import { UIHelpers } from './modules/ui-helpers.js';
import { CollectionsManager } from './modules/collections.js';
import { EnvironmentsManager } from './modules/environments.js';
import { I18nManager } from './modules/i18n.js';
import { CodeGenerator } from './modules/code-generator.js';
import { GraphQLManager } from './modules/graphql.js';
import { apiClient } from './modules/api-client.js';
import {
  applyEnvToHeaders,
  applyEnvVars,
  debounce,
  isHttpUrl,
  requestEditFingerprint,
  isWebSocketUrl,
  parseMultipartFields,
  resolveTabForCurl,
  sanitizeHeadersForStorage,
  utf8ToBase64,
} from './modules/request-utils.js';
import { applyParamsToUrl, applyPathParams, parseUrlParams } from './modules/url-params.js';
import {
  diffText,
  formatJson,
  hintForResponse,
  jsonError,
  minifyJson,
  queryJsonPath,
} from './modules/json-tools.js';
import {
  imageDataUrl,
  isHtmlContentType,
  isImageContentType,
  renderPrettyHtml,
  renderRawHtml,
} from './modules/response-view.js';
import { importAs } from './modules/importers.js';
import { toBrunoText, toInsomnia, toPingto, toPostman } from './modules/exporters.js';
import { resolveInheritedAuth } from './modules/auth-inherit.js';
import { flattenRunnerRow, parseRunnerData } from './modules/runner-data.js';
import { buildWorkspace, unwrapWorkspace, wrapWorkspace } from './modules/workspace-sync.js';
import { exchangeCode, launchAuthCode, refreshToken } from './modules/oauth.js';
import { runPreRequest, runTests } from './modules/sandbox.js';
import {
  checkLoadAgent,
  clampLoadSpec,
  DEFAULT_LOADTEST_AGENT,
  formatLoadReport,
  formatMs,
  formatStatusCodeLabel,
  httpTone,
  loadProgressPct,
  mixShares,
  parseAmmoJson,
  parseCompensate,
  buildLoadReportHtml,
  pushLoadSample,
  chartInnerMarkup,
  startLoadRun,
  stopLoadRun,
  subscribeLoadRun,
} from './modules/loadtest-client.js';
import {
  compareVersions,
  DEFAULT_LOADTEST_MANIFEST_URL,
  detectLoadAgentPlatformAsync,
  fetchLoadManifest,
  LOAD_AGENT_PLATFORMS,
  mergeLoadManifest,
  normalizeLoadManifest,
  verifyCommand,
} from './modules/loadtest-release.js';
import {
  emptyRequest,
  findItem,
  findParentId,
  ancestorFolderIds,
  flattenRequests,
  walkItems,
  newId,
  searchRequests,
} from './modules/collection-tree.js';
import { introspect, suggestGraphql } from './modules/graphql-schema.js';
import {
  FREE_AUTH,
  FREE_BODY,
  FREE_COLLECTION_LIMIT,
  FREE_HISTORY_LIMIT,
  FREE_REQ_PANES,
  FREE_RESP_PANES,
  canAddCollection,
  canAddEnvVar,
  canAddEnvironment,
  canAddRequest,
  freeImportBlock,
  hasActiveLicense,
  historyLimitFor,
  isCollectionUnlocked,
  isProImportFormat,
  isUnpackedInstall,
  PRO_FEATURES,
  resolveIsPro,
} from './modules/entitlements.js';
import { BILLING_CONFIG } from './modules/billing-config.js';
import {
  activateLicenseKey,
  billingStatusText,
  checkoutConfigured,
  deactivateLicense,
  openCheckout,
  refreshStoredLicense,
} from './modules/billing.js';

const storage = new StorageManager();
const historyManager = new HistoryManager(storage);
const themeManager = new ThemeManager();
const collectionsManager = new CollectionsManager(storage);
const environmentsManager = new EnvironmentsManager(storage);

const $ = (id) => document.getElementById(id);
if (document.body) {
  document.body.classList.toggle('is-store-install', !isUnpackedInstall());
  document.body.classList.toggle('is-unpacked-install', isUnpackedInstall());
}
const state = {
  isPro: false,
  tabs: [],
  activeId: null,
  timeout: 30000,
  historyLimit: 50,
  sendingId: null,
  gqlSchema: null,
  lastRequest: null,
  selectedCollectionId: null,
  selectedFolderId: null,
  expandedCollectionId: null,
  collapsedFolderIds: new Set(),
  treeMenuTarget: null,
  scopeAuthTarget: null,
  runDataRows: [{}],
  runVarOverride: null,
  runBusy: false,
  runCollectionId: null,
  respView: 'pretty',
};

const socketSession = { ws: null, sse: null, reconnectTimer: null, manualClose: false };

const ENV_SELECT_NEW = '__env_new__';
const ENV_SELECT_MANAGE = '__env_manage__';
const COLLECTION_RUN_TAB_ID = '__collection_run__';

function isEnvSelectAction(value) {
  return value === ENV_SELECT_NEW || value === ENV_SELECT_MANAGE;
}

function activateCollection(id, folderId = null, expand = true) {
  state.selectedCollectionId = id;
  state.selectedFolderId = folderId;
  if (expand) state.expandedCollectionId = id;
}

function folderCollapsed(folderId) {
  return state.collapsedFolderIds.has(String(folderId));
}

function setFolderCollapsed(folderId, collapsed) {
  if (folderId == null) return;
  const id = String(folderId);
  if (collapsed) state.collapsedFolderIds.add(id);
  else state.collapsedFolderIds.delete(id);
  chrome.storage?.local?.set?.({ collapsed_folder_ids: [...state.collapsedFolderIds] });
}

function expandFoldersToItem(items, itemId) {
  if (itemId == null) return;
  ancestorFolderIds(items, itemId).forEach((id) => setFolderCollapsed(id, false));
}

function isSocketMethod(method) {
  return method === 'WS' || method === 'SSE';
}

function featureName(id) {
  const key = PRO_FEATURES[id];
  return key ? I18nManager.t(key) : id;
}

const PRO_MODAL_ITEMS = [
  { id: 'historyCap', titleKey: 'proItemHistoryTitle', descKey: 'proItemHistoryDesc' },
  { id: 'collections', titleKey: 'proItemCollectionsTitle', descKey: 'proItemCollectionsDesc' },
  { id: 'importCollections', titleKey: 'proItemImportTitle', descKey: 'proItemImportDesc' },
  { id: 'collectionRun', titleKey: 'proItemRunTitle', descKey: 'proItemRunDesc' },
  { id: 'workspaceSync', titleKey: 'proItemWorkspaceTitle', descKey: 'proItemWorkspaceDesc' },
  { id: 'graphql', titleKey: 'proItemGraphqlTitle', descKey: 'proItemGraphqlDesc' },
  { id: 'websocket', titleKey: 'proItemWebsocketTitle', descKey: 'proItemWebsocketDesc' },
  { id: 'digest', titleKey: 'proItemDigestTitle', descKey: 'proItemDigestDesc' },
  { id: 'oauth', titleKey: 'proItemOauthTitle', descKey: 'proItemOauthDesc' },
  { id: 'binary', titleKey: 'proItemBinaryTitle', descKey: 'proItemBinaryDesc' },
  { id: 'scripts', titleKey: 'proItemScriptsTitle', descKey: 'proItemScriptsDesc' },
  { id: 'testsResp', titleKey: 'proItemTestsTitle', descKey: 'proItemTestsDesc' },
  { id: 'codegen', titleKey: 'proItemCodegenTitle', descKey: 'proItemCodegenDesc' },
  { id: 'loadtest', titleKey: 'proItemLoadtestTitle', descKey: 'proItemLoadtestDesc' },
];

const PRO_MODAL_HIGHLIGHT = {
  snapshots: 'testsResp',
  diff: 'testsResp',
  bruno: 'importCollections',
};

let lastProFeatureId = null;
let loadUnsub = null;
let loadRunId = null;
let lastLoadReport = null;
let loadHistory = [];
let loadBusy = false;
let loadManifest = null;
let loadPlatformId = 'windows-amd64';

function showProModal(featureId) {
  hideActionMenus();
  const titleEl = $('proModalTitle');
  if (state.isPro) {
    lastProFeatureId = null;
    if (titleEl) titleEl.textContent = I18nManager.t('proModalTitleActive');
    $('proModalText').textContent = I18nManager.t('proModalBillingLeadPro');
    $('proModalList').replaceChildren();
    $('proModal').classList.remove('hidden');
    renderBillingUi();
    return;
  }
  lastProFeatureId = featureId || lastProFeatureId;
  if (titleEl) titleEl.textContent = I18nManager.t('proModalTitle');
  if (featureId) {
    const name = featureName(featureId);
    const specific = I18nManager.t(`proDesc_${featureId}`, '');
    $('proModalText').textContent = specific || I18nManager.t('proModalText').replace('{name}', name);
  } else {
    $('proModalText').textContent = I18nManager.t('proModalBillingLead');
  }
  const list = $('proModalList');
  list.replaceChildren();
  const highlight = PRO_MODAL_HIGHLIGHT[featureId] || featureId;
  PRO_MODAL_ITEMS.forEach((item) => {
    const li = document.createElement('li');
    if (item.id === highlight) li.className = 'current';
    const title = document.createElement('strong');
    title.textContent = I18nManager.t(item.titleKey);
    const desc = document.createElement('span');
    desc.className = 'pro-item-desc';
    desc.textContent = I18nManager.t(item.descKey);
    li.append(title, desc);
    list.appendChild(li);
  });
  $('proModal').classList.remove('hidden');
  renderBillingUi();
}

function requirePro(featureId) {
  if (state.isPro) return true;
  showProModal(featureId);
  return false;
}

function syncProOptionLabels() {
  document.querySelectorAll('option[data-pro]').forEach((el) => {
    const key = el.getAttribute('data-i18n');
    const base = key ? I18nManager.t(key) : (el.dataset.proBase || el.textContent.replace(/\s·\sPRO$/, ''));
    el.dataset.proBase = base;
    el.textContent = state.isPro ? base : `${base} · PRO`;
  });
}

function applyProUi() {
  document.body.classList.toggle('is-store-install', !isUnpackedInstall());
  document.body.classList.toggle('is-unpacked-install', isUnpackedInstall());
  document.body.classList.toggle('is-pro', state.isPro);
  document.body.classList.toggle('is-free', !state.isPro);
  const planBtn = $('proPlanBtn');
  if (planBtn) {
    planBtn.setAttribute('aria-pressed', state.isPro ? 'true' : 'false');
    planBtn.title = I18nManager.t(state.isPro ? 'proPlanBtnTitlePro' : 'proPlanBtnTitle');
  }
  const settingsPro = $('settingsProBtn');
  if (settingsPro) settingsPro.textContent = I18nManager.t(state.isPro ? 'settingsLicenseBtn' : 'proPlanBtn');
  syncProOptionLabels();
  state.historyLimit = historyLimitFor(state.isPro);
  const maxInput = $('settingsHistoryMax');
  if (maxInput) {
    maxInput.max = String(state.historyLimit);
    if (Number(maxInput.value) > state.historyLimit) maxInput.value = String(state.historyLimit);
  }
  $('historyProHint')?.toggleAttribute('hidden', state.isPro);
  if (historyManager.items?.length > state.historyLimit) {
    historyManager.items = historyManager.items.slice(0, state.historyLimit);
    historyManager.save();
  }

  if (!state.isPro) {
    state.tabs.forEach((tab) => {
      if (!FREE_AUTH.has(tab.authType)) tab.authType = 'none';
      if (!FREE_BODY.has(tab.bodyType)) tab.bodyType = 'json';
      if (isSocketMethod(tab.method)) tab.method = 'GET';
    });
    const auth = $('authType');
    if (auth && !FREE_AUTH.has(auth.value)) {
      auth.value = 'none';
      toggleAuth();
    }
    const body = $('bodyType');
    if (body && !FREE_BODY.has(body.value)) {
      body.value = 'json';
    }
    const pane = document.querySelector('#reqSubtabs button.active')?.dataset.pane;
    if (pane && !FREE_REQ_PANES.has(pane)) showPane('params');
    const rpane = document.querySelector('#respSubtabs button.active')?.dataset.rpane;
    if (rpane && !FREE_RESP_PANES.has(rpane)) showResp('body');
    renderTabs();
    persistWorkspace();
  }
  updateFreeQuotaHint();
  renderCollections();
  if (state.tabs.length) writeTabToForm();
  else syncNoRequestUi();
}

async function refreshEntitlements() {
  const stored = await chrome.storage.local.get(['isPro', 'license']);
  state.isPro = resolveIsPro({
    unpacked: isUnpackedInstall(),
    licensed: hasActiveLicense(stored.license),
    storedDev: stored.isPro,
  });
  applyProUi();
  await renderBillingUi();
}

async function renderBillingUi() {
  const stored = await chrome.storage.local.get(['license']);
  const license = stored.license;
  const t = (key, fallback) => I18nManager.t(key, fallback);
  if ($('billingStatus')) $('billingStatus').textContent = billingStatusText(license, t);
  const price = BILLING_CONFIG.priceLabel || `$${BILLING_CONFIG.priceUsd}`;
  const period = t(`billingPeriod_${BILLING_CONFIG.interval || 'year'}`);
  const checkoutBtn = $('proCheckoutBtn');
  if (checkoutBtn) {
    checkoutBtn.disabled = !checkoutConfigured();
    checkoutBtn.textContent = checkoutConfigured()
      ? t('proCheckoutBtn').replace('{price}', price).replace('{period}', period)
      : t('proCheckoutMissing');
  }
  if ($('billingPlanHint')) {
    $('billingPlanHint').textContent = t('billingPlanHint')
      .replace('{price}', price)
      .replace('{period}', period)
      .replace('{n}', String(BILLING_CONFIG.activationLimit || 3));
  }
  const keyInput = $('proLicenseKey');
  if (keyInput && license?.key && !keyInput.value) keyInput.value = license.key;
  if ($('proClearLicenseBtn')) $('proClearLicenseBtn').hidden = !license?.key;
}

function showBillingError(err) {
  const el = $('billingError');
  if (!el) return;
  const code = err?.code || '';
  const mapped = code ? I18nManager.t(`billingErr_${code}`, '') : '';
  const text = (mapped || err?.message || I18nManager.t('billingErr_invalid_license'))
    .replace('{n}', String(BILLING_CONFIG.activationLimit || 3));
  el.textContent = text;
  el.hidden = !el.textContent;
}

async function setPro(enabled) {
  const wasPro = state.isPro;
  if (!isUnpackedInstall()) {
    const license = (await chrome.storage.local.get(['license'])).license;
    state.isPro = hasActiveLicense(license);
    applyProUi();
    persistWorkspace();
    return;
  }
  state.isPro = Boolean(enabled);
  await chrome.storage.local.set({ isPro: state.isPro });
  applyProUi();
  persistWorkspace();
  if (wasPro && !state.isPro && collectionsManager.collections.length > FREE_COLLECTION_LIMIT) {
    const extra = collectionsManager.collections.length - FREE_COLLECTION_LIMIT;
    UIHelpers.showToast(I18nManager.t('freeCollectionOverQuota').replace('{n}', String(extra)), 'info');
  }
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes.license) {
    refreshEntitlements();
    return;
  }
  if (!changes.isPro || !isUnpackedInstall()) return;
  const next = Boolean(changes.isPro.newValue);
  if (next === state.isPro) return;
  setPro(next);
});

function current() {
  return state.tabs.find((t) => t.id === state.activeId) || null;
}

function tabFromDraft(partial = {}) {
  const tab = {
    ...emptyRequest(partial),
    name: partial.name || I18nManager.t('defaultRequestName'),
    id: partial.id || newId(),
    params: partial.params || parseUrlParams(partial.url || ''),
    pathParams: partial.pathParams || [],
    auth: {
      token: '',
      user: '',
      pass: '',
      apiKeyName: 'X-API-Key',
      apiKeyValue: '',
      apiKeyIn: 'header',
      grant: 'client_credentials',
      authUrl: '',
      tokenUrl: '',
      clientId: '',
      clientSecret: '',
      scope: '',
      refresh: '',
      ...(partial.auth || {}),
    },
    files: [],
    binary: null,
    response: null,
    snapshot: null,
    testResults: [],
    collectionId: partial.collectionId || null,
    collectionItemId: partial.collectionItemId || null,
    savedFingerprint: partial.savedFingerprint || null,
  };
  if (!partial.authType && !partial.collectionItemId) tab.authType = 'inherit';
  if (!tab.savedFingerprint) markTabClean(tab);
  return tab;
}

async function persistWorkspace() {
  await storage.set('workspace_tabs', {
    tabs: state.tabs.map(({ files, binary, ...rest }) => rest),
    activeId: state.activeId,
  });
}

function collectionRequestPayload(tab) {
  return {
    type: 'request',
    id: tab.collectionItemId,
    name: tab.name,
    method: tab.method,
    url: tab.url,
    headers: tab.headers,
    params: tab.params,
    pathParams: tab.pathParams,
    bodyType: tab.bodyType,
    body: tab.body,
    authType: tab.authType,
    auth: tab.auth,
    preRequest: tab.preRequest,
    tests: tab.tests,
    docs: tab.docs,
    graphqlQuery: tab.graphqlQuery,
    graphqlVariables: tab.graphqlVariables,
    followRedirects: tab.followRedirects,
  };
}

function totalSavedRequests() {
  return collectionsManager.collections.reduce((n, coll) => n + flattenRequests(coll.items).length, 0);
}

function markTabClean(tab) {
  if (!tab) return;
  tab.savedFingerprint = requestEditFingerprint(tab);
}

function fingerprintFromSavedItem(item) {
  return requestEditFingerprint(tabFromDraft({ ...item, savedFingerprint: '__baseline__' }));
}

function isTabDirty(tab) {
  if (!tab || tab.id === COLLECTION_RUN_TAB_ID) return false;
  if (!tab.savedFingerprint) markTabClean(tab);
  return requestEditFingerprint(tab) !== tab.savedFingerprint;
}

function updateDirtyUi() {
  const active = current();
  const saveBtn = $('saveRequestBtn');
  if (saveBtn) {
    const dirty = Boolean(active && isTabDirty(active));
    saveBtn.classList.toggle('needs-save', dirty);
    saveBtn.title = dirty ? I18nManager.t('unsavedBadge') : '';
  }
}

async function saveCurrentRequest() {
  readFormIntoTab();
  return saveTab(current());
}

async function saveTab(tab) {
  if (!tab || tab.id === COLLECTION_RUN_TAB_ID) return false;
  if (!state.selectedCollectionId && !tab.collectionId) {
    if (!canAddCollection(state.isPro, collectionsManager.collections.length)) {
      UIHelpers.showToast(I18nManager.t('freeCollectionLimit'), 'error');
      return false;
    }
    const name = prompt(I18nManager.t('newCollectionNamePlaceholder'), I18nManager.t('defaultCollectionName'));
    if (!name?.trim()) return false;
    const created = await collectionsManager.create(name.trim());
    activateCollection(created.id);
  }
  const collectionId = tab.collectionId && (!state.selectedCollectionId || String(tab.collectionId) === String(state.selectedCollectionId))
    ? tab.collectionId
    : (state.selectedCollectionId || tab.collectionId);
  if (collectionId && !collectionUnlocked(collectionId)) {
    UIHelpers.showToast(I18nManager.t('freeCollectionLocked'), 'error');
    requirePro('collections');
    return false;
  }
  const folderId = String(collectionId) === String(state.selectedCollectionId) ? state.selectedFolderId : null;
  if (tab.collectionItemId && tab.collectionId && String(tab.collectionId) === String(collectionId)) {
    await collectionsManager.updateRequest(collectionId, tab.collectionItemId, collectionRequestPayload(tab));
    await collectionsManager.moveItem(collectionId, tab.collectionItemId, folderId);
  } else {
    if (!canAddRequest(state.isPro, totalSavedRequests())) {
      UIHelpers.showToast(I18nManager.t('freeRequestLimit'), 'error');
      return false;
    }
    const saved = await collectionsManager.addRequest(
      collectionId,
      collectionRequestPayload({ ...tab, collectionItemId: newId() }),
      folderId
    );
    tab.collectionId = collectionId;
    tab.collectionItemId = saved.id;
  }
  markTabClean(tab);
  persistWorkspace();
  renderTabs();
  renderCollections();
  UIHelpers.showToast(I18nManager.t('requestSaved'), 'success');
  return true;
}

function findOpenCollectionTab(collectionId, itemId) {
  return state.tabs.find(
    (t) => String(t.collectionId) === String(collectionId) && String(t.collectionItemId) === String(itemId)
  );
}

function bindKv(container, list, fields, onChange) {
  container.replaceChildren();
  list.forEach((row, i) => {
    const wrap = document.createElement('div');
    wrap.className = 'kv-row';
    const enabled = document.createElement('input');
    enabled.type = 'checkbox';
    enabled.checked = row.enabled !== false;
    enabled.onchange = () => {
      row.enabled = enabled.checked;
      onChange();
    };
    fields.forEach((field) => {
      const input = document.createElement('input');
      input.placeholder = I18nManager.t(field === 'key' ? 'kvKey' : 'kvValue');
      input.value = row[field] || '';
      input.oninput = () => {
        row[field] = input.value;
        onChange();
      };
      wrap.appendChild(input);
    });
    const del = document.createElement('button');
    del.className = 'btn small';
    del.textContent = '×';
    del.onclick = () => {
      list.splice(i, 1);
      onChange();
      bindKv(container, list, fields, onChange);
    };
    wrap.prepend(enabled);
    wrap.appendChild(del);
    container.appendChild(wrap);
  });
}

function readFormIntoTab() {
  const tab = current();
  if (!tab) return;
  tab.method = $('methodSelect').value;
  tab.url = $('urlInput').value;
  tab.bodyType = $('bodyType').value;
  tab.body = $('bodyEditor').value;
  tab.authType = $('authType').value;
  tab.auth.token = $('authToken').value;
  tab.auth.user = $('basicUser').value;
  tab.auth.pass = $('basicPass').value;
  tab.auth.apiKeyName = $('apiKeyName').value;
  tab.auth.apiKeyValue = $('apiKeyValue').value;
  tab.auth.apiKeyIn = $('apiKeyIn').value;
  tab.auth.grant = $('oauthGrant').value;
  tab.auth.authUrl = $('oauthAuthUrl').value;
  tab.auth.tokenUrl = $('oauthTokenUrl').value;
  tab.auth.clientId = $('oauthClientId').value;
  tab.auth.clientSecret = $('oauthClientSecret').value;
  tab.auth.scope = $('oauthScope').value;
  tab.auth.refresh = $('oauthRefresh').value;
  tab.preRequest = $('preRequest').value;
  tab.tests = $('tests').value;
  tab.docs = $('docs').value;
  tab.name = $('reqName').value.trim() || tab.name;
  tab.graphqlQuery = $('graphqlQuery').value;
  tab.graphqlVariables = $('graphqlVariables').value;
  tab.followRedirects = $('followRedirects').checked;
}

function focusCollectionForTab(tab) {
  if (!tab?.collectionId) return;
  const coll = collectionsManager.collections.find((c) => String(c.id) === String(tab.collectionId));
  const folderId = coll && tab.collectionItemId ? findParentId(coll.items, tab.collectionItemId) : null;
  activateCollection(tab.collectionId, folderId || null);
  if (coll && tab.collectionItemId) expandFoldersToItem(coll.items, tab.collectionItemId);
}

function syncNoRequestUi() {
  const empty = !current();
  document.body.classList.toggle('no-open-request', empty);
  $('noRequestHint')?.classList.toggle('hidden', !empty);
}

function writeTabToForm() {
  const tab = current();
  if (!tab) {
    renderTabs();
    syncNoRequestUi();
    renderCollections();
    updateDirtyUi();
    return;
  }
  $('methodSelect').value = tab.method;
  $('urlInput').value = tab.url;
  $('bodyType').value = tab.bodyType;
  $('bodyEditor').value = tab.body || '';
  $('authType').value = tab.authType;
  $('authToken').value = tab.auth.token || '';
  $('basicUser').value = tab.auth.user || '';
  $('basicPass').value = tab.auth.pass || '';
  $('apiKeyName').value = tab.auth.apiKeyName || 'X-API-Key';
  $('apiKeyValue').value = tab.auth.apiKeyValue || '';
  $('apiKeyIn').value = tab.auth.apiKeyIn || 'header';
  $('oauthGrant').value = tab.auth.grant || 'client_credentials';
  $('oauthAuthUrl').value = tab.auth.authUrl || '';
  $('oauthTokenUrl').value = tab.auth.tokenUrl || '';
  $('oauthClientId').value = tab.auth.clientId || '';
  $('oauthClientSecret').value = tab.auth.clientSecret || '';
  $('oauthScope').value = tab.auth.scope || '';
  $('oauthRefresh').value = tab.auth.refresh || '';
  $('preRequest').value = tab.preRequest || '';
  $('tests').value = tab.tests || '';
  $('docs').value = tab.docs || '';
  $('reqName').value = tab.name || '';
  $('graphqlQuery').value = tab.graphqlQuery || '';
  $('graphqlVariables').value = tab.graphqlVariables || '';
  $('followRedirects').checked = tab.followRedirects !== false;
  toggleAuth();
  toggleBodyJsonTools();
  renderKvs();
  renderResponse(tab);
  renderTabs();
  syncWorkspaceMode();
  syncNoRequestUi();
  updateEnvHint();
  updateFileLabels();
  renderCollections();
}

function renderKvs() {
  const tab = current();
  if (!tab) return;
  bindKv($('queryList'), tab.params, ['key', 'value'], () => {
    tab.url = applyParamsToUrl(tab.url.split('?')[0], tab.params);
    $('urlInput').value = tab.url;
    noteRequestEdited();
  });
  bindKv($('pathList'), tab.pathParams, ['key', 'value'], () => noteRequestEdited());
  bindKv($('headersList'), tab.headers, ['key', 'value'], () => noteRequestEdited());
}

function renderTabs() {
  const box = $('reqTabs');
  box.replaceChildren();
  state.tabs.forEach((tab) => {
    const dirty = isTabDirty(tab);
    const chip = document.createElement('div');
    chip.className = `tab-chip${tab.id === state.activeId ? ' active' : ''}${dirty ? ' dirty' : ''}`;
    if (dirty) chip.title = I18nManager.t('unsavedBadge');
    const m = document.createElement('span');
    m.className = `method ${tab.method}`;
    m.textContent = tab.method;
    I18nManager.markNoTranslate(m);
    const name = document.createElement('span');
    name.className = 'tab-chip-name';
    name.textContent = tab.name || I18nManager.t('defaultRequestName');
    name.title = I18nManager.t('renameRequestHint');
    name.ondblclick = (e) => {
      e.stopPropagation();
      state.activeId = tab.id;
      writeTabToForm();
      const input = $('reqName');
      input.focus();
      input.select();
    };
    const close = document.createElement('span');
    close.className = 'tab-close';
    close.textContent = '×';
    close.onclick = (e) => {
      e.stopPropagation();
      requestCloseTab(tab.id);
    };
    chip.append(m, name);
    if (dirty) {
      const dot = document.createElement('span');
      dot.className = 'dirty-dot';
      dot.dataset.testid = 'dirty-dot';
      dot.title = I18nManager.t('unsavedBadge');
      chip.appendChild(dot);
    }
    chip.appendChild(close);
    chip.onclick = () => {
      if (tab.id !== state.activeId) closeSocket(true);
      readFormIntoTab();
      state.activeId = tab.id;
      focusCollectionForTab(tab);
      writeTabToForm();
    };
    box.appendChild(chip);
  });
  updateDirtyUi();
  requestAnimationFrame(() => requestAnimationFrame(scrollActiveTabIntoView));
}

function scrollActiveTabIntoView() {
  const box = $('reqTabs');
  const chip = box?.querySelector('.tab-chip.active');
  if (!box || !chip) return;
  const chipRect = chip.getBoundingClientRect();
  const boxRect = box.getBoundingClientRect();
  const pad = 12;
  if (chipRect.left < boxRect.left + pad) {
    box.scrollLeft -= boxRect.left + pad - chipRect.left;
  } else if (chipRect.right > boxRect.right - pad) {
    box.scrollLeft += chipRect.right - (boxRect.right - pad);
  }
}

function replaceActiveTab(partial) {
  const prev = current();
  const tab = tabFromDraft({ ...(prev || {}), ...partial, id: prev?.id || newId() });
  if (prev) {
    const i = state.tabs.findIndex((t) => t.id === prev.id);
    state.tabs[i] = tab;
  } else {
    state.tabs = [tab];
  }
  state.activeId = tab.id;
  writeTabToForm();
  persistWorkspace();
}

function loadCollectionRunTab(partial) {
  const prev = current();
  if (prev && prev.id !== COLLECTION_RUN_TAB_ID) readFormIntoTab();
  if (prev && prev.id !== COLLECTION_RUN_TAB_ID) closeSocket(true);
  const tab = tabFromDraft({ ...partial, id: COLLECTION_RUN_TAB_ID });
  const i = state.tabs.findIndex((t) => t.id === COLLECTION_RUN_TAB_ID);
  if (i >= 0) state.tabs[i] = tab;
  else state.tabs.push(tab);
  state.activeId = COLLECTION_RUN_TAB_ID;
  writeTabToForm();
}

function openTab(partial) {
  if (partial?.collectionId && partial?.collectionItemId) {
    const existing = findOpenCollectionTab(partial.collectionId, partial.collectionItemId);
    if (existing) {
      if (state.tabs.length && existing.id !== state.activeId) readFormIntoTab();
      if (existing.id !== state.activeId) {
        closeSocket(true);
        state.activeId = existing.id;
      }
      focusCollectionForTab(existing);
      writeTabToForm();
      return existing;
    }
  }
  if (state.tabs.length) readFormIntoTab();
  const tab = tabFromDraft(partial);
  state.tabs.push(tab);
  state.activeId = tab.id;
  focusCollectionForTab(tab);
  writeTabToForm();
  persistWorkspace();
}

function removeTab(id) {
  if (state.activeId === id) closeSocket(true);
  state.tabs = state.tabs.filter((t) => t.id !== id);
  if (state.activeId === id) {
    const next = state.tabs[0];
    state.activeId = next?.id ?? null;
    if (next) focusCollectionForTab(next);
  }
  writeTabToForm();
  persistWorkspace();
  renderCollections();
}

let unsavedChoiceResolve = null;

function confirmUnsaved(tab) {
  return new Promise((resolve) => {
    unsavedChoiceResolve = resolve;
    const label = tab.name || I18nManager.t('defaultRequestName');
    $('unsavedText').textContent = I18nManager.t('unsavedMessage').replace('{name}', label);
    $('unsavedModal').classList.remove('hidden');
    $('unsavedDiscardBtn')?.focus();
  });
}

function finishUnsavedChoice(choice) {
  $('unsavedModal')?.classList.add('hidden');
  const resolve = unsavedChoiceResolve;
  unsavedChoiceResolve = null;
  resolve?.(choice);
}

async function revertCollectionItem(tab) {
  if (!tab?.collectionId || !tab?.collectionItemId || !tab.savedFingerprint) return;
  const coll = collectionsManager.collections.find((c) => String(c.id) === String(tab.collectionId));
  const item = coll ? findItem(coll.items, tab.collectionItemId) : null;
  if (!item) return;
  let snap;
  try {
    snap = JSON.parse(tab.savedFingerprint);
  } catch {
    return;
  }
  Object.assign(item, {
    name: snap.name,
    method: snap.method,
    url: snap.url,
    headers: (snap.headers || []).map((row) => ({ ...row })),
    params: (snap.params || []).map((row) => ({ ...row })),
    pathParams: (snap.pathParams || []).map((row) => ({ ...row })),
    bodyType: snap.bodyType,
    body: snap.body,
    authType: snap.authType,
    auth: { ...(snap.auth || {}) },
    preRequest: snap.preRequest,
    tests: snap.tests,
    docs: snap.docs,
    graphqlQuery: snap.graphqlQuery,
    graphqlVariables: snap.graphqlVariables,
    followRedirects: snap.followRedirects,
  });
  await collectionsManager.save();
}

async function requestCloseTab(id) {
  const tab = state.tabs.find((t) => t.id === id);
  if (!tab) return;
  if (tab.id === state.activeId) readFormIntoTab();
  if (isTabDirty(tab)) {
    const choice = await confirmUnsaved(tab);
    if (choice === 'cancel' || choice == null) return;
    if (choice === 'save') {
      const ok = await saveTab(tab);
      if (!ok) return;
    } else {
      await revertCollectionItem(tab);
    }
  }
  removeTab(id);
}

function syncRequestDirty() {
  const tab = current();
  if (!tab || tab.id === COLLECTION_RUN_TAB_ID) return;
  readFormIntoTab();
  renderTabs();
  if (tab.collectionId && tab.collectionItemId) renderCollections();
}

const noteRequestEdited = debounce(syncRequestDirty, 80);

function collectionUnlocked(collectionId) {
  return isCollectionUnlocked(state.isPro, collectionsManager.collections, collectionId);
}

function updateFreeQuotaHint() {
  const el = $('freeQuotaHint');
  if (!el) return;
  if (state.isPro) {
    el.hidden = true;
    el.textContent = '';
    return;
  }
  const extra = Math.max(0, collectionsManager.collections.length - FREE_COLLECTION_LIMIT);
  if (!extra) {
    el.hidden = true;
    el.textContent = '';
    return;
  }
  el.hidden = false;
  el.textContent = I18nManager.t('freeCollectionOverQuota').replace('{n}', String(extra));
}

function collectionForTab(tab) {
  if (!tab) return null;
  if (tab.collectionId) {
    return collectionsManager.collections.find((c) => String(c.id) === String(tab.collectionId)) || null;
  }
  if (state.selectedCollectionId) {
    return collectionsManager.collections.find((c) => String(c.id) === String(state.selectedCollectionId)) || null;
  }
  return null;
}

function resolvedAuthForTab(tab) {
  return resolveInheritedAuth(collectionForTab(tab), tab?.collectionItemId || null, tab, {
    folderId: state.selectedFolderId,
  });
}

function authTypeLabel(type) {
  const map = {
    inherit: 'authInherit',
    none: 'authNone',
    bearer: 'authBearer',
    basic: 'authBasic',
    apikey: 'authApiKey',
    digest: 'authDigest',
    oauth2: 'authOauth2',
  };
  return I18nManager.t(map[type] || 'authNone');
}

function toggleAuthFields(type, ids) {
  $(ids.hint) && ($(ids.hint).textContent = I18nManager.t(`authHint_${type}`) || '');
  $(ids.bearer)?.classList.toggle('hidden', type !== 'bearer');
  $(ids.basic)?.classList.toggle('hidden', type !== 'basic' && type !== 'digest');
  $(ids.digestHint)?.classList.toggle('hidden', type !== 'digest');
  $(ids.apikey)?.classList.toggle('hidden', type !== 'apikey');
  $(ids.oauth)?.classList.toggle('hidden', type !== 'oauth2');
}

function toggleAuth() {
  const type = $('authType')?.value || 'none';
  if (type === 'inherit') {
    const resolved = resolvedAuthForTab(current());
    if ($('authHint')) {
      $('authHint').textContent = I18nManager.t('authHint_inherit').replace('{type}', authTypeLabel(resolved.authType));
    }
    $('authBearerFields')?.classList.add('hidden');
    $('basicAuthFields')?.classList.add('hidden');
    $('digestHint')?.classList.add('hidden');
    $('apiKeyFields')?.classList.add('hidden');
    $('oauth2Fields')?.classList.add('hidden');
    return;
  }
  toggleAuthFields(type, {
    hint: 'authHint',
    bearer: 'authBearerFields',
    basic: 'basicAuthFields',
    digestHint: 'digestHint',
    apikey: 'apiKeyFields',
    oauth: 'oauth2Fields',
  });
}

function updateFileLabels() {
  const files = current()?.files || [];
  const multiLabel = $('multiFilesLabel');
  if (multiLabel) {
    multiLabel.textContent = files.length ? '' : I18nManager.t('noFileChosen');
  }
  const multiList = $('multiFilesList');
  if (multiList) {
    multiList.innerHTML = '';
    files.forEach((file, index) => {
      const row = document.createElement('div');
      row.className = 'multi-file-row';
      const nameInput = document.createElement('input');
      nameInput.type = 'text';
      nameInput.className = 'multi-file-name';
      nameInput.value = file.name || 'file';
      const fieldNamePlaceholder = I18nManager.t('multipartFieldNamePlaceholder');
      nameInput.placeholder = fieldNamePlaceholder;
      nameInput.title = fieldNamePlaceholder;
      nameInput.oninput = () => {
        file.name = nameInput.value;
      };
      const fileLabel = document.createElement('span');
      fileLabel.className = 'file-label';
      fileLabel.textContent = file.fileName || file.name || '';
      fileLabel.title = fileLabel.textContent;
      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'btn small';
      removeBtn.textContent = '×';
      removeBtn.title = I18nManager.t('removeFileBtn');
      removeBtn.setAttribute('aria-label', removeBtn.title);
      removeBtn.onclick = () => {
        const tab = current();
        if (!tab?.files) return;
        tab.files.splice(index, 1);
        updateFileLabels();
      };
      row.append(nameInput, fileLabel, removeBtn);
      multiList.append(row);
    });
  }
  const binLabel = $('binaryFileLabel');
  if (binLabel) {
    const file = $('binaryFile')?.files?.[0];
    binLabel.textContent = file ? file.name : I18nManager.t('noFileChosen');
  }
}

function isJsonBodyType(type = $('bodyType')?.value) {
  return type === 'json' || type === 'graphql';
}

function toggleBodyJsonTools() {
  const on = isJsonBodyType();
  ['formatJsonBtn', 'minifyJsonBtn'].forEach((id) => {
    const btn = $(id);
    if (!btn) return;
    btn.disabled = !on;
    btn.title = on ? '' : I18nManager.t('jsonToolsNeedJson');
  });
  if (!on) $('jsonError').textContent = '';
}

function syncWorkspaceMode() {
  const socket = isSocketMethod($('methodSelect').value);
  $('httpActions')?.classList.toggle('hidden', socket);
  $('wsActions')?.classList.toggle('hidden', !socket);
  $('httpSplit')?.classList.toggle('hidden', socket);
  $('wsWorkspace')?.classList.toggle('hidden', !socket);
  const sse = $('methodSelect').value === 'SSE';
  if (socket) {
    $('urlInput').placeholder = sse ? 'https://example.com/events' : 'wss://echo.websocket.org';
    $('wsSendBtn')?.classList.toggle('hidden', sse);
    $('wsMessageInput')?.classList.toggle('hidden', sse);
    if ($('wsHelp')) $('wsHelp').textContent = I18nManager.t(sse ? 'sseHelp' : 'wsHelp');
  } else {
    $('urlInput').placeholder = I18nManager.t('urlPlaceholder');
  }
}

function addWsMessage(type, content) {
  const box = $('wsMessages');
  if (!box) return;
  const div = document.createElement('div');
  div.className = `ws-msg ${type}`;
  const time = document.createElement('span');
  time.className = 'time';
  time.textContent = new Date().toLocaleTimeString();
  div.append(time, document.createTextNode(` ${String(content ?? '')}`));
  box.appendChild(div);
  box.scrollTop = box.scrollHeight;
}

function setWsConnected(connected) {
  const status = $('wsStatus');
  if (status) {
    status.className = `ws-status ${connected ? 'online' : 'offline'}`;
    status.textContent = I18nManager.t(connected ? 'wsOnline' : 'wsOffline');
  }
  $('wsConnectBtn')?.classList.toggle('hidden', connected);
  $('wsDisconnectBtn')?.classList.toggle('hidden', !connected);
}

function closeSocket(manual = true) {
  socketSession.manualClose = manual;
  clearTimeout(socketSession.reconnectTimer);
  if (socketSession.ws) {
    socketSession.ws.onclose = null;
    socketSession.ws.close();
    socketSession.ws = null;
  }
  if (socketSession.sse) {
    socketSession.sse.close();
    socketSession.sse = null;
  }
  setWsConnected(false);
}

function prettyMaybe(data) {
  try {
    return JSON.stringify(JSON.parse(data), null, 2);
  } catch {
    return String(data);
  }
}

async function connectSocket() {
  if (!requirePro('websocket')) return;
  readFormIntoTab();
  const tab = current();
  if (!tab) return;
  const variables = await envVars();
  const url = applyEnvVars(tab.url.trim(), variables);
  closeSocket(true);
  socketSession.manualClose = false;
  if (tab.method === 'SSE') {
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error(I18nManager.t('wsSseHttp'));
    } catch (e) {
      addWsMessage('error', e.message || I18nManager.t('invalidUrl'));
      return;
    }
    socketSession.sse = new EventSource(url);
    socketSession.sse.onopen = () => {
      setWsConnected(true);
      addWsMessage('sent', `SSE ${url}`);
    };
    socketSession.sse.onmessage = (event) => addWsMessage('received', prettyMaybe(event.data));
    socketSession.sse.onerror = () => {
      addWsMessage('error', 'SSE');
      if (!socketSession.manualClose && $('wsReconnect').checked) {
        socketSession.reconnectTimer = setTimeout(connectSocket, 1500);
      } else setWsConnected(false);
    };
    return;
  }
  if (!isWebSocketUrl(url)) {
    addWsMessage('error', I18nManager.t('wsNeedUrl'));
    return;
  }
  try {
    socketSession.ws = new WebSocket(url);
    socketSession.ws.onopen = () => {
      setWsConnected(true);
      addWsMessage('sent', url);
    };
    socketSession.ws.onmessage = (event) => addWsMessage('received', prettyMaybe(event.data));
    socketSession.ws.onerror = () => addWsMessage('error', I18nManager.t('wsError'));
    socketSession.ws.onclose = () => {
      setWsConnected(false);
      addWsMessage('error', I18nManager.t('wsOffline'));
      if (!socketSession.manualClose && $('wsReconnect').checked) {
        socketSession.reconnectTimer = setTimeout(connectSocket, 1500);
      }
    };
  } catch (error) {
    addWsMessage('error', error.message);
  }
}

function sendWsMessage() {
  if ($('methodSelect').value === 'SSE') {
    addWsMessage('error', I18nManager.t('wsSseReceiveOnly'));
    return;
  }
  if (!socketSession.ws || socketSession.ws.readyState !== WebSocket.OPEN) {
    addWsMessage('error', I18nManager.t('wsNotConnected'));
    return;
  }
  const message = $('wsMessageInput').value;
  if (!message.trim()) return;
  socketSession.ws.send(message);
  addWsMessage('sent', prettyMaybe(message));
  $('wsMessageInput').value = '';
}

function openSocketWorkspace() {
  if (!requirePro('websocket')) return;
  readFormIntoTab();
  const tab = current();
  if (!isSocketMethod(tab.method)) tab.method = 'WS';
  if (!tab.url || (tab.method === 'WS' && tab.url.startsWith('http'))) tab.url = 'wss://echo.websocket.org';
  writeTabToForm();
}

async function updateEnvHint() {
  const hint = $('urlHint');
  if (!hint) return;
  const selected = $('environmentSelect')?.value;
  if (!selected) {
    hint.textContent = I18nManager.t('envHintSelect');
    return;
  }
  const vars = await envVars();
  const keys = Object.keys(vars);
  hint.textContent = I18nManager.t('envHintUsing').replace(
    '{vars}',
    keys.length ? keys.map((k) => `{{${k}}}`).join('  ') : I18nManager.t('envHintNoVars')
  );
}

function updateCollectionTarget() {
  const el = $('collectionTarget');
  if (!el) return;
  if (!state.selectedCollectionId) {
    el.textContent = I18nManager.t('collectionTargetNone');
    return;
  }
  if (!collectionUnlocked(state.selectedCollectionId)) {
    el.textContent = I18nManager.t('freeCollectionLocked');
    return;
  }
  const coll = collectionsManager.collections.find((c) => String(c.id) === String(state.selectedCollectionId));
  let folderPart = '';
  if (state.selectedFolderId && coll) {
    const folder = findItem(coll.items, state.selectedFolderId);
    folderPart = I18nManager.t('collectionTargetFolder').replace('{folder}', folder?.name || '');
  }
  el.textContent = I18nManager.t('collectionTarget').replace('{name}', coll?.name || '').replace('{folder}', folderPart);
}

async function envVars() {
  const id = $('environmentSelect').value;
  let vars = {};
  if (id && !isEnvSelectAction(id)) {
    const env = await environmentsManager.getById(id);
    vars = { ...(env?.variables || {}) };
  }
  if (state.runVarOverride) vars = { ...vars, ...state.runVarOverride };
  return vars;
}

function selectedEnvironmentId() {
  const id = $('environmentSelect')?.value;
  if (!id || isEnvSelectAction(id)) return null;
  return id;
}

async function curlVariables() {
  if (!selectedEnvironmentId()) return null;
  return envVars();
}

function authFeatureId(type) {
  if (type === 'oauth2') return 'oauth';
  if (type === 'apikey') return 'apikey';
  if (type === 'digest') return 'digest';
  return type;
}

function bodyFeatureId(type) {
  if (type === 'graphql') return 'graphql';
  return 'binary';
}

async function buildHttpFields() {
  const tab = current();
  if (!tab) return null;
  readFormIntoTab();
  if (isSocketMethod(tab.method)) return { socket: true, tab };
  let url = tab.url.trim();
  if (!url) {
    UIHelpers.showToast(I18nManager.t('enterUrl'), 'error');
    return null;
  }
  const resolved = resolvedAuthForTab(tab);
  if (!state.isPro && !FREE_AUTH.has(resolved.authType)) {
    requirePro(authFeatureId(resolved.authType));
    return null;
  }
  if (!state.isPro && !FREE_BODY.has(tab.bodyType)) {
    requirePro(bodyFeatureId(tab.bodyType));
    return null;
  }
  const ctx = { variables: await envVars(), request: tab };
  if (state.isPro && tab.preRequest) {
    try {
      await runPreRequest(tab.preRequest, ctx);
    } catch (e) {
      UIHelpers.showToast(I18nManager.t('preRequestFailed').replace('{error}', e.message), 'error');
      return null;
    }
  }
  url = applyEnvVars(applyPathParams(applyParamsToUrl(url, tab.params), tab.pathParams), ctx.variables);
  tab.sentUrl = url;
  if (!isHttpUrl(url)) {
    UIHelpers.showToast(I18nManager.t('invalidUrl'), 'error');
    return null;
  }
  const headers = applyEnvToHeaders(
    Object.fromEntries((tab.headers || []).filter((h) => h.key && h.enabled !== false).map((h) => [h.key, h.value])),
    ctx.variables
  );
  const auth = { ...(resolved.auth || {}) };
  if (resolved.authType === 'bearer' && auth.token) {
    headers.Authorization = `Bearer ${applyEnvVars(auth.token, ctx.variables)}`;
  } else if (resolved.authType === 'basic') {
    headers.Authorization = `Basic ${utf8ToBase64(`${applyEnvVars(auth.user || '', ctx.variables)}:${applyEnvVars(auth.pass || '', ctx.variables)}`)}`;
  } else if (resolved.authType === 'apikey' && auth.apiKeyName) {
    const value = applyEnvVars(auth.apiKeyValue, ctx.variables);
    if (auth.apiKeyIn === 'query') {
      const u = new URL(url);
      u.searchParams.set(auth.apiKeyName, value);
      url = u.toString();
    } else headers[auth.apiKeyName] = value;
  } else if (resolved.authType === 'oauth2') {
    headers.Authorization = `Bearer ${await resolveOAuth({ ...tab, authType: 'oauth2', auth }, ctx.variables)}`;
  } else if (resolved.authType === 'digest') {
    headers['X-Digest-User'] = applyEnvVars(auth.user || '', ctx.variables);
    headers['X-Digest-Pass'] = applyEnvVars(auth.pass || '', ctx.variables);
  }

  let body = applyEnvVars(tab.body, ctx.variables);
  let multipart = null;
  let binaryBody = null;
  if (tab.bodyType === 'json' || tab.bodyType === 'graphql') {
    try {
      JSON.parse(body || 'null');
    } catch {
      UIHelpers.showToast(I18nManager.t('invalidJson'), 'error');
      return null;
    }
    headers['Content-Type'] = headers['Content-Type'] || 'application/json';
  } else if (tab.bodyType === 'form') {
    headers['Content-Type'] = headers['Content-Type'] || 'application/x-www-form-urlencoded';
  } else if (tab.bodyType === 'multipart') {
    multipart = parseMultipartFields(body);
    for (const file of tab.files || []) {
      multipart.push({ ...file, name: String(file.name || '').trim() || 'file' });
    }
    delete headers['Content-Type'];
    body = null;
  } else if (tab.bodyType === 'binary' && tab.binary) {
    binaryBody = tab.binary;
    body = null;
  } else if (tab.bodyType === 'none') body = null;

  return { tab, ctx, url, headers, body, multipart, binaryBody, resolved };
}

async function sendCurrent() {
  const built = await buildHttpFields();
  if (!built) return;
  const { tab } = built;
  if (built.socket) {
    await connectSocket();
    return;
  }
  const { url, headers, body, multipart, binaryBody, ctx } = built;

  const requestId = newId();
  state.sendingId = requestId;
  $('sendBtn').hidden = true;
  $('cancelBtn').hidden = false;
  const payload = {
    method: tab.method,
    url,
    headers,
    body,
    timeout: state.timeout,
    multipart,
    binaryBody,
    requestId,
    followRedirects: tab.followRedirects,
    digest: built.resolved?.authType === 'digest'
      ? {
          username: applyEnvVars(built.resolved.auth.user || '', ctx.variables),
          password: applyEnvVars(built.resolved.auth.pass || '', ctx.variables),
        }
      : null,
  };
  const response = await apiClient.sendRequest(payload);
  state.sendingId = null;
  $('sendBtn').hidden = false;
  $('cancelBtn').hidden = true;
  tab.response = response;
  try {
    tab.testResults = state.isPro ? await runTests(applyEnvVars(tab.tests || '', ctx.variables), response, ctx) : [];
  } catch (error) {
    tab.testResults = [{ name: 'tests', pass: false, error: error.message }];
  }
  state.lastRequest = payload;
  renderResponse(tab);
  try {
    await historyManager.add(
      {
        name: tab.name,
        method: tab.method,
        url,
        headers: sanitizeHeadersForStorage(tab.headers),
        body: tab.body,
        bodyType: tab.bodyType,
        authType: tab.authType,
        status: response.status,
        time: response.time,
        size: response.size,
        timestamp: Date.now(),
      },
      state.historyLimit
    );
    renderHistory();
    fillUrlHistory();
  } catch {}
  persistWorkspace();
}

async function resolveOAuth(tab, variables) {
  if (tab.auth.grant === 'authorization_code' && !tab.auth.token) {
    const launched = await launchAuthCode({
      authUrl: applyEnvVars(tab.auth.authUrl, variables),
      clientId: applyEnvVars(tab.auth.clientId, variables),
      scope: applyEnvVars(tab.auth.scope, variables),
    });
    const tokens = await exchangeCode({
      tokenUrl: applyEnvVars(tab.auth.tokenUrl, variables),
      clientId: applyEnvVars(tab.auth.clientId, variables),
      clientSecret: applyEnvVars(tab.auth.clientSecret, variables),
      code: launched.code,
      verifier: launched.verifier,
    });
    tab.auth.token = tokens.access_token;
    tab.auth.refresh = tokens.refresh_token || tab.auth.refresh;
    $('authToken').value = tab.auth.token;
  }
  if (!tab.auth.token && tab.auth.refresh) {
    const tokens = await refreshToken({
      tokenUrl: applyEnvVars(tab.auth.tokenUrl, variables),
      clientId: applyEnvVars(tab.auth.clientId, variables),
      clientSecret: applyEnvVars(tab.auth.clientSecret, variables),
      refresh: tab.auth.refresh,
    });
    tab.auth.token = tokens.access_token;
  }
  if (tab.auth.grant === 'client_credentials' && !tab.auth.token) {
    const body = new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: applyEnvVars(tab.auth.clientId, variables),
      client_secret: applyEnvVars(tab.auth.clientSecret, variables),
    });
    if (tab.auth.scope) body.set('scope', applyEnvVars(tab.auth.scope, variables));
    const res = await apiClient.sendRequest({
      method: 'POST',
      url: applyEnvVars(tab.auth.tokenUrl, variables),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
      timeout: state.timeout,
    });
    const json = JSON.parse(res.body || '{}');
    if (!json.access_token) throw new Error(I18nManager.t('oauthFailed'));
    tab.auth.token = json.access_token;
    tab.auth.refresh = json.refresh_token || '';
  }
  return tab.auth.token;
}

function clearResponsePreview() {
  const iframe = $('responsePreview');
  const img = $('responsePreviewImg');
  iframe?.removeAttribute('srcdoc');
  iframe?.classList.add('hidden');
  if (img) {
    img.removeAttribute('src');
    img.classList.add('hidden');
  }
  $('responsePreviewEmpty')?.classList.add('hidden');
}

function fillResponsePreview(res) {
  clearResponsePreview();
  const ct = res.headers?.['content-type'] || res.contentType || '';
  if (isHtmlContentType(ct) && !res.truncated) {
    $('responsePreview').srcdoc = res.body;
    $('responsePreview').classList.remove('hidden');
    return;
  }
  if (isImageContentType(ct) && res.bodyBase64) {
    $('responsePreviewImg').src = imageDataUrl(ct, res.bodyBase64);
    $('responsePreviewImg').classList.remove('hidden');
    return;
  }
  $('responsePreviewEmpty')?.classList.remove('hidden');
}

function applyRespView() {
  const view = state.respView || 'pretty';
  document.querySelectorAll('#respViewModes [data-rview]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.rview === view);
  });
  $('responsePretty')?.classList.toggle('hidden', view !== 'pretty');
  $('responseRawWrap')?.classList.toggle('hidden', view !== 'raw');
  $('responsePreviewWrap')?.classList.toggle('hidden', view !== 'preview');
}

function toggleJsonTreeNode(node) {
  const collapsed = node.classList.toggle('is-collapsed');
  node.dataset.expanded = collapsed ? 'false' : 'true';
  const btn = node.querySelector(':scope > .jt-line > .jt-toggle');
  if (btn) {
    btn.textContent = collapsed ? '▸' : '▾';
    btn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
  }
  node.querySelector(':scope > .jt-line > .jt-summary')?.classList.toggle('hidden', !collapsed);
}

function renderResponse(tab) {
  const res = tab.response;
  const status = $('responseStatus');
  if (!res) {
    status.textContent = '—';
    const empty = I18nManager.t('responseEmpty');
    $('responseBody').textContent = empty;
    $('responsePretty').textContent = empty;
    $('responseRawWrap').textContent = empty;
    clearResponsePreview();
    return;
  }
  status.textContent = `${res.status} ${res.statusText || ''}`;
  status.className = `badge ${res.ok ? 'ok' : 'bad'}`;
  $('responseTime').textContent = res.timings ? `${res.timings.total}ms` : `${res.time || 0}ms`;
  $('responseSize').textContent = UIHelpers.formatSize(res.size || 0);
  $('responseTtfb').textContent = res.timings ? `TTFB ${res.timings.ttfb}ms · dl ${res.timings.download}ms` : '';
  const bodyText = res.body || res.error || '';
  $('responseBody').textContent = bodyText;
  const ct = res.headers?.['content-type'] || res.contentType || '';
  $('responsePretty').innerHTML = renderPrettyHtml(bodyText, ct);
  $('responseRawWrap').innerHTML = renderRawHtml(bodyText);
  fillResponsePreview(res);
  applyRespView();
  $('responseHeaders').textContent = JSON.stringify(res.headers || {}, null, 2);
  $('responseRedirects').textContent = JSON.stringify(res.redirects || [], null, 2);
  const hintKey = hintForResponse(res);
  $('respHint').textContent = hintKey ? I18nManager.t(hintKey) : '';
  const tests = $('testResults');
  tests.replaceChildren();
  (tab.testResults || []).forEach((t) => {
    const div = document.createElement('div');
    div.className = `test-item ${t.pass ? 'pass' : 'fail'}`;
    div.textContent = `${t.pass ? I18nManager.t('testPass') : I18nManager.t('testFail')} ${t.name}${t.error ? ` — ${t.error}` : ''}`;
    tests.appendChild(div);
  });
  const diff = $('diffView');
  diff.replaceChildren();
  if (tab.snapshot) {
    diffText(tab.snapshot, res.body || '').forEach((row) => {
      const line = document.createElement('div');
      line.className = `diff-row${row.changed ? ' changed' : ''}`;
      line.textContent = `${row.line}: ${row.right}`;
      diff.appendChild(line);
    });
  } else {
    diff.textContent = I18nManager.t('snapshotNeed');
  }
}

function showPane(name) {
  document.querySelectorAll('.subpane').forEach((p) => p.classList.toggle('active', p.id === `pane-${name}`));
  document.querySelectorAll('#reqSubtabs button').forEach((b) => b.classList.toggle('active', b.dataset.pane === name));
}

function showResp(name) {
  const pane = name === 'pretty' || name === 'preview' ? 'body' : name;
  const map = {
    body: 'pane-body',
    headers: 'responseHeaders',
    redirects: 'responseRedirects',
    tests: 'testResults',
    diff: 'diffView',
    filter: 'pane-filter',
  };
  if (name === 'pretty' || name === 'preview') {
    state.respView = name === 'preview' ? 'preview' : 'pretty';
    applyRespView();
  }
  Object.values(map).forEach((id) => $(id)?.classList.add('hidden'));
  $(map[pane])?.classList.remove('hidden');
  if (pane === 'body') $('pane-body')?.classList.remove('hidden');
  document.querySelectorAll('#respSubtabs button').forEach((b) => b.classList.toggle('active', b.dataset.rpane === pane));
}

function hideTreeMenu() {
  $('treeMenu')?.classList.add('hidden');
  state.treeMenuTarget = null;
}

function hideActionMenus() {
  $('importMenu')?.classList.add('hidden');
  $('exportMenu')?.classList.add('hidden');
}

function showTreeMenu(event, target) {
  const menu = $('treeMenu');
  if (!menu) return;
  event.preventDefault();
  event.stopPropagation();
  state.treeMenuTarget = target;
  menu.classList.remove('hidden');
  menu.style.left = `${Math.min(event.clientX, window.innerWidth - 170)}px`;
  menu.style.top = `${Math.min(event.clientY, window.innerHeight - 160)}px`;
}

function renderCollections() {
  const tree = $('collectionTree');
  tree.replaceChildren();
  const q = $('sidebarSearch').value.toLowerCase();
  if (!collectionsManager.collections.length) {
    const empty = document.createElement('div');
    empty.className = 'empty-hint';
    empty.textContent = I18nManager.t('collectionsEmpty');
    tree.appendChild(empty);
    updateCollectionTarget();
    updateFreeQuotaHint();
    return;
  }
  collectionsManager.collections.forEach((coll) => {
    const activeTab = current();
    const fromTree = Boolean(activeTab?.collectionId && activeTab?.collectionItemId);
    const isActiveColl = fromTree && String(activeTab.collectionId) === String(coll.id);
    const selected = isActiveColl || (!fromTree && String(state.selectedCollectionId) === String(coll.id));
    const folderFocus = new Set();
    if (isActiveColl) {
      ancestorFolderIds(coll.items, activeTab.collectionItemId).forEach((id) => folderFocus.add(String(id)));
    } else if (!fromTree && state.selectedFolderId && String(state.selectedCollectionId) === String(coll.id)) {
      folderFocus.add(String(state.selectedFolderId));
    }
    const expanded = String(state.expandedCollectionId) === String(coll.id);
    const locked = !collectionUnlocked(coll.id);
    const searching = Boolean(q);
    if (searching) {
      const hay = `${coll.name} ${flattenRequests(coll.items).map((r) => `${r.name} ${r.url}`).join(' ')}`.toLowerCase();
      if (!hay.includes(q)) return;
    }
    const wrap = document.createElement('div');
    wrap.className = `tree-collection-wrap${selected ? ' is-selected' : ''}${locked ? ' is-locked' : ''}`;
    const title = document.createElement('div');
    title.className = `tree-item tree-collection${selected ? ' selected' : ''}${locked ? ' locked' : ''}`;
    title.dataset.testid = 'tree-collection';
    title.dataset.collectionId = String(coll.id);
    title.setAttribute('aria-expanded', expanded || searching ? 'true' : 'false');
    title.textContent = `${expanded || searching ? '▾' : '▸'} ${coll.name}${locked ? ' 🔒' : ''}`;
    title.title = locked ? I18nManager.t('freeCollectionLocked') : I18nManager.t('collectionDblHint');
    title.onclick = () => {
      if (selected && expanded) {
        state.expandedCollectionId = null;
      } else {
        activateCollection(coll.id);
      }
      renderCollections();
    };
    title.ondblclick = (e) => showTreeMenu(e, { kind: 'collection', coll });
    makeDropTarget(title, coll.id, null);
    wrap.appendChild(title);
    const draw = (items, pad) => {
      (items || []).forEach((item) => {
        if (item.type === 'folder') {
          const folderOpen = searching || !folderCollapsed(item.id);
          const folderSelected = folderFocus.has(String(item.id))
            || (String(state.selectedCollectionId) === String(coll.id)
              && String(state.selectedFolderId) === String(item.id));
          const f = document.createElement('div');
          f.className = `tree-item tree-folder${folderSelected ? ' selected' : ''}`;
          f.dataset.testid = 'tree-folder';
          f.dataset.folderId = String(item.id);
          f.setAttribute('aria-expanded', folderOpen ? 'true' : 'false');
          f.style.paddingLeft = `${pad}px`;
          f.textContent = `${folderOpen ? '▾' : '▸'} ${item.name}`;
          f.title = I18nManager.t('collectionDblHint');
          f.onclick = () => {
            const selectedHere = String(state.selectedCollectionId) === String(coll.id)
              && String(state.selectedFolderId) === String(item.id);
            if (selectedHere && !folderCollapsed(item.id)) {
              setFolderCollapsed(item.id, true);
            } else {
              activateCollection(coll.id, item.id);
              setFolderCollapsed(item.id, false);
              expandFoldersToItem(coll.items, item.id);
            }
            renderCollections();
          };
          f.ondblclick = (e) => showTreeMenu(e, { kind: 'folder', coll, item });
          makeDropTarget(f, coll.id, item.id);
          wrap.appendChild(f);
          if (folderOpen) draw(item.items, pad + 12);
        } else if (!q || `${item.name} ${item.url}`.toLowerCase().includes(q)) {
          const r = document.createElement('div');
          const isOpen = Boolean(findOpenCollectionTab(coll.id, item.id));
          const openTabForItem = findOpenCollectionTab(coll.id, item.id);
          const dirty = Boolean(openTabForItem && isTabDirty(openTabForItem));
          const isActiveReq = isActiveColl && String(activeTab.collectionItemId) === String(item.id);
          r.className = `tree-item${isOpen ? ' open-req' : ''}${isActiveReq ? ' selected' : ''}${dirty ? ' dirty' : ''}`;
          r.dataset.testid = 'tree-request';
          r.dataset.requestId = String(item.id);
          r.dataset.requestName = item.name || item.url || 'request';
          r.style.paddingLeft = `${pad}px`;
          r.title = dirty ? I18nManager.t('unsavedBadge') : I18nManager.t('collectionOpenHint');
          const m = document.createElement('span');
          m.className = `method ${item.method || 'GET'}`;
          m.textContent = item.method || 'GET';
          I18nManager.markNoTranslate(m);
          r.appendChild(m);
          if (dirty) {
            const dot = document.createElement('span');
            dot.className = 'dirty-dot';
            dot.dataset.testid = 'dirty-dot';
            dot.title = I18nManager.t('unsavedBadge');
            r.appendChild(dot);
          }
          r.appendChild(document.createTextNode(` ${item.name || item.url || 'request'}`));
          r.onclick = () => {
            if (locked) {
              requirePro('collections');
              return;
            }
            activateCollection(coll.id, findParentId(coll.items, item.id) || null);
            expandFoldersToItem(coll.items, item.id);
            openTab({ ...item, collectionId: coll.id, collectionItemId: item.id });
            renderCollections();
          };
          r.draggable = true;
          r.addEventListener('dragstart', (e) => {
            e.dataTransfer.setData('text/plain', JSON.stringify({ collectionId: coll.id, itemId: item.id }));
            e.dataTransfer.effectAllowed = 'move';
          });
          wrap.appendChild(r);
        }
      });
    };
    if (expanded || searching) draw(coll.items, 12);
  tree.appendChild(wrap);
  });
  updateFreeQuotaHint();
  updateCollectionTarget();
}

function makeDropTarget(el, collectionId, folderId) {
  el.addEventListener('dragover', (e) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    el.classList.add('drag-over');
  });
  el.addEventListener('dragleave', () => el.classList.remove('drag-over'));
  el.addEventListener('drop', async (e) => {
    e.preventDefault();
    el.classList.remove('drag-over');
    let payload;
    try {
      payload = JSON.parse(e.dataTransfer.getData('text/plain') || '{}');
    } catch {
      return;
    }
    if (!payload.itemId || String(payload.collectionId) !== String(collectionId)) return;
    if (!collectionUnlocked(collectionId)) {
      requirePro('collections');
      return;
    }
    const ok = await collectionsManager.moveItem(collectionId, payload.itemId, folderId);
    if (ok) {
      state.selectedCollectionId = collectionId;
      state.selectedFolderId = folderId;
      state.expandedCollectionId = collectionId;
      if (folderId) setFolderCollapsed(folderId, false);
      renderCollections();
    }
  });
}

function formatHistoryTime(ts) {
  const d = new Date(Number(ts));
  if (!ts || Number.isNaN(d.getTime())) return '';
  const locale = I18nManager.getCurrentLanguage() === 'ru' ? 'ru-RU' : 'en-GB';
  return d.toLocaleString(locale, {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function renderHistory() {
  const box = $('historyList');
  if (!box) return;
  box.replaceChildren();
  const query = ($('historySearch')?.value || '').trim().toLowerCase();
  const items = historyManager.getItems(state.historyLimit).filter((item) => {
    if (!query) return true;
    const hay = `${item.name || ''} ${item.method || ''} ${item.url || ''} ${item.status ?? ''}`.toLowerCase();
    return hay.includes(query);
  });
  if (!items.length) {
    const empty = document.createElement('p');
    empty.className = 'empty-hint';
    empty.textContent = I18nManager.t('historyEmpty');
    box.appendChild(empty);
    return;
  }
  items.forEach((item) => {
    const div = document.createElement('div');
    div.className = 'history-item';
    div.setAttribute('data-testid', 'history-item');
    const top = document.createElement('div');
    top.className = 'history-item-top';
    const m = document.createElement('span');
    m.className = `method ${item.method || ''}`;
    m.textContent = item.method || '';
    I18nManager.markNoTranslate(m);
    const name = document.createElement('span');
    name.className = 'history-name';
    name.textContent = item.name || I18nManager.t('defaultRequestName');
    const status = document.createElement('span');
    const code = Number(item.status);
    status.className = `history-status ${code >= 200 && code < 400 ? 'ok' : 'bad'}`;
    status.textContent = item.status == null ? '' : String(item.status);
    const time = document.createElement('span');
    time.className = 'history-time';
    time.textContent = formatHistoryTime(item.timestamp);
    top.append(m, name, status, time);
    const url = document.createElement('div');
    url.className = 'history-url';
    url.textContent = item.url || '';
    div.append(top, url);
    div.onclick = () => {
      openTab({
        name: item.name,
        method: item.method,
        url: item.url,
        headers: item.headers,
        body: item.body,
        bodyType: item.bodyType,
        authType: item.authType,
      });
      $('historyModal')?.classList.add('hidden');
    };
    box.appendChild(div);
  });
}

function fillUrlHistory() {
  $('urlHistory').replaceChildren();
  [...new Set(historyManager.getAll().map((h) => h.url).filter(Boolean))].slice(0, 30).forEach((url) => {
    const o = document.createElement('option');
    o.value = url;
    $('urlHistory').appendChild(o);
  });
}

async function renderEnvs() {
  const select = $('environmentSelect');
  const selected = isEnvSelectAction(select.value) ? '' : select.value;
  select.replaceChildren();
  const empty = document.createElement('option');
  empty.value = '';
  empty.textContent = I18nManager.t('noEnvironment');
  select.appendChild(empty);
  const list = await environmentsManager.getAll();
  list.forEach((env) => {
    const o = document.createElement('option');
    o.value = env.id;
    o.textContent = env.name;
    select.appendChild(o);
  });
  const split = document.createElement('option');
  split.disabled = true;
  split.textContent = '────────';
  select.appendChild(split);
  const add = document.createElement('option');
  add.value = ENV_SELECT_NEW;
  add.textContent = I18nManager.t('envSelectNew');
  select.appendChild(add);
  if (list.length) {
    const manage = document.createElement('option');
    manage.value = ENV_SELECT_MANAGE;
    manage.textContent = I18nManager.t('envSelectManage');
    select.appendChild(manage);
  }
  if (selected && list.some((env) => String(env.id) === String(selected))) {
    select.value = selected;
    select.dataset.activeEnv = selected;
  } else {
    select.dataset.activeEnv = '';
  }
  await updateEnvHint();
}

function openEnvEditor({ focusCreate = false } = {}) {
  renderEnvEditor();
  $('envModal').classList.remove('hidden');
  if (focusCreate) {
    requestAnimationFrame(() => $('newEnvName')?.focus());
  }
}

function collectEnvCard(card) {
  const variables = {};
  const secrets = {};
  [...card.querySelectorAll('.kv-row')].forEach((row) => {
    const key = row.querySelector('.env-key')?.value.trim();
    if (!key) return;
    variables[key] = row.querySelector('.env-val')?.value || '';
    if (row.querySelector('.env-secret')?.checked) secrets[key] = true;
  });
  return { variables, secrets };
}

function renderEnvEditor() {
  const box = $('envEditor');
  box.replaceChildren();
  if (!environmentsManager.environments.length) {
    const empty = document.createElement('p');
    empty.className = 'empty-hint';
    empty.textContent = I18nManager.t('environmentsEmpty');
    box.appendChild(empty);
    return;
  }
  environmentsManager.environments.forEach((env) => {
    const card = document.createElement('div');
    card.className = 'env-card';
    const head = document.createElement('div');
    head.className = 'row env-card-head';
    const h = document.createElement('h4');
    h.textContent = env.name;
    const delEnv = document.createElement('button');
    delEnv.className = 'btn small danger';
    delEnv.textContent = I18nManager.t('envDeleteEnv');
    delEnv.onclick = async () => {
      await environmentsManager.delete(env.id);
      if ($('environmentSelect').value === String(env.id)) {
        $('environmentSelect').value = '';
        $('environmentSelect').dataset.activeEnv = '';
        await storage.set('active_env_id', null);
      }
      await renderEnvs();
      renderEnvEditor();
    };
    head.append(h, delEnv);
    card.appendChild(head);

    const vars = Object.entries(env.variables || {});
    if (!vars.length) {
      const none = document.createElement('p');
      none.className = 'hint';
      none.textContent = I18nManager.t('envHintNoVars');
      card.appendChild(none);
    }

    const persist = () => {
      Object.assign(env, collectEnvCard(card));
      environmentsManager.update(env.id, env).then(updateEnvHint);
    };

    vars.forEach(([key, value]) => {
      const row = document.createElement('div');
      row.className = 'kv-row';
      const k = document.createElement('input');
      k.className = 'env-key';
      k.placeholder = I18nManager.t('envKeyPlaceholder');
      k.value = key;
      const v = document.createElement('input');
      v.className = 'env-val';
      v.placeholder = I18nManager.t('envValuePlaceholder');
      v.type = env.secrets?.[key] ? 'password' : 'text';
      v.value = value;
      const secWrap = document.createElement('label');
      secWrap.className = 'secret-lab';
      const sec = document.createElement('input');
      sec.type = 'checkbox';
      sec.className = 'env-secret';
      sec.checked = Boolean(env.secrets?.[key]);
      secWrap.append(sec, document.createTextNode(I18nManager.t('envSecret')));
      const delVar = document.createElement('button');
      delVar.className = 'btn small';
      delVar.type = 'button';
      delVar.title = I18nManager.t('envDeleteVar');
      delVar.setAttribute('aria-label', I18nManager.t('envDeleteVar'));
      delVar.textContent = '×';
      delVar.onclick = () => {
        row.remove();
        persist();
        renderEnvEditor();
      };
      k.onchange = persist;
      v.onchange = persist;
      sec.onchange = () => {
        v.type = sec.checked ? 'password' : 'text';
        persist();
      };
      row.append(k, v, secWrap, delVar);
      card.appendChild(row);
    });

    const add = document.createElement('button');
    add.className = 'btn small';
    add.textContent = I18nManager.t('envAddVar');
    add.onclick = () => {
      Object.assign(env, collectEnvCard(card));
      env.variables = env.variables || {};
      if (!canAddEnvVar(state.isPro, Object.keys(env.variables).length)) {
        UIHelpers.showToast(I18nManager.t('freeEnvVarLimit'), 'error');
        return;
      }
      let n = 1;
      while (Object.prototype.hasOwnProperty.call(env.variables, `key${n}`)) n += 1;
      env.variables[`key${n}`] = '';
      environmentsManager.update(env.id, env).then(renderEnvEditor);
    };
    card.appendChild(add);
    box.appendChild(card);
  });
}

function paletteItems() {
  const commands = [
    { label: I18nManager.t('cmdSend'), run: sendCurrent },
    { label: I18nManager.t('cmdNewTab'), run: () => openTab() },
    { label: I18nManager.t('cmdFormatJson'), run: () => { if (isJsonBodyType()) formatBody(); } },
    {
      label: I18nManager.t('cmdOpenEnv'),
      run: () => openEnvEditor(),
    },
    { label: I18nManager.t('cmdOpenHistory'), run: () => { renderHistory(); $('historyModal').classList.remove('hidden'); } },
    { label: I18nManager.t('cmdOpenSettings'), run: () => $('settingsModal').classList.remove('hidden') },
    {
      label: I18nManager.t('cmdWebsocket'),
      run: () => openSocketWorkspace(),
    },
  ];
  searchRequests(collectionsManager.collections, $('paletteInput').value).forEach((hit) => {
    commands.push({
      label: `${hit.request.method} ${hit.request.name || hit.request.url}`,
      run: () => {
        if (!collectionUnlocked(hit.collection.id)) {
          requirePro('collections');
          return;
        }
        openTab({ ...hit.request, collectionId: hit.collection.id, collectionItemId: hit.request.id });
      },
    });
  });
  return commands.filter((c) => c.label.toLowerCase().includes(($('paletteInput').value || '').toLowerCase()));
}

function renderPalette() {
  const list = $('paletteList');
  list.replaceChildren();
  paletteItems().forEach((item) => {
    const div = document.createElement('div');
    div.className = 'palette-item';
    div.textContent = item.label;
    div.onclick = () => {
      $('palette').classList.add('hidden');
      item.run();
    };
    list.appendChild(div);
  });
}

function applyBodyJson(transform) {
  if (!isJsonBodyType()) return;
  const raw = $('bodyEditor').value;
  if (!String(raw).trim()) {
    $('jsonError').textContent = '';
    return;
  }
  try {
    const next = transform(raw);
    $('bodyEditor').value = next;
    $('jsonError').textContent = '';
    const tab = current();
    if (tab) tab.body = next;
    noteRequestEdited();
  } catch (e) {
    const message = e.message || String(e);
    $('jsonError').textContent = message;
    UIHelpers.showToast(I18nManager.t('jsonErrorToast').replace('{error}', message), 'error');
  }
}

function formatBody() {
  applyBodyJson(formatJson);
}

function minifyBody() {
  applyBodyJson(minifyJson);
}

function generateCode() {
  if (!requirePro('codegen')) return;
  readFormIntoTab();
  const tab = current();
  if (!tab) return;
  curlVariables().then((variables) => {
    const resolved = resolvedAuthForTab(tab);
    const parts = resolveTabForCurl(tab, variables, { type: resolved.authType, ...resolved.auth });
    const headers = Object.fromEntries(parts.headers.map((h) => [h.key, h.value]));
    $('codeOutput').textContent = CodeGenerator.generate(parts.method, parts.url, headers, parts.body, $('codeLanguage').value);
  });
}

function fillRunScopeSelect(collectionId, folderId = null) {
  const select = $('runScopeSelect');
  if (!select) return;
  const coll = collectionsManager.collections.find((c) => String(c.id) === String(collectionId));
  select.replaceChildren();
  const all = document.createElement('option');
  all.value = '';
  all.textContent = coll ? I18nManager.t('runScopeAll').replace('{name}', coll.name) : I18nManager.t('runTitle');
  select.appendChild(all);
  if (coll) {
    walkItems(coll.items, (item) => {
      if (item.type !== 'folder') return;
      const opt = document.createElement('option');
      opt.value = String(item.id);
      opt.textContent = I18nManager.t('runScopeFolder').replace('{name}', item.name || 'Folder');
      select.appendChild(opt);
    });
  }
  if (folderId && [...select.options].some((o) => o.value === String(folderId))) {
    select.value = String(folderId);
  } else {
    select.value = '';
  }
  updateRunScopeHint();
}

function updateRunScopeHint() {
  const hint = $('runScopeHint');
  if (!hint) return;
  const id = state.runCollectionId || state.selectedCollectionId;
  const folderId = $('runScopeSelect')?.value || null;
  const n = collectionsManager.flatten(id, folderId || null).length;
  hint.textContent = I18nManager.t('runScopeHint').replace('{n}', String(n));
}

function openRunModal(opts = {}) {
  if (!requirePro('collectionRun')) return;
  const id = opts.collectionId || state.selectedCollectionId;
  if (!id) {
    UIHelpers.showToast(I18nManager.t('collectionSelectFirst'), 'error');
    return;
  }
  if (!collectionUnlocked(id)) {
    requirePro('collections');
    return;
  }
  const folderId = opts.folderId !== undefined ? opts.folderId : state.selectedFolderId;
  state.runCollectionId = id;
  activateCollection(id, folderId || null, true);
  state.runDataRows = [{}];
  if ($('runDataFile')) $('runDataFile').value = '';
  if ($('runDataHint')) $('runDataHint').textContent = I18nManager.t('runDataNone');
  $('runReport')?.replaceChildren();
  fillRunScopeSelect(id, folderId || null);
  $('runModal').classList.remove('hidden');
}

async function executeCollectionRun() {
  if (!requirePro('collectionRun')) return;
  if (state.runBusy) return;
  const id = state.runCollectionId || state.selectedCollectionId;
  if (!id) {
    UIHelpers.showToast(I18nManager.t('collectionSelectFirst'), 'error');
    return;
  }
  if (!collectionUnlocked(id)) {
    requirePro('collections');
    return;
  }
  const folderId = $('runScopeSelect')?.value || null;
  const reqs = collectionsManager.flatten(id, folderId || null);
  if (!reqs.length) {
    UIHelpers.showToast(I18nManager.t('runEmpty'), 'error');
    return;
  }
  const report = $('runReport');
  report.replaceChildren();
  const rows = state.runDataRows?.length ? state.runDataRows : [{}];
  state.runBusy = true;
  if ($('startRunBtn')) $('startRunBtn').disabled = true;
  try {
    for (let ri = 0; ri < rows.length; ri += 1) {
      state.runVarOverride = flattenRunnerRow(rows[ri]);
      const prefix = rows.length > 1 ? `[${ri + 1}/${rows.length}] ` : '';
      for (const req of reqs) {
        const line = document.createElement('div');
        I18nManager.markNoTranslate(line);
        if (isSocketMethod(req.method)) {
          line.className = 'pass';
          line.textContent = `${prefix}${req.method} ${req.url || req.name} → ${I18nManager.t('runSkipSocket')}`;
          report.appendChild(line);
          continue;
        }
        loadCollectionRunTab({ ...req, collectionId: id, collectionItemId: req.id });
        await sendCurrent();
        const tab = current();
        const tests = tab.testResults || [];
        const status = tab.response?.status;
        const aborted = /abort/i.test(String(status ?? ''));
        const failed = !tab.response || aborted || tests.some((t) => !t.pass);
        line.className = failed ? 'fail' : 'pass';
        const shownUrl = tab.sentUrl || tab.url;
        const passedTests = tests.filter((t) => t.pass).length;
        line.textContent = `${prefix}${tab.method} ${shownUrl} → ${status ?? '—'} tests ${passedTests}/${tests.length}`;
        report.appendChild(line);
        if (failed && $('stopOnFail')?.checked) return;
      }
    }
  } finally {
    state.runVarOverride = null;
    state.runBusy = false;
    if ($('startRunBtn')) $('startRunBtn').disabled = false;
  }
}

function fileToBase64(file) {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => {
      const data = reader.result.split(',')[1];
      resolve({
        fileName: file.name,
        fileType: file.type,
        fileBase64: data,
        base64: data,
        name: file.name,
      });
    };
    reader.readAsDataURL(file);
  });
}

async function init() {
  const isPanel = new URLSearchParams(location.search).get('mode') === 'panel' || window.innerWidth < 720;
  if (isPanel) document.body.classList.add('is-panel', 'sidebar-collapsed');
  const syncStack = () => document.body.classList.toggle('stacked', window.innerWidth < 1100);
  syncStack();
  window.addEventListener('resize', syncStack);

  await I18nManager.init();
  await themeManager.init();
  await collectionsManager.load();
  await environmentsManager.load();
  await historyManager.load();
  const proStored = await chrome.storage.local.get(['isPro', 'license', 'collapsed_folder_ids']);
  let license = proStored.license;
  if (license?.key) {
    const next = await refreshStoredLicense(license);
    if (next && next.status !== license.status) {
      license = next;
      await chrome.storage.local.set({ license });
    }
  }
  state.isPro = resolveIsPro({
    unpacked: isUnpackedInstall(),
    licensed: hasActiveLicense(license),
    storedDev: proStored.isPro,
  });
  state.collapsedFolderIds = new Set((proStored.collapsed_folder_ids || []).map(String));
  const settings = (await storage.get('app_settings', {})) || {};
  state.timeout = settings.timeout || 30000;
  const cap = historyLimitFor(state.isPro);
  state.historyLimit = settings.historyMax ? Math.min(cap, Number(settings.historyMax) || cap) : cap;
  const saved = (await storage.get('workspace_tabs', null)) || {};
  if (Array.isArray(saved.tabs)) {
    state.tabs = saved.tabs.map((t) => tabFromDraft(t));
    state.activeId = state.tabs.some((t) => t.id === saved.activeId) ? saved.activeId : (state.tabs[0]?.id ?? null);
  } else {
    openTab();
  }
  state.tabs.forEach((tab) => {
    if (!tab.collectionId || !tab.collectionItemId) return;
    const coll = collectionsManager.collections.find((c) => String(c.id) === String(tab.collectionId));
    const item = coll ? findItem(coll.items, tab.collectionItemId) : null;
    if (item) tab.savedFingerprint = fingerprintFromSavedItem(item);
  });
  CodeGenerator.getLanguages().forEach((lang) => {
    const o = document.createElement('option');
    o.value = lang;
    o.textContent = CodeGenerator.getLanguageLabel(lang);
    $('codeLanguage').appendChild(o);
  });
  applyProUi();
  await renderBillingUi();
  if ($('settingsTimeout')) $('settingsTimeout').value = String(state.timeout);
  if ($('settingsHistoryMax')) $('settingsHistoryMax').value = String(state.historyLimit);
  renderCollections();
  renderHistory();
  fillUrlHistory();
  await renderEnvs();
  const activeEnv = await storage.get('active_env_id', null);
  if (activeEnv) {
    $('environmentSelect').value = String(activeEnv);
    $('environmentSelect').dataset.activeEnv = String(activeEnv);
  }
  if (current()) focusCollectionForTab(current());
  writeTabToForm();
  syncWorkspaceMode();
  await updateEnvHint();
  const savedAgent = await chrome.storage.local.get(['loadtest_agent', 'loadtest_manifest_url']);
  if ($('loadAgentUrl') && savedAgent.loadtest_agent) $('loadAgentUrl').value = savedAgent.loadtest_agent;
  if ($('loadManifestUrl') && savedAgent.loadtest_manifest_url) $('loadManifestUrl').value = savedAgent.loadtest_manifest_url;
  await refreshLoadAgentDownload();
}

function loadAgentBase() {
  return $('loadAgentUrl')?.value || DEFAULT_LOADTEST_AGENT;
}

function platformLabel(id) {
  return I18nManager.t(`loadPlatform_${String(id).replace(/-/g, '_')}`);
}

function renderLoadDownload() {
  if (!loadManifest) return;
  const asset = loadManifest.assets[loadPlatformId] || loadManifest.assets['windows-amd64'];
  const btn = $('loadDownloadBtn');
  if (btn) {
    btn.textContent = I18nManager.t('loadDlButton').replace('{os}', platformLabel(loadPlatformId));
    if (asset?.url) {
      btn.href = asset.url;
      btn.classList.remove('is-disabled');
    } else {
      btn.href = loadManifest.releasePage || '#';
      btn.classList.add('is-disabled');
    }
  }
  if ($('loadDlFile')) $('loadDlFile').textContent = asset?.file || '—';
  if ($('loadDlSha')) $('loadDlSha').textContent = asset?.sha256 || I18nManager.t('loadDlShaPending');
  if ($('loadDlVerify') && asset?.file) {
    $('loadDlVerify').textContent = I18nManager.t('loadDlVerify').replace('{cmd}', verifyCommand(loadPlatformId, asset.file));
  }
  const status = $('loadDlStatus');
  if (status) {
    if (loadManifest.signed) status.textContent = I18nManager.t('loadDlSigned');
    else if (!asset?.url) status.textContent = I18nManager.t('loadDlNoRelease');
    else status.textContent = I18nManager.t('loadDlUnsigned');
  }
  const list = $('loadDlOtherList');
  if (list) {
    list.replaceChildren();
    for (const id of LOAD_AGENT_PLATFORMS) {
      if (id === loadPlatformId) continue;
      const item = loadManifest.assets[id];
      const li = document.createElement('li');
      const label = `${platformLabel(id)} — ${item.file}`;
      if (item.url) {
        const a = document.createElement('a');
        a.href = item.url;
        a.target = '_blank';
        a.rel = 'noopener';
        a.textContent = label;
        li.appendChild(a);
      } else {
        li.textContent = label;
      }
      list.appendChild(li);
    }
  }
}

async function refreshLoadAgentDownload() {
  loadPlatformId = await detectLoadAgentPlatformAsync();
  let bundled = {};
  try {
    bundled = await (await fetch(chrome.runtime.getURL('data/loadtest-latest.json'))).json();
  } catch {
    bundled = {};
  }
  loadManifest = normalizeLoadManifest(bundled);
  const remoteUrl = String($('loadManifestUrl')?.value || loadManifest.remoteManifest || DEFAULT_LOADTEST_MANIFEST_URL).trim();
  if (remoteUrl) {
    try {
      const remote = await fetchLoadManifest(remoteUrl);
      loadManifest = mergeLoadManifest(loadManifest, remote);
      await chrome.storage.local.set({ loadtest_manifest_url: remoteUrl });
    } catch {
      /* keep bundled */
    }
  }
  renderLoadDownload();
}

async function pingLoadAgent() {
  const status = $('loadAgentStatus');
  try {
    const info = await checkLoadAgent(loadAgentBase());
    let line = I18nManager.t('loadtestAgentOk')
      .replace('{service}', info.service || 'pingto-loadtest')
      .replace('{version}', info.version || '—');
    const latest = loadManifest?.version;
    if (latest && info.version && compareVersions(info.version, latest) < 0) {
      line += ` · ${I18nManager.t('loadDlUpdate').replace('{current}', info.version).replace('{latest}', latest)}`;
    }
    if (status) status.textContent = line;
    await chrome.storage.local.set({ loadtest_agent: loadAgentBase() });
  } catch (e) {
    if (status) status.textContent = I18nManager.t('loadtestAgentFail').replace('{error}', e.message);
  }
}

function syncLoadProfileFields() {
  const hold = $('loadProfile')?.value === 'hold';
  $('loadHoldWrap')?.classList.toggle('hidden', !hold);
}

function paintLoadChart(svg, opts) {
  if (!svg) return;
  svg.setAttribute('viewBox', '0 0 400 176');
  svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
  svg.innerHTML = chartInnerMarkup(opts);
}

function renderLoadVisual(snap) {
  const root = $('loadVisual');
  if (!root || !snap) return;
  root.classList.remove('hidden');
  root.classList.toggle('is-aborted', snap.status === 'aborted');
  root.classList.toggle('is-done', snap.status === 'done');
  const t = (key) => I18nManager.t(key);
  const lat = snap.latency || {};
  const statusEl = $('loadKpiStatus');
  statusEl?.classList.toggle('is-ok', snap.status === 'done');
  statusEl?.classList.toggle('is-bad', snap.status === 'aborted' || snap.status === 'error');
  statusEl?.classList.toggle('is-run', snap.status === 'running');
  if ($('loadKpiStatusVal')) {
    $('loadKpiStatusVal').textContent = snap.abort
      ? `${t(`loadStatus_${snap.status}`)} · ${t(`loadAbort_${snap.abort}`)}`
      : t(`loadStatus_${snap.status || 'running'}`);
  }
  const target = Number(snap.spec?.rps) || 0;
  const live = Number.isFinite(Number(snap.rpsLive)) ? Number(snap.rpsLive) : Number(snap.rps) || 0;
  if ($('loadKpiRpsAvg')) $('loadKpiRpsAvg').textContent = Number(snap.rps || 0).toFixed(1);
  if ($('loadKpiRpsMax')) $('loadKpiRpsMax').textContent = (Number(snap.rpsMax) || 0).toFixed(0);
  if ($('loadKpiRps')) {
    $('loadKpiRps').textContent = target > 0 ? `${live.toFixed(0)} / ${target}` : live.toFixed(0);
  }
  if ($('loadKpiErr')) $('loadKpiErr').textContent = `${((Number(snap.errorRate) || 0) * 100).toFixed(1)}%`;
  if ($('loadKpiP95')) $('loadKpiP95').textContent = `${formatMs(lat.p95Ms)} ms`;
  if ($('loadKpiTotal')) $('loadKpiTotal').textContent = String(snap.total || 0);
  if ($('loadKpiClients')) $('loadKpiClients').textContent = String(snap.desiredWorkers || 0);
  const pct = loadProgressPct(snap);
  if ($('loadProgressFill')) $('loadProgressFill').style.width = `${pct}%`;
  if ($('loadProgressLabel')) {
    $('loadProgressLabel').textContent = `${t(`loadPhase_${snap.phase || 'steady'}`)} · ${snap.elapsedMs || 0} ms`;
  }
  const rps = loadHistory.map((s) => s.rps);
  const p50 = loadHistory.map((s) => s.p50);
  const p95 = loadHistory.map((s) => s.p95);
  const p99 = loadHistory.map((s) => s.p99);
  const err = loadHistory.map((s) => s.err);
  const cli = loadHistory.map((s) => s.clients);
  const times = loadHistory.map((s) => s.t);
  const xLabel = t('loadChartAxisTime');
  paintLoadChart($('loadChartRps'), {
    series: [{ values: rps, className: 's-rps', color: 'var(--accent)' }],
    times,
    yMax: Math.max(...rps, target, 1),
    yLabel: t('loadChartAxisRps'),
    xLabel,
    target: target > 0 ? { value: target, label: `${t('loadChartTarget')} ${target}` } : null,
  });
  paintLoadChart($('loadChartLat'), {
    series: [
      { values: p50, className: 's-p50', color: 'var(--ok)', label: 'p50' },
      { values: p95, className: 's-p95', color: 'var(--put)', label: 'p95' },
      { values: p99, className: 's-p99', color: 'var(--err)', label: 'p99' },
    ],
    times,
    yMax: Math.max(0, ...p50, ...p95, ...p99),
    yLabel: t('loadChartAxisMs'),
    xLabel,
  });
  paintLoadChart($('loadChartErr'), {
    series: [{ values: err, className: 's-err', color: 'var(--err)' }],
    times,
    yMax: 100,
    yLabel: t('loadChartAxisErr'),
    xLabel,
  });
  paintLoadChart($('loadChartCli'), {
    series: [{ values: cli, className: 's-cli', color: 'var(--patch)' }],
    times,
    yMax: Math.max(1, ...cli),
    yLabel: t('loadChartAxisClients'),
    xLabel,
  });
  if ($('loadChartRpsVal')) $('loadChartRpsVal').textContent = live.toFixed(0);
  if ($('loadChartLatVal')) $('loadChartLatVal').textContent = `p95 ${formatMs(lat.p95Ms)} ms`;
  if ($('loadChartErrVal')) $('loadChartErrVal').textContent = `${((Number(snap.errorRate) || 0) * 100).toFixed(1)}%`;
  if ($('loadChartCliVal')) $('loadChartCliVal').textContent = String(snap.desiredWorkers || 0);
  const mix = mixShares(snap.ok, snap.fail, snap.timeout);
  const mixRoot = $('loadMix');
  if (mixRoot) {
    const [okBar, failBar, toBar] = mixRoot.querySelectorAll('i');
    if (okBar) okBar.style.flex = String(mix.ok || 0.0001);
    if (failBar) failBar.style.flex = String(mix.fail || 0.0001);
    if (toBar) toBar.style.flex = String(mix.timeout || 0.0001);
  }
  if ($('loadMixLegend')) {
    $('loadMixLegend').textContent = `${t('loadReportOk')} ${snap.ok || 0} · ${t('loadReportFail')} ${snap.fail || 0} · ${t('loadReportTimeout')} ${snap.timeout || 0}`;
  }
  const codesEl = $('loadCodes');
  if (codesEl) {
    const codes = snap.statusCodes || {};
    const keys = Object.keys(codes).sort((a, b) => Number(a) - Number(b));
    const max = Math.max(1, ...keys.map((k) => Number(codes[k]) || 0));
    codesEl.replaceChildren();
    for (const code of keys) {
      const row = document.createElement('div');
      row.className = 'load-code-row';
      const label = document.createElement('b');
      label.textContent = formatStatusCodeLabel(code, t);
      const bar = document.createElement('div');
      bar.className = `load-code-bar is-${httpTone(code)}`;
      const fill = document.createElement('i');
      fill.style.width = `${(100 * (Number(codes[code]) || 0)) / max}%`;
      bar.appendChild(fill);
      const n = document.createElement('em');
      n.textContent = String(codes[code]);
      row.append(label, bar, n);
      codesEl.appendChild(row);
    }
  }
}

function renderLoadSnapshot(snap, sample = true) {
  lastLoadReport = snap;
  if (sample) loadHistory = pushLoadSample(loadHistory, snap);
  const el = $('loadReport');
  if (el) el.textContent = formatLoadReport(snap, (key) => I18nManager.t(key));
  renderLoadVisual(snap);
}

async function startLoadTest() {
  if (!requirePro('loadtest')) return;
  if (loadBusy) return;
  const built = await buildHttpFields();
  if (!built) return;
  if (built.socket) {
    UIHelpers.showToast(I18nManager.t('loadtestNeedHttp'), 'error');
    return;
  }
  if (built.multipart || built.binaryBody) {
    UIHelpers.showToast(I18nManager.t('loadtestBodySimple'), 'error');
    return;
  }
  let ammo = [];
  try {
    ammo = parseAmmoJson($('loadAmmo')?.value);
  } catch (e) {
    UIHelpers.showToast(I18nManager.t('loadtestAmmoBad').replace('{error}', e.message), 'error');
    return;
  }
  loadBusy = true;
  const startBtn = $('loadStartBtn');
  if (startBtn) startBtn.disabled = true;
  if (loadUnsub) {
    loadUnsub();
    loadUnsub = null;
  }
  if (loadRunId && lastLoadReport?.status === 'running') {
    try {
      await stopLoadRun(loadAgentBase(), loadRunId);
    } catch {
      /* agent will preempt the old run on Start */
    }
  }
  try {
    const snap = await startLoadRun(loadAgentBase(), clampLoadSpec({
      method: built.tab.method,
      url: built.url,
      headers: built.headers,
      body: built.body || '',
      profile: $('loadProfile')?.value,
      rampMs: $('loadRampMs')?.value,
      holdMs: $('loadHoldMs')?.value,
      count: $('loadCount')?.value,
      rps: $('loadRps')?.value,
      timeoutMs: $('loadTimeout')?.value,
      abortErrorPct: $('loadAbortError')?.value,
      abortP95Ms: $('loadAbortP95')?.value,
      abortConsecutive: $('loadAbortStreak')?.value,
      abortAfter: $('loadAbortAfter')?.value,
      abortGraceMs: $('loadAbortGrace')?.value,
      ammo,
      ammoMode: $('loadAmmoMode')?.value,
      compensate: parseCompensate($('loadCompMethod')?.value, $('loadCompUrl')?.value),
      followRedirects: built.tab.followRedirects,
    }));
    loadHistory = [];
    loadRunId = snap.id;
    renderLoadSnapshot(snap);
    loadUnsub = subscribeLoadRun(loadAgentBase(), snap.id, (s) => {
      renderLoadSnapshot(s);
      if (s.status && s.status !== 'running') {
        loadUnsub?.();
        loadUnsub = null;
        if (s.status === 'aborted') {
          UIHelpers.showToast(I18nManager.t('loadtestAborted').replace('{reason}', I18nManager.t(`loadAbort_${s.abort || 'error_rate'}`)), 'error');
        }
      }
    }, () => {});
  } catch (e) {
    const msg = e?.name === 'TimeoutError' || e?.name === 'AbortError'
      ? I18nManager.t('loadtestStartTimeout')
      : I18nManager.t('loadtestStartFail').replace('{error}', e.message);
    UIHelpers.showToast(msg, 'error');
  } finally {
    loadBusy = false;
    if (startBtn) startBtn.disabled = false;
  }
}

async function stopLoadTest() {
  if (loadRunId) {
    try {
      renderLoadSnapshot(await stopLoadRun(loadAgentBase(), loadRunId));
    } catch (e) {
      UIHelpers.showToast(e.message, 'error');
    }
  }
  loadUnsub?.();
  loadUnsub = null;
  loadBusy = false;
  if ($('loadStartBtn')) $('loadStartBtn').disabled = false;
}

$('sendBtn').onclick = sendCurrent;
$('cancelBtn').onclick = () => apiClient.cancel(state.sendingId);
$('repeatBtn').onclick = sendCurrent;
$('reqName').oninput = () => {
  const tab = current();
  if (!tab) return;
  tab.name = $('reqName').value.trim();
  const chip = document.querySelector('.tab-chip.active .tab-chip-name');
  if (chip) chip.textContent = tab.name || I18nManager.t('defaultRequestName');
};
$('reqName').onblur = () => {
  const tab = current();
  if (!tab) return;
  if (!tab.name) {
    tab.name = I18nManager.t('defaultRequestName');
    $('reqName').value = tab.name;
    const chip = document.querySelector('.tab-chip.active .tab-chip-name');
    if (chip) chip.textContent = tab.name;
  }
  persistWorkspace();
};
$('reqName').onkeydown = (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    $('reqName').blur();
  }
};
$('authType').onchange = () => {
  const type = $('authType').value;
  if (!FREE_AUTH.has(type) && !requirePro(authFeatureId(type))) {
    $('authType').value = current()?.authType && FREE_AUTH.has(current().authType) ? current().authType : 'none';
  }
  toggleAuth();
  noteRequestEdited();
};
$('bodyType').onchange = () => {
  const type = $('bodyType').value;
  if (!FREE_BODY.has(type) && !requirePro(bodyFeatureId(type))) {
    $('bodyType').value = 'json';
  }
  if (current()) current().bodyType = $('bodyType').value;
  toggleBodyJsonTools();
};
$('environmentSelect').onchange = async () => {
  const select = $('environmentSelect');
  const value = select.value;
  if (value === ENV_SELECT_NEW) {
    select.value = select.dataset.activeEnv || '';
    openEnvEditor({ focusCreate: true });
    return;
  }
  if (value === ENV_SELECT_MANAGE) {
    select.value = select.dataset.activeEnv || '';
    openEnvEditor();
    return;
  }
  select.dataset.activeEnv = value;
  await storage.set('active_env_id', value || null);
  await updateEnvHint();
};
$('methodSelect').onchange = () => {
  const method = $('methodSelect').value;
  if (isSocketMethod(method) && !requirePro('websocket')) {
    $('methodSelect').value = isSocketMethod(current()?.method) ? 'GET' : (current()?.method || 'GET');
    return;
  }
  if (current()) current().method = method;
  closeSocket(true);
  syncWorkspaceMode();
  renderTabs();
};
$('addQueryBtn').onclick = () => {
  if (!current()) return;
  current().params.push({ key: '', value: '', enabled: true });
  renderKvs();
  noteRequestEdited();
};
$('addPathBtn').onclick = () => {
  if (!current()) return;
  current().pathParams.push({ key: '', value: '', enabled: true });
  renderKvs();
  noteRequestEdited();
};
$('addHeaderBtn').onclick = () => {
  if (!current()) return;
  current().headers.push({ key: '', value: '', enabled: true });
  renderKvs();
  noteRequestEdited();
};
$('addCommonHeadersBtn').onclick = () => {
  if (!current()) return;
  [['Accept', 'application/json'], ['Content-Type', 'application/json']].forEach(([key, value]) => {
    if (!current().headers.find((h) => h.key === key)) current().headers.push({ key, value, enabled: true });
  });
  renderKvs();
  noteRequestEdited();
};
$('urlInput').oninput = debounce(() => {
  const tab = current();
  if (!tab) return;
  tab.url = $('urlInput').value;
  tab.params = parseUrlParams(tab.url);
  renderKvs();
  updateEnvHint();
}, 200);
$('bodyEditor').oninput = () => {
  if ($('bodyType').value === 'json') $('jsonError').textContent = jsonError($('bodyEditor').value) || '';
  const tab = current();
  if (tab) tab.body = $('bodyEditor').value;
};
$('formatJsonBtn').onclick = formatBody;
$('minifyJsonBtn').onclick = minifyBody;
$('pickBinaryBtn').onclick = () => {
  if (!requirePro('binary')) return;
  $('binaryFile').click();
};
$('binaryFile').onchange = async (e) => {
  if (!requirePro('binary')) return;
  const file = e.target.files[0];
  if (!file) return;
  current().binary = await fileToBase64(file);
  current().binary.name = 'file';
  UIHelpers.showToast(I18nManager.t('binaryLoaded').replace('{name}', file.name), 'success');
  updateFileLabels();
};
$('pickMultiFilesBtn').onclick = () => $('multiFiles').click();
$('multiFiles').onchange = async (e) => {
  current().files = [];
  for (const file of [...e.target.files]) {
    const encoded = await fileToBase64(file);
    encoded.name = 'file';
    current().files.push(encoded);
  }
  e.target.value = '';
  updateFileLabels();
};
$('reqSubtabs').onclick = (e) => {
  const pane = e.target.dataset.pane;
  if (!pane) return;
  const feature = e.target.dataset.pro;
  if (feature && !requirePro(feature)) return;
  showPane(pane);
};
$('respSubtabs').onclick = (e) => {
  const pane = e.target.dataset.rpane;
  if (!pane) return;
  const feature = e.target.dataset.pro;
  if (feature && !requirePro(feature)) return;
  showResp(pane);
};
if ($('respViewModes')) {
  $('respViewModes').onclick = (e) => {
    const view = e.target.closest('[data-rview]')?.dataset.rview;
    if (!view) return;
    state.respView = view;
    applyRespView();
  };
}
if ($('responsePretty')) {
  $('responsePretty').addEventListener('mouseover', (e) => {
    const el = e.target.closest('[data-json-path]');
    if ($('respPathHint')) $('respPathHint').textContent = el?.dataset.jsonPath || '';
  });
  $('responsePretty').addEventListener('click', (e) => {
    const toggle = e.target.closest('.jt-toggle');
    if (toggle) {
      const node = toggle.closest('.jt-node');
      if (node) toggleJsonTreeNode(node);
      return;
    }
    const key = e.target.closest('[data-json-path]');
    if (!key) return;
    const path = key.dataset.jsonPath;
    navigator.clipboard.writeText(path);
    UIHelpers.showToast(I18nManager.t('pathCopied').replace('{path}', path), 'success');
  });
}
$('copyResponseBtn').onclick = () => navigator.clipboard.writeText($('responseBody').textContent);
$('saveResponseBtn').onclick = () => UIHelpers.downloadText(`response_${Date.now()}.json`, $('responseBody').textContent);
$('snapshotBtn').onclick = () => {
  current().snapshot = current().response?.body || '';
  UIHelpers.showToast(I18nManager.t('snapshotSaved'), 'success');
};
$('copyAsCurlBtn').onclick = async () => {
  readFormIntoTab();
  const tab = current();
  if (!tab) return;
  const resolved = resolvedAuthForTab(tab);
  const parts = resolveTabForCurl(tab, await curlVariables(), { type: resolved.authType, ...resolved.auth });
  await navigator.clipboard.writeText(CurlParser.stringify(parts.method, parts.url, parts.headers, parts.body));
};
$('parseCurlBtn').onclick = () => {
  const parsed = CurlParser.parse($('curlInput').value);
  openTab({ ...parsed, name: parsed.url });
};
$('exportCurlBtn').onclick = () => $('copyAsCurlBtn').click();
$('codeLanguage').onchange = generateCode;
$('generateCodeBtn').onclick = generateCode;
$('copyCodeBtn').onclick = () => {
  generateCode();
  navigator.clipboard.writeText($('codeOutput').textContent);
};
$('loadPingBtn').onclick = pingLoadAgent;
$('loadStartBtn').onclick = startLoadTest;
$('loadStopBtn').onclick = stopLoadTest;
if ($('loadProfile')) $('loadProfile').onchange = syncLoadProfileFields;
syncLoadProfileFields();
$('loadManifestRefresh')?.addEventListener('click', refreshLoadAgentDownload);
$('loadCopyShaBtn')?.addEventListener('click', () => {
  const sha = loadManifest?.assets?.[loadPlatformId]?.sha256;
  if (!sha) {
    UIHelpers.showToast(I18nManager.t('loadDlShaPending'), 'info');
    return;
  }
  navigator.clipboard.writeText(sha);
  UIHelpers.showToast(I18nManager.t('loadDlShaCopied'), 'success');
});
$('loadCopyBtn').onclick = () => {
  if (!lastLoadReport) return;
  navigator.clipboard.writeText(formatLoadReport(lastLoadReport, (key) => I18nManager.t(key)));
  UIHelpers.showToast(I18nManager.t('loadtestCopied'), 'success');
};
$('loadDownloadBtnReport')?.addEventListener('click', () => {
  if (!lastLoadReport) return;
  const html = buildLoadReportHtml(lastLoadReport, loadHistory, (key) => I18nManager.t(key));
  const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `pingto-load-${Date.now()}.html`;
  a.click();
  URL.revokeObjectURL(a.href);
  UIHelpers.showToast(I18nManager.t('loadtestDownloaded'), 'success');
});
$('gqlPlayBtn').onclick = async () => {
  try {
    const q = GraphQLManager.formatQuery($('graphqlQuery').value);
    const vars = GraphQLManager.parseVariables($('graphqlVariables').value);
    $('bodyType').value = 'json';
    $('methodSelect').value = 'POST';
    $('bodyEditor').value = GraphQLManager.buildPayload(q, vars);
    await sendCurrent();
  } catch (error) {
    UIHelpers.showToast(error.message, 'error');
  }
};
$('gqlIntroBtn').onclick = async () => {
  readFormIntoTab();
  const url = applyEnvVars($('urlInput').value, await envVars());
  state.gqlSchema = await introspect(url);
  $('gqlSchema').textContent = (state.gqlSchema.types || []).map((t) => t.name).join('\n');
};
$('graphqlQuery').oninput = debounce(() => {
  const word = ($('graphqlQuery').value.match(/[A-Za-z_]+$/) || [''])[0];
  $('gqlSuggest').textContent = suggestGraphql(state.gqlSchema, word)
    .map((f) => `${f.name} (${f.type})`)
    .join(' · ');
}, 150);
$('loadCookiesBtn').onclick = async () => {
  const url = applyEnvVars($('urlInput').value, await envVars());
  const res = await chrome.runtime.sendMessage({ type: 'getCookies', url });
  $('cookieList').textContent = JSON.stringify(res.cookies || [], null, 2);
};
$('setCookieBtn').onclick = async () => {
  const vars = await envVars();
  const url = applyEnvVars($('urlInput').value, vars);
  await chrome.runtime.sendMessage({
    type: 'setCookie',
    details: {
      url,
      name: applyEnvVars($('cookieName').value, vars),
      value: applyEnvVars($('cookieValue').value, vars),
    },
  });
  $('loadCookiesBtn').click();
};
$('jsonPath').oninput = () => {
  try {
    $('jsonPathOut').textContent = JSON.stringify(queryJsonPath(current().response?.body || '{}', $('jsonPath').value), null, 2);
  } catch (e) {
    $('jsonPathOut').textContent = e.message;
  }
};
$('newCollectionBtn').onclick = async () => {
  if (!canAddCollection(state.isPro, collectionsManager.collections.length)) {
    UIHelpers.showToast(I18nManager.t('freeCollectionLimit'), 'error');
    return;
  }
  const name = prompt(I18nManager.t('newCollectionNamePlaceholder'), I18nManager.t('defaultCollectionName'));
  if (!name?.trim()) return;
  const created = await collectionsManager.create(name.trim());
  activateCollection(created.id);
  renderCollections();
  UIHelpers.showToast(I18nManager.t('collectionCreated'), 'success');
};
$('newFolderBtn').onclick = async () => {
  if (!state.selectedCollectionId) return UIHelpers.showToast(I18nManager.t('collectionSelectFirst'), 'error');
  if (!collectionUnlocked(state.selectedCollectionId)) {
    requirePro('collections');
    return;
  }
  const name = prompt(I18nManager.t('newFolderBtn'), I18nManager.t('defaultFolderName'));
  if (name) {
    await collectionsManager.addFolder(state.selectedCollectionId, name, state.selectedFolderId);
    renderCollections();
  }
};
let pendingImportFormat = 'pingto';

function toggleActionMenu(menuId, event) {
  event.stopPropagation();
  const menu = $(menuId);
  const open = menu.classList.contains('hidden');
  hideActionMenus();
  hideTreeMenu();
  if (open) menu.classList.remove('hidden');
}

async function collectionsForExport() {
  if (state.selectedCollectionId) {
    const one = await collectionsManager.exportCollection(state.selectedCollectionId);
    return one ? [one] : [];
  }
  return collectionsManager.exportAll();
}

$('importAnyBtn').onclick = (e) => toggleActionMenu('importMenu', e);
$('exportCollectionBtn').onclick = (e) => toggleActionMenu('exportMenu', e);
$('importMenu').onclick = (e) => {
  e.stopPropagation();
  const btn = e.target.closest('[data-import]');
  if (!btn) return;
  if (btn.dataset.pro && !state.isPro) return;
  pendingImportFormat = btn.dataset.import;
  hideActionMenus();
  const accept = {
    bruno: '.bru,.txt,text/plain',
    har: '.har,.json,application/json,application/har+json',
  }[pendingImportFormat] || '.json,application/json';
  $('importFile').accept = accept;
  $('importFile').click();
};
$('exportMenu').onclick = async (e) => {
  e.stopPropagation();
  const btn = e.target.closest('[data-export]');
  if (!btn) return;
  if (btn.dataset.pro && !state.isPro) return;
  hideActionMenus();
  const format = btn.dataset.export;
  const list = await collectionsForExport();
  if (!list.length) {
    UIHelpers.showToast(I18nManager.t('collectionSelectFirst'), 'error');
    return;
  }
  const base = list.length === 1 ? (list[0].name || 'collection') : 'pingto-collections';
  if (format === 'pingto') {
    UIHelpers.downloadText(`${base}.json`, JSON.stringify(toPingto(list), null, 2), 'application/json');
    return;
  }
  if (format === 'postman') {
    UIHelpers.downloadText(`${base}.postman.json`, JSON.stringify(toPostman(list), null, 2), 'application/json');
    return;
  }
  if (format === 'insomnia') {
    UIHelpers.downloadText(`${base}.insomnia.json`, JSON.stringify(toInsomnia(list), null, 2), 'application/json');
    return;
  }
  if (format === 'bruno') {
    UIHelpers.downloadText(`${base}.bru.txt`, toBrunoText(list), 'text/plain');
  }
};
$('importFile').onchange = async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    if (isProImportFormat(pendingImportFormat) && !state.isPro) {
      requirePro('importCollections');
      return;
    }
    const text = await file.text();
    const imported = importAs(pendingImportFormat, text);
    const block = freeImportBlock(state.isPro, collectionsManager.collections, imported);
    if (block) {
      requirePro('collections');
      UIHelpers.showToast(I18nManager.t(block), 'error');
      return;
    }
    const before = collectionsManager.collections.length;
    await collectionsManager.importMany(imported);
    const added = collectionsManager.collections[before];
    if (added) activateCollection(added.id);
    renderCollections();
    UIHelpers.showToast(I18nManager.t('importedOk'), 'success');
  } catch (err) {
    const key = {
      'Unknown collection format': 'importUnknownFormat',
      'Not a Bruno collection': 'importNotBruno',
      'Not a PingTo JSON collection': 'importNotPingto',
      'Not a Postman collection': 'importNotPostman',
      'Not an Insomnia export': 'importNotInsomnia',
      'Not an OpenAPI file': 'importNotOpenapi',
      'Not a HAR file': 'importNotHar',
      'Nothing to import': 'importNothing',
    }[err.message];
    UIHelpers.showToast(key ? I18nManager.t(key) : (err.message || I18nManager.t('importFailed')), 'error');
  }
  pendingImportFormat = 'pingto';
  e.target.value = '';
};
$('saveRequestBtn').onclick = saveCurrentRequest;
$('addTabBtn').onclick = () => openTab();
$('saveToCollectionBtn').onclick = saveCurrentRequest;
const bindUnsavedChoice = (id, choice) => {
  $(id)?.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    finishUnsavedChoice(choice);
  });
};
bindUnsavedChoice('unsavedSaveBtn', 'save');
bindUnsavedChoice('unsavedDiscardBtn', 'discard');
bindUnsavedChoice('unsavedCancelBtn', 'cancel');
$('unsavedModal').addEventListener('click', (e) => {
  if (e.target.id === 'unsavedModal') finishUnsavedChoice('cancel');
});
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if ($('unsavedModal')?.classList.contains('hidden')) return;
  e.preventDefault();
  finishUnsavedChoice('cancel');
});
const DIRTY_IGNORE = '#pane-loadtest, #pane-cookies, #palette, .sidebar, .modal, #environmentSelect, #codeLanguage, #codeOutput, #jsonPath';
$('app')?.addEventListener('input', (e) => {
  if (e.target.closest(DIRTY_IGNORE)) return;
  noteRequestEdited();
});
$('app')?.addEventListener('change', (e) => {
  if (e.target.closest(DIRTY_IGNORE)) return;
  noteRequestEdited();
});
$('duplicateBtn').onclick = () => {
  if (!current()) return;
  readFormIntoTab();
  openTab({
    ...current(),
    name: `${current().name} copy`,
    id: undefined,
    collectionId: null,
    collectionItemId: null,
    savedFingerprint: null,
  });
};
$('runCollectionBtn').onclick = openRunModal;
$('createEnvBtn').onclick = async () => {
  if (!canAddEnvironment(state.isPro, environmentsManager.environments.length)) {
    UIHelpers.showToast(I18nManager.t('freeEnvLimit'), 'error');
    return;
  }
  const name = $('newEnvName').value.trim();
  if (!name) {
    UIHelpers.showToast(I18nManager.t('envNeedName'), 'error');
    return;
  }
  const env = await environmentsManager.create(name, { base_url: 'https://api.example.com' });
  $('newEnvName').value = '';
  await renderEnvs();
  $('environmentSelect').value = String(env.id);
  $('environmentSelect').dataset.activeEnv = String(env.id);
  await storage.set('active_env_id', env.id);
  renderEnvEditor();
  await updateEnvHint();
  UIHelpers.showToast(I18nManager.t('envCreated'), 'success');
};
$('closeEnvBtn').onclick = () => $('envModal').classList.add('hidden');
$('settingsBtn').onclick = () => $('settingsModal').classList.remove('hidden');
$('historyBtn').onclick = () => {
  renderHistory();
  $('historyModal').classList.remove('hidden');
};
$('closeHistoryBtn').onclick = () => $('historyModal').classList.add('hidden');
$('historySearch').oninput = debounce(renderHistory, 150);
$('clearHistoryBtn').onclick = async () => {
  await historyManager.clear();
  renderHistory();
  fillUrlHistory();
};
$('closeSettingsBtn').onclick = () => $('settingsModal').classList.add('hidden');
$('saveSettingsBtn').onclick = async () => {
  state.timeout = Number($('settingsTimeout').value) || 30000;
  let requested = Number($('settingsHistoryMax').value) || FREE_HISTORY_LIMIT;
  const cap = historyLimitFor(state.isPro);
  if (requested > cap) {
    if (!state.isPro) requirePro('historyCap');
    requested = cap;
    $('settingsHistoryMax').value = String(cap);
  }
  state.historyLimit = requested;
  await storage.set('app_settings', { timeout: state.timeout, historyMax: state.historyLimit });
  $('settingsModal').classList.add('hidden');
};
$('exportWorkspaceBtn').onclick = async () => {
  if (!requirePro('workspaceSync')) return;
  try {
    const payload = buildWorkspace({
      collections: await collectionsManager.exportAll(),
      environments: await environmentsManager.getAll(),
      settings: { timeout: state.timeout, historyMax: state.historyLimit },
      activeEnvId: $('environmentSelect')?.value || null,
      language: I18nManager.getCurrentLanguage(),
      theme: themeManager.isDark() ? 'dark' : 'light',
      tabs: {
        tabs: state.tabs.map(({ files, binary, ...rest }) => rest),
        activeId: state.activeId,
      },
    });
    const wrapped = await wrapWorkspace(payload, $('workspacePassphrase')?.value);
    UIHelpers.downloadText('pingto-workspace.json', JSON.stringify(wrapped, null, 2), 'application/json');
    UIHelpers.showToast(I18nManager.t('workspaceExported'), 'success');
  } catch (err) {
    UIHelpers.showToast(err.message || I18nManager.t('workspaceExportFailed'), 'error');
  }
};
$('importWorkspaceBtn').onclick = () => {
  if (!requirePro('workspaceSync')) return;
  $('workspaceFile').click();
};
$('workspaceFile').onchange = async (e) => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  if (!requirePro('workspaceSync')) return;
  if (!confirm(I18nManager.t('workspaceImportConfirm'))) return;
  try {
    const raw = JSON.parse(await file.text());
    const data = await unwrapWorkspace(raw, $('workspacePassphrase')?.value);
    await collectionsManager.replaceAll(data.collections || []);
    await environmentsManager.replaceAll(data.environments || []);
    const settings = data.settings || {};
    if (settings.timeout) state.timeout = Number(settings.timeout) || state.timeout;
    const cap = historyLimitFor(state.isPro);
    if (settings.historyMax) state.historyLimit = Math.min(cap, Number(settings.historyMax) || cap);
    await storage.set('app_settings', { timeout: state.timeout, historyMax: state.historyLimit });
    if ($('settingsTimeout')) $('settingsTimeout').value = String(state.timeout);
    if ($('settingsHistoryMax')) $('settingsHistoryMax').value = String(state.historyLimit);
    if (data.language) await I18nManager.setLanguage(data.language);
    if (data.theme) await themeManager.setDark(data.theme !== 'light');
    if (data.tabs?.tabs) {
      state.tabs = data.tabs.tabs.map((t) => tabFromDraft(t));
      state.activeId = state.tabs.some((t) => t.id === data.tabs.activeId)
        ? data.tabs.activeId
        : (state.tabs[0]?.id ?? null);
      await persistWorkspace();
    }
    if (data.activeEnvId) await storage.set('active_env_id', data.activeEnvId);
    await renderEnvs();
    if (data.activeEnvId && $('environmentSelect')) $('environmentSelect').value = String(data.activeEnvId);
    if (collectionsManager.collections[0]) activateCollection(collectionsManager.collections[0].id);
    applyProUi();
    writeTabToForm();
    UIHelpers.showToast(I18nManager.t('workspaceImported'), 'success');
  } catch (err) {
    const key = {
      'Not a PingTo workspace': 'workspaceNotFormat',
      'Workspace passphrase required': 'workspaceNeedPass',
      'Workspace decrypt failed': 'workspaceBadPass',
    }[err.message];
    UIHelpers.showToast(key ? I18nManager.t(key) : (err.message || I18nManager.t('workspaceImportFailed')), 'error');
  }
};
$('closeRunBtn').onclick = () => $('runModal').classList.add('hidden');
$('startRunBtn').onclick = executeCollectionRun;
$('runScopeSelect')?.addEventListener('change', updateRunScopeHint);
$('pickRunDataBtn').onclick = () => $('runDataFile').click();
$('runDataFile').onchange = async (e) => {
  const file = e.target.files?.[0];
  if (!file) {
    state.runDataRows = [{}];
    if ($('runDataHint')) $('runDataHint').textContent = I18nManager.t('runDataNone');
    return;
  }
  try {
    state.runDataRows = parseRunnerData(await file.text(), file.name);
    if ($('runDataHint')) {
      $('runDataHint').textContent = I18nManager.t('runDataLoaded').replace('{n}', String(state.runDataRows.length));
    }
  } catch {
    state.runDataRows = [{}];
    UIHelpers.showToast(I18nManager.t('runDataInvalid'), 'error');
    if ($('runDataHint')) $('runDataHint').textContent = I18nManager.t('runDataNone');
  }
};
$('themeToggle').onclick = () => themeManager.toggle();
$('languageToggle').onclick = async () => {
  await I18nManager.toggle();
  await renderEnvs();
};
document.addEventListener('languageChanged', async () => {
  I18nManager.apply();
  applyProUi();
  await renderBillingUi();
  await renderEnvs();
  renderHistory();
  renderCollections();
  toggleAuth();
  syncWorkspaceMode();
  updateFileLabels();
  themeManager.apply();
  if (!$('proModal').classList.contains('hidden')) showProModal(lastProFeatureId);
  if (lastLoadReport) renderLoadSnapshot(lastLoadReport, false);
  renderLoadDownload();
});
$('openTabBtn').onclick = () => chrome.runtime.sendMessage({ type: 'openFullscreen' });
$('sidebarToggle').onclick = () => document.body.classList.toggle('sidebar-collapsed');
$('wsBtn').onclick = () => openSocketWorkspace();
$('loadtestBtn').onclick = () => {
  if (!requirePro('loadtest')) return;
  showPane('loadtest');
};
$('wsConnectBtn').onclick = () => connectSocket();
$('wsDisconnectBtn').onclick = () => closeSocket(true);
$('wsSendBtn').onclick = sendWsMessage;
$('wsMessageInput').onkeydown = (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    sendWsMessage();
  }
};
$('proEnableBtn').onclick = async () => {
  if (!isUnpackedInstall()) return;
  await setPro(true);
  $('proModal').classList.add('hidden');
};
$('proPlanBtn').onclick = () => showProModal();
$('settingsProBtn').onclick = () => {
  $('settingsModal').classList.add('hidden');
  showProModal();
};
$('proCheckoutBtn').onclick = () => {
  try {
    openCheckout();
  } catch (e) {
    showBillingError(e);
    UIHelpers.showToast(I18nManager.t('billingErr_checkout_not_configured'), 'error');
  }
};
$('proActivateBtn').onclick = async () => {
  const errEl = $('billingError');
  if (errEl) {
    errEl.hidden = true;
    errEl.textContent = '';
  }
  try {
    const license = await activateLicenseKey($('proLicenseKey')?.value);
    await chrome.storage.local.set({ license });
    await refreshEntitlements();
    UIHelpers.showToast(I18nManager.t('billingActivated'), 'success');
    if (hasActiveLicense(license)) $('proModal').classList.add('hidden');
  } catch (e) {
    showBillingError(e);
  }
};
$('proClearLicenseBtn').onclick = async () => {
  const stored = await chrome.storage.local.get(['license']);
  await deactivateLicense(stored.license);
  await chrome.storage.local.remove('license');
  if ($('proLicenseKey')) $('proLicenseKey').value = '';
  await refreshEntitlements();
};
$('closeProModal').onclick = () => $('proModal').classList.add('hidden');
document.addEventListener('click', (e) => {
  if (state.isPro) return;
  const el = e.target.closest('[data-pro]');
  if (!el || el.tagName === 'OPTION' || el.tagName === 'SELECT' || el.tagName === 'INPUT') return;
  if (el.closest('#proModal')) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  requirePro(el.dataset.pro);
}, true);
$('paletteBtn').onclick = () => {
  $('palette').classList.remove('hidden');
  $('paletteInput').focus();
  renderPalette();
};
$('paletteInput').oninput = renderPalette;
$('sidebarSearch').oninput = debounce(renderCollections, 150);
$('oauthLoginBtn').onclick = async () => {
  if (!requirePro('oauth')) return;
  readFormIntoTab();
  const tab = current();
  const resolved = resolvedAuthForTab(tab);
  const token = await resolveOAuth({ ...tab, authType: resolved.authType, auth: resolved.auth }, await envVars());
  $('authToken').value = token || '';
  UIHelpers.showToast(I18nManager.t('tokenReady'), 'success');
};

document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
    e.preventDefault();
    sendCurrent();
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    $('palette').classList.toggle('hidden');
    $('paletteInput').focus();
    renderPalette();
  }
  if (e.key === 'Escape') {
    $('palette').classList.add('hidden');
    $('envModal').classList.add('hidden');
    $('settingsModal').classList.add('hidden');
    $('proModal').classList.add('hidden');
    $('runModal')?.classList.add('hidden');
    $('scopeAuthModal')?.classList.add('hidden');
    hideTreeMenu();
    hideActionMenus();
  }
});
document.addEventListener('click', (e) => {
  if (!e.target.closest('.menu-wrap')) hideActionMenus();
  if (!$('treeMenu') || $('treeMenu').classList.contains('hidden')) return;
  if (e.target.closest('#treeMenu')) return;
  hideTreeMenu();
});
function toggleScopeAuth() {
  const type = $('scopeAuthType')?.value || 'none';
  if (type === 'inherit') {
    if ($('scopeAuthHint')) $('scopeAuthHint').textContent = I18nManager.t('authHint_inheritFolder');
    $('scopeAuthBearerFields')?.classList.add('hidden');
    $('scopeBasicAuthFields')?.classList.add('hidden');
    $('scopeApiKeyFields')?.classList.add('hidden');
    $('scopeOauth2Fields')?.classList.add('hidden');
    return;
  }
  toggleAuthFields(type, {
    hint: 'scopeAuthHint',
    bearer: 'scopeAuthBearerFields',
    basic: 'scopeBasicAuthFields',
    apikey: 'scopeApiKeyFields',
    oauth: 'scopeOauth2Fields',
  });
}

function writeScopeAuth(authType, auth = {}) {
  if ($('scopeAuthType')) $('scopeAuthType').value = authType || 'none';
  if ($('scopeAuthToken')) $('scopeAuthToken').value = auth.token || '';
  if ($('scopeBasicUser')) $('scopeBasicUser').value = auth.user || '';
  if ($('scopeBasicPass')) $('scopeBasicPass').value = auth.pass || '';
  if ($('scopeApiKeyName')) $('scopeApiKeyName').value = auth.apiKeyName || 'X-API-Key';
  if ($('scopeApiKeyValue')) $('scopeApiKeyValue').value = auth.apiKeyValue || '';
  if ($('scopeApiKeyIn')) $('scopeApiKeyIn').value = auth.apiKeyIn || 'header';
  if ($('scopeOauthGrant')) $('scopeOauthGrant').value = auth.grant || 'client_credentials';
  if ($('scopeOauthTokenUrl')) $('scopeOauthTokenUrl').value = auth.tokenUrl || '';
  if ($('scopeOauthAuthUrl')) $('scopeOauthAuthUrl').value = auth.authUrl || '';
  if ($('scopeOauthClientId')) $('scopeOauthClientId').value = auth.clientId || '';
  if ($('scopeOauthClientSecret')) $('scopeOauthClientSecret').value = auth.clientSecret || '';
  if ($('scopeOauthScope')) $('scopeOauthScope').value = auth.scope || '';
  if ($('scopeOauthToken')) $('scopeOauthToken').value = auth.token || '';
  toggleScopeAuth();
}

function readScopeAuth() {
  const type = $('scopeAuthType').value;
  const token = type === 'oauth2' ? ($('scopeOauthToken').value || $('scopeAuthToken').value) : $('scopeAuthToken').value;
  return {
    authType: type,
    auth: {
      token,
      user: $('scopeBasicUser').value,
      pass: $('scopeBasicPass').value,
      apiKeyName: $('scopeApiKeyName').value,
      apiKeyValue: $('scopeApiKeyValue').value,
      apiKeyIn: $('scopeApiKeyIn').value,
      grant: $('scopeOauthGrant').value,
      tokenUrl: $('scopeOauthTokenUrl').value,
      authUrl: $('scopeOauthAuthUrl').value,
      clientId: $('scopeOauthClientId').value,
      clientSecret: $('scopeOauthClientSecret').value,
      scope: $('scopeOauthScope').value,
    },
  };
}

function openScopeAuthModal(target) {
  state.scopeAuthTarget = target;
  const isColl = target.kind === 'collection';
  if ($('scopeAuthInheritOpt')) $('scopeAuthInheritOpt').hidden = isColl;
  if ($('scopeAuthTitle')) {
    $('scopeAuthTitle').textContent = isColl
      ? I18nManager.t('scopeAuthTitle')
      : I18nManager.t('scopeAuthTitleFolder');
  }
  if ($('scopeAuthIntro')) {
    $('scopeAuthIntro').textContent = I18nManager.t(isColl ? 'scopeAuthHintCollection' : 'scopeAuthHintFolder');
  }
  const node = isColl ? target.coll : target.item;
  let type = node.authType || (isColl ? 'none' : 'inherit');
  if (isColl && type === 'inherit') type = 'none';
  writeScopeAuth(type, node.auth || {});
  $('scopeAuthModal').classList.remove('hidden');
}

$('treeMenuRun')?.addEventListener('click', () => {
  const target = state.treeMenuTarget;
  hideTreeMenu();
  if (!target) return;
  if (target.kind === 'collection') openRunModal({ collectionId: target.coll.id, folderId: null });
  else if (target.kind === 'folder') openRunModal({ collectionId: target.coll.id, folderId: target.item.id });
});
$('treeMenuAuth')?.addEventListener('click', () => {
  const target = state.treeMenuTarget;
  hideTreeMenu();
  if (!target || (target.kind !== 'collection' && target.kind !== 'folder')) return;
  openScopeAuthModal(target);
});
$('scopeAuthType')?.addEventListener('change', () => {
  const type = $('scopeAuthType').value;
  if (!FREE_AUTH.has(type) && !requirePro(authFeatureId(type))) {
    $('scopeAuthType').value = 'none';
  }
  toggleScopeAuth();
});
$('closeScopeAuthBtn')?.addEventListener('click', () => $('scopeAuthModal').classList.add('hidden'));
$('saveScopeAuthBtn')?.addEventListener('click', async () => {
  const target = state.scopeAuthTarget;
  if (!target) return;
  const next = readScopeAuth();
  if (!FREE_AUTH.has(next.authType) && !requirePro(authFeatureId(next.authType))) return;
  const itemId = target.kind === 'collection' ? null : target.item.id;
  await collectionsManager.updateAuth(target.coll.id, itemId, next);
  $('scopeAuthModal').classList.add('hidden');
  toggleAuth();
  renderCollections();
});

$('treeMenuRename').onclick = async () => {
  const target = state.treeMenuTarget;
  hideTreeMenu();
  if (!target) return;
  const currentName = target.kind === 'collection' ? target.coll.name : target.item.name;
  const name = prompt(I18nManager.t('renameBtn'), currentName);
  if (!name || !name.trim()) return;
  if (target.kind === 'collection') await collectionsManager.rename(target.coll.id, name.trim());
  else await collectionsManager.renameItem(target.coll.id, target.item.id, name.trim());
  renderCollections();
};
$('treeMenuDelete').onclick = async () => {
  const target = state.treeMenuTarget;
  hideTreeMenu();
  if (!target) return;
  const label = target.kind === 'collection' ? target.coll.name : target.item.name;
  if (!confirm(I18nManager.t('confirmDelete').replace('{name}', label))) return;
  if (target.kind === 'collection') {
    await collectionsManager.delete(target.coll.id);
    state.tabs.forEach((tab) => {
      if (String(tab.collectionId) === String(target.coll.id)) {
        tab.collectionId = null;
        tab.collectionItemId = null;
      }
    });
    if (String(state.selectedCollectionId) === String(target.coll.id)) {
      state.selectedCollectionId = null;
      state.selectedFolderId = null;
      state.expandedCollectionId = null;
    }
  } else {
    await collectionsManager.removeItem(target.coll.id, target.item.id);
    state.tabs.forEach((tab) => {
      if (String(tab.collectionItemId) === String(target.item.id)) {
        tab.collectionId = null;
        tab.collectionItemId = null;
      }
    });
  }
  persistWorkspace();
  renderCollections();
};

chrome.commands?.onCommand.addListener((c) => {
  if (c === 'send-request') sendCurrent();
});

$('responseStatus').onclick = () => navigator.clipboard.writeText($('responseStatus').textContent);
$('responseTime').onclick = () => navigator.clipboard.writeText($('responseTime').textContent);
$('responseSize').onclick = () => navigator.clipboard.writeText($('responseSize').textContent);

init();
