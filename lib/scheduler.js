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

const MAX_LEAD_MIN = 120;
const MAX_LEAD_SEC = MAX_LEAD_MIN * 60;
const MIN_GAP_SEC = 0.5;
const MAX_GAP_SEC = 60;

function pad2(n) { return String(n).padStart(2, '0'); }

function localTimeZone() {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Local'; }
  catch { return 'Local'; }
}

function isValidTime(at) {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(String(at || ''));
}

function isValidDate(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))) return false;
  const [y, m, d] = String(date).split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
}

function formatLocalDate(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function parseDateAndTime(date, at) {
  if (!isValidDate(date) || !isValidTime(at)) return NaN;
  const [y, m, d] = String(date).split('-').map(Number);
  const [hh, mm] = String(at).split(':').map(Number);
  return new Date(y, m - 1, d, hh, mm, 0, 0).getTime();
}

function validateTimeWindow(earliestSubmitAt, stopAt) {
  const earliest = earliestSubmitAt ? String(earliestSubmitAt).trim() : '';
  const stop = stopAt ? String(stopAt).trim() : '';
  const earliestMs = earliest ? Date.parse(earliest) : NaN;
  const stopMs = stop ? Date.parse(stop) : NaN;
  if (earliest && !Number.isFinite(earliestMs)) {
    return { ok: false, error: '最早允许提交时间格式无效。' };
  }
  if (stop && !Number.isFinite(stopMs)) {
    return { ok: false, error: '最晚停止时刻格式无效。' };
  }
  if (earliest && stop && stopMs <= earliestMs) {
    return { ok: false, error: '最晚停止时刻必须晚于最早允许提交时间。' };
  }
  return { ok: true, earliestSubmitAt: earliest, stopAt: stop };
}

function validateScheduleInput(options, { allowDisableOnly = true } = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const fallbackDisable = () => (allowDisableOnly && opts.enabled === false ? { ok: true, disableOnly: true } : null);
  const at = String(opts.at || '').trim();
  if (opts.enabled && !isValidTime(at)) {
    return { ok: false, error: '请填写 24 小时制开抢时间，例如 09:40。' };
  }
  if (!opts.enabled && at && !isValidTime(at)) {
    return fallbackDisable() || { ok: false, error: '请填写 24 小时制开抢时间，例如 09:40。' };
  }
  if (!opts.enabled && !at && allowDisableOnly && Object.keys(opts).length <= 2) {
    return { ok: true, disableOnly: true };
  }
  if (opts.date !== undefined && opts.date !== '' && !isValidDate(opts.date)) {
    return fallbackDisable() || { ok: false, error: '日期格式无效，请使用 YYYY-MM-DD。' };
  }
  const leadRaw = opts.leadMin !== undefined ? opts.leadMin
    : (opts.leadSec !== undefined ? Number(opts.leadSec) / 60 : 5);
  const leadMin = leadRaw === '' || leadRaw === null ? NaN : Number(leadRaw);
  if (!Number.isFinite(leadMin) || leadMin < 0 || leadMin > MAX_LEAD_MIN) {
    return fallbackDisable() || { ok: false, error: `提前启动分钟数应在 0 到 ${MAX_LEAD_MIN} 之间。` };
  }
  const gapRaw = opts.gapSec !== undefined ? opts.gapSec : 2;
  const gapSec = gapRaw === '' || gapRaw === null ? NaN : Number(gapRaw);
  if (!Number.isFinite(gapSec) || gapSec < MIN_GAP_SEC || gapSec > MAX_GAP_SEC) {
    return fallbackDisable() || { ok: false, error: `启动间隔应在 ${MIN_GAP_SEC} 到 ${MAX_GAP_SEC} 秒之间。` };
  }
  const mode = opts.mode || 'all';
  if (!['all', 'ready', 'selected'].includes(mode)) {
    return fallbackDisable() || { ok: false, error: '启动范围无效。' };
  }
  const profileIds = Array.isArray(opts.profileIds) ? [...new Set(opts.profileIds.map(String).filter(Boolean))] : [];
  if (opts.enabled && mode === 'selected' && profileIds.length === 0) {
    return { ok: false, error: '选择“仅启动指定档案”时，请至少勾选一个账号档案。' };
  }
  if (typeof opts.dryRun !== 'boolean') {
    return fallbackDisable() || { ok: false, error: '请明确选择干跑或实跑。' };
  }
  const winCheck = validateTimeWindow(opts.earliestSubmitAt, opts.stopAt);
  if (!winCheck.ok) {
    return fallbackDisable() || winCheck;
  }
  return {
    ok: true,
    disableOnly: false,
    value: {
      enabled: Boolean(opts.enabled),
      date: opts.date ? String(opts.date).trim() : '',
      at: at || '09:40',
      timeZone: String(opts.timeZone || localTimeZone()),
      leadSec: Math.round(leadMin * 60),
      gapSec: Math.round(gapSec * 1000) / 1000,
      mode,
      dryRun: Boolean(opts.dryRun),
      keepAlive: opts.enabled ? opts.keepAlive === true : false,
      earliestSubmitAt: winCheck.earliestSubmitAt,
      stopAt: winCheck.stopAt,
      profileIds,
      name: opts.name ? String(opts.name).slice(0, 60) : ''
    }
  };
}

function normalizeLeadSec(rawLeadSec, fallbackSec) {
  const n = Number(rawLeadSec);
  if (!Number.isFinite(n)) return fallbackSec;
  if (n < 0) return 0;
  if (n > MAX_LEAD_SEC) return MAX_LEAD_SEC;
  return Math.round(n);
}

function resolveTargetMs(schedule, nowMs) {
  if (schedule.targetAtIso) {
    const parsed = Date.parse(schedule.targetAtIso);
    if (Number.isFinite(parsed)) return parsed;
  }
  if (schedule.date && isValidDate(schedule.date) && isValidTime(schedule.at)) {
    return parseDateAndTime(schedule.date, schedule.at);
  }
  // Legacy schedule without explicit date: resolve next wall-clock occurrence for display compatibility,
  // unless it was explicitly bound to a targetAtIso/date.
  const m = /^(\d{2}):(\d{2})$/.exec(schedule.at || '') || ['', '9', '40'];
  const target = new Date(nowMs);
  target.setHours(Number(m[1]), Number(m[2]), 0, 0);
  if (target.getTime() <= nowMs) target.setDate(target.getDate() + 1);
  return target.getTime();
}

function evaluateScheduleState(schedule, nowMs) {
  const now = Number.isFinite(nowMs) ? nowMs : Date.now();
  const s = schedule || {};
  const isDated = Boolean(s.date || s.targetAtIso);
  const targetMs = isDated ? resolveTargetMs(s, now) : resolveTargetMs(s, now);
  const fireMs = targetMs - (Number(s.leadSec) || 0) * 1000;
  const stopMs = s.stopAt ? Date.parse(s.stopAt) : NaN;
  let missedReason = '';
  if (s.enabled && isDated) {
    if (Number.isFinite(stopMs) && now >= stopMs) {
      missedReason = '已超过最晚停止时刻，未启动';
    } else if (!Number.isFinite(stopMs) && now > targetMs + 60 * 1000) {
      missedReason = '已错过目标时间，未自动顺延';
    }
  }
  const missed = Boolean(missedReason);
  const inLeadWindow = Boolean(s.enabled && !missed && now >= fireMs && now < targetMs);
  const countdownSec = s.enabled && !missed ? Math.max(0, Math.ceil((fireMs - now) / 1000)) : 0;
  return {
    isDated,
    legacy: !isDated,
    targetAtMs: targetMs,
    fireAtMs: Math.max(now, fireMs),
    rawFireAtMs: fireMs,
    missed,
    missedReason,
    inLeadWindow,
    countdownSec
  };
}

function normalizeBatch(raw, nowMs) {
  const s = raw && typeof raw === 'object' ? raw : {};
  const now = Number.isFinite(nowMs) ? nowMs : Date.now();
  const id = String(s.id || '').trim() || ('batch-' + crypto.randomUUID().slice(0, 8));
  const at = isValidTime(s.at) ? String(s.at) : '09:40';
  const date = isValidDate(s.date) ? String(s.date) : '';
  const leadSec = normalizeLeadSec(s.leadSec, 300);
  const gapSec = Math.round(Math.max(MIN_GAP_SEC, Math.min(MAX_GAP_SEC, Number(s.gapSec) || 2)) * 1000) / 1000;
  let targetAtIso = typeof s.targetAtIso === 'string' ? s.targetAtIso : '';
  if (!targetAtIso && date) {
    const ms = parseDateAndTime(date, at);
    if (Number.isFinite(ms)) targetAtIso = new Date(ms).toISOString();
  } else if (!targetAtIso && s.enabled) {
    const ms = resolveTargetMs({ date: '', at, targetAtIso: '' }, now);
    if (Number.isFinite(ms)) targetAtIso = new Date(ms).toISOString();
  }
  return {
    id,
    name: String(s.name || '定时批次').slice(0, 60),
    enabled: Boolean(s.enabled),
    status: String(s.status || (s.enabled ? 'armed' : 'disabled')),
    date,
    at,
    timeZone: String(s.timeZone || localTimeZone()),
    targetAtIso,
    leadSec,
    gapSec,
    mode: ['all', 'ready', 'selected'].includes(s.mode) ? s.mode : 'all',
    profileIds: Array.isArray(s.profileIds) ? [...new Set(s.profileIds.map(String).filter(Boolean))] : [],
    dryRun: s.dryRun === undefined ? true : Boolean(s.dryRun),
    keepAlive: s.keepAlive === true,
    earliestSubmitAt: typeof s.earliestSubmitAt === 'string' ? s.earliestSubmitAt : '',
    stopAt: typeof s.stopAt === 'string' ? s.stopAt : '',
    lastFiredAt: typeof s.lastFiredAt === 'string' ? s.lastFiredAt : '',
    lastResult: typeof s.lastResult === 'string' ? s.lastResult : '',
    updatedAt: typeof s.updatedAt === 'string' ? s.updatedAt : new Date(now).toISOString()
  };
}

function markMissedBatches(batches, nowMs) {
  const now = Number.isFinite(nowMs) ? nowMs : Date.now();
  let changed = false;
  for (const batch of batches) {
    if (!batch.enabled) continue;
    const ev = evaluateScheduleState(batch, now);
    if (ev.missed) {
      batch.enabled = false;
      batch.status = 'missed';
      batch.lastResult = ev.missedReason || '已错过目标时间，未自动顺延';
      batch.updatedAt = new Date(now).toISOString();
      changed = true;
    }
  }
  return changed;
}

function describeScheduleHints() {
  return [
    '电脑休眠或控制台关闭期间，定时任务不会在后台触发。',
    '带有明确日期的定时任务在过期后标为“已错过”，绝不会自动顺延到次日。',
    '未设置最早允许提交时间时，提前启动期间即可发起提交；设置后，此前仅只读轮询，最晚停止时刻之后不再发起写操作。'
  ];
}

module.exports = {
  MAX_LEAD_MIN,
  MAX_LEAD_SEC,
  MIN_GAP_SEC,
  MAX_GAP_SEC,
  localTimeZone,
  isValidTime,
  isValidDate,
  formatLocalDate,
  parseDateAndTime,
  validateTimeWindow,
  validateScheduleInput,
  normalizeLeadSec,
  resolveTargetMs,
  evaluateScheduleState,
  normalizeBatch,
  markMissedBatches,
  describeScheduleHints
};
