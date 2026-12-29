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

const crypto = require('node:crypto');

function splitTargets(value) {
  return String(value || '')
    .split(/[,;\uFF0C\r\n]+/)
    .map(item => item.trim())
    .filter(Boolean);
}

function describeDropScope(profile) {
  const policy = profile && profile.conflictPolicy;
  if (!policy || policy.mode !== 'swap') {
    return { mode: 'lock', label: '锁定已选课（冲突仅提示，不自动退课）', allowedSwaps: [] };
  }
  const swaps = Array.isArray(policy.allowedSwaps)
    ? policy.allowedSwaps
        .filter(item => item && String(item.target || '').trim() && String(item.source || '').trim())
        .map(item => ({ target: String(item.target).trim(), source: String(item.source).trim() }))
    : [];
  if (!swaps.length) {
    return { mode: 'lock', label: '锁定已选课（未指定明确换课对象，不自动退课）', allowedSwaps: [] };
  }
  return {
    mode: 'swap',
    label: '仅允许明确换课：' + swaps.map(s => `${s.source} -> ${s.target}`).join('；'),
    allowedSwaps: swaps
  };
}

function resolveModeDecision({ profile, trigger, globalDryRun, runningInfo }) {
  const personalDryRun = Boolean(profile && profile.dryRun);
  const timed = trigger === 'schedule';
  const currentlyRunning = Boolean(runningInfo && runningInfo.running);
  const currentDryRun = runningInfo ? runningInfo.effectiveDryRun : undefined;
  const queued = Boolean(runningInfo && runningInfo.scheduled);

  if (trigger === 'single') {
    return {
      effectiveDryRun: personalDryRun,
      modeSource: '个人档案设置',
      takeover: null
    };
  }
  if (timed) {
    const targetDry = Boolean(globalDryRun);
    let takeover = null;
    if (!targetDry && runningInfo && runningInfo.verifying) {
      takeover = '跳过：账号正在等待人工验证，不会在验证期间切换到实跑';
    } else if (!targetDry && currentlyRunning && currentDryRun === true) {
      takeover = '定时实跑将接管正在运行的干跑任务';
    } else if (!targetDry && queued && currentDryRun === true) {
      takeover = '定时实跑将接管排队中的干跑任务';
    } else if (targetDry && currentlyRunning && currentDryRun === false) {
      takeover = '定时干跑不会停止或覆盖正在运行的实跑任务';
    }
    return {
      effectiveDryRun: targetDry,
      modeSource: targetDry ? '定时总干跑（全只读）' : '定时实跑开关',
      takeover
    };
  }
  // Manual batch (all / ready / group): globalDryRun=true forces read-only for everyone;
  // globalDryRun=false respects each profile's own dryRun setting.
  if (globalDryRun !== false) {
    return {
      effectiveDryRun: true,
      modeSource: '手动总干跑开启（全只读）',
      takeover: null
    };
  }
  return {
    effectiveDryRun: personalDryRun,
    modeSource: personalDryRun ? '总干跑关闭，按个人设置（干跑）' : '总干跑关闭，按个人设置（实跑）',
    takeover: null
  };
}

function maskAccount(value) {
  const chars = Array.from(String(value || ''));
  if (chars.length <= 2) return '*'.repeat(chars.length);
  const [head, tail] = chars.length > 7 ? [4, 3] : [1, 1];
  return chars.slice(0, head).join('') + '*'.repeat(chars.length - head - tail) + chars.slice(-tail).join('');
}

