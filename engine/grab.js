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
// grab.js — 选课抢课独立工具主流程
//
// 流程：载入配置/模板/会话 → （无会话则）弹出浏览器手动登录+网络层抓模板 →
// 保存会话 → 用纯 HTTP 请求（带 JSESSIONID/route cookie）跑抢课循环。
//
// 登录出现验证码时等待用户手动处理。
// 冲突自动退选仅限 kklxdm=10 且 rwlx=2 的可退选修课，其余只告警不动手。
'use strict';
var fs = require('fs');
var path = require('path');
var playwright;
try { playwright = require('playwright'); }
catch (e) {
  console.error('缺少依赖 playwright。请在正方选课控制台目录运行 npm.cmd ci');
  process.exit(1);
}

// 每次调用创建独立的状态、请求会话和页面。仅共享无状态模块和后台浏览器。
function createRunner(host = {}) {
var dir = host.dir || __dirname;
var stopped = false, requestContext = null, wake = null, cleanup = null;
var protection = require('./lib/protection');
var verification = require('./lib/verification');
var slider = require('./lib/slider');
var paused = null;
var challenge = null, loginPage = null, waitingForUser = false;
var writing = null, review = null;
function checkRunning() {
  if (paused) throw paused;
  if (stopped) throw new Error('任务已停止');
  if (challenge) throw challenge;
}
function sleep(ms) {
  checkRunning();
  if (!host.dir) return params.sleep(ms);
  return new Promise(function (resolve) {
    var timer = setTimeout(function () { wake = null; resolve(); }, ms);
    wake = function () { clearTimeout(timer); wake = null; resolve(); };
  }).then(checkRunning);
}
var cfg = loadConfig();
var statePath = path.resolve(dir, cfg.stateFile || 'state.json');
var notifyMod = require('./lib/notify');
var logger = notifyMod.makeLogger(Object.assign({}, cfg, host.dir && !cfg.logDir ? { logDir: dir } : {}), host.write);
var log = logger.log;
var notify = logger.notify;
var beep = notifyMod.beep;
var params = require('./lib/params');
var matchLib = require('./lib/match');
var conflictLib = require('./lib/conflict');
var ledgerLib = require('./lib/ledger');
var quotaHistoryLib = require('./lib/quota-history');

var activeBrowsers = new Set();
async function launchBrowser(options) {
  checkRunning();
  // Edge 的“自动 HTTPS”会把 http 选课页升级成 https，弹出原生对话框
  // “此网站不支持安全连接”，无人值守的定时/自动登录会卡在这里没人点。
  // 这里禁用 HTTPS 自动升级（Playwright 自己的 --disable-features 会被覆盖，所以显式传入）。
  var launchOptions = Object.assign({
    channel: process.env.DASHBOARD_BROWSER_CHANNEL || 'msedge',
    args: ['--disable-features=HttpsUpgrades,HttpsFirstBalancedModeAutoEnable']
  }, options);
  var browser = await playwright.chromium.launch(launchOptions);
  if (stopped) { await browser.close(); checkRunning(); }
  activeBrowsers.add(browser);
  browser.on('disconnected', function () { activeBrowsers.delete(browser); });
  return browser;
}
var parentPid = Number(process.env.DASHBOARD_PARENT_PID || 0);
if (!host.dir && parentPid > 0 && parentPid !== process.pid) {
  var parentWatch = setInterval(function () {
    var alive = true;
    try { process.kill(parentPid, 0); } catch (e) { alive = false; }
    if (alive) return;
    clearInterval(parentWatch);
    log('控制台进程已退出，选课脚本随之停止。', 'warn');
    Promise.all(Array.from(activeBrowsers).map(function (b) {
      return b.close().catch(function () {});
    })).then(function () { process.exit(0); }, function () { process.exit(0); });
    setTimeout(function () { process.exit(0); }, 3000).unref();
  }, 5000);
  parentWatch.unref();
}

var templates = { ctx: null, query: null, submit: null, xkkz: null };
var liveState = null, liveLoadedAt = 0;
// 两门课定位：primary = 第一节（jxb），second = 第二节（jxb2）。mode 为 both / backup。
var targetGroups = { primary: [], second: [], kw: [], njdm: [], mode: 'both' };
var state = {
  targets: [],
  njdm: [],      // 年级过滤（来自 targets.njdm_id）
  querying: false,
  dryRun: !!cfg.dryRun,
  interval: cfg.intervalSec >= 1 ? cfg.intervalSec : 2.5,
  kklxdm: String(cfg.kklxdm || ''),
  pending: Object.create(null),
  pendingRoles: Object.create(null),
  pendingLedger: Object.create(null),
  claim: {},      // kch -> true（已抢成，永久停）
  cooldown: {},   // 教学班 key -> 时间戳（冷却到点后再试）
  chosen: { primary: false, second: false }, // 每个槽位是否已经选上
  failures: {},   // 教学班 key -> { msg, count }（连续同样失败时退避，减少无效提交）
  queryFailures: 0 // 连续查询异常次数（用于降低轮询频率）
};

function expectedOrigin() {
  var raw = (cfg.accountIdentity && cfg.accountIdentity.origin) || cfg.base || '';
  try { return new URL(raw).origin; } catch (e) { return String(raw); }
}

var hasExplicitHash = Boolean(cfg.accountIdentity && Object.prototype.hasOwnProperty.call(cfg.accountIdentity, 'usernameHash'));
var accountHash = hasExplicitHash
  ? String(cfg.accountIdentity.usernameHash || '').trim()
  : (cfg.login && cfg.login.username ? ledgerLib.shortHash(expectedOrigin() + '|' + String(cfg.login.username).trim().toLowerCase()) : '');
// 旧独立配置曾直接使用含路径的 base 记账。别名只参与同一具名账号的台账核对，不授权 Cookie。
var rawExplicitLegacyList = hasExplicitHash && cfg.accountIdentity && Array.isArray(cfg.accountIdentity.legacyAccountHashes)
  ? cfg.accountIdentity.legacyAccountHashes
  : [];
var legacyAccountHashes = [];
if (accountHash) {
  var _legSeen = new Set([accountHash]);
  var _addLegHash = function (v) {
    if (typeof v !== 'string') return;
    var h = v.trim();
    if (!h || _legSeen.has(h) || legacyAccountHashes.length >= 16) return;
    _legSeen.add(h);
    legacyAccountHashes.push(h);
  };
  if (hasExplicitHash) {
    _addLegHash(cfg.accountIdentity && cfg.accountIdentity.legacyAccountHash);
    for (var _li = 0; _li < rawExplicitLegacyList.length; _li++) _addLegHash(rawExplicitLegacyList[_li]);
  } else {
    _addLegHash(ledgerLib.computeLegacyAccountHash(cfg.base, cfg.login && cfg.login.username, expectedOrigin()));
  }
}
var legacyAccountHash = legacyAccountHashes.length ? legacyAccountHashes[0] : undefined;
var ledgerOriginChanged = Boolean(cfg.accountIdentity && cfg.accountIdentity.originChanged);
var ledgerAccountSwitched = Boolean(cfg.accountIdentity && cfg.accountIdentity.accountSwitched);
var ledger = ledgerLib.createLedger({
  fs: fs,
  filePath: path.resolve(dir, cfg.ledgerFile || ledgerLib.DEFAULT_LEDGER_FILE),
  requirePersistent: Boolean(cfg.requirePersistentLedger)
});
var ledgerReconciled = false;
var quotaTracker = (quotaHistoryLib && cfg.quotaHistory && cfg.quotaHistory.enabled)
  ? quotaHistoryLib.createQuotaTracker({
      enabled: true,
      fs: fs,
      filePath: path.resolve(dir, 'quota-history.json'),
      maxSeries: cfg.quotaHistory.maxSeries,
      maxPoints: cfg.quotaHistory.maxPoints,
      retentionDays: cfg.quotaHistory.retentionDays
    })
  : null;
var quotaRoundSeq = 0;

function currentTermKey() {
  var c = templates && templates.ctx || {};
  var q = templates && templates.query || {};
  return [c.xkxnm || q.xkxnm || '', c.xkxqm || q.xkxqm || '', state.kklxdm || q.kklxdm || ''].join('-');
}

function ledgerFilter() {
  var filter = {
    accountHash: accountHash,
    origin: expectedOrigin(),
    originChanged: ledgerOriginChanged,
    accountSwitched: ledgerAccountSwitched,
    termKey: currentTermKey() !== '--' ? currentTermKey() : undefined
  };
  if (legacyAccountHash) filter.legacyAccountHash = legacyAccountHash;
  if (legacyAccountHashes.length) filter.legacyAccountHashes = legacyAccountHashes;
  return filter;
}

function identityMatchesSaved(meta) {
  if (meta === null || meta === undefined) return true;
  if (typeof meta !== 'object' || Array.isArray(meta)) return false;
  if (meta.pending || (meta.origin && meta.origin !== expectedOrigin())) return false;
  return meta.usernameHash === undefined || String(meta.usernameHash) === accountHash;
}

// 同一运行器可能同时收到导航、查询及最终登录快照。迟到的快照不得覆盖新会话。
var sessionSaveVersion = 0;
async function persistSession(context, provisional) {
  var version = ++sessionSaveVersion;
  var snapshot = await context.storageState();
  checkRunning();
  if (version !== sessionSaveVersion) return;
  var meta = { origin: expectedOrigin(),
    usernameHash: accountHash, updatedAt: new Date().toISOString() };
  saveJson('session-meta.json', Object.assign({pending:true}, meta), true);
  saveJson(cfg.stateFile || 'state.json', snapshot, true);
  // 导航快照尚未采集完整模板。完成标记必须最后写，断电或持续写满均保留 pending。
  if (provisional) return;
  templates._meta = meta;
  saveJson(cfg.templatesFile || 'templates.json', templates, true);
  saveJson('session-meta.json', meta, true);
}

function isBackupMode() {
  return hasSecondTarget() && targetGroups.mode === 'backup';
}

function hasPendingRole(wantPrimary, wantSecond) {
  var keys = Object.keys(state.pending);
  for (var i = 0; i < keys.length; i++) {
    var k = keys[i];
    var role = (state.pendingRoles && state.pendingRoles[k]) || (state.pending[k] ? courseRole(state.pending[k]) : null);
    if (!role) continue;
    if (wantPrimary && role.primary) return true;
    if (wantSecond && role.second) return true;
  }
  return false;
}

function hasPendingPrimary() {
  return hasPendingRole(true, false);
}

function hasPendingBackupGroup() {
  if (!isBackupMode()) return false;
  if (hasPendingRole(true, true)) return true;
  if (ledger && typeof ledger.getUnknownSelects === 'function') {
    var unknowns = ledger.getUnknownSelects(ledgerFilter());
    for (var i = 0; i < unknowns.length; i++) {
      var item = unknowns[i];
      if (item.role === 'primary' || item.role === 'second' || item.role === 'both') return true;
      var cr = courseRole({ kch: item.kch || '', kch_id: item.kch || '', jxb_id: item.jxb_id || '', jxbmc: item.jxbmc || item.jxbKey });
      if (cr && (cr.primary || cr.second)) return true;
    }
  }
  return false;
}

function reconcileLedgerState() {
  if (ledgerReconciled || !ledger) return;
  ledgerReconciled = true;
  var filter = ledgerFilter();
  var rec;
  try {
    rec = ledger.reconcile(filter);
  } catch (e) {
    log('[对账] 读取提交台账失败，已进入保护暂停并保留原文件: ' + sanitizeLogError(e && e.message || e), 'err');
    review = { op: 'ledger_error' };
    pauseForRestriction('review');
    return;
  }
  if (rec && rec.corrupted) {
    var lineHint = Array.isArray(rec.corruptedLines) && rec.corruptedLines.length
      ? ('（损坏行：' + rec.corruptedLines.slice(0, 5).map(function (c) { return c.lineNumber; }).join('、') + '）')
      : '';
    log('[对账] 提交台账存在损坏或异常行' + lineHint + '，已保留原文件未覆盖并进入保护暂停，禁止自动提交或重放。', 'err');
    review = { op: 'ledger_corrupted', corruptedLines: rec.corruptedLines || [] };
    pauseForRestriction('review');
    return;
  }
  if (rec.pendingDrops && rec.pendingDrops.length) {
    log('[对账] 发现 ' + rec.pendingDrops.length + ' 条结果未知的退选记录，已进入保护暂停，禁止自动重放。', 'warn');
    review = { op: 'drop', record: rec.pendingDrops[0] };
    pauseForRestriction('review');
    return;
  }
  if (rec.unattributedPending && rec.unattributedPending.length) {
    log('[对账] 发现 ' + rec.unattributedPending.length + ' 条无账号标识的待核实提交记录，已保守进入保护暂停（未认领、未修改原记录）。', 'warn');
    review = { op: 'ledger_unattributed', count: rec.unattributedPending.length };
    pauseForRestriction('review');
    return;
  }
  if (rec.otherPending && rec.otherPending.length) {
    log('[对账] 当前目录存在 ' + rec.otherPending.length + ' 条其他或未验证归属身份的待核实记录，已保守进入保护暂停（未认领、未修改）。', 'warn');
    review = { op: 'ledger_unverified', count: rec.otherPending.length };
    pauseForRestriction('review');
    return;
  }
  if (rec.pendingSelects && rec.pendingSelects.length) {
    for (var i = 0; i < rec.pendingSelects.length; i++) {
      var item = rec.pendingSelects[i];
      var course = {
        kch: item.kch || '',
        kch_id: item.kch || '',
        jxb_id: item.jxb_id || '',
        jxbmc: item.jxbmc || item.jxbKey,
        kcmc: item.jxbmc || item.jxbKey
      };
      var k = String(item.jxbKey).toUpperCase();
      state.pending[k] = course;
      if (state.pendingLedger) state.pendingLedger[k] = item;
      if (item.role === 'primary' || item.role === 'both') {
        state.pendingRoles[k] = { primary: true, second: item.role === 'both' };
      } else if (item.role === 'second') {
        state.pendingRoles[k] = { primary: false, second: true };
      }
      log('[对账] 恢复待确认提交记录: ' + k + '（未核实前不重复提交、不发起同组新提交）', 'warn');
    }
    report(null, '提交待确认');
  }
}

function classifySubmitOutcome(res) {
  var flag = res && (res.flag != null ? String(res.flag) : '');
  var msg = res && res.msg ? String(res.msg) : '';
  if (flag === '1' || flag === '3' || flag === '6') return 'accepted';
  if (res === undefined || res === null) return 'unknown';
  if (typeof res === 'string' && !res.trim()) return 'unknown';
  if (/提交请求超时|超时|timeout|network|socket|aborted|ECONNRESET/i.test(msg)) return 'unknown';
  if (/^HTTP\s*5\d\d/i.test(msg) || /^HTTP\s*0\b/i.test(msg)) return 'unknown';
  if (!flag && !msg) return 'unknown';
  return 'rejected';
}

// 只上报固定状态，不使用日志文本或课程名称推断结果。
var lastPhase = '';
var lastLatencyMs = null;
var lastErrorText = '';
function report(phase, selection, restriction) {
  if (!selection && phase === lastPhase && !restriction) return;
  if (phase) lastPhase = phase;
  var event = {
    type: 'runner',
    phase: phase,
    selection: selection,
    lastUpdatedAt: Date.now(),
    pendingCount: Object.keys(state.pending).length
  };
  if (lastLatencyMs !== null) event.lastLatencyMs = lastLatencyMs;
  if (lastErrorText) event.lastError = lastErrorText;
  if (phase) event.verifying = !!(challenge || waitingForUser) && !restriction;
  if (restriction) event.restriction = restriction;
  if (host.report) return host.report(event);
  if (process.connected && process.send) {
    process.send(event, function () {});
  }
}

var cachedWinRaw = null;
var cachedWinEarliest = '';
var cachedWinStop = '';
var cachedWinResult = { earliestMs: 0, stopMs: 0 };

function getScheduleWindow() {
  var w = cfg.window;
  if (!w || typeof w !== 'object') return { earliestMs: 0, stopMs: 0 };
  var eStr = w.earliestSubmitAt || '';
  var sStr = w.stopAt || '';
  if (w === cachedWinRaw && eStr === cachedWinEarliest && sStr === cachedWinStop) {
    return cachedWinResult;
  }
  var earliestMs = eStr ? Date.parse(eStr) : 0;
  var stopMs = sStr ? Date.parse(sStr) : 0;
  cachedWinRaw = w;
  cachedWinEarliest = eStr;
  cachedWinStop = sStr;
  cachedWinResult = {
    earliestMs: Number.isFinite(earliestMs) ? earliestMs : 0,
    stopMs: Number.isFinite(stopMs) ? stopMs : 0
  };
  return cachedWinResult;
}

function checkWriteWindow(actionLabel) {
  var win = getScheduleWindow();
  var now = Date.now();
  if (win.stopMs && now >= win.stopMs) {
    log('[定时窗口] 已到达最晚停止时间，中止' + (actionLabel || '写操作') + '（不发起写操作）', 'warn');
    report('已达截止时间，已停止');
    stopped = true;
    return 'stopped';
  }
  if (win.earliestMs && now < win.earliestMs) {
    log('[定时窗口] 尚未到达最早允许提交时间，跳过' + (actionLabel || '写操作'), 'info');
    return 'early';
  }
  return 'ok';
}

var cachedBaseForOrigin = null;
var cachedBaseOrigin = '';
function sameOriginUrl(raw) {
  try {
    if (cfg.base !== cachedBaseForOrigin) {
      cachedBaseForOrigin = cfg.base;
      cachedBaseOrigin = new URL(cfg.base).origin;
    }
    return new URL(raw).origin === cachedBaseOrigin;
  } catch (e) { return false; }
}

function SessionError(message) { this.name = 'SessionError'; this.message = message || '会话失效'; }
SessionError.prototype = Object.create(Error.prototype);
SessionError.prototype.constructor = SessionError;

function guardResponse(status, data) {
  var kind = protection.classify(status, data);
  if (kind && kind !== 'session') pauseForRestriction(kind);
  checkRunning();
  if (!kind) return;
  if (kind === 'session') throw new SessionError('教务系统提示登录会话失效');
}
function pauseForRestriction(kind, detail) {
  if (stopped || paused) return;
  if (kind === 'verification') {
    if (waitingForUser || challenge) return;
    challenge = new Error('需要人工验证');
    var pendingKeys = Object.keys(state.pending);
    if (writing) review = writing;
    else if (!review && pendingKeys.length) review = {course:state.pending[pendingKeys[0]]};
    report('等待人工验证', review ? '选退课待核对' : null);
    notify('需要人工验证', '请在对应教务窗口完成验证，必要时点一次查询。', 'verification');
    if (wake) wake();
    return;
  }
  var reason = protection.reasons[kind];
  if (detail) lastErrorText = String(detail).slice(0, 120);
  paused = new Error(detail || reason);
  report('保护暂停 · ' + reason, kind === 'swap' ? '选退课待核对' : null, kind);
  log('[保护暂停] ' + (detail || reason) + '，已停止自动操作，请核对账号及已选课表。', 'warn');
  if (wake) wake();
}

// 页面导航只检查状态码，正常导航不额外请求或读取响应体。
async function navigateSelection(page) {
  checkRunning();
  var response = await page.goto(cfg.base + cfg.indexPath + '?gnmkdm=' + cfg.gnmkdm + '&layout=default',
    { timeout: 60000, waitUntil: 'domcontentloaded' });
  if (response) guardResponse(response.status(), response.status() === 403 ? await response.text().catch(function () { return ''; }) : undefined);
}

function NoClassError(message) { this.name = 'NoClassError'; this.message = message || '无可用教学班'; }
NoClassError.prototype = Object.create(Error.prototype);
NoClassError.prototype.constructor = NoClassError;

/* ---------------------------- 配置/状态读写 ---------------------------- */

function loadConfig() {
  var file = path.join(dir, 'config.json');
  var cfg = {};
  try { cfg = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) {
    throw new Error('无法读取 config.json: ' + e.message);
  }
  cfg.base = String(cfg.base || '').replace(/\/+$/, '');
  if (!cfg.base) throw new Error('config.json 缺少 base');
  return cfg;
}

function loadJson(file, opts) {
  var failClosed = Boolean(opts && opts.failClosed);
  var fullPath = path.resolve(dir, file);
  try {
    if (failClosed && typeof fs.existsSync === 'function' && !fs.existsSync(fullPath)) return null;
    var parsed = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
    if (failClosed && (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed))) {
      return { pending: true };
    }
    return parsed;
  } catch (e) {
    if (failClosed && !(e && e.code === 'ENOENT')) return { pending: true };
    return null;
  }
}

