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

function isKch(v) { return /^\d+$/.test(String(v)); }
function isJxb(v) { return String(v || '').trim().length > 0; }

function splitList(v) {
  if (v == null) return [];
  if (Array.isArray(v)) return v;
  return String(v).split(/[,;，\r\n]+/).map(function (s) { return s.trim(); }).filter(Boolean);
}

function normalize(value) {
  if (!value) return '';
  var s = typeof value === 'string' ? value : String(value);
  var len = s.length;
  if (!len) return '';
  var clean = true;
  for (var i = 0; i < len; i++) {
    var c = s.charCodeAt(i);
    if (c <= 32 || c > 127 || (c >= 97 && c <= 122)) { clean = false; break; }
  }
  return clean ? s : s.trim().toUpperCase().replace(/\s+/g, '');
}

function termPrefixEnd(value) {
  // 仅剥离标准正方学年学期前缀 (YYYY-YYYY-N)- 或 (YYYY-YYYY-NN)-，避免 (实验)-/(理论)- 误碰撞
  if (!value || value.charCodeAt(0) !== 40) return 0;
  var len = value.length;
  if (len < 13) return 0;
  for (var i = 1; i <= 4; i++) { var c = value.charCodeAt(i); if (c < 48 || c > 57) return 0; }
  if (value.charCodeAt(5) !== 45) return 0;
  for (var j = 6; j <= 9; j++) { var d = value.charCodeAt(j); if (d < 48 || d > 57) return 0; }
  if (value.charCodeAt(10) !== 45) return 0;
  var c11 = value.charCodeAt(11);
  if (c11 < 48 || c11 > 57) return 0;
  var close = 12;
  if (close < len && value.charCodeAt(close) >= 48 && value.charCodeAt(close) <= 57) close++;
  if (close >= len || value.charCodeAt(close) !== 41) return 0;
  var next = close + 1;
  return next < len && value.charCodeAt(next) === 45 ? next + 1 : next;
}

function stripTermPrefix(value) {
  if (!value) return '';
  var start = termPrefixEnd(value);
  return start ? value.slice(start) : value;
}

function compileTarget(target) {
  var expected = normalize(target);
  var compact = stripTermPrefix(expected);
  var parts = compact.match(/^([^-]+)-([^-]+)$/);
  return { expected: expected, compact: compact, code: parts && parts[1], number: parts && parts[2], suffix: parts && '-' + parts[2] };
}

function compileTargetGroup(items) {
  var list = [];
  var expectedSet = new Set();
  var compactList = [];
  var compactSet = null;
  var byCode = new Map();
  for (var i = 0; i < items.length; i++) {
    var t = compileTarget(items[i].value);
    list.push(t);
    if (t.expected) expectedSet.add(t.expected);
    if (t.compact) compactList.push(t.compact);
    if (t.code && t.number) {
      var bucket = byCode.get(t.code);
      if (!bucket) { bucket = []; byCode.set(t.code, bucket); }
      bucket.push(t);
    }
  }
  if (compactList.length > 8) compactSet = new Set(compactList);
  return {
    count: list.length,
    list: list,
    expectedSet: expectedSet,
    compactList: compactList,
    compactSet: compactSet,
    byCode: byCode
  };
}

function extractExplicitClassNumber(name, code) {
  if (!name) return '';
  var compact = stripTermPrefix(name);
  if (code && compact.indexOf(code + '-') === 0) {
    var rest = compact.slice(code.length + 1);
    if (rest && rest.indexOf('-') === -1) return rest;
  }
  var dash = compact.indexOf('-');
  if (dash > 0 && compact.indexOf('-', dash + 1) === -1) {
    if (!code || compact.slice(0, dash) === code) return compact.slice(dash + 1);
  }
  return '';
}

function matchesCompiledGroup(group, id, number, name, nameStart, code) {
  if (!group.count) return false;
  if (id && group.expectedSet.has(id)) return true;
  if (number && group.expectedSet.has(number)) return true;
  if (name) {
    if (group.expectedSet.has(name)) return true;
    var compactLen = name.length - nameStart;
    if (group.compactSet) {
      if (group.compactSet.has(nameStart ? name.slice(nameStart) : name)) return true;
    } else {
      var cl = group.compactList;
      for (var ci = 0; ci < cl.length; ci++) {
        var c = cl[ci];
        if (compactLen === c.length && (!nameStart ? name === c : (name.charCodeAt(nameStart) === c.charCodeAt(0) && name.endsWith(c)))) {
          return true;
        }
      }
    }
  }
  if (group.byCode.size && code) {
    var codeTargets = group.byCode.get(code);
    if (codeTargets) {
      var nameNumber = number ? '' : extractExplicitClassNumber(nameStart ? name.slice(nameStart) : name, code);
      var nameCompact = '';
      for (var i = 0; i < codeTargets.length; i++) {
        var t = codeTargets[i];
        if (number) {
          if (number === t.number) return true;
          continue;
        }
        if (nameNumber) {
          if (nameNumber === t.number) return true;
          continue;
        }
        if (!nameCompact) nameCompact = nameStart ? name.slice(nameStart) : name;
        if (nameCompact === t.code + '-' + t.number) return true;
      }
    }
  }
  return false;
}

