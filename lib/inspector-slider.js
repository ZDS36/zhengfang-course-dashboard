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

// 控制台检查窗口（打开选课页 / 重新识别选课入口）的 zfdun 滑块自动处理编排。
// 只做流程编排：等待滑块出现 → 拟人拖动（engine/lib/slider.solve）→ 通过后自动登录或自动查询 →
// 检查是否还有新的滑块。页面交互、会话保存、模板采集、远程请求全部由调用方（server.js）注入。
// 本模块不读写文件、不联网、不知道自己位于哪个档案，单个档案的状态全部放在调用方传入的 entry 上。
//
// 与 engine/grab.js 的 tryAutoSliderRecovery 的边界：
//   - grab.js 拥有任务会话/模板/台账，是“抢课运行中”的自动恢复；
//   - 本模块只服务于检查窗口（inspector），不改模板与台账；验证通过后恢复对窗口的自动操作。

const MAX_SOLVES_PER_ENTRY = 6;
const MAX_ROUNDS_PER_RUN = 3;

// 在 timeoutMs 内轮询等待 zfdun 滑块出现。每次轮询前先确认窗口还归当前检查会话所有。
async function waitForSlider(opts, timeoutMs) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (!opts.isActive() || opts.page.isClosed()) return false;
    if (await opts.detect()) return true;
    await opts.sleep(60);
  }
  return false;
}

// opts：
//   page, entry                    当前页面与检查窗口状态对象（entry.sliderSolved 记录已解次数）
//   isActive()                     窗口仍属于当前检查会话、未保护暂停、未关闭
//   detect()                       Promise<boolean> 页面上是否存在可见的未完成滑块
//   solve({ attempts, isCancelled }) Promise<{ solved, attempts }>（由 slider.solve 提供）
//   verificationVisible()          Promise<boolean> 页面是否仍有除 zfdun 自身之外的验证提示（其它验证类型留给人工）
//   hasLoginForm()                 Promise<boolean>
//   fillLogin()                    Promise<{ submitted, formDetected, ... }> 自动填充并提交登录
//   canSubmit()                    可选：是否还允许自动提交登录（调用方按“每窗口最多一次”限制）
//   clickQuery()                   Promise<boolean> 点击选课页“查询”
//   sleep(ms)                      Promise<void>
//   setVerifying(bool)             更新 entry.verifying（界面显示“等待人工验证/自动处理中”）
//   onState(bool)                  可选：自动处理开始/结束（用于界面文案）
//   onFill(fill)                   可选：记录最近一次登录填充结果
//   onLoginSubmitted()             可选：登录已提交（调用方可重置自动查询标记）
//   onQueryReady()                 可选：即将自动点击查询
//   verifySettleMs / afterSolveMs / nextWaitMs  可选：各阶段等待时长
// 返回 { acted, solved }；滑块处理失败时保持验证状态不变，由原人工流程接手。
async function runAutoSlider(opts) {
  const page = opts.page;
  if (!opts.isActive()) return { acted: false, solved: 0 };
  if (!(await waitForSlider(opts, opts.firstWaitMs || 2500))) return { acted: false, solved: 0 };
  let solved = 0;
  let acted = false;
  opts.onState(true);
  try {
    for (let round = 0; round < MAX_ROUNDS_PER_RUN; round++) {
      if (!opts.isActive() || page.isClosed()) break;
      if ((opts.entry.sliderSolved || 0) >= MAX_SOLVES_PER_ENTRY) break;
      opts.setVerifying(true);
      let res = null;
      try {
        res = await opts.solve({
          attempts: 6,
          isCancelled: () => !opts.isActive() || page.isClosed()
        });
      } catch (e) { res = null; }
      if (!res || !res.solved) break; // 自动处理失败：保持 verifying，交回人工流程
      solved++;
      opts.entry.sliderSolved = (opts.entry.sliderSolved || 0) + 1;
      acted = true;
      // 滑块通过了不等于页面已经没有验证提示：若还有“其它”验证提示（zfdun 自身已由调用方排除），
      // 保持 verifying=true 交回人工，不进入自动登录/自动查询。给页面一点时间把 zfdun 提示收起。
      let cleared = false;
      const verifyDeadline = Date.now() + (opts.verifySettleMs || 1200);
      while (true) {
        let stillVerifying = true;
        try { stillVerifying = await opts.verificationVisible(); } catch (e) { stillVerifying = true; }
        if (!stillVerifying) { cleared = true; break; }
        if (Date.now() >= verifyDeadline) break;
        await opts.sleep(60);
      }
      if (!cleared) break;
      opts.setVerifying(false);
      await opts.sleep(opts.afterSolveMs || 450);
      if (!opts.isActive() || page.isClosed()) break;
      if (await opts.hasLoginForm()) {
        if (opts.canSubmit && !opts.canSubmit()) break; // 每个检查窗口最多自动提交一次登录
        let fill = null;
        try { fill = await opts.fillLogin(); } catch (e) { fill = null; }
        if (opts.onFill) opts.onFill(fill || null);
        if (!fill || !fill.submitted) break; // 未提交（缺凭据/有图形验证码/找不到按钮）：留给人工
        if (opts.onLoginSubmitted) opts.onLoginSubmitted();
        await opts.sleep(opts.loginSettleMs || 1200);
      } else {
        if (opts.onQueryReady) opts.onQueryReady();
        try { await opts.clickQuery(); } catch (e) { /* 没有可点击的查询按钮时继续等待下次事件 */ }
        await opts.sleep(opts.querySettleMs || 700);
      }
      if (!(await waitForSlider(opts, opts.nextWaitMs || 2200))) break;
    }
  } finally {
    opts.onState(false);
  }
  // 收尾：页面已没有验证提示时再清一次 verifying（watch 的异步回调可能晚于上一次清除）。
  // 页面仍有验证提示（或被 watch 重新置真）时保持原状，由人工或观察响应的逻辑处理。
  if (acted && opts.isActive() && !page.isClosed()) {
    try { if (!(await opts.verificationVisible())) opts.setVerifying(false); } catch (e) { /* 保持现有状态 */ }
  }
  return { acted, solved };
}

