'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');

const ROOT = __dirname;
const PROFILES = process.env.DASHBOARD_PROFILES ? path.resolve(process.env.DASHBOARD_PROFILES) : path.join(ROOT, 'profiles');
const ENGINE = path.join(ROOT, 'engine');
const DATA = process.env.DASHBOARD_DATA ? path.resolve(process.env.DASHBOARD_DATA) : path.join(ROOT, 'profiles.json');
const PORT = Number(process.env.DASHBOARD_PORT) || 3000;
const DEFAULT_SELECTION_ENTRY = { base: '', indexPath: '', gnmkdm: '' };
const running = new Map();
const scheduled = new Map();
const inspectors = new Map();
const openingInspectors = new Map();
const MAX_MANAGED_LOG_BYTES = 256 * 1024;
const ROUTE_DISCOVERY_TIMEOUT_MS = Math.max(1000, Number(process.env.DASHBOARD_ROUTE_DISCOVERY_TIMEOUT_MS) || 120 * 1000);
const playwright = require('playwright');
const requestParams = require(path.join(ENGINE, 'lib', 'params'));

for (const dir of [PROFILES, ENGINE]) fs.mkdirSync(dir, { recursive: true });

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
function readProfilesStrict() {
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
    fs.renameSync(tmp, file);
  } catch (error) {
    try { if (fd !== undefined) fs.closeSync(fd); } catch {}
    try { fs.unlinkSync(tmp); } catch {}
    throw error;
  }
}
function replaceFileSync(temp, target) {
  try { fs.renameSync(temp, target); }
  catch {
    fs.copyFileSync(temp, target);
    try { fs.unlinkSync(temp); } catch {}
  }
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
function mutateProfiles(mutator) {
  return withProfilesLock(async () => {
    const profiles = readProfilesStrict();
    const migrated = migrateLegacyProfileIds(profiles);
    const outcome = await mutator(profiles);
    if (migrated || outcome !== false) saveProfiles(profiles);
    return outcome;
  });
}
function parseSelectionUrl(value) {
  if (typeof value !== 'string' || value.length > 2048) throw new Error('请输入完整的选课页面网址。');
  let url;
  try { url = new URL(value.trim()); } catch { throw new Error('选课页面网址无效。'); }
  const gnmkdm = url.searchParams.get('gnmkdm');
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
      !url.pathname.includes('/xsxk/') || !/\.html$/i.test(url.pathname) ||
      !gnmkdm || !/^[a-zA-Z0-9_-]{1,64}$/.test(gnmkdm)) {
    throw new Error('请输入同类系统的完整选课页网址，路径需包含 /xsxk/ 和 .html，并带有 gnmkdm 参数。');
  }
  return { base: url.origin, indexPath: url.pathname, gnmkdm };
}
function selectionUrl(entry) { return entry.base + entry.indexPath + '?gnmkdm=' + encodeURIComponent(entry.gnmkdm); }
function entryKey(profile) { return selectionUrl(profile); }
function siteOrigin(profile) { try { return new URL(profile.base).origin; } catch { return ''; } }
function hasUsableSession(profile) {
  return (!profile.sessionOrigin || profile.sessionOrigin === siteOrigin(profile)) &&
    fs.existsSync(path.join(runtimeDir(profile), 'state.json'));
}
function hasUsableCredentials(profile) {
  return !profile.credentialOrigin || profile.credentialOrigin === siteOrigin(profile);
}
function hasStaleRuntime(profile) {
  return (profile.sessionOrigin && profile.sessionOrigin !== siteOrigin(profile)) ||
    (profile.templateEntry && profile.templateEntry !== entryKey(profile));
}
function setSelectionEntry(profile, entry) {
  const oldOrigin = siteOrigin(profile);
  const oldEntry = entryKey(profile);
  const hadOrigin = Boolean(profile.base);
  const hadEntry = Boolean(profile.base && profile.indexPath && profile.gnmkdm);
  if (hadOrigin && oldOrigin !== entry.base && !profile.sessionOrigin) profile.sessionOrigin = oldOrigin;
  if (hadOrigin && oldOrigin !== entry.base && !profile.credentialOrigin) profile.credentialOrigin = oldOrigin;
  if (hadEntry && oldEntry !== selectionUrl(entry) && !profile.templateEntry) profile.templateEntry = oldEntry;
  const changed = oldEntry !== selectionUrl(entry);
  Object.assign(profile, entry);
  if (changed) {
    delete profile.loginCheck;
    delete profile.precheck;
    delete profile.templateCapture;
    delete profile.routeDiscovery;
  }
  return changed;
}
function migrateLegacyProfileIds(profiles) {
  let changed = false;
  const seenIds = new Set();
  const seenRuntime = new Set();
  const validKey = value => /^[a-zA-Z0-9_-]+$/.test(String(value || ''));
  const freshId = () => {
    let next = profileId();
    while (seenIds.has(next)) next = profileId();
    return next;
  };
  for (const profile of profiles) {
    const current = String(profile.id || '').trim();
    const runtime = String(profile.runtimeId || '').trim();
    const needsNewId = !current || current === '-' || !validKey(current) || seenIds.has(current);
    if (needsNewId) {
      const keepRuntime = validKey(runtime) && !seenRuntime.has(runtime);
      const legacyRuntime = !runtime && validKey(current) && !seenRuntime.has(current);
      if (!keepRuntime) profile.runtimeId = legacyRuntime ? current : freshId();
      profile.id = freshId();
      changed = true;
    } else if (validKey(runtime) && seenRuntime.has(runtime)) {
      profile.runtimeId = freshId();
      changed = true;
    } else if (runtime && !validKey(runtime)) {
      delete profile.runtimeId;
      changed = true;
    }
    seenIds.add(profile.id);
    seenRuntime.add(validKey(profile.runtimeId) ? profile.runtimeId : profile.id);
  }
  return changed;
}
function listProfiles() {
  return readProfilesStrict();
}
function saveProfiles(value) { writeJson(DATA, value); }
try {
  const startupProfiles = readProfilesStrict();
  if (migrateLegacyProfileIds(startupProfiles)) saveProfiles(startupProfiles);
} catch (error) {
  console.error('档案数据读取失败：' + (error && error.message || error));
}
function profileId() { return `profile-${crypto.randomUUID()}`; }
function defaultProfile(name) {
  return {
    id: profileId(), name: String(name || '新账号'),
    ...DEFAULT_SELECTION_ENTRY,
    kch: '', jxb: '', kw: '', njdm_id: '', intervalSec: 2.5, startOrder: 0, dryRun: true,
    loginUsername: '', loginPassword: ''
  };
}
function nextStartOrder(profiles) {
  let max = -1;
  for (const profile of profiles) {
    const value = Number(profile.startOrder);
    if (Number.isFinite(value)) max = Math.max(max, value);
  }
  return max + 1;
}
function runtimeDir(profileOrId) {
  let key;
  if (profileOrId && typeof profileOrId === 'object') key = profileOrId.runtimeId || profileOrId.id;
  else {
    const id = String(profileOrId || '');
    const profile = listProfiles().find(item => item.id === id);
    key = profile ? (profile.runtimeId || profile.id) : id;
  }
  key = String(key || '').trim();
  if (!/^[a-zA-Z0-9_-]+$/.test(key)) throw new Error('Invalid profile runtime key');
  return path.join(PROFILES, key);
}
const EDITABLE_PROFILE_FIELDS = new Set([
  'name', 'loginUsername', 'loginPassword', 'jxb', 'kw', 'njdm_id',
  'intervalSec', 'startOrder', 'dryRun', 'base', 'indexPath', 'gnmkdm'
]);
function updateEditableProfile(profile, updates) {
  if (!updates || typeof updates !== 'object' || Array.isArray(updates)) throw new Error('档案配置格式错误。');
  const entry = { base: profile.base, indexPath: profile.indexPath, gnmkdm: profile.gnmkdm };
  let username;
  let password;
  for (const [key, value] of Object.entries(updates)) {
    if (!EDITABLE_PROFILE_FIELDS.has(key)) continue;
    if (key === 'dryRun') {
      if (typeof value !== 'boolean') throw new Error('干跑设置格式错误。');
      profile[key] = value;
      continue;
    }
    if (key === 'intervalSec' || key === 'startOrder') {
      const number = Number(value);
      if (!Number.isFinite(number) || (key === 'intervalSec' && number < 1)) throw new Error('查询间隔或启动顺序格式错误。');
      profile[key] = number;
      continue;
    }
    if (typeof value !== 'string' || value.length > 1000) throw new Error('档案配置格式错误。');
    if (key === 'loginUsername') { username = value; continue; }
    if (key === 'loginPassword') { password = value; continue; }
    if (key === 'base') {
      if (!value && !entry.base) continue;
      let parsed;
      try { parsed = new URL(value); } catch { throw new Error('教务系统根地址无效。'); }
      if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash) throw new Error('教务系统根地址只能使用 HTTP 或 HTTPS。');
      entry.base = value.replace(/\/+$/, '');
      continue;
    }
    if (key === 'indexPath') {
      if (!value && !entry.indexPath) continue;
      if (!value.startsWith('/') || value.startsWith('//') || /[?#]/.test(value)) throw new Error('选课页面路径无效。');
      entry.indexPath = value;
      continue;
    }
    if (key === 'gnmkdm') {
      if (!value && !entry.gnmkdm) continue;
      if (!/^[a-zA-Z0-9_-]{1,64}$/.test(value)) throw new Error('功能代码格式错误。');
      entry.gnmkdm = value;
      continue;
    }
    profile[key] = value;
  }
  setSelectionEntry(profile, entry);
  if (hasUsableCredentials(profile)) {
    if (username !== undefined) profile.loginUsername = username;
    if (password) profile.loginPassword = password;
  } else if (password || (username && username !== profile.loginUsername)) {
    profile.loginUsername = username || '';
    profile.loginPassword = password || '';
    profile.credentialOrigin = siteOrigin(profile);
  }
}
function clearSensitiveRuntimeData(profileOrId) {
  const dir = runtimeDir(profileOrId);
  for (const name of ['state.json', 'templates.json', 'config.json', 'templates.json.bak', 'config.json.bak', 'grab.log', 'grab.prev.log']) {
    const file = path.join(dir, name);
    try { if (fs.existsSync(file)) fs.writeFileSync(file, '', 'utf8'); } catch {}
  }
}
function resolveKklxdm(profile) {
  if (!hasCapturedTemplate(profile)) return '';
  const templates = readJson(path.join(runtimeDir(profile), 'templates.json'), null);
  const captured = String(templates && templates.query && templates.query.kklxdm || '').trim();
  // 类别只能以网页真实 PartDisplay 请求为准，避免旧配置覆盖当前选课栏目。
  return captured;
}
function copyEngine(dir) {
  const grab = path.join(ENGINE, 'grab.js');
  const lib = path.join(ENGINE, 'lib');
  if (!fs.existsSync(grab) || !fs.existsSync(lib)) throw new Error('引擎文件缺失。请先按下方“安装/更新引擎”说明完成初始化。');
  fs.copyFileSync(grab, path.join(dir, 'grab.js'));
  fs.cpSync(lib, path.join(dir, 'lib'), { recursive: true });
}
function writeRuntime(profile, dryRunOverride) {
  const dir = runtimeDir(profile);
  fs.mkdirSync(dir, { recursive: true });
  copyEngine(dir);
  writeJson(path.join(dir, 'config.json'), {
    base: profile.base, indexPath: profile.indexPath, gnmkdm: profile.gnmkdm,
    targets: { kch: '', jxb: profile.jxb, kw: profile.kw, njdm_id: profile.njdm_id },
    intervalSec: Number(profile.intervalSec) || 2.5, kklxdm: resolveKklxdm(profile),
    dryRun: typeof dryRunOverride === 'boolean' ? dryRunOverride : Boolean(profile.dryRun), headless: false, managedLog: true, loginTimeoutMin: 5,
    login: { username: hasUsableCredentials(profile) ? String(profile.loginUsername || '') : '', password: hasUsableCredentials(profile) ? String(profile.loginPassword || '') : '' }, logFile: 'grab.log', stateFile: 'state.json', templatesFile: 'templates.json',
    notify: { webhook: '', beep: true }
  });
  return dir;
}
function selectionStatus(id) {
  const text = logs(id);
  if (/\[成功\]\s*抢课成功|\[已选\].*已在你的已选课表中/.test(text)) return '已选中';
  if (running.has(id)) return '查询中';
  return '未选中';
}
function friendlyPrecheckMessage(message) {
  const text = String(message || '').trim();
  if (!text) return '';
  if (/Unexpected end of JSON input|JSON\.parse/i.test(text)) return '教务系统没有返回完整的课程数据，请在选课页面点一次查询后再校验。';
  if (/fetch failed|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|timeout/i.test(text)) return '连接教务系统超时或失败，请检查网络后重新校验。';
  if (/[A-Za-z]{3,}/.test(text) && !/[\u4e00-\u9fff]/.test(text)) return '校验时出现系统异常，请重新登录并在选课页面点一次查询后再校验。';
  return text;
}
function sameOrigin(url, base) {
  try { return new URL(url).origin === new URL(base).origin; } catch { return false; }
}
function looksLikeLoginPage(text, url) {
  const source = String(text || '');
  let pathname = '';
  try { pathname = new URL(url).pathname; } catch {}
  return /type\s*=\s*["']password|验证码|统一身份认证|用户登录/.test(source) || /(?:^|\/)(?:login|auth|sso)(?:[\/?#]|$)/i.test(pathname);
}
function looksLikeJsonText(value) {
  const trimmed = String(value || '').trim();
  if (!trimmed) return false;
  if (trimmed.charAt(0) === '{' || trimmed.charAt(0) === '[') return true;
  try { JSON.parse(trimmed); return true; } catch { return false; }
}
function looksLikeAuthenticatedPortal(text) {
  return /退出登录|退出系统|安全退出|注销登录|\blog\s*out\b|\bsign\s*out\b/i.test(String(text || ''));
}
async function classifyUnavailableSelection(profile, fallbackMessage) {
  const login = await checkLogin(profile);
  if (login.status === '登录有效' && login.selectionAvailable === false) {
    return { status: '待开放', message: '登录会话有效；当前选课入口或课程查询暂未开放。', selectionAvailable: false };
  }
  if (login.status === '需要登录') return { status: '需要登录', message: login.message || '登录会话无效，请重新登录。' };
  return { status: '校验失败', message: fallbackMessage };
}
function routeRefreshHint(profile) {
  const result = profile.precheck;
  if (!result || result.status !== '校验失败') return '';
  if (!hasUsableSession(profile) || !hasCapturedTemplate(profile)) return '';
  return '已有登录会话和查询模板，但校验未获得可用课程数据；若学校选课页能正常进入，请点击“重新识别选课入口”。';
}
function appendProfileHistory(profile, type, status, message) {
  const history = Array.isArray(profile.history) ? profile.history : [];
  history.unshift({ at: new Date().toISOString(), type, status, message: String(message || '').slice(0, 160) });
  profile.history = history.slice(0, 8);
}
function precheckInputKey(profile) {
  return [entryKey(profile), String(profile.jxb || ''), String(profile.kw || ''), String(profile.njdm_id || '')].join('\n');
}
function queryTemplateState(profile) {
  const file = path.join(runtimeDir(profile), 'templates.json');
  if (profile.templateEntry && profile.templateEntry !== entryKey(profile)) return { status: 'stale', query: false };
  if (!fs.existsSync(file)) return { status: 'missing', query: false };
  try {
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    return { status: value && value.query ? 'ready' : 'incomplete', query: Boolean(value && value.query) };
  } catch {
    return { status: 'invalid', query: false };
  }
}
function hasCapturedTemplate(profile) { return queryTemplateState(profile).query; }
function isProfileReady(profile) {
  const precheckStatus = profile.precheck && profile.precheck.status;
  return hasCourseTarget(profile) && hasUsableSession(profile) && hasCapturedTemplate(profile) && profile.loginCheck && profile.loginCheck.status === '登录有效' && (precheckStatus === '匹配成功' || precheckStatus === '待开放');
}
function readinessLabel(profile) {
  if (!hasCourseTarget(profile)) return '缺少教学班 ID';
  if (!hasUsableSession(profile)) return '需要登录';
  if (profile.loginCheck && profile.loginCheck.status === '需要登录') return '需要登录';
  if (!hasCapturedTemplate(profile)) {
    if (profile.loginCheck && profile.loginCheck.status === '登录有效' && profile.loginCheck.selectionAvailable === false) return '等待选课开放';
    if (profile.loginCheck && profile.loginCheck.status === '检查失败') return '等待系统响应';
    return '需要初始化';
  }
  if (!profile.loginCheck || profile.loginCheck.status !== '登录有效') return '待登录检查';
  if (isProfileReady(profile)) return '可启动';
  return '待预检';
}
function normalizedRouteDiscovery(profile) {
  const route = profile.routeDiscovery;
  if (!route) return null;
  if (!route.verifiedAt && route.status === '等待真实选课查询') {
    const started = Date.parse(route.startedAt || '');
    if (!Number.isFinite(started) || Date.now() - started > ROUTE_DISCOVERY_TIMEOUT_MS) {
      return { ...route, status: '识别已超时', message: '选课入口识别已超时，请重新点击“重新识别选课入口”，并在打开的窗口里进入选课页点一次查询。' };
    }
  }
  return route;
}
function readinessDetails(profile) {
  const details = [];
  const targetIssue = teachingClassIssue(profile);
  const precheckStatus = profile.precheck && profile.precheck.status;
  if (targetIssue) details.push(targetIssue);
  if (!hasUsableSession(profile)) details.push('当前选课地址没有可复用的登录会话，请启动后完成登录。');
  else if (profile.loginCheck && profile.loginCheck.status === '需要登录') details.push(profile.loginCheck.message || '登录会话已失效，请重新登录。');
  else if (profile.loginCheck && profile.loginCheck.status === '检查失败') details.push(profile.loginCheck.message || '本地会话已保存，但暂时无法连接教务系统验证。');
  else if (!profile.loginCheck || profile.loginCheck.status !== '登录有效') details.push('尚未完成登录检查或预选校验。');
  const templateState = queryTemplateState(profile);
  if (!templateState.query) {
    if (templateState.status === 'stale') details.push('旧选课地址的查询模板已隔离，请在新选课页面查询一次。');
    else if (templateState.status === 'invalid') details.push('已保存的查询模板不完整，请打开选课页后重新查询一次。');
    else if (profile.loginCheck && profile.loginCheck.status === '登录有效' && profile.loginCheck.selectionAvailable === false) details.push('登录会话已保存；当前选课入口尚未开放，开放后再进入选课页查询一次即可完成初始化。');
    else details.push((profile.templateCapture && profile.templateCapture.message) || '尚未采集选课页面的查询参数，请完成一次选课页查询。');
  }
  if (precheckStatus === '未匹配') details.push('已查询到课程列表，但未找到与教学班 ID 完全一致的课程。');
  else if (precheckStatus === '校验失败' || precheckStatus === '异常') details.push(friendlyPrecheckMessage(profile.precheck && profile.precheck.message) || '预选校验未完成，请查看日志。');
  else if (!precheckStatus) details.push('尚未进行预选校验。');
  const routeDiscovery = normalizedRouteDiscovery(profile);
  if (routeDiscovery && !routeDiscovery.verifiedAt) details.push(routeDiscovery.message || '正在等待从真实选课查询中确认入口。');
  if (!details.length && isProfileReady(profile)) details.push('教学班 ID、登录会话、查询模板和预选状态均已就绪。');
  return details;
}
function recordPrecheckLoginState(profile, result) {
  if (result.status === '匹配成功' || result.status === '待开放' || result.status === '未匹配') {
    profile.loginCheck = { status: '登录有效', message: result.selectionAvailable === false ? '登录会话有效；选课入口暂未开放。' : '预选校验已验证选课会话。', selectionAvailable: result.selectionAvailable !== false, checkedAt: new Date().toISOString() };
    if (result.selectionAvailable === false && !hasCapturedTemplate(profile)) {
      profile.templateCapture = {
        ...(profile.templateCapture || {}),
        status: '等待选课开放',
        message: '登录会话已保存；当前选课入口尚未开放，开放后进入选课页查询一次即可。',
        updatedAt: new Date().toISOString()
      };
    }
  }
  else if (result.status === '需要登录') profile.loginCheck = { status: '需要登录', message: result.message, checkedAt: new Date().toISOString() };
  else if ((result.status === '校验失败' || result.status === '异常') && hasUsableSession(profile)) profile.loginCheck = { status: '检查失败', message: '本地登录会话已保存，但暂时无法连接教务系统验证。', checkedAt: new Date().toISOString() };
}
function profileSummary(profile) {
  const dir = runtimeDir(profile);
  const templateFile = path.join(dir, 'templates.json');
  const template = readJson(templateFile, null);
  const templateState = queryTemplateState(profile);
  const hasQueryTemplate = templateState.query;
  const { loginPassword, runtimeId, credentialOrigin, sessionOrigin, templateEntry, ...safeProfile } = profile;
  return {
    ...safeProfile,
    loginUsername: hasUsableCredentials(profile) ? profile.loginUsername : '',
    hasLoginPassword: hasUsableCredentials(profile) && Boolean(loginPassword),
    running: running.has(profile.id),
    scheduled: scheduled.has(profile.id),
    hasSession: hasUsableSession(profile),
    hasQueryTemplate,
    templateState: templateState.status,
    templateCapturedAt: hasQueryTemplate ? (template.capturedAt || fs.statSync(templateFile).mtime.toISOString()) : '',
    selectionStatus: selectionStatus(profile.id),
    precheckStatus: (profile.precheck && profile.precheck.status) || '待校验',
    precheckMessage: friendlyPrecheckMessage(profile.precheck && profile.precheck.message),
    precheckCheckedAt: (profile.precheck && profile.precheck.checkedAt) || '',
    routeRefreshHint: routeRefreshHint(profile),
    readiness: readinessLabel(profile),
    readinessDetails: readinessDetails(profile),
    templateCapture: profile.templateCapture || null,
    loginCheck: profile.loginCheck || { status: '未检测', message: '', checkedAt: '' },
    recentHistory: (Array.isArray(profile.history) ? profile.history : []).slice(0, 4),
    routeDiscovery: normalizedRouteDiscovery(profile)
  };
}
function readinessReport() {
  return listProfiles().map(profile => ({
    id: profile.id,
    name: profile.name,
    readiness: readinessLabel(profile),
    canStart: isProfileReady(profile),
    loginStatus: (profile.loginCheck && profile.loginCheck.status) || '未检测',
    precheckStatus: (profile.precheck && profile.precheck.status) || '待校验',
    precheckCheckedAt: (profile.precheck && profile.precheck.checkedAt) || '',
    details: readinessDetails(profile)
  }));
}
function send(res, code, data) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(data));
}
function body(req) {
  return new Promise((resolve, reject) => {
    const MAX_BODY_BYTES = 1024 * 1024;
    let raw = '';
    let size = 0;
    let settled = false;
    const finish = (fn, value) => { if (settled) return; settled = true; fn(value); };
    req.on('data', chunk => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        const error = new Error('请求体过大。');
        error.statusCode = 413;
        finish(reject, error);
        try { req.resume(); } catch {}
        return;
      }
      raw += chunk;
    });
    req.on('end', () => {
      if (settled) return;
      try { finish(resolve, raw ? JSON.parse(raw) : {}); }
      catch (error) { finish(reject, error); }
    });
    req.on('aborted', () => finish(reject, new Error('请求已中止。')));
    req.on('error', error => finish(reject, error));
  });
}
function logs(id) {
  const file = path.join(runtimeDir(id), 'grab.log');
  try { return fs.readFileSync(file, 'utf8').slice(-18000); } catch { return ''; }
}
function utf8Tail(text, maxBytes) {
  const buffer = Buffer.from(String(text || ''), 'utf8');
  if (buffer.length <= maxBytes) return buffer.toString('utf8');
  let start = Math.max(0, buffer.length - maxBytes);
  while (start < buffer.length && (buffer[start] & 0xc0) === 0x80) start++;
  return buffer.subarray(start).toString('utf8');
}
function appendManagedLog(file, chunk) {
  const text = String(chunk).replace(/[[0-?]*[ -/]*[@-~]/g, '');
  try {
    const previousSize = fs.existsSync(file) ? fs.statSync(file).size : 0;
    if (previousSize + Buffer.byteLength(text, 'utf8') <= MAX_MANAGED_LOG_BYTES) {
      fs.appendFileSync(file, text, 'utf8');
      return;
    }
    const marker = '[日志已自动保留最近内容，避免持续运行占用磁盘空间]\n';
    const tail = fs.existsSync(file) ? utf8Tail(fs.readFileSync(file, 'utf8'), Math.floor(MAX_MANAGED_LOG_BYTES / 2)) : '';
    const next = marker + tail + utf8Tail(text, Math.floor(MAX_MANAGED_LOG_BYTES / 2));
    fs.writeFileSync(file, utf8Tail(next, MAX_MANAGED_LOG_BYTES), 'utf8');
  } catch {}
}
function normalizeTeachingClass(value) {
  return String(value || '').trim().toUpperCase().replace(/\s+/g, '');
}
function matchesTeachingClass(course, target) {
  const expected = normalizeTeachingClass(target);
  const candidates = [course.jxb_id, course.jxb, course.jxbmc]
    .map(normalizeTeachingClass);
  if (candidates.includes(expected)) return true;
  const compact = expected.replace(/^\([^)]*\)-?/, '');
  const pieces = compact.match(/^([^-]+)-([^-]+)$/);
  if (!pieces) return false;
  const courseCode = pieces[1];
  const classCode = pieces[2];
  const actualCourse = normalizeTeachingClass(course.kch || course.kch_id);
  const classFields = [course.jxb_id, course.jxb, course.jxbmc].map(normalizeTeachingClass);
  return actualCourse === courseCode && classFields.some(value =>
    value === classCode || value.endsWith('-' + classCode)
  );
}
function matchesProfileCourse(course, profile) {
  const splitValues = value => String(value || '').split(/[,;\uFF0C\r\n]+/).map(item => item.trim()).filter(Boolean);
  const grades = splitValues(profile.njdm_id);
  const courseGrade = String(course.njdm_id || '').trim();
  if (grades.length && courseGrade && !grades.includes(courseGrade)) return false;
  const teachingClasses = splitValues(profile.jxb);
  if (!teachingClasses.some(target => matchesTeachingClass(course, target))) return false;
  const keywords = splitValues(profile.kw);
  if (!keywords.length) return true;
  return keywords.some(keyword => String(course.kcmc || '').includes(keyword) || String(course.jxbmc || '').includes(keyword));
}
function matchedTeachingClass(course, profile) {
  const targets = String(profile.jxb || '').split(/[,;\uFF0C\r\n]+/).map(item => item.trim()).filter(Boolean);
  return targets.find(target => matchesTeachingClass(course, target)) || '';
}
function teachingClassMatchEvidence(course, target) {
  const expected = normalizeTeachingClass(target);
  const fields = [
    ['jxb_id', course.jxb_id], ['jxb', course.jxb], ['jxbmc', course.jxbmc]
  ];
  const exact = fields.find(([, value]) => normalizeTeachingClass(value) === expected);
  if (exact) return '返回字段 ' + exact[0] + ' 与目标教学班 ID 完全一致（值：' + String(exact[1]) + '）';
  const compact = expected.replace(/^\([^)]*\)-?/, '');
  const parts = compact.match(/^([^-]+)-([^-]+)$/);
  if (!parts) return '返回字段与目标教学班匹配';
  const courseCode = parts[1];
  const classSuffix = parts[2];
  const classField = [['jxb_id', course.jxb_id], ['jxb', course.jxb], ['jxbmc', course.jxbmc]].find(([, value]) => {
    const normalized = normalizeTeachingClass(value);
    return normalized === classSuffix || normalized.endsWith('-' + classSuffix);
  });
  return '课程代码=' + courseCode + ' + 班号后缀=' + classSuffix + (classField ? '（返回字段 ' + classField[0] + '=' + String(classField[1]) + '）' : '');
}
function precheckMatchResult(profile, hit) {
  const target = matchedTeachingClass(hit, profile);
  const fields = [hit.jxb_id, hit.jxb, hit.jxbmc].filter(value => String(value || '').trim());
  const details = [
    '精确匹配成功',
    '目标教学班 ID: ' + target,
    '匹配依据: ' + teachingClassMatchEvidence(hit, target),
    '课程: [' + (hit.kch || hit.kch_id || '') + '] ' + (hit.kcmc || '已匹配课程')
  ];
  if (fields.length) details.push('学校返回教学班字段: ' + fields.join(' / '));
  if (String(profile.kw || '').trim()) details.push('关键词确认: ' + String(profile.kw).trim());
  if (String(profile.njdm_id || '').trim() && String(hit.njdm_id || '').trim()) details.push('年级确认: ' + String(hit.njdm_id).trim());
  return { status: '匹配成功', message: details.join(' | ') };
}
async function precheck(profile) {
  const jxb = String(profile.jxb || '').trim();
  const targetIssue = teachingClassIssue(profile);
  if (targetIssue) return { status: '教学班 ID 有误', message: targetIssue };
  const dir = runtimeDir(profile);
  const stateFile = path.join(dir, 'state.json');
  const templates = hasCapturedTemplate(profile) ? readJson(path.join(dir, 'templates.json'), null) : null;
  if (!hasUsableSession(profile)) {
    return { status: '需要登录', message: '请先启动该账号并在弹出的正方页面完成登录。' };
  }
  if (!templates || !templates.query) {
    const login = await checkLogin(profile);
    if (login.status === '登录有效') {
      return {
        status: '待开放',
        message: login.selectionAvailable === false
          ? '登录会话有效；当前选课入口暂未开放，开放后进入选课页查询一次即可完成初始化。'
          : '登录会话有效，但尚未记录课程查询参数；请在选课页查询一次后再校验。',
        selectionAvailable: login.selectionAvailable !== false
      };
    }
    if (login.status === '检查失败') return { status: '校验失败', message: login.message };
    return { status: '需要登录', message: login.message || '登录会话无效，请重新登录。' };
  }
  let context;
  try {
    context = await playwright.request.newContext({
      storageState: stateFile,
      extraHTTPHeaders: {
        Accept: 'application/json, text/javascript, */*; q=0.01',
        'X-Requested-With': 'XMLHttpRequest',
        Origin: profile.base,
        Referer: profile.base + profile.indexPath + '?gnmkdm=' + profile.gnmkdm
      }
    });
    const pageSize = Number(requestParams.QUERY_PAGE_SIZE) || 50;
    const maxPages = 10;
    const kklxdm = resolveKklxdm(profile);
    let total = 0;
    let previousSignature = '';
    for (let page = 1; page <= maxPages; page++) {
      const response = await context.post(profile.base + '/xsxk/zzxkyzb_cxZzxkYzbPartDisplay.html', {
        form: requestParams.flatten(requestParams.buildQueryParams(templates, kklxdm, page))
      });
      const text = await response.text();
      if (!response.ok()) {
        const status = response.status();
        if ([401, 403, 901].includes(status)) return { status: '需要登录', message: '登录会话无效（HTTP ' + status + '），请启动该账号重新登录。' };
        return await classifyUnavailableSelection(profile, '教务系统返回 HTTP ' + status + '。');
      }
      const trimmed = String(text || '').trim();
      if (trimmed.charAt(0) === '<') {
        if (looksLikeLoginPage(text, response.url())) return { status: '需要登录', message: '登录会话已过期，请重新登录。' };
        return await classifyUnavailableSelection(profile, '教务系统返回的不是课程数据；请在选课页查询一次后再校验。');
      }
      if (!trimmed) {
        if (page > 1) break;
        const pageResponse = await context.get(profile.base + profile.indexPath + '?gnmkdm=' + profile.gnmkdm, { timeout: 20000 });
        const pageText = await pageResponse.text();
        const looksLikeLogin = looksLikeLoginPage(pageText, pageResponse.url());
        const selectionAvailable = pageResponse.ok() && pageResponse.url().includes('/xsxk/') && !looksLikeLogin;
        if (!selectionAvailable) return await classifyUnavailableSelection(profile, '课程查询没有返回数据，请稍后重新校验。');
        return { status: '待开放', message: '教务系统暂未返回课程数据，可能尚未开放。请在选课页点一次查询后再校验。' };
      }
      let data;
      try { data = JSON.parse(trimmed); }
      catch { return await classifyUnavailableSelection(profile, '教务系统返回的不是课程数据；请在选课页查询一次后再校验。'); }
      let courses;
      if (Array.isArray(data)) courses = data;
      else if (data && typeof data === 'object' && Object.prototype.hasOwnProperty.call(data, 'tmpList')) {
        courses = Array.isArray(data.tmpList) ? data.tmpList : (data.tmpList == null ? [] : null);
      } else courses = null;
      if (!Array.isArray(courses)) {
        return await classifyUnavailableSelection(profile, '教务系统返回的数据结构无法识别；请在选课页查询一次后再校验。');
      }
      const signature = courses.length + '|' +
        String(courses[0] && (courses[0].jxb_id || courses[0].kch || '')) + '|' +
        String(courses[courses.length - 1] && (courses[courses.length - 1].jxb_id || courses[courses.length - 1].kch || ''));
      if (page > 1 && signature === previousSignature) break;
      previousSignature = signature;
      const hit = courses.find(course => matchesProfileCourse(course, profile));
      if (hit) return precheckMatchResult(profile, hit);
      total += courses.length;
      if (courses.length < pageSize) break;
    }
    if (!total) return { status: '待开放', message: '当前课程列表为空，可能尚未开放预选查询。' };
    return { status: '未匹配', message: '已查询课程列表，但未找到该教学班 ID。' };
  } catch (error) {
    return { status: '校验失败', message: '校验时出现系统异常，请重新登录并在选课页面点一次查询后再校验。' };
  } finally {
    if (context) await context.dispose();
  }
}
async function checkLogin(profile) {
  const stateFile = path.join(runtimeDir(profile), 'state.json');
  if (!hasUsableSession(profile)) return { status: '需要登录', message: '当前选课地址没有该账户的登录会话。' };
  let context;
  try {
    context = await playwright.request.newContext({ storageState: stateFile, extraHTTPHeaders: { Accept: 'text/html,application/xhtml+xml' } });
    const response = await context.get(profile.base + profile.indexPath + '?gnmkdm=' + profile.gnmkdm, { timeout: 20000 });
    const text = await response.text();
    if ([401, 403, 901].includes(response.status())) return { status: '需要登录', message: '登录会话已失效（HTTP ' + response.status() + '）。' };
    const looksLikeLogin = looksLikeLoginPage(text, response.url());
    if (looksLikeLogin) return { status: '需要登录', message: '登录会话已失效，请重新登录。' };
    const looksLikeJson = looksLikeJsonText(text);
    const looksLikeSelectionPage = response.ok() && response.url().includes('/xsxk/') && !looksLikeLogin && !looksLikeJson;
    if (looksLikeSelectionPage) return { status: '登录有效', message: '已能访问选课页面。', selectionAvailable: true };
    if (response.ok() && sameOrigin(response.url(), profile.base) && !looksLikeJson && looksLikeAuthenticatedPortal(text)) {
      return { status: '登录有效', message: '登录会话有效；选课入口暂未开放。', selectionAvailable: false };
    }
    const portalResponse = await context.get(profile.base, { timeout: 20000 });
    const portalText = await portalResponse.text();
    const portalLooksJson = looksLikeJsonText(portalText);
    if ([401, 403, 901].includes(portalResponse.status()) || looksLikeLoginPage(portalText, portalResponse.url())) {
      return { status: '需要登录', message: '登录会话已失效，请重新登录。' };
    }
    if (portalResponse.ok() && sameOrigin(portalResponse.url(), profile.base) && !portalLooksJson && looksLikeAuthenticatedPortal(portalText)) {
      return { status: '登录有效', message: '登录会话有效；选课入口暂未开放。', selectionAvailable: false };
    }
    return { status: '检查失败', message: '教务系统暂未返回可验证页面，请稍后重试。' };
  } catch {
    return { status: '检查失败', message: '暂时无法连接教务系统，请稍后重试。' };
  } finally {
    if (context) await context.dispose();
  }
}
async function checkAllLoginProfiles() {
  const all = listProfiles();
  const summary = { checked: 0, valid: 0, loginRequired: 0, failed: 0 };
  for (const profile of all) {
    const expectedEntry = entryKey(profile);
    const result = await checkLogin(profile);
    const applied = await mutateProfiles(profiles => {
      const target = profiles.find(item => item.id === profile.id);
      if (!target || entryKey(target) !== expectedEntry) return false;
      target.loginCheck = { ...result, checkedAt: new Date().toISOString() };
      if (result.status === '登录有效' && result.selectionAvailable === false && !hasCapturedTemplate(target)) {
        target.templateCapture = {
          ...(target.templateCapture || {}),
          status: '等待选课开放',
          message: '登录会话已保存；当前选课入口尚未开放，开放后进入选课页查询一次即可。',
          updatedAt: new Date().toISOString()
        };
      }
      appendProfileHistory(target, '登录检查', result.status, result.message);
      return true;
    });
    if (applied) {
      summary.checked++;
      if (result.status === '登录有效') summary.valid++;
      else if (result.status === '需要登录') summary.loginRequired++;
      else summary.failed++;
    }
    if (hasUsableSession(profile)) await new Promise(resolve => setTimeout(resolve, 250));
  }
  return summary;
}
async function precheckAllProfiles() {
  const all = listProfiles();
  const summary = { checked: 0, matched: 0, pending: 0, loginRequired: 0, failed: 0, skipped: 0 };
  for (const profile of all) {
    if (!hasCourseTarget(profile)) { summary.skipped++; continue; }
    const expectedInput = precheckInputKey(profile);
    const result = await precheck(profile);
    const applied = await mutateProfiles(profiles => {
      const target = profiles.find(item => item.id === profile.id);
      if (!target || precheckInputKey(target) !== expectedInput) return false;
      target.precheck = { ...result, checkedAt: new Date().toISOString() };
      recordPrecheckLoginState(target, result);
      appendProfileHistory(target, '预选校验', result.status, result.message);
      return true;
    });
    if (applied) {
      summary.checked++;
      if (result.status === '匹配成功') summary.matched++;
      else if (result.status === '待开放') summary.pending++;
      else if (result.status === '需要登录') summary.loginRequired++;
      else summary.failed++;
    } else {
      summary.skipped++;
    }
    await new Promise(resolve => setTimeout(resolve, 400));
  }
  return summary;
}
async function setAllDryRun(enabled) {
  const value = Boolean(enabled);
  return await mutateProfiles(profiles => {
    let updated = 0;
    for (const profile of profiles) {
      if (Boolean(profile.dryRun) !== value) updated++;
      profile.dryRun = value;
    }
    return { updated, dryRun: value };
  });
}
async function closeInspection(id, options = {}) {
  const entry = inspectors.get(id);
  inspectors.delete(id);
  if (entry) {
    if (entry.routeWaitTimer) { clearTimeout(entry.routeWaitTimer); entry.routeWaitTimer = null; }
    if (entry.discoveryTimer) { clearTimeout(entry.discoveryTimer); entry.discoveryTimer = null; }
    try { await entry.browser.close(); } catch {}
    if (options.markRouteStopped && entry.isRouteDiscovery) {
      await mutateProfiles(profiles => {
        const saved = profiles.find(item => item.id === id);
        if (!saved || !saved.routeDiscovery || saved.routeDiscovery.verifiedAt) return false;
        saved.routeDiscovery = { ...saved.routeDiscovery, status: '识别已停止', message: '浏览器已关闭，尚未记录到选课查询；请重新识别后在选课页点一次查询。', updatedAt: new Date().toISOString() };
        return true;
      }).catch(() => {});
    }
  }
}
function updateTemplateCapture(profileId, value) {
  return mutateProfiles(profiles => {
    const profile = profiles.find(item => item.id === profileId);
    if (!profile) return false;
    if (profile.templateCapture && profile.templateCapture.status === '已记录' && value.status !== '已记录') return false;
    profile.templateCapture = { ...(profile.templateCapture || {}), ...value, updatedAt: new Date().toISOString() };
    if (value.status === '已记录') {
      profile.templateEntry = entryKey(profile);
      profile.sessionOrigin = siteOrigin(profile);
      delete profile.precheck;
      if (profile.routeDiscovery && !profile.routeDiscovery.verifiedAt) delete profile.routeDiscovery;
    }
    return true;
  }).catch(() => false);
}
function updateLoginCheck(profileId, value, expectedEntry) {
  return mutateProfiles(profiles => {
    const profile = profiles.find(item => item.id === profileId);
    if (!profile) return false;
    if (expectedEntry !== undefined && entryKey(profile) !== expectedEntry) return false;
    profile.loginCheck = { ...(profile.loginCheck || {}), ...value, checkedAt: new Date().toISOString() };
    if (value.status === '登录有效') profile.sessionOrigin = siteOrigin(profile);
    if (value.status === '登录有效' && value.selectionAvailable === false && !hasCapturedTemplate(profile)) {
      profile.templateCapture = {
        ...(profile.templateCapture || {}),
        status: '等待选课开放',
        message: '登录会话已保存；当前选课入口尚未开放，开放后进入选课页查询一次即可。',
        updatedAt: new Date().toISOString()
      };
    }
    return true;
  }).catch(() => false);
}
async function pageHasLoginForm(page) {
  for (const frame of page.frames()) {
    if (looksLikeLoginPage('', frame.url())) return true;
    try {
      const found = await frame.evaluate(() => [...document.querySelectorAll('input[type="password"]')].some(element => element.isConnected && !element.disabled && String(element.type || '').toLowerCase() !== 'hidden'));
      if (found) return true;
    } catch {}
  }
  return false;
}
function persistAuthenticatedInspectorSession(entry, profile, context, stateFile, selectionAvailable) {
  if (entry.sessionPersistPromise) return entry.sessionPersistPromise;
  let promise;
  promise = (async () => {
    const page = entry.page;
    if (!page || page.isClosed()) return false;
    const currentUrl = page.url();
    if (!/^https?:/i.test(currentUrl) || !sameOrigin(currentUrl, profile.base)) return false;
    if (await pageHasLoginForm(page)) {
      entry.loginFormSeen = true;
      return false;
    }
    const hadLoginStep = entry.loginFormSeen || Boolean(entry.lastLoginFill && entry.lastLoginFill.formDetected) || hasUsableSession(profile);
    if (!hadLoginStep || looksLikeLoginPage('', currentUrl)) return false;
    const available = typeof selectionAvailable === 'boolean' ? selectionAvailable : /\/xsxk\//.test(currentUrl);
    const tempState = tempStatePath(stateFile, 'persist');
    let stateSaved = false;
    try { await context.storageState({ path: tempState }); stateSaved = true; } catch {}
    try {
      if (!stateSaved) return false;
      const applied = await mutateProfiles(profiles => {
        const target = profiles.find(item => item.id === profile.id);
        if (!target || inspectors.get(profile.id) !== entry || entryKey(target) !== entryKey(profile)) return false;
        try { replaceFileSync(tempState, stateFile); } catch { return false; }
        const now = new Date().toISOString();
        target.loginCheck = {
          status: '登录有效',
          message: available ? '登录会话已保存，并已进入选课页面。' : '登录会话已保存；选课入口暂未开放。',
          selectionAvailable: available,
          checkedAt: now
        };
        target.sessionOrigin = siteOrigin(target);
        if (available === false && !hasCapturedTemplate(target)) {
          target.templateCapture = {
            ...(target.templateCapture || {}),
            status: '等待选课开放',
            message: '登录会话已保存；当前选课入口尚未开放，开放后进入选课页查询一次即可。',
            updatedAt: now
          };
        }
        return true;
      });
      if (applied) {
        profile.sessionOrigin = siteOrigin(profile);
        entry.loginSessionCaptured = true;
      }
      return applied;
    } finally {
      try { fs.rmSync(tempState, { force: true }); } catch {}
    }
  })().finally(() => {
    if (entry.sessionPersistPromise === promise) entry.sessionPersistPromise = null;
  });
  entry.sessionPersistPromise = promise;
  return promise;
}
async function attemptAutomaticQuery(entry, profile, page) {
  if (entry.autoQueryAttempted || hasCapturedTemplate(profile)) return;
  entry.autoQueryAttempted = true;
  updateTemplateCapture(profile.id, { status: '正在尝试自动查询' });
  try {
    await page.waitForLoadState('domcontentloaded', { timeout: 15000 }).catch(() => {});
    await page.waitForTimeout(1200);
    const clicked = await page.evaluate(() => {
      const candidates = [...document.querySelectorAll('button,input[type="button"],input[type="submit"],a,[role="button"]')];
      const button = candidates.find(element => {
        const text = String(element.innerText || element.value || element.getAttribute('aria-label') || '').replace(/\s+/g, '');
        return /^(查询|查询课程|查找)$/.test(text) && !element.disabled && element.getClientRects().length > 0;
      });
      if (!button) return false;
      button.click();
      return true;
    });
    if (!clicked) {
      updateTemplateCapture(profile.id, { status: '需要手动查询', message: '没有找到可点击的“查询”按钮，请在选课页面手动点一次查询。' });
      return;
    }
    updateTemplateCapture(profile.id, { status: '已自动点击查询，等待记录' });
    const timeout = setTimeout(() => {
      try {
        const current = listProfiles().find(item => item.id === profile.id);
        if (current && !hasCapturedTemplate(current)) updateTemplateCapture(profile.id, { status: '需要手动查询', message: '自动查询没有记录到课程请求，请在选课页面手动点一次查询。' });
      } catch {}
    }, 8000);
    timeout.unref();
  } catch {
    updateTemplateCapture(profile.id, { status: '需要手动查询', message: '自动查询未完成，请在选课页面手动点一次查询。' });
  }
}
function emptyLoginFill() {
  return { attempted: false, filled: false, submitted: false, formDetected: false, captchaDetected: false };
}
async function fillSavedLogin(page, profile, options = {}) {
  const username = hasUsableCredentials(profile) ? String(profile.loginUsername || '').trim() : '';
  const password = hasUsableCredentials(profile) ? String(profile.loginPassword || '') : '';
  if (!username || !password) return emptyLoginFill();
  const maxAttempts = Math.max(1, Math.min(180, Number(options.maxAttempts) || 16));
  const autoSubmit = Boolean(options.autoSubmit);
  const loginText = String.fromCharCode(0x767b, 0x5f55);
  let formDetected = false;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    let loginFrame = null;
    for (const frame of page.frames()) {
      if (!sameOrigin(frame.url(), profile.base)) continue;
      try {
        const result = await frame.evaluate(({ username, password }) => {
          const visible = element => Boolean(element && !element.disabled && element.getClientRects().length);
          const usable = element => Boolean(element && element.isConnected && !element.disabled && String(element.type || '').toLowerCase() !== 'hidden');
          const pick = selectors => {
            const candidates = selectors.flatMap(selector => [...document.querySelectorAll(selector)]);
            return candidates.find(visible) || candidates.find(usable) || null;
          };
          const passwordInput = pick([
            '#mm', '#password', '#pwd', '#passWord',
            'input[autocomplete="current-password"]', 'input[type="password"]',
            'input[name*="password" i]', 'input[name*="pwd" i]',
            'input[id*="password" i]', 'input[id*="pwd" i]'
          ]);
          const passwordInputs = [...document.querySelectorAll('input[type="password"]')].filter(usable);
          if (passwordInput && passwordInputs.length > 1) return { filled: false, formDetected: true };
          const usernameInput = pick([
            'input[name="yhm"]', 'input[name="username"]', 'input[name="userName"]',
            'input[id="yhm"]', 'input[id="username"]', 'input[id="userName"]', 'input[id="account"]',
            'input[autocomplete="username"]', 'input[name*="username" i]', 'input[id*="username" i]',
            'input[name*="account" i]', 'input[id*="account" i]',
            'input[placeholder*="用户名"]', 'input[placeholder*="账号"]', 'input[placeholder*="学号"]',
            'input[type="text"]', 'input[type="tel"]', 'input:not([type]):not([disabled])'
          ]) || [...document.querySelectorAll('input')].find(element => {
            const type = String(element.type || '').toLowerCase();
            const identity = String(element.name || '') + ' ' + String(element.id || '') + ' ' + String(element.placeholder || '');
            return usable(element) && !['hidden', 'password', 'submit', 'button', 'checkbox', 'radio'].includes(type) && !/(验证码|yzm|captcha)/i.test(identity);
          });
          if (!passwordInput || !usernameInput) return { filled: false, formDetected: Boolean(passwordInput) };
          const setValue = (input, value) => {
            const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
            if (descriptor && descriptor.set) descriptor.set.call(input, value); else input.value = value;
            input.dispatchEvent(new Event('input', { bubbles: true }));
            input.dispatchEvent(new Event('change', { bubbles: true }));
            input.dispatchEvent(new Event('blur', { bubbles: true }));
          };
          setValue(usernameInput, username);
          setValue(passwordInput, password);
          return { filled: true, formDetected: true };
        }, { username, password });
        formDetected = formDetected || result.formDetected;
        if (result.filled) { loginFrame = frame; break; }
      } catch {}
    }
    if (!loginFrame) {
      // A valid session normally lands directly on /xsxk/ and has no login form.
      // Do not make that common path wait through the full login-form timeout.
      if (attempt > 0 && page.frames().some(frame => /\/xsxk\//.test(frame.url()))) break;
      await page.waitForTimeout(420);
      continue;
    }
    await page.waitForTimeout(520);
    try {
      const captchaDetected = await loginFrame.evaluate(() => {
        const visible = element => Boolean(element && !element.disabled && element.getClientRects().length);
        const selectors = [
          '#yzm', 'input[name*="yzm"]', 'input[id*="yzm"]',
          'input[placeholder*="验证码"]', 'input[name*="captcha" i]', 'input[id*="captcha" i]'
        ];
        return selectors.some(selector => visible(document.querySelector(selector)));
      });
      // Submitting without the CAPTCHA often reloads the page and clears the
      // credentials, which makes a successful fill look like it never happened.
      if (captchaDetected || !autoSubmit) {
        return { attempted: true, filled: true, submitted: false, formDetected: true, captchaDetected };
      }
      const submitted = await loginFrame.evaluate(loginText => {
        const visible = element => Boolean(element && !element.disabled && element.getClientRects().length);
        const controls = [...document.querySelectorAll('button,input[type="submit"],input[type="button"],a[role="button"]')];
        const submit = controls.find(element => {
          const text = String(element.innerText || element.value || element.getAttribute('aria-label') || '').replace(/\s+/g, '');
          return visible(element) && (text === loginText || /^login$/i.test(text));
        });
        if (submit) { submit.click(); return true; }
        const form = document.querySelector('form');
        if (form && typeof form.requestSubmit === 'function') { form.requestSubmit(); return true; }
        return false;
      }, loginText);
      return { attempted: true, filled: true, submitted, formDetected: true, captchaDetected: false };
    } catch {}
    return { attempted: true, filled: true, submitted: false, formDetected: true, captchaDetected: false };
  }
  return { attempted: true, filled: false, submitted: false, formDetected, captchaDetected: false };
}
function beginSavedLoginFill(entry, page, profile, options = {}) {
  if (entry.loginFillPromise) return entry.loginFillPromise;
  let promise;
  promise = fillSavedLogin(page, profile, options)
    .then(result => {
      entry.lastLoginFill = result;
      if (result.formDetected) entry.loginFormSeen = true;
      return result;
    })
    .finally(() => {
      if (entry.loginFillPromise === promise) entry.loginFillPromise = null;
    });
  entry.loginFillPromise = promise;
  return promise;
}
function friendlyPageOpenWarning(error) {
  const message = String(error && error.message || error || '');
  if (/TIMED_OUT|Timeout/i.test(message)) {
    return '页面已打开，但连接教务系统超时。请确认校园网或 VPN 可用，在页面中刷新后再点击“启动”重试自动填充。';
  }
  if (/NAME_NOT_RESOLVED|ENOTFOUND/i.test(message)) {
    return '页面已打开，但暂时无法解析教务系统地址。请检查网络连接后刷新页面，再点击“启动”重试。';
  }
  if (/CONNECTION_REFUSED|ECONNREFUSED/i.test(message)) {
    return '页面已打开，但教务系统拒绝连接。请稍后刷新页面，再点击“启动”重试。';
  }
  return '页面已打开，但暂时无法连接教务系统。请检查网络后刷新页面，再点击“启动”重试。';
}
async function navigateWithSavedLogin(entry, profile, targetUrl) {
  const page = entry.page;
  const hasCredentials = hasUsableCredentials(profile) && Boolean(String(profile.loginUsername || '').trim() && String(profile.loginPassword || ''));
  const navigation = await page.goto(targetUrl, { timeout: 45000, waitUntil: 'domcontentloaded' })
    .then(() => ({ ok: true, warning: '' }))
    .catch(error => ({ ok: false, warning: friendlyPageOpenWarning(error) }));
  let loginFill = entry.lastLoginFill || emptyLoginFill();
  if (hasCredentials && navigation.ok) {
    loginFill = await beginSavedLoginFill(entry, page, profile, { maxAttempts: 36, autoSubmit: false });
  } else if (hasCredentials) {
    // A failed navigation should not block the dashboard for another minute.
    // Keep a background watcher so a manual refresh can still be filled.
    beginSavedLoginFill(entry, page, profile, { maxAttempts: 180, autoSubmit: false }).catch(() => {});
  }
  entry.navigationWarning = navigation.warning;
  return { warning: navigation.warning, loginFill };
}
function loginFillResult(loginFill) {
  return {
    loginAutoFilled: loginFill.filled,
    loginAutoSubmitted: loginFill.submitted,
    loginCaptchaDetected: loginFill.captchaDetected,
    loginHint: loginFill.formDetected && !loginFill.filled ? '\u8fd9\u4e2a\u6559\u52a1\u767b\u5f55\u9875\u672a\u8bc6\u522b\u5230\u5e10\u53f7\u8f93\u5165\u6846\uff0c\u8bf7\u624b\u52a8\u767b\u5f55\u3002' : ''
  };
}
function prepareCapturedTemplates(profile, templates, query, overwriteCtx) {
  const store = templates && typeof templates === 'object' ? templates : {};
  if (store.query && String(store.query.kklxdm || '') !== String(query.kklxdm || '')) {
    delete store.ctx;
    delete store.submit;
    delete store.xkkz;
  }
  store.query = { ...query };
  if (query.bh_id && (overwriteCtx || !store.ctx)) store.ctx = { ...query };
  store.capturedAt = new Date().toISOString();
  return store;
}
async function openSelectionPageInternal(profile) {
  const currentProfile = listProfiles().find(item => item.id === profile.id);
  if (!currentProfile || entryKey(currentProfile) !== entryKey(profile)) throw new Error('选课地址已变更，请重新点击“启动”。');
  const existing = inspectors.get(profile.id);
  if (existing) {
    if (existing.page && !existing.page.isClosed()) {
      try { await existing.page.bringToFront(); } catch {}
      if (!/^https?:/i.test(existing.page.url())) {
        const reopened = await navigateWithSavedLogin(existing, profile, profile.base + profile.indexPath + '?gnmkdm=' + profile.gnmkdm + '&layout=default');
        return { opened: true, alreadyOpen: true, warning: reopened.warning, ...loginFillResult(reopened.loginFill) };
      }
      const loginFill = await beginSavedLoginFill(existing, existing.page, profile, { maxAttempts: 36, autoSubmit: false });
      const warning = existing.navigationWarning || '';
      existing.navigationWarning = '';
      return { opened: true, alreadyOpen: true, warning, ...loginFillResult(loginFill) };
    }
    await closeInspection(profile.id);
  }
  const stateFile = path.join(runtimeDir(profile), 'state.json');
  fs.mkdirSync(runtimeDir(profile), { recursive: true });
  const browser = await playwright.chromium.launch({ headless: process.env.DASHBOARD_TEST_HEADLESS === '1' });
  const currentAfterLaunch = listProfiles().find(item => item.id === profile.id);
  if (!currentAfterLaunch || entryKey(currentAfterLaunch) !== entryKey(profile)) {
    try { await browser.close(); } catch {}
    throw new Error('选课地址已变更，请重新点击“启动”。');
  }
  const entry = { browser, page: null, autoQueryAttempted: false, loginFillPromise: null, sessionPersistPromise: null, loginFormSeen: false, loginSessionCaptured: false, lastLoginFill: emptyLoginFill(), navigationWarning: '' };
  inspectors.set(profile.id, entry);
  browser.on('disconnected', () => {
    if (inspectors.get(profile.id) === entry) inspectors.delete(profile.id);
  });
  try {
    const context = await browser.newContext(hasUsableSession(profile) ? { storageState: stateFile } : {});
    const page = await context.newPage();
    entry.page = page;
    page.on('domcontentloaded', () => {
      if (inspectors.get(profile.id) !== entry) return;
      beginSavedLoginFill(entry, page, profile, { maxAttempts: 24, autoSubmit: false }).catch(() => {});
      const sessionTimer = setTimeout(() => persistAuthenticatedInspectorSession(entry, profile, context, stateFile).catch(() => {}), 900);
      sessionTimer.unref();
    });
    let lastSessionSave = 0;
    const persistLoginSession = () => {
      if (Date.now() - lastSessionSave < 800) return;
      lastSessionSave = Date.now();
      persistAuthenticatedInspectorSession(entry, profile, context, stateFile, true).catch(() => {});
    };
    page.on('framenavigated', frame => {
      if (frame === page.mainFrame() && sameOrigin(frame.url(), profile.base) && /\/xsxk\//.test(frame.url())) {
        persistLoginSession();
        if (!hasCapturedTemplate(profile)) setTimeout(() => attemptAutomaticQuery(entry, profile, page), 200).unref();
      }
    });
    page.on('response', response => {
      if (sameOrigin(response.url(), profile.base) && /\/xsxk\//.test(response.url()) && response.ok()) persistLoginSession();
      else if (entry.loginFormSeen && response.ok() && sameOrigin(response.url(), profile.base)) {
        const sessionTimer = setTimeout(() => persistAuthenticatedInspectorSession(entry, profile, context, stateFile).catch(() => {}), 500);
        sessionTimer.unref();
      }
    });
    context.on('request', async request => {
      try {
        if (inspectors.get(profile.id) !== entry) return;
        if (!sameOrigin(request.url(), profile.base) || !/PartDisplay/.test(request.url()) || !request.postData()) return;
        const query = requestParams.qsParse(request.postData());
        const expectedEntry = entryKey(profile);
        const tempState = tempStatePath(stateFile, 'capture');
        let stateSaved = false;
        try { await context.storageState({ path: tempState }); stateSaved = true; } catch {}
        try {
          await mutateProfiles(profiles => {
            const saved = profiles.find(item => item.id === profile.id);
            if (!saved || inspectors.get(profile.id) !== entry || entryKey(saved) !== expectedEntry) return false;
            const templatesFile = path.join(runtimeDir(saved), 'templates.json');
            const templates = hasCapturedTemplate(saved) ? (readJson(templatesFile, {}) || {}) : {};
            prepareCapturedTemplates(saved, templates, query, false);
            writeJson(templatesFile, templates);
            if (stateSaved) {
              try { replaceFileSync(tempState, stateFile); saved.sessionOrigin = siteOrigin(saved); } catch {}
            }
            saved.templateEntry = entryKey(saved);
            saved.templateCapture = { status: '已记录', message: '已自动记录选课页面的查询参数。', updatedAt: new Date().toISOString() };
            delete saved.precheck;
            if (saved.routeDiscovery && !saved.routeDiscovery.verifiedAt) delete saved.routeDiscovery;
            return true;
          });
        } finally {
          try { fs.rmSync(tempState, { force: true }); } catch {}
        }
      } catch {}
    });
    const opened = await navigateWithSavedLogin(entry, profile, profile.base + profile.indexPath + '?gnmkdm=' + profile.gnmkdm + '&layout=default');
    let warning = opened.warning;
    const loginFill = opened.loginFill;
    try {
      const finalUrl = new URL(page.url());
      const finalCode = finalUrl.searchParams.get('gnmkdm');
      if (finalUrl.pathname.includes('/xsxk/') && finalCode && (finalUrl.pathname !== profile.indexPath || finalCode !== profile.gnmkdm)) {
        warning = '学校当前选课页面的路径或功能代码与已保存记录不同。请点击“重新识别选课入口”，进入该页面后再点一次查询。';
      }
    } catch {}
    return { opened: true, warning, ...loginFillResult(loginFill) };
  } catch (error) {
    await closeInspection(profile.id);
    throw error;
  }
}
async function openSelectionPage(profile) {
  const pending = openingInspectors.get(profile.id);
  if (pending) {
    const result = await pending;
    return { ...result, opened: true, alreadyOpen: true };
  }
  const opening = openSelectionPageInternal(profile);
  openingInspectors.set(profile.id, opening);
  try {
    return await opening;
  } finally {
    openingInspectors.delete(profile.id);
  }
}
async function discoverSelectionRoute(profile) {
  const expectedEntry = entryKey(profile);
  const currentProfile = listProfiles().find(item => item.id === profile.id);
  if (!currentProfile || entryKey(currentProfile) !== expectedEntry) throw new Error('选课地址已变更，请重新识别选课入口。');
  await closeInspection(profile.id);
  const marked = await mutateProfiles(profiles => {
    const savedProfile = profiles.find(item => item.id === profile.id);
    if (!savedProfile || entryKey(savedProfile) !== expectedEntry) return false;
    savedProfile.routeDiscovery = { status: '等待真实选课查询', startedAt: new Date().toISOString() };
    return true;
  });
  if (!marked) throw new Error('选课地址已变更，请重新识别选课入口。');
  const stateFile = path.join(runtimeDir(profile), 'state.json');
  fs.mkdirSync(runtimeDir(profile), { recursive: true });
  let routeWaitTimer = null;
  let discoveryTimer = null;
  let entry = null;
  const clearDiscoveryTimers = () => {
    if (routeWaitTimer) { clearTimeout(routeWaitTimer); routeWaitTimer = null; }
    if (discoveryTimer) { clearTimeout(discoveryTimer); discoveryTimer = null; }
    if (entry) { entry.routeWaitTimer = null; entry.discoveryTimer = null; }
  };
  let browser = null;
  try {
    browser = await playwright.chromium.launch({ headless: process.env.DASHBOARD_TEST_HEADLESS === '1' });
    const currentAfterLaunch = listProfiles().find(item => item.id === profile.id);
    if (!currentAfterLaunch || entryKey(currentAfterLaunch) !== expectedEntry) {
      try { await browser.close(); } catch {}
      throw new Error('选课地址已变更，请重新识别选课入口。');
    }
    entry = { browser, page: null, loginFillPromise: null, sessionPersistPromise: null, loginFormSeen: false, loginSessionCaptured: false, lastLoginFill: emptyLoginFill(), navigationWarning: '', routeWaitTimer: null, discoveryTimer: null, isRouteDiscovery: true };
    inspectors.set(profile.id, entry);
    browser.on('disconnected', () => {
      const isCurrent = inspectors.get(profile.id) === entry;
      if (isCurrent) inspectors.delete(profile.id);
      clearDiscoveryTimers();
      if (!isCurrent) return;
      mutateProfiles(profiles => {
        const saved = profiles.find(item => item.id === profile.id);
        if (!saved || entryKey(saved) !== expectedEntry || !saved.routeDiscovery || saved.routeDiscovery.verifiedAt) return false;
        saved.routeDiscovery = { ...saved.routeDiscovery, status: '识别已停止', message: '浏览器已关闭，尚未记录到选课查询；请重新识别后在选课页点一次查询。', updatedAt: new Date().toISOString() };
        return true;
      }).catch(() => {});
    });
    discoveryTimer = setTimeout(() => {
      discoveryTimer = null;
      if (entry) entry.discoveryTimer = null;
      if (inspectors.get(profile.id) !== entry) return;
      mutateProfiles(profiles => {
        const saved = profiles.find(item => item.id === profile.id);
        if (!saved || entryKey(saved) !== expectedEntry || !saved.routeDiscovery || saved.routeDiscovery.verifiedAt) return false;
        if (saved.routeDiscovery.status !== '等待真实选课查询') return false;
        saved.routeDiscovery = { ...saved.routeDiscovery, status: '识别已超时', message: '选课入口识别已超时，请重新点击“重新识别选课入口”，并在打开的窗口里进入选课页点一次查询。', updatedAt: new Date().toISOString() };
        return true;
      }).catch(() => {});
    }, ROUTE_DISCOVERY_TIMEOUT_MS);
    discoveryTimer.unref();
    entry.discoveryTimer = discoveryTimer;
    const context = await browser.newContext(hasUsableSession(profile) ? { storageState: stateFile } : {});
    const page = await context.newPage();
    entry.page = page;
    let discovered = false;
    let candidate = null;
    const recordRoute = url => {
      let target;
      try { target = new URL(url); } catch { return; }
      if (!sameOrigin(url, profile.base)) return;
      const code = target.searchParams.get('gnmkdm');
      if (!code || !target.pathname.includes('/xsxk/')) return;
      candidate = { indexPath: target.pathname, gnmkdm: code };
    };
    const armRouteWait = () => {
      if (!candidate || routeWaitTimer) return;
      routeWaitTimer = setTimeout(() => {
        routeWaitTimer = null;
        if (entry) entry.routeWaitTimer = null;
        if (inspectors.get(profile.id) !== entry) return;
        mutateProfiles(profiles => {
          const saved = profiles.find(item => item.id === profile.id);
          if (!saved || entryKey(saved) !== expectedEntry || !saved.routeDiscovery || saved.routeDiscovery.verifiedAt || saved.routeDiscovery.status !== '等待真实选课查询') return false;
          saved.routeDiscovery = { ...saved.routeDiscovery, status: '需要手动查询', message: '已进入选课页，但尚未记录到课程查询；请点一次查询。', updatedAt: new Date().toISOString() };
          return true;
        }).catch(() => {});
      }, 15000);
      routeWaitTimer.unref();
      if (entry) entry.routeWaitTimer = routeWaitTimer;
    };
    const attachPage = targetPage => {
      if (targetPage === page) {
        targetPage.on('domcontentloaded', () => {
          if (inspectors.get(profile.id) !== entry) return;
          beginSavedLoginFill(entry, targetPage, profile, { maxAttempts: 24, autoSubmit: false }).catch(() => {});
          const sessionTimer = setTimeout(() => persistAuthenticatedInspectorSession(entry, profile, context, stateFile).catch(() => {}), 900);
          sessionTimer.unref();
        });
      }
      targetPage.on('framenavigated', frame => {
        if (frame !== targetPage.mainFrame() || inspectors.get(profile.id) !== entry) return;
        recordRoute(frame.url());
        armRouteWait();
      });
    };
    attachPage(page);
    context.on('page', targetPage => { if (targetPage !== page) attachPage(targetPage); });
    context.on('response', response => {
      if (inspectors.get(profile.id) !== entry) return;
      if (!response.ok() || !sameOrigin(response.url(), profile.base)) return;
      const sessionTimer = setTimeout(() => persistAuthenticatedInspectorSession(entry, profile, context, stateFile, /\/xsxk\//.test(response.url()) ? true : undefined).catch(() => {}), 500);
      sessionTimer.unref();
    });
    const saveCandidate = async query => {
      if (discovered || !candidate || inspectors.get(profile.id) !== entry) return;
      discovered = true;
      clearDiscoveryTimers();
      const route = { ...candidate };
      const tempState = tempStatePath(stateFile, 'discover');
      let stateSaved = false;
      try { await context.storageState({ path: tempState }); stateSaved = true; } catch {}
      try {
        await mutateProfiles(profiles => {
          const saved = profiles.find(item => item.id === profile.id);
          if (!saved || inspectors.get(profile.id) !== entry || entryKey(saved) !== expectedEntry) return false;
          setSelectionEntry(saved, { base: saved.base, ...route });
          const templatesFile = path.join(runtimeDir(saved), 'templates.json');
          const templates = hasCapturedTemplate(saved) ? (readJson(templatesFile, {}) || {}) : {};
          prepareCapturedTemplates(saved, templates, query, true);
          writeJson(templatesFile, templates);
          if (stateSaved) {
            try { replaceFileSync(tempState, stateFile); saved.sessionOrigin = siteOrigin(saved); } catch {}
          }
          saved.templateEntry = entryKey(saved);
          saved.templateCapture = { status: '已记录', message: '已记录当前选课入口的查询参数。', updatedAt: new Date().toISOString() };
          saved.routeDiscovery = {
            status: '入口已确认', verifiedAt: new Date().toISOString(),
            indexPath: route.indexPath, gnmkdm: route.gnmkdm, kklxdm: String(query.kklxdm)
          };
          delete saved.precheck;
          return true;
        });
      } finally {
        try { fs.rmSync(tempState, { force: true }); } catch {}
      }
      try {
        await page.evaluate(text => {
          const old = document.getElementById('__course_route_notice'); if (old) old.remove();
          const notice = document.createElement('div'); notice.id = '__course_route_notice';
          notice.style.cssText = 'position:fixed;z-index:2147483647;right:16px;top:16px;display:grid;grid-template-columns:1fr auto;gap:10px;align-items:start;max-width:min(390px,calc(100vw - 32px));padding:13px 10px 13px 15px;background:linear-gradient(135deg,#1677ff,#125fc8);color:#fff;border:1px solid #78b1ff;border-radius:14px;font:14px system-ui,sans-serif;box-shadow:0 14px 34px #123f7a55;opacity:0;transform:translate3d(0,-12px,0) scale(.985);transition:opacity .28s cubic-bezier(.22,1,.36,1),transform .28s cubic-bezier(.22,1,.36,1);will-change:opacity,transform';
          const label = document.createElement('div'); label.textContent = text; label.style.cssText = 'line-height:1.5;word-break:break-word';
          const close = document.createElement('button'); close.type = 'button'; close.textContent = '×'; close.setAttribute('aria-label','关闭提示'); close.style.cssText = 'width:26px;height:26px;margin:-3px -2px 0 0;padding:0;border:0;border-radius:50%;background:transparent;color:#fff;font:20px/24px sans-serif;cursor:pointer';
          notice.append(label, close); document.body.appendChild(notice);
          let closed = false; let autoTimer = 0; const dismiss = () => { if (closed) return; closed = true; clearTimeout(autoTimer); notice.style.opacity = '0'; notice.style.transform = 'translate3d(0,-8px,0) scale(.985)'; setTimeout(() => notice.remove(), 320); };
          close.addEventListener('click', dismiss, { once:true }); requestAnimationFrame(() => { notice.style.opacity = '1'; notice.style.transform = 'translate3d(0,0,0) scale(1)'; }); autoTimer = setTimeout(dismiss, 12000);
        }, '选课入口已确认并保存：' + route.indexPath + ' · ' + route.gnmkdm);
      } catch {}
    };
    context.on('request', request => {
      try {
        if (inspectors.get(profile.id) !== entry) return;
        if (!sameOrigin(request.url(), profile.base) || !/PartDisplay/.test(request.url()) || !request.postData()) return;
        let referer = '';
        try { referer = request.headers()['referer'] || ''; } catch {}
        if (referer) { recordRoute(referer); armRouteWait(); }
        const query = requestParams.qsParse(request.postData());
        if (query.kklxdm && (query.xkxnm || query.xkxqm || query.bh_id)) saveCandidate(query).catch(() => {
          try {
            discovered = false;
            mutateProfiles(profiles => {
              const saved = profiles.find(item => item.id === profile.id);
              if (!saved || entryKey(saved) !== expectedEntry || inspectors.get(profile.id) !== entry) return false;
              saved.routeDiscovery = { status: '保存失败', message: '记录选课查询参数失败，请检查本机磁盘空间后重新识别。', updatedAt: new Date().toISOString() };
              return true;
            }).catch(() => {});
          } catch {}
        });
      } catch {}
    });
    const opened = await navigateWithSavedLogin(entry, profile, profile.base);
    return {
      opened: true,
      warning: opened.warning,
      ...loginFillResult(opened.loginFill),
      message: '请在浏览器中登录并从学校菜单进入选课页，再点一次查询；检测到真实选课请求后会自动保存入口。'
    };
  } catch (error) {
    clearDiscoveryTimers();
    if (entry && inspectors.get(profile.id) === entry) await closeInspection(profile.id);
    await mutateProfiles(profiles => {
      const saved = profiles.find(item => item.id === profile.id);
      if (!saved || entryKey(saved) !== expectedEntry || !saved.routeDiscovery || saved.routeDiscovery.verifiedAt) return false;
      saved.routeDiscovery = { ...saved.routeDiscovery, status: '识别已停止', message: '打开识别窗口失败或识别过程中断，请检查网络后重新点击“重新识别选课入口”。', updatedAt: new Date().toISOString() };
      return true;
    }).catch(() => {});
    throw error;
  }
}
function teachingClassIssue(profile) {
  const value = String(profile.jxb || '');
  if (!value.trim()) return '请填写教学班 ID 后再启动。';
  if (/\s/.test(value)) return '教学班 ID 中包含空格，请删除空格后再启动。';
  return '';
}
function selectionEntryIssue(profile) {
  if (!profile.base || !profile.indexPath || !profile.gnmkdm) return '请先粘贴完整选课页网址，并点击“解析并应用网址”。';
  return '';
}
function hasCourseTarget(profile) {
  return !teachingClassIssue(profile);
}
async function startAllProfiles(dryRun, gapSec) {
  const all = listProfiles();
  const gapMs = Math.round(Math.max(0.5, Math.min(60, Number(gapSec) || 2)) * 1000);
  let started = 0;
  let alreadyRunning = 0;
  let skipped = 0;
  const ordered = all.slice().sort((a, b) => Number(a.startOrder || 0) - Number(b.startOrder || 0));
  for (const profile of ordered) {
    if (!hasCourseTarget(profile) || hasStaleRuntime(profile) || selectionEntryIssue(profile)) { skipped++; continue; }
    if (running.has(profile.id) || scheduled.has(profile.id)) { alreadyRunning++; continue; }
    const delay = started * gapMs;
    if (delay) {
      const timer = setTimeout(() => startScheduledProfile(profile.id, dryRun, false), delay);
      scheduled.set(profile.id, timer);
    } else {
      const ok = await startLocked(profile.id, Boolean(dryRun), false);
      if (!ok) { skipped++; continue; }
    }
    started++;
  }
  return { started, alreadyRunning, skipped, gapSec: gapMs / 1000 };
}
async function startReadyProfiles(dryRun, gapSec) {
  const all = listProfiles();
  const gapMs = Math.round(Math.max(0.5, Math.min(60, Number(gapSec) || 2)) * 1000);
  let started = 0; let alreadyRunning = 0; let notReady = 0;
  for (const profile of all.slice().sort((a, b) => Number(a.startOrder) - Number(b.startOrder))) {
    if (!isProfileReady(profile)) { notReady++; continue; }
    if (running.has(profile.id) || scheduled.has(profile.id)) { alreadyRunning++; continue; }
    const delay = started * gapMs;
    if (delay) { const timer = setTimeout(() => startScheduledProfile(profile.id, dryRun, true), delay); scheduled.set(profile.id, timer); }
    else {
      const ok = await startLocked(profile.id, Boolean(dryRun), true);
      if (!ok) { notReady++; continue; }
    }
    started++;
  }
  return { started, alreadyRunning, notReady, gapSec: gapMs / 1000 };
}
function startLocked(id, dryRunOverride, requireReady) {
  return withProfilesLock(() => {
    const profiles = readProfilesStrict();
    const profile = profiles.find(item => item.id === id);
    if (!profile) return false;
    if (!hasCourseTarget(profile) || hasStaleRuntime(profile) || selectionEntryIssue(profile)) return false;
    if (requireReady && !isProfileReady(profile)) return false;
    if (running.has(id)) return false;
    start(profile, dryRunOverride);
    return true;
  });
}
async function startScheduledProfile(id, dryRun, requireReady) {
  scheduled.delete(id);
  try {
    await startLocked(id, Boolean(dryRun), requireReady);
  } catch (error) {
    const message = String(error && error.message || error);
    console.error('计划启动失败: ' + message);
    try {
      const newline = String.fromCharCode(10);
      appendManagedLog(path.join(runtimeDir(id), 'grab.log'), newline + '[控制台] 计划启动失败: ' + message + newline);
    } catch {}
  }
}
function start(profile, dryRunOverride) {
  const timer = scheduled.get(profile.id);
  if (timer) { clearTimeout(timer); scheduled.delete(profile.id); }
  if (running.has(profile.id)) return;
  const dir = writeRuntime(profile, dryRunOverride);
  const logFile = path.join(dir, 'grab.log');
  const newline = String.fromCharCode(10);
  try {
    if (fs.existsSync(logFile)) {
      const previousLog = path.join(dir, 'grab.prev.log');
      try { fs.rmSync(previousLog, { force: true }); } catch {}
      try { fs.renameSync(logFile, previousLog); } catch { try { fs.writeFileSync(logFile, '', 'utf8'); } catch {} }
    }
    fs.writeFileSync(logFile, '[控制台] 启动（' + (dryRunOverride === undefined ? (profile.dryRun ? '干跑' : '实跑') : (dryRunOverride ? '干跑' : '实跑')) + '）' + newline, 'utf8');
  } catch {}
  const env = { ...process.env, NODE_PATH: path.join(ROOT, 'node_modules') + (process.env.NODE_PATH ? ';' + process.env.NODE_PATH : ''), DASHBOARD_PARENT_PID: String(process.pid) };
  const child = spawn(process.execPath, ['grab.js'], { cwd: dir, env, windowsHide: false });
  running.set(profile.id, child);
  const append = chunk => appendManagedLog(logFile, chunk);
  child.stdout.on('data', append); child.stderr.on('data', append);
  child.on('error', e => {
    append(newline + '启动失败: ' + e.message + newline);
    if (running.get(profile.id) === child) running.delete(profile.id);
  });
  child.on('exit', (code, signal) => {
    append(newline + '[控制台] 已停止（' + (signal || ('退出码 ' + code)) + '）' + newline);
    if (running.get(profile.id) === child) running.delete(profile.id);
  });
}
function stop(id) {
  const timer = scheduled.get(id);
  if (timer) { clearTimeout(timer); scheduled.delete(id); }
  const child = running.get(id);
  if (!child) return Promise.resolve();
  return new Promise(resolve => {
    let finished = false;
    const finish = () => { if (!finished) { finished = true; resolve(); } };
    child.once('exit', finish);
    execFile('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], () => {
      setTimeout(() => { try { child.kill(); } catch {} finish(); }, 800);
    });
  });
}
async function stopAllLocalWork() {
  const ids = [...new Set([...running.keys(), ...scheduled.keys()])];
  await Promise.all(ids.map(stop));
  await Promise.all([...inspectors.keys()].map(closeInspection));
}
let gracefulShutdownStarted = false;
function gracefulShutdown() {
  if (gracefulShutdownStarted) return;
  gracefulShutdownStarted = true;
  const timeout = setTimeout(() => process.exit(0), 5000);
  timeout.unref();
  stopAllLocalWork().finally(() => process.exit(0));
}
process.once('SIGINT', gracefulShutdown);
process.once('SIGTERM', gracefulShutdown);
process.once('exit', () => {
  for (const timer of scheduled.values()) clearTimeout(timer);
  for (const child of running.values()) {
    try { execFile('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], () => {}); } catch {}
  }
  for (const entry of inspectors.values()) { try { entry.browser.close(); } catch {} }
});

const page = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>正方选课控制台</title><style>:root{color-scheme:light;--ink:#16243a;--muted:#62718a;--line:#dbe5f1;--blue:#1769d2;--blue-dark:#1158b1;--ambient-hue:0deg;--ambient-light:0%}html{background:#f4f8fd;scroll-behavior:smooth}body{position:relative;isolation:isolate;min-height:100vh;margin:0;background:transparent;color:var(--ink);font:15px/1.5 system-ui,"Microsoft YaHei",sans-serif;scroll-behavior:smooth}.ambient-background{position:fixed;z-index:0;inset:0;overflow:hidden;pointer-events:none;background:radial-gradient(circle at 12% 8%,hsl(calc(207deg + var(--ambient-hue)) 56% calc(96% + var(--ambient-light))),transparent 34rem),radial-gradient(circle at 88% 30%,hsl(calc(220deg + var(--ambient-hue)) 45% calc(97% + var(--ambient-light))),transparent 40rem),linear-gradient(145deg,hsl(calc(211deg + var(--ambient-hue)) 42% calc(97% + var(--ambient-light))),hsl(calc(200deg + var(--ambient-hue)) 38% calc(95% + var(--ambient-light))));will-change:background}.ambient-background::after{content:"张刀宋";position:fixed;top:34px;right:max(20px,calc((100vw - 1020px)/2 + 20px));opacity:.45;color:#6a87a6;font-family:STXingkai,FZShuTi,KaiTi,STKaiti,serif;font-size:49px;font-weight:600;line-height:1;letter-spacing:4px;transform:rotate(-15deg);white-space:nowrap;pointer-events:none}main{position:relative;z-index:1;max-width:1020px;margin:32px auto 56px;padding:0 20px}h1{display:flex;align-items:baseline;gap:10px;margin:0;font-size:28px;letter-spacing:-.4px}.system-mark{color:#72839b;font-size:12px;font-weight:500;letter-spacing:0;white-space:nowrap}.note{color:var(--muted);margin:8px 0 20px}.warn{background:#fff9e9c9;border:1px solid #f0d484;padding:13px 15px;border-radius:14px;margin-bottom:14px;box-shadow:0 5px 16px #9e76110c}.toolbar{position:sticky;z-index:10;top:12px;display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin:0 -8px 16px;padding:10px 8px;background:#f5f8fce6;border-bottom:1px solid #dfe8f4;backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px)}.toolbar button{margin:0}.toolbar label{display:inline-flex;align-items:center;gap:6px;margin:0;padding:8px 4px;font-size:14px;white-space:nowrap}.card{background:linear-gradient(135deg,#ffffffbd,#f3f8ff8f);border:1px solid #ffffffb8;border-radius:18px;padding:20px;margin:16px 0;box-shadow:0 8px 24px #17345d14}@supports ((backdrop-filter:blur(1px)) or (-webkit-backdrop-filter:blur(1px))){.card{backdrop-filter:blur(8px) saturate(115%);-webkit-backdrop-filter:blur(8px) saturate(115%)}}.row{display:grid;grid-template-columns:repeat(3,1fr);gap:13px}.wide{grid-column:span 3}label{display:block;font-size:13px;color:var(--muted);margin-bottom:5px}input{box-sizing:border-box;width:100%;padding:10px 11px;border:1px solid #c7d4e4;border-radius:11px;background:#ffffffd9;color:var(--ink);font:inherit;transition:border-color .18s ease,box-shadow .18s ease,background-color .18s ease}input:hover{border-color:#9eb8d6}input:focus{border-color:#4c91e9;outline:0;box-shadow:0 0 0 3px #2b7de625}input[type="checkbox"]{accent-color:var(--blue)}button{border:0;border-radius:12px;padding:10px 14px;background:linear-gradient(135deg,#2478de,#1663c5);color:#fff;font:600 14px/1.2 inherit;cursor:pointer;margin:12px 8px 0 0;box-shadow:0 4px 10px #1663c526;transition:transform .16s ease,box-shadow .16s ease,filter .16s ease}button:hover{transform:translateY(-1px);box-shadow:0 7px 16px #1663c530;filter:brightness(1.03)}button:active{transform:translateY(0) scale(.98);box-shadow:0 2px 6px #1663c522}button:focus-visible{outline:3px solid #8fc0ff;outline-offset:2px}button.secondary{background:linear-gradient(135deg,#70829b,#5b6d86);box-shadow:0 4px 10px #52657c26}button.danger{background:linear-gradient(135deg,#d45d32,#ba3d16);box-shadow:0 4px 10px #ba3d1626}pre{background:#111d2edb;color:#d5e1f0;white-space:pre-wrap;max-height:240px;overflow:auto;padding:13px 14px;border:1px solid #ffffff21;border-radius:13px;line-height:1.55;scrollbar-color:#526d8e #111d2e}pre::-webkit-scrollbar{width:10px}pre::-webkit-scrollbar-thumb{background:#526d8e;border:3px solid #111d2e;border-radius:10px}small{color:var(--muted)}.overview{margin:12px 0 16px;padding:13px 15px;border:1px solid #ffffffb8;background:#edf5ffbc;border-radius:14px;color:#1e4976;box-shadow:0 5px 16px #1c61900b}.save-state{display:block;margin:-4px 0 7px;text-align:right;font-size:13px;color:#198754}.save-state.dirty{color:#b45309}.save-state.saving{color:#1667c7}.save-state.error{color:#b91c1c}.status{display:flex;flex-wrap:wrap;align-items:center;gap:8px 10px;margin-bottom:15px;padding:12px 13px;border:1px solid #d6e3f1;border-radius:13px;background:#f8fbff;color:#36506d;font-weight:600}.status.run{border-color:#b9e2cd;background:#f2fcf6;color:#167043}.status.stop{background:#fffaf1;color:#8f5e0b}.status-primary{font-size:15px}.readiness-badge{padding:3px 8px;border-radius:999px;background:#fff0cc;color:#976000;font-size:12px}.readiness-badge.ready{background:#dff6e8;color:#147343}.login-badge{font-size:12px;color:#58708e}.readiness-grid{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:8px;margin:10px 0 7px}.readiness-item{padding:8px 10px;border:1px solid #d5e3f3;border-radius:11px;background:#ffffffa8;font-size:13px}.readiness-item strong{display:block;font-size:20px;line-height:1.15;color:#173b66}.readiness-item.ready strong{color:#167043}.readiness-item.alert strong{color:#a96008}.readiness-item.has-details{position:relative;cursor:help;border-color:#a9c8e8;background:#f2f8ff}.readiness-item.has-details::after{content:attr(data-issues);position:absolute;z-index:30;top:calc(100% + 10px);right:0;width:max-content;max-width:min(360px,calc(100vw - 48px));padding:11px 13px;border:1px solid #b9d2eb;border-radius:13px;background:linear-gradient(135deg,#f8fcffed,#e3f0fcdc);color:#254b72;font-size:12px;font-weight:500;line-height:1.55;white-space:pre-line;box-shadow:0 12px 28px #17345d2b;backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);opacity:0;transform:translate3d(0,-5px,0) scale(.98);pointer-events:none;transition:opacity .18s ease,transform .18s ease}.readiness-item.has-details::before{content:"";position:absolute;z-index:31;right:18px;top:calc(100% + 5px);width:9px;height:9px;border-top:1px solid #b9d2eb;border-left:1px solid #b9d2eb;background:#eff7ff;transform:rotate(45deg);opacity:0;transition:opacity .18s ease}.readiness-item.has-details:hover::after,.readiness-item.has-details:hover::before{opacity:1}.readiness-item.has-details:hover::after{transform:translate3d(0,0,0) scale(1)}.readiness-detail{display:block;flex-basis:100%;font-weight:500}.report-modal{position:fixed;z-index:2147483645;inset:0;display:grid;place-items:center;padding:20px;background:#10243b59;backdrop-filter:blur(4px)}.report-panel{width:min(980px,100%);max-height:min(78vh,760px);overflow:auto;padding:18px;border:1px solid #ffffffb8;border-radius:18px;background:#f8fbffed;box-shadow:0 22px 60px #10243b44}.report-head{display:flex;align-items:center;justify-content:space-between;gap:12px}.report-head h2{margin:0;font-size:19px}.report-close{margin:0}.report-table{width:100%;margin-top:14px;border-collapse:collapse;font-size:13px}.report-table th,.report-table td{padding:10px;text-align:left;vertical-align:top;border-bottom:1px solid #dce7f2}.report-table th{position:sticky;top:-18px;background:#f8fbff;color:#36506d}.report-table th:first-child,.report-table td:first-child{min-width:80px}.report-table th:nth-child(n+2):nth-child(-n+4),.report-table td:nth-child(n+2):nth-child(-n+4){min-width:64px;white-space:nowrap}.input-hint{display:block;min-height:18px;margin-top:4px;color:#a64a08;font-size:12px;font-weight:600}.input-hint:not(:empty){padding:6px 8px;border:1px solid #efbc78;border-radius:8px;background:#fff0db}.input-invalid{border-color:#d98a3d!important;box-shadow:0 0 0 3px #e6a15336}.advanced,.history{margin-top:14px;padding:10px 12px;border:1px solid #dbe6f3;border-radius:12px;background:#ffffff73}.advanced summary,.history summary{cursor:pointer;color:#486784;font-weight:600}.advanced .row{margin-top:12px}.history-list{display:grid;gap:6px;margin-top:9px}.history-item{font-size:12px;color:#5b6e84}.history-item b{color:#254c75}.actions{margin-top:2px}#toast-host{position:fixed;z-index:2147483646;top:20px;right:20px;width:min(390px,calc(100vw - 32px));display:grid;gap:10px;pointer-events:none}body.report-open #toast-host{display:none}.toast{position:relative;display:grid;grid-template-columns:1fr auto;gap:12px;align-items:start;padding:14px 12px 14px 16px;border:1px solid #8eb7e7;border-radius:16px;background:linear-gradient(135deg,#e7f2ff,#cfe4fb);color:#12385f;box-shadow:0 16px 36px #123d6a3b;opacity:0;transform:translate3d(0,-12px,0) scale(.985);transition:opacity .28s cubic-bezier(.22,1,.36,1),transform .28s cubic-bezier(.22,1,.36,1);will-change:opacity,transform;pointer-events:auto;contain:layout paint}.toast.show{opacity:1;transform:translate3d(0,0,0) scale(1)}.toast.leaving{opacity:0;transform:translate3d(0,-8px,0) scale(.985)}.toast-text{line-height:1.5;word-break:break-word}.toast-close{width:28px;height:28px;margin:-3px -2px 0 0;padding:0;border:0;border-radius:50%;background:transparent;color:#365c86;font-size:21px;line-height:26px;box-shadow:none}.toast-close:hover{background:#e7effa;color:#173b66;box-shadow:none}@media(prefers-reduced-motion:reduce){*,*::before,*::after{scroll-behavior:auto!important;transition-duration:.01ms!important;animation-duration:.01ms!important}.ambient-background{will-change:auto}.ambient-background::after{will-change:auto}}@media(max-width:760px){main{margin-top:22px;padding:0 14px}.row{grid-template-columns:1fr}.wide{grid-column:auto}.readiness-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.readiness-item:last-child{grid-column:1/-1}.toolbar{position:static;top:auto;margin:0 -6px 14px;padding:9px 6px}.toolbar label{font-size:13px}.card{padding:16px;border-radius:16px}#toast-host{top:12px;right:16px}}.selection-url{margin:16px 0;padding:14px;border:1px solid var(--line);border-radius:13px;background:#f8fbff}.selection-url-row{display:flex;gap:8px;align-items:center}.selection-url-row input{min-width:0;flex:1}.selection-url-row button{flex:none;margin:0}.selection-url small{display:block;margin-top:6px}@media(max-width:760px){.selection-url-row{flex-direction:column;align-items:stretch}.selection-url-row button{width:100%}}</style><div class="ambient-background" aria-hidden="true"></div><main><h1>正方选课控制台<span class="system-mark">基于正方系统</span></h1><p class="note">仅在本机运行 · 每个档案的登录会话、配置与日志均独立保存。</p><div class="warn">请仅管理本人或已明确授权的账号。先保持“干跑”开启，确认课程匹配完全正确后再关闭。</div><div class="toolbar"><button onclick="setAllDryRun(true)">全部开启干跑</button><button class="secondary" onclick="setAllDryRun(false)">全部取消干跑</button><button onclick="precheckAll()">批量预检</button><button class="secondary" onclick="checkLoginAll()">检查全部登录</button><button class="secondary" onclick="showReadinessReport()">开抢前检查报告</button><button onclick="startAll()">总启动</button><button onclick="startReady()">只启动已准备账户</button><label style="display:inline;font-size:14px"><input id="global-dry-run" type="checkbox" checked style="width:auto"> 总启动采用干跑</label><label style="display:inline;font-size:14px">启动间隔 <input id="global-start-gap" type="number" min="0.5" max="60" step="0.5" value="2" style="width:70px"> 秒</label><button onclick="add()">新增账号档案</button><button class="danger" onclick="shutdown()">结束全部运行并关闭控制台</button></div><div id="overview" class="overview">正在读取开抢准备状态…</div><div id="profiles"></div></main><div id="report-host"></div><div id="toast-host" aria-live="polite" aria-atomic="true"></div><script>
async function api(url,method='GET',data){let r=await fetch(url,{method,headers:{'Content-Type':'application/json'},body:data?JSON.stringify(data):undefined});let j=await r.json();if(!r.ok)throw Error(j.error||'操作失败');return j}
function toast(message,options={}){const host=document.querySelector('#toast-host');if(!host)return{dismiss(){},update(){}};const item=document.createElement('div');item.className='toast'+(options.progress?' progress':'');const text=document.createElement('div');text.className='toast-text';text.textContent=String(message||'操作完成');const close=document.createElement('button');close.type='button';close.className='toast-close';close.setAttribute('aria-label','关闭提示');close.textContent='×';item.append(text,close);host.appendChild(item);let closed=false;let autoTimer=0;let removeTimer=0;const dismiss=()=>{if(closed)return;closed=true;clearTimeout(autoTimer);item.classList.remove('show');item.classList.add('leaving');removeTimer=setTimeout(()=>{clearTimeout(removeTimer);item.remove()},320)};close.addEventListener('click',dismiss,{once:true});requestAnimationFrame(()=>item.classList.add('show'));if(!options.persistent)autoTimer=setTimeout(dismiss,12000);return{dismiss,update(next){text.textContent=String(next||'正在处理，请稍候…')}}}
document.head.insertAdjacentHTML('beforeend','<style>button:disabled{cursor:wait;filter:saturate(.55);opacity:.72;transform:none!important;box-shadow:none!important}.toast.progress .toast-text::before{content:"⏳";margin-right:7px}</style>');
async function runOperation(message,task){const active=document.activeElement;const button=active&&active.tagName==='BUTTON'?active:null;if(button&&button.disabled)return null;if(button){button.disabled=true;button.setAttribute('aria-busy','true')}const notice=toast(message,{persistent:true,progress:true});try{return await task()}catch(error){toast(error&&error.message?error.message:'操作失败，请稍后重试。');return null}finally{notice.dismiss();if(button&&button.isConnected){button.disabled=false;button.removeAttribute('aria-busy')}}}
let ambientFrame=0,ambientStep=-1;function updateAmbientBackground(){ambientFrame=0;const root=document.documentElement;const range=Math.max(root.scrollHeight-window.innerHeight,1);const step=Math.round(Math.min(1,Math.max(0,window.scrollY/range))*100);if(step===ambientStep)return;ambientStep=step;root.style.setProperty('--ambient-hue',Math.round(step*.14)+'deg');root.style.setProperty('--ambient-light',(step*.012)+'%')}function requestAmbientUpdate(){if(!ambientFrame)ambientFrame=requestAnimationFrame(updateAmbientBackground)}addEventListener('scroll',requestAmbientUpdate,{passive:true});addEventListener('resize',requestAmbientUpdate,{passive:true});requestAmbientUpdate()
function esc(x){return String(x??'').replace(/[&<>'"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[c]))}
function field(p,k,label,wide=''){return '<div class="'+wide+'"><label>'+label+'</label><input data-k="'+k+'" value="'+esc(p[k])+'"'+(k==='jxb'?' oninput="updateTeachingClassWarning(this,true)" onchange="updateTeachingClassWarning(this,true)"':'')+'>'+(k==='jxb'?'<small class="input-hint" data-jxb-hint></small>':'')+'</div>'}
function historyHtml(p){const items=Array.isArray(p.recentHistory)?p.recentHistory:[];if(!items.length)return '<details class="history empty"><summary>\u6700\u8fd1\u72b6\u6001\uff08\u672c\u673a\u4fdd\u7559 8 \u6761\uff09</summary><div class="history-list"><div class="history-item">\u6682\u65e0\u64cd\u4f5c\u8bb0\u5f55\u3002</div></div></details>';return '<details class="history"><summary>\u6700\u8fd1\u72b6\u6001\uff08\u672c\u673a\u4fdd\u7559 8 \u6761\uff09</summary><div class="history-list">'+items.map(item=>'<div class="history-item"><b>'+esc(item.type)+' \u00b7 '+esc(item.status)+'</b> \u00b7 '+esc(item.message)+' \u00b7 '+new Date(item.at).toLocaleString()+'</div>').join('')+'</div></details>'}
function credentialField(p,k,label,type){return '<div><label>'+label+'</label><input type="'+type+'" autocomplete="'+(type==='password'?'current-password':'username')+'" data-k="'+k+'" value="'+esc(p[k])+'"></div>'}
function passwordField(p){return '<div><label>\u6559\u52a1\u5bc6\u7801</label><input type="password" autocomplete="current-password" data-k="loginPassword" value="" placeholder="'+(p.hasLoginPassword?'\u5df2\u4fdd\u5b58\uff1b\u7559\u7a7a\u4e0d\u4fee\u6539':'\u8bf7\u8f93\u5165\u5bc6\u7801')+'"></div>'}
function formatCheckTime(value){if(!value)return '';const time=new Date(value);return Number.isNaN(time.getTime())?'':time.toLocaleString('zh-CN',{hour12:false})}

async function load(){await flushPendingAutoSaves();let ps=await api('/api/profiles');let overview=document.querySelector('#overview'),root=document.querySelector('#profiles');let matched=ps.filter(p=>p.precheckStatus==='匹配成功').length,login=ps.filter(p=>p.readiness==='需要登录').length,missing=ps.filter(p=>p.readiness==='缺少教学班 ID').length,ready=ps.filter(p=>p.readiness==='可启动').length,other=ps.length-ready-login-missing;const issueProfiles=ps.filter(p=>!['可启动','需要登录','缺少教学班 ID'].includes(p.readiness));const issueTitle=issueProfiles.map(p=>p.name+' ('+p.readiness+' / '+p.precheckStatus+')').join('\\n');overview.innerHTML='<strong>开抢准备</strong><div class="readiness-grid"><div class="readiness-item ready"><strong>'+ready+'</strong>可启动</div><div class="readiness-item"><strong>'+matched+'</strong>上次匹配</div><div class="readiness-item alert"><strong>'+login+'</strong>需登录</div><div class="readiness-item alert"><strong>'+missing+'</strong>缺少教学班 ID</div><div class="readiness-item'+(issueProfiles.length?' has-details':'')+'"'+(issueTitle?' data-issues="'+esc(issueTitle)+'"':'')+'><strong>'+other+'</strong>待检测/异常</div></div><small>这里显示各档案最近一次保存的预检结果；“匹配成功”只表示当时找到了教学班，不代表当前已经开放选课。点击“预选校验”才会刷新。</small><br><small>“可启动”要求：教学班 ID、登录会话和查询模板齐全，且预选结果为“匹配成功”或“待开放”。</small>';root.innerHTML=ps.map(p=>'<section class="card" data-id="'+p.id+'"><small class="save-state" id="save-'+p.id+'">自动保存完成</small><div class="status '+(p.running?'run':'stop')+'"><span class="status-primary">'+(p.running?'● 运行中':p.scheduled?'● 等待启动':'● 未运行')+'</span><span class="readiness-badge '+(p.readiness==='可启动'?'ready':'')+'">准备：'+esc(p.readiness)+'</span><span class="login-badge">登录：'+esc(p.loginCheck.status||'未检测')+'</span><span>选课：'+esc(p.selectionStatus)+'</span><span>上次预选：'+esc(p.precheckStatus)+(p.precheckCheckedAt?' · '+esc(formatCheckTime(p.precheckCheckedAt)):'')+'</span>'+(p.precheckMessage?'<small>预选说明：'+esc(p.precheckMessage)+'</small>':'')+(p.routeRefreshHint?'<small style="color:#b45309">提示：'+esc(p.routeRefreshHint)+'</small>':'')+(p.readinessDetails&&p.readinessDetails.length?'<small class="readiness-detail">准备说明：'+esc(p.readinessDetails.join('；'))+'</small>':'')+(p.templateCapture?'<small>查询初始化：'+esc(p.templateCapture.status)+(p.templateCapture.message?' · '+esc(p.templateCapture.message):'')+'</small>':'')+(p.routeDiscovery?'<small>入口：'+esc(p.routeDiscovery.status)+(p.routeDiscovery.verifiedAt?' · '+esc(p.routeDiscovery.indexPath)+' · '+esc(p.routeDiscovery.gnmkdm)+' · '+new Date(p.routeDiscovery.verifiedAt).toLocaleString():'')+(p.routeDiscovery.message?' · '+esc(p.routeDiscovery.message):'')+'</small>':'')+'</div><div class="row">'+field(p,'name','档案名称')+credentialField(p,'loginUsername','教务账号','text')+passwordField(p)+field(p,'jxb','教学班 ID / 课程班号')+field(p,'kw','课程关键词（二次确认，可选）')+field(p,'intervalSec','查询间隔（秒）')+field(p,'startOrder','总启动顺序（小值优先）')+'</div><div class="selection-url"><label>完整选课页网址</label><div class="selection-url-row"><input type="url" data-selection-url aria-label="完整选课页网址" value="'+esc(p.base ? p.base+p.indexPath+'?gnmkdm='+encodeURIComponent(p.gnmkdm) : '')+'" placeholder="https://学校域名/xsxk/选课页.html?gnmkdm=功能代码"><button class="secondary" onclick="applySelectionUrl(&quot;'+p.id+'&quot;)">解析并应用网址</button></div><small>仅支持相同逻辑的正方选课页；应用后会自动填写下面的高级设置，并隔离旧地址的登录会话与查询模板。</small></div><details class="advanced"><summary>高级设置：年级过滤、教务入口与功能代码</summary><div class="row">'+field(p,'njdm_id','年级过滤（可留空）')+field(p,'base','教务系统根地址','wide')+field(p,'indexPath','选课页面路径','wide')+field(p,'gnmkdm','功能代码')+'</div></details><label><input type="checkbox" data-k="dryRun" '+(p.dryRun?'checked':'')+' style="width:auto"> 干跑：只检查匹配，不提交选课</label><div class="actions"><button onclick="save(&quot;'+p.id+'&quot;)">保存配置</button><button onclick="start(&quot;'+p.id+'&quot;)">启动</button><button class="secondary" onclick="openPage(&quot;'+p.id+'&quot;)">打开选课页</button><button class="secondary" onclick="discoverPath(&quot;'+p.id+'&quot;)">重新识别选课入口</button><button class="secondary" onclick="precheck(&quot;'+p.id+'&quot;)">预选校验</button><button class="secondary" onclick="stop(&quot;'+p.id+'&quot;)">停止</button><button class="danger" onclick="removeProfile(&quot;'+p.id+'&quot;)">删除账号</button><button class="secondary" onclick="showlog(&quot;'+p.id+'&quot;)">刷新日志</button></div>'+historyHtml(p)+'<pre id="log-'+p.id+'">点击“刷新日志”查看</pre></section>').join('');root.querySelectorAll('[data-k="jxb"]').forEach(input=>updateTeachingClassWarning(input,false))}
function values(id){let box=document.querySelector('[data-id="'+id+'"]'),o={};box.querySelectorAll('[data-k]').forEach(x=>o[x.dataset.k]=x.type==='checkbox'?x.checked:x.value);return o}
const autoSaveTimers=new Map(),autoSaveVersions=new Map(),autoSaveRequests=new Map();
function setSaveState(id,text,state){const el=document.querySelector('#save-'+id);if(!el)return;el.textContent=text;el.className='save-state '+(state||'')}
function scheduleAutoSave(id){const version=(autoSaveVersions.get(id)||0)+1;autoSaveVersions.set(id,version);setSaveState(id,'有未保存改动','dirty');clearTimeout(autoSaveTimers.get(id));const timer=setTimeout(()=>{if(autoSaveTimers.get(id)===timer)autoSaveTimers.delete(id);saveProfile(id,false,version).catch(()=>{})},900);autoSaveTimers.set(id,timer)}
async function saveProfile(id,manual,version){if(manual){clearTimeout(autoSaveTimers.get(id));autoSaveTimers.delete(id);version=(autoSaveVersions.get(id)||0)+1;autoSaveVersions.set(id,version)}const box=document.querySelector('[data-id="'+id+'"]');if(!box)return;const data=values(id);setSaveState(id,'正在自动保存','saving');const previous=autoSaveRequests.get(id);const request=(previous||Promise.resolve()).catch(()=>{}).then(()=>api('/api/profiles/'+id,'PUT',data));autoSaveRequests.set(id,request);try{await request;if(autoSaveVersions.get(id)===version)setSaveState(id,'自动保存完成','');if(manual)toast('已保存。启动后会使用新配置。')}catch(e){if(autoSaveVersions.get(id)===version)setSaveState(id,'自动保存失败，请点击保存配置','error');if(manual)toast(e.message);throw e}finally{if(autoSaveRequests.get(id)===request)autoSaveRequests.delete(id)}}
async function flushAutoSave(id){clearTimeout(autoSaveTimers.get(id));autoSaveTimers.delete(id);const version=(autoSaveVersions.get(id)||0)+1;autoSaveVersions.set(id,version);await saveProfile(id,false,version)}
async function flushPendingAutoSaves(){for(const id of [...autoSaveTimers.keys()])await flushAutoSave(id);await Promise.all([...autoSaveRequests.values()])}
function updateTeachingClassWarning(input,notify){const raw=String(input.value||'');let message='';if(!raw.trim())message='请填写教学班 ID；未填写的账户不会启动。';else if(/\\s/.test(raw))message='教学班 ID 中包含空格，请删除空格后再启动。';const hint=input.parentElement.querySelector('[data-jxb-hint]');if(hint)hint.textContent=message;input.classList.toggle('input-invalid',Boolean(message));if(!message){delete input.dataset.jxbNoticeShown;return}if(notify&&input.dataset.jxbNoticeShown!=='1'){toast(message);input.dataset.jxbNoticeShown='1'}}
document.addEventListener('input',event=>{const input=event.target;if(!input.matches('[data-k]'))return;const box=input.closest('[data-id]');if(input.dataset.k==='jxb')updateTeachingClassWarning(input,true);if(box)scheduleAutoSave(box.dataset.id)});
document.addEventListener('change',event=>{const input=event.target;if(!input.matches('[data-k]'))return;const box=input.closest('[data-id]');if(input.dataset.k==='jxb')updateTeachingClassWarning(input,true);if(box)scheduleAutoSave(box.dataset.id)});async function setAllDryRun(enabled){if(!enabled&&!confirm('确定要让全部账号退出干跑吗？后续单独启动可能会提交选课。'))return;return runOperation('正在更新全部账户的干跑设置，请稍候…',async()=>{await flushPendingAutoSaves();const r=await api('/api/dry-run-all','POST',{dryRun:enabled});toast('已将 '+r.updated+' 个账号设为'+(r.dryRun?'干跑':'非干跑')+'。');await load()})}async function precheckAll(){return runOperation('正在批量预检全部档案，请稍候…',async()=>{await flushPendingAutoSaves();const r=await api('/api/precheck-all','POST');toast('预检完成：已检查 '+r.checked+' 个；匹配 '+r.matched+' 个；待开放 '+r.pending+' 个；需登录 '+r.loginRequired+' 个；异常 '+r.failed+' 个。');await load()})}
async function checkLoginAll(){return runOperation('正在检查全部账户的登录状态，请稍候…',async()=>{await flushPendingAutoSaves();const r=await api('/api/check-login-all','POST');toast('登录检查完成：有效 '+r.valid+' 个；需登录 '+r.loginRequired+' 个；检查失败 '+r.failed+' 个。');await load()})}async function startAll(){return runOperation('正在安排全部账户启动，请稍候…',async()=>{await flushPendingAutoSaves();const dryRun=document.querySelector('#global-dry-run').checked,gapSec=document.querySelector('#global-start-gap').value;const result=await api('/api/start-all','POST',{dryRun,gapSec});toast('已按启动顺序安排 '+result.started+' 个账号，每个相隔 '+result.gapSec+' 秒；已运行 '+result.alreadyRunning+' 个；跳过 '+result.skipped+' 个目标无效或换址后尚未重新初始化的账号。');await load()})}async function startReady(){return runOperation('正在安排已准备账户启动，请稍候…',async()=>{await flushPendingAutoSaves();const dryRun=document.querySelector('#global-dry-run').checked,gapSec=document.querySelector('#global-start-gap').value;const result=await api('/api/start-ready','POST',{dryRun,gapSec});toast('已安排 '+result.started+' 个可启动账户；已运行 '+result.alreadyRunning+' 个；未准备完成 '+result.notReady+' 个。');await load()})}
async function add(){await dashboardReady;let name=prompt('档案名称（例如：小明）');if(name)return runOperation('正在新增账号档案，请稍候…',async()=>{await api('/api/profiles','POST',{name});await load();toast('账号档案已新增。')})}
async function applySelectionUrl(id){const box=document.querySelector('[data-id="'+id+'"]');const input=box&&box.querySelector('[data-selection-url]');if(!input)return;const url=input.value.trim();return runOperation('正在解析并应用选课页网址，请稍候…',async()=>{await flushAutoSave(id);const result=await api('/api/profiles/'+id+'/selection-url','POST',{url});await load();toast(result.changed?'已更新该档案的选课地址。请在新地址重新登录并查询一次；旧地址的会话、账号密码和查询模板不会用于新站。':'选课地址没有变化。')})}
function showLoginFill(result){if(result.loginAutoFilled){if(result.loginCaptchaDetected)toast('已自动填充教务账号和密码；检测到验证码，请填写后手动点击登录。');else if(result.loginAutoSubmitted)toast('已自动填充并提交教务系统登录。');else toast('已自动填充教务账号和密码，请确认后手动点击登录。')}if(result.loginHint)toast(result.loginHint)}
async function save(id){return runOperation('正在保存档案配置，请稍候…',()=>saveProfile(id,true))}async function start(id){return runOperation('正在启动该账户，请稍候…',async()=>{await flushAutoSave(id);const result=await api('/api/profiles/'+id+'/start','POST');if(result.initializing){toast(result.message||'正在初始化选课页面。');if(result.warning)toast(result.warning);showLoginFill(result);waitForTemplateCapture(id).catch(()=>{});await load();return}await load()})}
async function waitForTemplateCapture(id){for(let i=0;i<90;i++){await new Promise(resolve=>setTimeout(resolve,1000));const profiles=await api('/api/profiles');const profile=profiles.find(item=>item.id===id);const capture=profile&&profile.templateCapture;if(!capture)continue;if(capture.status==='已记录'){toast((profile.name||'该档案')+'：已自动记录查询参数。');await load();return}if(capture.status==='等待选课开放'){toast((profile.name||'该档案')+'：'+(capture.message||'登录会话已保存，当前选课入口尚未开放。'));await load();return}if(capture.status==='需要手动查询'){toast((profile.name||'该档案')+'：'+(capture.message||'请在选课页面手动点一次查询。'));await load();return}}}async function openPage(id){return runOperation('正在打开该账户的选课页面，请稍候…',async()=>{await flushAutoSave(id);const result=await api('/api/profiles/'+id+'/open-page','POST');if(result.warning)toast(result.warning);showLoginFill(result);if(!result.alreadyOpen)waitForTemplateCapture(id).catch(()=>{})})}
async function waitForRouteDiscovery(id){for(let i=0;i<150;i++){await new Promise(resolve=>setTimeout(resolve,1000));const ps=await api('/api/profiles');const p=ps.find(item=>item.id===id);const route=p&&p.routeDiscovery;if(!route){await load();return}if(route.verifiedAt){toast('选课入口已确认并保存：'+route.indexPath+' · '+route.gnmkdm);await load();return}if(['需要手动查询','识别已停止','识别已超时','保存失败'].includes(route.status)){toast((p.name||'该档案')+'：'+(route.message||'请在选课页点一次查询后重新识别。'));await load();return}}toast('未能确认选课入口，请重新识别后在选课页点一次查询。');await load()}async function discoverPath(id){return runOperation('正在打开页面并识别选课入口，请稍候…',async()=>{await flushAutoSave(id);const r=await api('/api/profiles/'+id+'/discover-path','POST');await load();if(r.warning)toast(r.warning);showLoginFill(r);toast(r.message||'浏览器已打开，请完成登录并进入选课页。');waitForRouteDiscovery(id).catch(()=>{})})}async function precheck(id){return runOperation('正在校验该账户的课程状态，请稍候…',async()=>{await flushAutoSave(id);const result=await api('/api/profiles/'+id+'/precheck','POST');toast('预选校验完成：'+result.status+'。'+(result.message||''));await load()})}
async function showReadinessReport(){return runOperation('正在生成开抢前检查报告，请稍候…',async()=>{await flushPendingAutoSaves();const report=await api('/api/readiness-report');const host=document.querySelector('#report-host'),toastHost=document.querySelector('#toast-host');toastHost.replaceChildren();document.body.classList.add('report-open');const rows=report.map(p=>'<tr><td>'+esc(p.name)+'</td><td>'+esc(p.readiness)+'</td><td>'+esc(p.loginStatus)+'</td><td>'+esc(p.precheckStatus)+(p.precheckCheckedAt?'<br><small>'+esc(formatCheckTime(p.precheckCheckedAt))+'</small>':'')+'</td><td>'+esc((p.details||[]).join('；'))+'</td></tr>').join('');host.innerHTML='<div class="report-modal" role="dialog" aria-modal="true"><section class="report-panel"><div class="report-head"><h2>开抢前准备检查报告</h2><button class="secondary report-close" type="button">关闭</button></div><table class="report-table"><thead><tr><th>档案</th><th>准备状态</th><th>登录</th><th>预选（最近一次）</th><th>故障定位</th></tr></thead><tbody>'+rows+'</tbody></table></section></div>';host.querySelector('.report-close').addEventListener('click',()=>{host.textContent='';toastHost.replaceChildren();document.body.classList.remove('report-open')},{once:true})})}
async function stop(id){return runOperation('正在停止该账户，请稍候…',async()=>{await api('/api/profiles/'+id+'/stop','POST');await load();toast('该账户已停止。')})}
async function removeProfile(id){if(!confirm('确定删除此账号档案吗？运行中的脚本会停止，并清空该账号保存的会话、密码配置、模板和日志。'))return;return runOperation('正在删除账号档案，请稍候…',async()=>{await flushPendingAutoSaves();await api('/api/profiles/'+id,'DELETE');await load();toast('账号档案已删除。')})}
async function shutdown(){if(!confirm('将停止所有账号脚本并关闭本地控制台。确定继续吗？'))return;return runOperation('正在停止全部任务并关闭控制台，请稍候…',async()=>{await api('/api/shutdown','POST');document.body.innerHTML='<main><h1>控制台已关闭</h1><p class="note">所有由本控制台启动的账号脚本均已停止。下次双击 launch-dashboard.vbs 即可重新打开。</p></main>'})}
async function showlog(id){return runOperation('正在读取该账户日志，请稍候…',async()=>{let j=await api('/api/profiles/'+id+'/logs');document.querySelector('#log-'+id).textContent=j.logs||'暂无日志'})}
const dashboardReady=load();</script></html>`;

const server = http.createServer(async (req, res) => {
  try {
    const localOrigins = [`http://127.0.0.1:${PORT}`, `http://localhost:${PORT}`];
    if (!localOrigins.some(origin => req.headers.host === new URL(origin).host) ||
        (req.headers.origin && !localOrigins.includes(req.headers.origin))) return send(res, 403, {error:'只允许从本机控制台访问。'});
    const url = new URL(req.url, localOrigins[0]); const parts = url.pathname.split('/').filter(Boolean);
    if (req.method === 'GET' && url.pathname === '/') { res.writeHead(200, {'Content-Type':'text/html; charset=utf-8'}); return res.end(page); }
    if (req.method === 'POST' && url.pathname === '/api/precheck-all') {
      return send(res, 200, await precheckAllProfiles());
    }
    if (req.method === 'POST' && url.pathname === '/api/check-login-all') {
      return send(res, 200, await checkAllLoginProfiles());
    }
    if (req.method === 'POST' && url.pathname === '/api/dry-run-all') {
      const options = await body(req);
      return send(res, 200, await setAllDryRun(options.dryRun));
    }
    if (req.method === 'POST' && url.pathname === '/api/start-all') {
      const options = await body(req);
      return send(res, 200, await startAllProfiles(options.dryRun !== false, options.gapSec));
    }
    if (req.method === 'POST' && url.pathname === '/api/start-ready') {
      const options = await body(req);
      return send(res, 200, await startReadyProfiles(options.dryRun !== false, options.gapSec));
    }
    if (req.method === 'GET' && url.pathname === '/api/profiles') return send(res, 200, listProfiles().map(profileSummary));
    if (req.method === 'GET' && url.pathname === '/api/readiness-report') return send(res, 200, readinessReport());
    if (req.method === 'POST' && url.pathname === '/api/shutdown') {
      await stopAllLocalWork();
      send(res, 200, {ok:true});
      setTimeout(() => { server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 1500); }, 200);
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/profiles') {
      const p = defaultProfile((await body(req)).name);
      await mutateProfiles(profiles => {
        p.startOrder = nextStartOrder(profiles);
        while (profiles.some(x => x.id === p.id)) p.id = profileId();
        profiles.push(p);
        return true;
      });
      return send(res, 201, profileSummary(p));
    }
    const id = parts[2]; const all = listProfiles(); const profile = all.find(x => x.id === id);
    if (!profile) return send(res, 404, {error:'找不到账号档案'});
    if (req.method === 'DELETE' && parts.length === 3) {
      await mutateProfiles(profiles => {
        const index = profiles.findIndex(item => item.id === id);
        if (index === -1) return false;
        return (async () => {
          await closeInspection(id);
          await stop(id);
          clearSensitiveRuntimeData(profiles[index]);
          profiles.splice(index, 1);
          return true;
        })();
      });
      return send(res, 200, {ok:true, runtimeDataCleared:true});
    }
    if (req.method === 'PUT' && parts.length === 3) {
      const updates = await body(req);
      let missing = false;
      await mutateProfiles(async profiles => {
        const target = profiles.find(item => item.id === id);
        if (!target) { missing = true; return false; }
        const previousEntry = entryKey(target);
        updateEditableProfile(target, updates);
        if (entryKey(target) !== previousEntry) {
          await stop(id);
          await closeInspection(id);
          try {
            fs.rmSync(path.join(runtimeDir(target), 'config.json'), { force: true });
            fs.rmSync(path.join(runtimeDir(target), 'config.json.bak'), { force: true });
          } catch {}
        }
        return true;
      });
      if (missing) return send(res, 404, {error:'找不到账号档案'});
      const updated = listProfiles().find(item => item.id === id);
      if (!updated) return send(res, 404, {error:'找不到账号档案'});
      return send(res, 200, profileSummary(updated));
    }
    if (req.method === 'POST' && parts[3] === 'selection-url') {
      const entry = parseSelectionUrl((await body(req)).url);
      let changed = false;
      let missing = false;
      await mutateProfiles(async profiles => {
        const target = profiles.find(item => item.id === id);
        if (!target) { missing = true; return false; }
        changed = entryKey(target) !== selectionUrl(entry);
        if (!changed) return false;
        await stop(id);
        await closeInspection(id);
        setSelectionEntry(target, entry);
        try {
          fs.rmSync(path.join(runtimeDir(target), 'config.json'), { force: true });
          fs.rmSync(path.join(runtimeDir(target), 'config.json.bak'), { force: true });
        } catch {}
        return true;
      });
      if (missing) return send(res, 404, {error:'找不到账号档案'});
      const updated = listProfiles().find(item => item.id === id);
      if (!updated) return send(res, 404, {error:'找不到账号档案'});
      return send(res, 200, { changed, ...entry, selectionUrl: selectionUrl(entry), profile: profileSummary(updated) });
    }
    if (req.method === 'POST' && parts[3] === 'precheck') {
      const expectedInput = precheckInputKey(profile);
      const result = await precheck(profile);
      let outcome = 'missing';
      await mutateProfiles(profiles => {
        const target = profiles.find(item => item.id === id);
        if (!target) { outcome = 'missing'; return false; }
        if (precheckInputKey(target) !== expectedInput) { outcome = 'stale'; return false; }
        target.precheck = { ...result, checkedAt: new Date().toISOString() };
        recordPrecheckLoginState(target, result);
        appendProfileHistory(target, '预选校验', result.status, result.message);
        outcome = 'ok';
        return true;
      });
      if (outcome === 'missing') return send(res, 404, {error:'账号档案已删除，本次预检结果已丢弃。'});
      if (outcome === 'stale') return send(res, 409, {error:'预检期间档案配置已变化，本次结果已丢弃，请重新预检。'});
      return send(res, 200, result);
    }
    if (req.method === 'POST' && parts[3] === 'discover-path') {
      const entryIssue = selectionEntryIssue(profile);
      if (entryIssue) return send(res, 400, {error: entryIssue});
      return send(res, 200, await discoverSelectionRoute(profile));
    }
    if (req.method === 'POST' && parts[3] === 'open-page') {
      const entryIssue = selectionEntryIssue(profile);
      if (entryIssue) return send(res, 400, {error: entryIssue});
      return send(res, 200, await openSelectionPage(profile));
    }
    if (req.method === 'POST' && parts[3] === 'start') {
      const outcome = await withProfilesLock(() => {
        const profiles = readProfilesStrict();
        const target = profiles.find(item => item.id === id);
        if (!target) return { type: 'missing' };
        const targetIssue = teachingClassIssue(target);
        if (targetIssue) return { type: 'error', message: targetIssue };
        const entryIssue = selectionEntryIssue(target);
        if (entryIssue) return { type: 'error', message: entryIssue };
        const needsInitialization = !hasUsableSession(target) || !hasCapturedTemplate(target);
        if (needsInitialization) return { type: 'init', profile: target };
        if (running.has(id)) return { type: 'started' };
        start(target);
        return { type: 'started' };
      });
      if (outcome.type === 'missing') return send(res, 404, {error:'找不到账号档案'});
      if (outcome.type === 'error') return send(res, 400, {error: outcome.message});
      if (outcome.type === 'init') {
        const result = await openSelectionPage(outcome.profile);
        return send(res, 200, {
          ok: true,
          initializing: true,
          message: '该档案尚未完成登录会话或查询初始化。已打开选课页，请完成登录；程序会自动尝试查询。若仍提示手动查询，请在选课页面点一次查询。',
          ...result
        });
      }
      return send(res, 200, {ok:true});
    }
    if (req.method === 'POST' && parts[3] === 'stop') { await stop(id); await closeInspection(id, { markRouteStopped: true }); return send(res, 200, {ok:true}); }
    if (req.method === 'GET' && parts[3] === 'logs') return send(res, 200, {logs:logs(id)});
    send(res, 404, {error:'未找到接口'});
  } catch (e) { send(res, e && e.statusCode || 400, {error:e.message}); }
});
server.listen(PORT, '127.0.0.1', () => console.log(`控制台已启动：http://127.0.0.1:${PORT}`));
