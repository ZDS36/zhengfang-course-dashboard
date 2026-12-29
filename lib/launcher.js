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

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const net = require('node:net');
const http = require('node:http');
const { spawn } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');

function normPathForId(p) {
  const resolved = path.resolve(String(p || ''));
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function computeCopyFingerprints(rootDir = ROOT, env = process.env) {
  const dataPath = env.DASHBOARD_DATA ? path.resolve(env.DASHBOARD_DATA) : path.join(rootDir, 'profiles.json');
  const profilesDir = env.DASHBOARD_PROFILES ? path.resolve(env.DASHBOARD_PROFILES) : path.join(rootDir, 'profiles');
  const fingerprint = crypto.createHash('sha256')
    .update([normPathForId(rootDir), normPathForId(dataPath), normPathForId(profilesDir)].join('\n'))
    .digest('hex').slice(0, 24);
  const dataFingerprint = crypto.createHash('sha256')
    .update([normPathForId(dataPath), normPathForId(profilesDir)].join('\n'))
    .digest('hex').slice(0, 24);
  return { rootDir, dataPath, profilesDir, fingerprint, dataFingerprint };
}

function parsePortInfo(envPort) {
  if (envPort !== undefined && envPort !== null && String(envPort).trim() !== '') {
    const num = Number(String(envPort).trim());
    if (Number.isInteger(num) && num >= 1 && num <= 65535) {
      return { port: num, explicit: true };
    }
  }
  return { port: 3000, explicit: false };
}

function parseTargetPort(envPort) {
  return parsePortInfo(envPort).port;
}

function buildCandidatePorts(targetPort, opts = {}) {
  const explicit = Boolean(opts && opts.explicitPort);
  const list = explicit ? [targetPort] : [targetPort, 3001, 3000];
  const seen = new Set();
  const out = [];
  for (const p of list) {
    if (Number.isInteger(p) && p >= 1 && p <= 65535 && !seen.has(p)) {
      seen.add(p);
      out.push(p);
    }
  }
  return out;
}

function probeTcpPort(port, timeoutMs = 60) {
  return new Promise(resolve => {
    let done = false;
    const sock = net.connect({ host: '127.0.0.1', port });
    const finish = ok => {
      if (done) return;
      done = true;
      sock.destroy();
      resolve(ok);
    };
    sock.setTimeout(timeoutMs, () => finish(false));
    sock.once('connect', () => finish(true));
    sock.once('error', () => finish(false));
  });
}

function inspectDashboardInstance(port, opts = {}) {
  const timeoutMs = opts.httpTimeoutMs || 800;
  const expectedFingerprint = opts.expectedFingerprint || '';
  const expectedDataFingerprint = opts.expectedDataFingerprint || '';
  return new Promise(resolve => {
    let settled = false;
    const finish = result => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    const req = http.get({
      hostname: '127.0.0.1',
      port,
      path: '/api/runtime',
      timeout: timeoutMs,
      headers: { Host: '127.0.0.1:' + port }
    }, res => {
      if (res.statusCode !== 200) {
        res.resume();
        return finish({ kind: 'non_dashboard', statusCode: res.statusCode, port });
      }
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', chunk => {
        raw += chunk;
        if (raw.length > 512 * 1024) {
          req.destroy();
          finish({ kind: 'non_dashboard', port });
        }
      });
      res.on('end', () => {
        try {
          const data = JSON.parse(raw);
          const looksLikeDashboard = Boolean(data && data.schedule != null && data.profiles != null);
          if (!looksLikeDashboard) return finish({ kind: 'non_dashboard', port });
          const inst = data.instance;
          if (!inst || inst.app !== 'zhengfang-course-dashboard' || !inst.fingerprint) {
            return finish({ kind: 'legacy_or_unknown', port, version: inst && inst.version || '' });
          }
          if (expectedFingerprint && inst.fingerprint === expectedFingerprint) {
            return finish({ kind: 'same', port, version: inst.version || '', instance: inst });
          }
          if (expectedDataFingerprint && inst.dataFingerprint === expectedDataFingerprint) {
            return finish({ kind: 'same_data_other_copy', port, version: inst.version || '', instance: inst });
          }
          return finish({ kind: 'other_copy', port, version: inst.version || '', instance: inst });
        } catch {
          finish({ kind: 'non_dashboard', port });
        }
      });
    });
    req.on('timeout', () => {
      req.destroy();
      finish({ kind: 'unreachable', port });
    });
    req.on('error', () => finish({ kind: 'unreachable', port }));
  });
}

async function checkDashboardRuntime(port, timeoutMs = 800, opts = {}) {
  const res = await inspectDashboardInstance(port, { ...opts, httpTimeoutMs: timeoutMs });
  return res.kind === 'same';
}

async function findRunningDashboardUrl(targetPort, opts = {}) {
  const fp = opts.expectedFingerprint || computeCopyFingerprints().fingerprint;
  const dfp = opts.expectedDataFingerprint || computeCopyFingerprints().dataFingerprint;
  const candidates = Array.isArray(opts.ports) && opts.ports.length
    ? opts.ports
    : buildCandidatePorts(targetPort, { explicitPort: Boolean(opts.explicitPort) });
  const probeTimeoutMs = opts.probeTimeoutMs || 60;
  const httpTimeoutMs = opts.httpTimeoutMs || 800;

  const probes = await Promise.all(candidates.map(port => probeTcpPort(port, probeTimeoutMs)));
  for (let i = 0; i < candidates.length; i++) {
    if (!probes[i]) continue;
    const port = candidates[i];
    const info = await inspectDashboardInstance(port, {
      httpTimeoutMs,
      expectedFingerprint: fp,
      expectedDataFingerprint: dfp
    });
    if (info.kind === 'same') {
      return 'http://127.0.0.1:' + port;
    }
  }
  return '';
}