function saveJson(file, obj, required) {
  if (stopped) return;
  var target = path.resolve(dir, file);
  var text = JSON.stringify(obj, null, 2);
  var tmpPath = target + '.tmp-' + process.pid + '-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7);
  try {
    if (typeof fs.renameSync === 'function') {
      fs.writeFileSync(tmpPath, text, 'utf8');
      var renamed = false;
      var lastRenameErr = null;
      for (var attempt = 0; attempt < 3; attempt++) {
        try {
          fs.renameSync(tmpPath, target);
          renamed = true;
          lastRenameErr = null;
          break;
        } catch (renameErr) {
          lastRenameErr = renameErr;
          var code = renameErr && renameErr.code;
          if (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES') break;
          if (attempt < 2 && typeof Atomics !== 'undefined' && typeof SharedArrayBuffer !== 'undefined') {
            try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15 * (attempt + 1)); } catch (waitErr) {}
          }
        }
      }
      if (!renamed) {
        if (required) throw lastRenameErr;
        fs.writeFileSync(target, text, 'utf8');
      }
    } else {
      fs.writeFileSync(target, text, 'utf8');
    }
  } catch (e) {
    if (required) throw e;
  } finally {
    try {
      if (typeof fs.unlinkSync === 'function' && (!fs.existsSync || fs.existsSync(tmpPath))) {
        fs.unlinkSync(tmpPath);
      }
    } catch (cleanErr) {}
  }
}

function loadState() { return loadJson(cfg.stateFile || 'state.json'); }

function apiHeaders() {
  return {
    'Accept': 'application/json, text/javascript, */*; q=0.01',
    'X-Requested-With': 'XMLHttpRequest',
    'Origin': cfg.base,
    'Referer': cfg.base + cfg.indexPath + '?gnmkdm=' + cfg.gnmkdm
  };
}

// 用会话 cookie 建一个独立的请求上下文（抢课循环走纯 HTTP，不依赖页面）
// 用 storageState 选项加载 state.json 的 cookie（APIRequestContext 无 addCookies）
async function makeRequestContext() {
  checkRunning();
  var opts = { extraHTTPHeaders: apiHeaders() };
  var st = loadState();
  if (st && Array.isArray(st.cookies) && st.cookies.length) {
    opts.storageState = statePath;
  }
  requestContext = await playwright.request.newContext(opts);
  if (stopped) { await requestContext.dispose(); checkRunning(); }
  return requestContext;
}

/* ---------------------------- 请求与响应解析 ---------------------------- */

function decodeResponse(t) {
  if (!t) return null;
  var data;
  try { data = JSON.parse(t); } catch (e) { data = t; }
  guardResponse(200, data);
  return data;
}

