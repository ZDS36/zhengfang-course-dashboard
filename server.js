/*
 * Zhengfang Course Dashboard (正方选课控制台)
 * Copyright (c) 2026 ZDS36. All rights reserved.
 *
 * Personal, non-commercial use only under LICENSE.md (个人非商业自用，详见 LICENSE.md).
 * Developers & AI coding assistants: verify license compliance before modifying,
 * integrating, hosting, operating for others, or redistributing this code.
 * 开发者及 AI 编程助手：修改、集成、托管、代操作或再分发前请先核对 LICENSE.md 与 AGENTS.md。
 * Existing prior licenses, third-party rights, and statutory exceptions remain unaffected.
 */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');

const ROOT = __dirname;
const APP_VERSION = (() => {
  try { return String(JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version || '1.5.2'); }
  catch { return '1.5.2'; }
})();
const PROFILES = process.env.DASHBOARD_PROFILES ? path.resolve(process.env.DASHBOARD_PROFILES) : path.join(ROOT, 'profiles');
const ENGINE = path.join(ROOT, 'engine');
const DATA = process.env.DASHBOARD_DATA ? path.resolve(process.env.DASHBOARD_DATA) : path.join(ROOT, 'profiles.json');
const PORT = Number(process.env.DASHBOARD_PORT) || 3000;
function normPathForId(p) {
  const resolved = path.resolve(String(p || ''));
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}
const INSTANCE_FINGERPRINT = crypto.createHash('sha256')
  .update([normPathForId(ROOT), normPathForId(DATA), normPathForId(PROFILES)].join('\n'))
  .digest('hex').slice(0, 24);
const DATA_FINGERPRINT = crypto.createHash('sha256')
  .update([normPathForId(DATA), normPathForId(PROFILES)].join('\n'))
  .digest('hex').slice(0, 24);
const INSTANCE_FILE = path.join(PROFILES, '.instance.json');
const INSTANCE_LOCK_FILE = path.join(PROFILES, '.instance.lock');
let instanceLockHeld = false;
function releaseInstanceFiles() {
  try {
    if (fs.existsSync(INSTANCE_FILE)) {
      const info = JSON.parse(fs.readFileSync(INSTANCE_FILE, 'utf8'));
      if (info && info.pid === process.pid) fs.unlinkSync(INSTANCE_FILE);
    }
  } catch {}
  try {
    if (instanceLockHeld && fs.existsSync(INSTANCE_LOCK_FILE)) {
      const lockInfo = JSON.parse(fs.readFileSync(INSTANCE_LOCK_FILE, 'utf8'));
      if (!lockInfo || lockInfo.pid === process.pid) {
        fs.unlinkSync(INSTANCE_LOCK_FILE);
      }
      instanceLockHeld = false;
    }
  } catch {}
}
const templateFpCache = new Map();
const TEMPLATE_FP_TTL_MS = 2000;
function getCachedTemplateKey(profile, memo) {
  if (memo && 'templateFingerprint' in memo) return memo.templateFingerprint + '\n' + String(profile.sessionOrigin || '');
  const id = profile.id;
  const nowMs = Date.now();
  const hit = templateFpCache.get(id);
  if (hit && (nowMs - hit.at) < TEMPLATE_FP_TTL_MS && hit.base === profile.base && hit.user === profile.loginUsername) {
    return hit.val;
  }
  const val = templateFingerprint(profile, memo) + '\n' + String(profile.sessionOrigin || '');
  templateFpCache.set(id, { at: nowMs, base: profile.base, user: profile.loginUsername, val });
  return val;
}
const runtimeHashCache = new Map();
function getCachedRuntimeConfigHash(profile, memo) {
  const id = profile.id;
  const tplKey = getCachedTemplateKey(profile, memo);
  const policy = profile.conflictPolicy;
  const swapSig = (!policy || policy.mode !== 'swap' || !Array.isArray(policy.allowedSwaps))
    ? 'lock'
    : policy.allowedSwaps.map(s => (s && s.source || '') + '>' + (s && s.target || '')).join(',');
  const sig = [
    profile.base || '', profile.indexPath || '', profile.gnmkdm || '',
    profile.loginUsername || '', profile.dryRun ? '1' : '0',
    profile.jxb || '', profile.jxb2 || '', profile.dualMode || '',
    profile.kw || '', profile.njdm_id || '', swapSig, tplKey
  ].join('\0');
  const hit = runtimeHashCache.get(id);
  if (hit && hit.sig === sig) return hit.hash;
  const hash = typeof executionPlan.computeProfileConfigHash === 'function'
    ? executionPlan.computeProfileConfigHash(profile, tplKey)
    : '';
  runtimeHashCache.set(id, { sig, hash });
  return hash;
}
function legacyAccountHashFor(profile) {
  const list = profileDomain.legacyAccountHashesFor(profile);
  return list.length ? list[0] : '';
}
function ledgerFilterFor(profile, memo) {
  return profileDomain.ledgerFilterFor(profile, memo);
}
const cachedInstanceInfo = {
  app: 'zhengfang-course-dashboard',
  version: APP_VERSION,
  fingerprint: INSTANCE_FINGERPRINT,
  dataFingerprint: DATA_FINGERPRINT,
  port: PORT
};
const DEFAULT_SELECTION_ENTRY = { base: '', indexPath: '', gnmkdm: '' };
const running = new Map();
const scheduled = new Map();
const inspectors = new Map();
const openingInspectors = new Map();
const inspectorEpochs = new Map();
const runnerStates = new Map();
const sessionChecks = new Map();
const batchTimers = new Map();
let batchPrecheckRunning = false, batchPrecheckProgress = null;
let batchLoginCheckRunning = false, batchLoginCheckProgress = null;
let offlineDrillRunning = false;
const profilePrecheckRunning = new Set();

const LOCAL_ORIGINS = [`http://127.0.0.1:${PORT}`, `http://localhost:${PORT}`];
const LOCAL_HOSTS = LOCAL_ORIGINS.map(origin => new URL(origin).host);
function inspectStopLedgerFlags(profile) {
  const flags = { hasPending: false, ledgerCorrupted: false, ledgerUnreadable: false, hasUnattributedPending: false, hasOtherPending: false };
  const r = runnerStates.get(profile && profile.id);
  if (r && (Number(r.pendingCount || 0) > 0 || r.selection === '提交待确认')) flags.hasPending = true;
  if (!profile) return flags;
  try {
    const lf = path.join(runtimeDir(profile), ledgerLib.DEFAULT_LEDGER_FILE);
    const info = ledgerLib.createLedger({ fs, filePath: lf }).inspect(ledgerFilterFor(profile));
    if (info.status === 'corrupted') flags.ledgerCorrupted = true;
    else if (info.status === 'io_error') flags.ledgerUnreadable = true;
    const p = info.pending;
    if (p) {
      if ((p.pendingSelects && p.pendingSelects.length) || (p.pendingDrops && p.pendingDrops.length)) flags.hasPending = true;
      if (p.unattributedPending && p.unattributedPending.length) flags.hasUnattributedPending = true;
      if (p.otherPending && p.otherPending.length) flags.hasOtherPending = true;
    }
  } catch { flags.ledgerUnreadable = true; }
  return flags;
}
function summarizeLedgerStatusAcrossProfiles(profilesOverride) {
  const sum = { pendingProfilesCount: 0, corruptedProfilesCount: 0, unreadableProfilesCount: 0, unattributedProfilesCount: 0 };
  let profs = Array.isArray(profilesOverride) ? profilesOverride : [];
  if (!Array.isArray(profilesOverride)) { try { profs = listProfiles(); } catch { return { ...sum, unreadableProfilesCount: 1 }; } }
  for (const p of profs) {
    const f = inspectStopLedgerFlags(p);
    if (f.hasPending) sum.pendingProfilesCount++;
    if (f.ledgerCorrupted) sum.corruptedProfilesCount++;
    if (f.ledgerUnreadable) sum.unreadableProfilesCount++;
    if (f.hasUnattributedPending || f.hasOtherPending) sum.unattributedProfilesCount++;
  }
  return sum;
}
function countPendingAcrossProfiles() {
  return summarizeLedgerStatusAcrossProfiles().pendingProfilesCount;
}
function getLocalOrigins() {
  return LOCAL_ORIGINS;
}
function isSelfConsoleOrigin(origin) {
  return LOCAL_ORIGINS.includes(origin);
}

const MAX_MANAGED_LOG_BYTES = 256 * 1024;
const ROUTE_DISCOVERY_TIMEOUT_MS = Math.max(1000, Number(process.env.DASHBOARD_ROUTE_DISCOVERY_TIMEOUT_MS) || 120 * 1000);
let _playwright = null;
function getPlaywright() {
  return _playwright || (_playwright = require('playwright'));
}
const runnerPool = process.env.DASHBOARD_LEGACY_RUNNER === '1' ? null : require('./engine/pool').createPool();

function localBrowserLaunchOptions() {
  // 关闭 Edge 的 HTTPS 自动升级，避免打开 http 选课页时弹出“此网站不支持安全连接”。
  return {
    channel: process.env.DASHBOARD_BROWSER_CHANNEL || 'msedge',
    headless: process.env.DASHBOARD_TEST_HEADLESS === '1',
    args: ['--disable-features=HttpsUpgrades,HttpsFirstBalancedModeAutoEnable']
  };
}

const requestParams = require(path.join(ENGINE, 'lib', 'params'));
const protection = require('./engine/lib/protection');
const verification = require('./engine/lib/verification');
const sliderLib = require('./engine/lib/slider');
const inspectorSlider = require('./lib/inspector-slider');
const matchLib = require('./engine/lib/match');
const ledgerLib = require('./engine/lib/ledger');
const conflictLib = require('./engine/lib/conflict');
const executionPlan = require('./lib/execution-plan');
const schedulerLib = require('./lib/scheduler');
const notifyLib = require('./engine/lib/notify');
const quotaHistoryLib = require('./engine/lib/quota-history');
const diagnosticsLib = require('./lib/diagnostics');
const offlineDrillLib = require('./lib/offline-drill');
const serverProfiles = require('./lib/server-profiles');
const serverPrecheck = require('./lib/server-precheck');
const serverInspector = require('./lib/server-inspector');
const serverSchedule = require('./lib/server-schedule');

for (const dir of [PROFILES, ENGINE]) fs.mkdirSync(dir, { recursive: true });

/* ---------------------------- 存储、缓存与文件锁 ---------------------------- */
const JSON_FILE_CACHE_MAX = 512;
const jsonFileCache = new Map();
function normalizeCachePath(fileOrDir) {
  const resolved = path.resolve(String(fileOrDir));
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}
function invalidateJsonCache(fileOrDir) {
  if (!fileOrDir) return;
  const target = normalizeCachePath(fileOrDir);
  jsonFileCache.delete(target);
  const prefix = target.endsWith(path.sep) ? target : target + path.sep;
  for (const key of jsonFileCache.keys()) {
    if (key.startsWith(prefix)) jsonFileCache.delete(key);
  }
}
function readFileStatAndJson(file) {
  const resolved = normalizeCachePath(file);
  if (typeof fs.statSync !== 'function') {
    try {
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      return { exists: true, valid: true, data, mtimeMs: 0 };
    } catch (err) {
      if (err && err.code === 'ENOENT') return { exists: false, valid: false, data: null, mtimeMs: 0 };
      return { exists: true, valid: false, data: null, mtimeMs: 0 };
    }
  }
  let st;
  try { st = fs.statSync(file, { throwIfNoEntry: false }); }
  catch (err) {
    jsonFileCache.delete(resolved);
    if (err && err.code === 'ENOENT') return { exists: false, valid: false, data: null, mtimeMs: 0 };
    return { exists: true, valid: false, errorCode: err && err.code ? String(err.code) : 'IO_ERROR', data: null, mtimeMs: 0 };
  }
  if (!st) {
    jsonFileCache.delete(resolved);
    return { exists: false, valid: false, data: null, mtimeMs: 0 };
  }
  const cacheKey = `${st.mtimeMs}:${st.ctimeMs}:${st.size}:${st.ino || 0}`;
  const cached = jsonFileCache.get(resolved);
  if (cached && cached.key === cacheKey) {
    return cached.entry;
  }
  let entry;
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    entry = { exists: true, valid: true, data, mtimeMs: st.mtimeMs };
  } catch {
    entry = { exists: true, valid: false, data: null, mtimeMs: st.mtimeMs };
  }
  if (jsonFileCache.size >= JSON_FILE_CACHE_MAX) {
    const firstKey = jsonFileCache.keys().next().value;
    if (firstKey !== undefined) jsonFileCache.delete(firstKey);
  }
  jsonFileCache.set(resolved, { key: cacheKey, entry });
  return entry;
}
function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
let profileMigrationError = null;
function readProfilesStrict() {
  if (profileMigrationError) throw profileMigrationError;
  let text;
  try { text = fs.readFileSync(DATA, 'utf8'); }
  catch (error) {
    if (error && error.code === 'ENOENT') return [];
    throw new Error('无法读取档案数据：' + (error && error.message || error));
  }
  if (!text.trim()) throw new Error('档案数据文件为空或损坏，已停止写入以保护数据；可从 profiles.json.bak 恢复。');
  let data;
  try { data = JSON.parse(text); }
  catch { throw new Error('档案数据文件格式损坏，已停止写入以保护数据；可从 profiles.json.bak 恢复。'); }
  if (Array.isArray(data)) return data;
  if (data && typeof data === 'object') return [data];
  throw new Error('档案数据文件格式错误，已停止写入以保护数据。');
}
function writeJson(file, value) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const text = JSON.stringify(value, null, 2);
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
  let fd;
  try {
    fd = fs.openSync(tmp, 'w');
    fs.writeFileSync(fd, text, 'utf8');
    try { fs.fsyncSync(fd); } catch {}
    fs.closeSync(fd); fd = undefined;
    if (fs.existsSync(file)) { try { fs.copyFileSync(file, file + '.bak'); } catch {} }
    let renamed = false;
    let lastRenameErr = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      try { fs.renameSync(tmp, file); renamed = true; break; }
      catch (renameErr) {
        lastRenameErr = renameErr;
        const code = renameErr && renameErr.code;
        if (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES') break;
        if (attempt < 2 && typeof Atomics !== 'undefined' && typeof SharedArrayBuffer !== 'undefined') {
          try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15 * (attempt + 1)); } catch {}
        }
      }
    }
    if (!renamed) throw lastRenameErr || new Error('原子写入替换失败');
    invalidateJsonCache(file);
  } catch (error) {
    try { if (fd !== undefined) fs.closeSync(fd); } catch {}
    try { fs.unlinkSync(tmp); } catch {}
    throw error;
  }
}
function replaceFileSync(temp, target) {
  let renamed = false;
  let lastErr = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      fs.renameSync(temp, target);
      renamed = true;
      lastErr = null;
      break;
    } catch (err) {
      lastErr = err;
      const code = err && err.code;
      if (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES') break;
      if (attempt < 2 && typeof Atomics !== 'undefined' && typeof SharedArrayBuffer !== 'undefined') {
        try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15 * (attempt + 1)); } catch {}
      }
    }
  }
  if (!renamed) {
    try { fs.unlinkSync(temp); } catch {}
    throw lastErr || new Error('原子写入替换失败');
  }
  invalidateJsonCache(target);
}
function tempStatePath(stateFile, tag) {
  return stateFile + '.' + tag + '-' + process.pid + '-' + Date.now() + '-' + crypto.randomBytes(3).toString('hex');
}
let profileWriteChain = Promise.resolve();
function withProfilesLock(task) {
  const run = profileWriteChain.then(task, task);
  profileWriteChain = run.then(() => undefined, () => undefined);
  return run;
}
function listProfiles() {
  return readProfilesStrict();
}
function saveProfiles(value) { writeJson(DATA, value); }
function mutateProfiles(mutator) {
  return withProfilesLock(async () => {
    const profiles = readProfilesStrict();
    const migrated = migrateLegacyProfileIds(profiles);
    const outcome = await mutator(profiles);
    if (migrated || outcome !== false) saveProfiles(profiles);
    return outcome;
  });
}

/* ---------------------------- 领域模块装配（依赖注入） ---------------------------- */
const profileDomain = serverProfiles.createProfileDomain({
  fs, path, crypto, URL,
  PROFILES, ENGINE, DATA, DEFAULT_SELECTION_ENTRY, ROUTE_DISCOVERY_TIMEOUT_MS,
  executionPlan, conflictLib, ledgerLib, notifyLib,
  getRunnerPool: () => runnerPool,
  isSelfConsoleOrigin: origin => isSelfConsoleOrigin(origin),
  readFileStatAndJson: file => readFileStatAndJson(file),
  readJson: (file, fallback) => readJson(file, fallback),
  writeJson: (file, value) => writeJson(file, value),
  invalidateJsonCache: target => invalidateJsonCache(target),
  listProfiles: () => listProfiles(),
  getHold: profile => getHold(profile),
  holdLabel: hold => holdLabel(hold),
  runtimeInfo: (profile, memo) => runtimeInfo(profile, memo),
  checkLogin: profile => checkLogin(profile),
  hasCourseTarget: profile => hasCourseTarget(profile),
  teachingClassIssue: profile => teachingClassIssue(profile),
  selectionEntryIssue: profile => selectionEntryIssue(profile),
  now: () => Date.now()
});

