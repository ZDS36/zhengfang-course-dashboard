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

// 每组一个 Node 进程。登录窗口由各任务独占，后台页仅共享 Edge 进程。
const { chromium } = require('playwright');
const createRunner = require('./grab');
const tasks = new Map();
let shared;

function browser() {
  if (!shared) {
    const launching = chromium.launch({
      channel: process.env.DASHBOARD_BROWSER_CHANNEL || 'msedge', headless: true,
      args: [
        '--disable-features=HttpsUpgrades,HttpsFirstBalancedModeAutoEnable',
        '--disable-extensions',
        '--disable-background-networking',
        '--disable-default-apps',
        '--disable-sync',
        '--mute-audio'
      ]
    });
    shared = launching;
    const reset = () => { if (shared === launching) shared = null; };
    launching.then(b => b.on('disconnected', reset), reset);
  }
  return shared;
}

process.on('unhandledRejection', err => {
  try { console.error('[group] unhandledRejection:', err && err.message || err); } catch {}
});

async function start({ token, dir }) {
  function send(message) {
    try {
      if (process.connected) process.send({ token, ...message }, () => {});
    } catch {}
  }
  let code = 0;
  try {
    const task = createRunner({ dir, browser, report: send, write: line => send({ type:'log', line }) });
    tasks.set(token, task);
    await task.run();
  } catch (error) {
    code = 1;
    send({ type:'log', line:'[引擎] ' + error.message + '\n' });
  } finally {
    tasks.delete(token);
    send({ type: 'exit', code });
  }
}

process.on('message', message => {
  if (message.type === 'start') start(message);
  if (message.type === 'stop') {
    const task = tasks.get(message.token);
    if (!task) return;
    // 同组仍有其他账号时只能要求本任务清理。run 的 finally 是唯一退出回执。
    Promise.resolve().then(() => task.stop({ force: Boolean(message.force) })).catch(() => {});
  }
});

// 父进程退出或组内任务清空时，IPC 断开，统一回收浏览器。
process.once('disconnect', async () => {
  setTimeout(() => process.exit(1), 5000).unref();
  const stopWait = Promise.allSettled([...tasks.values()].map(task => task.stop()));
  await Promise.race([stopWait, new Promise(r => setTimeout(r, 2500).unref())]);
  if (shared) {
    const closeWait = shared.then(b => b.close()).catch(() => {});
    await Promise.race([closeWait, new Promise(r => setTimeout(r, 2000).unref())]);
  }
  process.exit(0);
});