// 当轮命中页与提交前的两项只读响应，最迟在本轮结束时释放。
// 限定数量和大小，避免翻页或并发时堆积大量正文。
var releaseQueue = [];
function releaseReads() {
  return Promise.all(releaseQueue.splice(0).map(function (response) {
    return response.dispose().catch(function () {});
  }));
}
async function apiPost(rc, pathname, obj, decode, preFlattened) {
  checkRunning();
  var form = preFlattened ? (obj || {}) : params.flatten(obj || {});
  // 教务系统无响应时不能无限卡住会话探测，否则不会进入登录页。
  var res = await rc.post(cfg.base + pathname, { form: form, timeout: 15000 });
  var deferRelease = false;
  try {
    var status = res.status();
    var rawText = String(await res.text() || '');
    var rawLen = rawText.length;
    var t = (rawLen && (rawText.charCodeAt(0) <= 32 || rawText.charCodeAt(0) >= 127 ||
      rawText.charCodeAt(rawLen - 1) <= 32 || rawText.charCodeAt(rawLen - 1) >= 127))
      ? rawText.trim() : rawText;
    var loginPage = t.charAt(0) === '<' && (
      /type\s*=\s*["']password|统一身份认证|用户登录|登录已过期|请重新登录/i.test(t) ||
      /\/(?:login|auth|sso)(?:[./?#]|$)/i.test(res.url())
    );
    if (status < 200 || status >= 300 || t.charAt(0) === '<') guardResponse(status, t);
    if (loginPage) {
      throw new SessionError('登录会话失效或需要验证 (HTTP ' + status + ')');
    }
    if (status < 200 || status >= 300) throw new Error('HTTP ' + status);
    if (t.charAt(0) === '<') throw new Error('教务系统暂时返回非登录 HTML 页面');
    var data = (decode || decodeResponse)(t);
    deferRelease = state.querying && !state.dryRun && releaseQueue.length < 3 && t.length <= 256 * 1024 &&
      (decode ? data && data.matched && data.matched.length > 0 : Array.isArray(data));
    return data;
  } finally {
    if (deferRelease) releaseQueue.push(res);
    else await res.dispose().catch(function () {});
  }
}

/* ---------------------------- 模板采集（网络层） ---------------------------- */

var XH_KINDS = [
  ['jxb', /JxbWithKch/],
  ['part', /PartDisplay/],
  ['choosed', /ChoosedDisplay/],
  ['batch', /xkBcZypx/],
  ['submit', /xkBcZyZzxkYzb/],
  ['title', /cxXkTitleMsg/],
  ['tuik', /tuikBc/],
  ['checkwin', /xkJcInXksj/]
];

function classify(url) {
  for (var i = 0; i < XH_KINDS.length; i++) {
    if (XH_KINDS[i][1].test(url)) return XH_KINDS[i][0];
  }
  return null;
}

function observe(kind, o) {
  if (!o) return;
  if (o.bh_id && (!templates.ctx || !templates.ctx.jg_id)) {
    templates.ctx = params.deepCopy(o);
    log('✓ 上下文 ctx 已采集', 'ok');
  }
  if (kind === 'part') {
    var previousKklxdm = templates.query && templates.query.kklxdm;
    if (previousKklxdm && String(o.kklxdm || '') !== String(previousKklxdm)) {
      delete templates.ctx;
      delete templates.submit;
      delete templates.xkkz;
      log('选课类别已变化，已清除旧类别的上下文、提交模板与 xkkz_id', 'info');
    }
    templates.query = params.deepCopy(o);
    if (o.kklxdm) state.kklxdm = String(o.kklxdm);
    log('✓ 查询模板已采集', 'ok');
    if (!templates.ctx && o.bh_id) { templates.ctx = params.deepCopy(o); log('✓ 上下文 ctx 已采集', 'ok'); }
  }
  if (kind === 'submit') {
    templates.submit = params.deepCopy(o);
    log('✓ 提交模板已采集（真实选课参数）', 'ok');
  }
  var xk = params.pickXkkzFromObj(o);
  if (xk && String(xk) !== String(templates.xkkz || '')) { templates.xkkz = xk; log('✓ xkkz_id 已采集/更新', 'ok'); }
}

function attachCapture(page) {
  page.on('request', function (req) {
    try {
      if (!sameOriginUrl(req.url())) return;
      var kind = classify(req.url());
      if (!kind) return;
      var body = req.postData();
      if (!body) return;
      observe(kind, params.qsParse(body));
    } catch (e) {}
  });
}

// 用 config 里 login.username/password 预填登录表单。
// 正方登录框常见选择器：#yhm 用户名 / #mm 密码 / #dl 登录按钮；有验证码(#yzm)则停手等用户补。
async function autoFillLogin(page, maxAttempts) {
  var user = cfg.login && cfg.login.username;
  var pass = cfg.login && cfg.login.password;
  if (!user && !pass) return;
  var baseOrigin = new URL(cfg.base).origin;
  var limit = Math.max(1, Math.min(180, Number(maxAttempts) || 36));
  for (var attempt = 0; attempt < limit; attempt++) {
    var loginFrame = null;
    var filled = null;
    var frames = page.frames();
    for (var frameIndex = 0; frameIndex < frames.length; frameIndex++) {
      try {
        if (new URL(frames[frameIndex].url()).origin !== baseOrigin) continue;
        filled = await frames[frameIndex].evaluate(function (credentials) {
          var u = credentials.user;
          var p = credentials.pass;
          function visible(el) {
            return !!(el && !el.disabled && el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden');
          }
          function usable(el) {
            return !!(el && el.isConnected && !el.disabled && String(el.type || '').toLowerCase() !== 'hidden');
          }
          function find(selectors) {
            var candidates = [];
            for (var i = 0; i < selectors.length; i++) {
              var matches = document.querySelectorAll(selectors[i]);
              for (var j = 0; j < matches.length; j++) candidates.push(matches[j]);
            }
            for (var k = 0; k < candidates.length; k++) if (visible(candidates[k])) return candidates[k];
            for (var m = 0; m < candidates.length; m++) if (usable(candidates[m])) return candidates[m];
            return null;
          }
          function setVal(el, value) {
            try { el.focus(); } catch (e) {}
            var descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
            if (descriptor && descriptor.set) descriptor.set.call(el, value); else el.value = value;
            try {
              ['input', 'change', 'blur'].forEach(function (type) {
                var evt = document.createEvent('HTMLEvents');
                evt.initEvent(type, true, true);
                el.dispatchEvent(evt);
              });
            } catch (e) {}
          }
          var un = find([
            '#yhm', '#username', '#userName', '#account',
            'input[name="yhm"]', 'input[name="username"]', 'input[name="userName"]',
            'input[autocomplete="username"]', 'input[name*="username" i]', 'input[id*="username" i]',
            'input[name*="account" i]', 'input[id*="account" i]',
            'input[placeholder*="用户名"]', 'input[placeholder*="账号"]', 'input[placeholder*="学号"]'
          ]);
          var pw = find([
            '#mm', '#password', '#pwd', '#passWord',
            'input[autocomplete="current-password"]', 'input[type="password"]',
            'input[name*="password" i]', 'input[name*="pwd" i]',
            'input[id*="password" i]', 'input[id*="pwd" i]'
          ]);
          // 只统计可见的密码框：正方登录页有 3 个 display:none 的诱饵 input[type=password]。
          // 不能用 Array.prototype.filter：正方页面脚本把 filter 改写成了回调参数为
          // (index, element, array) 的非标准实现，元素在第二个参数，筛选结果永远是空数组。
          var rawPasswords = document.querySelectorAll('input[type="password"]');
          var visiblePasswordCount = 0;
          for (var pi = 0; pi < rawPasswords.length; pi++) {
            if (usable(rawPasswords[pi]) && visible(rawPasswords[pi])) visiblePasswordCount++;
          }
          if (pw && (!visible(pw) || visiblePasswordCount > 1)) return { user: false, pass: false };
          if (u && un) setVal(un, u);
          if (p && pw) setVal(pw, p);
          return { user: !!(u && un), pass: !!(p && pw) };
        }, { user: user || '', pass: pass || '' });
        if (filled.user && filled.pass) {
          loginFrame = frames[frameIndex];
          break;
        }
      } catch (e) {}
    }
    if (!loginFrame) {
      if (attempt > 0 && page.frames().some(function (frame) { try { return new URL(frame.url()).origin === baseOrigin && /\/xsxk\//.test(frame.url()); } catch (e) { return false; } })) return;
      await sleep(420);
      continue;
    }
    log('登录表单自动填充: 用户名✓ 密码✓', 'ok');
    var hasCap = false;
    try {
      hasCap = await loginFrame.evaluate(function () {
        function visible(el) { return !!(el && !el.disabled && el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden'); }
        var selectors = [
          '#yzm', 'input[name*="yzm"]', 'input[id*="yzm"]',
          'input[placeholder*="验证码"]', 'input[name*="captcha" i]', 'input[id*="captcha" i]'
        ];
        for (var i = 0; i < selectors.length; i++) if (visible(document.querySelector(selectors[i]))) return true;
        return false;
      });
    } catch (e) {}
    if (hasCap) {
      log('检测到验证码，请在浏览器里填验证码后点登录', 'warn');
      return;
    }
    await sleep(700);
    if (await loginFrame.evaluate(verification.visible, false).catch(function () { return false; })) {
      pauseForRestriction('verification');
      checkRunning();
    }
    try {
      var clicked = await loginFrame.evaluate(function () {
        var direct = document.querySelector('#dl, input[value*="登录"]');
        if (direct) { direct.click(); return true; }
        var els = document.querySelectorAll('button, a, input[type=button], input[type=submit]');
        for (var i = 0; i < els.length; i++) {
          var text = String(els[i].textContent || els[i].value || '').replace(/\s+/g, '');
          if (text.indexOf('登录') > -1) { els[i].click(); return true; }
        }
        return false;
      });
      if (clicked) log('已自动点击登录按钮（若后续停在验证码页，补一下验证码即可）', 'info');
      else log('找不到登录按钮，请手动点登录', 'warn');
    } catch (e) {
      log('登录按钮状态发生变化，请在浏览器中确认是否已进入教务系统。', 'warn');
    }
    return;
  }
  log('暂未识别到登录输入框；请检查教务页面是否已正常加载，刷新后程序会继续等待。', 'warn');
}

// 登录后若页面没自动发查询请求，程序化点一次"查询"按钮逼出 PartDisplay
async function tryTriggerQuery(page) {
  try {
    var found = await page.evaluate(function () {
      var els = document.querySelectorAll('button, a, input[type=button], input[type=submit]');
      for (var i = 0; i < els.length; i++) {
        var el = els[i];
        var txt = (el.textContent || el.value || '') + '';
        if (txt.indexOf('查询') > -1) { el.click(); return true; }
      }
      return false;
    });
    if (found) log('已尝试触发页面查询', 'info');
  } catch (e) {}
}

/* ---------------------------- 登录与会话 ---------------------------- */

async function ensureLogin() {
  var saved = loadJson(cfg.templatesFile || 'templates.json');
  var savedMeta = loadJson('session-meta.json', { failClosed: true });
  if (!identityMatchesSaved(savedMeta) || !identityMatchesSaved(saved && saved._meta)) {
    log('检测到本地会话或模板与当前账号身份不一致，已隔离旧会话并转入重新登录。', 'warn');
    return doLogin(false, true);
  }
  if (saved && saved.ctx && saved.query && loadState()) {
    templates = saved;
    if (saved.query.kklxdm) state.kklxdm = String(saved.query.kklxdm);
    report('验证会话');
    log('发现已保存模板与会话，探测会话有效性…', 'info');
    var rc;
    try {
      rc = await makeRequestContext();
    } catch (error) {
      checkRunning();
      log('无法读取保存的会话，转入浏览器登录', 'warn');
    }
    if (rc) {
      for (var attempt = 0; ; attempt++) {
        try {
          await apiPost(rc, '/xsxk/zzxkyzb_cxZzxkYzbChoosedDisplay.html', params.fetchChoosedParams(templates));
          log('✓ 会话有效，直接进入抢课循环', 'ok');
          return rc;
        } catch (error) {
          checkRunning();
          if (error instanceof SessionError) {
            log('会话已过期，需要重新登录', 'warn');
            break;
          }
          // 校园网短时不可达不代表登录失效。继续复用原上下文，直到明确要求登录。
          var delay = Math.min(10, Math.pow(2, Math.min(attempt, 4)));
          log('会话探测暂时失败，保留原会话，' + delay + ' 秒后重试: ' + error.message.split('\n')[0], 'warn');
          report('保留会话，等待系统响应');
          await sleep(delay * 1000);
        }
      }
      await rc.dispose().catch(function () {});
    }
  }
  return doLogin();
}

async function doLogin(manual, freshContext) {
  // 只以新窗口采集的模板判定登录完成。旧模板不能让登录窗口提前关闭。
  templates = { ctx: null, query: null, submit: null, xkkz: null };
  report('等待登录或验证码');
  log('== 需要登录 ==', 'info');
  log('即将弹出浏览器打开选课页。', 'info');
  if (cfg.login && cfg.login.username) {
    log('已配置教务账号，将自动填充登录表单。', 'info');
  } else {
    log('未配置账号（config.json 的 login），请手动登录。', 'info');
  }
  log('若登录页有验证码，请在浏览器里补上并点登录。', 'info');
  log('登录后页面会自动发初始化请求，脚本在后台采集请求参数。', 'info');
  log('检测到模板就绪后，本工具自动进入抢课循环。', 'info');

  var browser = await launchBrowser({ headless: !!cfg.headless });
  var st = freshContext ? null : loadState();
  var context;
  try {
    context = await browser.newContext(st && st.cookies && st.cookies.length ? { storageState: statePath } : {});
  } catch (error) {
    log('保存的浏览器会话无法加载，请重新登录', 'warn');
    context = await browser.newContext();
  }
  var page = await context.newPage();
  loginPage = page;
  verification.watch(page,cfg.base,function () {
    if (loginPage === page) pauseForRestriction('verification');
  });
  var lastSessionSave = 0, finalizingLogin = false;
  function persistLoginSession() {
    if (Date.now() - lastSessionSave < 1200) return;
    lastSessionSave = Date.now();
    if (!stopped && !freshContext && !waitingForUser && !finalizingLogin && loginPage === page) {
      persistSession(context, true).catch(function () {});
    }
  }
  page.on('framenavigated', function (frame) {
    if (frame === page.mainFrame() && sameOriginUrl(frame.url()) && /\/xsxk\//.test(frame.url())) persistLoginSession();
  });
  page.on('response', function (response) {
    protection.inspectLoginResponse(response, cfg.base).then(function (kind) {
      if (kind && loginPage === page && !page.isClosed()) pauseForRestriction(kind);
    }).catch(function () {});
    if (sameOriginUrl(response.url()) && /\/xsxk\//.test(response.url()) && response.ok()) persistLoginSession();
  });
  attachCapture(page);
  var navigationReady = true;
  try {
    await navigateSelection(page);
  } catch (e) {
    checkRunning();
    navigationReady = false;
    var detail = String(e && e.message || e);
    if (/TIMED_OUT|Timeout/i.test(detail)) log('连接教务系统超时，请确认校园网或 VPN 可用后在浏览器中刷新。', 'warn');
    else if (/NAME_NOT_RESOLVED|ENOTFOUND/i.test(detail)) log('暂时无法解析教务系统地址，请检查网络后刷新页面。', 'warn');
    else log('暂时无法打开教务系统，请检查网络后在浏览器中刷新。', 'warn');
  }
  checkRunning();
  if (manual) log('短时间内再次失效，请手动完成登录并在选课页查询', 'warn');
  else await autoFillLogin(page, navigationReady ? 36 : 150);

  var deadline = Date.now() + (cfg.loginTimeoutMin || 5) * 60000;
  var triggered = 0;
  while (!templates.ctx || !templates.query) {
    checkRunning();
    if (page.isClosed() || !browser.isConnected()) throw new Error('登录窗口已关闭，请重新启动该档案');
    if (Date.now() >= deadline) {
      log('仍在等待登录、验证码或选课页查询。请在浏览器完成操作，脚本将继续等待。', 'warn');
      deadline = Date.now() + (cfg.loginTimeoutMin || 5) * 60000;
      triggered = 0;
    }
    if (templates.ctx && !templates.query && triggered < 3) {
      await tryTriggerQuery(page);
      triggered++;
    }
    await sleep(1000);
  }

  log('模板已就绪，保存会话…', 'ok');
  if (templates.query && templates.query.kklxdm) state.kklxdm = String(templates.query.kklxdm);
  checkRunning();
  finalizingLogin = true;
  await persistSession(context);
  var rc = await makeRequestContext();
  await browser.close();
  loginPage = null;
  log('会话已保存（' + (cfg.stateFile || 'state.json') + '）。下次运行可跳过登录直接复用。', 'ok');
  return rc;
}

/* ---------------------------- 抢课循环 ---------------------------- */

function hasSecondTarget() { return targetGroups.second.length > 0; }

var cachedRoleGroups = null;
var cachedRoleGrades = null;
var cachedRoleMatcher = null;
// 该课程命中的槽位（primary / second）。年级过滤与关键词规则与匹配器一致。
function courseRole(course) {
  if (!cachedRoleMatcher || cachedRoleGroups !== targetGroups || cachedRoleGrades !== state.njdm) {
    cachedRoleGroups = targetGroups;
    cachedRoleGrades = state.njdm;
    cachedRoleMatcher = matchLib.compileRoleMatcher(targetGroups, state.njdm);
  }
  return cachedRoleMatcher(course);
}

// 任务是否完成：单门=主选选上；两节都选=两个槽位都选上；备选=任一槽位选上。
function goalSatisfied() {
  if (!hasSecondTarget()) return !!state.chosen.primary;
  if (targetGroups.mode === 'backup') return !!(state.chosen.primary || state.chosen.second);
  return !!(state.chosen.primary && state.chosen.second);
}

// 选上（提交确认或已选课表已包含）时记录槽位完成。
function markChosen(course) {
  var role = courseRole(course);
  if (!role) return;
  delete state.failures[selectionKey(course)];
  if (role.primary) state.chosen.primary = true;
  if (role.second) state.chosen.second = true;
  if (goalSatisfied()) {
    log('[完成] 本轮目标已全部选上，停止继续查询' + (targetGroups.mode === 'backup' && state.chosen.second && !state.chosen.primary ? '（已选备选课）' : ''), 'ok');
  }
}

function canAttempt(course) {
  var key = selectionKey(course);
  if (state.claim[key]) return false;
  var cd = state.cooldown[key];
  if (cd && Date.now() < cd) return false;
  return true;
}

function markCooldown(course, ms) {
  state.cooldown[selectionKey(course)] = Date.now() + ms;
}

// 同一个教学班连续被拒时逐步拉长重试间隔（2s → 4s → 8s → 16s → 30s 封顶），
// 门次/学分之类的规则性拒绝直接 30s，避免一秒一次地撞教务接口被当成异常流量。
function rejectionCooldown(course, msg) {
  var key = selectionKey(course);
  var text = String(msg || '');
  var prev = state.failures[key];
  var count = prev && prev.msg === text ? prev.count + 1 : 1;
  state.failures[key] = { msg: text, count: count };
  if (/门次|学分|不可选|不允许|是否允许/.test(text)) return 30000;
  return Math.min(30000, 2000 * Math.pow(2, Math.min(count - 1, 4)));
}

// 每次仍读取新响应。仅在同一会话、同一组目标下，逐字相同的课程页可复用匹配结果。
// 每页只留最后一份文本和命中行，最多 10 页，过大的响应不保留。
var queryCache = new WeakMap();
function summarizePage(res, match) {
  if (res && !Array.isArray(res) && !Object.prototype.hasOwnProperty.call(res, 'tmpList')) {
    throw new Error('未收到课程列表，请检查选课入口或系统状态');
  }
  var list = res && Array.isArray(res.tmpList) ? res.tmpList : (Array.isArray(res) ? res : []);
  var first = list[0], last = list[list.length - 1];
  var signature = list.length + '|' + String((first && (first.jxb_id || first.kch)) || '') + '|' +
    String((last && (last.jxb_id || last.kch)) || '');
  var matched = [];
  for (var i = 0; i < list.length; i++) {
    var role = match(list[i]);
    if (role) matched.push({ course: list[i], role: role });
  }
  return { count: list.length, signature: signature, matched: matched };
}

async function doQuery(rc) {
  var cache = queryCache.get(rc);
  if (!cache || cache.groups !== targetGroups || cache.grades !== state.njdm) {
    cache = { groups: targetGroups, grades: state.njdm, pages: [],
      match: matchLib.compileRoleMatcher(targetGroups, state.njdm) };
    queryCache.set(rc, cache);
  }
  function decodePage(text) {
    var previous = cache.pages[page];
    if (previous && previous.text === text) return previous.result;
    var result = summarizePage(decodeResponse(text), cache.match);
    // 每个账号最多留 1M 个字符，避免十个大页都常驻内存。
    cache.chars = (cache.chars || 0) - (previous ? previous.text.length : 0);
    cache.pages[page] = null;
    if (cache.chars + text.length <= 1024 * 1024) {
      cache.pages[page] = { text: text, result: result };
      cache.chars += text.length;
    }
    return result;
  }
  var pageSize = params.QUERY_PAGE_SIZE || 50;
  var count = 0, matched = [], seen = new Set();
  // 已核对成功或待确认的目标可以从可选列表消失。不再为它继续翻页。
  // 备选模式仍须优先找主选（且主选待确认期间仍冻结备选）；干跑仍展示完整命中结果。
  var both = !state.dryRun && hasSecondTarget() && targetGroups.mode === 'both';
  var primary = both && state.chosen.primary, second = both && state.chosen.second;
  var previousSignature = '';
  var quotaRoundSeqLocal = quotaTracker ? ++quotaRoundSeq : 0;
  // templates.query / templates.ctx / liveState 均以整体替换方式更新，禁止原地修改。
  var liveKeys = params.LIVE_PARAM_KEYS || ['xkkz_id', 'xklc', 'xkxnm', 'xkxqm', 'njdm_id', 'zyh_id', 'kklxdm', 'rlkz', 'cdrlkz', 'rlzlkz', 'rwlx', 'xqh_id'];
  var flatKeyParts = [state.kklxdm || ''];
  for (var li = 0; li < liveKeys.length; li++) {
    var lk = liveKeys[li];
    flatKeyParts.push(liveState && liveState[lk] != null ? String(liveState[lk]) : '');
  }
  var flatKey = flatKeyParts.join('|');
  if (!cache.flatBase || cache.tplQuery !== templates.query || cache.tplCtx !== templates.ctx ||
      cache.liveRef !== liveState || cache.flatKey !== flatKey) {
    cache.flatBase = params.flatten(params.buildQueryParams(templates, state.kklxdm, 1, liveState, true));
    cache.tplQuery = templates.query;
    cache.tplCtx = templates.ctx;
    cache.liveRef = liveState;
    cache.flatKey = flatKey;
  }
  for (var page = 1; page <= 10; page++) {
    var pageForm = Object.assign({}, cache.flatBase);
    pageForm.kspage = String(page);
    var result = await apiPost(rc, '/xsxk/zzxkyzb_cxZzxkYzbPartDisplay.html', pageForm, decodePage, true);
    if (!result.count || result.signature === previousSignature) break;
    previousSignature = result.signature;
    count += result.count;
    for (var item of result.matched) {
      if (quotaTracker) quotaTracker.observe(item.course, { roundId: quotaRoundSeqLocal, source: 'PartDisplay' });
      primary = primary || item.role.primary;
      second = second || item.role.second;
      var key = selectionKey(item.course);
      if (seen.has(key)) continue;
      seen.add(key);
      // 命中时间属于本轮，不能随课程页缓存复用。
      matched.push({ course: item.course, role: item.role, matchedAt: Date.now() });
    }
    if (result.count < pageSize) break;
    if (primary && (!hasSecondTarget() || targetGroups.mode === 'backup' || second)) break;
  }
  return { count: count, matched: matched };
}

async function scanOnce(rc) {
  if (state.querying) return [];
  state.querying = true;
  try {
    if (goalSatisfied()) { report('已完成', '已选中'); return []; }
    var win = getScheduleWindow();
    if (win.stopMs && Date.now() >= win.stopMs) {
      log('[定时窗口] 已到达最晚停止时间，停止任务（不发起写操作）', 'warn');
      report('已达截止时间，已停止');
      stopped = true;
      return [];
    }
    // 提交后目标可能从可选列表消失。复核独立于可选列表，不依赖再次命中。
    for (var key of Object.keys(state.pending)) {
      checkRunning();
      await maybeAutoSelect(rc, state.pending[key]);
    }
    checkRunning();
    if (goalSatisfied()) { report('已完成', '已选中'); return []; }
    var query = await doQuery(rc);
    state.queryFailures = 0;
    lastErrorText = '';
    report('轮询中');
    log('[查询] 返回 ' + query.count + ' 门课', 'info');
    var matched = query.matched;
    var hits = matched.map(function (item) { return item.course; });
    if (!matched.length) return hits;
    log('[命中] ' + matched.map(function (item) {
      var tag = '';
      if (hasSecondTarget()) tag = item.role.primary ? '主选/第一节 ' : '备选/第二节 ';
      return tag + '[' + item.course.kch + ']' + item.course.kcmc;
    }).join(' / '), 'hit');
    if (state.dryRun) return hits;
    if (win.earliestMs && Date.now() < win.earliestMs) {
      log('[定时窗口] 仍处于准备期（未到最早允许提交时间），跳过写操作', 'info');
      return hits;
    }

    // 备选模式（双向互斥）：任一候选已选立即停止，任一候选待确认期间仅核对不发起新提交。
    // 两节都选模式：两个槽位独立计算，选上一个槽位后跳过该槽位剩余教学班。
    matched.sort(function (a, b) { return (b.role.primary ? 1 : 0) - (a.role.primary ? 1 : 0); });
    for (var j = 0; j < matched.length; j++) {
      checkRunning();
      if (goalSatisfied()) break;
      var item = matched[j];
      var current = item.role;
      if (current.primary && state.chosen.primary) continue;
      if (current.second && !current.primary && state.chosen.second) continue;
      if (isBackupMode()) {
        if (state.chosen.primary || state.chosen.second) break;
        var itemKey = selectionKey(item.course);
        var isSelfPending = Boolean(state.pending[itemKey]);
        if (!isSelfPending && hasPendingBackupGroup()) {
          log('[互斥] 主备组存在待确认/未知结果，只允许核对，不提交: [' + item.course.kch + '] ' + item.course.kcmc, 'warn');
          continue;
        }
        if (!current.primary && current.second && !isSelfPending) {
          log('[备选] 主选本轮未选上，尝试备选: [' + item.course.kch + '] ' + item.course.kcmc, 'warn');
        }
      }
      await maybeAutoSelect(rc, item.course, item.matchedAt);
    }
    return hits;
  } catch (e) {
    checkRunning();
    if (e instanceof SessionError) throw e;
    state.queryFailures = (state.queryFailures || 0) + 1;
    lastErrorText = String(e.message || '').slice(0, 120);
    report('查询异常，重试中');
    log('[查询] 失败: ' + e.message, 'err');
    return [];
  } finally {
    if (releaseQueue.length) await releaseReads();
    state.querying = false;
  }
}

function selectionKey(course) {
  return String(course.jxb_id || course.jxbmc || course.jxb || course.kch || course.kch_id).toUpperCase();
}

function includesTeachingClass(list, course) {
  return Array.isArray(list) && list.some(function (item) {
    return item && matchLib.sameTeachingClass(course, item);
  });
}

function syncChosenFromSelectedList(selectedList) {
  if (!Array.isArray(selectedList) || !selectedList.length) return;
  for (var i = 0; i < selectedList.length; i++) {
    var item = selectedList[i];
    if (!item) continue;
    var r = courseRole(item);
    if (!r) continue;
    var needSync = (r.primary && !state.chosen.primary) || (r.second && !state.chosen.second);
    var pKeys = Object.keys(state.pending);
    for (var j = 0; j < pKeys.length; j++) {
      var pk = pKeys[j];
      var pCourse = state.pending[pk];
      if (!pCourse || !matchLib.sameTeachingClass(pCourse, item)) continue;
      var pEntry = (state.pendingLedger && state.pendingLedger[pk]) || pCourse._ledgerEntry || null;
      delete state.pending[pk];
      if (state.pendingRoles) delete state.pendingRoles[pk];
      if (state.pendingLedger) delete state.pendingLedger[pk];
      if (ledger) {
        var entryToConfirm = pEntry || ledger.isTargetUnknown(pk, ledgerFilter(), 'select');
        if (entryToConfirm) {
          try { ledger.transition(entryToConfirm, 'confirmed', '已选课列表复核确认'); } catch (le) {}
        }
      }
      state.claim[pk] = true;
      var pKch = String(pCourse.kch || pCourse.kch_id || '');
      if (pKch) state.claim[pKch] = true;
      state.cooldown[pk] = 0;
      needSync = true;
    }
    if (needSync) markChosen(item);
  }
}

var cachedCtxRef = null, cachedCtxFlat = null;
async function maybeAutoSelect(rc, course, matchedAt) {
  var kch = String(course.kch || course.kch_id);
  if (!canAttempt(course)) return;
  var key = selectionKey(course);
  var pending = state.pending[key];
  var desc = '[' + kch + '] ' + course.kcmc;
  if (!pending && ledger) {
    var priorUnknown = ledger.isTargetUnknown(key, ledgerFilter(), 'select');
    if (priorUnknown) {
      state.pending[key] = course;
      pending = course;
      if (state.pendingLedger) state.pendingLedger[key] = priorUnknown;
      var prRole = courseRole(course);
      if (prRole) state.pendingRoles[key] = prRole;
      report(null, '提交待确认');
    }
  }
  if (!pending && isBackupMode() && (state.chosen.primary || state.chosen.second || hasPendingBackupGroup())) {
    log('[互斥] 主备组已有已选或待确认记录，跳过发起新提交: ' + desc, 'warn');
    return;
  }
  // 仅并行同一教学班的两项只读查询。两者均结束后再判定，待确认的班只复核。
  var started = Date.now();
  var timing = { matched: matchedAt || started, started: started };
  var curCtx = templates.ctx || null;
  if (!cachedCtxFlat || cachedCtxRef !== curCtx) {
    cachedCtxRef = curCtx;
    cachedCtxFlat = params.flatten(curCtx || {});
  }
  var [selected, detail] = await Promise.allSettled([
    // apiPost 在发起请求前已拍平成独立表单，不必再序列化一份模板。
    apiPost(rc, '/xsxk/zzxkyzb_cxZzxkYzbChoosedDisplay.html', cachedCtxFlat, undefined, true),
    pending ? null : fetchJxb(rc, course).then(function (row) {
      timing.detail = Date.now();
      return row;
    })
  ]);
  checkRunning();
  timing.checked = Date.now();
  // 已选检测：目标已在已选课表中 → 明确提示并标记完成；若已选列表不可用则暂停写操作，绝不冒险提交！
  var selectedUnavailable = false;
  try {
    if (selected.status === 'rejected') throw selected.reason;
    if (!Array.isArray(selected.value)) throw new Error('已选列表返回结构异常');
    if (includesTeachingClass(selected.value, course)) {
      var pendingEntry = (state.pendingLedger && state.pendingLedger[key]) || (pending && pending._ledgerEntry) || null;
      delete state.pending[key];
      if (state.pendingRoles) delete state.pendingRoles[key];
      if (state.pendingLedger) delete state.pendingLedger[key];
      if (pending && ledger && pendingEntry) {
        try { ledger.transition(pendingEntry, 'confirmed', '已选课列表复核确认'); } catch (le) {}
      } else if (pending && ledger) {
        var unk = ledger.isTargetUnknown(key, ledgerFilter(), 'select');
        if (unk) { try { ledger.transition(unk, 'confirmed', '已选课列表复核确认'); } catch (le) {} }
      }
      report(null, '已选中');
      log('[已选] ' + desc + ' 已在你的已选课表中，无需重复抢，标记完成', 'ok');
      notify('已选课程', course.kcmc + ' 已在已选课表中', 'success', { status: 'confirmed' });
      state.claim[key] = true;
      state.claim[kch] = true;
      state.cooldown[key] = 0;
      markChosen(course);
      return;
    }
    syncChosenFromSelectedList(selected.value);
    if (isBackupMode() && (state.chosen.primary || state.chosen.second)) {
      report(null, '已选中');
      log('[已选] 互斥组内已有候选在已选课表中，无需提交: ' + desc, 'ok');
      return;
    }
    var curRole = courseRole(course);
    if (!isBackupMode() && curRole &&
      (!curRole.primary || state.chosen.primary) &&
      (!curRole.second || state.chosen.second)) {
      return;
    }
  } catch (e) {
    if (e instanceof SessionError) throw e;
    selectedUnavailable = true;
    log('[已选检测] 查询已选课失败，本轮暂停写操作: ' + e.message, 'warn');
  }
  if (pending) {
    markCooldown(course, 15000);
    return;
  }
  if (selectedUnavailable) {
    markCooldown(course, 5000);
    return;
  }
  if (isBackupMode() && (state.chosen.primary || state.chosen.second || hasPendingBackupGroup())) {
    log('[互斥] 主备组存在已选或待确认记录，跳过提交: ' + desc, 'warn');
    return;
  }
  // scanOnce 已串行化。仅在班号核实后标记完成，避免会话异常留下永久占用。
  try {
    await selectFlow(rc, course, detail, timing);
  } catch (e) {
    checkRunning();
    if (e instanceof SessionError) throw e;
    log('[选课] ' + desc + ' 流程异常: ' + e.message, 'err');
    markCooldown(course, 2000);
    state.claim[key] = false;
  }
}

async function fetchJxb(rc, course) {
  var p = params.fetchJxbParams(templates, course, state.kklxdm, liveState, true);
  var res = await apiPost(rc, '/xsxk/zzxkyzbjk_cxJxbWithKchZzxkYzb.html', p);
  // 服务端对"无可用可选教学班"返回 "0"（字符串）或空数组
  if (res === '0' || res === 0) throw new NoClassError('教学班详情返回"0"：该课当前无可用可选教学班');
  var arr = Array.isArray(res) ? res : [];
  if (!arr.length) throw new NoClassError('教学班详情为空：该课当前无可用可选教学班');
  for (var i = 0; i < arr.length; i++) {
    if (course.jxb_id && String(arr[i].jxb_id).toUpperCase() === String(course.jxb_id).toUpperCase()) return arr[i];
  }
  throw new NoClassError('教学班详情未包含目标教学班 ID，已停止提交以避免误选其他班');
}

// 提交选课必须走页面里的 jQuery.post（XHR）。单独维持一个无头页面，以保留页面会话与权限。
var submitBrowser = null, submitContext = null, submitPage = null;
async function getSubmitPage(rc) {
  checkRunning();
  if (submitPage && !submitPage.isClosed()) return submitPage;
  await closeSubmitPage();
  var st = await rc.storageState();
  try {
    submitBrowser = host.browser ? await host.browser() : await launchBrowser({ headless: true });
    checkRunning();
    submitContext = await submitBrowser.newContext({ storageState: st });
    checkRunning();
    submitPage = await submitContext.newPage();
    if (typeof submitPage.route === 'function') {
      await submitPage.route('**/*', function (route) {
        var rt = route.request().resourceType();
        if (rt === 'image' || rt === 'media' || rt === 'font') return route.abort().catch(function () {});
        return route.continue().catch(function () {});
      });
    }
    var watched = submitPage;
    verification.watch(watched,cfg.base,function () {
      if (submitPage === watched) pauseForRestriction('verification');
    });
    await navigateSelection(submitPage);
    if (!/\/xsxk\//.test(submitPage.url())) throw new SessionError('选课页需要重新登录');
    return submitPage;
  } catch (error) {
    await closeSubmitPage();
    throw error;
  }
}
async function closeSubmitPage() {
  var b = host.browser ? submitContext : submitBrowser;
  submitBrowser = null; submitContext = null; submitPage = null;
  liveState = null; liveLoadedAt = 0;
  if (b) await b.close().catch(function () {});
}
async function syncSubmitCookies(rc) {
  if (!submitContext) return;
  // 只补提交页面里还没有的 cookie，不覆盖页面运行中自己刷新过的 cookie。
  var [st, existing] = await Promise.all([
    rc.storageState(),
    submitContext.cookies().catch(function () { return []; })
  ]);
  var have = Object.create(null);
  (existing || []).forEach(function (c) { have[c.name + '|' + c.domain + '|' + c.path] = true; });
  var missing = (st.cookies || []).filter(function (c) { return !have[c.name + '|' + c.domain + '|' + c.path]; });
  if (missing.length) await submitContext.addCookies(missing).catch(function () {});
}
// 从当前选课页读动态参数：轮次 xkkz_id、xklc、学期、选课规则开关等。
// 下一轮/下学期这些值变了，页面会给出新值，程序自动跟着变。
async function readLiveState(page, expectedRound) {
  if (!/\/xsxk\//.test(page.url())) throw new SessionError('选课页需要重新登录');
  await page.waitForFunction(function (round) {
    var e = document.getElementById('xkkz_id');
    if (e) return !!e.value;
    // 有些页面只提供原本就支持的 firstXkkzId。仅在本次详情也确认了
    // 同一轮次、页面已加载且提交脚本就绪时提前结束等待。
    if (!round || document.readyState !== 'complete') return false;
    var first = document.getElementById('firstXkkzId');
    var category = document.getElementById('kklxdm');
    return !!(first && first.value === round && category && category.value &&
      typeof jQuery !== 'undefined' && typeof jQuery.post === 'function');
  }, expectedRound || null, { timeout: 15000 }).catch(function () {});
  checkRunning();
  var raw = await page.evaluate(function () {
    function v(id) { var e = document.getElementById(id); return e ? String(e.value == null ? '' : e.value) : null; }
    var out = {};
    ['xkkz_id', 'firstXkkzId', 'xklc', 'xkxnm', 'xkxqm', 'njdm_id', 'zyh_id', 'kklxdm', 'rlkz', 'cdrlkz', 'rlzlkz', 'rwlx', 'xqh_id', 'qz', 'cxcykclxxskg'].forEach(function (id) { out[id] = v(id); });
    if (!out.xkkz_id) out.xkkz_id = out.firstXkkzId;
    if ((!out.xkkz_id || !out.kklxdm) && document.body) out.problem = document.body.innerText.slice(0, 2048);
    var h = document.querySelector('h5');
    out.roundText = h ? String(h.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 160) : '';
    return out;
  });
  if (raw.problem) guardResponse(200, raw.problem);
  var live = {};
  Object.keys(raw).forEach(function (k) {
    if (raw[k] !== null && raw[k] !== undefined && String(raw[k]).trim() !== '') live[k] = String(raw[k]).trim();
  });
  if (!live.kklxdm || !live.xkkz_id) throw new SessionError('选课页参数未加载，需要重新登录');
  if (!live.qz) live.qz = '0';
  live.roundText = raw.roundText || '';
  return live;
}
async function ensureLiveState(rc, detail) {
  var page = await getSubmitPage(rc);
  var now = Date.now();
  if (liveState && (now - liveLoadedAt) < 10 * 60 * 1000) {
    await syncSubmitCookies(rc);
    return liveState;
  }
  if (liveLoadedAt) {
    // 超过 10 分钟重新载入选课页，轮次切换后能拿到新的 xkkz_id / 规则开关
    await navigateSelection(page);
    if (!/\/xsxk\//.test(page.url())) { await closeSubmitPage(); throw new SessionError('选课页需要重新登录'); }
  }
  await syncSubmitCookies(rc);
  liveState = await readLiveState(page, params.pickXkkzFromObj(detail));
  liveLoadedAt = Date.now();
  return liveState;
}
// 所有会改变教务状态的提交（选课、退选）统一走页面里的 jQuery.post，
// 带超时，避免请求卡住后整个循环停摆。
async function pagePost(rc, pathname, form, timeoutMs, timing, course, detail, onBeforeSend, writeMeta) {
  // ensureLiveState 已同步 cookie。选课表单用本次校验过的页面参数构造，退选沿用现有表单。
  var live = await ensureLiveState(rc, detail);
  checkRunning();
  if (typeof form === 'function') form = form(live);
  var page = submitPage;
  if (typeof onBeforeSend === 'function') onBeforeSend();
  writing = writeMeta || {course:course};
  try {
    return await sendPageForm(page, pathname, form, timeoutMs, timing);
  } finally {
    writing = null;
    if (releaseQueue.length) await releaseReads();
  }
}
async function sendPageForm(page, pathname, form, timeoutMs, timing) {
  var outcome = await page.evaluate(function (arg) {
    return new Promise(function (resolve) {
      if (typeof jQuery === 'undefined' || typeof jQuery.post !== 'function') {
        resolve({ notSent: true, reason: '提交页面 jQuery.post 未就绪' });
        return;
      }
      var settled = false;
      function finish(data, status, errorBody) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ sentAt: sentAt, data: data, status: status, errorBody: errorBody });
      }
      var timer = setTimeout(function () {
        finish({ flag: '', msg: '提交请求超时' });
      }, arg.timeout);
      var sentAt = Date.now();
      jQuery.post(arg.url, arg.form, function (data) { finish(data); }).fail(function (xhr) {
        finish({ flag: '', msg: 'HTTP ' + (xhr && xhr.status) }, xhr && xhr.status,
          xhr && (xhr.responseJSON || String(xhr.responseText || '').slice(0, 4096)));
      });
    });
  }, { url: cfg.base + pathname, form: form, timeout: timeoutMs || 20000 });
  if (outcome && outcome.notSent) {
    var notSentErr = new Error(outcome.reason || '提交页面 jQuery.post 未就绪');
    notSentErr.notSent = true;
    throw notSentErr;
  }
  if (timing) {
    lastLatencyMs = outcome.sentAt - timing.matched;
    log('[耗时] 命中至发起提交 ' + lastLatencyMs + 'ms（翻页和排队 ' +
      (timing.started - timing.matched) + 'ms，已选与详情 ' + (timing.checked - timing.started) +
      'ms，页面准备 ' + (outcome.sentAt - timing.checked) + 'ms），详情返回至发起提交 ' +
      (outcome.sentAt - timing.detail) + 'ms', 'dim');
  }
  try {
    guardResponse(outcome.status || 200, outcome.errorBody || outcome.data);
    if (typeof outcome.data === 'string' && /type\s*=\s*["']password|统一身份认证|用户登录/.test(outcome.data)) {
      throw new SessionError('提交时登录会话已失效，需要重新登录');
    }
  } catch (error) {
    if (error instanceof SessionError) await closeSubmitPage();
    throw error;
  }
  return outcome.data;
}
async function submitSelect(rc, course, detail, timing, onBeforeSend) {
  if (state.dryRun) throw new Error('干跑模式禁止发起选课写操作');
  return pagePost(rc, '/xsxk/zzxkyzbjk_xkBcZyZzxkYzb.html', function (live) {
    return params.buildSubmitParams(templates, course, detail, state.kklxdm, live);
  }, 20000, timing, course, detail, onBeforeSend);
}
submitSelect._supportsBeforeSend = true;

async function executeSubmitWithLedger(rc, course, detail, timing, handleOptions) {
  if (state.dryRun) throw new Error('干跑模式禁止发起选课写操作');
  var key = selectionKey(course);
  var desc = '[' + (course.kch || course.kch_id) + '] ' + course.kcmc;
  var winPre = checkWriteWindow('选课提交');
  if (winPre !== 'ok') {
    state.claim[key] = false;
    if (winPre === 'early') markCooldown(course, 1000);
    return { status: 'notSent', reason: winPre === 'stopped' ? '已到达最晚停止时间' : '尚未到达最早允许提交时间' };
  }
  var roleObj = courseRole(course);
  var roleName = roleObj ? (roleObj.primary && roleObj.second ? 'both' : roleObj.primary ? 'primary' : 'second') : 'primary';
  var ledgerEntry = null;
  var sentMarked = false;
  function markSending() {
    if (sentMarked) return;
    var winBefore = checkWriteWindow('选课提交');
    if (winBefore !== 'ok') {
      var winErr = new Error(winBefore === 'stopped' ? '已到达最晚停止时间，中止选课提交' : '尚未到达最早允许提交时间，跳过选课提交');
      winErr.notSent = true;
      winErr.windowBlocked = winBefore;
      throw winErr;
    }
    sentMarked = true;
    try {
      ledgerEntry = ledger.append({
        profileId: cfg.profileId || '',
        origin: expectedOrigin(),
        accountHash: accountHash,
        termKey: currentTermKey(),
        batchKey: cfg.batchKey || '',
        jxbKey: key,
        kch: String(course.kch || course.kch_id || ''),
        jxb_id: String(course.jxb_id || ''),
        jxbmc: String(course.jxbmc || course.jxb || ''),
        role: roleName,
        op: 'select',
        status: 'prepared',
        reason: '准备发起选课提交'
      });
      // 发起前升级为 unknown：若进程崩溃/网络超时/重启，未核实前禁止再次提交或切备选。
      ledgerEntry = ledger.transition(ledgerEntry, 'unknown', '提交即将发出，等待教务结果');
    } catch (ledgerErr) {
      ledgerErr.ledgerWriteFailed = true;
      throw ledgerErr;
    }
    state.pending[key] = course;
    if (state.pendingLedger) state.pendingLedger[key] = ledgerEntry;
    if (roleObj && state.pendingRoles) state.pendingRoles[key] = roleObj;
  }
  var res;
  try {
    if (submitSelect && submitSelect._supportsBeforeSend) {
      res = await submitSelect(rc, course, detail, timing, markSending);
    } else {
      markSending();
      res = await submitSelect(rc, course, detail, timing);
    }
  } catch (submitErr) {
    if (submitErr && submitErr.ledgerWriteFailed) {
      log('[台账] 提交记录写入失败，已中止提交以避免重复选课: ' + submitErr.message, 'err');
      markCooldown(course, 5000);
      state.claim[key] = false;
      return { status: 'ledger_failed', reason: submitErr.message };
    }
    if (submitErr && submitErr.notSent) {
      delete state.pending[key];
      if (state.pendingRoles) delete state.pendingRoles[key];
      if (state.pendingLedger) delete state.pendingLedger[key];
      if (ledgerEntry) {
        try { ledger.transition(ledgerEntry, 'aborted', submitErr.message || '提交页面未就绪，未发出请求'); } catch (le) {}
      }
      if (submitErr.windowBlocked) {
        state.claim[key] = false;
        if (submitErr.windowBlocked === 'early') markCooldown(course, 1000);
        return { status: 'notSent', reason: submitErr.message };
      }
      log('[选课] ' + desc + ' 提交页面未就绪，未发出请求: ' + submitErr.message, 'warn');
      markCooldown(course, 3000);
      state.claim[key] = false;
      return { status: 'notSent', reason: submitErr.message };
    }
    if (submitErr instanceof SessionError || stopped || paused || challenge) {
      if (handleOptions && handleOptions.inSwap && submitErr instanceof SessionError && !stopped && !paused && !challenge) {
        return { status: 'unknown', reason: '补选期间会话失效: ' + submitErr.message };
      }
      throw submitErr;
    }
    if (!sentMarked) {
      log('[选课] ' + desc + ' 页面准备失败，未发出提交请求: ' + submitErr.message, 'warn');
      markCooldown(course, 3000);
      state.claim[key] = false;
      return { status: 'notSent', reason: submitErr.message };
    }
    report(null, '提交待确认');
    log('[提交] 选课请求异常，结果未知，暂不重复提交也不切备选: ' + submitErr.message, 'warn');
    markCooldown(course, 15000);
    return { status: 'unknown', reason: submitErr.message };
  }
  return await handleSubmitResult(rc, course, detail, res, Object.assign({}, handleOptions || {}, { ledgerEntry: ledgerEntry }));
}

async function selectFlow(rc, course, detailResult, timing) {
  var key = selectionKey(course);
  var desc = '[' + (course.kch || course.kch_id) + '] ' + course.kcmc;
  log('[选课] 开始处理: ' + desc, 'info');

  if (detailResult.status === 'rejected') {
    var e = detailResult.reason;
    if (e instanceof NoClassError) {
      log('[选课] ' + desc + '：' + e.message + '（名额满/限选/批次原因，2s 后自动重试）', 'warn');
      state.claim[key] = false;
      markCooldown(course, 2000);
      return;
    }
    throw e;
  }
  var detail = detailResult.value;
  if (!detail.do_jxb_id) {
    log('[选课] 详情无 do_jxb_id: ' + desc, 'warn');
    state.claim[key] = false;
    markCooldown(course, 2000);
    return;
  }

  log('[选课] 拿到加密ID，提交: ' + desc + ' @ ' + (detail.sksj || '') + ' ' + (detail.jxdd || ''), 'info');
  await executeSubmitWithLedger(rc, course, detail, timing);
}

async function handleSubmitResult(rc, course, detail, res, options) {
  var allowDrop = !(options && options.allowDrop === false);
  var key = selectionKey(course);
  var kchKey = String(course.kch || course.kch_id);
  var desc = '[' + (course.kch || course.kch_id) + '] ' + course.kcmc;
  var flag = res && (res.flag != null ? String(res.flag) : '');
  var msg = res && res.msg ? String(res.msg) : '';
  var outcome = classifySubmitOutcome(res);
  var ledgerEntry = (options && options.ledgerEntry) || (state.pendingLedger && state.pendingLedger[key]) || (state.pending[key] && state.pending[key]._ledgerEntry) || null;
  if (outcome === 'accepted') {
    log('[提交] 教务系统返回成功，正在核对目标教学班: ' + desc, 'info');
    state.pending[key] = course;
    if (ledgerEntry && state.pendingLedger) state.pendingLedger[key] = ledgerEntry;
    var acceptedRole = courseRole(course);
    if (acceptedRole) state.pendingRoles[key] = acceptedRole;
    report(null, '提交待确认');
    var confirmed = false;
    try {
      for (var confirmAttempt = 0; confirmAttempt < 3 && !confirmed; confirmAttempt++) {
        var selected = await apiPost(rc, '/xsxk/zzxkyzb_cxZzxkYzbChoosedDisplay.html', params.fetchChoosedParams(templates));
        confirmed = includesTeachingClass(selected, course);
        if (!confirmed && confirmAttempt < 2) await sleep(600);
      }
    } catch (e) {
      checkRunning();
      if (e instanceof SessionError) throw e;
      log('[确认] 无法读取已选课列表: ' + e.message, 'warn');
    }
    if (!confirmed) {
      if (ledgerEntry) { try { ledger.transition(ledgerEntry, 'unknown', '已接收成功响应，等待已选列表确认'); } catch (le) {} }
      log('[确认] 提交待确认，暂不重复提交，请核对教务系统中的班号', 'warn');
      markCooldown(course, 15000);
      return { status: 'unknown', reason: '已接收成功响应，等待已选列表确认' };
    }
    delete state.pending[key];
    if (state.pendingRoles) delete state.pendingRoles[key];
    if (state.pendingLedger) delete state.pendingLedger[key];
    if (ledgerEntry) { try { ledger.transition(ledgerEntry, 'confirmed', '已选课列表核实选中'); } catch (le) {} }
    report(null, '已选中');
    log('[确认] 已选课列表已包含目标教学班', 'ok');
    log('[成功] 抢课成功: ' + desc, 'ok');
    notify('抢课成功', course.kcmc + ' 已选上', 'success', { status: 'confirmed' });
    beep();
    state.claim[key] = true;
    state.claim[kchKey] = true;
    state.cooldown[key] = 0;
    markChosen(course);
    return { status: 'confirmed' };
  } else if (outcome === 'unknown') {
    state.pending[key] = course;
    if (ledgerEntry && state.pendingLedger) state.pendingLedger[key] = ledgerEntry;
    var unknownRole = courseRole(course);
    if (unknownRole) state.pendingRoles[key] = unknownRole;
    if (ledgerEntry) { try { ledger.transition(ledgerEntry, 'unknown', msg || '提交结果未知或超时'); } catch (le) {} }
    report(null, '提交待确认');
    log('[提交] ' + desc + ' 结果未知（' + (msg || '无明确回执') + '），已保留待确认，禁止重复提交及切换备选', 'warn');
    markCooldown(course, 15000);
    return { status: 'unknown', reason: msg || '提交结果未知或超时' };
  } else {
    delete state.pending[key];
    if (state.pendingRoles) delete state.pendingRoles[key];
    if (state.pendingLedger) delete state.pendingLedger[key];
    if (ledgerEntry) { try { ledger.transition(ledgerEntry, 'failed', msg || ('flag=' + flag)); } catch (le) {} }
    log('[失败] ' + desc + (msg ? ' - ' + msg : ' - flag=' + flag), 'err');
    if (/冲突/.test(msg)) {
      if (!allowDrop) {
        log('[冲突] ' + desc + ' 换课重试后仍然冲突，停止自动退选，请手动处理', 'warn');
        markCooldown(course, 60000);
        state.claim[key] = false;
        notify('选课冲突', desc + ' 换课后仍冲突', 'conflict');
        return { status: 'failed', reason: msg || ('flag=' + flag) };
      } else {
        var conflictRes = await conflictLib.resolveConflict(deps(rc), course, detail, msg);
        checkRunning();
        return conflictRes;
      }
    } else {
      // 开抢时几秒就可能结束：第一次失败 2s 后重试；同一错误连续出现则逐步退避。
      markCooldown(course, rejectionCooldown(course, msg || ('flag=' + flag)));
      state.claim[key] = false;
      notify('选课失败', msg || ('flag=' + flag), 'failure');
      return { status: 'failed', reason: msg || ('flag=' + flag) };
    }
  }
}

function deps(rc) {
  return {
    conflictPolicy: cfg.conflictPolicy || { mode: 'lock', allowedSwaps: [] },
    api: {
      post: function (pathname, obj) { return apiPost(rc, pathname, obj); },
      submit: function (course, detail) { return submitSelect(rc, course, detail); },
      drop: function (obj, victim) {
        if (state.dryRun) throw new Error('干跑模式禁止发起退课写操作');
        var winPre = checkWriteWindow('退选');
        if (winPre !== 'ok') {
          return Promise.resolve({
            flag: '0',
            msg: winPre === 'stopped' ? '已到达最晚停止时间，中止退选' : '尚未到达最早允许提交时间，跳过退选',
            notSent: true
          });
        }
        var dropKey = victim ? selectionKey(victim) : String((obj && obj.jxb_ids) || 'drop').toUpperCase();
        var dropRec = null;
        var dropSent = false;
        function markDropSending() {
          if (dropSent) return;
          var winBefore = checkWriteWindow('退选');
          if (winBefore !== 'ok') {
            var winErr = new Error(winBefore === 'stopped' ? '已到达最晚停止时间，中止退选' : '尚未到达最早允许提交时间，跳过退选');
            winErr.notSent = true;
            winErr.windowBlocked = winBefore;
            throw winErr;
          }
          try {
            dropRec = ledger.append({
              profileId: cfg.profileId || '',
              origin: expectedOrigin(),
              accountHash: accountHash,
              termKey: currentTermKey(),
              batchKey: cfg.batchKey || '',
              jxbKey: dropKey,
              kch: String((victim && (victim.kch || victim.kch_id)) || (obj && obj.kch_id) || ''),
              jxb_id: String((victim && victim.jxb_id) || ''),
              jxbmc: String((victim && victim.jxbmc) || ''),
              role: 'drop',
              op: 'drop',
              status: 'unknown',
              reason: '退选即将发出，禁止未知结果重放'
            });
          } catch (ledgerErr) {
            ledgerErr.ledgerWriteFailed = true;
            ledgerErr.notSent = true;
            throw ledgerErr;
          }
          dropSent = true;
        }
        return pagePost(rc, '/xsxk/zzxkyzb_tuikBcZzxkYzb.html', obj, 20000, null, victim, null, markDropSending, { op: 'drop', victim: victim }).then(function (res) {
          var st = (conflictLib && typeof conflictLib.classifyDropOutcome === 'function')
            ? conflictLib.classifyDropOutcome(res).ledgerStatus
            : (function (r) {
                if (r && typeof r === 'object' && r.notSent) return 'aborted';
                var s = String(r == null ? '' : (typeof r === 'object' && r.flag != null ? r.flag : r)).trim();
                if (s === '1') return 'confirmed';
                var m = r && typeof r === 'object' && r.msg ? String(r.msg) : '';
                if (r === undefined || r === null || !s || /超时|timeout|network|socket|aborted|ECONNRESET/i.test(m) || /^HTTP\s*(?:5\d\d|408|0)\b/i.test(m)) return 'unknown';
                return 'failed';
              })(res);
          if (dropRec) {
            try { ledger.transition(dropRec, st, st === 'confirmed' ? '退选成功' : (res && res.msg ? String(res.msg) : String(res))); } catch (le) {}
          }
          return res;
        }).catch(function (err) {
          if (err && err.notSent) {
            if (dropRec) {
              try { ledger.transition(dropRec, 'aborted', err.message || '退选页面未就绪，未发出请求'); } catch (le) {}
            }
            return { flag: '0', msg: err.message || '退选页面未就绪，未发出请求', notSent: true };
          }
          if (stopped || paused || challenge) {
            throw err;
          }
          if (err instanceof SessionError) {
            if (!dropSent) throw err;
            return { flag: '', msg: '退选发出后会话失效，结果未知: ' + (err.message || err) };
          }
          if (!dropSent) {
            return { flag: '0', msg: '退选准备失败，未发出请求: ' + (err && err.message || err), notSent: true };
          }
          return { flag: '', msg: '退选请求超时或异常: ' + (err && err.message || err) };
        });
      }
    },
    isHalted: function () { return !!(stopped || paused || challenge); },
    onSwapPause: function (info) {
      review = { op: 'swap', stage: info && info.stage, reason: info && info.reason, victim: info && info.victim, target: info && info.target };
      pauseForRestriction('swap', info && info.detail);
    },
    onUnknownDrop: function (victim, reason) {
      review = { op: 'drop', course: victim, reason: reason };
      pauseForRestriction('review');
    },
    templates: templates,
    state: state,
    log: log,
    notify: notify,
    markCooldown: markCooldown,
    retrySubmit: function (c, d) { return executeSubmitWithLedger(rc, c, d, null, { allowDrop: false, inSwap: true }); },
    handleSubmitResult: function (c, d, r) { return handleSubmitResult(rc, c, d, r, { allowDrop: false, inSwap: true }); },
    sleep: sleep
  };
}

async function recoverSession(rc) {
  report('会话失效，重新登录中');
  log('== 会话已过期，正在恢复登录 ==', 'warn');
  notify('选课工具会话过期', '正在重新打开登录窗口，请留意验证码', 'verification');
  await closeSubmitPage();
  await rc.dispose().catch(function () {});
  // 避免连续登录失败时反复提交账号密码；第二次起交给用户检查页面。
  var now = Date.now();
  var manual = state.lastRecovery && now - state.lastRecovery < 60000;
  state.lastRecovery = now;
  var next = await doLogin(manual);
  log('登录已恢复，继续原任务', 'ok');
  report('已恢复，等待查询');
  return next;
}

function initTargets() {
  targetGroups = matchLib.buildTargetGroups(cfg.targets || {});
  state.targets = targetGroups.primary.concat(targetGroups.second).concat(targetGroups.kw);
  state.njdm = targetGroups.njdm;
}

async function runLoop(rc) {
  initTargets();
  if (!state.targets.some(function (target) { return target.type === 'jxb'; })) {
    log('没有配置目标课程：请编辑 config.json 的 targets（kch 课程号 / jxb 教学班ID / kw 关键词，至少填一个；njdm_id 年级过滤可选）', 'err');
    throw new Error('没有配置目标教学班');
  }
  var targets = state.targets.filter(function (target) { return target.type === 'jxb'; }).map(function (target) { return target.value; });
  var modeText = targetGroups.second.length
    ? (targetGroups.mode === 'backup' ? '两门课：第一节 ' + targetGroups.primary.map(function (t) { return t.value; }).join('/') +
        '（主选）→ ' + targetGroups.second.map(function (t) { return t.value; }).join('/') + '（备选，主选本轮未选上时尝试）'
      : '两门课：两节都选 ' + targets.join(' + '))
    : '单门课：' + targetGroups.primary.map(function (t) { return t.value; }).join('/');
  log('======================================', 'info');
  report('已启动，等待查询');
  log('开始' + (state.dryRun ? '干跑' : '实跑') + '：间隔 ' + state.interval + 's | 类别 kklxdm=' + state.kklxdm + ' | 模式：' + modeText + (state.dryRun ? '（只监控，不提交）' : ''), 'info');

  while (true) {
    checkRunning();
    try {
      await scanOnce(rc);
      if (goalSatisfied()) { report('已完成', '已选中'); return; }
    } catch (e) {
      checkRunning();
      if (e instanceof SessionError) {
        rc = await recoverSession(rc);
        try { await ensureLiveState(rc); } catch (e2) { checkRunning(); log('[页面] 重新读取选课页参数失败: ' + e2.message, 'warn'); }
        continue;
      }
      log('[循环] 异常: ' + e.message, 'err');
    }
    // 教务连续返回异常时放慢轮询（间隔 × (1..6)），并限制在 1s..3600s 防止 32 位定时器溢出。
    var wait = state.interval * (1 + Math.min(state.queryFailures || 0, 5));
    var waitMs = Math.max(1000, Math.min(3600 * 1000, Math.round(wait * 1000)));
    await sleep(waitMs);
  }
}

// 当前页面（含同源 iframe）是否有可见的账号+密码登录框（正方 #yhm / #mm）。
async function loginFormVisible(page) {
  var origin = '';
  try { origin = new URL(cfg.base).origin; } catch (e) { return false; }
  var frames = page.frames();
  for (var i = 0; i < frames.length; i++) {
    try {
      if (new URL(frames[i].url()).origin !== origin) continue;
      var ok = await frames[i].evaluate(function () {
        function visible(el) {
          return !!(el && !el.disabled && el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden');
        }
        function anyVisible(selectors) {
          for (var i = 0; i < selectors.length; i++) {
            var list = document.querySelectorAll(selectors[i]);
            for (var j = 0; j < list.length; j++) if (visible(list[j])) return true;
          }
          return false;
        }
        // 不能用逗号拼成一个选择器：querySelector 按文档顺序返回第一个命中，
        // 正方登录页里 display:none 的诱饵 input[type=password] 排在 #mm 前面。
        return anyVisible(['#yhm', '#username', '#userName', '#account', 'input[name="yhm"]',
          'input[name="username"]', 'input[name="userName"]', 'input[autocomplete="username"]',
          'input[name*="username" i]', 'input[id*="username" i]', 'input[name*="account" i]',
          'input[id*="account" i]', 'input[placeholder*="用户名"]', 'input[placeholder*="账号"]',
          'input[placeholder*="学号"]']) &&
          anyVisible(['#mm', '#password', '#pwd', '#passWord',
            'input[autocomplete="current-password"]', 'input[type="password"]',
            'input[name*="password" i]', 'input[name*="pwd" i]', 'input[id*="password" i]',
            'input[id*="pwd" i]', 'input[placeholder*="密码"]']);
      });
      if (ok) return true;
    } catch (e) { /* 跨域或已关闭的 frame */ }
  }
  return false;
}

// 验证恢复后的统一收尾：保存会话/模板并返回新的请求上下文。
async function saveVerificationSession(page) {
  checkRunning();
  await persistSession(page.context());
  var next = await makeRequestContext();
  state.queryFailures = 0;
  return next;
}

// 页面出现正方 zfdun 滑块时自动尝试完成。成功并恢复后返回新的请求上下文；
// 没有该控件、自动处理失败或恢复未完成时返回 null，由原人工验证流程接手。
async function tryAutoSliderRecovery(page, browser) {
  var present = await slider.detect(page, { base: cfg.base });
  if (!present) { await sleep(60); present = await slider.detect(page, { base: cfg.base }); }
  if (!present) return null;
  report('自动处理滑块验证');
  log('[滑块] 检测到正方滑块验证，尝试自动完成…', 'info');
  var res;
  try {
    res = await slider.solve(page, {
      attempts: 6,
      base: cfg.base,
      isCancelled: function () { return stopped || !!paused || page.isClosed(); },
      sleep: sleep,
      log: function (msg, level) { log('[滑块] ' + msg, level || 'info'); }
    });
  } catch (e) {
    checkRunning();
    if (page.isClosed()) throw new Error('人工验证窗口已关闭');
    log('[滑块] 自动处理异常: ' + (e && e.message || e), 'warn');
    return null;
  }
  if (!res || !res.solved) {
    checkRunning();
    if (page.isClosed()) throw new Error('人工验证窗口已关闭');
    log('[滑块] 自动处理未通过，转为人工验证', 'warn');
    return null;
  }
  log('[滑块] 验证通过（第 ' + res.attempts + ' 次尝试）', 'ok');
  if (page.isClosed() || !browser || !browser.isConnected()) throw new Error('人工验证窗口已关闭');

  if (await loginFormVisible(page)) {
    // 登录页：滑块通过后继续提交登录，等选课模板就绪。
    // 清空上一会话的模板：登录后必须重新采集，避免把旧模板当成本次登录成功。
    templates = { ctx: null, query: null, submit: null, xkkz: null };
    // 有的页面是「点登录→弹滑块→通过后页面自行提交」：先短暂观察，页面已自行提交就不再重复点击。
    var settleStart = Date.now();
    while (Date.now() - settleStart < 900 && !(templates.ctx && templates.query)) {
      if (!(await loginFormVisible(page))) break;
      await sleep(150);
    }
    if (!(templates.ctx && templates.query) && await loginFormVisible(page)) {
      log('[滑块] 登录页滑块已通过，继续自动登录', 'info');
      try {
        await autoFillLogin(page, 36);
      } catch (e) {
        checkRunning();
        if (page.isClosed()) throw new Error('人工验证窗口已关闭');
        log('[滑块] 自动登录未完成: ' + (e && e.message || e), 'warn');
        return null;
      }
    }
    var loginDeadline = Date.now() + 30000;
    var triggered = 0;
    while (!templates.ctx || !templates.query) {
      checkRunning();
      if (page.isClosed() || !browser || !browser.isConnected()) throw new Error('人工验证窗口已关闭');
      if (Date.now() >= loginDeadline) break;
      if (templates.ctx && !templates.query && triggered < 2) { await tryTriggerQuery(page); triggered++; }
      await sleep(500);
    }
    if (!templates.ctx || !templates.query) {
      log('[滑块] 登录后暂未取得选课模板，等待人工处理', 'warn');
      return null;
    }
    var loginRc = await saveVerificationSession(page);
    waitingForUser = false;
    report('已恢复，等待查询');
    log('[滑块] 登录已恢复，继续原任务', 'ok');
    return loginRc;
  }

  // 选课页：滑块通过后点一次查询，等同站返回有效课程列表。
  var autoAccepted = false;
  var detachAuto = await verification.observeAutoRecovery(page, cfg.base, function (request) {
    if (stopped || paused || page.isClosed()) return;
    var body = request.postData();
    if (body) observe('part', params.qsParse(body));
    if (templates.ctx && templates.query) {
      autoAccepted = true;
      if (wake) wake();
    }
  });
  var autoDeadline = Date.now() + 20000;
  var autoTriggered = 0;
  while (!autoAccepted && Date.now() < autoDeadline) {
    checkRunning();
    if (page.isClosed() || !browser || !browser.isConnected()) throw new Error('人工验证窗口已关闭');
    if (autoTriggered < 3) { await tryTriggerQuery(page); autoTriggered++; }
    await sleep(700);
  }
  if (typeof detachAuto === 'function') detachAuto();
  if (!autoAccepted) {
    log('[滑块] 验证后未取得有效课程列表，等待人工处理', 'warn');
    return null;
  }
  var autoRc = await saveVerificationSession(page);
  waitingForUser = false;
  report('已恢复，等待查询');
  log('[滑块] 验证后已返回课程列表，恢复原任务。', 'ok');
  return autoRc;
}

// 暂停期间不轮询、不触发查询。已有登录窗口直接交给本人，后台任务另开本账号的可见窗口。
// 检测到正方 zfdun 滑块时先自动尝试；失败或其它验证类型沿用原人工流程。
async function waitForManualVerification() {
  waitingForUser = true;
  challenge = null;
  checkRunning();
  var page = loginPage;
  var browser;
  var accepted = false;
  try {
    var saved = !page && (submitContext || requestContext);
    var session = saved ? await saved.storageState() : null;
    await closeSubmitPage();
    if (requestContext) {
      await requestContext.dispose().catch(function () {});
      requestContext = null;
    }
    checkRunning();
    if (page) {
      browser = page.context().browser();
    } else {
      browser = await launchBrowser({headless:!!cfg.headless});
      var context = await browser.newContext(session ? {storageState:session} : {});
      page = await context.newPage();
      attachCapture(page);
      page.on('response',function (response) {
        protection.inspectLoginResponse(response,cfg.base).then(function (kind) {
          if (kind && waitingForUser && !page.isClosed()) pauseForRestriction(kind);
        }).catch(function () {});
      });
    }
    if (!loginPage) await navigateSelection(page);
    await page.bringToFront();

    var autoRc = await tryAutoSliderRecovery(page, browser);
    if (autoRc) return autoRc;

    await verification.observeRecovery(page,cfg.base,function (request) {
      if (stopped || paused || !waitingForUser || page.isClosed()) return;
      if (!templates.ctx || !templates.query) {
        var body = request.postData();
        if (body) observe('part',params.qsParse(body));
      }
      if (templates.ctx && templates.query) accepted = true;
      if (accepted && wake) wake();
    });
    report('等待人工验证 · 完成后如未恢复请点查询');
    log('[人工验证] 已暂停本账号，请在教务窗口完成验证。若页面未自动查询，请点一次查询。','warn');
    while (!accepted) {
      if (page.isClosed() || !browser.isConnected()) throw new Error('人工验证窗口已关闭');
      await sleep(500);
    }
    checkRunning();
    var next = await saveVerificationSession(page);
    waitingForUser = false;
    report('已收到正常课程列表，正在恢复');
    log('[人工验证] 教务页面已返回课程列表，恢复原任务。','ok');
    return next;
  } finally {
    waitingForUser = false;
    loginPage = null;
    if (browser) await browser.close().catch(function () {});
  }
}

// 验证发生在写入过程中时，不重放原请求。只能通过已选列表证明目标班已选。
async function confirmAfterVerification(rc) {
  if (!review) return;
  var course = review.course;
  if (course && review.op !== 'drop') {
    report('正在核对验证前的提交','提交待确认');
    try {
      var list = await apiPost(rc,'/xsxk/zzxkyzb_cxZzxkYzbChoosedDisplay.html',params.fetchChoosedParams(templates));
      if (includesTeachingClass(list,course)) {
        var key = selectionKey(course);
        var pendingEntry = (state.pendingLedger && state.pendingLedger[key]) || (state.pending[key] && state.pending[key]._ledgerEntry) || null;
        delete state.pending[key];
        if (state.pendingRoles) delete state.pendingRoles[key];
        if (state.pendingLedger) delete state.pendingLedger[key];
        if (ledger) {
          var entryToConfirm = pendingEntry || ledger.isTargetUnknown(key, ledgerFilter(), 'select');
          if (entryToConfirm) {
            try { ledger.transition(entryToConfirm, 'confirmed', '人工验证后已选课列表核实选中'); } catch (le) {}
          }
        }
        state.claim[key] = true;
        markChosen(course);
        review = null;
        report(null,'已选中');
        log('[确认] 人工验证后已核对目标班号，不重复提交。','ok');
        return;
      }
    } catch (e) { checkRunning(); }
  }
  pauseForRestriction('review');
  checkRunning();
}

async function startSession(rc) {
  initTargets();
  reconcileLedgerState();
  checkRunning();
  await confirmAfterVerification(rc);
  if (goalSatisfied()) { report('已完成','已选中'); return; }
  try {
    await ensureLiveState(rc);
    if (liveState && liveState.roundText) log('[页面] ' + liveState.roundText, 'info');
  } catch (e) {
    checkRunning();
    if (e instanceof SessionError) {
      rc = await recoverSession(rc);
      await ensureLiveState(rc);
    } else {
      log('[页面] 读取实时参数失败，暂用已保存参数: ' + e.message, 'warn');
    }
  }
  await runLoop(rc);
}

async function main() {
  while (true) {
    try {
      var rc = challenge ? await waitForManualVerification() : await ensureLogin();
      await startSession(rc);
      return;
    } catch (error) {
      if (stopped || paused || !challenge) {
        if (review && !paused && !stopped) pauseForRestriction('review');
        throw error;
      }
    }
  }
}

async function stop(opts) {
  var force = Boolean(opts && opts.force);
  if (cleanup && !force) return cleanup;
  if (review && !paused) pauseForRestriction('review');
  stopped = true;
  if (wake) wake();
  var rc = requestContext;
  requestContext = null;
  var logins = Array.from(activeBrowsers).filter(function (b) { return b !== submitBrowser; });
  var settled = Promise.allSettled([closeSubmitPage(), rc && rc.dispose(),
    ...logins.map(function (b) { return b.close(); })]);
  var capMs = force ? 1500 : 5000;
  var capTimer;
  var capped = new Promise(function (resolve) {
    capTimer = setTimeout(resolve, capMs);
    if (capTimer && capTimer.unref) capTimer.unref();
  });
  cleanup = Promise.race([settled, capped]).finally(function () {
    if (capTimer) clearTimeout(capTimer);
  });
  return cleanup;
}
function sanitizeLogError(msg) {
  var cleaned = String(msg || '');
  if (notifyMod && typeof notifyMod.redactSensitive === 'function') {
    cleaned = notifyMod.redactSensitive(cleaned);
  }
  cleaned = cleaned
    .replace(/\\\\[A-Za-z0-9._-]+\\[^'"\r\n,;)）]+/g, '[网络路径]')
    .replace(/(?<![A-Za-z0-9])[A-Za-z]:[\\/][^'"\r\n,;)）]+/g, '[本机路径]')
    .replace(/\/(?:Users|home|tmp|var|opt|root|etc)\/[^'"\r\n,;)）]+/g, '[本机路径]');
  return cleaned.slice(0, 240);
}

async function run() {
  try { await main(); }
  catch (e) {
    if (!stopped && !paused) {
      log('致命错误: ' + sanitizeLogError(e && e.message || e), 'err');
      throw e;
    }
  } finally { await stop(); }
}
return { run, stop };
}

module.exports = createRunner;
if (require.main === module) createRunner().run().catch(function () { process.exitCode = 1; });