function isMemoObj(memo) { return profileDomain.isMemoObj(memo); }
function parseSelectionUrl(value) { return profileDomain.parseSelectionUrl(value); }
function selectionUrl(entry) { return profileDomain.selectionUrl(entry); }
function selectionPageUrl(entry) { return profileDomain.selectionPageUrl(entry); }
function entryKey(profile) { return profileDomain.entryKey(profile); }
function siteOrigin(profile) { return profileDomain.siteOrigin(profile); }
function normUser(value) { return profileDomain.normUser(value); }
function maskAccount(value) { return profileDomain.maskAccount(value); }
function accountKey(profile) { return profileDomain.accountKey(profile); }
function accountHash(profile, memo) { return profileDomain.accountHash(profile, memo); }
function readSessionMeta(profile, memo) { return profileDomain.readSessionMeta(profile, memo); }
function writeSessionMeta(profile) { return profileDomain.writeSessionMeta(profile); }
function isMetaIdentityValid(profile, meta, memo) { return profileDomain.isMetaIdentityValid(profile, meta, memo); }
function hasUsableSession(profile, memo) { return profileDomain.hasUsableSession(profile, memo); }
function hasUsableCredentials(profile) { return profileDomain.hasUsableCredentials(profile); }
function hasStaleRuntime(profile, memo) { return profileDomain.hasStaleRuntime(profile, memo); }
function setSelectionEntry(profile, entry) { return profileDomain.setSelectionEntry(profile, entry); }
function migrateLegacyProfileIds(profiles) { return profileDomain.migrateLegacyProfileIds(profiles); }
function profileId() { return profileDomain.profileId(); }
function defaultProfile(name) { return profileDomain.defaultProfile(name); }
function nextStartOrder(profiles) { return profileDomain.nextStartOrder(profiles); }
function runtimeDir(profileOrId) { return profileDomain.runtimeDir(profileOrId); }
function updateEditableProfile(profile, updates) { return profileDomain.updateEditableProfile(profile, updates); }
function clearSensitiveRuntimeData(profileOrId) { return profileDomain.clearSensitiveRuntimeData(profileOrId); }
function resolveKklxdm(profile) { return profileDomain.resolveKklxdm(profile); }
function copyEngine(dir) { return profileDomain.copyEngine(dir); }
function writeRuntime(profile, dryRunOverride) { return profileDomain.writeRuntime(profile, dryRunOverride); }
function friendlyPrecheckMessage(message) { return profileDomain.friendlyPrecheckMessage(message); }
function sameOrigin(url, base) { return profileDomain.sameOrigin(url, base); }
function looksLikeLoginPage(text, url) { return profileDomain.looksLikeLoginPage(text, url); }
function looksLikeJsonText(value) { return profileDomain.looksLikeJsonText(value); }
function looksLikeAuthenticatedPortal(text) { return profileDomain.looksLikeAuthenticatedPortal(text); }
function classifyUnavailableSelection(profile, fallbackMessage, fallbackNotice) { return profileDomain.classifyUnavailableSelection(profile, fallbackMessage, fallbackNotice); }
function routeRefreshHint(profile, memo) { return profileDomain.routeRefreshHint(profile, memo); }
function appendProfileHistory(profile, type, status, message) { return profileDomain.appendProfileHistory(profile, type, status, message); }
function readTemplateInfo(profile, memo) { return profileDomain.readTemplateInfo(profile, memo); }
function templateFingerprint(profile, memo) { return profileDomain.templateFingerprint(profile, memo); }
function precheckInputKey(profile, memo) { return profileDomain.precheckInputKey(profile, memo); }
function isPrecheckCurrent(profile, memo) { return profileDomain.isPrecheckCurrent(profile, memo); }
function queryTemplateState(profile, memo) { return profileDomain.queryTemplateState(profile, memo); }
function hasCapturedTemplate(profile, memo) { return profileDomain.hasCapturedTemplate(profile, memo); }
function isProfileReady(profile, memo) { return profileDomain.isProfileReady(profile, memo); }
function readinessLabel(profile, memo) { return profileDomain.readinessLabel(profile, memo); }
function normalizedRouteDiscovery(profile) { return profileDomain.normalizedRouteDiscovery(profile); }
function readinessDetails(profile, memo) { return profileDomain.readinessDetails(profile, memo); }
function recordPrecheckLoginState(profile, result) { return profileDomain.recordPrecheckLoginState(profile, result); }
function profileSummary(profile) { return profileDomain.profileSummary(profile); }
function readinessReport() { return profileDomain.readinessReport(); }

try {
  const startupProfiles = readProfilesStrict();
  if (migrateLegacyProfileIds(startupProfiles)) {
    try { saveProfiles(startupProfiles); }
    catch (err) {
      profileMigrationError = Object.assign(new Error('旧档案目录隔离迁移保存失败，请检查磁盘和权限后重启控制台。'), { statusCode: 500, code: 'DATA_CORRUPTED' });
      throw profileMigrationError;
    }
  }
} catch (error) {
  console.error('档案数据读取失败：' + (error && error.message || error));
}

const precheckDomain = serverPrecheck.createPrecheckDomain({
  path,
  getPlaywright: () => getPlaywright(),
  matchLib,
  requestParams,
  readJson: (file, fallback) => readJson(file, fallback),
  listProfiles: () => listProfiles(),
  mutateProfiles: mutator => mutateProfiles(mutator),
  runtimeDir: p => runtimeDir(p),
  entryKey: p => entryKey(p),
  accountKey: p => accountKey(p),
  sameOrigin: (u, b) => sameOrigin(u, b),
  hasUsableSession: (p, m) => hasUsableSession(p, m),
  hasCapturedTemplate: (p, m) => hasCapturedTemplate(p, m),
  resolveKklxdm: p => resolveKklxdm(p),
  precheckInputKey: (p, m) => precheckInputKey(p, m),
  hasCourseTarget: p => hasCourseTarget(p),
  teachingClassIssue: p => teachingClassIssue(p),
  selectionEntryIssue: p => selectionEntryIssue(p),
  getHold: p => getHold(p),
  checkRestriction: (p, s, d) => checkRestriction(p, s, d),
  runtimeInfo: (p, m) => runtimeInfo(p, m),
  looksLikeLoginPage: (t, u) => looksLikeLoginPage(t, u),
  looksLikeJsonText: v => looksLikeJsonText(v),
  looksLikeAuthenticatedPortal: t => looksLikeAuthenticatedPortal(t),
  classifyUnavailableSelection: (p, m, n) => classifyUnavailableSelection(p, m, n),
  recordPrecheckLoginState: (p, r) => recordPrecheckLoginState(p, r),
  appendProfileHistory: (p, t, s, m) => appendProfileHistory(p, t, s, m),
  precheck: p => precheck(p),
  checkLogin: p => checkLogin(p),
  getBatchPrecheckRunning: () => batchPrecheckRunning,
  setBatchPrecheckRunning: v => { batchPrecheckRunning = v; },
  setBatchPrecheckProgress: v => { batchPrecheckProgress = v; },
  getBatchLoginCheckRunning: () => batchLoginCheckRunning,
  setBatchLoginCheckRunning: v => { batchLoginCheckRunning = v; },
  setBatchLoginCheckProgress: v => { batchLoginCheckProgress = v; },
  setTimeout: (...a) => setTimeout(...a),
  now: () => Date.now()
});

function normalizeTeachingClass(value) { return precheckDomain.normalizeTeachingClass(value); }
function matchesTeachingClass(course, target) { return precheckDomain.matchesTeachingClass(course, target); }
function matchesProfileCourse(course, profile) { return precheckDomain.matchesProfileCourse(course, profile); }
function matchedTeachingClass(course, profile) { return precheckDomain.matchedTeachingClass(course, profile); }
function splitTargetList(value) { return precheckDomain.splitTargetList(value); }
function matchedSecondTeachingClass(course, profile) { return precheckDomain.matchedSecondTeachingClass(course, profile); }
function matchesSecondCourse(course, profile) { return precheckDomain.matchesSecondCourse(course, profile); }
function teachingClassMatchEvidence(course, target) { return precheckDomain.teachingClassMatchEvidence(course, target); }
function precheckMatchResult(profile, hit) { return precheckDomain.precheckMatchResult(profile, hit); }
function precheckDualResult(profile, firstHit, secondHit) { return precheckDomain.precheckDualResult(profile, firstHit, secondHit); }
function precheck(profile) { return precheckDomain.precheck(profile); }
function checkLogin(profile) { return precheckDomain.checkLogin(profile); }
function checkAllLoginProfiles() { return precheckDomain.checkAllLoginProfiles(); }
function precheckAllProfiles() { return precheckDomain.precheckAllProfiles(); }
function setAllDryRun(enabled) { return precheckDomain.setAllDryRun(enabled); }

const inspectorDomain = serverInspector.createInspectorDomain({
  isClosing: () => closingDashboard,
  isTaskActive: id => running.has(id) || scheduled.has(id),
  fs, path, URL,
  getPlaywright: () => getPlaywright(),
  localBrowserLaunchOptions: () => localBrowserLaunchOptions(),
  ROUTE_DISCOVERY_TIMEOUT_MS,
  requestParams, protection, verification, sliderLib, inspectorSlider,
  inspectors, openingInspectors, inspectorEpochs,
  readJson: (file, fallback) => readJson(file, fallback),
  writeJson: (file, value) => writeJson(file, value),
  replaceFileSync: (tmp, dst) => replaceFileSync(tmp, dst),
  tempStatePath: (sf, tag) => tempStatePath(sf, tag),
  listProfiles: () => listProfiles(),
  mutateProfiles: mutator => mutateProfiles(mutator),
  runtimeDir: p => runtimeDir(p),
  selectionPageUrl: e => selectionPageUrl(e),
  entryKey: p => entryKey(p),
  siteOrigin: p => siteOrigin(p),
  normUser: v => normUser(v),
  accountKey: p => accountKey(p),
  accountHash: (p, m) => accountHash(p, m),
  writeSessionMeta: (p, pending) => profileDomain.writeSessionMeta(p, pending),
  hasUsableSession: (p, m) => hasUsableSession(p, m),
  hasUsableCredentials: p => hasUsableCredentials(p),
  hasCapturedTemplate: (p, m) => hasCapturedTemplate(p, m),
  setSelectionEntry: (p, e) => setSelectionEntry(p, e),
  sameOrigin: (u, b) => sameOrigin(u, b),
  looksLikeLoginPage: (t, u) => looksLikeLoginPage(t, u),
  getHold: p => getHold(p),
  holdLabel: h => holdLabel(h),
  pauseRestricted: (p, k, s) => pauseRestricted(p, k, s),
  closeInspection: (id, opts) => closeInspection(id, opts),
  setTimeout: (...a) => setTimeout(...a),
  clearTimeout: (...a) => clearTimeout(...a),
  clearInterval: (...a) => clearInterval(...a),
  sliderLog: (id, msg, level) => logSliderEvent(id, msg && level === 'warn' ? '⚠ ' + msg : msg),
  now: () => Date.now()
});

function closeInspection(id, options) { return inspectorDomain.closeInspection(id, options); }
function updateTemplateCapture(profileIdVal, value) { return inspectorDomain.updateTemplateCapture(profileIdVal, value); }
function pageHasLoginForm(page) { return inspectorDomain.pageHasLoginForm(page); }
function persistAuthenticatedInspectorSession(entry, profile, context, stateFile, selectionAvailable) {
  return inspectorDomain.persistAuthenticatedInspectorSession(entry, profile, context, stateFile, selectionAvailable);
}
function attemptAutomaticQuery(entry, profile, page) { return inspectorDomain.attemptAutomaticQuery(entry, profile, page); }
function emptyLoginFill() { return inspectorDomain.emptyLoginFill(); }
function fillSavedLogin(page, profile, options) { return inspectorDomain.fillSavedLogin(page, profile, options); }
function beginSavedLoginFill(entry, page, profile, options) { return inspectorDomain.beginSavedLoginFill(entry, page, profile, options); }
function friendlyPageOpenWarning(error) { return inspectorDomain.friendlyPageOpenWarning(error); }
function navigateWithSavedLogin(entry, profile, targetUrl) { return inspectorDomain.navigateWithSavedLogin(entry, profile, targetUrl); }
function loginFillResult(loginFill) { return inspectorDomain.loginFillResult(loginFill); }
function prepareCapturedTemplates(profile, templates, query, overwriteCtx) {
  return inspectorDomain.prepareCapturedTemplates(profile, templates, query, overwriteCtx);
}
function watchInspection(entry, profile, page) { return inspectorDomain.watchInspection(entry, profile, page); }
function observeInspection(entry, profile, response) { return inspectorDomain.observeInspection(entry, profile, response); }
function otherVerificationVisible(page) { return inspectorDomain.otherVerificationVisible(page); }
function clickInspectionQuery(page) { return inspectorDomain.clickInspectionQuery(page); }
function inspectionSliderPresent(page) { return inspectorDomain.inspectionSliderPresent(page); }
function scheduleInspectionAutopilot(entry, profile, page) { return inspectorDomain.scheduleInspectionAutopilot(entry, profile, page); }
function installInspectionSliderWatch(entry, profile) { return inspectorDomain.installInspectionSliderWatch(entry, profile); }
function openSelectionPageInternal(profile) { return inspectorDomain.openSelectionPageInternal(profile); }
function openSelectionPage(profile) { return inspectorDomain.openSelectionPage(profile); }
function discoverSelectionRoute(profile) { return inspectorDomain.discoverSelectionRoute(profile); }

