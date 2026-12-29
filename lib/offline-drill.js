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

// 离线模拟选课演练（独立临时目录、虚构账号、回环地址、进程内出站观测、硬禁止切入实跑）

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');
const { once } = require('node:events');
const { engine } = require('./offline-engine');
const match = require('../engine/lib/match');
const conflict = require('../engine/lib/conflict');
const ledgerLib = require('../engine/lib/ledger');
const scheduler = require('./scheduler');
const protection = require('../engine/lib/protection');

function isLoopbackHost(host) {
  let h = String(host || '').trim().toLowerCase();
  if (!h) return false;
  if (h.startsWith('[')) {
    const end = h.indexOf(']');
    h = end > 0 ? h.slice(1, end) : h.slice(1);
  } else if ((h.match(/:/g) || []).length === 1) {
    h = h.split(':')[0];
  }
  return h === '127.0.0.1' || h === 'localhost' || h === '::1';
}

function extractHost(arg) {
  try {
    if (typeof arg === 'string') return new URL(arg).hostname;
    if (arg instanceof URL) return arg.hostname;
    if (arg && typeof arg === 'object') return arg.hostname || arg.host || '127.0.0.1';
  } catch {}
  return '';
}

async function runOfflineDrill() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zf-drill-'));
  const defaultDataPath = path.resolve(__dirname, '..', 'profiles.json');
  const beforeDataMtime = fs.existsSync(defaultDataPath) ? fs.statSync(defaultDataPath).mtimeMs : null;

  const nonLoopbackOutbound = [];
  const origHttpReq = http.request;
  const origHttpsReq = https.request;
  const origHttpGet = http.get;
  const origHttpsGet = https.get;
  const origFetch = global.fetch;

  const intercept = (orig, proto) => function (...args) {
    const host = extractHost(args[0]);
    if (host && !isLoopbackHost(host)) {
      nonLoopbackOutbound.push({ proto, host });
      throw new Error('离线演练已拦截非回环请求: ' + host);
    }
    return orig.apply(this, args);
  };
  http.request = intercept(origHttpReq, 'http');
  https.request = intercept(origHttpsReq, 'https');
  http.get = intercept(origHttpGet, 'http.get');
  https.get = intercept(origHttpsGet, 'https.get');
  if (typeof origFetch === 'function') {
    global.fetch = function (input, init) {
      const host = extractHost(input && input.url ? input.url : input);
      if (host && !isLoopbackHost(host)) {
        nonLoopbackOutbound.push({ proto: 'fetch', host });
        return Promise.reject(new Error('离线演练已拦截非回环 fetch: ' + host));
      }
      return origFetch.call(this, input, init);
    };
  }

  const results = [];
  let server;
  let liveRunAttempted = false;

  try {
    server = http.createServer((req, res) => {
      if (!isLoopbackHost(req.socket.remoteAddress)) {
        res.writeHead(403).end();
        return;
      }
      res.setHeader('Content-Security-Policy', "default-src 'none'; connect-src 'none'");
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/health') return res.end('{"ok":true}');
      res.end('[]');
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = `http://127.0.0.1:${server.address().port}`;

    // 1. 登录失效错误识别（仅验证 401 -> SessionError，不冒充完整浏览器重登）
    {
      const e = engine({ base, dryRun: true, targets: { jxb: '100-01' } });
      e.targetGroups = match.buildTargetGroups({ jxb: '100-01' });
      const rc = { post: async () => ({ status: () => 401, url: () => '/q', text: async () => '', dispose: async () => {} }) };
      let caught = false;
      try { await e.apiPost(rc, '/xsxk/mock', {}); } catch (err) { caught = err instanceof e.SessionError; }
      assert.equal(caught, true);
      results.push({ scenario: 'login_expiry_detection', pass: true, detail: '仅验证 401 识别为 SessionError（不含完整浏览器重登恢复）' });
    }

    // 2. 人工验证提示识别
    {
      const kind = protection.classify(200, { msg: '请拖动滑块完成验证' });
      assert.equal(kind, 'verification');
      results.push({ scenario: 'manual_verification_detection', pass: true, detail: '滑块提示识别为 verification，不触发封禁联动' });
    }

    // 3a. 冲突默认锁定
    {
      let drops = 0;
      const target = { kch: '300', jxb_id: 'T1', jxbmc: '300-01', kcmc: '新课', sksj: '星期一第1-2节{1-16周}' };
      const victim = { kch: '101', jxb_id: 'V1', jxbmc: '101-01', kcmc: '旧课', kklxdm: '10', rwlx: '2', do_jxb_id: 'D1', sksj: '星期一第1-2节{1-16周}' };
      const locked = await conflict.resolveConflict({
        conflictPolicy: { mode: 'lock', allowedSwaps: [] },
        api: { post: async () => [victim], drop: async () => { drops++; return '1'; } },
        templates: { ctx: {} }, state: { claim: {} }, log() {}, notify() {}, markCooldown() {}, sleep: async () => {}
      }, target, target, '时间冲突');
      assert.equal(locked.action, 'locked');
      assert.equal(drops, 0);
      results.push({ scenario: 'conflict_default_lock', pass: true, detail: '默认冲突锁定策略下退课次数=0' });
    }

    // 3b. 授权换课白名单与非白名单对照（纯模拟函数）
    {
      let dropsAuth = 0;
      let dropsDeny = 0;
      const target = { kch: '300', jxb_id: 'T1', jxbmc: '300-01', kcmc: '新课', sksj: '星期一第1-2节{1-16周}' };
      const victim = { kch: '101', jxb_id: 'V1', jxbmc: '101-01', kcmc: '旧课', kklxdm: '10', rwlx: '2', do_jxb_id: 'D1', sksj: '星期一第1-2节{1-16周}' };
      const allowed = await conflict.resolveConflict({
        conflictPolicy: { mode: 'swap', allowedSwaps: [{ source: '101-01', target: '300-01' }] },
        api: {
          post: async () => [victim],
          drop: async () => { dropsAuth++; return '1'; },
          submit: async () => ({ flag: '1' })
        },
        handleSubmitResult: async () => ({ status: 'confirmed' }),
        templates: { ctx: {} }, state: { claim: {} }, log() {}, notify() {}, markCooldown() {}, sleep: async () => {}
      }, target, target, '时间冲突');
      const denied = await conflict.resolveConflict({
        conflictPolicy: { mode: 'swap', allowedSwaps: [{ source: '999-01', target: '300-01' }] },
        api: { post: async () => [victim], drop: async () => { dropsDeny++; return '1'; } },
        templates: { ctx: {} }, state: { claim: {} }, log() {}, notify() {}, markCooldown() {}, sleep: async () => {}
      }, target, target, '时间冲突');
      assert.equal(allowed.action, 'swapped');
      assert.equal(dropsAuth, 1);
      assert.equal(denied.action, 'locked');
      assert.equal(dropsDeny, 0);
      results.push({ scenario: 'conflict_authorized_swap', pass: true, detail: '白名单命中完成单次退选(=1)并补选确认；未授权对象仍锁定(=0)' });
    }

    // 4. 限流提示识别
    {
      assert.equal(protection.classify(429, ''), 'limited');
      assert.equal(protection.classify(200, { msg: '请求过于频繁' }), 'limited');
      results.push({ scenario: 'rate_limit_protection', pass: true, detail: 'HTTP 429 与频繁提示识别为 limited' });
    }

    // 5. 提交超时对账（禁止重复提交）
    {
      const ledgerFile = path.join(tmpDir, 'drill-ledger.jsonl');
      const l1 = ledgerLib.createLedger({ fs, filePath: ledgerFile, requirePersistent: true });
      const e = engine({ base, targets: { jxb: '100-01' } });
      e.targetGroups = match.buildTargetGroups({ jxb: '100-01' });
      e.ledger = l1;
      e.accountHash = 'drill-acc';
      e.templates = { ctx: { xkxnm: '2026', xkxqm: '3' }, query: { kklxdm: '10' } };
      e.state.kklxdm = '10';
      const c = { kch: '100', kch_id: '100', jxb_id: 'A1', jxbmc: '100-01', kcmc: '演练课', xf: '1' };
      let submits = 0;
      e.apiPost = async (rc, url, p, decode) => url.includes('ChoosedDisplay') ? [] : decode(JSON.stringify([c]));
      e.fetchJxb = async () => ({ do_jxb_id: 'D1' });
      e.submitSelect = async () => { submits++; return { flag: '', msg: '提交请求超时' }; };
      await e.scanOnce({});
      e.state.cooldown = {};
      await e.scanOnce({});
      assert.equal(submits, 1);
      results.push({ scenario: 'timeout_reconcile', pass: true, detail: '模拟提交超时后仅调用 1 次，保持待确认状态' });

      // 6. 重启对账恢复
      const l2 = ledgerLib.createLedger({ fs, filePath: ledgerFile });
      const recon = l2.reconcile({ accountHash: 'drill-acc', termKey: '2026-3-10' });
      assert.equal(recon.pendingSelects.length, 1);
      results.push({ scenario: 'restart_reconcile', pass: true, detail: '新台账实例成功从持久文件恢复 1 条未决记录' });
    }

    // 7. 主备切换与达成判定
    {
      const p1 = { kch: '100', kch_id: '100', jxb_id: 'A1', jxbmc: '100-01', kcmc: '主选', xf: '1' };
      const p2 = { kch: '200', kch_id: '200', jxb_id: 'B1', jxbmc: '200-01', kcmc: '备选', xf: '1' };
      const e = engine({ base, targets: { jxb: '100-01', jxb2: '200-01', dualMode: 'backup' } });
      e.targetGroups = match.buildTargetGroups({ jxb: '100-01', jxb2: '200-01', dualMode: 'backup' });
      const subs = [];
      let choosed = [];
      e.apiPost = async (rc, url, p, decode) => url.includes('ChoosedDisplay') ? choosed : decode(JSON.stringify([p1, p2]));
      e.fetchJxb = async (rc, c) => c.jxb_id === 'A1' ? Promise.reject(new e.NoClassError('已满')) : { do_jxb_id: 'D2' };
      e.submitSelect = async (rc, c) => { subs.push(c.jxbmc); choosed = [c]; return { flag: '1' }; };
      await e.scanOnce({});
      assert.deepEqual(subs, ['200-01']);
      assert.equal(e.goalSatisfied(), true);
      results.push({ scenario: 'backup_switch_and_complete', pass: true, detail: '主选明确失败转备选并核实完成' });
    }

    // 8. 定时过期不顺延
    {
      const batches = [scheduler.normalizeBatch({ id: 'd1', enabled: true, date: '2026-12-25', at: '09:00', leadSec: 300 })];
      const changed = scheduler.markMissedBatches(batches, scheduler.parseDateAndTime('2026-12-25', '09:30'));
      assert.equal(changed, true);
      assert.equal(batches[0].status, 'missed');
      results.push({ scenario: 'schedule_missed_no_rollover', pass: true, detail: '过期定时标记 missed 不顺延' });
    }

    // 9. 模拟服务关闭后请求失败中止，未转向任何外部地址
    server.close();
    server.closeAllConnections();
    server = null;
    let fallbackHappened = false;
    try {
      await fetch(base + '/health', { signal: AbortSignal.timeout(500) });
      fallbackHappened = true;
    } catch {
      fallbackHappened = false;
    }
    assert.equal(fallbackHappened, false);
    assert.equal(nonLoopbackOutbound.length, 0);
    results.push({ scenario: 'service_down_no_fallback', pass: true, detail: '回环模拟服务关闭后请求中止，进程内观测到非回环出站=0' });

    const afterDataMtime = fs.existsSync(defaultDataPath) ? fs.statSync(defaultDataPath).mtimeMs : null;
    const realProfilesTouched = (beforeDataMtime !== afterDataMtime) || path.resolve(tmpDir) === path.dirname(defaultDataPath);

    return {
      mode: '离线模拟',
      liveRunAllowed: liveRunAttempted,
      externalRequests: nonLoopbackOutbound.length,
      nonLoopbackOutbound,
      realProfilesTouched,
      verificationScope: 'Node 进程内 http/https/fetch 钩子观测 + 127.0.0.1 随机端口模拟服务（不替代操作系统抓包，不代表真实教务系统兼容）',
      passed: results.filter(r => r.pass).length,
      total: results.length,
      results
    };
  } finally {
    http.request = origHttpReq;
    https.request = origHttpsReq;
    http.get = origHttpGet;
    https.get = origHttpsGet;
    if (typeof origFetch === 'function') global.fetch = origFetch;
    if (server) { server.close(); server.closeAllConnections(); }
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
}

module.exports = { runOfflineDrill };
