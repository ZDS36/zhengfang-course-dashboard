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

function createPrecheckDomain(deps) {
  const {
    path,
    getPlaywright,
    matchLib,
    requestParams,
    readJson,
    listProfiles,
    mutateProfiles,
    runtimeDir,
    entryKey,
    accountKey = p => String(p.loginUsername || '').trim().toLowerCase(),
    sameOrigin,
    hasUsableSession,
    hasCapturedTemplate,
    resolveKklxdm,
    precheckInputKey,
    hasCourseTarget,
    teachingClassIssue,
    selectionEntryIssue,
    getHold,
    checkRestriction,
    runtimeInfo,
    looksLikeLoginPage,
    looksLikeJsonText,
    looksLikeAuthenticatedPortal,
    classifyUnavailableSelection,
    recordPrecheckLoginState,
    appendProfileHistory,
    precheck: callPrecheck,
    checkLogin: callCheckLogin,
    getBatchPrecheckRunning,
    setBatchPrecheckRunning,
    setBatchPrecheckProgress,
    getBatchLoginCheckRunning,
    setBatchLoginCheckRunning,
    setBatchLoginCheckProgress,
    setTimeout: setTimer = setTimeout,
    now = () => Date.now()
  } = deps;

  function normalizeTeachingClass(value) {
    return matchLib.normalize(value);
  }
  function matchesTeachingClass(course, target) {
    return matchLib.matchesTeachingClass(course, target);
  }
  function matchesProfileCourse(course, profile) {
    const splitValues = value => String(value || '').split(/[,;\uFF0C\r\n]+/).map(item => item.trim()).filter(Boolean);
    const grades = splitValues(profile.njdm_id);
    const courseGrade = String(course.njdm_id || '').trim();
    if (grades.length && courseGrade && !grades.includes(courseGrade)) return false;
    const teachingClasses = splitValues(profile.jxb);
    if (!teachingClasses.some(target => matchesTeachingClass(course, target))) return false;
    const keywords = splitValues(profile.kw);
    if (!keywords.length) return true;
    return keywords.some(keyword => String(course.kcmc || '').includes(keyword) || String(course.jxbmc || '').includes(keyword));
  }
  function matchedTeachingClass(course, profile) {
    const targets = String(profile.jxb || '').split(/[,;\uFF0C\r\n]+/).map(item => item.trim()).filter(Boolean);
    return targets.find(target => matchesTeachingClass(course, target)) || '';
  }
  function splitTargetList(value) {
    return String(value || '').split(/[,;\uFF0C\r\n]+/).map(item => item.trim()).filter(Boolean);
  }
  function matchedSecondTeachingClass(course, profile) {
    return splitTargetList(profile.jxb2).find(target => matchesTeachingClass(course, target)) || '';
  }
  function matchesSecondCourse(course, profile) {
    const grades = splitTargetList(profile.njdm_id);
    const courseGrade = String(course.njdm_id || '').trim();
    if (grades.length && courseGrade && !grades.includes(courseGrade)) return false;
    return Boolean(matchedSecondTeachingClass(course, profile));
  }
  function teachingClassMatchEvidence(course, target) {
    return matchLib.explainTeachingClassMatch(course, target);
  }
  function precheckMatchResult(profile, hit) {
    const target = matchedTeachingClass(hit, profile);
    const fields = [hit.jxb_id, hit.jxb, hit.jxbmc].filter(value => String(value || '').trim());
    const details = [
      '精确匹配成功',
      '目标教学班 ID: ' + target,
      '匹配依据: ' + teachingClassMatchEvidence(hit, target),
      '课程: [' + (hit.kch || hit.kch_id || '') + '] ' + (hit.kcmc || '已匹配课程')
    ];
    if (fields.length) details.push('学校返回教学班字段: ' + fields.join(' / '));
    if (String(profile.kw || '').trim()) details.push('关键词确认: ' + String(profile.kw).trim());
    if (String(profile.njdm_id || '').trim() && String(hit.njdm_id || '').trim()) details.push('年级确认: ' + String(hit.njdm_id).trim());
    return { status: '匹配成功', message: details.join(' | ') };
  }
  function precheckDualResult(profile, firstHit, secondHit) {
    const firstLabel = '[' + (firstHit && (firstHit.kch || firstHit.kch_id) || '') + '] ' + (firstHit && firstHit.kcmc || '');
    const secondLabel = '[' + (secondHit && (secondHit.kch || secondHit.kch_id) || '') + '] ' + (secondHit && secondHit.kcmc || '');
    if (firstHit && secondHit) {
      const firstTarget = matchedTeachingClass(firstHit, profile);
      const secondTarget = matchedSecondTeachingClass(secondHit, profile);
      return {
        status: '匹配成功',
        message: '两门教学班均已匹配 | 第一节：目标 ' + firstTarget + ' · ' + firstLabel + ' · ' + teachingClassMatchEvidence(firstHit, firstTarget) +
          ' | 第二节：目标 ' + secondTarget + ' · ' + secondLabel + ' · ' + teachingClassMatchEvidence(secondHit, secondTarget)
      };
    }
    if (firstHit) {
      const firstTarget = matchedTeachingClass(firstHit, profile);
      return {
        status: '部分匹配',
        message: '第一节已匹配：目标 ' + firstTarget + ' · ' + firstLabel + ' · ' + teachingClassMatchEvidence(firstHit, firstTarget) +
          ' | 第二节目标 ' + String(profile.jxb2 || '').trim() + ' 暂未在当前课程列表找到'
      };
    }
    const secondTarget = matchedSecondTeachingClass(secondHit, profile);
    return {
      status: '部分匹配',
      message: '第一节目标 ' + String(profile.jxb || '').trim() + ' 暂未在当前课程列表找到' +
        ' | 第二节已匹配：目标 ' + secondTarget + ' · ' + secondLabel + ' · ' + teachingClassMatchEvidence(secondHit, secondTarget)
    };
  }

  // 课程查询 JSON 只证明课程数据；成功/空列表后再读一次选课页（只读 GET）确认学校当前是否提示未开放，
  // 让“预选校验”也能拿到权威页面原文并驱动“等待选课开放”。页面检查失败时保持 pageChecked:false 旧行为。
  async function withSelectionPageState(profile, result) {
    if (!result || result.pageChecked !== false) return result;
    try {
      const login = await callCheckLogin(profile);
      if (!login || login.status !== '登录有效') return result;
      return {
        ...result,
        notice: String(login.notice || '').trim(),
        pageChecked: true,
        selectionAvailable: login.selectionAvailable !== false
      };
    } catch { return result; }
  }

  async function precheck(profile) {
    if (runtimeInfo(profile).verifying) return { status: '需要人工验证', message: '请先处理验证窗口。', pageChecked: false };
    if (getHold(profile)) {
      const restricted = checkRestriction(profile);
      if (restricted) return { ...restricted, pageChecked: false };
    }
    const entryIssue = selectionEntryIssue(profile);
    if (entryIssue) return { status: '待配置选课页网址', message: entryIssue, pageChecked: false };
    const hasSecond = Boolean(String(profile.jxb2 || '').trim());
    const targetIssue = teachingClassIssue(profile);
    if (targetIssue) return { status: '教学班 ID 有误', message: targetIssue, pageChecked: false };
    const dir = runtimeDir(profile);
    const stateFile = path.join(dir, 'state.json');
    const templates = hasCapturedTemplate(profile) ? readJson(path.join(dir, 'templates.json'), null) : null;
    if (!hasUsableSession(profile)) {
      return { status: '需要登录', message: '请先启动该账号并在弹出的正方页面完成登录。', pageChecked: false };
    }
    if (!templates || !templates.query) {
      const login = await callCheckLogin(profile);
      if (login.status === '保护暂停' || login.status === '需要人工验证') return { ...login, pageChecked: false };
      if (login.status === '登录有效') {
        return {
          status: '待开放',
          message: login.notice || (login.selectionAvailable === false
            ? '登录会话有效；当前选课入口暂未开放，开放后进入选课页查询一次即可完成初始化。'
            : '登录会话有效，但尚未记录课程查询参数；请在选课页查询一次后再校验。'),
          notice: login.notice || '',
          pageChecked: true,
          selectionAvailable: login.selectionAvailable !== false
        };
      }
      if (login.status === '检查失败') return { ...(login.stale ? { stale: true } : {}), status: '校验失败', message: login.message, pageChecked: login.pageChecked === true };
      return { status: '需要登录', message: login.message || '登录会话无效，请重新登录。', pageChecked: login.pageChecked === true };
    }
    let context;
    const expectedEntry = entryKey(profile);
    const expectedAccount = accountKey(profile);
    const hadProfile = listProfiles().some(item => item.id === profile.id);
    const safeCheckRestriction = (status, text) => {
      if (hadProfile) {
        const cur = listProfiles().find(item => item.id === profile.id);
        if (!cur || entryKey(cur) !== expectedEntry || accountKey(cur) !== expectedAccount) {
          return { stale: true, status: '校验失败', message: '账号配置已变更，本次检查已丢弃。', pageChecked: false };
        }
      }
      return checkRestriction(profile, status, text);
    };
    try {
      context = await getPlaywright().request.newContext({
        storageState: stateFile,
        extraHTTPHeaders: {
          Accept: 'application/json, text/javascript, */*; q=0.01',
          'X-Requested-With': 'XMLHttpRequest',
          Origin: profile.base,
          Referer: profile.base + profile.indexPath + '?gnmkdm=' + profile.gnmkdm
        }
      });
      const pageSize = Number(requestParams.QUERY_PAGE_SIZE) || 50;
      const maxPages = 10;
      const kklxdm = resolveKklxdm(profile);
      let total = 0;
      let firstHit = null;
      let secondHit = null;
      let previousSignature = '';
      const roleMatcher = matchLib.compileRoleMatcher(matchLib.buildTargetGroups(profile));
      for (let page = 1; page <= maxPages; page++) {
        const response = await context.post(profile.base + '/xsxk/zzxkyzb_cxZzxkYzbPartDisplay.html', {
          form: requestParams.flatten(requestParams.buildQueryParams(templates, kklxdm, page))
        });
        const text = await response.text();
        const issue = safeCheckRestriction(response.status(), text);
        if (issue) return { ...issue, pageChecked: false };
        if (!response.ok()) {
          const status = response.status();
          return await classifyUnavailableSelection(profile, '教务系统返回 HTTP ' + status + '。', schoolNotice.extractNoticeFromHtml(text));
        }
        const trimmed = String(text || '').trim();
        if (trimmed.charAt(0) === '<') {
          if (looksLikeLoginPage(text, response.url())) return { status: '需要登录', message: '登录会话已过期，请重新登录。' };
          return await classifyUnavailableSelection(profile, '教务系统返回的不是课程数据；请在选课页查询一次后再校验。', schoolNotice.extractNoticeFromHtml(text));
        }
        if (!trimmed) {
          if (page > 1) break;
          const pageResponse = await context.get(profile.base + profile.indexPath + '?gnmkdm=' + profile.gnmkdm, { timeout: 20000 });
          const pageText = await pageResponse.text();
          const pageIssue = safeCheckRestriction(pageResponse.status(), pageText);
          if (pageIssue) return { ...pageIssue, pageChecked: false };
          const looksLikeLogin = looksLikeLoginPage(pageText, pageResponse.url());
          const selectionAvailable = pageResponse.ok() && pageResponse.url().includes('/xsxk/') && !looksLikeLogin;
          const pageNotice = schoolNotice.extractNoticeFromHtml(pageText);
          if (!selectionAvailable) return await classifyUnavailableSelection(profile, '课程查询没有返回数据，请稍后重新校验。', pageNotice);
          return {
            status: '待开放',
            message: pageNotice || '教务系统暂未返回课程数据，可能尚未开放。请在选课页点一次查询后再校验。',
            notice: pageNotice,
            pageChecked: true
          };
        }
        let data;
        try { data = JSON.parse(trimmed); }
        catch {
          return await classifyUnavailableSelection(profile, '教务系统返回的不是课程数据；请在选课页查询一次后再校验。', schoolNotice.extractNoticeFromHtml(text));
        }
        let courses;
        if (Array.isArray(data)) courses = data;
        else if (data && typeof data === 'object' && Object.prototype.hasOwnProperty.call(data, 'tmpList')) {
          courses = Array.isArray(data.tmpList) ? data.tmpList : (data.tmpList == null ? [] : null);
        } else courses = null;
        if (!Array.isArray(courses)) {
          return await classifyUnavailableSelection(profile, '教务系统返回的数据结构无法识别；请在选课页查询一次后再校验。');
        }
        const signature = courses.length + '|' +
          String(courses[0] && (courses[0].jxb_id || courses[0].kch || '')) + '|' +
          String(courses[courses.length - 1] && (courses[courses.length - 1].jxb_id || courses[courses.length - 1].kch || ''));
        if (page > 1 && signature === previousSignature) break;
        previousSignature = signature;
        if (!firstHit || (hasSecond && !secondHit)) {
          for (let ci = 0; ci < courses.length; ci++) {
            const c = courses[ci];
            if (!c) continue;
            const role = roleMatcher(c);
            if (!role) continue;
            if (!firstHit && role.primary) firstHit = c;
            if (hasSecond && !secondHit && role.second) secondHit = c;
            if (firstHit && (!hasSecond || secondHit)) break;
          }
        }
        if (firstHit && (!hasSecond || secondHit)) break;
        total += courses.length;
        if (courses.length < pageSize) break;
      }
      if (!hasSecond) {
        // 课程查询 JSON 本身不带选课页原文；再读一次选课页补权威提示，失败时保持 pageChecked:false。
        if (firstHit) return withSelectionPageState(profile, { ...precheckMatchResult(profile, firstHit), pageChecked: false });
      } else if (firstHit || secondHit) {
        return withSelectionPageState(profile, { ...precheckDualResult(profile, firstHit, secondHit), pageChecked: false });
      }
      if (!total) return withSelectionPageState(profile, { status: '待开放', message: '当前课程列表为空，可能尚未开放预选查询。', pageChecked: false });
      return withSelectionPageState(profile, { status: '未匹配', message: hasSecond ? '已查询课程列表，但未找到配置的两门教学班 ID。' : '已查询课程列表，但未找到该教学班 ID。', pageChecked: false });
    } catch {
      return { status: '校验失败', message: '校验时出现系统异常，请重新登录并在选课页面点一次查询后再校验。', pageChecked: false };
    } finally {
      if (context) await context.dispose();
    }
  }

  async function checkLogin(profile) {
    if (runtimeInfo(profile).verifying) return { status: '需要人工验证', message: '请先处理验证窗口。', pageChecked: false };
    if (getHold(profile)) {
      const restricted = checkRestriction(profile);
      if (restricted) return { ...restricted, pageChecked: false };
    }
    const entryIssue = selectionEntryIssue(profile);
    if (entryIssue) return { status: '待配置选课页网址', message: entryIssue, pageChecked: false };
    const stateFile = path.join(runtimeDir(profile), 'state.json');
    if (!hasUsableSession(profile)) return { status: '需要登录', message: '当前选课地址没有该账户的登录会话。', pageChecked: false };
    const expectedEntry = entryKey(profile);
    const expectedAccount = accountKey(profile);
    const hadProfile = listProfiles().some(item => item.id === profile.id);
    const safeCheckRestriction = (status, text) => {
      if (hadProfile) {
        const cur = listProfiles().find(item => item.id === profile.id);
        if (!cur || entryKey(cur) !== expectedEntry || accountKey(cur) !== expectedAccount) {
          return { stale: true, status: '检查失败', message: '账号配置已变更，本次检查已丢弃。', pageChecked: false };
        }
      }
      return checkRestriction(profile, status, text);
    };
    let context;
    try {
      context = await getPlaywright().request.newContext({ storageState: stateFile, extraHTTPHeaders: { Accept: 'text/html,application/xhtml+xml' } });
      const response = await context.get(profile.base + profile.indexPath + '?gnmkdm=' + profile.gnmkdm, { timeout: 20000 });
      const text = await response.text();
      const issue = safeCheckRestriction(response.status(), text);
      if (issue) return { ...issue, pageChecked: false };
      const looksLikeLogin = looksLikeLoginPage(text, response.url());
      if (looksLikeLogin) return { status: '需要登录', message: '登录会话已失效，请重新登录。', pageChecked: true };
      const looksLikeJson = looksLikeJsonText(text);
      const looksLikeSelectionPage = response.ok() && response.url().includes('/xsxk/') && !looksLikeLogin && !looksLikeJson;
      const pageNotice = schoolNotice.extractNoticeFromHtml(text);
      if (looksLikeSelectionPage) {
        return {
          status: '登录有效',
          message: pageNotice || '已能访问选课页面。',
          notice: pageNotice,
          pageChecked: true,
          selectionAvailable: true
        };
      }
      if (response.ok() && sameOrigin(response.url(), profile.base) && !looksLikeJson && looksLikeAuthenticatedPortal(text)) {
        return { status: '登录有效', message: pageNotice || '登录会话有效；选课入口暂未开放。', notice: pageNotice, pageChecked: true, selectionAvailable: false };
      }
      const portalResponse = await context.get(profile.base, { timeout: 20000 });
      const portalText = await portalResponse.text();
      const portalLooksJson = looksLikeJsonText(portalText);
      const portalIssue = safeCheckRestriction(portalResponse.status(), portalText);
      if (portalIssue) return { ...portalIssue, pageChecked: false };
      if (looksLikeLoginPage(portalText, portalResponse.url())) {
        return { status: '需要登录', message: '登录会话已失效，请重新登录。', pageChecked: true };
      }
      if (portalResponse.ok() && sameOrigin(portalResponse.url(), profile.base) && !portalLooksJson && looksLikeAuthenticatedPortal(portalText)) {
        const portalNotice = schoolNotice.extractNoticeFromHtml(portalText);
        return { status: '登录有效', message: portalNotice || '登录会话有效；选课入口暂未开放。', notice: portalNotice, pageChecked: true, selectionAvailable: false };
      }
      return { status: '检查失败', message: '教务系统暂未返回可验证页面，请稍后重试。', pageChecked: false };
    } catch {
      return { status: '检查失败', message: '暂时无法连接教务系统，请稍后重试。', pageChecked: false };
    } finally {
      if (context) await context.dispose();
    }
  }

  async function checkAllLoginProfiles() {
    if (getBatchLoginCheckRunning()) {
      const err = new Error('批量登录检查正在进行中，请稍候再试。');
      err.statusCode = 409;
      throw err;
    }
    setBatchLoginCheckRunning(true);
    try {
      const all = listProfiles();
      const progress = { running: true, kind: 'loginCheck', total: all.length, completed: 0, checked: 0, skipped: 0, currentId: '', currentName: '', startedAt: now() };
      setBatchLoginCheckProgress(progress);
      const summary = { checked: 0, valid: 0, loginRequired: 0, failed: 0 };
      for (const profile of all) {
        progress.currentId = profile.id;
        progress.currentName = profile.name || profile.id;
        if (getHold(profile)) { progress.skipped++; progress.completed++; continue; }
        const expectedEntry = entryKey(profile);
        const expectedAccount = accountKey(profile);
        const result = await callCheckLogin(profile);
        if (result && result.stale) {
          progress.skipped++;
          progress.completed++;
          continue;
        }
        const applied = await mutateProfiles(profiles => {
          const target = profiles.find(item => item.id === profile.id);
          if (!target || entryKey(target) !== expectedEntry || accountKey(target) !== expectedAccount) return false;
          target.loginCheck = { ...result, checkedAt: new Date(now()).toISOString() };
          if (result.status === '登录有效' && result.selectionAvailable === false && !hasCapturedTemplate(target)) {
            target.templateCapture = {
              ...(target.templateCapture || {}),
              status: '等待选课开放',
              message: result.notice || '登录会话已保存；当前选课入口尚未开放，开放后进入选课页查询一次即可。',
              notice: result.notice || '',
              updatedAt: new Date(now()).toISOString()
            };
          }
          if (result.pageChecked !== false) {
            const capturePatch = schoolNotice.staleNoticePatch(
              target.templateCapture,
              result.notice,
              schoolNotice.templateFallbackMessage(target.templateCapture && target.templateCapture.status)
            );
            if (capturePatch) target.templateCapture = { ...target.templateCapture, ...capturePatch };
            const routePatch = schoolNotice.staleNoticePatch(target.routeDiscovery, result.notice, '');
            if (routePatch && target.routeDiscovery && !target.routeDiscovery.verifiedAt) {
              target.routeDiscovery = { ...target.routeDiscovery, ...routePatch };
            }
          }
          appendProfileHistory(target, '登录检查', result.status, result.message);
          return true;
        });
        if (applied) {
          summary.checked++;
          if (result.status === '登录有效') summary.valid++;
          else if (result.status === '需要登录') summary.loginRequired++;
          else summary.failed++;
        } else progress.skipped++;
        progress.checked = summary.checked;
        progress.completed++;
        if (hasUsableSession(profile)) await new Promise(resolve => setTimer(resolve, 250));
      }
      return summary;
    } finally {
      setBatchLoginCheckRunning(false);
      setBatchLoginCheckProgress(null);
    }
  }

  async function precheckAllProfiles() {
    if (getBatchPrecheckRunning()) {
      const err = new Error('批量预检正在进行中，请稍候再试。');
      err.statusCode = 409;
      throw err;
    }
    setBatchPrecheckRunning(true);
    try {
      const all = listProfiles();
      const progress = { running: true, kind: 'precheck', total: all.length, completed: 0, checked: 0, skipped: 0, currentId: '', currentName: '', startedAt: now() };
      setBatchPrecheckProgress(progress);
      const summary = { checked: 0, matched: 0, partial: 0, pending: 0, loginRequired: 0, failed: 0, skipped: 0 };
      for (const profile of all) {
        progress.currentId = profile.id;
        progress.currentName = profile.name || profile.id;
        if (!hasCourseTarget(profile) || selectionEntryIssue(profile) || getHold(profile)) {
          summary.skipped++;
          progress.skipped = summary.skipped;
          progress.completed++;
          continue;
        }
        const expectedInput = precheckInputKey(profile);
        const result = await callPrecheck(profile);
        if (result && result.stale) {
          summary.skipped++;
          progress.skipped = summary.skipped;
          progress.completed++;
          continue;
        }
        const applied = await mutateProfiles(profiles => {
          const target = profiles.find(item => item.id === profile.id);
          if (!target || precheckInputKey(target) !== expectedInput) return false;
          target.precheck = { ...result, inputKey: expectedInput, checkedAt: new Date(now()).toISOString() };
          recordPrecheckLoginState(target, result);
          appendProfileHistory(target, '预选校验', result.status, result.message);
          return true;
        });
        if (applied) {
          summary.checked++;
          if (result.status === '匹配成功') summary.matched++;
          else if (result.status === '部分匹配') { summary.matched++; summary.partial++; }
          else if (result.status === '待开放') summary.pending++;
          else if (result.status === '需要登录') summary.loginRequired++;
          else summary.failed++;
        } else {
          summary.skipped++;
        }
        progress.checked = summary.checked;
        progress.skipped = summary.skipped;
        progress.completed++;
        await new Promise(resolve => setTimer(resolve, 400));
      }
      return summary;
    } finally {
      setBatchPrecheckRunning(false);
      setBatchPrecheckProgress(null);
    }
  }

  async function setAllDryRun(enabled) {
    if (typeof enabled !== 'boolean') {
      const err = new Error('干跑开关必须为布尔值 true 或 false。');
      err.statusCode = 400;
      throw err;
    }
    const value = enabled;
    return await mutateProfiles(profiles => {
      let updated = 0;
      for (const profile of profiles) {
        if (Boolean(profile.dryRun) !== value) updated++;
        profile.dryRun = value;
      }
      return { updated, dryRun: value };
    });
  }

  return {
    normalizeTeachingClass,
    matchesTeachingClass,
    matchesProfileCourse,
    matchedTeachingClass,
    splitTargetList,
    matchedSecondTeachingClass,
    matchesSecondCourse,
    teachingClassMatchEvidence,
    precheckMatchResult,
    precheckDualResult,
    precheck,
    checkLogin,
    checkAllLoginProfiles,
    precheckAllProfiles,
    setAllDryRun
  };
}

module.exports = { createPrecheckDomain };
