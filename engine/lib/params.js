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
// lib/params.js — 参数解析/序列化/模板拼装
// 来源说明：包含自《选课助手.user.js》移植并经权利人确认授权的辅助逻辑，适用本项目 LICENSE.md。
//
// 正方系统数组参数用 key[0]=x 格式（不是 key[]=x）。本文件提供 flatten() 把对象
// 拍平成 {'njdm_id_list[0]': '..', ...} 交给 Playwright 的 form 选项编码提交。

var LIVE_PARAM_KEYS = ['xkkz_id', 'xklc', 'xkxnm', 'xkxqm', 'njdm_id', 'zyh_id', 'kklxdm', 'rlkz', 'cdrlkz', 'rlzlkz', 'rwlx', 'xqh_id'];
var CTX_NEED_KEYS = ['jg_id', 'zyh_id', 'zyfx_id', 'bh_id', 'njdm_id', 'xz', 'ccdm', 'xbm', 'mzm', 'xslbdm', 'xsbj', 'xkxnm', 'xkxqm'];

function fastClone(v) {
  if (v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) {
    var len = v.length;
    var arr = new Array(len);
    for (var i = 0; i < len; i++) arr[i] = fastClone(v[i]);
    return arr;
  }
  if (typeof v.toJSON === 'function') return JSON.parse(JSON.stringify(v));
  var out = {};
  var keys = Object.keys(v);
  for (var j = 0; j < keys.length; j++) {
    var k = keys[j];
    var valItem = v[k];
    if (valItem !== undefined && typeof valItem !== 'function' && typeof valItem !== 'symbol') {
      out[k] = fastClone(valItem);
    }
  }
  return out;
}

function deepCopy(o) { return o == null ? o : fastClone(o); }

function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

