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

// 从正方选课页提取学校自己的提示原文，供卡片与预检状态直接展示。
// 只做文本归一化与挑选，不改变任何登录、预检、选退课判定。

const STRONG_NOTICE = /(?:不属于|不在|未到|非).{0,8}(?:选课|开放|阶段|时间)|(?:尚未|还未|未|没有).{0,8}(?:开放|开始|设置|配置|结束|资格|权限)|已结束|已关闭|已截止|选课时间已过|教务系统.{0,8}(?:暂时|暂未|无法|未返回)/;
const NOTICE_KEYWORD = /选课|学分|门次|学年|学期|开放|阶段|时间|管理员|教务/;
const RUNTIME_TEXT = /function\b|=>|document\.|window\.|undefined|null|var\s+\w+\s*=|let\s+\w+\s*=|const\s+\w+\s*=|[{}]/;
const UI_CHROME = /^(?:首页|退出|登录|查询|重置|确认|取消|关闭|返回|选课中心|选课|课程|教学班|操作|序号|页码|上一页|下一页|搜索)\s*$/;
const GENERIC_LABEL = /^(?:学分要求|门次要求|选课阶段|选课时间|选课状态|开放状态|管理员联系|与管理员联系)\s*$/;
const MAX_NOTICE_LENGTH = 500;

function cleanNotice(value) {
  return String(value == null ? '' : value)
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^(?:系统提示|温馨提示|提示|注意|提醒)\s*[：:]\s*/, '');
}

function decodeEntities(value) {
  return String(value || '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&#x27;/gi, "'")
    .replace(/&#(\d+);/g, (all, code) => {
      const number = Number(code);
      return Number.isFinite(number) && number >= 32 && number <= 0x10ffff ? String.fromCodePoint(number) : all;
    })
    .replace(/&#x([0-9a-f]+);/gi, (all, code) => {
      const number = parseInt(code, 16);
      return Number.isFinite(number) && number >= 32 && number <= 0x10ffff ? String.fromCodePoint(number) : all;
    });
}

function splitSentences(text) {
  const source = String(text == null ? '' : text).replace(/\r/g, '\n');
  const out = [];
  let buffer = '';
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (ch === '\n') {
      if (cleanNotice(buffer) && /[，,、；;：:]\s*$/.test(buffer)) {
        buffer += /[，、；：]\s*$/.test(buffer) ? '' : ' ';
        continue;
      }
      if (cleanNotice(buffer)) out.push(buffer);
      buffer = '';
      continue;
    }
    buffer += ch;
    if (ch === '。' || ch === '！' || ch === '？' || ch === '!' || ch === '?') {
      if (cleanNotice(buffer)) out.push(buffer);
      buffer = '';
    }
  }
  if (cleanNotice(buffer)) out.push(buffer);
  return out;
}

function stripHtml(value) {
  let text = String(value || '');
  text = text.replace(/<!--[\s\S]*?-->/g, ' ');
  text = text.replace(/<(script|style|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ');
  text = text.replace(/<br\s*\/?>/gi, '\n');
  text = text.replace(/<\/?(?:p|div|li|tr|h[1-6]|section|article|header|footer|table|ul|ol|td|th|pre|blockquote)\b[^>]*>/gi, '\n');
  text = text.replace(/<[^>]+>/g, ' ');
  return decodeEntities(text);
}

function scoreNotice(text, explicit) {
  const notice = cleanNotice(text);
  if (notice.length < 2 || notice.length > MAX_NOTICE_LENGTH) return -1;
  if (RUNTIME_TEXT.test(notice) || UI_CHROME.test(notice) || GENERIC_LABEL.test(notice)) return -1;
  const strong = STRONG_NOTICE.test(notice);
  if (!strong && !(explicit && NOTICE_KEYWORD.test(notice))) return -1;
  let score = strong ? 100 : 20;
  if (explicit) score += 20;
  if (NOTICE_KEYWORD.test(notice)) score += 10;
  if (/对不起|抱歉|提示|注意|系统提示/.test(notice)) score += 5;
  if (/对不起|抱歉|请|您当前|尚未|未设置|未开放|未开始|已结束|联系/.test(notice)) score += 15;
  if (/[，。！？；：,.!?;:]/.test(notice)) score += 5;
  if (notice.length < 8) score -= 30;
  if (notice.length <= 120) score += 5;
  return score;
}

function pickNotice(candidates) {
  const list = Array.isArray(candidates) ? candidates : [];
  let best = '';
  let bestScore = 0;
  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    const explicit = Boolean(item && typeof item === 'object' && item.explicit);
    const raw = item && typeof item === 'object' ? item.text : item;
    const parts = splitSentences(raw);
    for (let j = 0; j < parts.length; j++) {
      const notice = cleanNotice(parts[j]);
      const score = scoreNotice(notice, explicit);
      if (score > bestScore) {
        best = notice;
        bestScore = score;
      }
    }
  }
  return best;
}

function extractNoticeFromText(text) {
  return pickNotice(splitSentences(decodeEntities(String(text || ''))));
}

function extractNoticeFromHtml(html) {
  return extractNoticeFromText(stripHtml(html));
}

function templateFallbackMessage(status) {
  if (status === '需要手动查询') return '请在选课页面手动点一次查询。';
  if (status === '等待选课开放') return '当前选课入口尚未开放，开放后进入选课页查询一次即可。';
  return '';
}

function staleNoticePatch(record, visibleNotice, fallbackMessage) {
  if (!record || !String(record.notice || '').trim()) return null;
  const next = String(visibleNotice || '').trim();
  if (next && String(record.notice || '').trim() === next) return null;
  const patch = { notice: '' };
  if (String(record.message || '') === String(record.notice || '')) patch.message = fallbackMessage || '';
  return patch;
}

function staleTemplateCapturePatch(capture) {
  return staleNoticePatch(capture, '', templateFallbackMessage(capture && capture.status));
}

module.exports = {
  cleanNotice,
  splitSentences,
  scoreNotice,
  pickNotice,
  extractNoticeFromText,
  extractNoticeFromHtml,
  templateFallbackMessage,
  staleNoticePatch,
  staleTemplateCapturePatch
};