function matchesAny(targets, id, number, name, code) {
  var nameCompact = name && name.charCodeAt(0) === 40 ? stripTermPrefix(name) : name;
  for (var i = 0; i < targets.length; i++) {
    var t = targets[i];
    // 完整教学班 ID / 明确班号 / 完整班名精确匹配
    if (id && id === t.expected) return true;
    if (number && number === t.expected) return true;
    // 显式课程代码或班号与 "课程号-班号" 目标矛盾时，禁止回退匹配 jxbmc。
    if (t.code && t.number && ((code && code !== t.code) || (number && number !== t.number && number !== t.compact && number !== t.expected))) continue;
    if (name && (name === t.expected || (t.compact && nameCompact === t.compact))) return true;
    // 仅在目标形如 "课程号-班号" 时，按课程号 + 明确班号/班名精确匹配；禁止用内部 jxb_id 后缀猜测。
    if (!t.code || !t.number || code !== t.code) continue;
    if (number) {
      // 明确提供了班号字段时，必须完全一致；禁止被其他字段覆盖。
      if (number === t.number) return true;
      continue;
    }
    var nameNumber = extractExplicitClassNumber(nameCompact, t.code);
    if (nameNumber) {
      if (nameNumber === t.number) return true;
      continue;
    }
    if (nameCompact === t.code + '-' + t.number) return true;
  }
  return false;
}

function explainTeachingClassMatch(course, target) {
  var t = compileTarget(target);
  var id = normalize(course && course.jxb_id);
  var number = normalize(course && course.jxb);
  var name = normalize(course && course.jxbmc);
  var nameCompact = stripTermPrefix(name);
  var code = normalize(course && (course.kch || course.kch_id));
  if (id && id === t.expected) return '返回字段 jxb_id 与目标教学班 ID 完全一致（值：' + String(course.jxb_id) + '）';
  if (number && number === t.expected) return '返回字段 jxb 与目标教学班完全一致（值：' + String(course.jxb) + '）';
  var conflict = Boolean(t.code && t.number && ((code && code !== t.code) || (number && number !== t.number && number !== t.compact && number !== t.expected)));
  if (!conflict && name && (name === t.expected || (t.compact && nameCompact === t.compact))) return '返回字段 jxbmc 与目标教学班完全一致（值：' + String(course.jxbmc) + '）';
  if (t.code && t.number && code === t.code) {
    if (number && number === t.number) return '课程代码=' + t.code + ' + 明确班号 jxb=' + String(course.jxb);
    var nameNumber = extractExplicitClassNumber(name, t.code);
    if (!number && nameNumber && nameNumber === t.number) return '课程代码=' + t.code + ' + 明确班名 jxbmc=' + String(course.jxbmc);
  }
  return '返回字段与目标教学班精确匹配';
}

function matchesTeachingClass(course, target) {
  return matchesAny([compileTarget(target)], normalize(course.jxb_id), normalize(course.jxb),
    normalize(course.jxbmc), normalize(course.kch || course.kch_id));
}

// 已选结果中的课程号不能区分教学班。两边都有内部 ID 时以 ID 为准。
function sameTeachingClass(target, selected) {
  var id = normalize(target.jxb_id);
  var otherId = normalize(selected.jxb_id);
  if (id && otherId) return id === otherId;
  var sameCourse = false;
  for (var field of ['kch', 'kch_id']) {
    var a = normalize(target[field]);
    var b = normalize(selected[field]);
    if (a && b && a !== b) return false;
    if (a && b) sameCourse = true;
  }
  var name = normalize(target.jxbmc);
  var number = normalize(target.jxb);
  if (number && normalize(selected.jxb) && number !== normalize(selected.jxb)) return false;
  if (name && normalize(selected.jxbmc)) {
    return name === normalize(selected.jxbmc) && (sameCourse || /^[^-]+-\w+$/.test(name.replace(/^\([^)]*\)-?/, '')));
  }
  return sameCourse && !!number && number === normalize(selected.jxb);
}

