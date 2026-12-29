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
// lib/conflict.js — 冲突源定位 + 退课安全锁 + 明确授权单门换课
//
// 默认安全锁：
// - 默认 mode='lock'：锁定已选课程，发现时间冲突仅详细提示，不自动退课。
// - 仅当用户显式开启 mode='swap' 且同时满足 6 项条件时，才允许对明确指定的原班与目标班执行单次换课退选：
//   1) policy.mode === 'swap'
//   2) 目标课与全部已选课时间解析完整（无 unparsed）
//   3) 冲突课程唯一（conflicts.length === 1）
//   4) 唯一冲突课程可退（kklxdm=10 且 rwlx=2）
//   5) 匹配用户明确授权的 { target, source }
//   6) 本次运行尚未对该目标执行过退选
// - 退选失败、结果未知或退选后重选失败/未知时立即暂停，绝不继续退下一门，不承诺自动恢复原课。

var schedule = require('./schedule');
var params = require('./params');
var matchLib = require('./match');

var DAY_NAMES = ['', '一', '二', '三', '四', '五', '六', '日'];

function isDroppable(c) {
  var kl = String(c.kklxdm || '');
  var rw = String(c.rwlx || '');
  return kl === '10' && rw === '2';
}

function formatOverlaps(overlaps) {
  return (overlaps || []).map(function (o) {
    var d = '星期' + (DAY_NAMES[o.day] || o.day);
    var p = o.start === o.end ? '第' + o.start + '节' : '第' + o.start + '-' + o.end + '节';
    return d + p + '{' + o.weeks.join(',') + '周}';
  }).join('、');
}

function normalizePolicy(policy) {
  if (!policy || typeof policy !== 'object') return { mode: 'lock', allowedSwaps: [] };
  var mode = policy.mode === 'swap' ? 'swap' : 'lock';
  var swaps = Array.isArray(policy.allowedSwaps)
    ? policy.allowedSwaps
        .filter(function (item) { return item && String(item.target || '').trim() && String(item.source || '').trim(); })
        .map(function (item) { return { target: String(item.target).trim(), source: String(item.source).trim() }; })
    : [];
  return { mode: mode, allowedSwaps: swaps };
}

function matchesSwapAuthorization(policy, targetCourse, victimCourse) {
  return policy.allowedSwaps.some(function (rule) {
    return matchLib.matchesTeachingClass(targetCourse, rule.target) &&
      matchLib.matchesTeachingClass(victimCourse, rule.source);
  });
}

async function fetchChoosed(deps) {
  if (!deps.templates.ctx) return [];
  var p = params.fetchChoosedParams(deps.templates);
  return await deps.api.post('/xsxk/zzxkyzb_cxZzxkYzbChoosedDisplay.html', p);
}

function classifyDropOutcome(res) {
  var text = typeof res === 'string' ? res.trim() : (res && res.flag != null ? String(res.flag).trim() : '');
  var msg = res && typeof res === 'object' && res.msg ? String(res.msg) : '';
  if (res && typeof res === 'object' && res.notSent) {
    return { status: 'notSent', ledgerStatus: 'aborted', reason: msg || '退选未发出', raw: res };
  }
  if (text === '1' || res === 1) {
    return { status: 'confirmed', ledgerStatus: 'confirmed', reason: '退选成功', raw: res };
  }
  if (
    res === undefined || res === null ||
    text === '' ||
    /超时|timeout|network|socket|aborted|ECONNRESET/i.test(msg) ||
    /^HTTP\s*(?:5\d\d|408|0)\b/i.test(msg)
  ) {
    return { status: 'unknown', ledgerStatus: 'unknown', reason: msg || '退选结果未知', raw: res };
  }
  return { status: 'failed', ledgerStatus: 'failed', reason: msg || String(res), raw: res };
}

function triggerSwapPause(deps, info) {
  if (typeof deps.onSwapPause === 'function') {
    deps.onSwapPause(info);
  } else if (typeof deps.onUnknownDrop === 'function') {
    deps.onUnknownDrop(info.victim, info.detail || info.reason);
  }
}

