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

// 课程余量变化记录（默认关闭，关闭时零写盘、零开销；开启后仅被动观察现有响应）

const DEFAULT_MAX_SERIES = 50;
const DEFAULT_MAX_POINTS = 200;
const DEFAULT_RETENTION_DAYS = 7;
const DEFAULT_STALE_MS = 10 * 60 * 1000;
const DEFAULT_MAX_FILE_BYTES = 256 * 1024;

function toFiniteNum(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

function extractQuota(course) {
  if (!course || typeof course !== 'object') return { kind: 'missing', value: null };
  for (const field of ['yyl', 'syme', 'kyl']) {
    const n = toFiniteNum(course[field]);
    if (n !== null) return { kind: n === 0 ? 'zero' : 'available', value: n };
  }
  const cap = toFiniteNum(course.jxbrl !== undefined ? course.jxbrl : (course.kzrl !== undefined ? course.kzrl : course.rl));
  const used = toFiniteNum(course.yxzrs);
  if (cap !== null && used !== null) {
    const remain = Math.max(0, cap - used);
    return { kind: remain === 0 ? 'zero' : 'available', value: remain };
  }
  return { kind: 'missing', value: null };
}

function createQuotaTracker(options) {
  const opts = options || {};
  const enabled = Boolean(opts.enabled);
  const fsMod = opts.fs || null;
  const filePath = opts.filePath || '';
  const maxSeries = Math.max(1, Number(opts.maxSeries) || DEFAULT_MAX_SERIES);
  const maxPoints = Math.max(5, Number(opts.maxPoints) || DEFAULT_MAX_POINTS);
  const retentionMs = (Number(opts.retentionDays) || DEFAULT_RETENTION_DAYS) * 86400000;
  const staleMs = Number(opts.staleMs) || DEFAULT_STALE_MS;
  const maxFileBytes = Number(opts.maxFileBytes) || DEFAULT_MAX_FILE_BYTES;
  const nowFn = opts.nowFn || (() => Date.now());

  const series = new Map();
  let lastRoundId = null;
  let seenInRound = new Set();

  function load() {
    if (!enabled || !fsMod || !filePath || typeof fsMod.readFileSync !== 'function') return;
    try {
      const parsed = JSON.parse(fsMod.readFileSync(filePath, 'utf8'));
      const cutoff = nowFn() - retentionMs;
      if (parsed && typeof parsed === 'object') {
        for (const [k, pts] of Object.entries(parsed)) {
          if (!Array.isArray(pts)) continue;
          const valid = pts.filter(p => p && p.t >= cutoff).slice(-maxPoints);
          if (valid.length) series.set(k, valid);
        }
      }
    } catch {}
  }

  function persist() {
    if (!enabled || !fsMod || !filePath || typeof fsMod.writeFileSync !== 'function') return;
    const obj = {};
    for (const [k, pts] of series.entries()) obj[k] = pts;
    let text = JSON.stringify(obj);
    if (text.length > maxFileBytes) {
      // 超大小限制时裁半保留最新点
      for (const [k, pts] of series.entries()) {
        const trimmed = pts.slice(-Math.max(10, Math.floor(pts.length / 2)));
        series.set(k, trimmed);
        obj[k] = trimmed;
      }
      text = JSON.stringify(obj);
    }
    if (typeof fsMod.renameSync === 'function') {
      const tmpPath = filePath + '.tmp-' + process.pid + '-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7);
      try {
        fsMod.writeFileSync(tmpPath, text, 'utf8');
        fsMod.renameSync(tmpPath, filePath);
      } catch {}
      finally {
        try {
          if (typeof fsMod.unlinkSync === 'function' && (!fsMod.existsSync || fsMod.existsSync(tmpPath))) {
            fsMod.unlinkSync(tmpPath);
          }
        } catch {}
      }
    } else {
      try { fsMod.writeFileSync(filePath, text, 'utf8'); } catch {}
    }
  }

  function observe(course, meta) {
    if (!enabled) return false;
    const roundId = meta && meta.roundId !== undefined ? meta.roundId : null;
    if (roundId !== null && roundId !== lastRoundId) {
      lastRoundId = roundId;
      seenInRound = new Set();
    }
    const key = String((course && (course.jxb_id || course.jxbmc || course.jxb || course.kch)) || '').trim().toUpperCase();
    if (!key) return false;
    if (roundId !== null) {
      if (seenInRound.has(key)) return false;
      seenInRound.add(key);
    }

    const q = extractQuota(course);
    const now = nowFn();
    let list = series.get(key);
    if (!list) {
      if (series.size >= maxSeries) {
        const oldestKey = series.keys().next().value;
        series.delete(oldestKey);
      }
      list = [];
      series.set(key, list);
    }
    const prev = list.length ? list[list.length - 1] : null;
    // 仅在余量值或状态类型变化时追加记录
    if (prev && prev.value === q.value && prev.kind === q.kind) return false;
    list.push({
      t: now,
      value: q.value,
      kind: q.kind,
      source: (meta && meta.source) || 'PartDisplay'
    });
    const cutoff = now - retentionMs;
    while (list.length > maxPoints || (list.length && list[0].t < cutoff)) {
      list.shift();
    }
    persist();
    return true;
  }

  function getSeries(key) {
    const k = String(key || '').trim().toUpperCase();
    const list = series.get(k) || [];
    const now = nowFn();
    const last = list.length ? list[list.length - 1] : null;
    return {
      key: k,
      points: list.slice(),
      stale: !last || (now - last.t) > staleMs,
      lastKind: last ? last.kind : 'missing',
      lastValue: last ? last.value : null,
      note: '历史余量记录仅供参考，绝不替代提交前实时核对。'
    };
  }

  function getAll() {
    const out = {};
    for (const k of series.keys()) out[k] = getSeries(k);
    return out;
  }

  if (enabled) load();
  return { enabled, observe, getSeries, getAll, persist };
}

module.exports = {
  extractQuota,
  createQuotaTracker
};
