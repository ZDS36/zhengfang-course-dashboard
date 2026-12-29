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

// 一键环境诊断（纯只读检查，不修改配置、不关进程、不自动安装、不联网教务系统，报告严格脱敏）

const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');

function checkNodeVersion(versionStr) {
  const raw = versionStr || process.version;
  const major = Number(/^v?(\d+)/.exec(raw)?.[1] || 0);
  return {
    name: 'Node.js 版本',
    status: major >= 20 ? 'ok' : 'error',
    detail: raw,
    advice: major >= 20 ? '满足要求（>=20）' : '请升级 Node.js 至 20 或更高版本'
  };
}

function checkPlaywright(requireFn) {
  const req = requireFn || require;
  try {
    const pkg = req('playwright/package.json');
    return {
      name: 'Playwright 依赖',
      status: 'ok',
      detail: pkg.version || '已安装',
      advice: '依赖正常'
    };
  } catch {
    return {
      name: 'Playwright 依赖',
      status: 'error',
      detail: '未检测到 playwright 模块',
      advice: '请在刚解压的控制台目录中执行 npm.cmd ci'
    };
  }
}

function checkBrowserPaths(fsMod) {
  const f = fsMod || fs;
  const edgePaths = [
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
  ];
  const chromePaths = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe'
  ];
  const hasEdge = edgePaths.some(p => { try { return f.existsSync(p); } catch { return false; } });
  const hasChrome = chromePaths.some(p => { try { return f.existsSync(p); } catch { return false; } });
  if (hasEdge) {
    return {
      name: '浏览器可用性',
      status: 'ok',
      detail: hasChrome ? '已检测到 Microsoft Edge 与 Chrome' : '已检测到 Microsoft Edge',
      advice: '默认启动通道（msedge）可用'
    };
  }
  if (hasChrome) {
    return {
      name: '浏览器可用性',
      status: 'warn',
      detail: '未检测到 Microsoft Edge（仅发现 Chrome）',
      advice: '默认通道为 Microsoft Edge，仅安装 Chrome 不能替代，请安装或修复 Microsoft Edge'
    };
  }
  return {
    name: '浏览器可用性',
    status: 'warn',
    detail: '未在常见路径找到 Microsoft Edge 或 Chrome',
    advice: '请安装或修复 Microsoft Edge'
  };
}

function checkPort(port, host = '127.0.0.1', options = {}) {
  if (options && options.selfListening) {
    return Promise.resolve({
      name: `端口 ${port} 检查`,
      status: 'ok',
      detail: '当前控制台已正常监听此端口',
      advice: '运行正常'
    });
  }
  return new Promise(resolve => {
    const srv = net.createServer();
    srv.once('error', err => {
      resolve({
        name: `端口 ${port} 检查`,
        status: err && err.code === 'EADDRINUSE' ? 'warn' : 'error',
        detail: err && err.code === 'EADDRINUSE' ? '端口已被占用（可能已有控制台运行）' : String(err && err.code || err),
        advice: err && err.code === 'EADDRINUSE' ? '请勿重复启动同一组档案，或通过 DASHBOARD_PORT 指定新端口' : '请检查本机回环网络设置'
      });
    });
    srv.once('listening', () => {
      srv.close(() => {
        resolve({
          name: `端口 ${port} 检查`,
          status: 'ok',
          detail: '可用（未占用）',
          advice: '端口空闲'
        });
      });
    });
    srv.listen(port, host);
  });
}

function checkDirectoryPermission(dirPath, fsMod) {
  const f = fsMod || fs;
  try {
    f.accessSync(dirPath, f.constants.R_OK | f.constants.W_OK);
    return {
      name: '数据目录读写权限',
      status: 'ok',
      detail: '可读写',
      advice: '权限正常'
    };
  } catch (err) {
    return {
      name: '数据目录读写权限',
      status: 'error',
      detail: `权限不足或目录不可用（${err && err.code || 'ERROR'}）`,
      advice: '请检查文件夹权限或更换可写目录'
    };
  }
}

