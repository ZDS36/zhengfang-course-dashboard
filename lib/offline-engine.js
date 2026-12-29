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

// 只从磁盘读引擎源码，虚拟环境内无文件、网络、Playwright 或真实账号。
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');

function runnerBody(code) {
  const marker = 'function createRunner(host = {}) {';
  const end = code.includes(marker)
    ? Math.max(code.lastIndexOf('async function stop()'), code.lastIndexOf('async function stop('))
    : code.lastIndexOf('main().catch');
  if (end < 0) throw Error('无法隔离引擎入口');
  return code.slice(0, end).replace(marker, 'var host = {};');
}

function engine(config) {
  const dir = root;
  const params = require(path.join(dir,'engine','lib','params.js'));
  const match = require(path.join(dir,'engine','lib','match.js'));
  const reports = [];
  const protectionFile = path.join(dir,'engine','lib','protection.js');
  const ledgerFile = path.join(dir,'engine','lib','ledger.js');
  const quotaFile = path.join(dir,'engine','lib','quota-history.js');
  const modules = {
    path, playwright:{}, './lib/protection':fs.existsSync(protectionFile) ? require(protectionFile) : undefined,
    './lib/verification':require('../engine/lib/verification'),
    './lib/slider':require('../engine/lib/slider'),
    './lib/ledger':fs.existsSync(ledgerFile) ? require(ledgerFile) : undefined,
    './lib/quota-history':fs.existsSync(quotaFile) ? require(quotaFile) : undefined,
    fs: { readFileSync: () => JSON.stringify(config) },
    './lib/params': {...params, sleep: async () => {}}, './lib/match':match,
    './lib/notify': { makeLogger: () => ({log(){},notify(){},beep(){}}), beep(){} }
  };
  const ctx = vm.createContext({
    require: id => modules[id], __dirname:root, URL,
    process:{ env:{}, connected:true, send: msg => reports.push(msg) }
  });
  const code = fs.readFileSync(path.join(dir, 'engine/grab.js'), 'utf8');
  vm.runInContext(runnerBody(code), ctx);
  ctx.reports = reports;
  ctx.templates = {ctx:{},query:{}};
  return ctx;
}

module.exports = { engine };