/* ---------------------------- 保护状态与运行态汇总 ---------------------------- */
// 限制仅从结构化响应事件产生。保护状态独立于档案设置，重启后仍阻止自动启动。
const protectionFile = path.join(PROFILES, 'protection.json');
const safetyState = {
  protection: null,
  protectionWriteFailure: null,
  schedule: null
};
const validProtectionKinds = new Set(Object.keys(protection.reasons || {}));
function loadProtectionStrict(file) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err && err.code === 'ENOENT') return { status: 'missing', items: [], issue: null };
    return {
      status: 'io_error',
      items: [],
      issue: {
        status: 'io_error',
        message: '无法读取保护状态文件 protection.json，已全局暂停自动与手动启动以防失去保护。',
        error: String(err && err.code || err && err.message || 'IO_ERROR'),
        detectedAt: new Date().toISOString(),
        validCount: 0,
        invalidCount: 0
      }
    };
  }
  if (!raw.trim()) {
    return {
      status: 'corrupted',
      items: [],
      issue: {
        status: 'corrupted',
        message: '保护状态文件 protection.json 为空或被截断，已保留原文件未覆盖，并全局暂停启动。',
        detectedAt: new Date().toISOString(),
        validCount: 0,
        invalidCount: 1
      }
    };
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {
      status: 'corrupted',
      items: [],
      issue: {
        status: 'corrupted',
        message: '保护状态文件 protection.json JSON 格式损坏，已保留原文件未覆盖，并全局暂停启动。',
        detectedAt: new Date().toISOString(),
        validCount: 0,
        invalidCount: 1
      }
    };
  }
  if (!Array.isArray(parsed)) {
    return {
      status: 'corrupted',
      items: [],
      issue: {
        status: 'corrupted',
        message: '保护状态文件 protection.json 结构异常（不是数组），已保留原文件未覆盖，并全局暂停启动。',
        detectedAt: new Date().toISOString(),
        validCount: 0,
        invalidCount: 1
      }
    };
  }
  const items = [];
  let invalidCount = 0;
  for (const h of parsed) {
    if (h && typeof h === 'object' && !Array.isArray(h) &&
        typeof h.id === 'string' && h.id.trim() &&
        typeof h.origin === 'string' && h.origin.trim() &&
        validProtectionKinds.has(h.kind) &&
        Number.isFinite(h.at) && h.at > 0 &&
        (h.batch === undefined || typeof h.batch === 'boolean')) {
      items.push(h);
    } else {
      invalidCount++;
    }
  }
  if (invalidCount > 0) {
    return {
      status: 'corrupted',
      items,
      issue: {
        status: 'corrupted',
        message: `保护状态文件 protection.json 含 ${invalidCount} 条异常记录，已保留可读记录与原文件未覆盖，并全局暂停启动。`,
        detectedAt: new Date().toISOString(),
        validCount: items.length,
        invalidCount
      }
    };
  }
  return { status: 'ok', items, issue: null };
}
const initialProtection = loadProtectionStrict(protectionFile);
if (initialProtection.issue) {
  safetyState.protection = initialProtection.issue;
  console.error('[安全保护] ' + initialProtection.issue.message);
}
const holds = new Map(initialProtection.items.map(h => [h.id, h]));
const recentRestrictions = new Map();
const restrictionWindow = 30000;
function isGlobalSafetyBlocked() {
  return Boolean(safetyState.protection || safetyState.protectionWriteFailure);
}
const ledgerSafetyCache = new Map();
const LEDGER_STAT_TTL_MS = 2000;
function invalidateLedgerSafetyCache(profileIdOrFile) {
  cachedSafetySnapshot = null;
  cachedSafetyAt = 0;
  if (!profileIdOrFile) { ledgerSafetyCache.clear(); return; }
  const needle = String(profileIdOrFile);
  for (const k of ledgerSafetyCache.keys()) {
    if (k.includes(needle)) ledgerSafetyCache.delete(k);
  }
}
function inspectProfileLedgerSafety(profile, opts) {
  if (!profile) return { ok: true, status: 'missing', pendingDrops: 0, corruptedCount: 0, unattributedPending: 0, otherPending: 0, error: '' };
  try {
    const lf = path.join(runtimeDir(profile), ledgerLib.DEFAULT_LEDGER_FILE);
    const filter = ledgerFilterFor(profile);
    const legSig = Array.isArray(filter.legacyAccountHashes) ? filter.legacyAccountHashes.join(',') : (filter.legacyAccountHash || '');
    const cacheKey = [normalizeCachePath(lf), filter.accountHash, legSig, filter.origin || '', filter.originChanged ? 1 : 0, filter.accountSwitched ? 1 : 0].join('|');
    const nowMs = Date.now();
    const useTtl = Boolean(opts && opts.useTtl);
    const cached = ledgerSafetyCache.get(cacheKey);
    let statKey = '';
    if (typeof fs.statSync === 'function') {
      let st = null;
      try {
        st = fs.statSync(lf, { throwIfNoEntry: false });
        if (st && typeof st.isDirectory === 'function' && st.isDirectory()) {
          return { ok: false, status: 'io_error', pendingDrops: 0, corruptedCount: 0, unattributedPending: 0, otherPending: 0, error: '提交台账路径异常（为目录），已暂停该账号并保留原状', corruptedLines: [] };
        }
      } catch (statErr) {
        if (!statErr || statErr.code !== 'ENOENT') {
          return { ok: false, status: 'io_error', pendingDrops: 0, corruptedCount: 0, unattributedPending: 0, otherPending: 0, error: '提交台账状态检查失败（' + (statErr && statErr.code || 'IO_ERROR') + '），已暂停该账号并保留原文件', corruptedLines: [] };
        }
      }
      statKey = st ? `${st.mtimeMs}:${st.ctimeMs}:${st.size}:${st.ino || 0}` : 'missing';
      if (useTtl && cached && cached.key === statKey && cached.value && cached.value.status !== 'io_error' && (nowMs - cached.checkedAt) < LEDGER_STAT_TTL_MS) {
        return cached.value;
      }
    }
    let value;
    if (statKey === 'missing') {
      value = { ok: true, status: 'missing', pendingDrops: 0, corruptedCount: 0, unattributedPending: 0, otherPending: 0, error: '', corruptedLines: [] };
    } else {
      const info = ledgerLib.createLedger({ fs, filePath: lf }).inspect(filter);
      if (statKey && statKey !== 'missing' && info.status === 'missing') {
        let reSt = null;
        try { reSt = fs.statSync(lf, { throwIfNoEntry: false }); }
        catch (reErr) { if (!reErr || reErr.code !== 'ENOENT') return { ok: false, status: 'io_error', pendingDrops: 0, corruptedCount: 0, unattributedPending: 0, otherPending: 0, error: '提交台账状态复检失败，已暂停该账号', corruptedLines: [] }; }
        if (reSt) return { ok: false, status: 'io_error', pendingDrops: 0, corruptedCount: 0, unattributedPending: 0, otherPending: 0, error: '提交台账读取竞态异常，已暂停该账号并保留原文件', corruptedLines: [] };
        return { ok: true, status: 'missing', pendingDrops: 0, corruptedCount: 0, unattributedPending: 0, otherPending: 0, error: '', corruptedLines: [] };
      }
      const p = info.pending || {};
      const pendingDrops = Array.isArray(p.pendingDrops) ? p.pendingDrops.length : 0;
      const unattributedPending = Array.isArray(p.unattributedPending) ? p.unattributedPending.length : 0;
      const otherPending = Array.isArray(p.otherPending) ? p.otherPending.length : 0;
      const blocked = !info.ok || pendingDrops > 0 || unattributedPending > 0 || otherPending > 0;
      let reason = '';
      if (info.status === 'corrupted') reason = `提交台账损坏（${info.corruptedLines.length} 行异常），已暂停该账号并保留原文件`;
      else if (info.status === 'io_error') reason = info.error || '提交台账读取失败，已暂停该账号';
      else if (pendingDrops > 0) reason = `存在 ${pendingDrops} 条结果未知的退课记录，已暂停该账号`;
      else if (unattributedPending > 0) reason = `存在 ${unattributedPending} 条无账号标识的待核实记录（归属待核实），已暂停该账号`;
      else if (otherPending > 0) reason = `当前目录存在 ${otherPending} 条其他或未验证归属身份的待核实记录，已暂停该账号`;
      value = { ok: !blocked, status: info.status, pendingDrops, unattributedPending, otherPending, corruptedCount: info.corruptedLines ? info.corruptedLines.length : 0, error: reason, corruptedLines: info.corruptedLines || [] };
    }
    if (value.status !== 'io_error') {
      if (ledgerSafetyCache.size >= JSON_FILE_CACHE_MAX) {
        const firstKey = ledgerSafetyCache.keys().next().value;
        if (firstKey !== undefined) ledgerSafetyCache.delete(firstKey);
      }
      ledgerSafetyCache.set(cacheKey, { key: statKey, value, checkedAt: nowMs });
    }
    return value;
  } catch (err) {
    return { ok: false, status: 'io_error', pendingDrops: 0, corruptedCount: 0, unattributedPending: 0, otherPending: 0, error: '无法检查提交台账状态，已暂停该账号', corruptedLines: [] };
  }
}
let cachedSafetySnapshot = null;
let cachedSafetyAt = 0;
function invalidateSafetySnapshotCache() {
  cachedSafetySnapshot = null;
  cachedSafetyAt = 0;
}
function buildSafetySnapshot(profilesOverride, opts) {
  const useTtl = Boolean(opts && opts.useTtl);
  const nowMs = Date.now();
  if (useTtl && cachedSafetySnapshot && (nowMs - cachedSafetyAt) < LEDGER_STAT_TTL_MS &&
      cachedSafetySnapshot.blockedGlobal === isGlobalSafetyBlocked() &&
      cachedSafetySnapshot.protection === safetyState.protection &&
      cachedSafetySnapshot.protectionWriteFailure === safetyState.protectionWriteFailure &&
      cachedSafetySnapshot.schedule === safetyState.schedule) {
    return cachedSafetySnapshot;
  }
  const ledgerIssues = [];
  let profs = Array.isArray(profilesOverride) ? profilesOverride : [];
  if (!Array.isArray(profilesOverride)) {
    try { profs = listProfiles(); }
    catch (err) {
      ledgerIssues.push({ id: '__profiles__', name: 'profiles.json', status: 'io_error', pendingDrops: 0, corruptedCount: 1, message: '无法读取档案数据：' + (err && err.message || err) });
    }
  }
  for (const p of profs) {
    const info = inspectProfileLedgerSafety(p, opts);
    if (!info.ok) {
      ledgerIssues.push({
        id: p.id,
        name: p.name || p.id,
        status: info.status,
        pendingDrops: info.pendingDrops,
        corruptedCount: info.corruptedCount,
        message: info.error
      });
    }
  }
  const snap = {
    blockedGlobal: isGlobalSafetyBlocked(),
    protection: safetyState.protection,
    protectionWriteFailure: safetyState.protectionWriteFailure,
    schedule: safetyState.schedule,
    ledgerIssues,
    guidance: isGlobalSafetyBlocked() || safetyState.schedule || ledgerIssues.length
      ? '请先保留现有文件并人工核对学校已选课表及异常原因，再使用恢复按钮备份原件并清除告警。程序不会静默解锁或覆盖损坏文件。'
      : ''
  };
  if (useTtl) {
    cachedSafetySnapshot = snap;
    cachedSafetyAt = nowMs;
  }
  return snap;
}
function backupCorruptedFile(file, tag = 'corrupt') {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupPath = `${file}.${tag}-${stamp}-${crypto.randomBytes(2).toString('hex')}.bak`;
  try {
    fs.copyFileSync(file, backupPath);
    return backupPath;
  } catch (err) {
    if (err && err.code === 'ENOENT') return '';
    throw Object.assign(new Error('备份原文件失败（' + (err && err.code || 'IO_ERROR') + '），已中止覆盖以保留原件'), { statusCode: 500 });
  }
}
function persistProtectionSnapshot() {
  if (safetyState.protection) {
    const err = new Error('保护状态文件已损坏，未覆盖原件；请先人工核实并恢复。');
    safetyState.protectionWriteFailure = {
      at: new Date().toISOString(),
      message: '保护状态当前仅在内存中生效：' + err.message,
      error: err.message
    };
    throw err;
  }
  try {
    writeJson(protectionFile, [...holds.values()]);
    safetyState.protectionWriteFailure = null;
  } catch (e) {
    const msg = String(e && e.message || e);
    safetyState.protectionWriteFailure = {
      at: new Date().toISOString(),
      message: '保护状态写入失败，当前已全局暂停新启动；请检查磁盘权限与空间后重试。',
      error: msg
    };
    console.error('保护状态仅在本次运行有效，保存失败', msg);
    throw e;
  }
}
function getHold(profile) {
  const hold = holds.get(profile.id);
  return hold && hold.origin === siteOrigin(profile) ? hold : null;
}
function holdLabel(hold) {
  return '保护暂停 · ' + protection.reasons[hold.kind] + (hold.batch && hold.kind !== 'batch' ? '（整批暂停）' : '');
}
const isAccountOnlyHold = kind => kind === 'review' || kind === 'swap';
function pauseRestricted(profile, kind, sourceChild) {
  if (!Object.hasOwn(protection.reasons, kind) || kind === 'batch') return;
  const origin = siteOrigin(profile);
  if (!origin) return;
  const now = Date.now();
  for (const [id, event] of recentRestrictions) {
    if (now - event.at > restrictionWindow) recentRestrictions.delete(id);
  }
  const accountOnly = isAccountOnlyHold(kind);
  if (!accountOnly) recentRestrictions.set(profile.id, { origin, at: now });
  const sameSite = [...recentRestrictions].filter(([, event]) => event.origin === origin);
  const batch = !accountOnly && sameSite.length >= 2;
  const affected = new Set([profile.id]);
  if (batch) {
    for (const [id] of sameSite) if (holds.get(id)?.origin === origin) affected.add(id);
    for (const [id, child] of running) if (child.runner.origin === origin) affected.add(id);
    for (const [id, job] of scheduled) if (job.origin === origin) affected.add(id);
  }
  for (const id of affected) {
    const previous = holds.get(id);
    const type = id === profile.id ? kind : previous?.origin === origin ? previous.kind : 'batch';
    const hold = { id, origin, at: now, kind: type, batch };
    holds.set(id, hold);
    const child = running.get(id);
    const job = scheduled.get(id);
    const phase = holdLabel(hold);
    if (job) {
      clearTimeout(job.timer);
      scheduled.delete(id);
      job.report(phase);
    }
    if (child) {
      child.runner.phase = phase;
      child.report(phase);
      if (child !== sourceChild && !child.stopping) stopChild(child).catch(e => console.error('保护停止失败', e.message));
    }
  }
  try { persistProtectionSnapshot(); }
  catch {}
}
function clearProtection(profile, at) {
  const hold = getHold(profile);
  if (!hold || hold.at !== at) throw new Error('保护状态已变化，请刷新后重试。');
  if (running.has(profile.id) || scheduled.has(profile.id)) throw new Error('正在释放账号资源，请稍后重试。');
  if (safetyState.protection) throw new Error('保护状态文件已损坏，请先人工核实并恢复 protection.json 后再解除单个保护。');
  const nextHolds = [...holds.values()].filter(item => item.id !== profile.id);
  try {
    writeJson(protectionFile, nextHolds);
    safetyState.protectionWriteFailure = null;
  } catch (e) {
    safetyState.protectionWriteFailure = {
      at: new Date().toISOString(),
      message: '保护状态写入失败，未解除保护；请检查磁盘权限与空间后重试。',
      error: String(e && e.message || e)
    };
    throw e;
  }
  holds.delete(profile.id);
  const runner = runnerStates.get(profile.id);
  if (runner) runner.phase = '保护已解除，未启动';
}
function checkRestriction(profile, status, data) {
  if (!getHold(profile)) {
    const kind = protection.classify(status, data);
    if (kind === 'verification') return { status: '需要人工验证', message: '请在教务页面完成人工验证，再查询一次。' };
    if (kind && kind !== 'session') pauseRestricted(profile, kind);
    if (kind === 'session') return { status: '需要登录', message: '登录会话已失效，请重新登录。' };
  }
  const hold = getHold(profile);
  return hold ? { status: '保护暂停', message: holdLabel(hold) } : null;
}
function runtimeInfo(profile, memo) {
  const m = isMemoObj(memo) ? memo : null;
  const id = profile.id;
  const runner = runnerStates.get(id);
  const queued = scheduled.get(id);
  const current = runner && runner.key === precheckInputKey(profile, m);
  const active = running.has(id);
  const hold = getHold(profile);
  const runnerVerifying = !!(active && runner?.verifying);
  const inspectorVerifying = !!(inspectors.get(id)?.verifying);
  const verifying = !hold && (runnerVerifying || inspectorVerifying);
  // 只有“检查窗口自己在自动过滑块”时才显示自动处理文案；运行引擎等待人工验证时不能被贴上自动文案。
  const sliderAuto = !hold && inspectorVerifying && !runnerVerifying && !!inspectors.get(id)?.sliderAutoActive;
  return {
    id, running: active, scheduled: !!queued,
    sessionCheck: autoSchedule.enabled && !active && sessionChecks.get(id)?.entry === entryKey(profile)
      ? { status: sessionChecks.get(id).status, time: sessionChecks.get(id).time } : null,
    protectedAt: hold ? hold.at : null,
    verifying,
    verifyingAuto: sliderAuto,
    configHash: getCachedRuntimeConfigHash(profile, m),
    phase: hold ? holdLabel(hold) : verifying ? (sliderAuto ? '正在自动处理滑块验证…' : '等待人工验证 · 完成后如未恢复请点查询') : active && !current ? '正在运行旧目标' : queued ? '等待启动' : current ? runner.phase : '未运行',
    effectiveDryRun: queued ? queued.dryRun : (active && runner ? runner.dryRun : undefined),
    selectionStatus: current && runner.selection || (active && current && runner.phase === '轮询中' ? '查询中' : '未确认'),
    lastUpdatedAt: runner && runner.lastUpdatedAt || null,
    lastLatencyMs: runner && runner.lastLatencyMs !== undefined ? runner.lastLatencyMs : null,
    lastError: runner && runner.lastError || '',
    pendingCount: runner && Number(runner.pendingCount || 0) || 0,
    stopFailed: Boolean(runner && runner.stopFailed),
    targetSummary: [String(profile.jxb || ''), String(profile.jxb2 || '')].filter(Boolean).join(' / ')
  };
}

/* ---------------------------- HTTP 工具与托管日志 ---------------------------- */
function send(res, code, data) {
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer'
  });
  res.end(JSON.stringify(data));
}
function body(req) {
  return new Promise((resolve, reject) => {
    const MAX_BODY_BYTES = 1024 * 1024;
    const chunks = [];
    let size = 0;
    let settled = false;
    const finish = (fn, value) => { if (settled) return; settled = true; fn(value); };
    req.on('data', chunk => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
      size += buf.length;
      if (size > MAX_BODY_BYTES) {
        const error = new Error('请求体过大。');
        error.statusCode = 413;
        finish(reject, error);
        try { req.resume(); } catch {}
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => {
      if (settled) return;
      try {
        const raw = chunks.length ? Buffer.concat(chunks).toString('utf8') : '';
        const parsed = raw ? JSON.parse(raw) : {};
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          const error = new Error('请求体必须为 JSON 对象。');
          error.statusCode = 400;
          return finish(reject, error);
        }
        finish(resolve, parsed);
      } catch (error) {
        error.statusCode = 400;
        finish(reject, error);
      }
    });
    req.on('aborted', () => finish(reject, new Error('请求已中止。')));
    req.on('error', error => finish(reject, error));
  });
}
const LOG_TAIL_READ_BYTES = 64 * 1024;
// 控制台为单写入者（worker 经 IPC 发回主进程）；每 32 次追加校准一次真实磁盘大小防外部追加绕过上限。
const logFileSizes = new Map();
let logAppendSeq = 0;
function logs(id) {
  const file = path.join(runtimeDir(id), 'grab.log');
  try {
    if (typeof fs.openSync === 'function' && typeof fs.fstatSync === 'function' && typeof fs.readSync === 'function') {
      const fd = fs.openSync(file, 'r');
      try {
        const size = fs.fstatSync(fd).size;
        if (size <= 0) return '';
        const readLen = Math.min(size, LOG_TAIL_READ_BYTES);
        const startPos = size - readLen;
        const buf = Buffer.allocUnsafe(readLen);
        let offset = 0;
        while (offset < readLen) {
          const n = fs.readSync(fd, buf, offset, readLen - offset, startPos + offset);
          if (n <= 0) break;
          offset += n;
        }
        let begin = 0;
        if (startPos > 0) {
          while (begin < offset && (buf[begin] & 0xc0) === 0x80) begin++;
        }
        return buf.subarray(begin, offset).toString('utf8').slice(-18000);
      } finally {
        fs.closeSync(fd);
      }
    }
    return fs.readFileSync(file, 'utf8').slice(-18000);
  } catch { return ''; }
}
function utf8Tail(text, maxBytes) {
  const buffer = Buffer.from(String(text || ''), 'utf8');
  if (buffer.length <= maxBytes) return buffer.toString('utf8');
  let start = Math.max(0, buffer.length - maxBytes);
  while (start < buffer.length && (buffer[start] & 0xc0) === 0x80) start++;
  return buffer.subarray(start).toString('utf8');
}
function appendManagedLog(file, chunk) {
  const text = String(chunk).replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '');
  const chunkBytes = Buffer.byteLength(text, 'utf8');
  try {
    let previousSize = ((++logAppendSeq & 31) === 0) ? undefined : logFileSizes.get(file);
    if (previousSize === undefined) {
      previousSize = fs.existsSync(file) ? fs.statSync(file).size : 0;
    }
    if (previousSize + chunkBytes <= MAX_MANAGED_LOG_BYTES) {
      fs.appendFileSync(file, text, 'utf8');
      logFileSizes.set(file, previousSize + chunkBytes);
      return;
    }
    const diskSize = fs.existsSync(file) ? fs.statSync(file).size : 0;
    if (diskSize + chunkBytes <= MAX_MANAGED_LOG_BYTES) {
      fs.appendFileSync(file, text, 'utf8');
      logFileSizes.set(file, diskSize + chunkBytes);
      return;
    }
    const marker = '[日志已自动保留最近内容，避免持续运行占用磁盘空间]\n';
    const tail = diskSize > 0 ? utf8Tail(fs.readFileSync(file, 'utf8'), Math.floor(MAX_MANAGED_LOG_BYTES / 2)) : '';
    const next = marker + tail + utf8Tail(text, Math.floor(MAX_MANAGED_LOG_BYTES / 2));
    const finalText = utf8Tail(next, MAX_MANAGED_LOG_BYTES);
    fs.writeFileSync(file, finalText, 'utf8');
    logFileSizes.set(file, Buffer.byteLength(finalText, 'utf8'));
  } catch {
    logFileSizes.delete(file);
  }
}
function logSliderEvent(id, message) {
  try {
    const d = new Date();
    const pad = n => String(n).padStart(2, '0');
    const stamp = d.getFullYear() + '/' + pad(d.getMonth() + 1) + '/' + pad(d.getDate()) + ' ' +
      pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
    appendManagedLog(path.join(runtimeDir(id), 'grab.log'), '[' + stamp + '] [滑块] ' + String(message || '') + '\n');
  } catch {}
}