function checkDiskSpace(dirPath, fsMod) {
  const f = fsMod || fs;
  if (typeof f.statfsSync !== 'function') {
    return { name: '磁盘空间', status: 'warn', detail: '当前运行时不支持 statfsSync', advice: '请手动确认磁盘剩余空间 >= 1 GB' };
  }
  try {
    const st = f.statfsSync(dirPath);
    const freeMB = Math.round((Number(st.bavail) * Number(st.bsize)) / 1048576);
    return {
      name: '磁盘空间',
      status: freeMB >= 1024 ? 'ok' : (freeMB >= 256 ? 'warn' : 'error'),
      detail: `剩余约 ${freeMB} MiB`,
      advice: freeMB >= 1024 ? '空间充足' : '磁盘剩余空间偏低，建议清理无关文件'
    };
  } catch (err) {
    return { name: '磁盘空间', status: 'warn', detail: String(err && err.code || '无法读取'), advice: '请手动确认磁盘剩余空间' };
  }
}

function checkConfigJsonFormat(filePath, label, fsMod) {
  const f = fsMod || fs;
  let text;
  try {
    text = f.readFileSync(filePath, 'utf8');
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return { name: `配置格式: ${label}`, status: 'ok', detail: '文件尚未创建（默认空）', advice: '正常' };
    }
    const code = err && err.code ? String(err.code) : 'IO_ERROR';
    return { name: `配置格式: ${label}`, status: 'error', detail: `文件读取失败（${code}）`, advice: '请检查文件权限、磁盘状态或是否被其他程序占用' };
  }
  if (!text.trim()) {
    return { name: `配置格式: ${label}`, status: 'error', detail: '文件为空', advice: '可检查同目录 .bak 备份文件' };
  }
  try {
    JSON.parse(text);
    return { name: `配置格式: ${label}`, status: 'ok', detail: 'JSON 格式有效（未输出任何内容）', advice: '格式正常' };
  } catch {
    return { name: `配置格式: ${label}`, status: 'error', detail: 'JSON 解析失败（已损坏）', advice: '请先备份后从 .bak 文件核对恢复' };
  }
}

let cachedDpapiAvailable = null;
function checkCredentialCrypto() {
  try {
    if (cachedDpapiAvailable === null) {
      const cryptoMod = require('./credential-crypto');
      cachedDpapiAvailable = Boolean(cryptoMod && typeof cryptoMod.isAvailable === 'function' && cryptoMod.isAvailable());
    }
    return {
      name: '凭据存储与 DPAPI 状态',
      status: 'warn',
      detail: cachedDpapiAvailable
        ? '系统支持 DPAPI，但当前版本未启用加密；保存的密码与登录会话仍以本机明文保存'
        : '当前版本未启用加密（且环境暂不可用 DPAPI）；保存的密码与登录会话以本机明文保存',
      advice: '推荐留空密码手动登录，切勿分享使用过的程序目录或备份；DPAPI 可用不代表文件已加密'
    };
  } catch {
    return {
      name: '凭据存储与 DPAPI 状态',
      status: 'warn',
      detail: '当前版本未启用加密；保存的密码与登录会话以本机明文保存',
      advice: '推荐留空密码手动登录，切勿分享使用过的程序目录或备份'
    };
  }
}

function checkProtectionFormat(filePath, fsMod) {
  const f = fsMod || fs;
  let text;
  try {
    text = f.readFileSync(filePath, 'utf8');
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return { name: '配置格式: protection.json', status: 'ok', detail: '文件尚未创建（默认空）', advice: '正常' };
    }
    const code = err && err.code ? String(err.code) : 'IO_ERROR';
    return { name: '配置格式: protection.json', status: 'error', detail: `文件读取失败（${code}）`, advice: '请检查文件权限、磁盘状态或是否被其他程序占用，勿直接覆盖原件' };
  }
  if (!text.trim()) {
    return { name: '配置格式: protection.json', status: 'error', detail: '文件为空（已触发安全检查告警）', advice: '请保留原件并核实后在控制台人工确认恢复' };
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return { name: '配置格式: protection.json', status: 'error', detail: 'JSON 解析失败（已损坏）', advice: '请保留原件并核实后在控制台人工确认恢复' };
  }
  if (!Array.isArray(data)) {
    return { name: '配置格式: protection.json', status: 'error', detail: '结构异常：顶层必须为数组', advice: '请保留原件并核实后在控制台人工确认恢复' };
  }
  const validKinds = new Set(Object.keys(require('../engine/lib/protection').reasons || {}));
  const invalid = data.filter(h => !h || typeof h !== 'object' || Array.isArray(h) ||
    typeof h.id !== 'string' || !h.id.trim() ||
    typeof h.origin !== 'string' || !h.origin.trim() ||
    !validKinds.has(h.kind) ||
    !Number.isFinite(h.at) || h.at <= 0 ||
    (h.batch !== undefined && typeof h.batch !== 'boolean'));
  if (invalid.length > 0) {
    return { name: '配置格式: protection.json', status: 'error', detail: `存在 ${invalid.length} 条格式或字段异常的保护记录`, advice: '请保留原件并核实后在控制台人工确认恢复' };
  }
  return { name: '配置格式: protection.json', status: 'ok', detail: `JSON 结构有效（共 ${data.length} 条保护记录）`, advice: '格式正常' };
}

