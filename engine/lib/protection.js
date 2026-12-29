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
const verification = require('./verification');

// 仅传递固定类型，不向控制台转发教务响应、凭据或课程内容。
const reasons = Object.freeze({
  locked: '教务提示账号被封禁、冻结或锁定',
  denied: '访问被拒绝（HTTP 403）',
  permission: '教务提示无操作权限',
  limited: '教务提示请求频繁或限流',
  review: '验证期间选退课结果未确认，请先核对已选课表',
  swap: '授权换课异常，已暂停后续选退课，请先核对已选课表',
  batch: '同站多个账号受限，本批次已暂停'
});

function classify(status, data) {
  // 不扫描课程数组、课程名、通知记录或整页脚本。
  if (status === 429) return 'limited';
  if (status === 200 && Array.isArray(data)) return null;
  if (typeof data === 'string') {
    data = data.trimStart();
    // 预检和页面请求有时返回未解析的 JSON。列表可能很大，直接跳过。
    if (data.startsWith('[') && data.trimEnd().endsWith(']')) data = null;
    else if (data.startsWith('{')) {
      try { data = JSON.parse(data); } catch { /* 保留非 JSON 错误提示 */ }
    }
  }
  let text = typeof data === 'string' ? data : data && (data.msg || data.message || data.error || data.detail);
  if (typeof text !== 'string') text = '';
  let loginForm = false;
  if (text.startsWith('<')) {
    text = text.slice(0, 16384).replace(/<(script|style)\b[^>]*>[\s\S]*?(?:<\/\1>|$)|<!--[\s\S]*?(?:-->|$)/gi, ' ');
    loginForm = /<input\b[^>]*\btype\s*=\s*["']?password/i.test(text);
    text = text.replace(/<[^>]+>/g, ' ');
  }
  if (text) {
    const msg = text.slice(0, 2048).replace(/\s+/g, '');
    if (/(?:[账帐][户号]|用户|学号)(?:当前|已|已经|被|遭|暂时|永久|系统|处于|因异常){0,5}(?:锁定|冻结|封禁|封停|禁用|停用|封锁)|(?:[账帐][户号]|用户)(?:已被|被|已)封(?:了|$|[，。！])|(?:已被|已遭)封号|^封号|account(?:is|hasbeen)?(?:locked|blocked|suspended|disabled|banned)/i.test(msg)) return 'locked';
    if (/(?:访问|请求|操作|提交|登录)(?:次数|速度|频率)?(?:过于频繁|太频繁|频繁|过快|过高|过多|超出限制)|访问频率受限|系统限流|请求限流|TooManyRequests|^HTTP429\b/i.test(msg)) return 'limited';
    if (/无(?:该|此)?操作权限|没有(?:该|此)?操作权限|无权(?:访问|操作)|禁止访问|拒绝访问|访问被拒绝|访问受限/.test(msg)) return 'permission';
    if (verification.requested(msg)) return 'verification';
    if (/请重新登[录陆]|未登[录陆]|(?:会话|登录)(?:已)?(?:过期|失效|超时)|^HTTP(?:401|901)\b/i.test(msg)) return 'session';
    if (/^HTTP403\b/i.test(msg)) return 'denied';
  }
  if (loginForm) return 'session';
  if (status === 403) return 'denied';
  if (status === 401 || status === 901) return 'session';
  return null;
}

// 仅用于登录、初始化窗口。忽略第三方资源、图片和脚本，仅读取已有响应。
async function inspectLoginResponse(response, base) {
  const url = new URL(response.url());
  if (url.origin !== new URL(base).origin) return null;
  const request = response.request();
  const type = request.resourceType();
  if (!['document','xhr','fetch'].includes(type)) return null;
  const login = /\/(?:login|auth|sso)(?:[./_]|$)/i.test(url.pathname);
  if (!login && !/\/xsxk\//.test(url.pathname) && type !== 'document') return null;
  const status = response.status();
  if (status === 429) return 'limited';
  const relevant = (login && request.method() === 'POST') || /PartDisplay|ChoosedDisplay/i.test(url.pathname);
  if (status !== 403 && !(status === 200 && relevant)) return null;
  const data = await response.text().catch(() => '');
  const kind = classify(status, data);
  return kind === 'session' ? null : kind;
}

module.exports = { classify, reasons, inspectLoginResponse };
