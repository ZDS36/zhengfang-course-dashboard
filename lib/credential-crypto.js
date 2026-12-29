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

// 本地凭据加密（Windows 当前用户 DPAPI）
// 边界说明：
// - 覆盖：登录密码（loginPassword）、会话文件（state.json）及其 .bak 备份。
// - 明文保留边界：档案索引 ID、显示名、教务入口地址、目标班号、启动顺序与非敏感预检摘要（用于 UI 列表与离线调度判断）。
// - 安全原则：数据通过 PowerShell stdin 管道传入，绝不出现在命令行参数中；不保存明文密钥；默认关闭且严禁自动迁移真实用户数据。

const { spawnSync } = require('node:child_process');

const ENVELOPE_TAG = 'win-dpapi-v1';

function isEncryptedEnvelope(value) {
  return Boolean(
    value && typeof value === 'object' &&
    value.__enc === ENVELOPE_TAG &&
    value.scope === 'CurrentUser' &&
    typeof value.payload === 'string'
  );
}

function runDpapi(mode, inputText) {
  if (process.platform !== 'win32') {
    throw new Error('Windows DPAPI 仅在 Windows 平台可用');
  }
  const script = mode === 'protect'
    ? [
        'Add-Type -AssemblyName System.Security',
        '$in = [Console]::In.ReadToEnd()',
        '$bytes = [System.Text.Encoding]::UTF8.GetBytes($in)',
        '$enc = [System.Security.Cryptography.ProtectedData]::Protect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)',
        '[Console]::Out.Write([Convert]::ToBase64String($enc))'
      ].join('; ')
    : [
        'Add-Type -AssemblyName System.Security',
        '$in = [Console]::In.ReadToEnd().Trim()',
        '$enc = [Convert]::FromBase64String($in)',
        '$bytes = [System.Security.Cryptography.ProtectedData]::Unprotect($enc, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)',
        '[Console]::Out.Write([System.Text.Encoding]::UTF8.GetString($bytes))'
      ].join('; ');

  const res = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    input: String(inputText || ''),
    encoding: 'utf8',
    windowsHide: true,
    timeout: 15000
  });
  if (res.error) throw res.error;
  if (res.status !== 0) {
    throw new Error('DPAPI 操作失败: ' + String(res.stderr || '').trim().slice(0, 160));
  }
  return String(res.stdout || '');
}

function isAvailable() {
  if (process.platform !== 'win32') return false;
  try {
    const token = 'dpapi-probe-' + Date.now();
    const enc = protectString(token);
    return decryptString(enc) === token;
  } catch {
    return false;
  }
}

function protectString(plaintext) {
  const payload = runDpapi('protect', String(plaintext));
  return {
    __enc: ENVELOPE_TAG,
    scope: 'CurrentUser',
    payload
  };
}

function decryptString(envelopeOrPlain) {
  if (typeof envelopeOrPlain === 'string') return envelopeOrPlain;
  if (!isEncryptedEnvelope(envelopeOrPlain)) {
    throw new Error('无效的凭据密文信封');
  }
  return runDpapi('unprotect', envelopeOrPlain.payload);
}

/**
 * 迁移单个明文 JSON/文本文件为加密信封，并在替换前先写临时文件并验证回读一致。
 * 失败或中断时保留原文件不变。
 */
function migrateFileSafely(fsMod, filePath, { backupSuffix = '.plain-bak', encryptFn = protectString, decryptFn = decryptString } = {}) {
  const raw = fsMod.readFileSync(filePath, 'utf8');
  let parsed = null;
  try { parsed = JSON.parse(raw); } catch {}
  if (isEncryptedEnvelope(parsed)) {
    return { migrated: false, reason: 'already_encrypted' };
  }
  const envelope = encryptFn(raw);
  // 写入前先在内存中回读验证
  const roundtrip = decryptFn(envelope);
  if (roundtrip !== raw) {
    throw new Error('加密回读校验不一致，已取消迁移并保留原文件');
  }
  const backupPath = filePath + backupSuffix;
  const tmpPath = filePath + '.enc-tmp-' + process.pid + '-' + Date.now();
  fsMod.writeFileSync(backupPath, raw, 'utf8');
  try {
    fsMod.writeFileSync(tmpPath, JSON.stringify(envelope, null, 2), 'utf8');
    fsMod.renameSync(tmpPath, filePath);
  } catch (err) {
    try { if (fsMod.existsSync(tmpPath)) fsMod.unlinkSync(tmpPath); } catch {}
    throw err;
  }
  return { migrated: true, backupPath };
}

function readProtectedFile(fsMod, filePath, { decryptFn = decryptString } = {}) {
  const raw = fsMod.readFileSync(filePath, 'utf8');
  let parsed = null;
  try { parsed = JSON.parse(raw); } catch { return raw; }
  if (isEncryptedEnvelope(parsed)) {
    return decryptFn(parsed);
  }
  // 兼容旧版明文文件
  return raw;
}

module.exports = {
  ENVELOPE_TAG,
  isEncryptedEnvelope,
  isAvailable,
  protectString,
  decryptString,
  migrateFileSafely,
  readProtectedFile
};