function buildTargets(fields) {
  fields = fields || {};
  var out = [];
  splitList(fields.jxb).forEach(function (v) { out.push({ type: 'jxb', value: String(v) }); });
  splitList(fields.kw).forEach(function (v) { out.push({ type: 'kw', value: v }); });
  return { list: out, njdm: splitList(fields.njdm_id) };
}

// 两门课定位：primary = 第一节（沿用 jxb 字段），second = 第二节（jxb2 字段），
// 两节都按教学班 ID 精确匹配。mode: both = 两节都选；backup = 先主选，主选本轮
// 未选上时再尝试备选，选中一节即完成。
function buildTargetGroups(fields) {
  fields = fields || {};
  var primary = splitList(fields.jxb).map(function (v) { return { type: 'jxb', value: String(v) }; });
  var second = splitList(fields.jxb2).map(function (v) { return { type: 'jxb', value: String(v) }; });
  var kw = splitList(fields.kw).map(function (v) { return { type: 'kw', value: v }; });
  return {
    primary: primary,
    second: second,
    kw: kw,
    njdm: splitList(fields.njdm_id),
    mode: fields.dualMode === 'backup' ? 'backup' : 'both'
  };
}

// 返回该课程命中的槽位：{ primary, second }；都不命中返回 null。
// 第一节仍需关键词二次确认，第二节只看教学班 ID。
function compileRoleMatcher(groups, njdm) {
  groups = groups || {};
  var grades = njdm || groups.njdm || [];
  var gradeSet = grades.length ? new Set(grades) : null;
  var kw = groups.kw || [];
  var kwValues = kw.length ? kw.map(function (item) { return item.value; }) : null;
  var firstItems = groups.primary || [];
  var secondItems = groups.second || [];
  var hasFirst = firstItems.length > 0;
  var hasSecond = secondItems.length > 0;
  if (!hasFirst && !hasSecond) return function () { return null; };
  var expectedMask = new Map();
  var compactMap = new Map();
  var plainExpectedMask = new Map();
  var plainCompactMask = new Map();
  var expectedTargets = new Map();
  var compactTargets = new Map();
  var byCodeMask = new Map();
  function addNameTarget(map, key, t, bit) {
    var arr = map.get(key);
    if (!arr) { arr = []; map.set(key, arr); }
    arr.push({ bit: bit, code: t.code, number: t.number, compact: t.compact, expected: t.expected });
  }
  function addGroup(items, bit) {
    for (var i = 0; i < items.length; i++) {
      var t = compileTarget(items[i].value);
      var isCodeNum = Boolean(t.code && t.number);
      if (t.expected) {
        expectedMask.set(t.expected, (expectedMask.get(t.expected) || 0) | bit);
        if (isCodeNum) addNameTarget(expectedTargets, t.expected, t, bit);
        else plainExpectedMask.set(t.expected, (plainExpectedMask.get(t.expected) || 0) | bit);
      }
      if (t.compact) {
        compactMap.set(t.compact, (compactMap.get(t.compact) || 0) | bit);
        if (isCodeNum) addNameTarget(compactTargets, t.compact, t, bit);
        else plainCompactMask.set(t.compact, (plainCompactMask.get(t.compact) || 0) | bit);
      }
      if (isCodeNum) {
        var numbers = byCodeMask.get(t.code);
        if (!numbers) { numbers = new Map(); byCodeMask.set(t.code, numbers); }
        numbers.set(t.number, (numbers.get(t.number) || 0) | bit);
      }
    }
  }
  function allowedMaskForName(rawMaskMap, plainMaskMap, targetsMap, key, number, code) {
    var raw = rawMaskMap.get(key) || 0;
    if (!raw || (!number && !code)) return raw;
    var arr = targetsMap.get(key);
    if (!arr) return raw;
    var out = plainMaskMap.get(key) || 0;
    for (var ti = 0; ti < arr.length; ti++) {
      var t = arr[ti];
      if (code && t.code && code !== t.code) continue;
      if (number && number !== t.number && number !== t.compact && number !== t.expected) continue;
      out |= t.bit;
    }
    return out;
  }
  addGroup(firstItems, 1);
  addGroup(secondItems, 2);
  var fullMask = (hasFirst ? 1 : 0) | (hasSecond ? 2 : 0);
  var needCode = byCodeMask.size > 0;
  var compactList = null, compactMasks = null;
  if (compactMap.size <= 8) {
    compactList = [];
    compactMasks = [];
    compactMap.forEach(function (mask, str) {
      compactList.push(str);
      compactMasks.push(mask);
    });
  }
  return function (course) {
    if (gradeSet) {
      var grade = course.njdm_id ? String(course.njdm_id).trim() : '';
      if (grade && !gradeSet.has(grade)) return null;
    }
    var mask = 0;
    var id = normalize(course.jxb_id);
    if (id) mask |= expectedMask.get(id) || 0;
    var number = '';
    var codeForCheck = '';
    if (mask !== fullMask) {
      number = normalize(course.jxb);
      if (number) mask |= expectedMask.get(number) || 0;
    }
    var name = '', nameStart = 0;
    if (mask !== fullMask) {
      codeForCheck = normalize(course.kch || course.kch_id);
      name = normalize(course.jxbmc);
      if (name) {
        mask |= allowedMaskForName(expectedMask, plainExpectedMask, expectedTargets, name, number, codeForCheck);
        if (mask !== fullMask) {
          nameStart = termPrefixEnd(name);
          if (compactList) {
            var compactLen = name.length - nameStart;
            for (var ci = 0; ci < compactList.length; ci++) {
              var c = compactList[ci];
              if (compactLen === c.length && (!nameStart ? name === c : (name.charCodeAt(nameStart) === c.charCodeAt(0) && name.endsWith(c)))) {
                mask |= (number || codeForCheck)
                  ? allowedMaskForName(compactMap, plainCompactMask, compactTargets, c, number, codeForCheck)
                  : compactMasks[ci];
              }
            }
          } else {
            var compactKey = nameStart ? name.slice(nameStart) : name;
            mask |= allowedMaskForName(compactMap, plainCompactMask, compactTargets, compactKey, number, codeForCheck);
          }
        }
      }
    }
    if (needCode && mask !== fullMask) {
      var code = normalize(course.kch || course.kch_id);
      if (code) {
        var numbers = byCodeMask.get(code);
        if (numbers) {
          if (number) {
            mask |= numbers.get(number) || 0;
          } else {
            var nameNumber = extractExplicitClassNumber(nameStart ? name.slice(nameStart) : name, code);
            if (nameNumber) mask |= numbers.get(nameNumber) || 0;
          }
        }
      }
    }
    if (!mask) return null;
    var primary = (mask & 1) !== 0;
    var second = (mask & 2) !== 0;
    if (primary && kwValues) {
      var kcmc = String(course.kcmc || '');
      var jxbmc = String(course.jxbmc || '');
      var kwHit = false;
      for (var ki = 0; ki < kwValues.length; ki++) {
        if (kcmc.indexOf(kwValues[ki]) > -1 || jxbmc.indexOf(kwValues[ki]) > -1) {
          kwHit = true;
          break;
        }
      }
      primary = kwHit;
    }
    return primary || second ? { primary: primary, second: second } : null;
  };
}