async function dropCourse(deps, c) {
  var doJxb = c.do_jxb_id;
  if (!doJxb) {
    deps.log('[退选] 已选课缺少 do_jxb_id，无法退选: [' + c.kch + '] ' + c.kcmc, 'err');
    return { status: 'failed', ledgerStatus: 'aborted', reason: '缺少 do_jxb_id', notSent: true };
  }
  var p = params.dropCourseParams(deps.templates, c);
  deps.log('[退选] 提交退选: [' + c.kch + '] ' + c.kcmc + ' @ ' + (c.sksj || ''), 'warn');
  // 退选和选课一样，走页面 jQuery 提交（教务对 Node 侧提交可能判“无操作权限”）
  var res;
  try {
    res = deps.api.drop
      ? await deps.api.drop(p, c)
      : await deps.api.post('/xsxk/zzxkyzb_tuikBcZzxkYzb.html', p);
  } catch (err) {
    if (deps.isHalted && deps.isHalted()) throw err;
    var errMsg = err && err.message ? err.message : String(err);
    deps.log('[退选] 退选请求异常，已暂停且禁止重放或继续退选: ' + errMsg, 'err');
    return { status: 'error', ledgerStatus: 'unknown', reason: errMsg, error: err };
  }
  var outcome = classifyDropOutcome(res);
  if (outcome.status === 'confirmed') {
    deps.log('[退选] 成功', 'ok');
    return { status: 'confirmed', ledgerStatus: 'confirmed', reason: outcome.reason, raw: res };
  }
  if (outcome.status === 'notSent') {
    deps.log('[退选] 未发出退选请求(' + outcome.reason + ')，不触发未知结果锁定，但将暂停后续换课操作', 'warn');
    return { status: 'notSent', ledgerStatus: 'aborted', reason: outcome.reason, raw: res, notSent: true };
  }
  if (outcome.status === 'unknown') {
    deps.log('[退选] 结果未知，已暂停且禁止重放: ' + outcome.reason, 'err');
    return { status: 'unknown', ledgerStatus: 'unknown', reason: outcome.reason, raw: res };
  }
  deps.log('[退选] 明确失败(' + outcome.reason + ')，不承诺能自动恢复原课', 'err');
  return { status: 'failed', ledgerStatus: 'failed', reason: outcome.reason, raw: res };
}