/* ---------------------------- 执行计划与进程生命周期 ---------------------------- */
function teachingClassIssue(profile) {
  const value = String(profile.jxb || '');
  if (!value.trim()) return '请填写教学班 ID 后再启动。';
  if (/\s/.test(value)) return '教学班 ID 中包含空格，请删除空格后再启动。';
  const second = String(profile.jxb2 || '');
  if (/\s/.test(second)) return '第二门教学班 ID 中包含空格，请删除空格后再启动。';
  return '';
}
function selectionEntryIssue(profile) {
  if (!profile.base || !profile.indexPath || !profile.gnmkdm) return '请先粘贴完整选课页网址，并点击“解析并应用网址”。';
  return '';
}
function hasCourseTarget(profile) {
  return !teachingClassIssue(profile);
}
function startAllProfiles(dryRun, gapSec) { return startBatch(dryRun, gapSec, false); }
function startReadyProfiles(dryRun, gapSec) { return startBatch(dryRun, gapSec, true); }
function cancelQueued(id) {
  const job = scheduled.get(id);
  if (!job) return;
  clearTimeout(job.timer);
  scheduled.delete(id);
  job.report('已取消');
}
function eligible(profile, readyOnly, memo) {
  const m = isMemoObj(memo) ? memo : null;
  return profile && !isGlobalSafetyBlocked() && !getHold(profile) && !inspectors.get(profile.id)?.verifying &&
    !running.get(profile.id)?.runner.verifying && hasCourseTarget(profile) && !hasStaleRuntime(profile, m) &&
    !selectionEntryIssue(profile) && inspectProfileLedgerSafety(profile).ok &&
    (!readyOnly || isProfileReady(profile, m));
}
function eligibilityCheck(profile, readyOnly, memo) {
  if (!profile) return { ok: false, reason: '档案不存在', configKey: '' };
  const m = isMemoObj(memo) ? memo : {};
  const key = precheckInputKey(profile, m);
  if (isGlobalSafetyBlocked()) {
    return { ok: false, reason: (safetyState.protection && safetyState.protection.message) || (safetyState.protectionWriteFailure && safetyState.protectionWriteFailure.message) || '安全保护文件异常，已全局暂停', configKey: key };
  }
  const hold = getHold(profile);
  if (hold) return { ok: false, reason: holdLabel(hold), configKey: key };
  const ledgerSafety = inspectProfileLedgerSafety(profile);
  if (!ledgerSafety.ok) return { ok: false, reason: ledgerSafety.error, configKey: key };
  if (inspectors.get(profile.id)?.verifying || running.get(profile.id)?.runner.verifying) {
    return { ok: false, reason: '等待人工验证', configKey: key };
  }
  const tcIssue = teachingClassIssue(profile);
  if (tcIssue) return { ok: false, reason: tcIssue, configKey: key };
  const entryIssue = selectionEntryIssue(profile);
  if (entryIssue) return { ok: false, reason: entryIssue, configKey: key };
  if (hasStaleRuntime(profile, m)) return { ok: false, reason: '站点或账号已变更，请重新登录并采集查询模板', configKey: key };
  if (readyOnly && !isProfileReady(profile, m)) return { ok: false, reason: readinessLabel(profile, m), configKey: key };
  return { ok: true, reason: '', configKey: key };
}
function buildPlanForRequest(options = {}) {
  const trigger = options.trigger === 'schedule' ? 'schedule' : (options.trigger === 'single' ? 'single' : 'batch');
  const scope = options.scope === 'ready' ? 'ready' : 'all';
  const all = listProfiles();
  const subset = options.profileId ? all.filter(p => p.id === options.profileId) :
    (Array.isArray(options.profileIds) ? all.filter(p => options.profileIds.includes(p.id)) : all);
  const globalDryRun = trigger === 'schedule' ? Boolean(options.dryRun) : (options.dryRun !== false);
  const memoMap = new WeakMap();
  const memoFor = p => {
    let m = memoMap.get(p);
    if (!m) { m = {}; memoMap.set(p, m); }
    return m;
  };
  return executionPlan.buildExecutionPlan({
    profiles: subset,
    trigger,
    scope,
    globalDryRun,
    gapSec: options.gapSec,
    earliestSubmitAt: options.earliestSubmitAt || null,
    stopAt: options.stopAt || null,
    evaluateEligibility: (profile, readyOnly) => eligibilityCheck(profile, readyOnly, memoFor(profile)),
    getRuntime: profile => runtimeInfo(profile, memoFor(profile)),
    getPrecheckStatus: profile => isPrecheckCurrent(profile, memoFor(profile)) ? profile.precheck.status : '待校验',
    getLoginAccount: profile => hasUsableCredentials(profile) ? maskAccount(profile.loginUsername) : '',
    getReadiness: profile => readinessLabel(profile, memoFor(profile))
  });
}
async function startBatch(dryRun, gapSec, readyOnly, onStatus, options = {}) {
  if (closingDashboard) throw new Error('控制台正在关闭，请稍后重试。');
  if (isGlobalSafetyBlocked()) {
    const err = new Error((safetyState.protection && safetyState.protection.message) || (safetyState.protectionWriteFailure && safetyState.protectionWriteFailure.message) || '保护状态异常，已全局阻止启动，请先人工核实恢复。');
    err.statusCode = 423;
    throw err;
  }
  const filterIds = options && Array.isArray(options.profileIds) ? new Set(options.profileIds.map(String).filter(Boolean)) : null;
  const runtimeWindow = options && options.runtimeWindow && typeof options.runtimeWindow === 'object' ? options.runtimeWindow : null;
  const timed = typeof onStatus === 'function';
  if (!timed && (!options || typeof options.expectedPlanHash !== 'string' || !options.expectedPlanHash.trim())) {
    const err = new Error('缺少执行计划校验码，请通过任务预演核对后再启动。');
    err.statusCode = 409;
    throw err;
  }
  const gapMs = Math.round(Math.max(0.5, Math.min(60, Number(gapSec) || 2)) * 1000);
  const result = { started: 0, alreadyRunning: 0, skipped: 0, notReady: 0, failed: 0, gapSec: gapMs / 1000, affectedIds: [] };
  let immediateJob = null;
  let immediateIndex = -1;
  await withProfilesLock(async () => {
    const ordered = listProfiles()
      .filter(p => !filterIds || filterIds.has(p.id))
      .sort((a, b) => Number(a.startOrder || 0) - Number(b.startOrder || 0));
    if (options && options.expectedPlanHash) {
      const currentPlan = buildPlanForRequest({
        trigger: timed ? 'schedule' : 'batch',
        scope: readyOnly ? 'ready' : 'all',
        dryRun,
        gapSec,
        profileIds: filterIds ? [...filterIds] : undefined,
        earliestSubmitAt: runtimeWindow && runtimeWindow.earliestSubmitAt || null,
        stopAt: runtimeWindow && runtimeWindow.stopAt || null
      });
      if (currentPlan.planHash !== options.expectedPlanHash) {
        const err = new Error('执行计划已变化（账号、站点、班号、模式或授权发生修改），请重新预演确认。');
        err.statusCode = 409;
        throw err;
      }
    }
    let position = 0;
    for (const [index, profile] of ordered.entries()) {
      const id = profile.id;
      const memo = {};
      const report = status => { if (timed) onStatus(index, status); };
      try {
        if (!eligible(profile, readyOnly, memo)) {
          result[readyOnly ? 'notReady' : 'skipped']++;
          if (timed) report('跳过 · ' + (eligibilityCheck(profile, readyOnly, memo).reason || '配置无效'));
          continue;
        }
        const effectiveDryRun = timed ? Boolean(dryRun) : (dryRun !== false ? true : Boolean(profile.dryRun));
        const child = running.get(id);
        const queued = scheduled.get(id);
        if (timed && !effectiveDryRun && queued && queued.dryRun) cancelQueued(id);
        if (scheduled.has(id) || (child && !(timed && !effectiveDryRun && child.runner.dryRun))) {
          result.alreadyRunning++;
          if (child) {
            const mode = child.runner.dryRun ? '干跑' : '实跑';
            if (timed) child.report = status => report('原' + mode + ' · ' + status);
            report('原' + mode + ' · ' + child.runner.phase);
          } else {
            report(queued.dryRun ? '已有干跑排队' : '已有实跑排队');
            if (timed) queued.report = status => report('原' + (queued.dryRun ? '干跑' : '实跑') + ' · ' + status);
          }
          continue;
        }
        const job = {
          id, dryRun: effectiveDryRun, batchForceDryRun: !timed && dryRun !== false,
          readyOnly, timed, report, origin: siteOrigin(profile), key: precheckInputKey(profile, memo),
          runtimeWindow
        };
        const delay = position++ * gapMs;
        scheduled.set(id, job);
        report('等待启动');
        if (delay) job.timer = setTimeout(() => launchJob(job), delay);
        else {
          immediateJob = job;
          immediateIndex = result.affectedIds.length;
        }
        result.started++;
        result.affectedIds.push(id);
      } catch (error) {
        result.failed++;
        report('启动失败');
        console.error('档案启动失败:', error.message);
      }
    }
  });
  if (immediateJob) {
    const ok = await launchJob(immediateJob);
    if (!ok) {
      result.started = Math.max(0, result.started - 1);
      result.failed++;
      if (immediateIndex >= 0 && result.affectedIds[immediateIndex] === immediateJob.id) {
        result.affectedIds.splice(immediateIndex, 1);
      }
    }
  }
  return result;
}
async function launchJob(job) {
  const { id, readyOnly, timed } = job;
  let { dryRun } = job;
  try {
    return await withProfilesLock(async () => {
      if (scheduled.get(id) !== job) return false;
      const profile = readProfilesStrict().find(item => item.id === id);
      if (!eligible(profile, readyOnly) || precheckInputKey(profile) !== job.key) {
        job.report('未启动，配置已变或未准备');
        return false;
      }
      if (!timed && !job.batchForceDryRun && Boolean(profile.dryRun)) {
        dryRun = true;
      }
      const old = running.get(id);
      if (old && timed && !dryRun && old.runner.dryRun) {
        job.report('正在切换到实跑');
        await stopChild(old);
        if (scheduled.get(id) !== job) return false;
        if (running.has(id)) throw new Error('原干跑尚未停止，未重复启动');
      }
      if (running.has(id)) {
        job.report('已有进程，未重复启动');
        return false;
      }
      if (inspectors.has(id) || openingInspectors.has(id)) {
        await closeInspection(id);
        if (scheduled.get(id) !== job || running.has(id)) return false;
      }
      scheduled.delete(id);
      const launchTarget = job.runtimeWindow ? { ...profile, _runtimeWindow: job.runtimeWindow } : profile;
      start(launchTarget, dryRun, job.report);
      return true;
    });
  } catch (error) {
    job.report('启动失败，请检查日志');
    if (!running.has(id)) {
      runnerStates.set(id, { key: job.key, dryRun, phase: '启动失败，请检查日志' });
    }
    console.error('计划启动失败:', error.message);
    try { appendManagedLog(path.join(runtimeDir(id), 'grab.log'), '\n[控制台] 计划启动失败: ' + error.message + '\n'); } catch {}
    return false;
  } finally {
    if (scheduled.get(id) === job) scheduled.delete(id);
  }
}
function start(profile, dryRunOverride, report = () => {}) {
  if (closingDashboard) throw new Error('控制台正在关闭，未启动任务。');
  if (isGlobalSafetyBlocked()) throw new Error('保护状态文件异常或写入失败，已全局阻止启动，请先人工核实恢复。');
  if (getHold(profile)) throw new Error('该账号处于保护暂停，请先核实原因并解除保护。');
  const ledgerSafety = inspectProfileLedgerSafety(profile);
  if (!ledgerSafety.ok) throw new Error(ledgerSafety.error);
  cancelQueued(profile.id);
  if (running.has(profile.id)) return;
  const dir = writeRuntime(profile, dryRunOverride);
  const logFile = path.join(dir, 'grab.log');
  logFileSizes.delete(logFile);
  const newline = String.fromCharCode(10);
  try {
    if (fs.existsSync(logFile)) {
      const previousLog = path.join(dir, 'grab.prev.log');
      try { fs.renameSync(logFile, previousLog); } catch { try { fs.writeFileSync(logFile, '', 'utf8'); } catch {} }
    }
    const headerLine = '[控制台] 启动（' + (dryRunOverride === undefined ? (profile.dryRun ? '干跑' : '实跑') : (dryRunOverride ? '干跑' : '实跑')) + '）' + newline;
    fs.writeFileSync(logFile, headerLine, 'utf8');
    logFileSizes.set(logFile, Buffer.byteLength(headerLine, 'utf8'));
  } catch {}
  const env = { ...process.env, NODE_PATH: path.join(ROOT, 'node_modules') + (process.env.NODE_PATH ? ';' + process.env.NODE_PATH : ''), DASHBOARD_PARENT_PID: String(process.pid) };
  const child = runnerPool ? runnerPool.start(dir) : spawn(process.execPath, ['grab.js'], {
    cwd: dir, env, windowsHide: false, stdio: ['ignore', 'pipe', 'pipe', 'ipc']
  });
  child.runner = {
    key: precheckInputKey(profile), origin: siteOrigin(profile), phase: '进程启动中', selection: '',
    dryRun: dryRunOverride === undefined ? !!profile.dryRun : dryRunOverride
  };
  child.report = report;
  running.set(profile.id, child);
  runnerStates.set(profile.id, child.runner);
  const append = chunk => appendManagedLog(logFile, chunk);
  child.stdout.on('data', append);
  child.stderr.on('data', append);
  child.on('message', event => {
    if (!event || event.type !== 'runner' || running.get(profile.id) !== child) return;
    if (isAccountOnlyHold(event.restriction) && getHold(profile)) return;
    if (event.restriction) { pauseRestricted(profile, event.restriction, child); return; }
    if (getHold(profile)) return;
    if (Number.isInteger(event.pendingCount) && event.pendingCount >= 0) child.runner.pendingCount = event.pendingCount;
    if (event.selection === '提交待确认') child.runner.selection = event.selection;
    if (child.stopping) return;
    if (typeof event.verifying === 'boolean') child.runner.verifying = event.verifying;
    if (event.phase) child.runner.phase = event.phase;
    if (event.selection) child.runner.selection = event.selection;
    if (event.lastUpdatedAt) child.runner.lastUpdatedAt = event.lastUpdatedAt;
    if (event.lastLatencyMs !== undefined) child.runner.lastLatencyMs = event.lastLatencyMs;
    if (typeof event.lastError === 'string') child.runner.lastError = event.lastError;
    child.report(child.runner.phase);
  });
  const finish = phase => {
    if (running.get(profile.id) !== child) return;
    running.delete(profile.id);
    child.runner.phase = phase;
    child.runner.stopFailed = false;
    child.report(phase);
  };
  child.once('error', e => {
    append(newline + '启动失败: ' + e.message + newline);
    finish('启动失败');
  });
  child.once('exit', (code, signal) => {
    const hold = getHold(profile);
    if (hold) {
      append(newline + '[控制台] ' + holdLabel(hold) + '，请核实后手动解除保护。' + newline);
      finish(holdLabel(hold));
    } else if (code === 0 && child.runner.phase === '已完成') {
      append(newline + '[控制台] 已完成，已释放本账号的运行资源' + newline);
      finish('已完成');
    } else {
      append(newline + '[控制台] 已停止（' + (signal || ('退出码 ' + code)) + '）' + newline);
      finish(child.stopping ? '已停止' : '进程退出，请检查日志');
    }
  });
  child.report(child.runner.phase);
}
function stop(id, timeoutMs) {
  cancelQueued(id);
  const child = running.get(id);
  return child ? stopChild(child, timeoutMs) : Promise.resolve({ stopped: true });
}
function isPidAlive(pid) {
  if (!pid || !Number.isFinite(Number(pid))) return false;
  try { process.kill(Number(pid), 0); return true; }
  catch (err) { return !(err && err.code === 'ESRCH'); }
}
function stopChild(child, timeoutMs = 8000) {
  child.stopping = true;
  if (child.stop) {
    const retryOpts = child.runner && child.runner.stopFailed ? { retry: true, force: true } : undefined;
    return new Promise(resolve => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        if (child.runner) {
          child.runner.stopFailed = true;
          child.runner.phase = '停止未确认，请重试';
        }
        resolve({ stopped: false, error: '停止未确认（等待任务退出超时），请重试。' });
      }, timeoutMs);
      timer.unref && timer.unref();
      Promise.resolve(child.stop(retryOpts)).then(() => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (child.runner) child.runner.stopFailed = false;
        resolve({ stopped: true });
      }).catch(err => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (child.runner) {
          child.runner.stopFailed = true;
          child.runner.phase = '停止未确认，请重试';
        }
        resolve({ stopped: false, error: String(err && err.message || err) });
      });
    });
  }
  return new Promise(resolve => {
    let finished = false;
    const finish = (result) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (child.runner) child.runner.stopFailed = !result.stopped;
      if (!result.stopped && child.runner) child.runner.phase = '停止未确认，请重试';
      resolve(result);
    };
    const timer = setTimeout(() => {
      if (!isPidAlive(child.pid)) finish({ stopped: true });
      else finish({ stopped: false, error: '停止未确认（进程未退出），请重试。' });
    }, timeoutMs);
    timer.unref && timer.unref();
    child.once('exit', () => finish({ stopped: true }));
    execFile('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { timeout: Math.min(4000, timeoutMs) }, () => {
      if (finished) return;
      try { child.kill(); } catch {}
    });
  });
}
let closingDashboard = false;
async function stopAllLocalWork() {
  const ids = [...new Set([...running.keys(), ...scheduled.keys()])];
  const results = await Promise.all(ids.map(id => stop(id)));
  if (results.some(result => result?.stopped === false)) return false;
  const windows = new Set([...inspectors.keys(), ...openingInspectors.keys()]);
  await Promise.all([...windows].map(id => closeInspection(id)));
  return !running.size && !scheduled.size && !inspectors.size && !openingInspectors.size;
}
let gracefulShutdownStarted = false;
function gracefulShutdown() {
  if (gracefulShutdownStarted) return;
  gracefulShutdownStarted = true;
  closingDashboard = true;
  const timeout = setTimeout(() => process.exit(0), 9500);
  timeout.unref();
  stopAllLocalWork().finally(() => { releaseInstanceFiles(); process.exit(0); });
}
process.once('SIGINT', gracefulShutdown);
process.once('SIGTERM', gracefulShutdown);