function buildPlanItem({ profile, trigger, globalDryRun, readyOnly, eligibleCheck, runtime, precheckStatus, loginAccount, readiness, position, gapMs, earliestSubmitAt, stopAt }) {
  const mode = resolveModeDecision({ profile, trigger, globalDryRun, runningInfo: runtime });
  const primaryTargets = splitTargets(profile.jxb);
  const secondTargets = splitTargets(profile.jxb2);
  const kwTargets = splitTargets(profile.kw);
  const grades = splitTargets(profile.njdm_id);
  const hasSecond = secondTargets.length > 0;
  const dualMode = profile.dualMode === 'backup' ? 'backup' : 'both';

  let willRun = Boolean(eligibleCheck.ok);
  let skipReason = eligibleCheck.reason || '';

  if (willRun && runtime && runtime.verifying) {
    willRun = false;
    skipReason = '正在等待人工验证';
  } else if (willRun && trigger !== 'single') {
    const timed = trigger === 'schedule';
    const takeOverRunning = timed && !mode.effectiveDryRun && runtime && runtime.running && runtime.effectiveDryRun === true;
    const takeOverQueued = timed && !mode.effectiveDryRun && runtime && runtime.scheduled && runtime.effectiveDryRun === true;
    if (runtime && runtime.running && !takeOverRunning) {
      willRun = false;
      skipReason = runtime.effectiveDryRun ? '已有干跑任务在运行' : '已有实跑任务在运行';
    } else if (runtime && runtime.scheduled && !takeOverQueued) {
      willRun = false;
      skipReason = runtime.effectiveDryRun ? '已有干跑任务在排队' : '已有实跑任务在排队';
    }
  } else if (willRun && trigger === 'single' && runtime && runtime.running) {
    willRun = false;
    skipReason = '该账号已在运行';
  }

  const backupOrder = [];
  if (hasSecond) {
    if (dualMode === 'backup') {
      backupOrder.push(`主选 ${primaryTargets.join('/')} -> 备选 ${secondTargets.join('/')}（双向互斥：主选本轮未出现或明确失败时尝试备选；任一候选已选即停止，任一候选待确认期间仅核对不发起新提交）`);
    } else {
      backupOrder.push(`两节都选：${primaryTargets.join('/')} + ${secondTargets.join('/')}`);
    }
  } else {
    backupOrder.push(`单门：${primaryTargets.join('/')}`);
  }

  const matchBasis = [];
  matchBasis.push('精确完整教学班 ID/班名 或 课程号+明确班号（禁用内部 ID 后缀猜测）');
  if (kwTargets.length) matchBasis.push(`第一节关键词二次确认: ${kwTargets.join('/')}`);
  if (grades.length) matchBasis.push(`年级过滤: ${grades.join('/')}`);

  const conflicts = [];
  if (profile.precheck && profile.precheck.conflicts && Array.isArray(profile.precheck.conflicts)) {
    conflicts.push(...profile.precheck.conflicts);
  }
  const dropScope = describeDropScope(profile);
  const startDelaySec = willRun && trigger !== 'single' ? Math.round((position * gapMs) / 100) / 10 : 0;

  return {
    id: profile.id,
    name: profile.name || profile.id,
    loginAccount: loginAccount !== undefined ? String(loginAccount) : (profile.loginUsername ? maskAccount(profile.loginUsername) : ''),
    origin: profile.base || '',
    startOrder: Number(profile.startOrder || 0),
    willRun,
    skipReason,
    effectiveDryRun: mode.effectiveDryRun,
    modeLabel: mode.effectiveDryRun ? '干跑（只读）' : '实跑（可能提交）',
    modeSource: mode.modeSource,
    takeover: mode.takeover,
    readyOnly: Boolean(readyOnly),
    readiness: readiness || '',
    precheckStatus: precheckStatus || '待校验',
    targets: {
      primary: primaryTargets,
      second: secondTargets,
      dualMode,
      kw: kwTargets,
      njdm_id: grades
    },
    matchBasis,
    backupOrder,
    conflicts,
    dropScope,
    earliestSubmitAt: earliestSubmitAt || null,
    stopAt: stopAt || null,
    startDelaySec,
    configKey: eligibleCheck.configKey || ''
  };
}

function shortFastHash(str) {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  let h3 = 0x9e3779b9;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ (c + (i & 255)), 0x85ebca6b);
    h3 = Math.imul(h3 ^ (c ^ (i >>> 1)), 0xc2b2ae35);
  }
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0') + (h3 >>> 0).toString(16).padStart(8, '0');
}

const profileHashCache = new WeakMap();
function computeProfileConfigHash(profile, extraKey = '') {
  const p = profile && typeof profile === 'object' ? profile : {};
  const origin = String(p.base || '').trim();
  const indexPath = String(p.indexPath || '').trim();
  const gnmkdm = String(p.gnmkdm || '').trim();
  const userNorm = String(p.loginUsername || '').trim().toLowerCase();
  const policy = p.conflictPolicy;
  const isDefaultLock = !policy || policy.mode !== 'swap' || !Array.isArray(policy.allowedSwaps) || policy.allowedSwaps.length === 0;
  let swapKey = 'lock';
  if (!isDefaultLock) {
    const swaps = policy.allowedSwaps
      .filter(item => item && String(item.target || '').trim() && String(item.source || '').trim())
      .map(item => `${String(item.source).trim()}|${String(item.target).trim()}`)
      .sort();
    swapKey = swaps.length ? ('swap:' + swaps.join(';')) : 'lock';
  }
  const cacheStr = [
    p.id || '', origin, indexPath, gnmkdm, userNorm,
    p.dryRun ? '1' : '0',
    String(p.jxb || '').trim(),
    String(p.jxb2 || '').trim(),
    p.dualMode === 'backup' ? 'b' : 'a',
    String(p.kw || '').trim(),
    String(p.njdm_id || '').trim(),
    swapKey,
    String(extraKey || '')
  ].join('\0');
  if (p && typeof p === 'object') {
    const hit = profileHashCache.get(p);
    if (hit && hit.key === cacheStr) return hit.hash;
  }
  const hash = shortFastHash(cacheStr);
  if (p && typeof p === 'object') profileHashCache.set(p, { key: cacheStr, hash });
  return hash;
}

