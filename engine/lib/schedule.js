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
// lib/schedule.js — 上课时间/周次解析与冲突判定
// 来源说明：包含自《选课助手.user.js》移植并经权利人确认授权的辅助逻辑，适用本项目 LICENSE.md。

var DAY_MAP = { '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '日': 7, '天': 7 };

// 周次规格串 -> Set<周数>，支持：1-16 / 1-16(单) / 2-16(双) / 1-16(1-16)
function parseWeeks(spec) {
  var weeks = new Set();
  var tokens = String(spec || '').split(',');
  tokens.forEach(function (t) {
    t = t.trim().replace(/^第/, '').replace(/周/g, '');
    if (!t) return;
    var m = t.match(/^(\d+)(?:-(\d+))?$/);
    if (m) {
      var a = parseInt(m[1], 10), b = m[2] ? parseInt(m[2], 10) : a;
      for (var w = a; w <= b; w++) weeks.add(w);
      return;
    }
    var single = t.match(/^(\d+)-(\d+)\(单\)$/);
    var dual = t.match(/^(\d+)-(\d+)\(双\)$/);
    var every = t.match(/^(\d+)-(\d+)\((\d+)-(\d+)\)$/);
    if (single) {
      var s1 = parseInt(single[1], 10), s2 = parseInt(single[2], 10);
      var start1 = s1 % 2 === 1 ? s1 : s1 + 1;
      for (var i1 = start1; i1 <= s2; i1 += 2) weeks.add(i1);
    } else if (dual) {
      var s3 = parseInt(dual[1], 10), s4 = parseInt(dual[2], 10);
      var start2 = s3 % 2 === 0 ? s3 : s3 + 1;
      for (var i2 = start2; i2 <= s4; i2 += 2) weeks.add(i2);
    } else if (every) {
      var e1 = parseInt(every[3], 10), e2 = parseInt(every[4], 10);
      for (var i3 = e1; i3 <= e2; i3++) weeks.add(i3);
    }
  });
  return weeks;
}

// 教学班时间串（可含多个 <br>）-> [{day,start,end,weeks}]，解析不出返回 null
function parseSchedule(str) {
  if (!str) return null;
  var parts = String(str).split(/<br\s*\/?>/i);
  var segs = [];
  parts.forEach(function (part) {
    var m = part.match(/星期([一二三四五六日天])第(\d+)(?:-(\d+))?节\{([^}]*)\}/);
    if (!m) return;
    segs.push({
      day: DAY_MAP[m[1]],
      start: parseInt(m[2], 10),
      end: m[3] ? parseInt(m[3], 10) : parseInt(m[2], 10),
      weeks: parseWeeks(m[4])
    });
  });
  return segs.length ? segs : null;
}

// 详细解析：返回 { segments, unparsed, complete }，供安全冲突判定与周课表使用。
var _parseDetailedCache = new Map();
var PARSE_CACHE_MAX = 512;
function cloneParsedDetailed(entry) {
  var segs = new Array(entry.segments.length);
  for (var i = 0; i < entry.segments.length; i++) {
    var sg = entry.segments[i];
    segs[i] = { day: sg.day, start: sg.start, end: sg.end, weeks: new Set(sg.weeks), raw: sg.raw };
  }
  return { segments: segs, unparsed: entry.unparsed.slice(), complete: entry.complete };
}
function parseScheduleDetailed(str) {
  if (!str || !String(str).trim()) return { segments: [], unparsed: str ? [String(str).trim()] : [], complete: false };
  var key = String(str);
  var cached = _parseDetailedCache.get(key);
  if (cached) return cloneParsedDetailed(cached);
  var parts = key.split(/<br\s*\/?>/i);
  var segments = [];
  var unparsed = [];
  parts.forEach(function (rawPart) {
    var part = String(rawPart || '').trim();
    if (!part) return;
    var m = part.match(/星期([一二三四五六日天])第(\d+)(?:-(\d+))?节\{([^}]*)\}/);
    if (!m) {
      unparsed.push(part);
      return;
    }
    var weeks = parseWeeks(m[4]);
    var start = parseInt(m[2], 10);
    var end = m[3] ? parseInt(m[3], 10) : start;
    if (!weeks.size || !Number.isFinite(start) || !Number.isFinite(end) || end < start) {
      unparsed.push(part);
      return;
    }
    segments.push({ day: DAY_MAP[m[1]], start: start, end: end, weeks: weeks, raw: part });
  });
  var res = { segments: segments, unparsed: unparsed, complete: segments.length > 0 && unparsed.length === 0 };
  if (_parseDetailedCache.size >= PARSE_CACHE_MAX) {
    var firstKey = _parseDetailedCache.keys().next().value;
    if (firstKey !== undefined) _parseDetailedCache.delete(firstKey);
  }
  _parseDetailedCache.set(key, res);
  return cloneParsedDetailed(res);
}

