'use strict';

const DEFAULT_LEDGER_FILE = 'submit-ledger.jsonl';
const MAX_LEDGER_BYTES = 128 * 1024;
const KEEP_SETTLED_ON_COMPACT = 100;
const VALID_OPS = new Set(['select', 'drop']);
const VALID_STATUSES = new Set(['prepared', 'unknown', 'confirmed', 'failed', 'aborted']);
const ALLOWED_KEYS = [
  'v', 'id', 'ts', 'profileId', 'accountHash', 'termKey', 'batchKey',
  'jxbKey', 'kch', 'jxb_id', 'jxbmc', 'role', 'op', 'status', 'reason',
  'reviewedBy', 'reviewedAt'
];

function shortHash(text) {
  const s = String(text || '');
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c ^ (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return ((h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0'));
}

function computeLegacyAccountHash(base, username, originOverride) {
  const cleanBase = String(base || '').trim().replace(/\/+$/, '');
  const user = String(username || '').trim().toLowerCase();
  if (!cleanBase || !user) return '';
  let parsedOrigin = '';
  try { parsedOrigin = new URL(cleanBase).origin; } catch { parsedOrigin = ''; }
  if (!parsedOrigin) return '';
  if (originOverride !== undefined && originOverride !== null && String(originOverride).trim() !== '') {
    let expected = '';
    try { expected = new URL(String(originOverride).trim()).origin; } catch { expected = ''; }
    if (!expected || expected !== parsedOrigin) return '';
  }
  if (cleanBase === parsedOrigin) return '';
  return shortHash(cleanBase + '|' + user);
}

function sanitizeReason(reason) {
  if (!reason) return '';
  const s = String(reason);
  if (s.length <= 160 && s.indexOf('cookie') === -1 && s.indexOf('Cookie') === -1 &&
      s.indexOf('password') === -1 && s.indexOf('Password') === -1 && s.indexOf('JSESSIONID') === -1) {
    return s;
  }
  return s
    .replace(/cookie\s*[:=]\s*[^\s;]+/gi, 'cookie=[redacted]')
    .replace(/password\s*[:=]\s*[^\s;&]+/gi, 'password=[redacted]')
    .replace(/JSESSIONID=[^\s;]+/gi, 'JSESSIONID=[redacted]')
    .slice(0, 160);
}

function sanitizeRecord(raw) {
  const out = {};
  for (const key of ALLOWED_KEYS) {
    if (raw[key] !== undefined && raw[key] !== null) {
      out[key] = raw[key];
    }
  }
  out.v = 1;
  out.op = VALID_OPS.has(out.op) ? out.op : 'select';
  out.status = VALID_STATUSES.has(out.status) ? out.status : 'unknown';
  out.reason = sanitizeReason(out.reason);
  return out;
}

function parseLedgerLinesDetailed(text) {
  const records = [];
  const corruptedLines = [];
  if (!text) return { records, corruptedLines, validCount: 0, corruptedCount: 0 };
  const lines = String(text).split(/\r?\n/);
  for (let idx = 0; idx < lines.length; idx++) {
    const trimmed = lines[idx].trim();
    if (!trimmed) continue;
    const lineNumber = idx + 1;
    let obj;
    try {
      obj = JSON.parse(trimmed);
    } catch {
      corruptedLines.push({ lineNumber, reason: 'JSON 解析失败', snippet: trimmed.slice(0, 80) });
      continue;
    }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
      corruptedLines.push({ lineNumber, reason: '记录不是 JSON 对象', snippet: trimmed.slice(0, 80) });
      continue;
    }
    if (typeof obj.id !== 'string' || !obj.id.trim() || typeof obj.jxbKey !== 'string' || !obj.jxbKey.trim()) {
      corruptedLines.push({ lineNumber, reason: '缺少必填字段 id 或 jxbKey', snippet: trimmed.slice(0, 80) });
      continue;
    }
    if (!VALID_OPS.has(obj.op) || !VALID_STATUSES.has(obj.status)) {
      corruptedLines.push({ lineNumber, reason: '字段 op 或 status 非法', snippet: trimmed.slice(0, 80) });
      continue;
    }
    if (obj.ts !== undefined && typeof obj.ts !== 'string') {
      corruptedLines.push({ lineNumber, reason: '字段 ts 类型异常', snippet: trimmed.slice(0, 80) });
      continue;
    }
    if (obj.accountHash !== undefined && obj.accountHash !== null && typeof obj.accountHash !== 'string') {
      corruptedLines.push({ lineNumber, reason: '字段 accountHash 类型异常', snippet: trimmed.slice(0, 80) });
      continue;
    }
    records.push(sanitizeRecord(obj));
  }
  return { records, corruptedLines, validCount: records.length, corruptedCount: corruptedLines.length };
}

function parseLedgerLines(text) {
  return parseLedgerLinesDetailed(text).records;
}

function latestByAttempt(records) {
  const map = new Map();
  for (const rec of records) {
    // Map.set 更新已有键不会改变迭代顺序。同毫秒的最后一行必须排在最后。
    map.delete(rec.id);
    map.set(rec.id, rec);
  }
  return map;
}

// 未传过滤器才是全量读取。空账号不能认领另一个具名账号的记录。
function matchesAccount(rec, filter) {
  return !filter || filter.accountHash === undefined || !rec.accountHash || rec.accountHash === filter.accountHash ||
    Boolean(filter.accountHash && filter.legacyAccountHash === rec.accountHash);
}

function latestByTarget(records, filter) {
  const byId = latestByAttempt(records);
  const byTarget = new Map();
  for (const rec of byId.values()) {
    if (!matchesAccount(rec, filter)) continue;
    if (filter && filter.termKey && rec.termKey && rec.termKey !== filter.termKey) continue;
    if (filter && filter.op && rec.op !== filter.op) continue;
    const key = [rec.accountHash || '', rec.termKey || '', rec.op, rec.jxbKey].join('|');
    const prev = byTarget.get(key);
    if (!prev || String(rec.ts || '') >= String(prev.ts || '')) {
      byTarget.set(key, rec);
    }
  }
  return byTarget;
}

function buildReconciliation(records, filter) {
  const byId = latestByAttempt(records);
  const pendingSelects = [];
  const pendingDrops = [];
  const abortedPrepared = [];
  const latest = new Map();
  for (const rec of byId.values()) {
    if (!matchesAccount(rec, filter)) continue;
    if (filter && filter.termKey && rec.termKey && rec.termKey !== filter.termKey) continue;
    const key = [rec.accountHash || '', rec.termKey || '', rec.op, rec.jxbKey].join('|');
    const prev = latest.get(key);
    if (!prev || String(rec.ts || '') >= String(prev.ts || '')) {
      latest.set(key, rec);
    }
  }
  for (const rec of latest.values()) {
    if (rec.status === 'unknown') {
      if (rec.op === 'drop') pendingDrops.push(rec);
      else pendingSelects.push(rec);
    } else if (rec.status === 'prepared') {
      abortedPrepared.push(rec);
    }
  }
  return { pendingSelects, pendingDrops, abortedPrepared };
}

function compactRecords(records) {
  const byId = latestByAttempt(records);
  const latestTarget = latestByTarget(records);
  const orderMap = new Map();
  let seqIdx = 0;
  for (const id of byId.keys()) orderMap.set(id, seqIdx++);
  const keepIds = new Set();
  const unresolved = [];
  const settled = [];
  const unresolvedTargets = new Set();
  for (const rec of byId.values()) {
    const tKey = [rec.accountHash || '', rec.termKey || '', rec.op, rec.jxbKey].join('|');
    if (rec.status === 'unknown' || rec.status === 'prepared') {
      unresolved.push(rec);
      unresolvedTargets.add(tKey);
    } else {
      settled.push(rec);
    }
  }
  // If an older unknown/prepared attempt exists for a target, retain its winning settled record too
  // so compaction can never resurrect the superseded attempt as the target's latest state.
  for (const tKey of unresolvedTargets) {
    const win = latestTarget.get(tKey);
    if (win) keepIds.add(win.id);
  }
  settled.sort((a, b) => String(a.ts || '').localeCompare(String(b.ts || '')) || ((orderMap.get(a.id) || 0) - (orderMap.get(b.id) || 0)));
  for (const rec of settled.slice(-KEEP_SETTLED_ON_COMPACT)) keepIds.add(rec.id);
  const keptSettled = settled.filter(rec => keepIds.has(rec.id));
  return unresolved.concat(keptSettled).sort((a, b) =>
    String(a.ts || '').localeCompare(String(b.ts || '')) || ((orderMap.get(a.id) || 0) - (orderMap.get(b.id) || 0))
  );
}

function createLedger(options) {
  const opts = options || {};
  const fsMod = opts.fs;
  const filePath = opts.filePath || '';
  const requirePersistent = !!opts.requirePersistent;
  const canPersist = Boolean(
    filePath && fsMod && typeof fsMod.appendFileSync === 'function'
  );
  if (requirePersistent && !canPersist) {
    throw new Error('提交台账不可持久化，已拒绝写操作');
  }
  const memory = [];
  let seq = 0;
  let diskInitialized = false;
  let needsSeparator = false;
  let hasAnyUnknown = false;
  let approxFileSize = -1;
  let nextCompactBytes = MAX_LEDGER_BYTES;
  let detectedCorrupted = false;
  const unknownIndex = new Map();
  const latestTsByTarget = new Map();
  const dirtyTargets = new Set();
  const compactThreshold = Math.floor(MAX_LEDGER_BYTES * 0.9);
  function lineByteLength(line) {
    return typeof Buffer !== 'undefined' && typeof Buffer.byteLength === 'function'
      ? Buffer.byteLength(line, 'utf8')
      : line.length * 3;
  }

  function resyncTargetFromSource(k, incomingRec) {
    let src;
    if (canPersist) {
      try {
        src = readAll();
      } catch {
        // 读盘瞬态失败时 fail-closed：绝不回退到不完整的 memory 清空已知未决记录。
        dirtyTargets.add(k);
        if (incomingRec && incomingRec.status === 'unknown') {
          const cur = unknownIndex.get(k);
          const recTs = String(incomingRec.ts || '');
          if (!cur || recTs >= String(cur.ts || '')) unknownIndex.set(k, incomingRec);
        }
        if (incomingRec) {
          const recTs = String(incomingRec.ts || '');
          const prevTs = latestTsByTarget.has(k) ? latestTsByTarget.get(k) : '';
          if (!prevTs || recTs >= prevTs) latestTsByTarget.set(k, recTs);
        }
        return false;
      }
    } else {
      src = memory;
    }
    const byTarget = latestByTarget(src);
    const latest = byTarget.get(k);
    dirtyTargets.delete(k);
    if (latest) {
      latestTsByTarget.set(k, String(latest.ts || ''));
      if (latest.status === 'unknown') unknownIndex.set(k, latest);
      else unknownIndex.delete(k);
    } else {
      latestTsByTarget.delete(k);
      unknownIndex.delete(k);
    }
    return true;
  }

  function flushDirtyTargets() {
    if (!dirtyTargets.size || !canPersist) return;
    let all;
    try {
      all = readAll();
    } catch {
      return;
    }
    const byTarget = latestByTarget(all);
    for (const k of Array.from(dirtyTargets)) {
      dirtyTargets.delete(k);
      const latest = byTarget.get(k);
      if (latest) {
        latestTsByTarget.set(k, String(latest.ts || ''));
        if (latest.status === 'unknown') unknownIndex.set(k, latest);
        else unknownIndex.delete(k);
      } else {
        latestTsByTarget.delete(k);
        unknownIndex.delete(k);
      }
    }
    hasAnyUnknown = unknownIndex.size > 0;
  }

  function syncUnknownIndex(rec) {
    const k = [rec.accountHash || '', rec.termKey || '', rec.op, rec.jxbKey].join('|');
    const recTs = String(rec.ts || '');
    const prevTs = latestTsByTarget.has(k) ? latestTsByTarget.get(k) : null;
    if (prevTs !== null && recTs < prevTs) {
      resyncTargetFromSource(k, rec);
      hasAnyUnknown = unknownIndex.size > 0;
      return;
    }
    if (rec.status === 'unknown') {
      const cur = unknownIndex.get(k);
      if (!cur || recTs >= String(cur.ts || '')) {
        unknownIndex.set(k, rec);
      }
      latestTsByTarget.set(k, recTs);
    } else {
      const cur = unknownIndex.get(k);
      if (cur && cur.id === rec.id) {
        resyncTargetFromSource(k, rec);
      } else if (cur && recTs >= String(cur.ts || '')) {
        unknownIndex.delete(k);
        latestTsByTarget.set(k, recTs);
      } else if (prevTs === null || recTs >= prevTs) {
        latestTsByTarget.set(k, recTs);
      }
    }
    hasAnyUnknown = unknownIndex.size > 0;
  }

  function ensureDiskLoaded() {
    if (diskInitialized || !canPersist) return;
    const all = readAll();
    diskInitialized = true;
    dirtyTargets.clear();
    const byTarget = latestByTarget(all);
    for (const [k, rec] of byTarget.entries()) {
      latestTsByTarget.set(k, String(rec.ts || ''));
      if (rec.status === 'unknown') unknownIndex.set(k, rec);
    }
    hasAnyUnknown = unknownIndex.size > 0;
  }

  function inspect(filter) {
    if (!canPersist) {
      const recs = memory.slice();
      return {
        ok: true,
        status: recs.length ? 'ok' : 'empty',
        records: recs,
        corruptedLines: [],
        pending: buildReconciliation(recs, filter),
        error: '',
        filePath: ''
      };
    }
    try {
      if (typeof fsMod.existsSync === 'function' && !fsMod.existsSync(filePath)) {
        return {
          ok: true,
          status: 'missing',
          records: [],
          corruptedLines: [],
          pending: { pendingSelects: [], pendingDrops: [], abortedPrepared: [] },
          error: '',
          filePath
        };
      }
      const raw = fsMod.readFileSync(filePath, 'utf8');
      needsSeparator = raw.length > 0 && !raw.endsWith('\n');
      if (!raw.trim()) {
        return {
          ok: true,
          status: 'empty',
          records: [],
          corruptedLines: [],
          pending: { pendingSelects: [], pendingDrops: [], abortedPrepared: [] },
          error: '',
          filePath
        };
      }
      const detailed = parseLedgerLinesDetailed(raw);
      const pending = buildReconciliation(detailed.records, filter);
      if (detailed.corruptedCount > 0) {
        detectedCorrupted = true;
        return {
          ok: false,
          status: 'corrupted',
          records: detailed.records,
          corruptedLines: detailed.corruptedLines,
          validCount: detailed.validCount,
          corruptedCount: detailed.corruptedCount,
          pending,
          error: `提交台账发现 ${detailed.corruptedCount} 行损坏或格式异常，已保留原文件未覆盖。`,
          filePath
        };
      }
      return {
        ok: true,
        status: 'ok',
        records: detailed.records,
        corruptedLines: [],
        validCount: detailed.validCount,
        corruptedCount: 0,
        pending,
        error: '',
        filePath
      };
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        return {
          ok: true,
          status: 'missing',
          records: [],
          corruptedLines: [],
          pending: { pendingSelects: [], pendingDrops: [], abortedPrepared: [] },
          error: '',
          filePath
        };
      }
      return {
        ok: false,
        status: 'io_error',
        records: [],
        corruptedLines: [],
        pending: { pendingSelects: [], pendingDrops: [], abortedPrepared: [] },
        error: '提交台账读取失败：' + (err && err.message || err),
        filePath
      };
    }
  }

  function readAll() {
    if (!canPersist) return memory.slice();
    try {
      if (typeof fsMod.existsSync === 'function' && !fsMod.existsSync(filePath)) {
        return memory.slice();
      }
      const raw = fsMod.readFileSync(filePath, 'utf8');
      // 利用已有读取检查 JSONL 尾部，正常追加不再读盘。
      needsSeparator = raw.length > 0 && !raw.endsWith('\n');
      const detailed = parseLedgerLinesDetailed(raw);
      if (detailed.corruptedCount > 0) detectedCorrupted = true;
      return detailed.records;
    } catch (err) {
      if (err && err.code === 'ENOENT') return memory.slice();
      throw err;
    }
  }

  function append(rawRecord) {
    const rec = sanitizeRecord(rawRecord);
    if (!rec.id) {
      seq += 1;
      rec.id = `${Date.now().toString(36)}-${seq.toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    }
    if (!rec.ts) rec.ts = new Date().toISOString();
    if (canPersist) {
      // Load existing on-disk unknown entries before any append/reconcile marks diskInitialized = true.
      if (!diskInitialized) ensureDiskLoaded();
      // Throw on persistence failure so callers never send an unrecorded write request.
      if (typeof fsMod.statSync === 'function' && typeof fsMod.writeFileSync === 'function') {
        let size = approxFileSize;
        if (size < 0 || size >= compactThreshold) {
          size = 0;
          try {
            if (!fsMod.existsSync || fsMod.existsSync(filePath)) {
              size = fsMod.statSync(filePath).size;
            }
          } catch {
            size = 0;
          }
          approxFileSize = size;
        }
        if (!detectedCorrupted && size > nextCompactBytes) {
          const loaded = readAll();
          if (!detectedCorrupted) {
          const compacted = compactRecords(loaded.concat(rec));
          const text = compacted.map(item => JSON.stringify(item)).join('\n') + '\n';
          const tmpPath = filePath + '.tmp-' + process.pid + '-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7);
          let compactedOk = false;
          try {
            fsMod.writeFileSync(tmpPath, text, 'utf8');
            if (typeof fsMod.renameSync === 'function') {
              let lastErr = null;
              for (let attempt = 0; attempt < 3; attempt++) {
                try {
                  fsMod.renameSync(tmpPath, filePath);
                  compactedOk = true;
                  lastErr = null;
                  break;
                } catch (renameErr) {
                  lastErr = renameErr;
                  const code = renameErr && renameErr.code;
                  if (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES') break;
                  if (attempt < 2 && typeof Atomics !== 'undefined' && typeof SharedArrayBuffer !== 'undefined') {
                    try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15 * (attempt + 1)); } catch {}
                  }
                }
              }
              void lastErr;
            }
          } finally {
            try {
              if (typeof fsMod.unlinkSync === 'function' && (!fsMod.existsSync || fsMod.existsSync(tmpPath))) {
                fsMod.unlinkSync(tmpPath);
              }
            } catch {}
          }
          if (compactedOk) {
            needsSeparator = false;
            approxFileSize = lineByteLength(text);
            nextCompactBytes = Math.max(MAX_LEDGER_BYTES, approxFileSize + 64 * 1024);
            memory.length = 0;
            unknownIndex.clear();
            latestTsByTarget.clear();
            dirtyTargets.clear();
            for (const item of compacted) memory.push(item);
            const latestByT = latestByTarget(compacted);
            for (const [k, latestRec] of latestByT.entries()) {
              latestTsByTarget.set(k, String(latestRec.ts || ''));
              if (latestRec.status === 'unknown') unknownIndex.set(k, latestRec);
            }
            hasAnyUnknown = unknownIndex.size > 0;
            diskInitialized = true;
            return rec;
          }
          // Avoid repeating full rewrite + sync waits on every append when rename is blocked.
          nextCompactBytes = size + 64 * 1024;
          }
        }
      }
      const line = (needsSeparator ? '\n' : '') + JSON.stringify(rec) + '\n';
      // 追加抛错时也可能已经写入半行，下一次重试须与残行隔开。
      needsSeparator = true;
      fsMod.appendFileSync(filePath, line, 'utf8');
      needsSeparator = false;
      if (approxFileSize >= 0) approxFileSize += lineByteLength(line);
      diskInitialized = true;
    }
    memory.push(rec);
    syncUnknownIndex(rec);
    return rec;
  }

  function transition(prev, status, reason, extra) {
    return append(Object.assign({}, prev, extra || {}, {
      status,
      reason: reason !== undefined ? reason : prev.reason,
      ts: new Date().toISOString()
    }));
  }

  function reconcile(filter) {
    const info = inspect(filter);
    if (info.status === 'io_error') {
      throw new Error(info.error || '提交台账读取失败');
    }
    const result = info.pending;
    result.integrity = info.status;
    result.corrupted = info.status === 'corrupted';
    result.corruptedLines = info.corruptedLines;
    // 损坏时禁止自动写入/覆盖，保留原始证据待人工核实。
    if (!result.corrupted) {
      for (const item of result.abortedPrepared) {
        transition(item, 'aborted', item.reason || '发出前中断，未提交');
      }
    }
    return result;
  }

  function isTargetUnknown(jxbKey, filter, op) {
    ensureDiskLoaded();
    if (dirtyTargets.size) flushDirtyTargets();
    if (!hasAnyUnknown) return null;
    for (const rec of unknownIndex.values()) {
      if (rec.jxbKey !== jxbKey) continue;
      if (op && rec.op !== op) continue;
      if (!matchesAccount(rec, filter)) continue;
      if (filter && filter.termKey && rec.termKey && rec.termKey !== filter.termKey) continue;
      return rec;
    }
    return null;
  }

  function getUnknownSelects(filter) {
    ensureDiskLoaded();
    if (dirtyTargets.size) flushDirtyTargets();
    if (!hasAnyUnknown) return [];
    const list = [];
    for (const rec of unknownIndex.values()) {
      if (rec.op !== 'select') continue;
      if (!matchesAccount(rec, filter)) continue;
      if (filter && filter.termKey && rec.termKey && rec.termKey !== filter.termKey) continue;
      list.push(rec);
    }
    return list;
  }

  function getHistory(filter) {
    return readAll().filter(rec => {
      if (!matchesAccount(rec, filter)) return false;
      if (filter && filter.termKey && rec.termKey && rec.termKey !== filter.termKey) return false;
      return true;
    });
  }

  function resolveManually(id, resolution, reviewerNote, filter) {
    if (!['confirmed', 'failed', 'aborted'].includes(resolution)) {
      throw new Error('无效的复核结果');
    }
    const info = inspect(filter);
    if (info.status === 'io_error') throw new Error(info.error || '提交台账读取失败');
    if (info.status === 'corrupted') {
      throw new Error('提交台账存在损坏行，已禁止直接写入；请先备份原件并恢复可读记录后再人工复核。');
    }
    const records = info.records;
    const byId = latestByAttempt(records);
    const existing = byId.get(id);
    if (!existing) throw new Error('找不到对应的提交记录');
    if (!matchesAccount(existing, filter)) {
      throw new Error('提交记录不属于当前账号');
    }
    if (existing.status !== 'unknown') throw new Error('提交状态已变化，请刷新后再复核');
    return transition(existing, resolution, sanitizeReason(reviewerNote || ('人工复核为 ' + resolution)), {
      reviewedBy: 'manual',
      reviewedAt: new Date().toISOString()
    });
  }

  return {
    persistent: canPersist,
    shortHash,
    inspect,
    readAll,
    append,
    transition,
    reconcile,
    isTargetUnknown,
    getUnknownSelects,
    getHistory,
    resolveManually
  };
}

module.exports = {
  DEFAULT_LEDGER_FILE,
  MAX_LEDGER_BYTES,
  shortHash,
  computeLegacyAccountHash,
  parseLedgerLines,
  parseLedgerLinesDetailed,
  buildReconciliation,
  compactRecords,
  latestByAttempt,
  latestByTarget,
  createLedger
};