function showMessageBox(message) {
  if (process.env.DASHBOARD_NO_BROWSER === '1') return;
  try {
    const child = spawn('powershell.exe', [
      '-NoProfile', '-WindowStyle', 'Hidden', '-Command',
      "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.MessageBox]::Show($env:DASHBOARD_ERR_MSG, '正方选课控制台') | Out-Null"
    ], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      env: { ...process.env, DASHBOARD_ERR_MSG: String(message || '').slice(0, 400) }
    });
    child.on('error', () => {});
    child.unref();
  } catch {}
}

function openBrowser(url) {
  if (process.env.DASHBOARD_NO_BROWSER === '1') return false;
  const m = /^http:\/\/127\.0\.0\.1:(\d+)\/?$/.exec(String(url || ''));
  const portNum = m ? Number(m[1]) : 0;
  if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) return false;
  try {
    const child = spawn('rundll32.exe', ['url.dll,FileProtocolHandler', url], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true
    });
    child.on('error', () => {
      try {
        const fb = spawn('cmd.exe', ['/c', 'start', '', url], {
          detached: true,
          stdio: 'ignore',
          windowsHide: true
        });
        fb.on('error', () => {});
        fb.unref();
      } catch {}
    });
    child.unref();
    return true;
  } catch {
    return false;
  }
}

async function main() {
  const { port: targetPort, explicit } = parsePortInfo(process.env.DASHBOARD_PORT);
  const { profilesDir, fingerprint, dataFingerprint } = computeCopyFingerprints(ROOT, process.env);

  // Check if same data directory already has a live instance recorded
  const instFile = path.join(profilesDir, '.instance.json');
  try {
    if (fs.existsSync(instFile)) {
      const prev = JSON.parse(fs.readFileSync(instFile, 'utf8'));
      if (prev && prev.dataFingerprint === dataFingerprint && Number.isInteger(prev.port) && prev.port >= 1 && prev.port <= 65535) {
        if (await probeTcpPort(prev.port, 80)) {
          const info = await inspectDashboardInstance(prev.port, { expectedFingerprint: fingerprint, expectedDataFingerprint: dataFingerprint });
          if (info.kind === 'same' && (!explicit || prev.port === targetPort)) {
            openBrowser('http://127.0.0.1:' + prev.port);
            process.exit(0);
            return;
          }
          if (info.kind === 'same' || info.kind === 'same_data_other_copy') {
            const msg = `当前数据目录已由端口 ${prev.port} 上的控制台实例占用。请先关闭原有实例，或使用同一端口打开，避免重复争用数据。`;
            console.error(msg);
            showMessageBox(msg);
            process.exit(1);
            return;
          }
        }
      }
    }
  } catch {}

  // Check target port strictly (explicit port never scans fallback 3000/3001)
  if (await probeTcpPort(targetPort, 80)) {
    const info = await inspectDashboardInstance(targetPort, { expectedFingerprint: fingerprint, expectedDataFingerprint: dataFingerprint });
    if (info.kind === 'same') {
      openBrowser('http://127.0.0.1:' + targetPort);
      process.exit(0);
      return;
    }
    if (info.kind === 'other_copy' || info.kind === 'same_data_other_copy') {
      const msg = `端口 ${targetPort} 正在运行另一个目录的控制台副本，已拒绝静默复用。请先确认并关闭不需要的实例，或设置 DASHBOARD_PORT 指定其他空闲端口。`;
      console.error(msg);
      showMessageBox(msg);
      process.exit(1);
      return;
    }
    if (info.kind === 'legacy_or_unknown') {
      const msg = `端口 ${targetPort} 正在运行旧版或身份不明的控制台服务，已拒绝静默复用。请先确认其归属并关闭后重试，或通过 DASHBOARD_PORT 指定其他空闲端口。`;
      console.error(msg);
      showMessageBox(msg);
      process.exit(1);
      return;
    }
    const msg = `端口 ${targetPort} 已被其他程序占用。请通过环境变量 DASHBOARD_PORT 指定其他空闲端口后重试。`;
    console.error(msg);
    showMessageBox(msg);
    process.exit(1);
    return;
  }

  // Launch server in this same Node process to avoid a second cold spawn.
  process.env.DASHBOARD_PORT = String(targetPort);
  process.env.DASHBOARD_LAUNCHER_GUI = '1';
  if (process.env.DASHBOARD_NO_BROWSER !== '1') {
    process.env.DASHBOARD_OPEN_ON_READY = '1';
  }
  require('../server.js');
}

if (require.main === module) {
  main().catch(err => {
    console.error('启动控制台失败：' + (err && err.message || err));
    process.exit(1);
  });
}

module.exports = {
  computeCopyFingerprints,
  parsePortInfo,
  parseTargetPort,
  buildCandidatePorts,
  probeTcpPort,
  inspectDashboardInstance,
  checkDashboardRuntime,
  findRunningDashboardUrl,
  openBrowser
};