// 解析 application/x-www-form-urlencoded 字符串为对象（支持 key[0] 数组键）
function qsParse(str) {
  var obj = {};
  if (!str) return obj;
  function isUnsafeKey(key) {
    return key === '__proto__' || key === 'constructor' || key === 'prototype';
  }
  var pairs = String(str).split('&');
  var limit = Math.min(pairs.length, 4096);
  for (var i = 0; i < limit; i++) {
    if (!pairs[i]) continue;
    var eq = pairs[i].indexOf('=');
    var k = eq < 0 ? pairs[i] : pairs[i].slice(0, eq);
    var v = eq < 0 ? '' : pairs[i].slice(eq + 1);
    k = k.replace(/\+/g, ' ');
    v = v.replace(/\+/g, ' ');
    try { k = decodeURIComponent(k); } catch (e) {}
    try { v = decodeURIComponent(v); } catch (e) {}
    var m = k.match(/^([^\[]+)\[(\d*)\]$/);
    if (m) {
      var baseKey = m[1];
      if (isUnsafeKey(baseKey)) continue;
      var arr = Object.prototype.hasOwnProperty.call(obj, baseKey) && Array.isArray(obj[baseKey])
        ? obj[baseKey]
        : (obj[baseKey] = []);
      if (m[2] === '') {
        if (arr.length <= 1024) arr.push(v);
      } else {
        var idx = Number(m[2]);
        if (Number.isInteger(idx) && idx >= 0 && idx <= 1024) arr[idx] = v;
      }
    } else {
      if (isUnsafeKey(k)) continue;
      obj[k] = v;
    }
  }
  return obj;
}

// 把对象拍平成 {'key[0]': val, 'key[1]': val, 'obj[sub]': val} 的扁平 form
function flatten(o) {
  var out = {};
  function walk(v, prefix) {
    if (v == null) return;
    if (Array.isArray(v)) {
      for (var i = 0; i < v.length; i++) walk(v[i], prefix + '[' + i + ']');
    } else if (typeof v === 'object') {
      var keys = Object.keys(v);
      for (var j = 0; j < keys.length; j++) {
        var k = keys[j];
        walk(v[k], prefix ? prefix + '[' + k + ']' : k);
      }
    } else {
      out[prefix] = v;
    }
  }
  walk(o, '');
  return out;
}

function val() {
  for (var i = 0; i < arguments.length - 1; i++) { if (arguments[i] != null) return arguments[i]; }
  return arguments[arguments.length - 1];
}

function fmtXf(xf) { return String(xf == null ? '' : xf).replace(/\.0+$/, ''); }

// 从列表/详情对象里取 xkkz_id（直取，或从 xkgz 规则串第5段取）
function pickXkkzFromObj(obj) {
  if (!obj) return null;
  if (obj.xkkz_id) return String(obj.xkkz_id);
  if (typeof obj.xkgz === 'string' && obj.xkgz.indexOf('~') > -1) {
    var parts = obj.xkgz.split('~');
    if (parts.length >= 5) return parts[4];
  }
  return null;
}

// 选课轮次/规则 id：优先用单独采集的 xkkz，否则从 query/ctx 模板里的 xkkz_id 兜底。
// 服务端对教学班详情做全上下文校验，xkkz_id 为空会直接返回 "0"。
function resolveXkkzId(store) {
  var s = store || {};
  return String(s.xkkz || (s.query && s.query.xkkz_id) || (s.ctx && s.ctx.xkkz_id) || '');
}

var QUERY_PAGE_SIZE = 50;

// PartDisplay 查询参数：query 模板为准，缺的用 ctx 兜底，覆盖类别/分页
// 用实时选课页里读到的动态参数（轮次 xkkz_id、xklc、学期、选课规则开关等）
// 覆盖模板里的旧值，避免跨轮次/跨学期后参数失效。
function applyLiveParams(base, live) {
  if (!live) return base;
  for (var i = 0; i < LIVE_PARAM_KEYS.length; i++) {
    var k = LIVE_PARAM_KEYS[i];
    if (live[k] != null && live[k] !== '') base[k] = live[k];
  }
  return base;
}

// 运行器会在同一个调用栈内将只读参数展开到新的平面表单，无需 JSON 往返。
// 其他调用者仍获得独立副本。下面的组装逻辑只写顶层字段。
function queryBase(store, readOnly) {
  var source = store.query || store.ctx || {};
  return readOnly ? { ...source } : deepCopy(source);
}
function buildQueryParams(templates, kklxdm, page, live, readOnly) {
  var store = templates || {};
  var base = queryBase(store,readOnly);
  var ctx = store.ctx;
  if (ctx) {
    for (var i = 0; i < CTX_NEED_KEYS.length; i++) {
      var nk = CTX_NEED_KEYS[i];
      if (base[nk] == null && ctx[nk] != null) base[nk] = ctx[nk];
    }
    if (base.njdm_id_list == null && ctx.njdm_id_list) base.njdm_id_list = readOnly ? ctx.njdm_id_list : fastClone(ctx.njdm_id_list);
    if (base.jg_id_list == null && ctx.jg_id_list) base.jg_id_list = readOnly ? ctx.jg_id_list : fastClone(ctx.jg_id_list);
  }
  if (kklxdm) base.kklxdm = kklxdm;
  if (base.rwlx == null) base.rwlx = '2';
  if (base.xkly == null) base.xkly = '0';
  base.kspage = String(Number(page) > 0 ? Math.floor(Number(page)) : 1);
  base.jspage = String(QUERY_PAGE_SIZE);
  if (base.jxbzb == null) base.jxbzb = '';
  applyLiveParams(base, live);
  return base;
}

// 展开教学班详情（拿 do_jxb_id）的参数
// 服务端做全上下文校验：参数不全就返回 "0"（无可用教学班）。必须带完整学生上下文
// （query 模板最全），只去掉查询专用的分页字段。
function fetchJxbParams(templates, course, kklxdm, live, readOnly) {
  var store = templates || {};
  var base = queryBase(store, readOnly);
  delete base.kspage;
  delete base.jspage;
  delete base.jxbzb;
  delete base.bhjzckb;
  Object.assign(base, {
    xkxskcgskg: '1',
    kklxdm: (live && live.kklxdm) || course.kklxdm || kklxdm || base.kklxdm || '10',
    kch_id: course.kch_id || course.kch,
    jxbzcxskg: '0',
    xkkz_id: (live && live.xkkz_id) || resolveXkkzId(store),
    cxbj: '0',
    fxbj: '0'
  });
  applyLiveParams(base, live);
  if (base.cdrlkz == null) base.cdrlkz = '0';
  if (base.rlzlkz == null) base.rlzlkz = '1';
  if (base.txbsfrl == null) base.txbsfrl = '0';
  if (live && live.cxcykclxxskg != null) base.cxcykclxxskg = live.cxcykclxxskg;
  return base;
}

// 提交选课参数：优先用真实提交模板 submit，缺的字段用兜底逻辑
function buildSubmitParams(templates, course, detail, kklxdm, live) {
  var store = templates || {};
  var p = store.submit ? deepCopy(store.submit) : {};
  p.jxb_ids = detail.do_jxb_id;
  p.kch_id = course.kch_id || course.kch;
  // 页面 saveCourse 直接取列表里的 xf 原文（如 1.0），不做去尾处理
  var xf = String(course.xf != null ? course.xf : (detail.xf != null ? detail.xf : ''));
  p.kcmc = '(' + (course.kch || course.kch_id) + ')' + course.kcmc + ' - ' + xf + ' 学分';
  var xkkz = resolveXkkzId(store);
  if (xkkz) p.xkkz_id = xkkz;
  var ctx = store.ctx;
  if (ctx) {
    if (ctx.xkxnm) p.xkxnm = ctx.xkxnm;
    if (ctx.xkxqm) p.xkxqm = ctx.xkxqm;
    if (ctx.njdm_id) p.njdm_id = ctx.njdm_id;
    if (ctx.zyh_id) p.zyh_id = ctx.zyh_id;
  }
  p.kklxdm = course.kklxdm || p.kklxdm || kklxdm || (store.query && store.query.kklxdm) || (ctx && ctx.kklxdm) || '10';
  if (!store.submit) {
    // 没有真实提交模板时的兜底字段（尽力而为）
    p.rwlx = val(course.rwlx, detail.rwlx, '2');
    p.rlkz = val(course.rlkz, detail.rlkz, '0');
    p.cdrlkz = val(course.cdrlkz, detail.cdrlkz, '0');
    p.rlzlkz = val(course.rlzlkz, detail.rlzlkz, '1');
    // 与页面 saveCourse 一致：上三条选课规则只要有一条开就是 sxbj=1
    p.sxbj = (p.rlkz == '1' || p.cdrlkz == '1' || p.rlzlkz == '1') ? '1' : val(course.sxbj, detail.sxbj, '0');
    p.xxkbj = val(course.xxkbj, detail.xxkbj, '0');
    p.qz = val(course.qz, detail.qz, '0');
    p.cxbj = '0';
    p.xklc = '2';
    p.xkly = val(ctx && ctx.xkly, '0');
  }
  applyLiveParams(p, live);
  if (live) {
    p.sxbj = (p.rlkz == '1' || p.cdrlkz == '1' || p.rlzlkz == '1') ? '1' : '0';
    if (live.qz != null && live.qz !== '') p.qz = live.qz;
  }
  if (p.cdrlkz == null) p.cdrlkz = '0';
  if (p.jcxx_id == null) p.jcxx_id = '';
  return p;
}

function fetchChoosedParams(templates) {
  return deepCopy(templates.ctx || {});
}

function dropCourseParams(templates, c) {
  return {
    kch_id: c.kch_id || c.kch,
    jxb_ids: c.do_jxb_id,
    xkxnm: templates.ctx && templates.ctx.xkxnm,
    xkxqm: templates.ctx && templates.ctx.xkxqm,
    txbsfrl: '0'
  };
}

module.exports = {
  LIVE_PARAM_KEYS: LIVE_PARAM_KEYS,
  deepCopy: deepCopy,
  sleep: sleep,
  qsParse: qsParse,
  flatten: flatten,
  QUERY_PAGE_SIZE: QUERY_PAGE_SIZE,
  val: val,
  fmtXf: fmtXf,
  pickXkkzFromObj: pickXkkzFromObj,
  buildQueryParams: buildQueryParams,
  fetchJxbParams: fetchJxbParams,
  buildSubmitParams: buildSubmitParams,
  fetchChoosedParams: fetchChoosedParams,
  dropCourseParams: dropCourseParams
};