async function resolveConflict(deps, course, detail, msg) {
  var state = deps.state;
  var key = String(course.jxb_id || course.jxbmc || course.jxb || course.kch || course.kch_id).toUpperCase();
  var desc = '[' + (course.kch || course.kch_id) + '] ' + course.kcmc + (course.jxbmc ? '（' + course.jxbmc + '）' : '');
  var policy = normalizePolicy(deps.conflictPolicy);
  deps.log('[冲突] ' + desc + ' 时间冲突，正在定位冲突课程', 'warn');

  var tgtParsed = schedule.parseScheduleDetailed((detail && detail.sksj) || course.sksj || '');
  if (!tgtParsed.segments.length || !tgtParsed.complete) {
    var reason = tgtParsed.unparsed.length ? '时间文本存在无法解析片段: ' + tgtParsed.unparsed.join(' / ') : '无法解析目标课时间';
    deps.log('[冲突] ' + reason + '，已锁定安全放弃（退课次数=0）', 'warn');
    deps.notify('选课冲突', desc + ' 时间解析不完整，已暂停自动退课', 'conflict');
    state.claim[key] = false;
    deps.markCooldown(course, 60000);
    return { action: 'locked', reason: 'incomplete_target_schedule', conflicts: [] };
  }

  var choosed = await fetchChoosed(deps);
  if (!Array.isArray(choosed)) {
    deps.log('[冲突] 已选课程列表不可用，安全放弃（退课次数=0）', 'warn');
    state.claim[key] = false;
    deps.markCooldown(course, 60000);
    return { action: 'locked', reason: 'choosed_unavailable', conflicts: [] };
  }

  var incomplete = [];
  var conflicts = [];
  choosed.forEach(function (c) {
    if (String(c.kch_id || c.kch) === String(course.kch_id || course.kch)) return;
    var parsed = schedule.parseScheduleDetailed(c.sksj || '');
    if (!parsed.complete) {
      incomplete.push(c);
      return;
    }
    var overlaps = schedule.findOverlaps(tgtParsed.segments, parsed.segments);
    if (overlaps.length) {
      conflicts.push({ course: c, overlaps: overlaps, droppable: isDroppable(c) });
    }
  });

  if (conflicts.length) {
    var detailLines = conflicts.map(function (item) {
      var c = item.course;
      return '[' + (c.kch || c.kch_id) + '] ' + (c.kcmc || '') +
        (c.jxbmc ? '（' + c.jxbmc + '）' : '') +
        ' ' + formatOverlaps(item.overlaps) +
        (item.droppable ? ' [可退]' : ' [不可退]');
    });
    deps.log('[冲突] 定位到重叠课程: ' + detailLines.join(' / '), 'warn');
  }

  if (incomplete.length) {
    deps.log('[冲突] 存在时间解析不完整的已选课（' + incomplete.map(function (c) { return c.kcmc || c.kch; }).join('、') + '），已锁定安全放弃（退课次数=0）', 'warn');
    deps.notify('选课冲突', desc + ' 已选课程时间不完整，无法确认唯一冲突', 'conflict');
    state.claim[key] = false;
    deps.markCooldown(course, 60000);
    return { action: 'locked', reason: 'incomplete_choosed_schedule', conflicts: conflicts };
  }

  if (!conflicts.length) {
    deps.log('[冲突] 未定位到重叠课程，安全放弃（退课次数=0）', 'warn');
    deps.notify('选课冲突', desc + ' 无法定位冲突源', 'conflict');
    state.claim[key] = false;
    deps.markCooldown(course, 60000);
    return { action: 'locked', reason: 'no_conflict_found', conflicts: [] };
  }

  // 安全锁检查（6项条件全部满足才允许单门换课）
  if (policy.mode !== 'swap') {
    deps.log('[冲突] 已启用退课安全锁，仅提示不自动退课（退课次数=0）', 'warn');
    deps.notify('选课冲突', desc + ' 与已选课冲突，安全锁已阻止自动退课', 'conflict');
    state.claim[key] = false;
    deps.markCooldown(course, 120000);
    return { action: 'locked', reason: 'lock_enabled', conflicts: conflicts };
  }

  if (conflicts.length !== 1) {
    deps.log('[冲突] 冲突课程不唯一（共 ' + conflicts.length + ' 门），安全放弃不自动退课', 'warn');
    deps.notify('选课冲突', desc + ' 存在多门冲突课程，无法自动换课', 'conflict');
    state.claim[key] = false;
    deps.markCooldown(course, 120000);
    return { action: 'locked', reason: 'multiple_conflicts', conflicts: conflicts };
  }

  var only = conflicts[0];
  if (!only.droppable) {
    deps.log('[冲突] 唯一冲突课程为必修/不可退，安全放弃，请手动处理', 'warn');
    deps.notify('选课冲突', desc + ' 与不可退课程冲突', 'conflict');
    state.claim[key] = false;
    deps.markCooldown(course, 120000);
    return { action: 'locked', reason: 'not_droppable', conflicts: conflicts };
  }

  var victim = only.course;
  if (!matchesSwapAuthorization(policy, course, victim)) {
    deps.log('[冲突] 冲突课程未在明确换课授权列表中，安全放弃（退课次数=0）', 'warn');
    deps.notify('选课冲突', desc + ' 未授权退选 [' + (victim.kch || victim.kch_id) + '] ' + (victim.kcmc || ''), 'conflict');
    state.claim[key] = false;
    deps.markCooldown(course, 120000);
    return { action: 'locked', reason: 'not_authorized', conflicts: conflicts };
  }

  state.swapAttempted = state.swapAttempted || Object.create(null);
  if (state.swapAttempted[key]) {
    deps.log('[冲突] 本次运行已对该目标尝试过换课退选，禁止再次自动退课', 'warn');
    state.claim[key] = false;
    deps.markCooldown(course, 120000);
    return { action: 'locked', reason: 'already_attempted', conflicts: conflicts };
  }
  state.swapAttempted[key] = true;

  deps.log('[换课] 按明确授权退选唯一冲突课: [' + victim.kch + '] ' + victim.kcmc + '，随后单次重选 ' + desc + '（注意：新课失败不承诺能恢复原课）', 'warn');
  deps.notify('换课退选', '退选 [' + victim.kch + '] ' + victim.kcmc + ' 以尝试 ' + desc, 'conflict');
  var dropOutcome = await dropCourse(deps, victim);
  if (dropOutcome.status !== 'confirmed') {
    state.claim[key] = false;
    deps.markCooldown(course, 300000);
    var detailMsg = '退选 [' + (victim.kch || victim.kch_id) + '] ' + (victim.kcmc || '') +
      ' 未确认成功（' + dropOutcome.status + (dropOutcome.reason ? ': ' + dropOutcome.reason : '') +
      '），已暂停该账号后续选退课，请人工核对（绝不自动恢复原课或继续退选其他课）';
    deps.log('[换课暂停] ' + detailMsg, 'err');
    deps.notify('换课异常暂停', desc + '：' + detailMsg, 'conflict');
    triggerSwapPause(deps, {
      stage: 'drop',
      reason: 'drop_' + dropOutcome.status,
      victim: victim,
      target: course,
      detail: detailMsg,
      dropOutcome: dropOutcome
    });
    return { action: 'paused', reason: 'drop_' + dropOutcome.status, victim: victim, detail: detailMsg, conflicts: conflicts };
  }

  await deps.sleep(500);
  deps.log('[换课] 重试提交目标课: ' + desc, 'info');
  var retryResult = null;
  try {
    if (typeof deps.retrySubmit === 'function') {
      retryResult = await deps.retrySubmit(course, detail);
    } else {
      var res2 = await deps.api.submit(course, detail);
      retryResult = await deps.handleSubmitResult(course, detail, res2);
    }
  } catch (retryErr) {
    if (deps.isHalted && deps.isHalted()) throw retryErr;
    retryResult = {
      status: 'error',
      reason: retryErr && retryErr.message ? retryErr.message : String(retryErr),
      error: retryErr
    };
  }
  if (retryResult && retryResult.status === 'confirmed') {
    deps.log('[换课] 补选目标课已确认成功: ' + desc, 'ok');
    return { action: 'swapped', victim: victim, conflicts: conflicts };
  }
  var rStatus = (retryResult && retryResult.status) ? String(retryResult.status) : 'unconfirmed';
  var rReason = (retryResult && retryResult.reason) ? String(retryResult.reason) : '';
  state.claim[key] = false;
  deps.markCooldown(course, 300000);
  var rDetail = '已退选 [' + (victim.kch || victim.kch_id) + '] ' + (victim.kcmc || '') +
    '，但补选 ' + desc + ' 未确认成功（' + rStatus + (rReason ? ': ' + rReason : '') +
    '），已暂停该账号后续选退课，请人工核对（绝不自动恢复原课或继续退选其他课）';
  deps.log('[换课暂停] ' + rDetail, 'err');
  deps.notify('换课异常暂停', rDetail, 'conflict');
  triggerSwapPause(deps, {
    stage: 'reselect',
    reason: 'reselect_' + rStatus,
    victim: victim,
    target: course,
    detail: rDetail,
    retryResult: retryResult
  });
  return { action: 'paused', reason: 'reselect_' + rStatus, victim: victim, detail: rDetail, conflicts: conflicts };
}

module.exports = {
  isDroppable: isDroppable,
  normalizePolicy: normalizePolicy,
  formatOverlaps: formatOverlaps,
  classifyDropOutcome: classifyDropOutcome,
  fetchChoosed: fetchChoosed,
  dropCourse: dropCourse,
  resolveConflict: resolveConflict
};