function checkLedgersIntegrity(profilesDir, fsMod) {
  const f = fsMod || fs;
  let entries;
  try {
    entries = f.readdirSync(profilesDir, { withFileTypes: true });
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return { name: '提交台账完整性', status: 'ok', detail: '尚无档案运行目录', advice: '正常' };
    }
    const code = err && err.code ? String(err.code) : 'IO_ERROR';
    return { name: '提交台账完整性', status: 'error', detail: `扫描提交台账目录失败（${code}）`, advice: '请检查 profiles 目录权限' };
  }
  try {
    const ledgerLib = require('../engine/lib/ledger');
    let checked = 0;
    let bad = 0;
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const lf = path.join(profilesDir, entry.name, ledgerLib.DEFAULT_LEDGER_FILE);
      const l = ledgerLib.createLedger({ fs: f, filePath: lf, readOnly: true });
      const info = l.inspect();
      if (info.status === 'missing') continue;
      checked++;
      if (!info.ok) bad++;
    }
    if (bad > 0) {
      return { name: '提交台账完整性', status: 'error', detail: `已检查 ${checked} 个台账，其中 ${bad} 个存在损坏或读取异常`, advice: '受影响档案已阻止自动启动；请在控制台人工核对并恢复' };
    }
    return { name: '提交台账完整性', status: 'ok', detail: checked ? `已检查 ${checked} 个台账，均完整` : '暂无提交台账文件', advice: '正常' };
  } catch {
    return { name: '提交台账完整性', status: 'error', detail: '扫描提交台账目录失败', advice: '请检查 profiles 目录权限' };
  }
}

async function runDiagnostics(options) {
  const opts = options || {};
  const rootDir = opts.rootDir || process.cwd();
  const dataPath = opts.dataPath || path.join(rootDir, 'profiles.json');
  const schedulePath = opts.schedulePath || path.join(path.dirname(dataPath), 'schedule.json');
  const protectionPath = opts.protectionPath || path.join(opts.profilesDir || path.join(rootDir, 'profiles'), 'protection.json');
  const port = opts.port !== undefined && opts.port !== null && Number.isFinite(Number(opts.port)) ? Number(opts.port) : 3000;
  const fsMod = opts.fs || fs;

  const checks = [
    checkNodeVersion(opts.nodeVersion),
    checkPlaywright(opts.requireFn),
    checkBrowserPaths(fsMod),
    await checkPort(port, '127.0.0.1', { selfListening: Boolean(opts.selfListening) }),
    checkDirectoryPermission(path.dirname(dataPath), fsMod),
    checkDiskSpace(path.dirname(dataPath), fsMod),
    checkConfigJsonFormat(dataPath, 'profiles.json', fsMod),
    checkConfigJsonFormat(schedulePath, 'schedule.json', fsMod),
    checkProtectionFormat(protectionPath, fsMod),
    checkLedgersIntegrity(opts.profilesDir || path.join(rootDir, 'profiles'), fsMod),
    checkCredentialCrypto()
  ];

  const summary = {
    ok: checks.filter(c => c.status === 'ok').length,
    warn: checks.filter(c => c.status === 'warn').length,
    error: checks.filter(c => c.status === 'error').length
  };

  return {
    generatedAt: new Date().toISOString(),
    readOnly: true,
    redacted: true,
    platform: process.platform,
    summary,
    checks
  };
}

module.exports = {
  checkNodeVersion,
  checkPlaywright,
  checkBrowserPaths,
  checkPort,
  checkDirectoryPermission,
  checkDiskSpace,
  checkConfigJsonFormat,
  checkCredentialCrypto,
  runDiagnostics
};