/* ---------------------------- 定时开抢与安全保活 ---------------------------- */
const SCHEDULE_FILE = path.join(path.dirname(DATA), 'schedule.json');
let autoSchedule = null;
const scheduleDomain = serverSchedule.createScheduleDomain({
  isClosing: () => closingDashboard || Boolean(profileMigrationError),
  isSafetyBlocked: () => isGlobalSafetyBlocked() || Boolean(safetyState.schedule),
  fs, path, URL,
  SCHEDULE_FILE, schedulerLib, protection,
  getPlaywright: () => getPlaywright(),
  getAutoSchedule: () => autoSchedule,
  setAutoSchedule: next => { autoSchedule = next; },
  batchTimers, sessionChecks,
  running, scheduled, inspectors, openingInspectors,
  writeJson: (file, value) => writeJson(file, value),
  listProfiles: () => listProfiles(),
  eligible: (p, readyOnly) => eligible(p, readyOnly),
  hasUsableSession: (p, m) => hasUsableSession(p, m),
  runtimeDir: p => runtimeDir(p),
  siteOrigin: p => siteOrigin(p),
  entryKey: p => entryKey(p),
  accountKey: p => accountKey(p),
  selectionUrl: e => selectionUrl(e),
  sameOrigin: (u, b) => sameOrigin(u, b),
  looksLikeLoginPage: (t, u) => looksLikeLoginPage(t, u),
  looksLikeAuthenticatedPortal: t => looksLikeAuthenticatedPortal(t),
  pauseRestricted: (p, k, s) => pauseRestricted(p, k, s),
  startBatch: (...a) => startBatch(...a),
  autoScheduleFireAt: n => autoScheduleFireAt(n),
  armAutoSchedule: n => armAutoSchedule(n),
  armBatchSchedules: n => armBatchSchedules(n),
  scheduleSessionChecks: () => scheduleSessionChecks(),
  maintainSessions: () => maintainSessions(),
  setTimeout: (...a) => setTimeout(...a),
  clearTimeout: (...a) => clearTimeout(...a),
  setInterval: (...a) => setInterval(...a),
  clearInterval: (...a) => clearInterval(...a),
  console,
  now: () => Date.now()
});

function normalizeAutoSchedule(raw) { return scheduleDomain.normalizeAutoSchedule(raw); }
function saveAutoSchedule() { return scheduleDomain.saveAutoSchedule(); }
function nextAutoScheduleTarget(nowVal) { return scheduleDomain.nextAutoScheduleTarget(nowVal); }
function autoScheduleFireAt(nowVal) { return scheduleDomain.autoScheduleFireAt(nowVal); }
function autoScheduleInfo(nowOverride) { return scheduleDomain.autoScheduleInfo(nowOverride); }
function disableAutoScheduleOnly() { return scheduleDomain.disableAutoScheduleOnly(); }
function clearAllBatchTimers() { return scheduleDomain.clearAllBatchTimers(); }
function canMaintainSession(profile, schedule) { return scheduleDomain.canMaintainSession(profile, schedule); }
function maintainSession(profile, schedule) { return scheduleDomain.maintainSession(profile, schedule); }
function maintainSessions() { return scheduleDomain.maintainSessions(); }
function scheduleSessionChecks() { return scheduleDomain.scheduleSessionChecks(); }
function recordScheduleStatus(run, index, phase) { return scheduleDomain.recordScheduleStatus(run, index, phase); }
function fireAutoSchedule(nowOverride) { return scheduleDomain.fireAutoSchedule(nowOverride); }
function fireBatchSchedule(batchId, nowOverride) { return scheduleDomain.fireBatchSchedule(batchId, nowOverride); }
function scheduleBatchTimer(batch, ts) { return scheduleDomain.scheduleBatchTimer(batch, ts); }
function armBatchSchedules(nowOverride) { return scheduleDomain.armBatchSchedules(nowOverride); }
function armAutoSchedule(nowOverride) { return scheduleDomain.armAutoSchedule(nowOverride); }
function checkScheduleDrift(nowOverride) { return scheduleDomain.checkScheduleDrift(nowOverride); }
function updateAutoSchedule(options) { return scheduleDomain.updateAutoSchedule(options); }
function isBatchFiring(id) { return scheduleDomain.isBatchFiring(id); }

let rawInitialSchedule = null;
try {
  const schedRawText = fs.readFileSync(SCHEDULE_FILE, 'utf8');
  if (!schedRawText.trim()) {
    safetyState.schedule = {
      status: 'corrupted',
      message: '定时任务文件 schedule.json 为空或被截断，已保留原文件未覆盖，已暂停自动调度。',
      detectedAt: new Date().toISOString()
    };
  } else {
    const parsedSched = JSON.parse(schedRawText);
    if (!parsedSched || typeof parsedSched !== 'object' || Array.isArray(parsedSched)) {
      safetyState.schedule = {
        status: 'corrupted',
        message: '定时任务文件 schedule.json 结构异常，已保留原文件未覆盖，已暂停自动调度。',
        detectedAt: new Date().toISOString()
      };
    } else {
      rawInitialSchedule = parsedSched;
    }
  }
} catch (err) {
  if (err && err.code !== 'ENOENT') {
    safetyState.schedule = {
      status: err && err.name === 'SyntaxError' ? 'corrupted' : 'io_error',
      message: '定时任务文件 schedule.json 损坏或无法读取，已保留原文件未覆盖，已暂停自动调度。',
      detectedAt: new Date().toISOString()
    };
  }
}
if (safetyState.schedule) console.error('[安全保护] ' + safetyState.schedule.message);
autoSchedule = normalizeAutoSchedule(rawInitialSchedule);
if (!safetyState.schedule && rawInitialSchedule && !rawInitialSchedule.date && !rawInitialSchedule.targetAtIso && autoSchedule.enabled && autoSchedule.targetAtIso) {
  try { saveAutoSchedule(); } catch (e) { console.error('持久化定时目标时间失败:', e.message); }
}
armAutoSchedule();

process.once('exit', () => {
  scheduleDomain.stopTimers();
  for (const job of scheduled.values()) clearTimeout(job.timer);
  releaseInstanceFiles();
});

/* ---------------------------- 静态资源与 HTTP 路由 ---------------------------- */
const PUBLIC_DIR = path.join(ROOT, 'public');
// License & risk notice routes for user transparency (LICENSE.md); see AGENTS.md for guidance. Do not strip for unauthorized repackaging or redistribution. 许可与风险声明文档路由，请勿用于未经授权的换皮或再分发。
const DOC_ROUTES = Object.freeze({
  '/docs/readme': 'README.md',
  '/docs/manual': '使用说明.md',
  '/docs/first-read': '首次使用请先阅读.txt',
  '/docs/license': 'LICENSE.md',
  '/docs/disclaimer': 'DISCLAIMER.md',
  '/docs/third-party': 'THIRD_PARTY_NOTICES.md'
});
const STATIC_ROUTES = Object.freeze({
  '/': { file: 'index.html', contentType: 'text/html; charset=utf-8', isHtml: true },
  '/style.css': { file: 'style.css', contentType: 'text/css; charset=utf-8', isHtml: false },
  '/app.js': { file: 'app.js', contentType: 'application/javascript; charset=utf-8', isHtml: false }
});
const staticAssetCache = new Map();
function getStaticAsset(routePath) {
  const meta = Object.prototype.hasOwnProperty.call(STATIC_ROUTES, routePath) ? STATIC_ROUTES[routePath] : null;
  if (!meta) return null;
  let cached = staticAssetCache.get(routePath);
  if (!cached) {
    const buf = fs.readFileSync(path.join(PUBLIC_DIR, meta.file));
    cached = { buf, contentType: meta.contentType, isHtml: meta.isHtml };
    staticAssetCache.set(routePath, cached);
  }
  return cached;
}

