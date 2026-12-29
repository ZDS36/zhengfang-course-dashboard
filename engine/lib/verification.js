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

// 只识别提示。验证控件及其结果由用户和教务页面处理。
function requested(msg) {
  return !/(?:滑块|人机|安全)?验证(?:已)?(?:通过|成功|完成)/.test(msg) &&
    /滑块验证|滑动验证|拖动滑块|滑动滑块|向右滑动.{0,8}验证|请.{0,6}(?:人机|安全|拼图)验证|请先完成验证|(?:slide|drag)toverify|slidercaptcha/i.test(msg);
}

// 由 Playwright 在页面内执行。等待模式只观察 DOM 变化，不发请求。
function visible(wait) {
  function detect() {
    const widgets = document.querySelectorAll(
      '[id*="slideVerify" i],[class*="slide-verify" i],[class*="slider-verify" i],'+
      '[class*="slider-captcha" i],[class*="captcha-slider" i],[id*="sliderCaptcha" i],'+
      'iframe[title*="验证"],iframe[src*="captcha" i],[role="dialog"],[role="alert"],[role="slider"],'+
      '[class*="captcha" i],[id*="captcha" i],[class*="verify" i],.nc-container,.nc_scale'
    );
    for (const el of widgets) {
      if (!el.getClientRects().length || getComputedStyle(el).visibility === 'hidden') continue;
      const text = (el.innerText || el.title || el.getAttribute('aria-label') || '').slice(0,400).replace(/\s+/g,'');
      if (/验证(?:已)?(?:通过|成功|完成)/.test(text)) continue;
      if (/滑块验证|滑动验证|拖动滑块|滑动滑块|向右滑动|人机验证|拼图验证|请先完成验证|(?:slide|drag)toverify/i.test(text) ||
          el.matches('iframe[title*="验证"],iframe[src*="captcha" i],.nc_scale') ||
          /(?:slide[r]?[-_]?verify|slider[-_]?captcha|captcha[-_]?slider)/i.test(el.id+' '+el.className)) return true;
    }
    const body = document.body;
    if (!body || body.childElementCount > 30 || body.querySelector('table, #xkkz_id')) return false;
    return /请.{0,8}(?:拖动滑块|滑动滑块|完成滑块验证|完成人机验证)/.test(body.innerText.slice(0,600));
  }
  if (!wait) return detect();
  if (detect()) return true;
  return new Promise(resolve => {
    let timer;
    const observer = new MutationObserver(() => {
      if (timer) return;
      timer = setTimeout(() => {
        timer = null;
        if (detect()) { observer.disconnect(); resolve(true); }
      }, 100);
    });
    observer.observe(document, {subtree:true,childList:true,characterData:true,attributes:true,
      attributeFilter:['class','style','hidden','aria-hidden']});
  });
}

function safeUrl(raw) {
  try { return new URL(raw); } catch { return null; }
}

function watch(page, base, onPrompt) {
  const baseUrl = safeUrl(base);
  if (!baseUrl) return;
  const origin = baseUrl.origin;
  page.on('domcontentloaded', () => {
    const u = safeUrl(page.url());
    if (!u || u.origin !== origin) return;
    page.evaluate(visible, true).then(found => {
      const cur = safeUrl(page.url());
      if (found && !page.isClosed() && cur && cur.origin === origin) onPrompt();
    }).catch(() => {}); // 导航、关闭页面时旧文档的观察自动结束。
  });
}

function courseList(status, data) {
  if (status !== 200 || !data || data.error || data.msg || data.message || data.success === false) return false;
  const rows = Array.isArray(data) ? data : data.tmpList;
  return Array.isArray(rows) && (!rows.length || !!(rows[0] && (rows[0].jxb_id || rows[0].kch || rows[0].kch_id)));
}

// 只接受用户操作后该窗口自己发起的同站选课查询。关闭弹窗、导航或定时器都不能放行。
async function observeRecovery(page, base, onAccepted) {
  const baseUrl = safeUrl(base);
  if (!baseUrl) return;
  const origin = baseUrl.origin;
  const reads = new WeakSet();
  let interacted = false;
  await page.exposeBinding('__courseManualAction', ({frame}) => {
    const frameUrl = safeUrl(frame && frame.url());
    const pageUrl = safeUrl(page.url());
    if (frameUrl && pageUrl && frameUrl.origin === origin && pageUrl.origin === origin) interacted = true;
  });
  function observeAction() {
    function mark(event) {
      if (!event.isTrusted) return;
      window.removeEventListener('pointerdown', mark, true);
      window.removeEventListener('keydown', mark, true);
      window.__courseManualAction().catch(() => {});
    }
    window.addEventListener('pointerdown', mark, true);
    window.addEventListener('keydown', mark, true);
  }
  await page.addInitScript(observeAction);
  await page.evaluate(observeAction).catch(() => {});
  page.on('request', request => {
    const url = safeUrl(request.url());
    if (interacted && url && url.origin === origin && request.method() === 'POST' &&
        url.pathname === '/xsxk/zzxkyzb_cxZzxkYzbPartDisplay.html') reads.add(request);
  });
  page.on('response', async response => {
    if (!reads.has(response.request()) || response.status() !== 200) return;
    try {
      const data = await response.json();
      const url = safeUrl(page.url());
      if (!url || !courseList(response.status(),data) || url.origin !== origin || !url.pathname.includes('/xsxk/')) return;
      if (!await page.evaluate(visible,false) && page.url() === url.href) onAccepted(response.request());
    } catch { /* 未取得有效课程列表就继续等待 */ }
  });
}

// 自动通过滑块后：接受该窗口自己发起的同站选课查询返回的课程列表。
// 这条路径没有人工操作标记，只用于本程序已经自动完成滑块验证之后的恢复。
async function observeAutoRecovery(page, base, onAccepted) {
  const baseUrl = safeUrl(base);
  if (!baseUrl) return function () {};
  const origin = baseUrl.origin;
  const reads = new WeakSet();
  let accepted = false;
  let detached = false;
  function onRequest(request) {
    const url = safeUrl(request.url());
    if (url && url.origin === origin && request.method() === 'POST' &&
        url.pathname === '/xsxk/zzxkyzb_cxZzxkYzbPartDisplay.html') reads.add(request);
  }
  async function onResponse(response) {
    if (detached || accepted || !reads.has(response.request()) || response.status() !== 200) return;
    try {
      const data = await response.json();
      if (detached || accepted) return;
      const url = safeUrl(page.url());
      if (!url || !courseList(response.status(), data) || url.origin !== origin || !url.pathname.includes('/xsxk/')) return;
      const stillVerifying = await page.evaluate(visible, false);
      if (detached || accepted) return;
      if (!stillVerifying && page.url() === url.href) {
        accepted = true;
        onAccepted(response.request());
      }
    } catch { /* 未取得有效课程列表就继续等待 */ }
  }
  page.on('request', onRequest);
  page.on('response', onResponse);
  // 自动尝试失败转人工前调用，避免旧监听继续改写模板。
  return function detach() {
    detached = true;
    try { page.off('request', onRequest); } catch { /* ignore */ }
    try { page.off('response', onResponse); } catch { /* ignore */ }
  };
}

module.exports = { requested, visible, watch, courseList, observeRecovery, observeAutoRecovery };
