'use strict';

function isKch(v) { return /^\d+$/.test(String(v)); }
function isJxb(v) { return String(v || '').trim().length > 0; }

function splitList(v) {
  if (v == null) return [];
  if (Array.isArray(v)) return v;
  return String(v).split(/[,;，\r\n]+/).map(function (s) { return s.trim(); }).filter(Boolean);
}

function normalize(value) {
  return String(value || '').trim().toUpperCase().replace(/\s+/g, '');
}

function matchesTeachingClass(course, target) {
  var expected = normalize(target);
  var candidates = [course.jxb_id, course.jxb, course.jxbmc, course.kch, course.kch_id].map(normalize);
  if (candidates.indexOf(expected) !== -1) return true;

  var compact = expected.replace(/^\([^)]*\)-?/, '');
  var parts = compact.match(/^([^-]+)-([^-]+)$/);
  if (!parts) return false;

  var courseCode = parts[1];
  var classCode = parts[2];
  var actualCourse = normalize(course.kch || course.kch_id);
  var classFields = [course.jxb_id, course.jxb, course.jxbmc].map(normalize);
  return actualCourse === courseCode && classFields.some(function (value) {
    return value === classCode || value.endsWith('-' + classCode);
  });
}

function buildTargets(fields) {
  fields = fields || {};
  var out = [];
  splitList(fields.jxb).forEach(function (v) { out.push({ type: 'jxb', value: String(v) }); });
  splitList(fields.kw).forEach(function (v) { out.push({ type: 'kw', value: v }); });
  return { list: out, njdm: splitList(fields.njdm_id) };
}

function matchTarget(targets, course, njdm) {
  if (njdm && njdm.length) {
    var grade = String(course.njdm_id || '');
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
  splitList: splitList,
  buildTargets: buildTargets,
  matchTarget: matchTarget,
  matchesTeachingClass: matchesTeachingClass
};
