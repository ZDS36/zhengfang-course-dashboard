'use strict';

var match = require('./match');
var params = require('./params');
var schedule = require('./schedule');
var passed = 0;
var failed = 0;

function ok(value, name) {
  if (value) { passed++; console.log('  PASS ' + name); }
  else { failed++; console.log('  FAIL ' + name); }
}
function eq(actual, expected, name) { ok(actual === expected, name); }

console.log('--- teaching-class matching ---');
(function () {
  var id = 'A'.repeat(32);
  var course = { kch: '207786', jxb_id: id, jxbmc: '摄影一班', kcmc: '风光摄影', njdm_id: '2025' };
  var targets = match.buildTargets({ jxb: id, kw: '摄影', njdm_id: '2025' });
  eq(match.isJxb('5706'), true, 'non-empty class identifier is accepted');
  eq(targets.list.length, 2, 'class identifier plus optional keyword');
  ok(match.matchTarget(targets.list, course, targets.njdm), 'exact class identifier and keyword match');
  ok(!match.matchTarget(targets.list, Object.assign({}, course, { kcmc: '数据结构', jxbmc: '一班' }), targets.njdm), 'keyword is a second confirmation');
  ok(!match.matchTarget(targets.list, Object.assign({}, course, { jxb_id: 'B'.repeat(32) }), targets.njdm), 'wrong class identifier is rejected');
  ok(!match.matchTarget(targets.list, Object.assign({}, course, { njdm_id: '2024' }), targets.njdm), 'wrong grade is rejected');
  ok(match.matchesTeachingClass({ kch: '207786', jxbmc: '207786-01' }, '207786-01'), 'course-class code matches exactly');
  ok(!match.matchesTeachingClass({ kch: '207786', jxbmc: '207786-010' }, '207786-01'), 'class code is not matched by substring');
  ok(!match.matchesTeachingClass({ kch: '207786', kch_id: '207786', jxb_id: 'X1' }, '207786'), 'bare course code does not match every teaching class');
})();

console.log('--- template parameters ---');
(function () {
  var tpl = { ctx: { bh_id: '01', xkxnm: '2026', xkxqm: '3' }, query: { kklxdm: '06', rwlx: '3', xkly: '0' }, submit: null, xkkz: 'X1' };
  var course = { kch: '207786', kch_id: '207786', kcmc: '摄影', xf: '2', jxb_id: 'A'.repeat(32) };
  var detail = { do_jxb_id: 'D1' };
  eq(params.buildQueryParams(tpl, '').kklxdm, '06', 'query preserves captured category');
  eq(params.fetchJxbParams(tpl, course, '').kklxdm, '06', 'detail preserves captured category');
  eq(params.buildSubmitParams(tpl, course, detail, '').kklxdm, '06', 'submit preserves captured category');
  eq(params.buildSubmitParams(tpl, course, detail, '').jxb_ids, 'D1', 'submit uses encrypted class id');
  eq(params.buildQueryParams(tpl, '', 2).kspage, '2', 'query carries requested page number');
  eq(params.buildQueryParams(tpl, '', 2).jspage, String(params.QUERY_PAGE_SIZE), 'query uses shared page size');
  var parsed = params.qsParse('kw=hello+world&tag[]=a&tag[]=b&arr[0]=x&pct=%E8%AF%BE');
  eq(parsed.kw, 'hello world', 'form plus decodes as space');
  eq(parsed.tag.join(','), 'a,b', 'empty-index array keys are collected');
  eq(parsed.pct, '课', 'unicode values still decode');
})();

console.log('--- schedule ---');
(function () {
  var odd = schedule.parseWeeks('1-15(单)');
  ok(odd.has(1) && odd.has(15) && !odd.has(2), 'odd-week parsing');
  var even = schedule.parseWeeks('1-16(双)');
  ok(even.has(2) && even.has(16) && !even.has(1), 'even-week parsing starts at even number');
  var oddFromTwo = schedule.parseWeeks('2-16(单)');
  ok(oddFromTwo.has(3) && oddFromTwo.has(15) && !oddFromTwo.has(2), 'odd-week parsing aligns a shifted start');
  var prefixed = schedule.parseWeeks('第1-8周');
  ok(prefixed.has(1) && prefixed.has(8) && prefixed.size === 8, 'week spec with prefix and suffix parses');
  var a = schedule.parseSchedule('星期一第1-2节{1-16(单)}');
  var b = schedule.parseSchedule('星期一第1-2节{1-16(双)}');
  ok(!schedule.schedulesOverlap(a, b), 'odd and even weeks do not overlap');
})();

console.log('Passed ' + passed + ', failed ' + failed);
process.exit(failed ? 1 : 0);