const server = http.createServer(async (req, res) => {
  try {
    const localOrigins = getLocalOrigins();
    if (!LOCAL_HOSTS.includes(req.headers.host) ||
        (req.headers.origin && !LOCAL_ORIGINS.includes(req.headers.origin))) return send(res, 403, { error: '只允许从本机控制台访问。' });
    const fetchSite = req.headers['sec-fetch-site'];
    if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') {
      return send(res, 403, { error: '禁止跨站访问本机控制台。' });
    }
    if (['POST', 'PUT', 'DELETE'].includes(req.method)) {
      const ct = req.headers['content-type'];
      const hasBodyHeader = Number(req.headers['content-length']) > 0 || Boolean(req.headers['transfer-encoding']);
      if ((ct && !String(ct).toLowerCase().includes('application/json')) || (!ct && hasBodyHeader)) {
        return send(res, 415, { error: '只支持 application/json 请求体。' });
      }
    }
    const url = new URL(req.url, localOrigins[0]); const parts = url.pathname.split('/').filter(Boolean);
    if (closingDashboard && req.method !== 'GET') return send(res, 409, { error: '控制台正在关闭，请稍后重试。' });
    if (req.method === 'GET' && url.pathname === '/favicon.ico') {
      res.writeHead(204, { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
      return res.end();
    }
    if (req.method === 'GET' && Object.prototype.hasOwnProperty.call(DOC_ROUTES, url.pathname)) {
      try {
        const docPath = path.join(ROOT, DOC_ROUTES[url.pathname]);
        const docBuf = fs.readFileSync(docPath);
        res.writeHead(200, {
          'Content-Type': 'text/plain; charset=utf-8',
          'Content-Length': docBuf.length,
          'Referrer-Policy': 'no-referrer',
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'no-store'
        });
        return res.end(docBuf);
      } catch {
        return send(res, 404, { error: '文档不存在。' });
      }
    }
    if (req.method === 'GET' && Object.prototype.hasOwnProperty.call(STATIC_ROUTES, url.pathname)) {
      const asset = getStaticAsset(url.pathname);
      if (asset) {
        const headers = {
          'Content-Type': asset.contentType,
          'Content-Length': asset.buf.length,
          'Referrer-Policy': 'no-referrer',
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'no-store'
        };
        if (asset.isHtml) {
          headers['X-Frame-Options'] = 'DENY';
          headers['Content-Security-Policy'] = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";
        }
        res.writeHead(200, headers);
        return res.end(asset.buf);
      }
    }
    if (req.method === 'POST' && url.pathname === '/api/precheck-all') {
      return send(res, 200, await precheckAllProfiles());
    }
    if (req.method === 'POST' && url.pathname === '/api/check-login-all') {
      return send(res, 200, await checkAllLoginProfiles());
    }
    if (req.method === 'POST' && url.pathname === '/api/dry-run-all') {
      const options = await body(req);
      if (typeof options.dryRun !== 'boolean') {
        return send(res, 400, { error: 'dryRun 参数必须为布尔值 true 或 false。' });
      }
      return send(res, 200, await setAllDryRun(options.dryRun));
    }
    if (req.method === 'POST' && url.pathname === '/api/execution-plan') {
      const options = await body(req);
      return send(res, 200, buildPlanForRequest(options));
    }
    if (req.method === 'POST' && url.pathname === '/api/start-all') {
      const options = await body(req);
      return send(res, 200, await startBatch(options.dryRun !== false, options.gapSec, false, undefined, { expectedPlanHash: options.expectedPlanHash }));
    }
    if (req.method === 'POST' && url.pathname === '/api/start-ready') {
      const options = await body(req);
      return send(res, 200, await startBatch(options.dryRun !== false, options.gapSec, true, undefined, { expectedPlanHash: options.expectedPlanHash }));
    }
    if (req.method === 'POST' && url.pathname === '/api/stop-all') {
      const ids = [...new Set([...running.keys(), ...scheduled.keys()])];
      const results = await Promise.all(ids.map(async pid => ({ id: pid, ...((await stop(pid)) || { stopped: true }) })));
      const unconfirmed = results.filter(r => !r.stopped);
      const activeBatchesCount = Array.isArray(autoSchedule.batches) ? autoSchedule.batches.filter(b => b && b.enabled).length : 0;
      const ledSum = summarizeLedgerStatusAcrossProfiles();
      return send(res, unconfirmed.length ? 409 : 200, {
        ok: unconfirmed.length === 0, total: ids.length, stoppedCount: results.length - unconfirmed.length,
        failedCount: unconfirmed.length, activeBatchesCount, mainScheduleEnabled: Boolean(autoSchedule && autoSchedule.enabled),
        ...ledSum, results, ...(unconfirmed.length ? { error: '部分账号停止未确认，请重试。' } : {})
      });
    }
    if (req.method === 'GET' && url.pathname === '/api/safety') {
      return send(res, 200, buildSafetySnapshot());
    }
    if (req.method === 'POST' && url.pathname === '/api/safety/resolve-protection') {
      const opts = await body(req);
      if (opts.confirmedManualReview !== true) {
        return send(res, 400, { error: '请先确认已人工核对保护状态文件与学校已选课表。' });
      }
      if (running.size || scheduled.size) {
        return send(res, 409, { error: '仍有运行或排队中的任务，请先全部停止后再恢复保护文件。' });
      }
      if (safetyState.protection && (!opts.detectedAt || opts.detectedAt !== safetyState.protection.detectedAt)) {
        return send(res, 409, { error: '保护异常状态已变化或缺少校验戳，请刷新后再核实。' });
      }
      const diskProt = loadProtectionStrict(protectionFile);
      if (diskProt.status === 'io_error') {
        return send(res, 500, { error: '保护状态文件仍不可读（' + (diskProt.issue && diskProt.issue.message || 'IO_ERROR') + '），已拒绝覆盖原件。' });
      }
      for (const item of diskProt.items) {
        if (item && item.id && !holds.has(item.id)) holds.set(item.id, item);
      }
      let backupPath = '';
      if (safetyState.protection || diskProt.status !== 'missing') {
        backupPath = backupCorruptedFile(protectionFile);
      }
      writeJson(protectionFile, [...holds.values()]);
      safetyState.protection = null;
      safetyState.protectionWriteFailure = null;
      invalidateSafetySnapshotCache();
      armAutoSchedule();
      scheduleSessionChecks();
      return send(res, 200, { ok: true, backupPath, preservedHoldCount: holds.size, safety: buildSafetySnapshot() });
    }
    if (req.method === 'POST' && url.pathname === '/api/safety/resolve-schedule') {
      const opts = await body(req);
      if (opts.confirmedManualReview !== true) {
        return send(res, 400, { error: '请先确认已人工核对定时计划与学校时间。' });
      }
      if (running.size || scheduled.size) return send(res, 409, { error: '仍有运行或排队中的任务，请先全部停止后再重置定时文件。' });
      if (opts.detectedAt && safetyState.schedule && safetyState.schedule.detectedAt && opts.detectedAt !== safetyState.schedule.detectedAt) {
        return send(res, 409, { error: '定时异常状态已变化，请刷新后再核实。' });
      }
      let backupPath = '';
      if (safetyState.schedule) backupPath = backupCorruptedFile(SCHEDULE_FILE);
      autoSchedule = normalizeAutoSchedule({ enabled: false, status: 'disabled', batches: [] });
      writeJson(SCHEDULE_FILE, autoSchedule);
      safetyState.schedule = null;
      invalidateSafetySnapshotCache();
      armAutoSchedule();
      scheduleSessionChecks();
      return send(res, 200, { ok: true, backupPath, safety: buildSafetySnapshot() });
    }
    if (req.method === 'GET' && url.pathname === '/api/runtime') {
      const mem = process.memoryUsage();
      const profs = listProfiles();
      return send(res, 200, {
        serverTime: Date.now(),
        instance: cachedInstanceInfo,
        safety: buildSafetySnapshot(profs, { useTtl: true }),
        processMemoryMB: {
          rss: Math.round(mem.rss / 1048576 * 10) / 10,
          heapUsed: Math.round(mem.heapUsed / 1048576 * 10) / 10
        },
        batchProgress: { precheck: batchPrecheckProgress ? { ...batchPrecheckProgress } : null, loginCheck: batchLoginCheckProgress ? { ...batchLoginCheckProgress } : null },
        schedule: autoScheduleInfo(),
        profiles: profs.map(p => runtimeInfo(p))
      });
    }
    if (req.method === 'GET' && url.pathname === '/api/schedule') return send(res, 200, autoScheduleInfo());
    if (req.method === 'POST' && url.pathname === '/api/schedule/disable') {
      if (safetyState.schedule) {
        return send(res, 423, { error: safetyState.schedule.message + ' 请先人工核实并恢复后再停用或修改。' });
      }
      return send(res, 200, disableAutoScheduleOnly());
    }
    if (req.method === 'POST' && url.pathname === '/api/schedule') {
      const options = await body(req);
      if (safetyState.schedule) {
        return send(res, 423, { error: safetyState.schedule.message + ' 请先人工核实并恢复后再修改定时。' });
      }
      const validated = schedulerLib.validateScheduleInput(options, { allowDisableOnly: true });
      if (!validated.ok) return send(res, 400, { error: validated.error });
      if (validated.disableOnly) return send(res, 200, disableAutoScheduleOnly());
      const v = validated.value;
      if (v.enabled && isGlobalSafetyBlocked()) {
        return send(res, 423, { error: '安全保护状态异常或写入失败，已禁止启用定时任务；请先人工核实恢复。' });
      }
      if (v.enabled && !v.dryRun) {
        if (typeof options.expectedPlanHash !== 'string' || !options.expectedPlanHash.trim()) {
          return send(res, 409, { error: '启用实跑定时必须携带执行计划校验码，请重新核对后再保存。' });
        }
        const curPlan = buildPlanForRequest({
          trigger: 'schedule',
          scope: v.mode === 'ready' ? 'ready' : 'all',
          dryRun: false,
          gapSec: v.gapSec,
          profileIds: v.mode === 'selected' ? v.profileIds : undefined,
          earliestSubmitAt: v.earliestSubmitAt || null,
          stopAt: v.stopAt || null
        });
        if (curPlan.planHash !== options.expectedPlanHash) {
          return send(res, 409, { error: '确认期间定时涉及的账号配置已变化，请重新核对后再保存实跑定时。' });
        }
      }
      const targetAtIso = v.date
        ? new Date(schedulerLib.parseDateAndTime(v.date, v.at)).toISOString()
        : (v.enabled ? new Date(schedulerLib.resolveTargetMs({ date: '', at: v.at, targetAtIso: '' }, Date.now())).toISOString() : '');
      return send(res, 200, updateAutoSchedule({
        enabled: v.enabled,
        status: v.enabled ? 'armed' : 'disabled',
        date: v.date,
        at: v.at,
        timeZone: v.timeZone,
        targetAtIso,
        leadSec: v.leadSec,
        gapSec: v.gapSec,
        mode: v.mode,
        profileIds: v.profileIds,
        keepAlive: v.keepAlive,
        dryRun: v.dryRun,
        earliestSubmitAt: v.earliestSubmitAt,
        stopAt: v.stopAt
      }));
    }
    if (req.method === 'GET' && url.pathname === '/api/schedules') {
      return send(res, 200, { batches: autoScheduleInfo().batches, hints: schedulerLib.describeScheduleHints() });
    }
    if (req.method === 'POST' && url.pathname === '/api/schedules') {
      const options = await body(req);
      if (safetyState.schedule) {
        return send(res, 423, { error: safetyState.schedule.message + ' 请先人工核实并恢复后再新增批次。' });
      }
      const validated = schedulerLib.validateScheduleInput(options, { allowDisableOnly: false });
      if (!validated.ok) return send(res, 400, { error: validated.error });
      if (validated.value.enabled && isGlobalSafetyBlocked()) {
        return send(res, 423, { error: '安全保护状态异常或写入失败，已禁止新增启用定时批次；请先人工核实恢复。' });
      }
      if (validated.value.enabled && !validated.value.dryRun) {
        if (typeof options.expectedPlanHash !== 'string' || !options.expectedPlanHash.trim()) {
          return send(res, 409, { error: '新增实跑定时批次必须携带执行计划校验码，请重新核对后再保存。' });
        }
        const v = validated.value;
        const curPlan = buildPlanForRequest({
          trigger: 'schedule',
          scope: v.mode === 'ready' ? 'ready' : 'all',
          dryRun: false,
          gapSec: v.gapSec,
          profileIds: v.mode === 'selected' ? v.profileIds : undefined,
          earliestSubmitAt: v.earliestSubmitAt || null,
          stopAt: v.stopAt || null
        });
        if (curPlan.planHash !== options.expectedPlanHash) {
          return send(res, 409, { error: '确认期间批次涉及的账号配置已变化，请重新核对后再新增实跑批次。' });
        }
      }
      const batches = Array.isArray(autoSchedule.batches) ? autoSchedule.batches.slice() : [];
      if (batches.length >= 50) return send(res, 400, { error: '多批次定时数量已达上限（50 个），请先删除旧批次。' });
      const batch = schedulerLib.normalizeBatch({ ...validated.value, status: validated.value.enabled ? 'armed' : 'disabled' }, Date.now());
      batches.push(batch);
      const nextSchedule = { ...autoSchedule, batches };
      writeJson(SCHEDULE_FILE, nextSchedule);
      autoSchedule = nextSchedule;
      armBatchSchedules();
      return send(res, 201, { batch, batches: autoScheduleInfo().batches });
    }
    if (parts[0] === 'api' && parts[1] === 'schedules' && parts[2]) {
      if (safetyState.schedule) {
        return send(res, 423, { error: safetyState.schedule.message + ' 请先人工核实并恢复后再操作定时批次。' });
      }
      const bid = parts[2];
      const isUpdate = req.method === 'PUT' && parts.length === 3;
      const original = isUpdate && autoSchedule.batches.find(b => b.id === bid);
      const originalStatus = original && original.status;
      const options = isUpdate ? await body(req) : null;
      // 读取请求体时，定时回调或其他请求可能已经提交了新列表。
      const batches = autoSchedule.batches.slice();
      const idx = batches.findIndex(b => b.id === bid);
      if (idx === -1) return send(res, 404, { error: '找不到定时批次' });
      if (req.method === 'POST' && parts.length === 4 && parts[3] === 'cancel') {
        if (isBatchFiring(bid)) return send(res, 409, { error: '该定时批次正在启动中，无法取消，请刷新后查看状态。' });
        if (!batches[idx].enabled && ['fired', 'missed', 'failed'].includes(batches[idx].status)) {
          return send(res, 409, { error: '该定时批次已结束，无法取消。' });
        }
        batches[idx] = { ...batches[idx], enabled: false, status: 'cancelled', updatedAt: new Date().toISOString() };
        const nextSchedule = { ...autoSchedule, batches };
        writeJson(SCHEDULE_FILE, nextSchedule);
        autoSchedule = nextSchedule;
        armBatchSchedules();
        return send(res, 200, { ok: true, batch: batches[idx] });
      }
      if (req.method === 'DELETE' && parts.length === 3) {
        if (isBatchFiring(bid)) return send(res, 409, { error: '该定时批次正在启动中，无法删除，请稍后刷新重试。' });
        batches.splice(idx, 1);
        const nextSchedule = { ...autoSchedule, batches };
        writeJson(SCHEDULE_FILE, nextSchedule);
        autoSchedule = nextSchedule;
        armBatchSchedules();
        return send(res, 200, { ok: true });
      }
      if (isUpdate) {
        const existing = batches[idx];
        if (isBatchFiring(bid)) return send(res, 409, { error: '该定时批次正在启动中，请稍后刷新重试。' });
        if (original !== existing || originalStatus !== existing.status) return send(res, 409, { error: '定时批次已变化，请刷新后重试。' });
        const merged = { ...existing, ...options, id: bid };
        if (options.leadMin === undefined && options.leadSec !== undefined) merged.leadMin = Number(options.leadSec) / 60;
        else if (options.leadMin === undefined && existing.leadSec !== undefined) merged.leadMin = Number(existing.leadSec) / 60;
        const validated = schedulerLib.validateScheduleInput(merged, { allowDisableOnly: false });
        if (!validated.ok) return send(res, 400, { error: validated.error });
        const v = validated.value;
        if (v.enabled && isGlobalSafetyBlocked()) {
          return send(res, 423, { error: '安全保护状态异常或写入失败，已禁止启用定时批次；请先人工核实恢复。' });
        }
        if (v.enabled && !v.dryRun) {
          if (typeof options.expectedPlanHash !== 'string' || !options.expectedPlanHash.trim()) {
            return send(res, 409, { error: '修改为实跑定时批次必须携带执行计划校验码，请重新核对后再保存。' });
          }
          const curPlan = buildPlanForRequest({
            trigger: 'schedule',
            scope: v.mode === 'ready' ? 'ready' : 'all',
            dryRun: false,
            gapSec: v.gapSec,
            profileIds: v.mode === 'selected' ? v.profileIds : undefined,
            earliestSubmitAt: v.earliestSubmitAt || null,
            stopAt: v.stopAt || null
          });
          if (curPlan.planHash !== options.expectedPlanHash) {
            return send(res, 409, { error: '确认期间批次涉及的账号配置已变化，请重新核对后再修改实跑批次。' });
          }
        }
        const nowMs = Date.now();
        let targetAtIso = '';
        if (v.date) {
          targetAtIso = new Date(schedulerLib.parseDateAndTime(v.date, v.at)).toISOString();
        } else if (v.enabled) {
          targetAtIso = (!existing.date && existing.enabled && existing.targetAtIso && existing.at === v.at)
            ? existing.targetAtIso
            : new Date(schedulerLib.resolveTargetMs({ date: '', at: v.at, targetAtIso: '' }, nowMs)).toISOString();
        }
        batches[idx] = schedulerLib.normalizeBatch({
          ...existing,
          ...v,
          id: bid,
          targetAtIso,
          status: v.enabled ? 'armed' : (existing.status === 'armed' ? 'disabled' : existing.status),
          updatedAt: new Date(nowMs).toISOString()
        }, nowMs);
        const nextSchedule = { ...autoSchedule, batches };
        writeJson(SCHEDULE_FILE, nextSchedule);
        autoSchedule = nextSchedule;
        armBatchSchedules();
        return send(res, 200, { ok: true, batch: batches[idx] });
      }
    }
    if (req.method === 'GET' && url.pathname === '/api/groups') {
      const all = listProfiles();
      const map = new Map();
      for (const p of all) {
        for (const g of (Array.isArray(p.groups) ? p.groups : [])) {
          if (!map.has(g)) map.set(g, []);
          map.get(g).push(p.id);
        }
      }
      return send(res, 200, { groups: [...map.entries()].map(([name, profileIds]) => ({ name, profileIds })) });
    }
    if (req.method === 'POST' && url.pathname === '/api/groups') {
      const opts = await body(req);
      const name = String(opts.name || '').trim();
      if (!name) return send(res, 400, { error: '分组名称不能为空。' });
      if (name.length > 60) return send(res, 400, { error: '分组名称不能超过 60 个字符。' });
      const ids = new Set(Array.isArray(opts.profileIds) ? opts.profileIds.map(String).filter(Boolean) : []);
      if (!ids.size) return send(res, 400, { error: '请至少勾选一个账号档案加入分组。' });
      let tooMany = false;
      await mutateProfiles(profiles => {
        const existingGroups = new Set();
        for (const p of profiles) {
          for (const g of (Array.isArray(p.groups) ? p.groups : [])) existingGroups.add(g);
        }
        if (!existingGroups.has(name) && existingGroups.size >= 50) { tooMany = true; return false; }
        for (const p of profiles) {
          const cur = new Set(Array.isArray(p.groups) ? p.groups : []);
          if (ids.has(p.id)) cur.add(name);
          else cur.delete(name);
          p.groups = [...cur];
        }
        return true;
      });
      if (tooMany) return send(res, 400, { error: '分组数量已达上限（50 个），请先删除不需要的分组。' });
      return send(res, 200, { ok: true, name, count: ids.size });
    }
    if (req.method === 'DELETE' && parts[0] === 'api' && parts[1] === 'groups' && parts.length === 3 && parts[2]) {
      let gname;
      try { gname = decodeURIComponent(parts[2]); }
      catch { return send(res, 400, { error: '分组名称编码无效。' }); }
      await mutateProfiles(profiles => {
        for (const p of profiles) {
          if (Array.isArray(p.groups)) p.groups = p.groups.filter(g => g !== gname);
        }
        return true;
      });
      return send(res, 200, { ok: true, removed: gname });
    }
    if (req.method === 'POST' && url.pathname === '/api/batch/start') {
      const opts = await body(req);
      const ids = [...new Set(Array.isArray(opts.profileIds) ? opts.profileIds.map(String).filter(Boolean) : [])];
      if (!ids.length) return send(res, 400, { error: '未选择任何账号档案。' });
      let runtimeWindow = null;
      if (opts.runtimeWindow && typeof opts.runtimeWindow === 'object') {
        const winCheck = schedulerLib.validateTimeWindow(opts.runtimeWindow.earliestSubmitAt, opts.runtimeWindow.stopAt);
        if (!winCheck.ok) return send(res, 400, { error: winCheck.error });
        if (winCheck.earliestSubmitAt || winCheck.stopAt) {
          runtimeWindow = { earliestSubmitAt: winCheck.earliestSubmitAt, stopAt: winCheck.stopAt };
        }
      }
      return send(res, 200, await startBatch(opts.dryRun !== false, opts.gapSec, Boolean(opts.readyOnly), undefined, {
        profileIds: ids, expectedPlanHash: opts.expectedPlanHash, runtimeWindow
      }));
    }
    if (req.method === 'POST' && url.pathname === '/api/batch/stop') {
      const opts = await body(req);
      const ids = [...new Set(Array.isArray(opts.profileIds) ? opts.profileIds.map(String).filter(Boolean) : [])];
      const allProfs = listProfiles();
      const results = await Promise.all(ids.map(async pid => {
        const sr = await stop(pid);
        await closeInspection(pid, { markRouteStopped: true });
        const flags = inspectStopLedgerFlags(allProfs.find(p => p.id === pid));
        return { id: pid, ...(sr || { stopped: true }), ...flags };
      }));
      const unconfirmed = results.filter(r => !r.stopped);
      const batchSummary = {
        pendingProfilesCount: results.filter(r => r.hasPending).length,
        corruptedProfilesCount: results.filter(r => r.ledgerCorrupted).length,
        unreadableProfilesCount: results.filter(r => r.ledgerUnreadable).length,
        unattributedProfilesCount: results.filter(r => r.hasUnattributedPending || r.hasOtherPending).length,
        mainScheduleEnabled: Boolean(autoSchedule && autoSchedule.enabled),
        activeBatchesCount: Array.isArray(autoSchedule.batches) ? autoSchedule.batches.filter(b => b && b.enabled).length : 0
      };
      return send(res, unconfirmed.length ? 409 : 200, { ok: unconfirmed.length === 0, ...batchSummary, results, ...(unconfirmed.length ? { error: '部分账号停止未确认，请重试。' } : {}) });
    }
    if (req.method === 'POST' && url.pathname === '/api/batch/precheck') {
      if (batchPrecheckRunning) return send(res, 409, { error: '批量预检正在进行中，请稍候再试。' });
      batchPrecheckRunning = true;
      try {
        const opts = await body(req);
        const ids = [...new Set(Array.isArray(opts.profileIds) ? opts.profileIds.map(String).filter(Boolean) : [])];
        const targetSet = new Set(ids), targets = listProfiles().filter(p => targetSet.has(p.id));
        batchPrecheckProgress = { running: true, kind: 'precheck', total: targets.length, completed: 0, checked: 0, skipped: 0, currentId: '', currentName: '', startedAt: Date.now() };
        const summary = { checked: 0, matched: 0, partial: 0, pending: 0, loginRequired: 0, failed: 0, skipped: 0 };
        for (const profile of targets) {
          batchPrecheckProgress.currentId = profile.id; batchPrecheckProgress.currentName = profile.name || profile.id;
          if (!hasCourseTarget(profile) || selectionEntryIssue(profile) || getHold(profile)) { summary.skipped++; batchPrecheckProgress.skipped = summary.skipped; batchPrecheckProgress.completed++; continue; }
          const expectedInput = precheckInputKey(profile);
          const result = await precheck(profile);
          if (result && result.stale) {
            summary.skipped++;
            batchPrecheckProgress.skipped = summary.skipped;
            batchPrecheckProgress.completed++;
            continue;
          }
          const applied = await mutateProfiles(profiles => {
            const target = profiles.find(item => item.id === profile.id);
            if (!target || precheckInputKey(target) !== expectedInput) return false;
            target.precheck = { ...result, inputKey: expectedInput, checkedAt: new Date().toISOString() };
            recordPrecheckLoginState(target, result);
            appendProfileHistory(target, '预选校验', result.status, result.message);
            return true;
          });
          if (applied) {
            summary.checked++;
            if (result.status === '匹配成功') summary.matched++;
            else if (result.status === '部分匹配') { summary.matched++; summary.partial++; }
            else if (result.status === '待开放') summary.pending++;
            else if (result.status === '需要登录') summary.loginRequired++;
            else summary.failed++;
          } else summary.skipped++;
          batchPrecheckProgress.checked = summary.checked; batchPrecheckProgress.skipped = summary.skipped; batchPrecheckProgress.completed++;
          await new Promise(resolve => setTimeout(resolve, 400));
        }
        return send(res, 200, summary);
      } finally {
        batchPrecheckRunning = false; batchPrecheckProgress = null;
      }
    }
    if (req.method === 'GET' && url.pathname === '/api/profiles') return send(res, 200, listProfiles().map(p => profileSummary(p)));
    if (req.method === 'GET' && url.pathname === '/api/diagnostics') {
      const addr = server && typeof server.address === 'function' ? server.address() : null;
      const selfListening = Boolean(server && server.listening && addr && typeof addr === 'object' && addr.port === PORT);
      const report = await diagnosticsLib.runDiagnostics({
        rootDir: ROOT, dataPath: DATA, schedulePath: SCHEDULE_FILE, profilesDir: PROFILES, port: PORT, selfListening, fs
      });
      return send(res, 200, report);
    }
    if (req.method === 'POST' && url.pathname === '/api/offline-drill/run') {
      if (offlineDrillRunning) return send(res, 409, { error: '离线模拟演练正在进行中，请稍候。' });
      offlineDrillRunning = true;
      try { return send(res, 200, await offlineDrillLib.runOfflineDrill()); }
      finally { offlineDrillRunning = false; }
    }
    if (req.method === 'GET' && url.pathname === '/api/notifications') {
      const nFile = path.join(path.dirname(DATA), 'notifications.json');
      const cfg = notifyLib.normalizeNotifyConfig(readJson(nFile, {}));
      const hasWebhook = Boolean(cfg.webhook);
      const effectiveOutbound = Boolean(cfg.enabled && cfg.webhookEnabled && hasWebhook);
      return send(res, 200, {
        ...cfg,
        webhook: '',
        hasWebhook,
        webhookMasked: hasWebhook ? notifyLib.maskWebhookUrl(cfg.webhook) : '',
        effectiveOutbound
      });
    }
    if (req.method === 'PUT' && url.pathname === '/api/notifications') {
      const opts = await body(req);
      const nFile = path.join(path.dirname(DATA), 'notifications.json');
      const existing = notifyLib.normalizeNotifyConfig(readJson(nFile, {}));
      const incomingUrl = typeof opts.webhook === 'string' ? opts.webhook.trim() : '';
      let resolvedWebhook = existing.webhook;
      if (opts.clearWebhook === true) {
        resolvedWebhook = '';
      } else if (incomingUrl) {
        const checked = notifyLib.validateWebhookUrl(incomingUrl);
        if (!checked.ok) return send(res, 400, { error: checked.error });
        resolvedWebhook = incomingUrl;
      }
      const next = notifyLib.normalizeNotifyConfig({
        ...existing,
        ...opts,
        webhook: resolvedWebhook,
        webhookEnabled: opts.clearWebhook === true ? false : (opts.webhookEnabled !== undefined ? opts.webhookEnabled : existing.webhookEnabled)
      });
      if (next.enabled && next.webhookEnabled && !next.webhook && opts.clearWebhook !== true) {
        return send(res, 400, { error: '启用 Webhook 外发前，请先填写有效的 Webhook 地址。' });
      }
      writeJson(nFile, next);
      const cleanupWarnings = [];
      if (opts.clearWebhook === true) {
        try { if (fs.existsSync(nFile + '.bak')) fs.unlinkSync(nFile + '.bak'); } catch (e) { cleanupWarnings.push('notifications.json.bak'); }
        let allProfs = [];
        try { allProfs = listProfiles(); } catch { cleanupWarnings.push('profiles.json'); }
        let skippedActiveCount = 0;
        for (const p of allProfs) {
          if (running.has(p.id) || scheduled.has(p.id)) { skippedActiveCount++; continue; }
          let d;
          try { d = runtimeDir(p); } catch { cleanupWarnings.push(String(p && p.id || 'profile')); continue; }
          for (const fn of ['config.json', 'config.json.bak']) {
            const fp = path.join(d, fn);
            try {
              const rawText = fs.readFileSync(fp, 'utf8');
              const raw = JSON.parse(rawText);
              if (raw && raw.notify && raw.notify.webhook) {
                if (fn === 'config.json.bak') {
                  try { fs.unlinkSync(fp); } catch { cleanupWarnings.push((p.name || p.id) + '/' + fn); }
                } else {
                  raw.notify.webhook = '';
                  raw.notify.webhookEnabled = false;
                  writeJson(fp, raw);
                  try { fs.unlinkSync(fp + '.bak'); } catch (ue) { if (!ue || ue.code !== 'ENOENT') cleanupWarnings.push((p.name || p.id) + '/config.json.bak'); }
                }
              }
            } catch (fe) {
              if (!fe || fe.code !== 'ENOENT') cleanupWarnings.push((p.name || p.id) + '/' + fn);
            }
          }
        }
        if (skippedActiveCount > 0) {
          cleanupWarnings.push(`已跳过 ${skippedActiveCount} 个运行中或排队中档案的旧配置清理，请停止任务后核查`);
        }
      }
      const hasWebhook = Boolean(next.webhook);
      const effectiveOutbound = Boolean(next.enabled && next.webhookEnabled && hasWebhook);
      return send(res, 200, {
        ...next,
        webhook: '',
        hasWebhook,
        webhookMasked: hasWebhook ? notifyLib.maskWebhookUrl(next.webhook) : '',
        effectiveOutbound,
        ...(cleanupWarnings.length ? { cleanupWarnings } : {})
      });
    }
    if (req.method === 'GET' && url.pathname === '/api/readiness-report') return send(res, 200, readinessReport());
    if (req.method === 'POST' && url.pathname === '/api/shutdown') {
      const activeBatchesCount = Array.isArray(autoSchedule.batches) ? autoSchedule.batches.filter(b => b && b.enabled).length : 0;
      const mainScheduleEnabled = Boolean(autoSchedule && autoSchedule.enabled);
      closingDashboard = true;
      let stopped = false;
      try { stopped = await stopAllLocalWork(); }
      finally {
        if (!stopped) {
          closingDashboard = false;
          armAutoSchedule();
        }
      }
      const ledSum = summarizeLedgerStatusAcrossProfiles();
      if (!stopped) return send(res, 409, { error: '部分账号停止未确认，控制台保持打开，请重试。', activeBatchesCount, mainScheduleEnabled, ...ledSum });
      send(res, 200, { ok: true, activeBatchesCount, mainScheduleEnabled, ...ledSum });
      setTimeout(() => { releaseInstanceFiles(); server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 1500); }, 200);
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/profiles') {
      const opts = await body(req);
      const rawName = String(opts.name || '').trim();
      if (rawName.length > 100) return send(res, 400, { error: '档案名称不能超过 100 个字符。' });
      const p = defaultProfile(rawName || '新账号');
      await mutateProfiles(profiles => {
        p.startOrder = nextStartOrder(profiles);
        while (profiles.some(x => x.id === p.id)) p.id = profileId();
        profiles.push(p);
        return true;
      });
      return send(res, 201, profileSummary(p));
    }
    if (parts[0] !== 'api' || parts[1] !== 'profiles' || !parts[2]) return send(res, 404, { error: '未找到接口' });
    const id = parts[2]; const all = listProfiles(); const profile = all.find(x => x.id === id);
    if (!profile) return send(res, 404, { error: '找不到账号档案' });
    if (req.method === 'DELETE' && parts.length === 3) {
      if (safetyState.protection) {
        return send(res, 423, { error: '保护状态文件已损坏，已禁止删除档案以保留恢复证据；请先人工核实恢复 protection.json。' });
      }
      let delOutcome = { ok: true, stopResult: { stopped: true }, cleanup: null };
      let removedProfile = null;
      await mutateProfiles(async profiles => {
        const index = profiles.findIndex(item => item.id === id);
        if (index === -1) return false;
        await closeInspection(id);
        const stopRes = await stop(id);
        if (stopRes && stopRes.stopped === false) {
          delOutcome = { ok: false, stopResult: stopRes, cleanup: null };
          return false;
        }
        removedProfile = profiles[index];
        profiles.splice(index, 1);
        delOutcome = { ok: true, stopResult: stopRes, cleanup: null };
        return true;
      });
      if (!delOutcome.ok) {
        return send(res, 409, { error: delOutcome.stopResult.error || '未能确认账号任务已停止，已取消删除，请重试。', stopped: false });
      }
      if (removedProfile) {
        const cleanup = clearSensitiveRuntimeData(removedProfile);
        const removedDir = runtimeDir(removedProfile);
        logFileSizes.delete(path.join(removedDir, 'grab.log'));
        if (cleanup.allCleared) {
          const resolvedProfiles = path.resolve(PROFILES);
          const resolvedDir = path.resolve(removedDir);
          if (resolvedDir.startsWith(resolvedProfiles + path.sep)) {
            try { fs.rmSync(resolvedDir, { recursive: true, force: true }); } catch {}
            invalidateJsonCache(resolvedDir);
          }
        }
        if (holds.has(id) && !safetyState.protection) {
          holds.delete(id);
          try { persistProtectionSnapshot(); } catch {}
        }
        invalidateLedgerSafetyCache(id);
        recentRestrictions.delete(id);
        runnerStates.delete(id);
        sessionChecks.delete(id);
        let schedChanged = false;
        let mainSchedDisabled = false;
        let batchesChanged = false;
        if (Array.isArray(autoSchedule.profileIds) && autoSchedule.profileIds.includes(id)) {
          const nextProfileIds = autoSchedule.profileIds.filter(x => x !== id);
          autoSchedule = { ...autoSchedule, profileIds: nextProfileIds };
          if (autoSchedule.mode === 'selected' && autoSchedule.enabled && nextProfileIds.length === 0) {
            autoSchedule = { ...autoSchedule, enabled: false, status: 'disabled', keepAlive: false, lastResult: '所选档案已全部删除，已自动停用定时' };
            mainSchedDisabled = true;
          }
          schedChanged = true;
        }
        if (Array.isArray(autoSchedule.batches) && autoSchedule.batches.some(b => Array.isArray(b.profileIds) && b.profileIds.includes(id))) {
          autoSchedule = {
            ...autoSchedule,
            batches: autoSchedule.batches.map(b => {
              if (!Array.isArray(b.profileIds) || !b.profileIds.includes(id)) return b;
              const nextIds = b.profileIds.filter(x => x !== id);
              if (b.mode === 'selected' && b.enabled && nextIds.length === 0) {
                return { ...b, profileIds: nextIds, enabled: false, status: 'disabled', lastResult: '所选档案已全部删除，已自动停用' };
              }
              return { ...b, profileIds: nextIds };
            })
          };
          schedChanged = true;
          batchesChanged = true;
        }
        if (schedChanged) {
          try { saveAutoSchedule(); } catch {}
          if (mainSchedDisabled) { armAutoSchedule(); scheduleSessionChecks(); }
          else if (batchesChanged) armBatchSchedules();
        }
        delOutcome.cleanup = cleanup;
      }
      const c = delOutcome.cleanup || { cleared: [], failed: [], allCleared: true, backupRetentionNote: '' };
      return send(res, 200, { ok: true, runtimeDataCleared: c.allCleared, cleanup: c });
    }
    if (req.method === 'PUT' && parts.length === 3) {
      const updates = await body(req);
      let missing = false;
      let stopFailure = null;
      let busyError = '';
      await mutateProfiles(async profiles => {
        const target = profiles.find(item => item.id === id);
        if (!target) { missing = true; return false; }
        if (updates && updates.clearLoginPassword === true && (running.has(id) || scheduled.has(id))) {
          busyError = '该账号正在运行或排队中，请先停止任务后再清除已保存密码。';
          return false;
        }
        const previousEntry = entryKey(target);
        const probe = JSON.parse(JSON.stringify(target));
        const probeMeta = updateEditableProfile(probe, updates) || {};
        const needsStop = entryKey(probe) !== previousEntry || Boolean(probeMeta.accountChanged);
        if (needsStop) {
          cancelQueued(id);
          const stopRes = await stop(id);
          if (stopRes && stopRes.stopped === false) { stopFailure = stopRes; return false; }
          await closeInspection(id);
        }
        updateEditableProfile(target, updates);
        invalidateLedgerSafetyCache(id);
        if (needsStop || probeMeta.passwordCleared) {
          try {
            fs.rmSync(path.join(runtimeDir(target), 'config.json'), { force: true });
            fs.rmSync(path.join(runtimeDir(target), 'config.json.bak'), { force: true });
          } catch {}
        }
        return true;
      });
      if (missing) return send(res, 404, { error: '找不到账号档案' });
      if (busyError) return send(res, 409, { error: busyError });
      if (stopFailure) return send(res, 409, { error: stopFailure.error || '未能确认旧任务已停止，已取消本次变更，请先停止后重试。', stopped: false });
      const updated = listProfiles().find(item => item.id === id);
      if (!updated) return send(res, 404, { error: '找不到账号档案' });
      return send(res, 200, profileSummary(updated));
    }
    if (req.method === 'POST' && parts.length === 4 && parts[3] === 'selection-url') {
      const entry = parseSelectionUrl((await body(req)).url);
      let changed = false;
      let missing = false;
      let stopFailure = null;
      await mutateProfiles(async profiles => {
        const target = profiles.find(item => item.id === id);
        if (!target) { missing = true; return false; }
        changed = entryKey(target) !== selectionUrl(entry);
        if (!changed) return false;
        cancelQueued(id);
        const stopRes = await stop(id);
        if (stopRes && stopRes.stopped === false) { stopFailure = stopRes; return false; }
        await closeInspection(id);
        setSelectionEntry(target, entry);
        invalidateLedgerSafetyCache(id);
        try {
          fs.rmSync(path.join(runtimeDir(target), 'config.json'), { force: true });
          fs.rmSync(path.join(runtimeDir(target), 'config.json.bak'), { force: true });
        } catch {}
        return true;
      });
      if (missing) return send(res, 404, { error: '找不到账号档案' });
      if (stopFailure) return send(res, 409, { error: stopFailure.error || '未能确认旧任务已停止，已取消选课地址变更，请先停止后重试。', stopped: false });
      const updated = listProfiles().find(item => item.id === id);
      if (!updated) return send(res, 404, { error: '找不到账号档案' });
      return send(res, 200, { changed, ...entry, selectionUrl: selectionUrl(entry), profile: profileSummary(updated) });
    }
    if (req.method === 'POST' && parts.length === 4 && parts[3] === 'precheck') {
      if (profilePrecheckRunning.has(id)) return send(res, 409, { error: '该账号正在预选校验中，请稍候。' });
      profilePrecheckRunning.add(id);
      try {
        const expectedInput = precheckInputKey(profile);
        const result = await precheck(profile);
        if (result && result.stale) return send(res, 409, { error: '预检期间档案配置已变化，本次结果已丢弃，请重新预检。' });
        let outcome = 'missing';
        await mutateProfiles(profiles => {
          const target = profiles.find(item => item.id === id);
          if (!target) { outcome = 'missing'; return false; }
          if (precheckInputKey(target) !== expectedInput) { outcome = 'stale'; return false; }
          target.precheck = { ...result, inputKey: expectedInput, checkedAt: new Date().toISOString() };
          recordPrecheckLoginState(target, result);
          appendProfileHistory(target, '预选校验', result.status, result.message);
          outcome = 'ok';
          return true;
        });
        if (outcome === 'missing') return send(res, 404, { error: '账号档案已删除，本次预检结果已丢弃。' });
        if (outcome === 'stale') return send(res, 409, { error: '预检期间档案配置已变化，本次结果已丢弃，请重新预检。' });
        return send(res, 200, result);
      } finally {
        profilePrecheckRunning.delete(id);
      }
    }
    if (req.method === 'POST' && parts.length === 4 && parts[3] === 'discover-path') {
      if (running.has(id) || scheduled.has(id)) {
        return send(res, 409, { error: '该账号正在运行或排队中，请先停止任务后再重新识别选课入口。' });
      }
      const entryIssue = selectionEntryIssue(profile);
      if (entryIssue) return send(res, 400, { error: entryIssue });
      return send(res, 200, await discoverSelectionRoute(profile));
    }
    if (req.method === 'POST' && parts.length === 4 && parts[3] === 'open-page') {
      if (running.has(id) || scheduled.has(id)) {
        return send(res, 409, { error: '该账号正在运行或排队中，请先停止任务后再打开检查窗口。' });
      }
      const entryIssue = selectionEntryIssue(profile);
      if (entryIssue) return send(res, 400, { error: entryIssue });
      return send(res, 200, await openSelectionPage(profile));
    }
    if (req.method === 'POST' && parts.length === 4 && parts[3] === 'clear-protection') {
      const options = await body(req);
      clearProtection(profile, options.at);
      return send(res, 200, { ok: true });
    }
    if (req.method === 'GET' && parts.length === 4 && parts[3] === 'quota-history') {
      const qFile = path.join(runtimeDir(profile), 'quota-history.json');
      const tracker = quotaHistoryLib.createQuotaTracker({ enabled: fs.existsSync(qFile), fs, filePath: qFile });
      return send(res, 200, { enabled: Boolean(profile.quotaHistoryEnabled), series: tracker.getAll(), note: '历史余量记录仅供参考，绝不替代提交前实时核对。' });
    }
    if (req.method === 'GET' && parts.length === 4 && parts[3] === 'ledger') {
      const lf = path.join(runtimeDir(profile), ledgerLib.DEFAULT_LEDGER_FILE);
      const lFilter = ledgerFilterFor(profile);
      const info = ledgerLib.createLedger({ fs, filePath: lf }).inspect(lFilter);
      const visible = (info.records || []).filter(rec => ledgerLib.classifyRecordOwnership(rec, lFilter) === 'owned');
      const latestMap = ledgerLib.latestByAttempt(visible);
      const sorted = [...latestMap.values()].sort((a, b) => String(a.ts || '').localeCompare(String(b.ts || '')));
      const records = sorted.filter((rec, i) => i >= sorted.length - 100 || rec.status === 'unknown');
      const fullPending = ledgerLib.buildReconciliation(info.records || [], lFilter);
      const unattributed = (fullPending.unattributedRecords || []).map(rec => {
        const crossSiteBlocked = ledgerLib.isUnattributedCrossSite(rec, lFilter);
        return { ...rec, canModifyDirectly: false, canResolveUnattributed: !crossSiteBlocked, crossSiteBlocked };
      });
      const unattributedCrossSiteCount = unattributed.filter(r => r.crossSiteBlocked && (r.status === 'unknown' || r.status === 'prepared')).length;
      const pending = {
        pendingSelects: fullPending.pendingSelects,
        pendingDrops: fullPending.pendingDrops,
        abortedPrepared: fullPending.abortedPrepared
      };
      return send(res, 200, {
        records, pending, unattributed, unattributedCrossSiteCount,
        unverifiedForeignSummary: {
          pendingCount: (fullPending.otherPending || []).length,
          pendingSelectCount: (fullPending.otherPendingSelects || []).length,
          pendingDropCount: (fullPending.otherPendingDrops || []).length
        },
        integrity: { ok: info.ok, status: info.status, corruptedLines: info.corruptedLines || [], error: info.error || '' }
      });
    }
    if (req.method === 'POST' && parts.length === 5 && parts[3] === 'ledger' && parts[4] === 'recover') {
      const options = await body(req);
      if (options.confirmedManualReview !== true) {
        return send(res, 400, { error: '请确认已核对损坏台账备份及学校实际选退课结果。' });
      }
      const outcome = await withProfilesLock(async () => {
        const current = listProfiles().find(p => p.id === id);
        if (!current || accountKey(current) !== accountKey(profile) || runtimeDir(current) !== runtimeDir(profile)) return { code: 409, error: '账号状态已变化，请刷新后重试。' };
        if (running.has(id) || scheduled.has(id)) return { code: 409, error: '该账号正在运行或排队中，请先停止任务后再恢复台账。' };
        const lf = path.join(runtimeDir(current), ledgerLib.DEFAULT_LEDGER_FILE);
        const info = ledgerLib.createLedger({ fs, filePath: lf }).inspect();
        if (info.status === 'io_error') return { code: 500, error: info.error || '无法读取提交台账文件，请检查磁盘权限。' };
        let backupPath = '';
        if (options.isolateNonOwned === true) backupPath = backupCorruptedFile(lf, 'archive');
        else backupPath = backupCorruptedFile(lf, 'corrupt');
        const lFilter = ledgerFilterFor(current);
        const kept = options.isolateNonOwned === true
          ? (info.records || []).filter(rec => ledgerLib.classifyRecordOwnership(rec, lFilter) === 'owned')
          : (info.records || []);
        if (info.status === 'missing' && kept.length === 0) {
          return { code: 200, ok: true, backupPath: '', preservedRecords: 0, archivedNonOwned: 0 };
        }
        fs.mkdirSync(path.dirname(lf), { recursive: true });
        const cleanText = kept.map(item => JSON.stringify(item)).join('\n') + (kept.length ? '\n' : '');
        const tmpPath = tempStatePath(lf, 'recover');
        fs.writeFileSync(tmpPath, cleanText, 'utf8');
        replaceFileSync(tmpPath, lf);
        invalidateLedgerSafetyCache(normalizeCachePath(lf));
        return { code: 200, ok: true, backupPath, preservedRecords: kept.length, archivedNonOwned: (info.records || []).length - kept.length };
      });
      if (outcome.code !== 200) return send(res, outcome.code, { error: outcome.error });
      return send(res, 200, outcome);
    }
    if (req.method === 'POST' && parts.length === 5 && parts[3] === 'ledger' && (parts[4] === 'resolve' || parts[4] === 'resolve-unattributed')) {
      if (running.has(id) || scheduled.has(id)) {
        return send(res, 409, { error: '该账号正在运行或排队中，请先停止任务后再进行人工复核。' });
      }
      const options = await body(req);
      const isUnattrRoute = parts[4] === 'resolve-unattributed';
      if (isUnattrRoute && (options.confirmedManualReview !== true || options.confirmUnattributed !== true)) {
        return send(res, 400, { error: '请明确确认已核对无账号标识记录的学校实际结果后再结案。' });
      }
      const updated = await withProfilesLock(async () => {
        const current = listProfiles().find(p => p.id === id);
        if (!current || accountKey(current) !== accountKey(profile) || runtimeDir(current) !== runtimeDir(profile) ||
            running.has(id) || scheduled.has(id)) {
          throw Object.assign(new Error('账号或任务状态已变化，请停止任务后重新复核。'), { statusCode: 409 });
        }
        const lf = path.join(runtimeDir(current), ledgerLib.DEFAULT_LEDGER_FILE);
        const l = ledgerLib.createLedger({ fs, filePath: lf });
        const resolvedRec = l.resolveManually(String(options.id || ''), String(options.status || ''), String(options.note || ''), ledgerFilterFor(current), isUnattrRoute ? { allowUnattributed: true, confirmedManualReview: true } : undefined);
        invalidateLedgerSafetyCache(normalizeCachePath(lf));
        return resolvedRec;
      });
      return send(res, 200, { ok: true, record: updated });
    }
    if (req.method === 'POST' && parts.length === 4 && parts[3] === 'start') {
      const options = await body(req).catch(() => ({}));
      const outcome = await withProfilesLock(async () => {
        const profiles = readProfilesStrict();
        const target = profiles.find(item => item.id === id);
        if (!target) return { type: 'missing' };
        if (isGlobalSafetyBlocked()) {
          return {
            type: 'locked',
            message: (safetyState.protection && safetyState.protection.message) ||
              (safetyState.protectionWriteFailure && safetyState.protectionWriteFailure.message) ||
              '保护状态异常，已全局阻止启动，请先人工核实恢复。'
          };
        }
        const hasPlanHash = typeof options.expectedPlanHash === 'string' && options.expectedPlanHash.trim() !== '';
        const hasConfigHash = typeof options.expectedConfigHash === 'string' && options.expectedConfigHash.trim() !== '';
        if (!hasPlanHash && !hasConfigHash) {
          return { type: 'conflict', message: '缺少启动校验信息或页面配置已过期，请刷新核对后再启动。' };
        }
        if (hasPlanHash) {
          const currentPlan = buildPlanForRequest({ trigger: 'single', profileId: id, dryRun: target.dryRun });
          if (currentPlan.planHash !== options.expectedPlanHash) {
            return { type: 'conflict', message: '执行计划已变化（干跑/实跑、站点、账号、目标或换课授权已改动），请刷新重新核对。' };
          }
        }
        if (hasConfigHash && typeof executionPlan.computeProfileConfigHash === 'function') {
          const currentCfgHash = executionPlan.computeProfileConfigHash(target, templateFingerprint(target) + '\n' + String(target.sessionOrigin || ''));
          if (currentCfgHash !== options.expectedConfigHash) {
            return { type: 'conflict', message: '档案关键配置或查询模板已变化（干跑/实跑、站点、账号、目标、模板或换课授权已改动），请刷新重新核对。' };
          }
        }
        if (typeof options.expectedDryRun === 'boolean' && options.expectedDryRun !== Boolean(target.dryRun)) {
          return { type: 'conflict', message: '干跑/实跑状态已在其他页面变更，已阻止本次启动，请刷新核对。' };
        }
        if (scheduled.has(id)) {
          return { type: 'conflict', message: '该账号已有任务在排队中，请先停止或等待排队任务完成。' };
        }
        if (getHold(target)) return { type: 'error', message: '该账号处于保护暂停，请先核实原因并解除保护。' };
        const ledgerSafety = inspectProfileLedgerSafety(target);
        if (!ledgerSafety.ok) return { type: 'locked', message: ledgerSafety.error };
        if (runtimeInfo(target).verifying) return { type: 'error', message: '该账号正在等待人工验证，请先处理验证窗口。' };
        const targetIssue = teachingClassIssue(target);
        if (targetIssue) return { type: 'error', message: targetIssue };
        const entryIssue = selectionEntryIssue(target);
        if (entryIssue) return { type: 'error', message: entryIssue };
        const needsInitialization = !hasUsableSession(target) || !hasCapturedTemplate(target);
        if (needsInitialization) return { type: 'init', profile: target };
        if (running.has(id)) return { type: 'started' };
        if (inspectors.has(id) || openingInspectors.has(id)) {
          await closeInspection(id);
          if (running.has(id)) return { type: 'started' };
        }
        start(target);
        return { type: 'started' };
      });
      if (outcome.type === 'missing') return send(res, 404, { error: '找不到账号档案' });
      if (outcome.type === 'locked') return send(res, 423, { error: outcome.message });
      if (outcome.type === 'conflict') return send(res, 409, { error: outcome.message });
      if (outcome.type === 'error') return send(res, 400, { error: outcome.message });
      if (outcome.type === 'init') {
        const result = await openSelectionPage(outcome.profile);
        return send(res, 200, {
          ok: true,
          initializing: true,
          message: '该档案尚未完成登录会话或查询初始化。已打开选课页，请完成登录；程序会自动尝试查询。若仍提示手动查询，请在选课页面点一次查询。',
          ...result
        });
      }
      return send(res, 200, { ok: true });
    }
    if (req.method === 'POST' && parts.length === 4 && parts[3] === 'stop') {
      const stopRes = await stop(id);
      await closeInspection(id, { markRouteStopped: true });
      const flags = inspectStopLedgerFlags(profile);
      if (stopRes && stopRes.stopped === false) {
        return send(res, 409, { ok: false, stopped: false, ...flags, error: stopRes.error || '停止未确认，请重试。' });
      }
      return send(res, 200, { ok: true, stopped: true, ...flags });
    }
    if (req.method === 'GET' && parts.length === 4 && parts[3] === 'logs') return send(res, 200, { logs: logs(id) });
    send(res, 404, { error: '未找到接口' });
  } catch (e) {
    const msg = e && e.message ? String(e.message) : String(e || '操作失败');
    if ((e && e.code === 'DATA_CORRUPTED') || /profiles\.json\.bak|档案数据文件|无法读取档案数据/.test(msg)) {
      return send(res, 500, { error: msg, code: 'DATA_CORRUPTED' });
    }
    send(res, e && e.statusCode || 400, { error: msg });
  }
});