function matchRoles(groups, course, njdm) {
  return compileRoleMatcher(groups, njdm)(course);
}

function matchTarget(targets, course, njdm) {
  if (njdm && njdm.length) {
    var grade = String(course.njdm_id || '').trim();
    if (grade && njdm.indexOf(grade) === -1) return false;
  }

  var teachingClassTargets = targets.filter(function (target) { return target.type === 'jxb'; });
  if (!teachingClassTargets.length) return false;
  var teachingClassHit = teachingClassTargets.some(function (target) {
    return matchesTeachingClass(course, target.value);
  });
  if (!teachingClassHit) return false;

  var keywordTargets = targets.filter(function (target) { return target.type === 'kw'; });
  if (!keywordTargets.length) return true;
  var courseName = String(course.kcmc || '');
  var className = String(course.jxbmc || '');
  return keywordTargets.some(function (target) {
    return courseName.indexOf(target.value) > -1 || className.indexOf(target.value) > -1;
  });
}

module.exports = {
  isKch: isKch,
  isJxb: isJxb,
  normalize: normalize,
  splitList: splitList,
  buildTargets: buildTargets,
  buildTargetGroups: buildTargetGroups,
  compileRoleMatcher: compileRoleMatcher,
  matchRoles: matchRoles,
  matchTarget: matchTarget,
  sameTeachingClass: sameTeachingClass,
  matchesTeachingClass: matchesTeachingClass,
  explainTeachingClassMatch: explainTeachingClassMatch
};
