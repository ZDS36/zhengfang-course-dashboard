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

const schoolNoticeLib = require('./school-notice');

const ORIGIN_CACHE_MAX = 256;
const DEFAULT_POLICY_JSON = '{"mode":"lock","allowedSwaps":[]}';
const EDITABLE_PROFILE_FIELDS = new Set([
  'name', 'loginUsername', 'loginPassword', 'jxb', 'jxb2', 'dualMode', 'kw', 'njdm_id',
  'intervalSec', 'startOrder', 'dryRun', 'base', 'indexPath', 'gnmkdm', 'conflictPolicy',
  'groups', 'quotaHistoryEnabled'
]);

function isMemoObj(memo) { return memo !== null && typeof memo === 'object'; }

// Multi-profile storage is for personal self-use, study, and research on one's own accounts; do not repurpose for third-party operation or credential hosting without valid authorization (LICENSE.md; see AGENTS.md for guidance). 多档案能力仅限本人账号自用与学习研究，未经授权请勿改造为他人代操作或账号托管平台。
function createProfileDomain(deps) {
  const {
    fs, path, crypto, URL,
    PROFILES, ENGINE, DATA, DEFAULT_SELECTION_ENTRY, ROUTE_DISCOVERY_TIMEOUT_MS,
    executionPlan, conflictLib, ledgerLib, notifyLib,
    getRunnerPool,
    isSelfConsoleOrigin,
    readFileStatAndJson, readJson, writeJson, invalidateJsonCache,
    listProfiles, getHold, holdLabel, runtimeInfo, checkLogin,
    hasCourseTarget, teachingClassIssue, selectionEntryIssue,
    now = () => Date.now()
  } = deps;

  const originCache = new Map();
  const MAX_LEGACY_ALIASES_PER_ACCOUNT = 16;
  const MAX_LEGACY_ALIASES_TOTAL = 64;

  function captureLegacyLedgerAlias(profile, baseOverride, userOverride) {
    if (!profile || typeof profile !== 'object') return false;
    const rawBase = baseOverride !== undefined ? baseOverride : profile.base;
    const rawUser = userOverride !== undefined ? userOverride : profile.loginUsername;
    const user = normUser(rawUser);
    if (!rawBase || !user) return false;
    let origin = '';
    try { origin = new URL(String(rawBase).trim()).origin; } catch { return false; }
    if (!origin || origin === 'null') return false;
    const curHash = ledgerLib.shortHash(origin + '|' + user);
    const legHash = ledgerLib.computeLegacyAccountHash(rawBase, rawUser, origin);
    if (!legHash || legHash === curHash) return false;
    const list = Array.isArray(profile.ledgerLegacyAliases) ? profile.ledgerLegacyAliases : [];
    const next = list.filter(a => a && typeof a.origin === 'string' && typeof a.accountHash === 'string' && typeof a.legacyHash === 'string');
    if (next.some(a => a.origin === origin && a.accountHash === curHash && a.legacyHash === legHash)) return false;
    next.push({ origin, accountHash: curHash, legacyHash: legHash });
    const bucketKey = a => a.origin + '|' + a.accountHash;
    const targetBucket = origin + '|' + curHash;
    while (next.filter(a => bucketKey(a) === targetBucket).length > MAX_LEGACY_ALIASES_PER_ACCOUNT) {
      const idx = next.findIndex(a => bucketKey(a) === targetBucket);
      if (idx < 0) break;
      next.splice(idx, 1);
    }
    while (next.length > MAX_LEGACY_ALIASES_TOTAL) {
      const counts = new Map();
      for (const a of next) {
        const k = bucketKey(a);
        counts.set(k, (counts.get(k) || 0) + 1);
      }
      let evictBucket = '';
      let maxCount = -1;
      for (const [k, c] of counts.entries()) {
        if (k !== targetBucket && c > maxCount) { maxCount = c; evictBucket = k; }
      }
      if (!evictBucket) evictBucket = targetBucket;
      const idx = next.findIndex(a => bucketKey(a) === evictBucket);
      if (idx < 0) break;
      next.splice(idx, 1);
    }
    profile.ledgerLegacyAliases = next;
    return true;
  }

  function legacyAccountHashesFor(profile, memo) {
    const curHash = accountHash(profile, memo);
    const origin = siteOrigin(profile);
    if (!curHash || !origin) return [];
    const out = [];
    const seen = new Set([curHash]);
    const pushHash = h => {
      if (typeof h !== 'string') return;
      const clean = h.trim();
      if (!/^[0-9a-f]{16}$/i.test(clean) || seen.has(clean) || out.length >= MAX_LEGACY_ALIASES_PER_ACCOUNT) return;
      seen.add(clean);
      out.push(clean);
    };
    pushHash(ledgerLib.computeLegacyAccountHash(profile && profile.base, profile && profile.loginUsername, origin));
    if (profile && Array.isArray(profile.ledgerLegacyAliases)) {
      for (const item of profile.ledgerLegacyAliases) {
        if (!item || item.origin !== origin || item.accountHash !== curHash) continue;
        pushHash(item.legacyHash);
      }
    }
    return out;
  }

  function ledgerFilterFor(profile, memo) {
    const curHash = accountHash(profile, memo);
    const legHashes = curHash ? legacyAccountHashesFor(profile, memo) : [];
    const origin = siteOrigin(profile);
    const filter = {
      accountHash: curHash,
      origin,
      originChanged: Boolean(profile && profile.ledgerOriginChanged),
      accountSwitched: Boolean(profile && profile.ledgerAccountSwitched)
    };
    if (legHashes.length) {
      filter.legacyAccountHash = legHashes[0];
      filter.legacyAccountHashes = legHashes;
    }
    return filter;
  }

  function parseSelectionUrl(value) {
    if (typeof value !== 'string' || value.length > 2048) throw new Error('请输入完整的选课页面网址。');
    let url;
    try { url = new URL(value.trim()); } catch { throw new Error('选课页面网址无效。'); }
    const gnmkdm = url.searchParams.get('gnmkdm');
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
        isSelfConsoleOrigin(url.origin) ||
        !url.pathname.includes('/xsxk/') || !/\.html$/i.test(url.pathname) ||
        !gnmkdm || !/^[a-zA-Z0-9_-]{1,64}$/.test(gnmkdm)) {
      throw new Error('请输入同类系统的完整选课页网址，路径需包含 /xsxk/ 和 .html，并带有 gnmkdm 参数。');
    }
    return { base: url.origin, indexPath: url.pathname, gnmkdm };
  }

  function selectionUrl(entry) {
    return entry.base + entry.indexPath + '?gnmkdm=' + encodeURIComponent(entry.gnmkdm);
  }
  function selectionPageUrl(entry) { return selectionUrl(entry) + '&layout=default'; }
  function entryKey(profile) { return selectionUrl(profile); }

  function siteOrigin(profile) {
    const raw = String(profile && profile.base || '');
    if (!raw) return '';
    const cached = originCache.get(raw);
    if (cached !== undefined) return cached;
    let origin = '';
    try { origin = new URL(raw).origin; } catch { origin = ''; }
    if (originCache.size >= ORIGIN_CACHE_MAX) {
      const firstKey = originCache.keys().next().value;
      if (firstKey !== undefined) originCache.delete(firstKey);
    }
    originCache.set(raw, origin);
    return origin;
  }

  function normUser(value) { return String(value || '').trim().toLowerCase(); }
  function maskAccount(value) { return executionPlan.maskAccount(value); }
  function accountKey(profile) { return siteOrigin(profile) + '\n' + normUser(profile && profile.loginUsername); }

  function accountHash(profile, memo) {
    const m = isMemoObj(memo) ? memo : null;
    if (m && 'accountHash' in m) return m.accountHash;
    const user = normUser(profile && profile.loginUsername);
    const hash = user ? ledgerLib.shortHash(siteOrigin(profile) + '|' + user) : '';
    if (m) m.accountHash = hash;
    return hash;
  }

  function readSessionMeta(profile, memo) {
    const m = isMemoObj(memo) ? memo : null;
    if (m && 'sessionMeta' in m) return m.sessionMeta;
    let meta = null;
    try {
      const res = readFileStatAndJson(path.join(runtimeDir(profile), 'session-meta.json'));
      const data = res.data;
      const isPlainObj = data !== null && typeof data === 'object' && !Array.isArray(data);
      meta = res.exists ? (res.valid && isPlainObj ? data : { pending: true }) : null;
    } catch { meta = null; }
    if (m) m.sessionMeta = meta;
    return meta;
  }

  function writeSessionMeta(profile, pending = false) {
    // 显式空身份覆盖上一个账号声明。替换 Cookie 中断时禁止继续信任旧声明。
    writeJson(path.join(runtimeDir(profile), 'session-meta.json'), {
      origin: siteOrigin(profile), usernameHash: accountHash(profile),
      ...(pending ? { pending: true } : {}),
      updatedAt: new Date(now()).toISOString()
    });
  }

  function isMetaIdentityValid(profile, meta, memo) {
    if (meta === null || meta === undefined) return true;
    if (typeof meta !== 'object' || Array.isArray(meta)) return false;
    if (meta.pending || (meta.origin && meta.origin !== siteOrigin(profile))) return false;
    const currentHash = accountHash(profile, memo);
    if (meta.usernameHash !== undefined && meta.usernameHash !== currentHash) return false;
    return true;
  }

  function sessionIdentityProven(profile, memo) {
    const meta = readSessionMeta(profile, memo);
    return Boolean(meta && meta.usernameHash && isMetaIdentityValid(profile, meta, memo));
  }

  function hasStateFile(profile, memo) {
    const m = isMemoObj(memo) ? memo : null;
    if (m && 'stateExists' in m) return m.stateExists;
    const exists = fs.existsSync(path.join(runtimeDir(profile), 'state.json'));
    if (m) m.stateExists = exists;
    return exists;
  }

  function hasUsableSession(profile, memo) {
    const m = isMemoObj(memo) ? memo : null;
    if (m && 'hasUsableSession' in m) return m.hasUsableSession;
    let ok = true;
    if (!hasStateFile(profile, m)) ok = false;
    else if (sessionIdentityProven(profile, m)) ok = true;
    else if (profile.sessionOrigin && profile.sessionOrigin !== siteOrigin(profile)) ok = false;
    else if (profile.sessionAccount !== undefined && profile.sessionAccount !== normUser(profile.loginUsername)) ok = false;
    else if (!isMetaIdentityValid(profile, readSessionMeta(profile, m), m)) ok = false;
    if (m) m.hasUsableSession = ok;
    return ok;
  }

  function hasUsableCredentials(profile) {
    if (profile.credentialOrigin && profile.credentialOrigin !== siteOrigin(profile)) return false;
    if (profile.credentialAccount !== undefined && profile.credentialAccount !== normUser(profile.loginUsername)) return false;
    return true;
  }

  function hasStaleRuntime(profile, memo) {
    // 只有磁盘上确实存在对应的运行期文件时才拦截；文件里的身份信息（session-meta / 模板 _meta）
    // 能证明属于当前账号时，以文件身份为准，忽略 profile 上遗留的 __legacy__ 账号标记。
    const m = isMemoObj(memo) ? memo : null;
    if (hasStateFile(profile, m) && !hasUsableSession(profile, m)) return true;
    return queryTemplateState(profile, m).status === 'stale';
  }

  function setSelectionEntry(profile, entry) {
    // 任何规范化/更新入口前，先按旧 base 与旧账号固化仅限台账对账的历史身份别名。
    captureLegacyLedgerAlias(profile);
    const oldOrigin = siteOrigin(profile);
    const oldEntry = entryKey(profile);
    const hadOrigin = Boolean(profile.base);
    const hadEntry = Boolean(profile.base && profile.indexPath && profile.gnmkdm);
    if (hadOrigin && oldOrigin !== entry.base && !profile.sessionOrigin) profile.sessionOrigin = oldOrigin;
    if (hadOrigin && oldOrigin !== entry.base && !profile.credentialOrigin) profile.credentialOrigin = oldOrigin;
    if (hadOrigin && oldOrigin !== entry.base) profile.ledgerOriginChanged = true;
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

  function profileId() { return `profile-${crypto.randomUUID()}`; }

  function migrateLegacyProfileIds(profiles) {
    let changed = false;
    const seenIds = new Set();
    const seenRuntime = new Set();
    const validKey = value => /^[a-zA-Z0-9_-]+$/.test(String(value || ''));
    const freshId = () => {
      let next = profileId();
      while (seenIds.has(next) || seenRuntime.has(next.toLowerCase())) next = profileId();
      return next;
    };
    for (const profile of profiles) {
      const current = String(profile.id || '').trim();
      const runtime = String(profile.runtimeId || '').trim();
      const needsNewId = !current || current === '-' || !validKey(current) || seenIds.has(current);
      const id = needsNewId ? freshId() : current;
      // Windows 下目录名忽略大小写。显式与隐式目录均按最终落盘路径判重。
      const key = validKey(runtime) ? runtime : validKey(current) ? current : id;
      const unique = seenRuntime.has(key.toLowerCase()) ? freshId() : key;
      if (profile.id !== id) { profile.id = id; changed = true; }
      if (unique !== id || validKey(runtime)) {
        if (profile.runtimeId !== unique) { profile.runtimeId = unique; changed = true; }
      } else if (profile.runtimeId !== undefined) {
        delete profile.runtimeId;
        changed = true;
      }
      seenIds.add(profile.id);
      seenRuntime.add(unique.toLowerCase());
      if (captureLegacyLedgerAlias(profile)) changed = true;
    }
    return changed;
  }

  function defaultProfile(name) {
    return {
      id: profileId(), name: String(name || '新账号'),
      ...DEFAULT_SELECTION_ENTRY,
      kch: '', jxb: '', jxb2: '', dualMode: 'both', kw: '', njdm_id: '', intervalSec: 2.5, startOrder: 0, dryRun: true,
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

  function updateEditableProfile(profile, updates) {
    if (!updates || typeof updates !== 'object' || Array.isArray(updates)) throw new Error('档案配置格式错误。');
    const beforePrecheckKey = precheckInputKey(profile);
    const oldUserNorm = normUser(profile.loginUsername);
    const oldBase = profile.base;
    captureLegacyLedgerAlias(profile, oldBase, profile.loginUsername);
    const entry = { base: profile.base, indexPath: profile.indexPath, gnmkdm: profile.gnmkdm };
    let username;
    let password;
    let clearPassword = updates.clearLoginPassword === true;
    let passwordCleared = false;
    for (const [key, value] of Object.entries(updates)) {
      if (!EDITABLE_PROFILE_FIELDS.has(key)) continue;
      if (key === 'groups') {
        if (!Array.isArray(value)) throw new Error('分组格式错误。');
        profile.groups = [...new Set(value.map(v => String(v || '').trim()).filter(Boolean))].slice(0, 32);
        continue;
      }
      if (key === 'conflictPolicy') {
        if (value !== null && (typeof value !== 'object' || Array.isArray(value))) throw new Error('冲突策略格式错误。');
        profile.conflictPolicy = conflictLib.normalizePolicy(value);
        continue;
      }
      if (key === 'dryRun' || key === 'quotaHistoryEnabled') {
        if (typeof value !== 'boolean') throw new Error(key === 'dryRun' ? '干跑设置格式错误。' : '余量历史开关格式错误。');
        profile[key] = value;
        continue;
      }
      if (key === 'dualMode') {
        if (!['both', 'backup'].includes(value)) throw new Error('两门课模式无效（只支持“两节都选”或“留一节做备选”）。');
        profile.dualMode = value;
        continue;
      }
      if (key === 'intervalSec' || key === 'startOrder') {
        if (value === '' || value === null || typeof value === 'boolean' || String(value).trim() === '') {
          throw new Error('查询间隔或启动顺序格式错误。');
        }
        const number = Number(value);
        if (!Number.isFinite(number)) throw new Error('查询间隔或启动顺序格式错误。');
        if (key === 'intervalSec' && (number < 1 || number > 3600)) {
          throw new Error('查询间隔应在 1 到 3600 秒之间。');
        }
        if (key === 'startOrder' && (number < -100000 || number > 100000)) {
          throw new Error('启动顺序应在 -100000 到 100000 之间。');
        }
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
        if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password ||
            parsed.search || parsed.hash || (parsed.pathname && parsed.pathname !== '/') ||
            isSelfConsoleOrigin(parsed.origin)) {
          throw new Error('教务系统根地址只能使用 HTTP 或 HTTPS 站点根路径（不能指向控制台自身）。');
        }
        entry.base = parsed.origin;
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
    const newUserNorm = username !== undefined ? normUser(username) : oldUserNorm;
    const accountChanged = username !== undefined && newUserNorm !== oldUserNorm && (oldUserNorm !== '' || newUserNorm !== '');
    if (accountChanged) {
      const legacyOwner = oldUserNorm || '__legacy__';
      if (profile.sessionAccount === undefined) profile.sessionAccount = legacyOwner;
      if (profile.templateAccount === undefined) profile.templateAccount = legacyOwner;
      profile.ledgerAccountSwitched = true;
      profile.loginUsername = username;
      profile.loginPassword = (!clearPassword && password) ? password : '';
      profile.credentialOrigin = siteOrigin(profile);
      profile.credentialAccount = newUserNorm;
      delete profile.loginCheck;
      delete profile.precheck;
      delete profile.templateCapture;
      delete profile.routeDiscovery;
      if (clearPassword) passwordCleared = true;
    } else if (clearPassword) {
      if (username !== undefined) profile.loginUsername = username;
      profile.loginPassword = '';
      profile.credentialOrigin = siteOrigin(profile);
      profile.credentialAccount = newUserNorm;
      passwordCleared = true;
    } else if (hasUsableCredentials(profile)) {
      if (username !== undefined) profile.loginUsername = username;
      if (password) {
        profile.loginPassword = password;
        profile.credentialOrigin = siteOrigin(profile);
        profile.credentialAccount = normUser(profile.loginUsername);
      }
    } else if (password || (username !== undefined && normUser(username) !== oldUserNorm)) {
      profile.loginUsername = username || '';
      profile.loginPassword = password || '';
      profile.credentialOrigin = siteOrigin(profile);
      profile.credentialAccount = normUser(profile.loginUsername);
    }
    if (precheckInputKey(profile) !== beforePrecheckKey) {
      delete profile.precheck;
    }
    return { accountChanged, passwordCleared };
  }

  function clearSensitiveRuntimeData(profileOrId) {
    const dir = runtimeDir(profileOrId);
    const cleared = [];
    const failed = [];
    const sensitivePattern = /^(state\.json|templates\.json|config\.json|session-meta\.json|submit-ledger\.jsonl|course-cache\.json|quota-history\.json|grab.*\.log|.*\.bak|.*\.tmp-.*|.*\.enc)(\.|$)/i;
    const fallbackNames = ['state.json', 'templates.json', 'config.json', 'session-meta.json', 'submit-ledger.jsonl', 'templates.json.bak', 'config.json.bak', 'state.json.bak', 'grab.log', 'grab.prev.log'];
    const targets = new Set(fallbackNames);
    try {
      if (fs.existsSync(dir)) {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          if (entry.isFile() && sensitivePattern.test(entry.name)) targets.add(entry.name);
        }
      }
    } catch (err) {
      failed.push({ file: '(目录读取)', error: String(err && err.message || err) });
    }
    for (const name of targets) {
      const file = path.join(dir, name);
      try {
        if (!fs.existsSync(file)) continue;
        try { fs.writeFileSync(file, '', 'utf8'); } catch {}
        try { fs.unlinkSync(file); } catch (unlinkErr) {
          failed.push({ file: name, error: String(unlinkErr && unlinkErr.message || unlinkErr) });
          continue;
        }
        cleared.push(name);
        invalidateJsonCache(file);
      } catch (err) {
        failed.push({ file: name, error: String(err && err.message || err) });
      }
    }
    invalidateJsonCache(dir);
    const backupFile = DATA + '.bak';
    const backupRetentionNote = fs.existsSync(backupFile)
      ? '注意：主档案备份文件 profiles.json.bak 仍可能包含历史记录（未自动删除以防损坏恢复能力）。'
      : '当前未检测到主档案备份文件 profiles.json.bak。';
    return { cleared, failed, allCleared: failed.length === 0, backupRetentionNote };
  }

  function resolveKklxdm(profile) {
    if (!hasCapturedTemplate(profile)) return '';
    const templates = readJson(path.join(runtimeDir(profile), 'templates.json'), null);
    const captured = String(templates && templates.query && templates.query.kklxdm || '').trim();
    return captured;
  }

  function copyEngine(dir) {
    const grab = path.join(ENGINE, 'grab.js');
    const lib = path.join(ENGINE, 'lib');
    if (!fs.existsSync(grab) || !fs.existsSync(lib)) throw new Error('引擎文件缺失。请从正式发布包重新完整解压到新目录，再按使用说明安装依赖。');
    fs.copyFileSync(grab, path.join(dir, 'grab.js'));
    const output = path.join(dir, 'lib');
    fs.mkdirSync(output, { recursive: true });
    for (const file of fs.readdirSync(lib, { withFileTypes: true })) {
      if (file.isFile() && file.name.endsWith('.js')) {
        fs.copyFileSync(path.join(lib, file.name), path.join(output, file.name));
      }
    }
  }

  function writeRuntime(profile, dryRunOverride) {
    const dir = runtimeDir(profile);
    fs.mkdirSync(dir, { recursive: true });
    if (!getRunnerPool()) copyEngine(dir);
    const notifyFile = path.join(path.dirname(DATA), 'notifications.json');
    const notifyInfo = readFileStatAndJson(notifyFile);
    const notifyRaw = notifyInfo.exists && notifyInfo.valid ? notifyInfo.data : null;
    const normalizedNotify = notifyRaw
      ? notifyLib.normalizeNotifyConfig(notifyRaw)
      : { enabled: false, webhookEnabled: false, webhook: '', beep: true };
    const allowOutboundWebhook = Boolean(normalizedNotify.enabled && normalizedNotify.webhookEnabled && normalizedNotify.webhook);
    const notifyCfg = allowOutboundWebhook
      ? normalizedNotify
      : { ...normalizedNotify, webhook: '', webhookEnabled: false };
    writeJson(path.join(dir, 'config.json'), {
      profileId: profile.id,
      base: profile.base, indexPath: profile.indexPath, gnmkdm: profile.gnmkdm,
      targets: {
        kch: '', jxb: profile.jxb, jxb2: profile.jxb2 || '',
        dualMode: profile.dualMode === 'backup' ? 'backup' : 'both',
        kw: profile.kw, njdm_id: profile.njdm_id
      },
      conflictPolicy: conflictLib.normalizePolicy(profile.conflictPolicy),
      quotaHistory: profile.quotaHistoryEnabled === true ? { enabled: true } : undefined,
      accountIdentity: (() => {
        const currentHash = accountHash(profile);
        const origin = siteOrigin(profile);
        const legHashes = currentHash ? legacyAccountHashesFor(profile) : [];
        return {
          origin,
          usernameHash: currentHash,
          ...(legHashes.length ? { legacyAccountHash: legHashes[0], legacyAccountHashes: legHashes } : {}),
          ...(profile.ledgerOriginChanged ? { originChanged: true } : {}),
          ...(profile.ledgerAccountSwitched ? { accountSwitched: true } : {})
        };
      })(),
      window: (profile._runtimeWindow && typeof profile._runtimeWindow === 'object') ? profile._runtimeWindow : undefined,
      intervalSec: Number(profile.intervalSec) || 2.5, kklxdm: resolveKklxdm(profile),
      dryRun: typeof dryRunOverride === 'boolean' ? dryRunOverride : Boolean(profile.dryRun), headless: process.env.DASHBOARD_TEST_HEADLESS === '1', managedLog: true, loginTimeoutMin: 5,
      login: { username: hasUsableCredentials(profile) ? String(profile.loginUsername || '') : '', password: hasUsableCredentials(profile) ? String(profile.loginPassword || '') : '' }, logFile: 'grab.log', stateFile: 'state.json', templatesFile: 'templates.json',
      notify: notifyCfg
    });
    return dir;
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

  async function classifyUnavailableSelection(profile, fallbackMessage, fallbackNotice) {
    const notice = String(fallbackNotice || '').trim();
    const login = await checkLogin(profile);
    if (login.status === '保护暂停' || login.status === '需要人工验证') return login;
    const loginNotice = notice || String(login.notice || '').trim();
    const pageChecked = login.pageChecked !== false;
    if (login.status === '登录有效' && login.selectionAvailable === false) {
      return {
        status: '待开放',
        message: loginNotice || '登录会话有效；当前选课入口或课程查询暂未开放。',
        notice: loginNotice,
        pageChecked,
        selectionAvailable: false
      };
    }
    if (login.status === '需要登录') return { status: '需要登录', message: login.message || '登录会话无效，请重新登录。', pageChecked };
    return { status: '校验失败', message: loginNotice || fallbackMessage, notice: loginNotice, pageChecked };
  }

  function routeRefreshHint(profile, memo) {
    const result = profile.precheck;
    if (!result || result.status !== '校验失败') return '';
    if (!hasUsableSession(profile, memo) || !hasCapturedTemplate(profile, memo)) return '';
    return '已有登录会话和查询模板，但校验未获得可用课程数据；若学校选课页能正常进入，请点击“重新识别选课入口”。';
  }

  function appendProfileHistory(profile, type, status, message) {
    const history = Array.isArray(profile.history) ? profile.history : [];
    history.unshift({ at: new Date(now()).toISOString(), type, status, message: String(message || '').slice(0, 160) });
    profile.history = history.slice(0, 8);
  }

  function readTemplateInfo(profile, memo) {
    const m = isMemoObj(memo) ? memo : null;
    if (m && 'templateInfo' in m) return m.templateInfo;
    const file = path.join(runtimeDir(profile), 'templates.json');
    const info = readFileStatAndJson(file);
    if (m) m.templateInfo = info;
    return info;
  }

  function templateFingerprint(profile, memo) {
    const m = isMemoObj(memo) ? memo : null;
    if (m && 'templateFingerprint' in m) return m.templateFingerprint;
    let fp = '';
    try {
      const info = readTemplateInfo(profile, m);
      if (info && info.templateFp !== undefined) fp = info.templateFp;
      else {
        const t = info.exists && info.valid ? info.data : null;
        if (t && t.query) {
          fp = [
            t.capturedAt || '',
            t.query.kklxdm || '',
            t.ctx && t.ctx.xkxnm || t.query.xkxnm || '',
            t.ctx && t.ctx.xkxqm || t.query.xkxqm || '',
            t.xkkz || t.query.xkkz_id || ''
          ].join('|');
        }
        if (info && typeof info === 'object') info.templateFp = fp;
      }
    } catch { fp = ''; }
    if (m) m.templateFingerprint = fp;
    return fp;
  }

  function precheckInputKey(profile, memo) {
    const m = isMemoObj(memo) ? memo : null;
    if (m && 'precheckInputKey' in m) return m.precheckInputKey;
    const rawPolicy = profile.conflictPolicy;
    const policyJson = (!rawPolicy || (typeof rawPolicy === 'object' && rawPolicy.mode !== 'swap' &&
      (!Array.isArray(rawPolicy.allowedSwaps) || rawPolicy.allowedSwaps.length === 0)))
      ? DEFAULT_POLICY_JSON
      : JSON.stringify(conflictLib.normalizePolicy(rawPolicy));
    const key = [
      entryKey(profile),
      normUser(profile.loginUsername),
      templateFingerprint(profile, m),
      String(profile.jxb || ''),
      String(profile.jxb2 || ''),
      String(profile.dualMode || 'both'),
      String(profile.kw || ''),
      String(profile.njdm_id || ''),
      policyJson
    ].join('\n');
    if (m) m.precheckInputKey = key;
    return key;
  }

  function isPrecheckCurrent(profile, memo) {
    const m = isMemoObj(memo) ? memo : null;
    if (m && 'isPrecheckCurrent' in m) return m.isPrecheckCurrent;
    let cur = false;
    if (profile && profile.precheck && profile.precheck.status) {
      cur = profile.precheck.inputKey !== undefined
        ? profile.precheck.inputKey === precheckInputKey(profile, m)
        : true;
    }
    if (m) m.isPrecheckCurrent = cur;
    return cur;
  }

  function queryTemplateState(profile, memo) {
    const m = isMemoObj(memo) ? memo : null;
    if (m && 'queryTemplateState' in m) return m.queryTemplateState;
    let res;
    const info = readTemplateInfo(profile, m);
    if (!info.exists) res = { status: 'missing', query: false };
    else if (profile.templateEntry && profile.templateEntry !== entryKey(profile)) res = { status: 'stale', query: false };
    else {
      const value = info.valid ? info.data : null;
      const meta = value && value._meta;
      const proven = Boolean(meta && meta.usernameHash && isMetaIdentityValid(profile, meta, m));
      if (!proven && profile.templateAccount !== undefined && profile.templateAccount !== normUser(profile.loginUsername)) {
        res = { status: 'stale', query: false };
      } else if (!info.valid) res = { status: 'invalid', query: false };
      else if (meta && !isMetaIdentityValid(profile, meta, m)) res = { status: 'stale', query: false };
      else res = { status: value && value.query ? 'ready' : 'incomplete', query: Boolean(value && value.query) };
    }
    if (m) m.queryTemplateState = res;
    return res;
  }

  function hasCapturedTemplate(profile, memo) { return queryTemplateState(profile, memo).query; }

  const SELECTION_CLOSED_NOTICE_RE = new RegExp([
    '不属于选课阶段', '不在选课阶段', '非选课阶段', '不是选课阶段', '不在选课时间', '非选课时间',
    '未到选课', '选课时间未到',
    '尚未开放.{0,6}选课', '未开放.{0,6}选课',
    '选课.{0,12}(?:未开放|尚未开放|未开始|尚未开始|(?:还没|还没有|没有)开始|已截止|已结束|已关闭|已过|时间已过|未到)',
    '(?:学分要求|门次要求).{0,12}(?:未设置|尚未设置|还未设置|未配置|未维护|未录入)',
    '没有.{0,6}选课资格', '无选课资格', '选课资格.{0,6}(?:未|不)',
    '选课.{0,6}权限.{0,4}(?:未|关闭|不足)'
  ].join('|'));

  // 学校明确提示未开放选课，或登录检查发现选课入口不可用时，不计为“可启动”。
  // 只读预检（PartDisplay JSON）不产生页面原文；提示被更新的权威检查清空或入口恢复后自动失效。
  function selectionClosedReason(profile, memo) {
    const m = isMemoObj(memo) ? memo : null;
    if (m && 'selectionClosedReason' in m) return m.selectionClosedReason;
    const precheckCurrent = isPrecheckCurrent(profile, m);
    const notice = String(latestSchoolNotice(profile, precheckCurrent, m) || '').trim();
    let reason = '';
    if (notice && SELECTION_CLOSED_NOTICE_RE.test(notice)) reason = notice;
    else if (profile.loginCheck && profile.loginCheck.status === '登录有效' && profile.loginCheck.selectionAvailable === false) {
      reason = String(profile.loginCheck.notice || profile.loginCheck.message || '当前选课入口尚未开放').trim() || '当前选课入口尚未开放';
    }
    if (m) m.selectionClosedReason = reason;
    return reason;
  }

  function isProfileReady(profile, memo) {
    const m = isMemoObj(memo) ? memo : null;
    if (m && 'isProfileReady' in m) return m.isProfileReady;
    const precheckStatus = isPrecheckCurrent(profile, m) ? profile.precheck.status : '';
    const ready = Boolean(hasCourseTarget(profile) && hasUsableSession(profile, m) && hasCapturedTemplate(profile, m) &&
      profile.loginCheck && profile.loginCheck.status === '登录有效' &&
      (precheckStatus === '匹配成功' || precheckStatus === '部分匹配' || precheckStatus === '待开放') &&
      !selectionClosedReason(profile, m));
    if (m) m.isProfileReady = ready;
    return ready;
  }

  function readinessLabel(profile, memo) {
    if (getHold(profile)) return '保护暂停';
    if (selectionEntryIssue(profile)) return '待配置选课页网址';
    if (!hasCourseTarget(profile)) {
      const tc = teachingClassIssue(profile);
      return /空格/.test(tc) ? '教学班 ID 含空格' : '缺少教学班 ID';
    }
    if (!hasUsableSession(profile, memo)) return '需要登录';
    if (profile.loginCheck && profile.loginCheck.status === '需要登录') return '需要登录';
    if (!hasCapturedTemplate(profile, memo)) {
      if (profile.loginCheck && profile.loginCheck.status === '检查失败') return '等待系统响应';
      if (profile.loginCheck && profile.loginCheck.status === '登录有效' && selectionClosedReason(profile, memo)) return '等待选课开放';
      return '需要初始化';
    }
    if (!profile.loginCheck || profile.loginCheck.status !== '登录有效') return '待登录检查';
    if (selectionClosedReason(profile, memo)) return '等待选课开放';
    if (isProfileReady(profile, memo)) return '可启动';
    return '待预检';
  }

  function normalizedRouteDiscovery(profile) {
    const route = profile.routeDiscovery;
    if (!route) return null;
    if (!route.verifiedAt && route.status === '等待真实选课查询') {
      const started = Date.parse(route.startedAt || '');
      if (!Number.isFinite(started) || now() - started > ROUTE_DISCOVERY_TIMEOUT_MS) {
        return { ...route, status: '识别已超时', message: '选课入口识别已超时，请重新点击“重新识别选课入口”，并在打开的窗口里进入选课页点一次查询。' };
      }
    }
    return route;
  }

  function readinessDetails(profile, memo) {
    const hold = getHold(profile);
    if (hold) return [holdLabel(hold), '请核对账号状态和已选课表后再手动解除保护。'];
    const details = [];
    const entryIssue = selectionEntryIssue(profile);
    const targetIssue = teachingClassIssue(profile);
    const precheckCurrent = isPrecheckCurrent(profile, memo);
    const precheckStatus = precheckCurrent ? (profile.precheck && profile.precheck.status) : '';
    const visibleNotice = latestSchoolNotice(profile, precheckCurrent, memo);
    if (entryIssue) details.push(entryIssue);
    if (targetIssue) details.push(targetIssue);
    if (!entryIssue && !hasUsableSession(profile, memo)) details.push('当前选课地址没有可复用的登录会话，请启动后完成登录。');
    else if (!entryIssue && profile.loginCheck && profile.loginCheck.status === '需要登录') details.push(profile.loginCheck.message || '登录会话已失效，请重新登录。');
    else if (!entryIssue && profile.loginCheck && profile.loginCheck.status === '检查失败') details.push(profile.loginCheck.message || '本地会话已保存，但暂时无法连接教务系统验证。');
    else if (!entryIssue && (!profile.loginCheck || profile.loginCheck.status !== '登录有效')) details.push('尚未完成登录检查或预选校验。');
    const templateState = queryTemplateState(profile, memo);
    if (!entryIssue && !templateState.query) {
      if (templateState.status === 'stale') details.push('旧选课地址的查询模板已隔离，请在新选课页面查询一次。');
      else if (templateState.status === 'invalid') details.push('已保存的查询模板不完整，请打开选课页后重新查询一次。');
      else if (profile.loginCheck && profile.loginCheck.status === '登录有效' && profile.loginCheck.selectionAvailable === false) details.push('登录会话已保存；当前选课入口尚未开放，开放后再进入选课页查询一次即可完成初始化。');
      else {
        const templateMessage = profile.templateCapture && profile.templateCapture.message;
        const templateNotice = profile.templateCapture && profile.templateCapture.notice;
        const templateStale = Boolean(templateNotice && templateNotice !== visibleNotice);
        if (!templateMessage || (templateMessage !== visibleNotice && !(templateStale && templateMessage === templateNotice))) {
          details.push(templateMessage || '尚未采集选课页面的查询参数，请完成一次选课页查询。');
        }
      }
    }
    if (precheckStatus === '未匹配') details.push('已查询到课程列表，但未找到与教学班 ID 完全一致的课程。');
    else if (precheckStatus === '部分匹配') details.push('两门课中只匹配到一门，另1门暂未在当前课程列表找到；启动后程序会继续轮询。');
    else if (precheckStatus === '校验失败' || precheckStatus === '异常') {
      const precheckNotice = precheckCurrent && profile.precheck && profile.precheck.notice;
      const stalePrecheckNotice = Boolean(precheckNotice && String(precheckNotice).trim() !== visibleNotice);
      details.push(stalePrecheckNotice ? '预选校验未完成，请查看日志。' : (friendlyPrecheckMessage(profile.precheck && profile.precheck.message) || '预选校验未完成，请查看日志。'));
    }
    else if (!precheckStatus) details.push(profile.precheck && !precheckCurrent ? '配置已变更，上次预检结果已过期，请重新预检。' : '尚未进行预选校验。');
    const routeDiscovery = normalizedRouteDiscovery(profile);
    if (routeDiscovery && !routeDiscovery.verifiedAt) {
      const routeMessage = routeDiscovery.message;
      const routeStale = Boolean(routeDiscovery.notice && routeDiscovery.notice !== visibleNotice);
      if (!(routeStale && routeMessage === routeDiscovery.notice)) {
        details.push(routeMessage || '正在等待从真实选课查询中确认入口。');
      }
    }
    if (selectionClosedReason(profile, memo) && profile.loginCheck && profile.loginCheck.status === '登录有效') {
      details.push('等待选课开放：学校当前未开放选课，开放后重新校验即可恢复可启动。');
    } else if (!details.length && isProfileReady(profile, memo)) {
      details.push('教学班 ID、登录会话、查询模板和预选状态均已就绪。');
    }
    return details;
  }

  function recordPrecheckLoginState(profile, result) {
    const success = result.status === '匹配成功' || result.status === '部分匹配' || result.status === '待开放' || result.status === '未匹配';
    // 没有真正看到学校页面的预检结果只记录预检状态，不覆盖上一次权威登录检查及其原文。
    if (result.pageChecked === false) {
      if (!success) return;
      const previous = profile.loginCheck || {};
      const visibleNotice = String(
        previous.notice ||
        (profile.templateCapture && profile.templateCapture.notice) ||
        (profile.routeDiscovery && !profile.routeDiscovery.verifiedAt && profile.routeDiscovery.notice) ||
        ''
      ).trim();
      profile.loginCheck = {
        ...previous,
        status: '登录有效',
        message: visibleNotice || previous.message || '预选校验已验证选课会话。',
        notice: visibleNotice,
        pageChecked: previous.pageChecked,
        selectionAvailable: result.selectionAvailable !== undefined ? result.selectionAvailable !== false : previous.selectionAvailable,
        checkedAt: new Date(now()).toISOString()
      };
      return;
    }
    if (success) {
      const notice = String(result.notice || '').trim();
      profile.loginCheck = {
        status: '登录有效',
        message: notice || (result.selectionAvailable === false ? '登录会话有效；选课入口暂未开放。' : '预选校验已验证选课会话。'),
        notice,
        pageChecked: result.pageChecked !== false,
        selectionAvailable: result.selectionAvailable !== false,
        checkedAt: new Date(now()).toISOString()
      };
      if (result.selectionAvailable === false && !hasCapturedTemplate(profile)) {
        profile.templateCapture = {
          ...(profile.templateCapture || {}),
          status: '等待选课开放',
          message: notice || '登录会话已保存；当前选课入口尚未开放，开放后进入选课页查询一次即可。',
          notice,
          updatedAt: new Date(now()).toISOString()
        };
      }
      const capturePatch = schoolNoticeLib.staleNoticePatch(
        profile.templateCapture,
        notice,
        schoolNoticeLib.templateFallbackMessage(profile.templateCapture && profile.templateCapture.status)
      );
      if (capturePatch) profile.templateCapture = { ...profile.templateCapture, ...capturePatch };
      const routePatch = schoolNoticeLib.staleNoticePatch(profile.routeDiscovery, notice, '');
      if (routePatch && profile.routeDiscovery && !profile.routeDiscovery.verifiedAt) {
        profile.routeDiscovery = { ...profile.routeDiscovery, ...routePatch };
      }
    } else if (result.status === '需要登录') {
      profile.loginCheck = { status: '需要登录', message: result.message, notice: '', pageChecked: true, checkedAt: new Date(now()).toISOString() };
    } else if ((result.status === '校验失败' || result.status === '异常') && hasUsableSession(profile)) {
      profile.loginCheck = { status: '检查失败', message: '本地登录会话已保存，但暂时无法连接教务系统验证。', notice: '', pageChecked: true, checkedAt: new Date(now()).toISOString() };
    }
  }

  function latestSchoolNotice(profile, precheckCurrent, memo) {
    const m = isMemoObj(memo) ? memo : null;
    if (m && 'latestSchoolNotice' in m && m.latestSchoolNoticePre === Boolean(precheckCurrent)) return m.latestSchoolNotice;
    const parseTime = value => {
      const parsed = value ? Date.parse(value) : NaN;
      return Number.isFinite(parsed) ? parsed : null;
    };
    const compare = (a, b) => {
      if (!a) return b;
      if (!b) return a;
      if (a.time !== b.time) return a.time > b.time ? a : b;
      return a.priority >= b.priority ? a : b;
    };

    // 登录检查与预检每次都会重新查看学校页面；它们“没有提示”也可能意味着旧提示已消失。
    let authoritative = null;
    const addAuthoritative = (notice, time, priority, pageChecked) => {
      if (pageChecked === false) return;
      const text = String(notice || '').trim();
      const timestamp = parseTime(time);
      if (!text && timestamp === null) return;
      authoritative = compare(authoritative, { notice: text, time: timestamp === null ? 0 : timestamp, priority });
    };
    addAuthoritative(profile.loginCheck && profile.loginCheck.notice, profile.loginCheck && profile.loginCheck.checkedAt, 3, profile.loginCheck && profile.loginCheck.pageChecked);
    addAuthoritative(precheckCurrent && profile.precheck && profile.precheck.notice, precheckCurrent && profile.precheck && profile.precheck.checkedAt, 4, precheckCurrent && profile.precheck && profile.precheck.pageChecked);

    // 页面采集与入口识别的空提示只是“这次没采到”，不能覆盖仍然有效的登录/预检原文。
    let extra = null;
    const addExtra = (notice, time, priority) => {
      const text = String(notice || '').trim();
      if (!text) return;
      const timestamp = parseTime(time);
      extra = compare(extra, { notice: text, time: timestamp === null ? 0 : timestamp, priority });
    };
    addExtra(profile.templateCapture && profile.templateCapture.notice, profile.templateCapture && profile.templateCapture.updatedAt, 2);
    addExtra(profile.routeDiscovery && !profile.routeDiscovery.verifiedAt && profile.routeDiscovery.notice, profile.routeDiscovery && profile.routeDiscovery.updatedAt, 1);

    const best = compare(authoritative, extra);
    const res = best ? best.notice : '';
    if (m) { m.latestSchoolNotice = res; m.latestSchoolNoticePre = Boolean(precheckCurrent); }
    return res;
  }

  function profileSummary(profile) {
    const memo = {};
    const templateInfo = readTemplateInfo(profile, memo);
    const template = templateInfo.exists && templateInfo.valid ? templateInfo.data : null;
    const templateState = queryTemplateState(profile, memo);
    const hasQueryTemplate = templateState.query;
    const { loginPassword, runtimeId, credentialOrigin, credentialAccount, sessionOrigin, sessionAccount, templateEntry, templateAccount, ledgerLegacyAliases, ledgerOriginChanged, ledgerAccountSwitched, ...safeProfile } = profile;
    const precheckCurrent = isPrecheckCurrent(profile, memo);
    const schoolNotice = latestSchoolNotice(profile, precheckCurrent, memo);
    const normalizedRoute = normalizedRouteDiscovery(profile);
    const templatePatch = schoolNoticeLib.staleNoticePatch(
      profile.templateCapture,
      schoolNotice,
      schoolNoticeLib.templateFallbackMessage(profile.templateCapture && profile.templateCapture.status)
    );
    const visibleTemplateCapture = templatePatch ? { ...profile.templateCapture, ...templatePatch } : (profile.templateCapture || null);
    const routePatch = schoolNoticeLib.staleNoticePatch(normalizedRoute, schoolNotice, '');
    const visibleRouteDiscovery = routePatch ? { ...normalizedRoute, ...routePatch } : normalizedRoute;
    const visibleProfile = {
      ...profile,
      templateCapture: visibleTemplateCapture || undefined,
      routeDiscovery: visibleRouteDiscovery || undefined
    };
    const rawPrecheckMessage = precheckCurrent
      ? friendlyPrecheckMessage(profile.precheck.message)
      : (profile.precheck ? '配置已变更，上次预检结果已失效，请重新预检。' : '');
    const precheckNotice = precheckCurrent && profile.precheck && profile.precheck.notice;
    const precheckNoticeStale = Boolean(precheckNotice && String(precheckNotice).trim() !== String(schoolNotice || '').trim());
    const visiblePrecheckMessage = precheckNoticeStale ? '' : rawPrecheckMessage;
    return {
      ...safeProfile,
      loginUsername: hasUsableCredentials(profile) ? profile.loginUsername : '',
      hasLoginPassword: hasUsableCredentials(profile) && Boolean(loginPassword),
      ...runtimeInfo(profile, memo),
      hasSession: hasUsableSession(profile, memo),
      hasQueryTemplate,
      confirmConfigHash: typeof executionPlan.computeProfileConfigHash === 'function'
        ? executionPlan.computeProfileConfigHash(profile, templateFingerprint(profile, memo) + '\n' + String(profile.sessionOrigin || ''))
        : '',
      templateState: templateState.status,
      templateCapturedAt: hasQueryTemplate ? ((template && template.capturedAt) || (templateInfo.mtimeMs ? new Date(templateInfo.mtimeMs).toISOString() : '')) : '',
      precheckStatus: precheckCurrent ? profile.precheck.status : '待校验',
      precheckMessage: visiblePrecheckMessage,
      precheckCheckedAt: precheckCurrent ? (profile.precheck.checkedAt || '') : '',
      schoolNotice: String(schoolNotice || '').trim(),
      routeRefreshHint: routeRefreshHint(profile, memo),
      readiness: readinessLabel(profile, memo),
      readinessDetails: readinessDetails(visibleProfile, memo),
      templateCapture: visibleTemplateCapture,
      loginCheck: profile.loginCheck || { status: '未检测', message: '', checkedAt: '' },
      recentHistory: (Array.isArray(profile.history) ? profile.history : []).slice(0, 8),
      routeDiscovery: visibleRouteDiscovery
    };
  }

  function readinessReport() {
    return listProfiles().map(profile => {
      const memo = {};
      const precheckCurrent = isPrecheckCurrent(profile, memo);
      return {
        id: profile.id,
        name: profile.name,
        readiness: readinessLabel(profile, memo),
        canStart: isProfileReady(profile, memo),
        loginStatus: (profile.loginCheck && profile.loginCheck.status) || '未检测',
        precheckStatus: precheckCurrent ? profile.precheck.status : '待校验',
        precheckCheckedAt: precheckCurrent ? ((profile.precheck && profile.precheck.checkedAt) || '') : '',
        details: readinessDetails(profile, memo)
      };
    });
  }

  return {
    EDITABLE_PROFILE_FIELDS,
    isMemoObj,
    parseSelectionUrl,
    selectionUrl,
    selectionPageUrl,
    entryKey,
    siteOrigin,
    normUser,
    maskAccount,
    accountKey,
    accountHash,
    captureLegacyLedgerAlias,
    legacyAccountHashesFor,
    ledgerFilterFor,
    readSessionMeta,
    writeSessionMeta,
    isMetaIdentityValid,
    hasUsableSession,
    hasUsableCredentials,
    hasStaleRuntime,
    setSelectionEntry,
    migrateLegacyProfileIds,
    profileId,
    defaultProfile,
    nextStartOrder,
    runtimeDir,
    updateEditableProfile,
    clearSensitiveRuntimeData,
    resolveKklxdm,
    copyEngine,
    writeRuntime,
    friendlyPrecheckMessage,
    sameOrigin,
    looksLikeLoginPage,
    looksLikeJsonText,
    looksLikeAuthenticatedPortal,
    classifyUnavailableSelection,
    routeRefreshHint,
    appendProfileHistory,
    readTemplateInfo,
    templateFingerprint,
    precheckInputKey,
    isPrecheckCurrent,
    queryTemplateState,
    hasCapturedTemplate,
    isProfileReady,
    readinessLabel,
    normalizedRouteDiscovery,
    readinessDetails,
    recordPrecheckLoginState,
    profileSummary,
    readinessReport
  };
}

module.exports = { createProfileDomain, isMemoObj, EDITABLE_PROFILE_FIELDS, ORIGIN_CACHE_MAX, DEFAULT_POLICY_JSON };