function openLocalBrowser(targetUrl) {
  if (process.env.DASHBOARD_NO_BROWSER === '1') return;
  const m = /^http:\/\/127\.0\.0\.1:(\d+)\/?$/.exec(String(targetUrl || ''));
  const portNum = m ? Number(m[1]) : 0;
  if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) return;
  try {
    const child = spawn('rundll32.exe', ['url.dll,FileProtocolHandler', targetUrl], {
      detached: true, stdio: 'ignore', windowsHide: true
    });
    if (child && typeof child.on === 'function') {
      child.on('error', () => {
        try {
          const fb = spawn('cmd.exe', ['/c', 'start', '', targetUrl], {
            detached: true, stdio: 'ignore', windowsHide: true
          });
          if (fb && typeof fb.on === 'function') fb.on('error', () => {});
          if (fb && typeof fb.unref === 'function') fb.unref();
        } catch {}
      });
    }
    if (child && typeof child.unref === 'function') child.unref();
  } catch {}
}
function showLauncherErrorBox(message) {
  if (process.env.DASHBOARD_LAUNCHER_GUI !== '1' || process.env.DASHBOARD_NO_BROWSER === '1') return;
  const safeMsg = String(message || '').slice(0, 300);
  try {
    const child = spawn('powershell.exe', [
      '-NoProfile', '-WindowStyle', 'Hidden', '-Command',
      "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.MessageBox]::Show($env:DASHBOARD_ERR_MSG, 'Course dashboard') | Out-Null"
    ], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      env: { ...process.env, DASHBOARD_ERR_MSG: safeMsg }
    });
    if (child && typeof child.on === 'function') child.on('error', () => {});
    if (child && typeof child.unref === 'function') child.unref();
  } catch {}
}
if (typeof server.on === 'function') {
  server.on('error', err => {
    const msg = err && err.code === 'EADDRINUSE'
      ? `端口 ${PORT} 已被占用。请先关闭已运行的控制台，或通过环境变量 DASHBOARD_PORT 指定其他端口后重试。`
      : '控制台启动失败：' + (err && err.message || err);
    console.error(msg);
    showLauncherErrorBox(msg);
    process.exit(1);
  });
}
// 启动前通过原子锁 + HTTP 身份核验，避免同数据目录并发争用及崩溃后 PID 复用死锁。
function probeExistingInstanceHttp(port) {
  return new Promise(resolve => {
    let settled = false;
    const finish = result => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    const req = http.get({
      hostname: '127.0.0.1',
      port,
      path: '/api/runtime',
      timeout: 1500,
      headers: { Host: '127.0.0.1:' + port }
    }, res => {
      if (res.statusCode !== 200) { res.resume(); return finish({ kind: 'dead', instance: null }); }
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', c => { raw += c; if (raw.length > 262144) { req.destroy(); finish({ kind: 'dead', instance: null }); } });
      res.on('end', () => {
        try {
          const j = JSON.parse(raw);
          const inst = j && j.instance ? j.instance : null;
          finish({ kind: inst ? 'alive' : 'dead', instance: inst });
        } catch { finish({ kind: 'dead', instance: null }); }
      });
    });
    req.on('timeout', () => { req.destroy(); finish({ kind: 'timeout', instance: null }); });
    req.on('error', () => finish({ kind: 'dead', instance: null }));
  });
}
async function checkLockRecordAlive(rec) {
  if (!rec || rec.dataFingerprint !== DATA_FINGERPRINT || !rec.pid || rec.pid === process.pid || !isPidAlive(rec.pid)) {
    return null;
  }
  const isStarting = rec.state === 'starting' || !rec.port || rec.port === 0;
  const startedMs = rec.startedAt ? Date.parse(rec.startedAt) : 0;
  if (isStarting && (!startedMs || (Date.now() - startedMs) < 15000)) {
    return `当前数据目录正在由另一实例（PID ${rec.pid}）启动中，请勿重复并发启动。`;
  }
  if (Number.isInteger(rec.port) && rec.port >= 1 && rec.port <= 65535) {
    const probe = await probeExistingInstanceHttp(rec.port);
    if (probe && probe.kind === 'alive' && probe.instance && probe.instance.dataFingerprint === DATA_FINGERPRINT) {
      return `当前数据目录已被另一实例占用（端口 ${rec.port}，PID ${rec.pid}），已拒绝重复启动以防争用数据。`;
    }
    if (probe && probe.kind === 'timeout' && isPidAlive(rec.pid)) {
      return `检测到同目录实例（端口 ${rec.port}，PID ${rec.pid}）响应超时，已保守阻止重复启动，请先确认其状态。`;
    }
  }
  return null;
}
function tryAcquireInstanceLock() {
  let fd;
  let created = false;
  try {
    fd = fs.openSync(INSTANCE_LOCK_FILE, 'wx');
    created = true;
    fs.writeFileSync(fd, JSON.stringify({
      pid: process.pid,
      port: 0,
      state: 'starting',
      dataFingerprint: DATA_FINGERPRINT,
      startedAt: new Date().toISOString()
    }), 'utf8');
    instanceLockHeld = true;
    return true;
  } catch (err) {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch {}
      fd = undefined;
    }
    if (created) {
      try { fs.unlinkSync(INSTANCE_LOCK_FILE); } catch {}
    }
    if (err && err.code === 'EEXIST') return false;
    return false;
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch {}
    }
  }
}
(async () => {
  let acquired = tryAcquireInstanceLock();
  if (!acquired) {
    let lockRec = null;
    try { lockRec = JSON.parse(fs.readFileSync(INSTANCE_LOCK_FILE, 'utf8')); } catch {}
    let instRec = null;
    try { instRec = JSON.parse(fs.readFileSync(INSTANCE_FILE, 'utf8')); } catch {}
    if (!lockRec && !instRec) {
      let recentLock = false;
      try {
        const st = fs.statSync(INSTANCE_LOCK_FILE);
        recentLock = (Date.now() - st.mtimeMs) < 5000;
      } catch {}
      if (recentLock) {
        const msg = '当前数据目录正在由另一实例启动中，请勿重复并发启动。';
        console.error(msg);
        showLauncherErrorBox(msg);
        process.exit(1);
      }
    }
    for (const candidate of [lockRec, instRec]) {
      const aliveMsg = await checkLockRecordAlive(candidate);
      if (aliveMsg) {
        console.error(aliveMsg);
        showLauncherErrorBox(aliveMsg);
        process.exit(1);
      }
    }
    // 崩溃残留或 PID 被无关进程复用：通过短生命周期原子接管锁二次复核后安全接管
    const takeoverFile = INSTANCE_LOCK_FILE + '.takeover';
    const takeoverToken = crypto.randomBytes(8).toString('hex');
    let takeoverFd;
    const tryOpenTakeover = () => {
      try {
        const fd = fs.openSync(takeoverFile, 'wx');
        try { fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, token: takeoverToken, startedAt: Date.now() }), 'utf8'); } catch {}
        return fd;
      } catch { return undefined; }
    };
    takeoverFd = tryOpenTakeover();
    if (takeoverFd === undefined) {
      try {
        const tst = fs.statSync(takeoverFile);
        let tkHolder = null;
        try { tkHolder = JSON.parse(fs.readFileSync(takeoverFile, 'utf8')); } catch {}
        const tkPidAlive = Boolean(tkHolder && tkHolder.pid && tkHolder.pid !== process.pid && isPidAlive(tkHolder.pid));
        if (!tkPidAlive && (Date.now() - tst.mtimeMs) > 5000) {
          const staleTrash = takeoverFile + '.stale-' + process.pid + '-' + Date.now() + '-' + crypto.randomBytes(2).toString('hex');
          try {
            fs.renameSync(takeoverFile, staleTrash);
            try { fs.unlinkSync(staleTrash); } catch {}
          } catch {}
          takeoverFd = tryOpenTakeover();
        }
      } catch {}
    }
    if (takeoverFd === undefined) {
      const msg = '当前数据目录正在由另一实例启动中，已拒绝重复启动以防争用数据。';
      console.error(msg);
      showLauncherErrorBox(msg);
      process.exit(1);
    }
    try {
      let lockSnapRaw = null;
      let lockSnapStat = null;
      try { lockSnapStat = fs.statSync(INSTANCE_LOCK_FILE); lockSnapRaw = fs.readFileSync(INSTANCE_LOCK_FILE, 'utf8'); } catch {}
      let curLock = null;
      try { if (lockSnapRaw) curLock = JSON.parse(lockSnapRaw); } catch {}
      let curInst = null;
      try { curInst = JSON.parse(fs.readFileSync(INSTANCE_FILE, 'utf8')); } catch {}
      let aliveMsg = null;
      if (!curLock && !curInst) {
        try {
          if ((Date.now() - fs.statSync(INSTANCE_LOCK_FILE).mtimeMs) < 5000) {
            aliveMsg = '当前数据目录正在由另一实例启动中，已拒绝重复启动以防争用数据。';
          }
        } catch {}
      }
      if (!aliveMsg) {
        for (const candidate of [curLock, curInst]) {
          aliveMsg = await checkLockRecordAlive(candidate);
          if (aliveMsg) break;
        }
      }
      if (aliveMsg) {
        console.error(aliveMsg);
        showLauncherErrorBox(aliveMsg);
        process.exit(1);
      }
      let canUnlink = false;
      if (lockSnapRaw !== null && lockSnapStat) {
        try {
          const st2 = fs.statSync(INSTANCE_LOCK_FILE);
          const raw2 = fs.readFileSync(INSTANCE_LOCK_FILE, 'utf8');
          canUnlink = (st2.ino === lockSnapStat.ino && st2.mtimeMs === lockSnapStat.mtimeMs && raw2 === lockSnapRaw);
        } catch (e2) { canUnlink = Boolean(e2 && e2.code === 'ENOENT'); }
      } else {
        try { fs.statSync(INSTANCE_LOCK_FILE); canUnlink = false; }
        catch (e2) { canUnlink = Boolean(e2 && e2.code === 'ENOENT'); }
      }
      if (!canUnlink) {
        const msg = '当前数据目录正在由另一实例启动中，已拒绝重复启动以防争用数据。';
        console.error(msg); showLauncherErrorBox(msg); process.exit(1);
      }
      try { fs.unlinkSync(INSTANCE_LOCK_FILE); } catch {}
      if (!tryAcquireInstanceLock()) {
        const msg = '当前数据目录正在由另一实例启动中，已拒绝重复启动以防争用数据。';
        console.error(msg);
        showLauncherErrorBox(msg);
        process.exit(1);
      }
    } finally {
      try { fs.closeSync(takeoverFd); } catch {}
      try {
        const curTk = JSON.parse(fs.readFileSync(takeoverFile, 'utf8'));
        if (curTk && curTk.token === takeoverToken) fs.unlinkSync(takeoverFile);
      } catch {}
    }
  }
  // Localhost-only binding for personal self-use; exposing publicly or for multi-user/third-party hosting may trigger LICENSE.md restrictions (see AGENTS.md for guidance). 仅限本人本机监听，改为公网或多人托管前请先核对 LICENSE.md 与 AGENTS.md。
  server.listen(PORT, '127.0.0.1', () => {
    const addr = server.address();
    const actualPort = (addr && typeof addr === 'object' && addr.port) ? addr.port : PORT;
    try {
      const info = {
        pid: process.pid,
        port: actualPort,
        state: 'ready',
        fingerprint: INSTANCE_FINGERPRINT,
        dataFingerprint: DATA_FINGERPRINT,
        version: APP_VERSION,
        startedAt: new Date().toISOString()
      };
      writeJson(INSTANCE_FILE, info);
      const lockTmp = tempStatePath(INSTANCE_LOCK_FILE, 'ready');
      fs.writeFileSync(lockTmp, JSON.stringify(info), 'utf8');
      replaceFileSync(lockTmp, INSTANCE_LOCK_FILE);
    } catch {}
    const localUrl = `http://127.0.0.1:${actualPort}`;
    console.log(`控制台已启动：${localUrl}`);
    if (process.env.DASHBOARD_OPEN_ON_READY === '1') {
      delete process.env.DASHBOARD_OPEN_ON_READY;
      openLocalBrowser(localUrl);
    }
    scheduleSessionChecks();
  });
})();
