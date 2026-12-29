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

const DEFAULT_AUTO_SCHEDULE = { enabled: false, at: '09:40', leadSec: 300, gapSec: 2, mode: 'all', dryRun: true, lastFiredAt: '', lastResult: '' };
const SESSION_INTERVAL = 10 * 60 * 1000;
const MAX_TIMEOUT_MS = 2147483647;

function createScheduleDomain(deps) {
  const {
    isClosing = () => false,
    isSafetyBlocked = () => false,
    fs, path, URL,
    SCHEDULE_FILE, schedulerLib, protection,
    getPlaywright,
    getAutoSchedule, setAutoSchedule,
    batchTimers, sessionChecks,
    running, scheduled, inspectors, openingInspectors,
    writeJson, listProfiles, eligible, hasUsableSession,
    runtimeDir, siteOrigin, entryKey, selectionUrl, sameOrigin,
    accountKey = p => siteOrigin(p) + '\n' + String(p && p.loginUsername || '').trim().toLowerCase(),
    looksLikeLoginPage, looksLikeAuthenticatedPortal, pauseRestricted,
    startBatch,
    autoScheduleFireAt: callAutoScheduleFireAt,
    armAutoSchedule: callArmAutoSchedule,
    armBatchSchedules: callArmBatchSchedules,
    scheduleSessionChecks: callScheduleSessionChecks,
    maintainSessions: callMaintainSessions,
    setTimeout: setTimer = setTimeout,
    clearTimeout: clearTimer = clearTimeout,
    setInterval: setInt = setInterval,
    clearInterval: clearInt = clearInterval,
    console: log = console,
    now = () => Date.now()
  } = deps;

  let autoScheduleTimer = null;
  let autoScheduleEpoch = 0;
  const batchEpochs = new Map();
  let firingAutoSchedule = false;
  const firingBatches = new Set();
  let sessionTimer = null;
  let checkingSessions = false;
  let latestRun = null;
  let statusWriteTimer = null;

  function normalizeAutoSchedule(raw) {
    const s = raw && typeof raw === 'object' ? raw : {};
    const atText = String(s.at || '');
    const at = schedulerLib.isValidTime(atText) ? atText : DEFAULT_AUTO_SCHEDULE.at;
    const dateText = String(s.date || '').trim();
    const date = schedulerLib.isValidDate(dateText) ? dateText : '';
    const leadSec = schedulerLib.normalizeLeadSec(s.leadSec, DEFAULT_AUTO_SCHEDULE.leadSec);
    const gap = Number(s.gapSec);
    const gapSec = Math.round(Math.max(0.5, Math.min(60, Number.isFinite(gap) ? gap : DEFAULT_AUTO_SCHEDULE.gapSec)) * 1000) / 1000;
    const ts = now();
    let targetAtIso = typeof s.targetAtIso === 'string' ? s.targetAtIso : '';
    if (!targetAtIso && date) {
      const ms = schedulerLib.parseDateAndTime(date, at);
      if (Number.isFinite(ms)) targetAtIso = new Date(ms).toISOString();
    } else if (!targetAtIso && s.enabled) {
      const ms = schedulerLib.resolveTargetMs({ date: '', at, targetAtIso: '' }, ts);
      if (Number.isFinite(ms)) targetAtIso = new Date(ms).toISOString();
    }
    const batches = Array.isArray(s.batches) ? s.batches.map(b => schedulerLib.normalizeBatch(b, ts)) : [];
    return {
      enabled: Boolean(s.enabled),
      date,
      at,
      timeZone: String(s.timeZone || schedulerLib.localTimeZone()),
      targetAtIso,
      status: String(s.status || (s.enabled ? 'armed' : 'disabled')),
      leadSec,
      gapSec,
      keepAlive: s.keepAlive === true,
      mode: s.mode === 'ready' ? 'ready' : (s.mode === 'selected' ? 'selected' : 'all'),
      profileIds: Array.isArray(s.profileIds) ? [...new Set(s.profileIds.map(String).filter(Boolean))] : [],
      dryRun: s.dryRun === undefined ? true : Boolean(s.dryRun),
      earliestSubmitAt: typeof s.earliestSubmitAt === 'string' ? s.earliestSubmitAt : '',
      stopAt: typeof s.stopAt === 'string' ? s.stopAt : '',
      batches,
      legacy: !date && !targetAtIso,
      lastFiredAt: typeof s.lastFiredAt === 'string' ? s.lastFiredAt : '',
      lastResult: typeof s.lastResult === 'string' ? s.lastResult : ''
    };
  }

  function saveAutoSchedule() { writeJson(SCHEDULE_FILE, getAutoSchedule()); }

  function nextAutoScheduleTarget(nowVal) {
    return schedulerLib.resolveTargetMs(getAutoSchedule(), nowVal);
  }

  function autoScheduleFireAt(nowVal) {
    const ev = schedulerLib.evaluateScheduleState(getAutoSchedule(), nowVal);
    return ev.fireAtMs;
  }

  function autoScheduleInfo(nowOverride) {
    const cur = getAutoSchedule();
    const ts = Number.isFinite(nowOverride) ? nowOverride : now();
    const ev = schedulerLib.evaluateScheduleState(cur, ts);
    const batches = (cur.batches || []).map(b => ({
      ...b,
      ...schedulerLib.evaluateScheduleState(b, ts)
    }));
    return {
      ...cur,
      now: ts,
      missed: ev.missed,
      legacy: ev.legacy,
      countdownSec: ev.countdownSec,
      hints: schedulerLib.describeScheduleHints(),
      nextFireAt: cur.enabled && !ev.missed ? new Date(ev.fireAtMs).toISOString() : '',
      nextTargetAt: cur.enabled && !ev.missed ? new Date(ev.targetAtMs).toISOString() : '',
      batches
    };
  }

  function disableAutoScheduleOnly() {
    if (isSafetyBlocked()) {
      const err = new Error('定时任务文件或保护状态异常，已禁止直接覆盖 schedule.json；请先人工核实恢复。');
      err.statusCode = 423;
      throw err;
    }
    const next = { ...getAutoSchedule(), enabled: false, status: 'disabled', keepAlive: false };
    writeJson(SCHEDULE_FILE, next);
    latestRun = null;
    if (statusWriteTimer) { clearTimer(statusWriteTimer); statusWriteTimer = null; }
    setAutoSchedule(next);
    callArmAutoSchedule();
    callScheduleSessionChecks();
    return autoScheduleInfo();
  }

  function clearBatchTimer(batchId) {
    batchEpochs.set(batchId, (batchEpochs.get(batchId) || 0) + 1);
    const prev = batchTimers.get(batchId);
    if (prev) { clearTimer(prev); batchTimers.delete(batchId); }
  }

  function clearAllBatchTimers() {
    for (const [bid, timer] of batchTimers.entries()) {
      batchEpochs.set(bid, (batchEpochs.get(bid) || 0) + 1);
      clearTimer(timer);
    }
    batchTimers.clear();
  }

  function canMaintainSession(profile, schedule) {
    const modeOk = schedule && schedule.mode === 'selected'
      ? (Array.isArray(schedule.profileIds) && schedule.profileIds.includes(profile.id) && eligible(profile, false))
      : eligible(profile, schedule && schedule.mode === 'ready');
    return !isClosing() && !isSafetyBlocked() && profile && schedule === getAutoSchedule() && schedule.enabled && schedule.keepAlive &&
      callAutoScheduleFireAt(now()) - now() > 30000 &&
      !running.has(profile.id) && !scheduled.has(profile.id) &&
      !inspectors.has(profile.id) && !openingInspectors.has(profile.id) &&
      profile.sessionOrigin === siteOrigin(profile) &&
      modeOk && hasUsableSession(profile);
  }

  async function maintainSession(profile, schedule) {
    if (!canMaintainSession(profile, schedule)) return;
    const id = profile.id;
    const file = path.join(runtimeDir(profile), 'state.json');
    const original = fs.readFileSync(file, 'utf8');
    const state = JSON.parse(original);
    if (!Array.isArray(state.cookies) || !state.cookies.length) return;
    const last = sessionChecks.get(id);
    if (last && last.entry === entryKey(profile) && now() - last.time < SESSION_INTERVAL) return;
    const expectedAccount = accountKey(profile);
    const stamp = { entry: entryKey(profile), time: now(), status: '检查中' };
    sessionChecks.set(id, stamp);
    let context;
    try {
      context = await getPlaywright().request.newContext({ storageState: state });
      const res = await context.get(selectionUrl(profile), {
        maxRedirects: 0, timeout: 12000, headers: { Accept: 'text/html,application/xhtml+xml' }
      });
      const html = await res.text();
      const redirect = res.headers().location;
      const restriction = protection.classify(res.status(), html);
      if (restriction === 'verification') {
        stamp.status = '需要人工验证';
        return;
      }
      if (restriction && restriction !== 'session') {
        const curProf = listProfiles().find(p => p.id === id);
        if (curProf && accountKey(curProf) === expectedAccount && entryKey(curProf) === stamp.entry && canMaintainSession(curProf, schedule)) {
          pauseRestricted(curProf, restriction);
          stamp.status = '保护暂停';
        } else {
          sessionChecks.delete(id);
        }
        return;
      }
      if (restriction === 'session' || looksLikeLoginPage(html, res.url()) ||
          (redirect && looksLikeLoginPage('', new URL(redirect, profile.base).href))) {
        stamp.status = '登录已失效，到点重新登录';
        return;
      }
      if (!res.ok() || !sameOrigin(res.url(), profile.base) ||
          !(/zzxkyzb|kklxdm|xkkz_id|自主选课|学生选课/i.test(html) || looksLikeAuthenticatedPortal(html))) {
        stamp.status = '暂未确认，保留原会话';
        return;
      }
      const fresh = await context.storageState();
      const current = listProfiles().find(p => p.id === id);
      if (!canMaintainSession(current, schedule) || entryKey(current) !== stamp.entry ||
          runtimeDir(current) !== runtimeDir(profile) || fs.readFileSync(file, 'utf8') !== original) {
        sessionChecks.delete(id);
        return;
      }
      const host = new URL(profile.base).hostname;
      const forSchool = c => c.domain === host || (c.domain.startsWith('.') && (host === c.domain.slice(1) || host.endsWith(c.domain)));
      const cookies = fresh.cookies.filter(forSchool);
      const previous = state.cookies.filter(forSchool);
      if (!cookies.length || previous.some(c => !cookies.some(v => v.name === c.name && v.domain === c.domain && v.path === c.path))) {
        stamp.status = '会话不完整，保留原会话';
        return;
      }
      if (cookies.some(c => !previous.some(v => v.name === c.name && v.domain === c.domain &&
          v.path === c.path && v.value === c.value && v.expires === c.expires))) {
        writeJson(file, { ...state, cookies: [...state.cookies.filter(c => !forSchool(c)), ...cookies] });
      }
      stamp.status = '登录有效';
    } catch {
      stamp.status = '检查失败，保留原会话';
    } finally {
      if (context) await context.dispose().catch(() => {});
    }
  }

  async function maintainSessions() {
    const schedule = getAutoSchedule();
    if (isClosing() || isSafetyBlocked() || checkingSessions || !schedule.enabled || !schedule.keepAlive) return;
    checkingSessions = true;
    try {
      for (const profile of listProfiles()) {
        if (isClosing()) break;
        try { await maintainSession(profile, schedule); }
        catch { log.warn('无法读取定时档案的会话，原数据未修改'); }
      }
    } catch { log.warn('本次定时登录检查未完成'); }
    finally { checkingSessions = false; }
  }

  function scheduleSessionChecks() {
    if (sessionTimer) { clearInt(sessionTimer); sessionTimer = null; }
    const schedule = getAutoSchedule();
    if (!schedule.enabled || !schedule.keepAlive) { sessionChecks.clear(); return; }
    callMaintainSessions();
    sessionTimer = setInt(callMaintainSessions, SESSION_INTERVAL);
  }

  function recordScheduleStatus(run, index, phase) {
    if (run !== latestRun) return;
    const cur = getAutoSchedule();
    run.states[index] = '第' + (index + 1) + '个 · ' + phase;
    cur.lastResult = run.label + '：' + run.states.filter(Boolean).join('；');
    if (!statusWriteTimer) statusWriteTimer = setTimer(() => {
      statusWriteTimer = null;
      try { saveAutoSchedule(); } catch (e) { log.error('保存定时结果失败:', e.message); }
    }, 400);
  }

  async function fireAutoSchedule(nowOverride) {
    if (isClosing() || isSafetyBlocked() || firingAutoSchedule) return;
    if (autoScheduleTimer) { clearTimer(autoScheduleTimer); autoScheduleTimer = null; }
    autoScheduleEpoch++;
    const cur = getAutoSchedule();
    if (!cur || !cur.enabled) return;
    const ts = Number.isFinite(nowOverride) ? nowOverride : now();
    const ev = schedulerLib.evaluateScheduleState(cur, ts);
    if (ev.missed) {
      const missedNext = {
        ...cur,
        enabled: false,
        status: 'missed',
        keepAlive: false,
        lastResult: ev.missedReason || '已错过目标时间，未自动顺延'
      };
      setAutoSchedule(missedNext);
      try { writeJson(SCHEDULE_FILE, missedNext); } catch (e) { log.error('保存错过定时状态失败:', e.message); }
      callScheduleSessionChecks();
      return;
    }
    if (ts < ev.rawFireAtMs) {
      callArmAutoSchedule(ts);
      return;
    }
    firingAutoSchedule = true;
    try {
      const { dryRun, mode, gapSec, profileIds, earliestSubmitAt, stopAt } = cur;
      const runtimeWindow = (earliestSubmitAt || stopAt) ? { earliestSubmitAt: earliestSubmitAt || '', stopAt: stopAt || '' } : null;
      const run = { label: dryRun ? '干跑' : '实跑', states: [] };
      const firedNext = {
        ...cur,
        enabled: false,
        status: 'fired',
        keepAlive: false,
        lastFiredAt: new Date(ts).toISOString(),
        lastResult: run.label + '：正在核对档案'
      };
      try {
        writeJson(SCHEDULE_FILE, firedNext);
      } catch (writeErr) {
        const errMsg = writeErr && writeErr.message ? writeErr.message : String(writeErr);
        setAutoSchedule({
          ...cur,
          enabled: false,
          status: 'failed',
          keepAlive: false,
          lastResult: '定时状态写盘失败，已中止启动：' + errMsg
        });
        callScheduleSessionChecks();
        log.error('定时状态写盘失败，已中止启动:', errMsg);
        return;
      }
      setAutoSchedule(firedNext);
      latestRun = run;
      callScheduleSessionChecks();
      try {
        await startBatch(
          dryRun,
          gapSec,
          mode === 'ready',
          (index, phase) => recordScheduleStatus(run, index, phase),
          { profileIds: mode === 'selected' ? profileIds : undefined, runtimeWindow }
        );
        if (run === latestRun && !run.states.length) getAutoSchedule().lastResult = run.label + '：没有符合范围的档案';
      } catch (error) {
        if (run === latestRun) getAutoSchedule().lastResult = '定时启动失败：' + error.message;
        log.error('定时启动失败:', error.message);
      }
      try { saveAutoSchedule(); } catch (error) { log.error('保存定时状态失败:', error.message); }
    } finally {
      firingAutoSchedule = false;
    }
  }

  async function fireBatchSchedule(batchId, nowOverride) {
    if (isClosing() || isSafetyBlocked() || firingBatches.has(batchId)) return;
    clearBatchTimer(batchId);
    const cur = getAutoSchedule();
    const batches = Array.isArray(cur.batches) ? cur.batches.slice() : [];
    const idx = batches.findIndex(b => b.id === batchId);
    if (idx === -1) return;
    const batch = batches[idx];
    if (!batch.enabled) return;
    const ts = Number.isFinite(nowOverride) ? nowOverride : now();
    const ev = schedulerLib.evaluateScheduleState(batch, ts);
    if (ev.missed) {
      batches[idx] = {
        ...batch,
        enabled: false,
        status: 'missed',
        lastResult: ev.missedReason || '已错过目标时间，未自动顺延',
        updatedAt: new Date(ts).toISOString()
      };
      setAutoSchedule({ ...cur, batches });
      try { saveAutoSchedule(); } catch (e) { log.error('保存错过批次状态失败:', e.message); }
      return;
    }
    if (ts < ev.rawFireAtMs) {
      scheduleBatchTimer(batch, ts);
      return;
    }
    firingBatches.add(batchId);
    try {
      const runtimeWindow = (batch.earliestSubmitAt || batch.stopAt) ? { earliestSubmitAt: batch.earliestSubmitAt || '', stopAt: batch.stopAt || '' } : null;
      batches[idx] = {
        ...batch,
        enabled: false,
        status: 'fired',
        lastFiredAt: new Date(ts).toISOString(),
        lastResult: '正在启动批次',
        updatedAt: new Date(ts).toISOString()
      };
      const nextSchedule = { ...cur, batches };
      try {
        writeJson(SCHEDULE_FILE, nextSchedule);
      } catch (writeErr) {
        const errMsg = writeErr && writeErr.message ? writeErr.message : String(writeErr);
        const failBatches = batches.slice();
        failBatches[idx] = {
          ...batch,
          enabled: false,
          status: 'failed',
          lastResult: '定时状态写盘失败，已中止启动：' + errMsg,
          updatedAt: new Date(ts).toISOString()
        };
        setAutoSchedule({ ...cur, batches: failBatches });
        log.error('批次定时写盘失败，已中止启动:', errMsg);
        return;
      }
      setAutoSchedule(nextSchedule);
      try {
        const skipped = [];
        const r = await startBatch(
          batch.dryRun,
          batch.gapSec,
          batch.mode === 'ready',
          (index, status) => {
            if (status.startsWith('跳过 · ')) skipped.push('第' + (index + 1) + '个 · ' + status);
          },
          { profileIds: batch.mode === 'selected' ? batch.profileIds : undefined, runtimeWindow }
        );
        const latest = getAutoSchedule();
        const list = Array.isArray(latest.batches) ? latest.batches.slice() : [];
        const cidx = list.findIndex(b => b.id === batchId);
        if (cidx !== -1 && list[cidx] === batches[idx]) {
          const summary = '已安排 ' + r.started + ' 个，跳过 ' + ((r.skipped || 0) + (r.notReady || 0)) + ' 个，失败 ' + (r.failed || 0) + ' 个';
          list[cidx] = { ...list[cidx], lastResult: [summary, ...skipped].join('；'), updatedAt: new Date(now()).toISOString() };
          setAutoSchedule({ ...latest, batches: list });
          try { saveAutoSchedule(); } catch {}
        }
      } catch (err) {
        const latest = getAutoSchedule();
        const list = Array.isArray(latest.batches) ? latest.batches.slice() : [];
        const cidx = list.findIndex(b => b.id === batchId);
        if (cidx !== -1 && list[cidx] === batches[idx]) {
          list[cidx] = { ...list[cidx], status: 'failed', lastResult: '批次启动失败：' + (err && err.message || err), updatedAt: new Date(now()).toISOString() };
          setAutoSchedule({ ...latest, batches: list });
          try { saveAutoSchedule(); } catch {}
        }
      }
    } finally {
      firingBatches.delete(batchId);
    }
  }

  function scheduleBatchTimer(batch, ts) {
    clearBatchTimer(batch.id);
    if (!batch || !batch.enabled) return;
    const ev = schedulerLib.evaluateScheduleState(batch, ts);
    if (ev.missed) return;
    const epoch = batchEpochs.get(batch.id) || 0;
    const delay = Math.max(0, ev.rawFireAtMs - ts);
    const step = Math.min(delay, MAX_TIMEOUT_MS);
    const timer = setTimer(() => {
      if ((batchEpochs.get(batch.id) || 0) !== epoch) return;
      batchTimers.delete(batch.id);
      if (delay > MAX_TIMEOUT_MS) {
        const cur = (getAutoSchedule().batches || []).find(b => b.id === batch.id);
        if (cur && cur.enabled) scheduleBatchTimer(cur, now());
        return;
      }
      fireBatchSchedule(batch.id).catch(err => log.error('批次定时异常:', err && err.message || err));
    }, step);
    if (timer && timer.unref) timer.unref();
    batchTimers.set(batch.id, timer);
  }

  function armBatchSchedules(nowOverride) {
    clearAllBatchTimers();
    if (isSafetyBlocked()) return;
    const batches = Array.isArray(getAutoSchedule().batches) ? getAutoSchedule().batches : [];
    if (!batches.length) return;
    const ts = Number.isFinite(nowOverride) ? nowOverride : now();
    if (schedulerLib.markMissedBatches(batches, ts)) {
      try { saveAutoSchedule(); } catch {}
    }
    for (const batch of batches) {
      if (batch.enabled) scheduleBatchTimer(batch, ts);
    }
  }

  function armAutoSchedule(nowOverride) {
    if (autoScheduleTimer) { clearTimer(autoScheduleTimer); autoScheduleTimer = null; }
    autoScheduleEpoch++;
    if (isSafetyBlocked()) { callScheduleSessionChecks(); return; }
    const ts = Number.isFinite(nowOverride) ? nowOverride : now();
    (callArmBatchSchedules || armBatchSchedules)(ts);
    const cur = getAutoSchedule();
    if (!cur.enabled) return;
    const ev = schedulerLib.evaluateScheduleState(cur, ts);
    if (ev.missed) {
      cur.enabled = false;
      cur.status = 'missed';
      cur.keepAlive = false;
      cur.lastResult = ev.missedReason || '已错过目标时间，未自动顺延';
      try { saveAutoSchedule(); } catch {}
      callScheduleSessionChecks();
      return;
    }
    const epoch = autoScheduleEpoch;
    const delay = Math.max(0, ev.fireAtMs - ts);
    const step = Math.min(delay, MAX_TIMEOUT_MS);
    autoScheduleTimer = setTimer(() => {
      if (autoScheduleEpoch !== epoch) return;
      autoScheduleTimer = null;
      if (delay > MAX_TIMEOUT_MS) { callArmAutoSchedule(); return; }
      fireAutoSchedule().catch(error => log.error('定时启动异常: ' + (error && error.message || error)));
    }, step);
  }

  function checkScheduleDrift(nowOverride) {
    if (isClosing() || isSafetyBlocked()) return;
    const ts = Number.isFinite(nowOverride) ? nowOverride : now();
    const cur = getAutoSchedule();
    if (cur.enabled && !firingAutoSchedule) {
      const ev = schedulerLib.evaluateScheduleState(cur, ts);
      if (ev.missed) {
        callArmAutoSchedule(ts);
      } else if (ts >= ev.rawFireAtMs) {
        fireAutoSchedule(ts).catch(error => log.error('定时启动异常: ' + (error && error.message || error)));
      } else if (!autoScheduleTimer) {
        callArmAutoSchedule(ts);
      }
    }
    const batches = Array.isArray(cur.batches) ? cur.batches : [];
    if (batches.some(b => b.enabled)) {
      if (schedulerLib.markMissedBatches(batches, ts)) {
        for (const b of batches) {
          if (!b.enabled) clearBatchTimer(b.id);
        }
        try { saveAutoSchedule(); } catch {}
      }
      for (const batch of batches) {
        if (!batch.enabled || firingBatches.has(batch.id)) continue;
        const bev = schedulerLib.evaluateScheduleState(batch, ts);
        if (!bev.missed && ts >= bev.rawFireAtMs) {
          fireBatchSchedule(batch.id, ts).catch(err => log.error('批次定时异常:', err && err.message || err));
        } else if (!bev.missed && !batchTimers.has(batch.id)) {
          scheduleBatchTimer(batch, ts);
        }
      }
    }
  }

  const scheduleHeartbeat = setInt(() => checkScheduleDrift(), 20000);
  if (scheduleHeartbeat && typeof scheduleHeartbeat.unref === 'function') scheduleHeartbeat.unref();

  function updateAutoSchedule(options) {
    const current = getAutoSchedule();
    // 主定时接口只写主计划。保留批次对象，让正在启动的批次仍能校验身份并写回结果。
    const next = normalizeAutoSchedule({ ...current, ...options, batches: [] });
    next.batches = current.batches || [];
    writeJson(SCHEDULE_FILE, next);
    latestRun = null;
    if (statusWriteTimer) { clearTimer(statusWriteTimer); statusWriteTimer = null; }
    setAutoSchedule(next);
    callArmAutoSchedule();
    callScheduleSessionChecks();
    return autoScheduleInfo();
  }

  function stopTimers() {
    if (scheduleHeartbeat) clearInt(scheduleHeartbeat);
    if (autoScheduleTimer) { clearTimer(autoScheduleTimer); autoScheduleTimer = null; }
    if (sessionTimer) { clearInt(sessionTimer); sessionTimer = null; }
    if (statusWriteTimer) { clearTimer(statusWriteTimer); statusWriteTimer = null; }
    clearAllBatchTimers();
  }

  return {
    DEFAULT_AUTO_SCHEDULE,
    normalizeAutoSchedule,
    saveAutoSchedule,
    nextAutoScheduleTarget,
    autoScheduleFireAt,
    autoScheduleInfo,
    disableAutoScheduleOnly,
    clearAllBatchTimers,
    canMaintainSession,
    maintainSession,
    maintainSessions,
    scheduleSessionChecks,
    recordScheduleStatus,
    fireAutoSchedule,
    fireBatchSchedule,
    scheduleBatchTimer,
    armBatchSchedules,
    armAutoSchedule,
    checkScheduleDrift,
    updateAutoSchedule,
    isBatchFiring: batchId => firingBatches.has(batchId),
    stopTimers
  };
}

module.exports = { createScheduleDomain, DEFAULT_AUTO_SCHEDULE, SESSION_INTERVAL, MAX_TIMEOUT_MS };