// ---- 页面探针（page.evaluate，全部显式循环：正方页面会改写 Array.prototype.filter/some/every/indexOf）----
async function isFrameElementVisibleForInspector(frame) {
  if (!frame || typeof frame.frameElement !== 'function') return true;
  let handle = null;
  try {
    handle = await frame.frameElement();
    if (!handle) return false;
    return Boolean(await handle.evaluate(el => {
      if (!el || !el.isConnected || !el.getClientRects().length) return false;
      let cur = el;
      while (cur && cur.nodeType === 1) {
        const st = getComputedStyle(cur);
        if (st.display === 'none' || st.visibility === 'hidden' || st.visibility === 'collapse') return false;
        if (parseFloat(st.opacity || '1') <= 0.01) return false;
        cur = cur.parentElement;
      }
      return true;
    }));
  } catch (e) {
    return false;
  } finally {
    if (handle && typeof handle.dispose === 'function') {
      try { await handle.dispose(); } catch (e) {}
    }
  }
}

async function isSameOriginVisibleFrameChain(page, frame, mainFrame, base, sameOriginFn) {
  if (!page || !frame || !base || typeof sameOriginFn !== 'function') return false;
  if (typeof page.url === 'function' && !sameOriginFn(page.url(), base)) return false;
  let cur = frame;
  let guard = 0;
  while (cur && cur !== mainFrame && guard++ < 16) {
    if (typeof cur.isDetached === 'function' && cur.isDetached()) return false;
    if (typeof cur.url !== 'function' || !sameOriginFn(cur.url(), base)) return false;
    if (!(await isFrameElementVisibleForInspector(cur))) return false;
    cur = typeof cur.parentFrame === 'function' ? cur.parentFrame() : null;
  }
  if (mainFrame && cur !== mainFrame) return false;
  return true;
}

async function clickQuery(page, base, sameOriginFn) {
  const probe = () => page.evaluate(() => {
    const candidates = document.querySelectorAll('button,input[type="button"],input[type="submit"],a,[role="button"]');
    for (let i = 0; i < candidates.length; i++) {
      const element = candidates[i];
      const text = String(element.innerText || element.value || element.getAttribute('aria-label') || '').replace(/\s+/g, '');
      if (/^(查询|查询课程|查找)$/.test(text) && !element.disabled && element.getClientRects().length > 0) { element.click(); return true; }
    }
    return false;
  });
  try {
    if (await probe()) return true;
  } catch (e) { return false; }
  if (!base || typeof sameOriginFn !== 'function' || typeof page.frames !== 'function') return false;
  if (typeof page.url === 'function' && !sameOriginFn(page.url(), base)) return false;
  const mainFrame = typeof page.mainFrame === 'function' ? page.mainFrame() : null;
  const frames = page.frames();
  for (let i = 0; i < frames.length; i++) {
    const frame = frames[i];
    if (!frame || frame === mainFrame) continue;
    if (!(await isSameOriginVisibleFrameChain(page, frame, mainFrame, base, sameOriginFn))) continue;
    try {
      const clicked = await frame.evaluate(() => {
        const candidates = document.querySelectorAll('button,input[type="button"],input[type="submit"],a,[role="button"]');
        for (let j = 0; j < candidates.length; j++) {
          const element = candidates[j];
          const text = String(element.innerText || element.value || element.getAttribute('aria-label') || '').replace(/\s+/g, '');
          if (/^(查询|查询课程|查找)$/.test(text) && !element.disabled && element.getClientRects().length > 0) { element.click(); return true; }
        }
        return false;
      });
      if (clicked) return true;
    } catch (e) { /* 跨域或已销毁的 frame */ }
  }
  return false;
}