function computePlanHash(plan) {
  const canonical = {
    trigger: plan.trigger,
    scope: plan.scope,
    globalDryRun: plan.globalDryRun,
    gapSec: plan.gapSec,
    earliestSubmitAt: plan.earliestSubmitAt,
    stopAt: plan.stopAt,
    items: plan.items.map(item => ({
      id: item.id,
      origin: item.origin || '',
      loginAccount: item.loginAccount || '',
      willRun: item.willRun,
      skipReason: item.skipReason,
      effectiveDryRun: item.effectiveDryRun,
      takeover: item.takeover,
      targets: item.targets,
      dropScope: item.dropScope,
      backupOrder: item.backupOrder,
      configKey: item.configKey
    }))
  };
  return crypto.createHash('sha256').update(JSON.stringify(canonical)).digest('hex').slice(0, 24);
}

function buildExecutionPlan(options) {
  const opts = options || {};
  const profiles = Array.isArray(opts.profiles) ? opts.profiles : [];
  const trigger = opts.trigger || 'batch'; // 'single' | 'batch' | 'schedule'
  const scope = opts.scope || (opts.readyOnly ? 'ready' : 'all');
  const readyOnly = scope === 'ready' || Boolean(opts.readyOnly);
  const globalDryRun = opts.globalDryRun !== false;
  const gapMs = Math.round(Math.max(0.5, Math.min(60, Number(opts.gapSec) || 2)) * 1000);
  const ordered = profiles.slice().sort((a, b) => Number(a.startOrder || 0) - Number(b.startOrder || 0));

  let position = 0;
  const items = ordered.map(profile => {
    const eligibleCheck = typeof opts.evaluateEligibility === 'function'
      ? opts.evaluateEligibility(profile, readyOnly)
      : { ok: true, reason: '', configKey: '' };
    const runtime = typeof opts.getRuntime === 'function' ? opts.getRuntime(profile) : null;
    const precheckStatus = typeof opts.getPrecheckStatus === 'function'
      ? opts.getPrecheckStatus(profile)
      : ((profile.precheck && profile.precheck.status) || '待校验');
    const loginAccount = typeof opts.getLoginAccount === 'function'
      ? opts.getLoginAccount(profile)
      : (profile.loginUsername ? maskAccount(profile.loginUsername) : '');
    const readiness = typeof opts.getReadiness === 'function' ? opts.getReadiness(profile) : '';
    const item = buildPlanItem({
      profile,
      trigger,
      globalDryRun,
      readyOnly,
      eligibleCheck,
      runtime,
      precheckStatus,
      loginAccount,
      readiness,
      position,
      gapMs,
      earliestSubmitAt: opts.earliestSubmitAt || null,
      stopAt: opts.stopAt || null
    });
    if (item.willRun) position += 1;
    return item;
  });

  const summary = {
    total: items.length,
    willRun: items.filter(i => i.willRun).length,
    willSkip: items.filter(i => !i.willRun).length,
    liveCount: items.filter(i => i.willRun && !i.effectiveDryRun).length,
    dryRunCount: items.filter(i => i.willRun && i.effectiveDryRun).length,
    takeoverCount: items.filter(i => Boolean(i.takeover)).length,
    swapAuthorizedCount: items.filter(i => i.dropScope && i.dropScope.mode === 'swap').length
  };

  const plan = {
    generatedAt: new Date().toISOString(),
    trigger,
    scope,
    globalDryRun: Boolean(globalDryRun),
    gapSec: gapMs / 1000,
    earliestSubmitAt: opts.earliestSubmitAt || null,
    stopAt: opts.stopAt || null,
    readOnly: true,
    notices: [
      '本次预演为只读操作，不会发起选课或退课请求。',
      '手动总干跑开启时全部账号强制只读；关闭时尊重每个账号自身的干跑开关。',
      '新增计划默认锁定已选课程（冲突仅提示，不自动退课）。'
    ],
    summary,
    items
  };
  plan.planHash = computePlanHash(plan);
  return plan;
}

module.exports = {
  maskAccount,
  describeDropScope,
  resolveModeDecision,
  buildExecutionPlan,
  computePlanHash,
  computeProfileConfigHash
};
