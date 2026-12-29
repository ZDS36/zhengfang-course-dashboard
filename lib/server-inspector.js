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

const schoolNotice = require('./school-notice');

function createInspectorDomain(deps) {
  const {
    isClosing = () => false,
    isTaskActive = () => false,
    fs, path, URL,
    getPlaywright, localBrowserLaunchOptions, ROUTE_DISCOVERY_TIMEOUT_MS,
    requestParams, protection, verification, sliderLib, inspectorSlider,
    inspectors, openingInspectors, inspectorEpochs,
    readJson, writeJson, replaceFileSync, tempStatePath,
    listProfiles, mutateProfiles,
    runtimeDir, selectionPageUrl, entryKey, siteOrigin, normUser, accountKey, accountHash,
    writeSessionMeta, hasUsableSession, hasUsableCredentials, hasCapturedTemplate,
    setSelectionEntry, sameOrigin, looksLikeLoginPage,
    getHold, holdLabel, pauseRestricted,
    closeInspection: callCloseInspection,
    setTimeout: setTimer = setTimeout,
    clearTimeout: clearTimer = clearTimeout,
    clearInterval: clearInt = clearInterval,
    now = () => Date.now(),
    sliderLog = () => {}
  } = deps;

  function clearEntryTimers(entry) {
    if (!entry) return;
    if (entry.routeWaitTimer) { clearTimer(entry.routeWaitTimer); entry.routeWaitTimer = null; }
    if (entry.discoveryTimer) { clearTimer(entry.discoveryTimer); entry.discoveryTimer = null; }
    if (entry.sliderWatchTimer) { clearInt(entry.sliderWatchTimer); entry.sliderWatchTimer = null; }
    if (entry.autoQueryTimer) { clearTimer(entry.autoQueryTimer); entry.autoQueryTimer = null; }
    if (entry.autoQueryKickTimer) { clearTimer(entry.autoQueryKickTimer); entry.autoQueryKickTimer = null; }
  }

  async function closeInspection(id, options = {}) {
    if (!options.keepEpoch) inspectorEpochs.set(id, (inspectorEpochs.get(id) || 0) + 1);
    let closedEntry = null;
    const closeActive = async () => {
      const active = inspectors.get(id);
      if (!active) return;
      inspectors.delete(id);
      clearEntryTimers(active);
      if (!closedEntry) closedEntry = active;
      try { await active.browser.close(); } catch {}
    };
    // 先关闭已登记浏览器，让正在进行的 page.goto 立即中止，再等待 opening 结束。
    await closeActive();
    if (!options.skipWaitOpening) {
      const pendingOpening = openingInspectors.get(id);
      if (pendingOpening) {
        await pendingOpening.catch(() => {});
      }
    }
    await closeActive();
    if (closedEntry && options.markRouteStopped && closedEntry.isRouteDiscovery) {
      await mutateProfiles(profiles => {
        const saved = profiles.find(item => item.id === id);
        if (!saved || !saved.routeDiscovery || saved.routeDiscovery.verifiedAt) return false;
        if (closedEntry.expectedEntry && entryKey(saved) !== closedEntry.expectedEntry) return false;
        if (closedEntry.expectedAccount && accountKey(saved) !== closedEntry.expectedAccount) return false;
        saved.routeDiscovery = { ...saved.routeDiscovery, status: '识别已停止', message: '浏览器已关闭，尚未记录到选课查询；请重新识别后在选课页点一次查询。', updatedAt: new Date(now()).toISOString() };
        return true;
      }).catch(() => {});
    }
  }

  function updateTemplateCapture(profileId, value, guard) {
    return mutateProfiles(profiles => {
      const profile = profiles.find(item => item.id === profileId);
      if (!profile) return false;
      if (guard && (inspectors.get(profileId) !== guard.entry ||
          entryKey(profile) !== guard.expectedEntry || accountKey(profile) !== guard.expectedAccount)) return false;
      if (profile.templateCapture && profile.templateCapture.status === '已记录' && value.status !== '已记录') return false;
      profile.templateCapture = { ...(profile.templateCapture || {}), ...value, updatedAt: new Date(now()).toISOString() };
      if (value.status === '已记录') {
        profile.templateCapture.notice = '';
        profile.templateEntry = entryKey(profile);
        profile.templateAccount = normUser(profile.loginUsername);
        profile.sessionOrigin = siteOrigin(profile);
        profile.sessionAccount = normUser(profile.loginUsername);
        writeSessionMeta(profile);
        delete profile.precheck;
        if (profile.routeDiscovery && !profile.routeDiscovery.verifiedAt) delete profile.routeDiscovery;
      }
      return true;
    }).catch(() => false);
  }

  async function pageHasLoginForm(page) {
    for (const frame of page.frames()) {
      if (looksLikeLoginPage('', frame.url())) return true;
      try {
        // 不能用 Array.prototype.some：正方页面把它改写成回调 (index, element, array)。
        const found = await frame.evaluate(() => {
          const inputs = document.querySelectorAll('input[type="password"]');
          for (let i = 0; i < inputs.length; i++) {
            const element = inputs[i];
            if (element.isConnected && !element.disabled && String(element.type || '').toLowerCase() !== 'hidden') return true;
          }
          return false;
        });
        if (found) return true;
      } catch {}
    }
    return false;
  }

  async function readInspectionNotice(page) {
    if (!page || page.isClosed()) return '';
    const candidates = [];
    let frames = [];
    try { frames = page.frames(); } catch { return ''; }
    const mainFrame = typeof page.mainFrame === 'function' ? page.mainFrame() : null;
    for (let fi = 0; fi < frames.length; fi++) {
      try {
        if (frames[fi] !== mainFrame && typeof frames[fi].frameElement === 'function') {
          let frameVisible = true;
          try {
            const frameElement = await frames[fi].frameElement();
            if (frameElement) {
              frameVisible = await frameElement.evaluate(element => {
                if (!element || !element.isConnected) return false;
                let node = element;
                while (node && node.nodeType === 1) {
                  const style = window.getComputedStyle(node);
                  if (style.display === 'none' || style.visibility === 'hidden' ||
                      style.visibility === 'collapse' || Number(style.opacity) === 0) return false;
                  node = node.parentElement;
                }
                return element.getClientRects().length > 0;
              });
            }
          } catch {}
          if (!frameVisible) continue;
        }
        const found = await frames[fi].evaluate(() => {
          const isVisible = element => {
            if (!element || !element.isConnected) return false;
            let node = element;
            while (node && node.nodeType === 1) {
              const style = window.getComputedStyle(node);
              if (style.display === 'none' || style.visibility === 'hidden' ||
                  style.visibility === 'collapse' || Number(style.opacity) === 0) return false;
              node = node.parentElement;
            }
            return element.getClientRects().length > 0;
          };
          const selectors = [
            '#msg', '#tip', '#tsxx', '.msg', '.message', '.notice', '.alert', '.error', '.warning',
            '.tips', '.tip', '[role="alert"]', '.layui-layer-content', '.layui-layer-msg',
            '.toast', '.toast-message', '.el-message__content', '.ant-message-notice-content',
            '.swal2-html-container', '.modal-body', '.dialog-body', '.popup-content', '#popup_content'
          ];
          const picked = [];
          for (let selectorIndex = 0; selectorIndex < selectors.length; selectorIndex++) {
            let nodes;
            try { nodes = document.querySelectorAll(selectors[selectorIndex]); } catch { continue; }
            for (let nodeIndex = 0; nodeIndex < nodes.length; nodeIndex++) {
              const element = nodes[nodeIndex];
              if (!isVisible(element)) continue;
              const text = String(element.innerText || element.textContent || '');
              if (text.length >= 4 && text.length <= 1000) picked.push(text);
            }
          }
          let bodyText = '';
          if (document.body && isVisible(document.body)) {
            const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
            const startedBlocks = new Set();
            let nodeCount = 0;
            while (walker.nextNode() && nodeCount < 20000) {
              nodeCount++;
              const textNode = walker.currentNode;
              const parent = textNode.parentElement;
              if (!parent || !isVisible(parent)) continue;
              const value = String(textNode.nodeValue || '').trim();
              if (!value) continue;
              let block = parent;
              while (block && block !== document.body) {
                const display = window.getComputedStyle(block).display;
                if (display !== 'inline' && display !== 'contents') break;
                block = block.parentElement;
              }
              if (!block) block = document.body;
              if (!startedBlocks.has(block)) {
                startedBlocks.add(block);
                if (bodyText && !bodyText.endsWith('\n')) bodyText += '\n';
              }
              bodyText += value;
              if (bodyText.length >= 120000) {
                bodyText = bodyText.slice(0, 120000);
                break;
              }
            }
          }
          return { explicit: picked, bodyText };
        });
        if (found && Array.isArray(found.explicit)) {
          for (let i = 0; i < found.explicit.length; i++) candidates.push({ text: found.explicit[i], explicit: true });
        }
        if (found && found.bodyText) candidates.push({ text: found.bodyText, explicit: false });
      } catch {}
    }
    return schoolNotice.pickNotice(candidates);
  }

  function installSession(target, tempState, stateFile) {
    // 先撤销旧身份。中途断电或替换失败时留下 pending，下一次必须重新登录。
    writeSessionMeta(target, true);
    replaceFileSync(tempState, stateFile);
    writeSessionMeta(target);
    target.sessionOrigin = siteOrigin(target);
    target.sessionAccount = normUser(target.loginUsername);
  }

  function persistAuthenticatedInspectorSession(entry, profile, context, stateFile, selectionAvailable) {
    if (entry.sessionPersistPromise) return entry.sessionPersistPromise;
    let promise;
    promise = (async () => {
      const page = entry.page;
      if (!page || page.isClosed()) return false;
      const currentUrl = page.url();
      if (!/^https?:/i.test(currentUrl) || !sameOrigin(currentUrl, profile.base)) return false;
      if (await pageHasLoginForm(page)) {
        entry.loginFormSeen = true;
        return false;
      }
      const hadLoginStep = entry.loginFormSeen || Boolean(entry.lastLoginFill && entry.lastLoginFill.formDetected) || hasUsableSession(profile);
      if (!hadLoginStep || looksLikeLoginPage('', currentUrl)) return false;
      const available = typeof selectionAvailable === 'boolean' ? selectionAvailable : /\/xsxk\//.test(currentUrl);
      const pageNotice = /\/xsxk\//.test(currentUrl) ? await readInspectionNotice(page).catch(() => '') : '';
      const tempState = tempStatePath(stateFile, 'persist');
      let stateSaved = false;
      try { await context.storageState({ path: tempState }); stateSaved = true; } catch {}
      try {
        if (!stateSaved) return false;
        const applied = await mutateProfiles(profiles => {
          const target = profiles.find(item => item.id === profile.id);
          if (!target || inspectors.get(profile.id) !== entry || entryKey(target) !== entryKey(profile) || accountKey(target) !== accountKey(profile)) return false;
          installSession(target, tempState, stateFile);
          const ts = new Date(now()).toISOString();
          target.loginCheck = {
            status: '登录有效',
            message: pageNotice || (available ? '登录会话已保存，并已进入选课页面。' : '登录会话已保存；选课入口暂未开放。'),
            notice: pageNotice || '',
            pageChecked: true,
            selectionAvailable: available,
            checkedAt: ts
          };
          if (available === false && !hasCapturedTemplate(target)) {
            target.templateCapture = {
              ...(target.templateCapture || {}),
              status: '等待选课开放',
              message: pageNotice || '登录会话已保存；当前选课入口尚未开放，开放后进入选课页查询一次即可。',
              notice: pageNotice || '',
              updatedAt: ts
            };
          }
          const capturePatch = schoolNotice.staleNoticePatch(
            target.templateCapture,
            pageNotice,
            schoolNotice.templateFallbackMessage(target.templateCapture && target.templateCapture.status)
          );
          if (capturePatch) target.templateCapture = { ...target.templateCapture, ...capturePatch };
          return true;
        });
        if (applied) {
          profile.sessionOrigin = siteOrigin(profile);
          entry.loginSessionCaptured = true;
        }
        return applied;
      } finally {
        try { fs.rmSync(tempState, { force: true }); } catch {}
      }
    })().finally(() => {
      if (entry.sessionPersistPromise === promise) entry.sessionPersistPromise = null;
    });
    entry.sessionPersistPromise = promise;
    return promise;
  }

  async function attemptAutomaticQuery(entry, profile, page) {
    if (getHold(profile) || entry.autoQueryAttempted || hasCapturedTemplate(profile)) return;
    entry.autoQueryAttempted = true;
    const guard = {
      entry,
      expectedEntry: entry.expectedEntry || entryKey(profile),
      expectedAccount: entry.expectedAccount || accountKey(profile)
    };
    updateTemplateCapture(profile.id, { status: '正在尝试自动查询' }, guard);
    try {
      await page.waitForLoadState('domcontentloaded', { timeout: 15000 }).catch(() => {});
      await page.waitForTimeout(1200);
      if (getHold(profile) || entry.verifying || inspectors.get(profile.id) !== entry) return;
      const clicked = await page.evaluate(() => {
        const candidates = document.querySelectorAll('button,input[type="button"],input[type="submit"],a,[role="button"]');
        for (let i = 0; i < candidates.length; i++) {
          const element = candidates[i];
          const text = String(element.innerText || element.value || element.getAttribute('aria-label') || '').replace(/\s+/g, '');
          if (/^(查询|查询课程|查找)$/.test(text) && !element.disabled && element.getClientRects().length > 0) { element.click(); return true; }
        }
        return false;
      });
      if (!clicked) {
        const notice = await readInspectionNotice(page).catch(() => '');
        if (inspectors.get(profile.id) !== entry) return;
        updateTemplateCapture(profile.id, {
          status: '需要手动查询',
          message: notice || '没有找到可点击的“查询”按钮，请在选课页面手动点一次查询。',
          notice
        }, guard);
        return;
      }
      updateTemplateCapture(profile.id, { status: '已自动点击查询，等待记录' }, guard);
      if (entry.autoQueryTimer) clearTimer(entry.autoQueryTimer);
      const timeout = setTimer(async () => {
        entry.autoQueryTimer = null;
        try {
          if (inspectors.get(profile.id) !== entry) return;
          const current = listProfiles().find(item => item.id === profile.id);
          if (current && entryKey(current) === guard.expectedEntry && accountKey(current) === guard.expectedAccount && !hasCapturedTemplate(current)) {
            const notice = await readInspectionNotice(page).catch(() => '');
            if (inspectors.get(profile.id) !== entry) return;
            const latest = listProfiles().find(item => item.id === profile.id);
            if (latest && entryKey(latest) === guard.expectedEntry && accountKey(latest) === guard.expectedAccount && !hasCapturedTemplate(latest)) {
              updateTemplateCapture(profile.id, {
                status: '需要手动查询',
                message: notice || '自动查询没有记录到课程请求，请在选课页面手动点一次查询。',
                notice
              }, guard);
            }
          }
        } catch {}
      }, 8000);
      if (timeout && timeout.unref) timeout.unref();
      entry.autoQueryTimer = timeout;
    } catch {
      if (inspectors.get(profile.id) !== entry) return;
      const notice = await readInspectionNotice(page).catch(() => '');
      if (inspectors.get(profile.id) !== entry) return;
      updateTemplateCapture(profile.id, {
        status: '需要手动查询',
        message: notice || '自动查询未完成，请在选课页面手动点一次查询。',
        notice
      }, guard);
    }
  }

  function emptyLoginFill() {
    return { attempted: false, filled: false, submitted: false, formDetected: false, captchaDetected: false };
  }

  async function fillSavedLogin(page, profile, options = {}) {
    const username = hasUsableCredentials(profile) ? String(profile.loginUsername || '').trim() : '';
    const password = hasUsableCredentials(profile) ? String(profile.loginPassword || '') : '';
    if (!username || !password) return emptyLoginFill();
    const maxAttempts = Math.max(1, Math.min(180, Number(options.maxAttempts) || 16));
    const autoSubmit = Boolean(options.autoSubmit);
    const loginText = String.fromCharCode(0x767b, 0x5f55);
    let formDetected = false;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      if (getHold(profile)) return emptyLoginFill();
      let loginFrame = null;
      for (const frame of page.frames()) {
        if (!sameOrigin(frame.url(), profile.base)) continue;
        try {
          const result = await frame.evaluate(({ username, password }) => {
            const visible = element => Boolean(element && !element.disabled && element.getClientRects().length);
            const usable = element => Boolean(element && element.isConnected && !element.disabled && String(element.type || '').toLowerCase() !== 'hidden');
            const pick = selectors => {
              const candidates = [];
              for (const selector of selectors) {
                const matches = document.querySelectorAll(selector);
                for (let i = 0; i < matches.length; i++) candidates.push(matches[i]);
              }
              for (const candidate of candidates) if (visible(candidate)) return candidate;
              for (const candidate of candidates) if (usable(candidate)) return candidate;
              return null;
            };
            const passwordInput = pick([
              '#mm', '#password', '#pwd', '#passWord',
              'input[autocomplete="current-password"]', 'input[type="password"]',
              'input[name*="password" i]', 'input[name*="pwd" i]',
              'input[id*="password" i]', 'input[id*="pwd" i]'
            ]);
            // 只统计可见且可用的密码框；同样不能用被正方改写的 Array.prototype.filter。
            const rawPasswords = document.querySelectorAll('input[type="password"]');
            let visiblePasswordCount = 0;
            for (let pi = 0; pi < rawPasswords.length; pi++) {
              if (usable(rawPasswords[pi]) && visible(rawPasswords[pi])) visiblePasswordCount++;
            }
            if (passwordInput && (!visible(passwordInput) || visiblePasswordCount > 1)) return { filled: false, formDetected: true };
            let usernameInput = pick([
              'input[name="yhm"]', 'input[name="username"]', 'input[name="userName"]',
              'input[id="yhm"]', 'input[id="username"]', 'input[id="userName"]', 'input[id="account"]',
              'input[autocomplete="username"]', 'input[name*="username" i]', 'input[id*="username" i]',
              'input[name*="account" i]', 'input[id*="account" i]',
              'input[placeholder*="用户名"]', 'input[placeholder*="账号"]', 'input[placeholder*="学号"]',
              'input[type="text"]', 'input[type="tel"]', 'input:not([type]):not([disabled])'
            ]);
            if (!usernameInput) {
              const allInputs = document.querySelectorAll('input');
              for (let ii = 0; ii < allInputs.length; ii++) {
                const element = allInputs[ii];
                const type = String(element.type || '').toLowerCase();
                const identity = String(element.name || '') + ' ' + String(element.id || '') + ' ' + String(element.placeholder || '');
                const excluded = type === 'hidden' || type === 'password' || type === 'submit' || type === 'button' || type === 'checkbox' || type === 'radio';
                if (usable(element) && !excluded && !/(验证码|yzm|captcha)/i.test(identity)) { usernameInput = element; break; }
              }
            }
            if (!passwordInput || !usernameInput) return { filled: false, formDetected: Boolean(passwordInput) };
            const setValue = (input, value) => {
              const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
              if (descriptor && descriptor.set) descriptor.set.call(input, value); else input.value = value;
              input.dispatchEvent(new Event('input', { bubbles: true }));
              input.dispatchEvent(new Event('change', { bubbles: true }));
              input.dispatchEvent(new Event('blur', { bubbles: true }));
            };
            setValue(usernameInput, username);
            setValue(passwordInput, password);
            return { filled: true, formDetected: true };
          }, { username, password });
          formDetected = formDetected || result.formDetected;
          if (result.filled) { loginFrame = frame; break; }
        } catch {}
      }
      if (!loginFrame) {
        if (attempt > 0 && page.frames().some(frame => /\/xsxk\//.test(frame.url()))) break;
        await page.waitForTimeout(420);
        continue;
      }
      await page.waitForTimeout(520);
      try {
        const captchaDetected = await loginFrame.evaluate(() => {
          const visible = element => Boolean(element && !element.disabled && element.getClientRects().length);
          const selectors = [
            '#yzm', 'input[name*="yzm"]', 'input[id*="yzm"]',
            'input[placeholder*="验证码"]', 'input[name*="captcha" i]', 'input[id*="captcha" i]'
          ];
          for (let i = 0; i < selectors.length; i++) if (visible(document.querySelector(selectors[i]))) return true;
          return false;
        });
        if (captchaDetected || !autoSubmit) {
          return { attempted: true, filled: true, submitted: false, formDetected: true, captchaDetected };
        }
        const submitted = await loginFrame.evaluate(loginText => {
          const visible = element => Boolean(element && !element.disabled && element.getClientRects().length);
          const controls = document.querySelectorAll('button,input[type="submit"],input[type="button"],a[role="button"]');
          let submit = null;
          for (let i = 0; i < controls.length; i++) {
            const element = controls[i];
            const text = String(element.innerText || element.value || element.getAttribute('aria-label') || '').replace(/\s+/g, '');
            if (visible(element) && (text === loginText || /^login$/i.test(text))) { submit = element; break; }
          }
          if (submit) { submit.click(); return true; }
          const form = document.querySelector('form');
          if (form && typeof form.requestSubmit === 'function') { form.requestSubmit(); return true; }
          return false;
        }, loginText);
        return { attempted: true, filled: true, submitted, formDetected: true, captchaDetected: false };
      } catch {}
      return { attempted: true, filled: true, submitted: false, formDetected: true, captchaDetected: false };
    }
    return { attempted: true, filled: false, submitted: false, formDetected, captchaDetected: false };
  }

  function beginSavedLoginFill(entry, page, profile, options = {}) {
    if (entry.loginFillPromise) return entry.loginFillPromise;
    let promise;
    promise = fillSavedLogin(page, profile, options)
      .then(result => {
        entry.lastLoginFill = result;
        if (result.formDetected) entry.loginFormSeen = true;
        return result;
      })
      .finally(() => {
        if (entry.loginFillPromise === promise) entry.loginFillPromise = null;
      });
    entry.loginFillPromise = promise;
    return promise;
  }

  function friendlyPageOpenWarning(error) {
    const message = String(error && error.message || error || '');
    if (/TIMED_OUT|Timeout/i.test(message)) {
      return '页面已打开，但连接教务系统超时。请确认校园网或 VPN 可用，在页面中刷新后再点击“启动”重试自动填充。';
    }
    if (/NAME_NOT_RESOLVED|ENOTFOUND/i.test(message)) {
      return '页面已打开，但暂时无法解析教务系统地址。请检查网络连接后刷新页面，再点击“启动”重试。';
    }
    if (/CONNECTION_REFUSED|ECONNREFUSED/i.test(message)) {
      return '页面已打开，但教务系统拒绝连接。请稍后刷新页面，再点击“启动”重试。';
    }
    return '页面已打开，但暂时无法连接教务系统。请检查网络后刷新页面，再点击“启动”重试。';
  }

  async function navigateWithSavedLogin(entry, profile, targetUrl) {
    const page = entry.page;
    const hasCredentials = hasUsableCredentials(profile) && Boolean(String(profile.loginUsername || '').trim() && String(profile.loginPassword || ''));
    const navigation = await page.goto(targetUrl, { timeout: 45000, waitUntil: 'domcontentloaded' })
      .then(() => ({ ok: true, warning: '' }))
      .catch(error => ({ ok: false, warning: friendlyPageOpenWarning(error) }));
    let loginFill = entry.lastLoginFill || emptyLoginFill();
    if (hasCredentials && navigation.ok) {
      loginFill = await beginSavedLoginFill(entry, page, profile, { maxAttempts: 36, autoSubmit: false });
    } else if (hasCredentials) {
      beginSavedLoginFill(entry, page, profile, { maxAttempts: 180, autoSubmit: false }).catch(() => {});
    }
    entry.navigationWarning = navigation.warning;
    return { warning: navigation.warning, loginFill };
  }

  function loginFillResult(loginFill) {
    return {
      loginAutoFilled: loginFill.filled,
      loginAutoSubmitted: loginFill.submitted,
      loginCaptchaDetected: loginFill.captchaDetected,
      loginHint: loginFill.formDetected && !loginFill.filled ? '\u8fd9\u4e2a\u6559\u52a1\u767b\u5f55\u9875\u672a\u8bc6\u522b\u5230\u5e10\u53f7\u8f93\u5165\u6846\uff0c\u8bf7\u624b\u52a8\u767b\u5f55\u3002' : ''
    };
  }

  function prepareCapturedTemplates(profile, templates, query, overwriteCtx) {
    const store = templates && typeof templates === 'object' ? templates : {};
    if (store.query && String(store.query.kklxdm || '') !== String(query.kklxdm || '')) {
      delete store.ctx;
      delete store.submit;
      delete store.xkkz;
    }
    store.query = { ...query };
    if (query.bh_id && (overwriteCtx || !store.ctx)) store.ctx = { ...query };
    if (query.xkkz_id) store.xkkz = String(query.xkkz_id);
    store.capturedAt = new Date(now()).toISOString();
    return store;
  }

  function watchInspection(entry, profile, page) {
    verification.watch(page, profile.base, () => {
      if (inspectors.get(profile.id) !== entry) return;
      entry.verifying = true;
      scheduleInspectionAutopilot(entry, profile, page);
    });
  }

  function observeInspection(entry, profile, response) {
    if (getHold(profile)) return;
    protection.inspectLoginResponse(response, profile.base).then(async kind => {
      if (inspectors.get(profile.id) !== entry || getHold(profile)) return;
      if (kind === 'verification') {
        entry.verifying = true;
        scheduleInspectionAutopilot(entry, profile, entry.page);
      } else if (kind) pauseRestricted(profile, kind);
      else if (entry.verifying && sameOrigin(response.url(), profile.base) &&
          new URL(response.url()).pathname === '/xsxk/zzxkyzb_cxZzxkYzbPartDisplay.html' &&
          verification.courseList(response.status(), await response.json()) &&
          !await entry.page.evaluate(verification.visible, false)) entry.verifying = false;
    }).catch(() => {});
  }

  async function otherVerificationVisible(page) {
    let hidMain = false;
    const touchedFrames = [];
    const hiddenFrameHandles = [];
    try {
      hidMain = await page.evaluate(() => {
        const boxes = document.querySelectorAll('.zfdun_container');
        for (let i = 0; i < boxes.length; i++) {
          const box = boxes[i];
          if (box.hasAttribute('data-course-zfdun-hidden')) continue;
          box.setAttribute('data-course-zfdun-hidden', box.style.display || '');
          box.style.display = 'none';
        }
        return boxes.length > 0;
      });
      if (typeof page.frames === 'function') {
        const mainFrame = typeof page.mainFrame === 'function' ? page.mainFrame() : null;
        const pageUrl = typeof page.url === 'function' ? page.url() : '';
        const frames = page.frames();
        // 按深度从深到浅处理，确保嵌套同源纯 zfdun iframe 在父 frame 复查前已被临时隐藏。
        const sameOriginFrames = [];
        for (let i = 0; i < frames.length; i++) {
          const frame = frames[i];
          if (!frame || frame === mainFrame) continue;
          if (typeof frame.isDetached === 'function' && frame.isDetached()) continue;
          let chainSame = true;
          let cur = frame;
          let depth = 0;
          while (cur && cur !== mainFrame && depth < 16) {
            if (typeof cur.isDetached === 'function' && cur.isDetached()) { chainSame = false; break; }
            if (!sameOrigin(cur.url(), pageUrl)) { chainSame = false; break; }
            cur = typeof cur.parentFrame === 'function' ? cur.parentFrame() : null;
            depth++;
          }
          if (!chainSame || (mainFrame && cur !== mainFrame)) continue;
          sameOriginFrames.push({ frame, depth });
        }
        sameOriginFrames.sort((a, b) => b.depth - a.depth);
        for (let i = 0; i < sameOriginFrames.length; i++) {
          const frame = sameOriginFrames[i].frame;
          let hidInFrame = false;
          try {
            hidInFrame = await frame.evaluate(() => {
              const boxes = document.querySelectorAll('.zfdun_container');
              for (let j = 0; j < boxes.length; j++) {
                const box = boxes[j];
                if (box.hasAttribute('data-course-zfdun-hidden')) continue;
                box.setAttribute('data-course-zfdun-hidden', box.style.display || '');
                box.style.display = 'none';
              }
              return boxes.length > 0;
            });
          } catch { continue; }
          if (!hidInFrame) continue;
          touchedFrames.push(frame);
          const innerOther = await frame.evaluate(verification.visible, false).catch(() => true);
          if (innerOther) return true;
          if (typeof frame.frameElement === 'function') {
            let handle = null;
            try {
              handle = await frame.frameElement();
              if (handle) {
                const didHide = await handle.evaluate(el => {
                  if (!el || el.hasAttribute('data-course-zfdun-hidden')) return false;
                  el.setAttribute('data-course-zfdun-hidden', el.style.display || '');
                  el.style.display = 'none';
                  return true;
                });
                if (didHide) hiddenFrameHandles.push(handle);
                else if (typeof handle.dispose === 'function') await handle.dispose();
                handle = null;
              }
            } catch {
              if (handle && typeof handle.dispose === 'function') {
                try { await handle.dispose(); } catch {}
              }
            }
          }
        }
      }
      return await page.evaluate(verification.visible, false);
    } catch {
      return true;
    } finally {
      for (let i = 0; i < hiddenFrameHandles.length; i++) {
        const handle = hiddenFrameHandles[i];
        try {
          await handle.evaluate(el => {
            if (!el || !el.hasAttribute('data-course-zfdun-hidden')) return;
            el.style.display = el.getAttribute('data-course-zfdun-hidden') || '';
            el.removeAttribute('data-course-zfdun-hidden');
          });
        } catch {}
        try { if (typeof handle.dispose === 'function') await handle.dispose(); } catch {}
      }
      for (let i = 0; i < touchedFrames.length; i++) {
        try {
          await touchedFrames[i].evaluate(() => {
            const boxes = document.querySelectorAll('[data-course-zfdun-hidden]');
            for (let j = 0; j < boxes.length; j++) {
              const box = boxes[j];
              box.style.display = box.getAttribute('data-course-zfdun-hidden') || '';
              box.removeAttribute('data-course-zfdun-hidden');
            }
          });
        } catch {}
      }
      if (hidMain) {
        try {
          await page.evaluate(() => {
            const boxes = document.querySelectorAll('[data-course-zfdun-hidden]');
            for (let i = 0; i < boxes.length; i++) {
              const box = boxes[i];
              box.style.display = box.getAttribute('data-course-zfdun-hidden') || '';
              box.removeAttribute('data-course-zfdun-hidden');
            }
          });
        } catch {}
      }
    }
  }

  const inspectionAutopilot = inspectorSlider.createInspectionAutopilot({
    slider: sliderLib,
    inspectors,
    isHold: profile => Boolean(getHold(profile)),
    sameOrigin,
    pageHasLoginForm,
    fillSavedLogin,
    emptyLoginFill,
    verificationVisible: page => otherVerificationVisible(page),
    log: (id, msg, level) => sliderLog(id, msg, level)
  });

  function clickInspectionQuery(page) { return inspectionAutopilot.clickQuery(page); }
  function inspectionSliderPresent(page) { return inspectionAutopilot.sliderPresent(page); }
  function scheduleInspectionAutopilot(entry, profile, page) { return inspectionAutopilot.schedule(entry, profile, page); }
  function installInspectionSliderWatch(entry, profile) { inspectionAutopilot.installWatch(entry, profile); }

  async function openSelectionPageInternal(profile) {
    const expectedEntry = entryKey(profile);
    const expectedAccount = accountKey(profile);
    const epoch = inspectorEpochs.get(profile.id) || 0;
    const currentProfile = listProfiles().find(item => item.id === profile.id);
    if (!currentProfile || entryKey(currentProfile) !== expectedEntry || accountKey(currentProfile) !== expectedAccount) {
      throw new Error('选课地址或账号已变更，请重新点击“启动”。');
    }
    const existing = inspectors.get(profile.id);
    if (existing) {
      if (existing.page && !existing.page.isClosed()) {
        try { await existing.page.bringToFront(); } catch {}
        if (!/^https?:/i.test(existing.page.url())) {
          const reopened = await navigateWithSavedLogin(existing, profile, selectionPageUrl(profile));
          return { opened: true, alreadyOpen: true, warning: reopened.warning, ...loginFillResult(reopened.loginFill) };
        }
        const loginFill = await beginSavedLoginFill(existing, existing.page, profile, { maxAttempts: 36, autoSubmit: false });
        const warning = existing.navigationWarning || '';
        existing.navigationWarning = '';
        return { opened: true, alreadyOpen: true, warning, ...loginFillResult(loginFill) };
      }
      await callCloseInspection(profile.id, { skipWaitOpening: true, keepEpoch: true });
    }
    const stateFile = path.join(runtimeDir(profile), 'state.json');
    fs.mkdirSync(runtimeDir(profile), { recursive: true });
    const browser = await getPlaywright().chromium.launch(localBrowserLaunchOptions());
    if (isClosing()) {
      try { await browser.close(); } catch {}
      throw new Error('控制台正在关闭，无法打开检查窗口。');
    }
    const currentAfterLaunch = listProfiles().find(item => item.id === profile.id);
    if ((inspectorEpochs.get(profile.id) || 0) !== epoch || !currentAfterLaunch ||
        entryKey(currentAfterLaunch) !== expectedEntry || accountKey(currentAfterLaunch) !== expectedAccount) {
      try { await browser.close(); } catch {}
      throw new Error('选课地址或账号已变更，请重新点击“启动”。');
    }
    const entry = { browser, page: null, expectedEntry, expectedAccount, autoQueryAttempted: false, autoQueryTimer: null, autoQueryKickTimer: null, loginFillPromise: null, sessionPersistPromise: null, loginFormSeen: false, loginSessionCaptured: false, lastLoginFill: emptyLoginFill(), navigationWarning: '' };
    inspectors.set(profile.id, entry);
    browser.on('disconnected', () => {
      if (inspectors.get(profile.id) === entry) inspectors.delete(profile.id);
      clearEntryTimers(entry);
    });
    try {
      const context = await browser.newContext(hasUsableSession(profile) ? { storageState: stateFile } : {});
      const page = await context.newPage();
      entry.page = page;
      installInspectionSliderWatch(entry, profile);
      watchInspection(entry, profile, page);
      page.on('domcontentloaded', () => {
        if (inspectors.get(profile.id) !== entry) return;
        beginSavedLoginFill(entry, page, profile, { maxAttempts: 24, autoSubmit: false }).catch(() => {});
        const sessionTimer = setTimer(() => persistAuthenticatedInspectorSession(entry, profile, context, stateFile).catch(() => {}), 900);
        if (sessionTimer && sessionTimer.unref) sessionTimer.unref();
        const sliderTimer = setTimer(() => scheduleInspectionAutopilot(entry, profile, page), 150);
        if (sliderTimer && sliderTimer.unref) sliderTimer.unref();
      });
      let lastSessionSave = 0;
      const persistLoginSession = () => {
        if (now() - lastSessionSave < 800) return;
        lastSessionSave = now();
        persistAuthenticatedInspectorSession(entry, profile, context, stateFile, true).catch(() => {});
      };
      page.on('framenavigated', frame => {
        if (inspectors.get(profile.id) !== entry) return;
        if (frame === page.mainFrame() && sameOrigin(frame.url(), profile.base) && /\/xsxk\//.test(frame.url())) {
          persistLoginSession();
          if (!hasCapturedTemplate(profile)) {
            if (entry.autoQueryKickTimer) clearTimer(entry.autoQueryKickTimer);
            const qt = setTimer(() => {
              entry.autoQueryKickTimer = null;
              if (inspectors.get(profile.id) !== entry) return;
              attemptAutomaticQuery(entry, profile, page);
            }, 200);
            if (qt && qt.unref) qt.unref();
            entry.autoQueryKickTimer = qt;
          }
        }
      });
      page.on('response', response => {
        observeInspection(entry, profile, response);
        if (sameOrigin(response.url(), profile.base) && /\/xsxk\//.test(response.url()) && response.ok()) persistLoginSession();
        else if (entry.loginFormSeen && response.ok() && sameOrigin(response.url(), profile.base)) {
          const sessionTimer = setTimer(() => persistAuthenticatedInspectorSession(entry, profile, context, stateFile).catch(() => {}), 500);
          if (sessionTimer && sessionTimer.unref) sessionTimer.unref();
        }
      });
      context.on('request', async request => {
        try {
          if (inspectors.get(profile.id) !== entry) return;
          if (!sameOrigin(request.url(), profile.base) || !/PartDisplay/.test(request.url()) || !request.postData()) return;
          const query = requestParams.qsParse(request.postData());
          const expected = entryKey(profile);
          const tempState = tempStatePath(stateFile, 'capture');
          let stateSaved = false;
          try { await context.storageState({ path: tempState }); stateSaved = true; } catch {}
          try {
            await mutateProfiles(profiles => {
              const saved = profiles.find(item => item.id === profile.id);
              if (!saved || inspectors.get(profile.id) !== entry || entryKey(saved) !== expected || accountKey(saved) !== expectedAccount) return false;
              const templatesFile = path.join(runtimeDir(saved), 'templates.json');
              const templates = hasCapturedTemplate(saved) ? (readJson(templatesFile, {}) || {}) : {};
              prepareCapturedTemplates(saved, templates, query, false);
              templates._meta = { origin: siteOrigin(saved), usernameHash: accountHash(saved), updatedAt: new Date(now()).toISOString() };
              writeJson(templatesFile, templates);
              if (stateSaved) installSession(saved, tempState, stateFile);
              if (entry.autoQueryTimer) { clearTimer(entry.autoQueryTimer); entry.autoQueryTimer = null; }
              if (entry.autoQueryKickTimer) { clearTimer(entry.autoQueryKickTimer); entry.autoQueryKickTimer = null; }
              saved.templateEntry = entryKey(saved);
              saved.templateAccount = normUser(saved.loginUsername);
              saved.templateCapture = { status: '已记录', message: '已自动记录选课页面的查询参数。', notice: '', updatedAt: new Date(now()).toISOString() };
              delete saved.precheck;
              if (saved.routeDiscovery && !saved.routeDiscovery.verifiedAt) delete saved.routeDiscovery;
              return true;
            });
          } finally {
            try { fs.rmSync(tempState, { force: true }); } catch {}
          }
        } catch {}
      });
      const opened = await navigateWithSavedLogin(entry, profile, selectionPageUrl(profile));
      let warning = opened.warning;
      const loginFill = opened.loginFill;
      try {
        const finalUrl = new URL(page.url());
        const finalCode = finalUrl.searchParams.get('gnmkdm');
        if (finalUrl.pathname.includes('/xsxk/') && finalCode && (finalUrl.pathname !== profile.indexPath || finalCode !== profile.gnmkdm)) {
          warning = '学校当前选课页面的路径或功能代码与已保存记录不同。请点击“重新识别选课入口”，进入该页面后再点一次查询。';
        }
      } catch {}
      return { opened: true, warning, ...loginFillResult(loginFill) };
    } catch (error) {
      await callCloseInspection(profile.id, { skipWaitOpening: true });
      throw error;
    }
  }

  async function openSelectionPage(profile) {
    if (isClosing()) throw new Error('控制台正在关闭，无法打开检查窗口。');
    if (getHold(profile)) throw new Error(holdLabel(getHold(profile)));
    const pending = openingInspectors.get(profile.id);
    if (pending) {
      const result = await pending;
      return { ...result, opened: true, alreadyOpen: true };
    }
    const opening = openSelectionPageInternal(profile);
    openingInspectors.set(profile.id, opening);
    try {
      return await opening;
    } finally {
      openingInspectors.delete(profile.id);
    }
  }

  function assertDiscoveryIdle(id) {
    if (isTaskActive(id)) {
      throw Object.assign(new Error('该账号正在运行或排队中，请先停止任务后再重新识别选课入口。'), { statusCode: 409 });
    }
  }

  async function discoverSelectionRoute(profile) {
    if (isClosing()) throw new Error('控制台正在关闭，无法识别入口。');
    if (getHold(profile)) throw new Error(holdLabel(getHold(profile)));
    await callCloseInspection(profile.id);
    assertDiscoveryIdle(profile.id);
    const epoch = inspectorEpochs.get(profile.id) || 0;
    const expectedEntry = entryKey(profile);
    const expectedAccount = accountKey(profile);
    const currentProfile = listProfiles().find(item => item.id === profile.id);
    if (!currentProfile || entryKey(currentProfile) !== expectedEntry || accountKey(currentProfile) !== expectedAccount) {
      throw new Error('选课地址或账号已变更，请重新识别选课入口。');
    }
    const marked = await mutateProfiles(profiles => {
      assertDiscoveryIdle(profile.id);
      const savedProfile = profiles.find(item => item.id === profile.id);
      if (!savedProfile || entryKey(savedProfile) !== expectedEntry || accountKey(savedProfile) !== expectedAccount) return false;
      savedProfile.routeDiscovery = { status: '等待真实选课查询', startedAt: new Date(now()).toISOString() };
      return true;
    });
    if (!marked) throw new Error('选课地址或账号已变更，请重新识别选课入口。');
    if (isClosing()) throw new Error('控制台正在关闭，无法识别入口。');
    let resolveOpening;
    const openingToken = new Promise(r => { resolveOpening = r; });
    openingInspectors.set(profile.id, openingToken);
    const releaseOpening = () => {
      if (openingInspectors.get(profile.id) === openingToken) openingInspectors.delete(profile.id);
      if (resolveOpening) { const fn = resolveOpening; resolveOpening = null; fn(); }
    };
    let discoveryError = null;
    try {
      const stateFile = path.join(runtimeDir(profile), 'state.json');
      fs.mkdirSync(runtimeDir(profile), { recursive: true });
      let routeWaitTimer = null;
      let discoveryTimer = null;
      let entry = null;
      const clearDiscoveryTimers = () => {
        if (routeWaitTimer) { clearTimer(routeWaitTimer); routeWaitTimer = null; }
        if (discoveryTimer) { clearTimer(discoveryTimer); discoveryTimer = null; }
        if (entry) { entry.routeWaitTimer = null; entry.discoveryTimer = null; }
      };
      let browser = null;
      try {
        assertDiscoveryIdle(profile.id);
        browser = await getPlaywright().chromium.launch(localBrowserLaunchOptions());
        assertDiscoveryIdle(profile.id);
        if (isClosing()) {
          try { await browser.close(); } catch {}
          throw new Error('控制台正在关闭，无法识别入口。');
        }
        const currentAfterLaunch = listProfiles().find(item => item.id === profile.id);
        if ((inspectorEpochs.get(profile.id) || 0) !== epoch || !currentAfterLaunch ||
            entryKey(currentAfterLaunch) !== expectedEntry || accountKey(currentAfterLaunch) !== expectedAccount) {
          try { await browser.close(); } catch {}
          throw new Error('选课地址或账号已变更，请重新识别选课入口。');
        }
        entry = { browser, page: null, expectedEntry, expectedAccount, loginFillPromise: null, sessionPersistPromise: null, loginFormSeen: false, loginSessionCaptured: false, lastLoginFill: emptyLoginFill(), navigationWarning: '', routeWaitTimer: null, discoveryTimer: null, isRouteDiscovery: true };
        inspectors.set(profile.id, entry);
        browser.on('disconnected', () => {
          const isCurrent = inspectors.get(profile.id) === entry;
          if (isCurrent) inspectors.delete(profile.id);
          clearDiscoveryTimers();
          if (!isCurrent) return;
          mutateProfiles(profiles => {
            const saved = profiles.find(item => item.id === profile.id);
            if (!saved || entryKey(saved) !== expectedEntry || accountKey(saved) !== expectedAccount || !saved.routeDiscovery || saved.routeDiscovery.verifiedAt) return false;
            saved.routeDiscovery = { ...saved.routeDiscovery, status: '识别已停止', message: '浏览器已关闭，尚未记录到选课查询；请重新识别后在选课页点一次查询。', updatedAt: new Date(now()).toISOString() };
            return true;
          }).catch(() => {});
        });
        discoveryTimer = setTimer(() => {
          discoveryTimer = null;
          if (entry) entry.discoveryTimer = null;
          if (inspectors.get(profile.id) !== entry) return;
          mutateProfiles(profiles => {
            const saved = profiles.find(item => item.id === profile.id);
            if (!saved || entryKey(saved) !== expectedEntry || accountKey(saved) !== expectedAccount || !saved.routeDiscovery || saved.routeDiscovery.verifiedAt) return false;
            if (saved.routeDiscovery.status !== '等待真实选课查询') return false;
            saved.routeDiscovery = { ...saved.routeDiscovery, status: '识别已超时', message: '选课入口识别已超时，请重新点击“重新识别选课入口”，并在打开的窗口里进入选课页点一次查询。', updatedAt: new Date(now()).toISOString() };
            return true;
          }).catch(() => {});
        }, ROUTE_DISCOVERY_TIMEOUT_MS);
        if (discoveryTimer && discoveryTimer.unref) discoveryTimer.unref();
        entry.discoveryTimer = discoveryTimer;
        const context = await browser.newContext(hasUsableSession(profile) ? { storageState: stateFile } : {});
        const page = await context.newPage();
        entry.page = page;
        installInspectionSliderWatch(entry, profile);
        let discovered = false;
        let candidate = null;
        const recordRoute = url => {
          let target;
          try { target = new URL(url); } catch { return; }
          if (!sameOrigin(url, profile.base)) return;
          const code = target.searchParams.get('gnmkdm');
          if (!code || !target.pathname.includes('/xsxk/')) return;
          candidate = { indexPath: target.pathname, gnmkdm: code };
        };
        const armRouteWait = () => {
          if (!candidate || routeWaitTimer) return;
          routeWaitTimer = setTimer(async () => {
            routeWaitTimer = null;
            if (entry) entry.routeWaitTimer = null;
            if (inspectors.get(profile.id) !== entry) return;
            const notice = await readInspectionNotice(entry.page || page).catch(() => '');
            mutateProfiles(profiles => {
              const saved = profiles.find(item => item.id === profile.id);
              if (!saved || entryKey(saved) !== expectedEntry || accountKey(saved) !== expectedAccount || !saved.routeDiscovery || saved.routeDiscovery.verifiedAt || saved.routeDiscovery.status !== '等待真实选课查询') return false;
              saved.routeDiscovery = {
                ...saved.routeDiscovery,
                status: '需要手动查询',
                message: notice || '已进入选课页，但尚未记录到课程查询；请点一次查询。',
                notice,
                updatedAt: new Date(now()).toISOString()
              };
              return true;
            }).catch(() => {});
          }, 15000);
          if (routeWaitTimer && routeWaitTimer.unref) routeWaitTimer.unref();
          if (entry) entry.routeWaitTimer = routeWaitTimer;
        };
        const autoQueryLanding = targetPage => {
          if (inspectors.get(profile.id) !== entry || discovered) return;
          const landing = targetPage.url();
          if (!sameOrigin(landing, profile.base) || !/\/xsxk\//.test(landing)) return;
          const queryTimer = setTimer(async () => {
            try {
              if (inspectors.get(profile.id) !== entry || discovered || targetPage.isClosed() || getHold(profile)) return;
              if (entry.verifying || await inspectionSliderPresent(targetPage)) return;
              if (targetPage.url() !== landing) return;
              if (now() - (entry.lastLandingQueryAt || 0) < 2000) return;
              entry.lastLandingQueryAt = now();
              await clickInspectionQuery(targetPage);
            } catch {}
          }, 900);
          if (queryTimer && queryTimer.unref) queryTimer.unref();
        };
        const attachPage = targetPage => {
          watchInspection(entry, profile, targetPage);
          if (targetPage === page) {
            targetPage.on('domcontentloaded', () => {
              if (inspectors.get(profile.id) !== entry) return;
              beginSavedLoginFill(entry, targetPage, profile, { maxAttempts: 24, autoSubmit: false }).catch(() => {});
              const sessionTimer = setTimer(() => persistAuthenticatedInspectorSession(entry, profile, context, stateFile).catch(() => {}), 900);
              if (sessionTimer && sessionTimer.unref) sessionTimer.unref();
              const sliderTimer = setTimer(() => scheduleInspectionAutopilot(entry, profile, targetPage), 150);
              if (sliderTimer && sliderTimer.unref) sliderTimer.unref();
            });
          }
          targetPage.on('framenavigated', frame => {
            if (frame !== targetPage.mainFrame() || inspectors.get(profile.id) !== entry) return;
            recordRoute(frame.url());
            armRouteWait();
            if (sameOrigin(frame.url(), profile.base) && /\/xsxk\//.test(frame.url())) autoQueryLanding(targetPage);
            const sliderTimer = setTimer(() => scheduleInspectionAutopilot(entry, profile, targetPage), 200);
            if (sliderTimer && sliderTimer.unref) sliderTimer.unref();
          });
        };
        attachPage(page);
        context.on('page', targetPage => { if (targetPage !== page) attachPage(targetPage); });
        context.on('response', response => {
          if (inspectors.get(profile.id) !== entry) return;
          observeInspection(entry, profile, response);
          if (!response.ok() || !sameOrigin(response.url(), profile.base)) return;
          const sessionTimer = setTimer(() => persistAuthenticatedInspectorSession(entry, profile, context, stateFile, /\/xsxk\//.test(response.url()) ? true : undefined).catch(() => {}), 500);
          if (sessionTimer && sessionTimer.unref) sessionTimer.unref();
        });
        const saveCandidate = async query => {
          if (discovered || !candidate || inspectors.get(profile.id) !== entry) return;
          discovered = true;
          clearDiscoveryTimers();
          const route = { ...candidate };
          const tempState = tempStatePath(stateFile, 'discover');
          let stateSaved = false;
          try { await context.storageState({ path: tempState }); stateSaved = true; } catch {}
          try {
            await mutateProfiles(profiles => {
              const saved = profiles.find(item => item.id === profile.id);
              if (!saved || inspectors.get(profile.id) !== entry || entryKey(saved) !== expectedEntry || accountKey(saved) !== expectedAccount) return false;
              setSelectionEntry(saved, { base: saved.base, ...route });
              const templatesFile = path.join(runtimeDir(saved), 'templates.json');
              const templates = hasCapturedTemplate(saved) ? (readJson(templatesFile, {}) || {}) : {};
              prepareCapturedTemplates(saved, templates, query, true);
              templates._meta = { origin: siteOrigin(saved), usernameHash: accountHash(saved), updatedAt: new Date(now()).toISOString() };
              writeJson(templatesFile, templates);
              if (stateSaved) installSession(saved, tempState, stateFile);
              saved.templateEntry = entryKey(saved);
              saved.templateAccount = normUser(saved.loginUsername);
              saved.templateCapture = { status: '已记录', message: '已记录当前选课入口的查询参数。', notice: '', updatedAt: new Date(now()).toISOString() };
              saved.routeDiscovery = {
                status: '入口已确认', verifiedAt: new Date(now()).toISOString(),
                indexPath: route.indexPath, gnmkdm: route.gnmkdm, kklxdm: String(query.kklxdm)
              };
              delete saved.precheck;
              return true;
            });
          } finally {
            try { fs.rmSync(tempState, { force: true }); } catch {}
          }
          try {
            await page.evaluate(text => {
              const old = document.getElementById('__course_route_notice'); if (old) old.remove();
              const notice = document.createElement('div'); notice.id = '__course_route_notice';
              notice.style.cssText = 'position:fixed;z-index:2147483647;right:16px;top:16px;display:grid;grid-template-columns:1fr auto;gap:10px;align-items:start;max-width:min(390px,calc(100vw - 32px));padding:13px 10px 13px 15px;background:linear-gradient(135deg,#1677ff,#125fc8);color:#fff;border:1px solid #78b1ff;border-radius:14px;font:14px system-ui,sans-serif;box-shadow:0 14px 34px #123f7a55;opacity:0;transform:translate3d(0,-12px,0) scale(.985);transition:opacity .28s cubic-bezier(.22,1,.36,1),transform .28s cubic-bezier(.22,1,.36,1);will-change:opacity,transform';
              const label = document.createElement('div'); label.textContent = text; label.style.cssText = 'line-height:1.5;word-break:break-word';
              const close = document.createElement('button'); close.type = 'button'; close.textContent = '×'; close.setAttribute('aria-label', '关闭提示'); close.style.cssText = 'width:26px;height:26px;margin:-3px -2px 0 0;padding:0;border:0;border-radius:50%;background:transparent;color:#fff;font:20px/24px sans-serif;cursor:pointer';
              notice.append(label, close); document.body.appendChild(notice);
              let closed = false; let autoTimer = 0; const dismiss = () => { if (closed) return; closed = true; clearTimeout(autoTimer); notice.style.opacity = '0'; notice.style.transform = 'translate3d(0,-8px,0) scale(.985)'; setTimeout(() => notice.remove(), 320); };
              close.addEventListener('click', dismiss, { once: true }); requestAnimationFrame(() => { notice.style.opacity = '1'; notice.style.transform = 'translate3d(0,0,0) scale(1)'; }); autoTimer = setTimeout(dismiss, 12000);
            }, '选课入口已确认并保存：' + route.indexPath + ' · ' + route.gnmkdm);
          } catch {}
        };
        context.on('request', request => {
          try {
            if (inspectors.get(profile.id) !== entry) return;
            if (!sameOrigin(request.url(), profile.base) || !/PartDisplay/.test(request.url()) || !request.postData()) return;
            let referer = '';
            try { referer = request.headers()['referer'] || ''; } catch {}
            if (referer) { recordRoute(referer); armRouteWait(); }
            const query = requestParams.qsParse(request.postData());
            if (query.kklxdm && (query.xkxnm || query.xkxqm || query.bh_id)) saveCandidate(query).catch(() => {
              try {
                discovered = false;
                mutateProfiles(profiles => {
                  const saved = profiles.find(item => item.id === profile.id);
                  if (!saved || entryKey(saved) !== expectedEntry || accountKey(saved) !== expectedAccount || inspectors.get(profile.id) !== entry) return false;
                  saved.routeDiscovery = { status: '保存失败', message: '记录选课查询参数失败，请检查本机磁盘空间后重新识别。', updatedAt: new Date(now()).toISOString() };
                  return true;
                }).catch(() => {});
              } catch {}
            });
          } catch {}
        });
        const checkWindow = () => {
          assertDiscoveryIdle(profile.id);
          if (inspectors.get(profile.id) !== entry || isClosing() || page.isClosed()) {
            throw Object.assign(new Error('识别窗口已关闭，本次入口识别已停止。'), { statusCode: 409 });
          }
        };
        checkWindow();
        let opened = await navigateWithSavedLogin(entry, profile, selectionPageUrl(profile));
        checkWindow();
        let fallback = false;
        try {
          const landed = new URL(page.url());
          const onSelection = landed.pathname.includes('/xsxk/');
          const onLogin = /login/i.test(landed.pathname) || await pageHasLoginForm(page) || await inspectionSliderPresent(page);
          fallback = opened.warning || (sameOrigin(landed.href, profile.base) && !onSelection && !onLogin);
        } catch {}
        checkWindow();
        if (fallback) {
          opened = await navigateWithSavedLogin(entry, profile, profile.base);
          checkWindow();
        }
        return {
          opened: true,
          warning: opened.warning,
          ...loginFillResult(opened.loginFill),
          message: '已打开选课页：遇到登录或滑块会自动处理并点一次查询；若停在选课页仍无数据，请稍后重试。'
        };
      } catch (error) {
        clearDiscoveryTimers();
        if (entry && inspectors.get(profile.id) === entry) {
          await callCloseInspection(profile.id, { skipWaitOpening: true });
        } else if (browser) {
          try { await browser.close(); } catch {}
        }
        discoveryError = error;
      }
    } finally {
      releaseOpening();
    }
    if (discoveryError) {
      await mutateProfiles(profiles => {
        const saved = profiles.find(item => item.id === profile.id);
        if (!saved || entryKey(saved) !== expectedEntry || accountKey(saved) !== expectedAccount || !saved.routeDiscovery || saved.routeDiscovery.verifiedAt) return false;
        saved.routeDiscovery = { ...saved.routeDiscovery, status: '识别已停止', message: '打开识别窗口失败或识别过程中断，请检查网络后重新点击“重新识别选课入口”。', updatedAt: new Date(now()).toISOString() };
        return true;
      }).catch(() => {});
      throw discoveryError;
    }
  }

  return {
    closeInspection,
    updateTemplateCapture,
    pageHasLoginForm,
    readInspectionNotice,
    persistAuthenticatedInspectorSession,
    attemptAutomaticQuery,
    emptyLoginFill,
    fillSavedLogin,
    beginSavedLoginFill,
    friendlyPageOpenWarning,
    navigateWithSavedLogin,
    loginFillResult,
    prepareCapturedTemplates,
    watchInspection,
    observeInspection,
    otherVerificationVisible,
    clickInspectionQuery,
    inspectionSliderPresent,
    scheduleInspectionAutopilot,
    installInspectionSliderWatch,
    openSelectionPageInternal,
    openSelectionPage,
    discoverSelectionRoute
  };
}

module.exports = { createInspectorDomain };