async function hasQueryButton(page, base, sameOriginFn) {
  try {
    const mainFound = await page.evaluate(() => {
      const candidates = document.querySelectorAll('button,input[type="button"],input[type="submit"],a,[role="button"]');
      for (let i = 0; i < candidates.length; i++) {
        const element = candidates[i];
        const text = String(element.innerText || element.value || element.getAttribute('aria-label') || '').replace(/\s+/g, '');
        if (/^(查询|查询课程|查找)$/.test(text) && !element.disabled && element.getClientRects().length > 0) return true;
      }
      return false;
    });
    if (mainFound) return true;
  } catch (e) { return false; }
  if (!base || typeof sameOriginFn !== 'function' || typeof page.frames !== 'function') return false;
  if (typeof page.url === 'function' && !sameOriginFn(page.url(), base)) return false;
  const mainFrame = typeof page.mainFrame === 'function' ? page.mainFrame() : null;
  const frames = page.frames();
  for (let i = 0; i < frames.length; i++) {
    const frame = frames[i];
    if (!frame || frame === mainFrame) continue;
    if (!(await isSameOriginVisibleFrameChain(page, frame, mainFrame, base, sameOriginFn))) continue;
    try {
      const found = await frame.evaluate(() => {
        const candidates = document.querySelectorAll('button,input[type="button"],input[type="submit"],a,[role="button"]');
        for (let j = 0; j < candidates.length; j++) {
          const element = candidates[j];
          const text = String(element.innerText || element.value || element.getAttribute('aria-label') || '').replace(/\s+/g, '');
          if (/^(查询|查询课程|查找)$/.test(text) && !element.disabled && element.getClientRects().length > 0) return true;
        }
        return false;
      });
      if (found) return true;
    } catch (e) { /* 跨域或已销毁的 frame */ }
  }
  return false;
}

// 可见的登录按钮（“登录/立即登录/login”）。用于区分“登录页”和带隐藏诱饵密码框的选课页：
// 服务端的 pageHasLoginForm 会把 display:none 的诱饵密码框也算成登录表单（会话保存守卫依赖这个保守行为），
// 自动处理分叉不能只靠它判断。
async function hasVisibleLoginButton(page, base, sameOriginFn) {
  for (const frame of page.frames()) {
    if (!sameOriginFn(frame.url(), base)) continue;
    try {
      const found = await frame.evaluate(() => {
        const visible = element => Boolean(element && element.isConnected && !element.disabled &&
          element.getClientRects().length && getComputedStyle(element).visibility !== 'hidden');
        const controls = document.querySelectorAll('button,input[type="submit"],input[type="button"],a[role="button"]');
        for (let i = 0; i < controls.length; i++) {
          const element = controls[i];
          const text = String(element.innerText || element.value || element.getAttribute('aria-label') || '').replace(/\s+/g, '');
          if (visible(element) && /^(登录|登录系统|立即登录|login)$/i.test(text)) return true;
        }
        return false;
      });
      if (found) return true;
    } catch (e) { /* 跨域或已销毁的 frame */ }
  }
  return false;
}