function findOverlaps(a, b) {
  var overlaps = [];
  if (!Array.isArray(a) || !Array.isArray(b)) return overlaps;
  for (var i = 0; i < a.length; i++) {
    for (var j = 0; j < b.length; j++) {
      var x = a[i], y = b[j];
      if (x.day !== y.day) continue;
      var sStart = Math.max(x.start, y.start);
      var sEnd = Math.min(x.end, y.end);
      if (sStart > sEnd) continue;
      var weeks = [];
      var small = x.weeks.size <= y.weeks.size ? x.weeks : y.weeks;
      var large = x.weeks.size <= y.weeks.size ? y.weeks : x.weeks;
      small.forEach(function (w) { if (large.has(w)) weeks.push(w); });
      if (!weeks.length) continue;
      weeks.sort(function (u, v) { return u - v; });
      overlaps.push({ day: x.day, start: sStart, end: sEnd, weeks: weeks });
    }
  }
  return overlaps;
}

// 两段课表是否时间重叠（同天 + 节次区间相交 + 周次有交集）
function schedulesOverlap(a, b) {
  return findOverlaps(a, b).length > 0;
}

function buildTimetableAnalysis(input) {
  var opts = input || {};
  var targetWeek = opts.week ? Number(opts.week) : null;
  var groups = [
    { role: 'choosed', label: '已选', list: Array.isArray(opts.choosed) ? opts.choosed : [] },
    { role: 'primary', label: '主选', list: Array.isArray(opts.primary) ? opts.primary : [] },
    { role: 'backup', label: '备选', list: Array.isArray(opts.backup) ? opts.backup : [] }
  ];
  var entries = [];
  var needsCheck = [];
  var grid = [];

  groups.forEach(function (g) {
    g.list.forEach(function (course) {
      var parsed = parseScheduleDetailed(course && course.sksj || '');
      var entry = {
        role: g.role,
        roleLabel: g.label,
        kch: String((course && (course.kch || course.kch_id)) || ''),
        kcmc: String((course && course.kcmc) || ''),
        jxbmc: String((course && course.jxbmc) || ''),
        jxb_id: String((course && course.jxb_id) || ''),
        campus: String((course && (course.xqmc || course.campus)) || '').trim(),
        location: String((course && course.jxdd) || '').trim(),
        sksj: String((course && course.sksj) || ''),
        segments: parsed.segments,
        complete: parsed.complete,
        unparsed: parsed.unparsed
      };
      entries.push(entry);
      if (!parsed.complete) {
        needsCheck.push({
          kch: entry.kch,
          kcmc: entry.kcmc,
          jxbmc: entry.jxbmc,
          roleLabel: entry.roleLabel,
          reason: parsed.unparsed.length ? ('存在无法解析片段: ' + parsed.unparsed.join(' / ')) : '缺少上课时间文本'
        });
      }
      parsed.segments.forEach(function (seg) {
        if (targetWeek && !seg.weeks.has(targetWeek)) return;
        grid.push({
          role: g.role,
          roleLabel: g.label,
          kcmc: entry.kcmc,
          jxbmc: entry.jxbmc,
          day: seg.day,
          start: seg.start,
          end: seg.end,
          weeks: Array.from(seg.weeks).sort(function (a, b) { return a - b; }),
          campus: entry.campus,
          location: entry.location
        });
      });
    });
  });

  var conflicts = [];
  var campusWarnings = [];
  for (var i = 0; i < entries.length; i++) {
    for (var j = i + 1; j < entries.length; j++) {
      var a = entries[i], b = entries[j];
      if (!a.segments.length || !b.segments.length) continue;
      // 跳过同班自身对比
      if (a.jxb_id && b.jxb_id && a.jxb_id === b.jxb_id && a.role === b.role) continue;
      var ov = findOverlaps(a.segments, b.segments);
      if (targetWeek) {
        ov = ov
          .filter(function (o) { return o.weeks.indexOf(targetWeek) > -1; })
          .map(function (o) { return { day: o.day, start: o.start, end: o.end, weeks: [targetWeek] }; });
      }
      if (ov.length) {
        var dayMap = ['', '一', '二', '三', '四', '五', '六', '日'];
        var text = ov.map(function (o) {
          return '星期' + (dayMap[o.day] || o.day) + '第' + o.start + (o.end > o.start ? '-' + o.end : '') + '节{' + o.weeks.join(',') + '周}';
        }).join('、');
        conflicts.push({
          a: { kcmc: a.kcmc, jxbmc: a.jxbmc, roleLabel: a.roleLabel },
          b: { kcmc: b.kcmc, jxbmc: b.jxbmc, roleLabel: b.roleLabel },
          overlaps: ov,
          description: '[' + a.roleLabel + ']' + (a.kcmc || a.jxbmc) + ' 与 [' + b.roleLabel + ']' + (b.kcmc || b.jxbmc) + ' 在 ' + text + ' 冲突'
        });
      }
      // 相邻课程跨校区提示（仅在双方校区均可靠且不同时提示）
      if (a.campus && b.campus && a.campus !== b.campus) {
        a.segments.forEach(function (sa) {
          b.segments.forEach(function (sb) {
            if (sa.day !== sb.day) return;
            var adjacent = sa.end + 1 === sb.start || sb.end + 1 === sa.start;
            if (!adjacent) return;
            var commonWeeks = [];
            sa.weeks.forEach(function (w) { if (sb.weeks.has(w)) commonWeeks.push(w); });
            if (targetWeek && commonWeeks.indexOf(targetWeek) === -1) return;
            if (commonWeeks.length) {
              campusWarnings.push({
                a: a.kcmc || a.jxbmc,
                b: b.kcmc || b.jxbmc,
                campusA: a.campus,
                campusB: b.campus,
                day: sa.day,
                weeks: commonWeeks.sort(function (u, v) { return u - v; }),
                description: (a.kcmc || a.jxbmc) + '(' + a.campus + ') 与相邻课程 ' + (b.kcmc || b.jxbmc) + '(' + b.campus + ') 存在跨校区风险'
              });
            }
          });
        });
      }
    }
  }

  return {
    week: targetWeek,
    readOnly: true,
    grid: grid,
    conflicts: conflicts,
    needsCheck: needsCheck,
    campusWarnings: campusWarnings,
    summaryText: '冲突 ' + conflicts.length + ' 处，待核对 ' + needsCheck.length + ' 门，跨校区提示 ' + campusWarnings.length + ' 处'
  };
}

module.exports = {
  DAY_MAP: DAY_MAP,
  parseWeeks: parseWeeks,
  parseSchedule: parseSchedule,
  parseScheduleDetailed: parseScheduleDetailed,
  findOverlaps: findOverlaps,
  schedulesOverlap: schedulesOverlap,
  buildTimetableAnalysis: buildTimetableAnalysis
};