// ---- 检查窗口自动处理编排工厂 ----
// deps：
//   slider                 engine/lib/slider
//   inspectors             server.js 的 inspectors Map
//   isHold(profile)        该档案是否被保护暂停
//   sameOrigin(url, base)
//   pageHasLoginForm(page) Promise<boolean>（服务端原判断，含保守的隐藏密码框）
//   fillSavedLogin(page, profile, opts)
//   emptyLoginFill()
//   verificationVisible(page) Promise<boolean>  页面是否仍有除 zfdun 自身之外的验证提示（调用方排除 zfdun）
function createInspectionAutopilot(deps) {
  const { slider, inspectors, isHold, sameOrigin, pageHasLoginForm, fillSavedLogin, emptyLoginFill, verificationVisible, log = () => {} } = deps;

  function sliderPresent(page, base) {
    if (!slider || !page || page.isClosed()) return Promise.resolve(false);
    try { return Promise.resolve(base ? slider.detect(page, { base }) : slider.detect(page)).catch(() => false); } catch (e) { return Promise.resolve(false); }
  }

  function run(entry, profile, page) {
    return runAutoSlider({
      page, entry,
      // 只在同源页面里自动操作；跳到校外 SSO 等页面时不拖滑块、不点按钮。
      isActive: () => inspectors.get(profile.id) === entry && !isHold(profile) && !page.isClosed() &&
        sameOrigin(page.url(), profile.base),
      detect: () => sliderPresent(page, profile.base),
      solve: options => (slider ? slider.solve(page, { ...options, base: profile.base, log: (msg, level) => log(profile.id, msg, level) }) : Promise.resolve(null)),
      verificationVisible: () => verificationVisible(page),
      hasLoginForm: async () => {
        if (!sameOrigin(page.url(), profile.base)) return false;
        if (await hasVisibleLoginButton(page, profile.base, sameOrigin)) return true;
        if (await hasQueryButton(page, profile.base, sameOrigin)) return false;
        return pageHasLoginForm(page);
      },
      canSubmit: () => (entry.inspectorLoginSubmits || 0) < 1,
      fillLogin: () => fillSavedLogin(page, profile, { maxAttempts: 24, autoSubmit: true }),
      onFill: fill => {
        entry.lastLoginFill = fill || emptyLoginFill();
        if (fill && fill.formDetected) entry.loginFormSeen = true;
      },
      onLoginSubmitted: () => {
        entry.inspectorLoginSubmits = (entry.inspectorLoginSubmits || 0) + 1;
        entry.autoQueryAttempted = false;
      },
      onQueryReady: () => { entry.autoQueryAttempted = false; },
      clickQuery: () => (sameOrigin(page.url(), profile.base) ? clickQuery(page, profile.base, sameOrigin) : Promise.resolve(false)),
      sleep: ms => page.waitForTimeout(ms),
      setVerifying: value => { if (inspectors.get(profile.id) === entry) entry.verifying = value; },
      onState: active => { if (inspectors.get(profile.id) === entry) entry.sliderAutoActive = active; }
    });
  }

  // entry 级单飞：同一时刻只拖一个页面；另一个页面（弹窗）的触发等这一轮结束后补跑。
  function schedule(entry, profile, page) {
    if (!entry || !page || page.isClosed() || inspectors.get(profile.id) !== entry || isHold(profile)) return null;
    if (entry.autopilotPromise) {
      if (page !== entry.autopilotPage) entry.autopilotPendingPage = page;
      return entry.autopilotPromise;
    }
    entry.autopilotPage = page;
    const promise = run(entry, profile, page)
      .catch(() => ({ acted: false, solved: 0 }))
      .finally(() => {
        if (entry.autopilotPromise === promise) entry.autopilotPromise = null;
        entry.autopilotPage = null;
        const next = entry.autopilotPendingPage;
        entry.autopilotPendingPage = null;
        if (next && next !== page && !next.isClosed() && inspectors.get(profile.id) === entry && !isHold(profile)) {
          schedule(entry, profile, next);
        }
      });
    entry.autopilotPromise = promise;
    return promise;
  }

  // 检查窗口打开期间每 0.8 秒看一次主页面有没有新的 zfdun 滑块：纯 AJAX 弹出、没有导航事件时也能被接住。
  function installWatch(entry, profile) {
    if (entry.sliderWatchTimer) clearInterval(entry.sliderWatchTimer);
    const timer = setInterval(async () => {
      if (entry.watchTickInFlight) return;
      entry.watchTickInFlight = true;
      try {
        if (inspectors.get(profile.id) !== entry || !entry.page || entry.page.isClosed()) {
          clearInterval(timer);
          if (entry.sliderWatchTimer === timer) entry.sliderWatchTimer = null;
          return;
        }
        if (entry.autopilotPromise || entry.verifying || isHold(profile)) return;
        if (!sameOrigin(entry.page.url(), profile.base)) return;
        if (await sliderPresent(entry.page, profile.base)) schedule(entry, profile, entry.page);
      } catch (e) { /* 页面关闭/导航中：下一次 tick 再判断 */ }
      finally { entry.watchTickInFlight = false; }
    }, 800);
    if (timer.unref) timer.unref();
    entry.sliderWatchTimer = timer;
  }

  function stopWatch(entry) {
    if (entry && entry.sliderWatchTimer) {
      clearInterval(entry.sliderWatchTimer);
      entry.sliderWatchTimer = null;
    }
  }

  return {
    run, schedule, installWatch, stopWatch, sliderPresent, clickQuery,
    hasQueryButton, hasVisibleLoginButton
  };
}

module.exports = {
  runAutoSlider,
  MAX_SOLVES_PER_ENTRY,
  clickQuery,
  hasQueryButton,
  hasVisibleLoginButton,
  createInspectionAutopilot
};
