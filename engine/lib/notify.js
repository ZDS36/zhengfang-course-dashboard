// lib/notify.js — 日志（控制台/文件/webhook）与可配置消息通知
'use strict';
var fs = require('fs');
var path = require('path');
var http = require('http');
var https = require('https');
var net = require('net');
var dns = require('dns');

var LEVEL_COLOR = {
  info: '\x1b[36m', // cyan
  hit: '\x1b[33m',  // yellow
  ok: '\x1b[32m',   // green
  err: '\x1b[31m',  // red
  warn: '\x1b[35m', // magenta（与黄色命中区分）
  dim: '\x1b[90m'
};
var RESET = '\x1b[0m';

var DEFAULT_EVENTS = {
  success: true,
  failure: true,
  conflict: true,
  verification: true,
  restriction: true,
  schedule: true,
  review_required: true
};

function beep() { try { process.stdout.write('\x07'); } catch (e) {} }

var clock = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: 'numeric', day: 'numeric',
  hour: 'numeric', minute: 'numeric', second: 'numeric', hour12: false
});
var _lastTsSec = -1, _lastTsText = '';
function ts() {
  var now = Date.now();
  var sec = Math.floor(now / 1000);
  if (sec !== _lastTsSec) {
    _lastTsSec = sec;
    _lastTsText = clock.format(now);
  }
  return _lastTsText;
}

function maskWebhookUrl(rawUrl) {
  var s = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (!s) return '';
  try {
    var u = new URL(s);
    var hasPath = Boolean(u.pathname && u.pathname !== '/');
    return u.origin + (hasPath ? '/***' : '') + (u.search ? '?***' : '');
  } catch (e) {
    return '（已配置，已隐藏）';
  }
}

function redactSensitive(text) {
  if (!text) return '';
  return String(text)
    .replace(/("(?:Authorization)"\s*:\s*"(?:Bearer|Basic|Token)\s+)[^"]+/gi, '$1[已脱敏]')
    .replace(/(Authorization\s*:\s*(?:Bearer|Basic|Token)\s+)"?[^\s;,"']+"?/gi, '$1[已脱敏]')
    .replace(/(\bCookie\s*:\s*)[^\r\n]+/gi, '$1[已脱敏]')
    .replace(/("[a-z0-9_-]*(?:password|passwd|pwd|pass|secret|token|key|webhook)"\s*:\s*")[^"]*/gi, '$1[已脱敏]')
    .replace(/(\b[a-z0-9_-]*(?:password|passwd|pwd|pass|secret|token|key|webhook)\s*[:=]\s*)[^\s&;,"']+/gi, '$1[已脱敏]')
    .replace(/(JSESSIONID|cookie)\s*[:=]\s*[^\s;,"']+/gi, '$1=[已脱敏]')
    .replace(/\b(\d{4})\d{4,}(\d{2,3})\b/g, '$1****$2')
    .replace(/https?:\/\/[^\s"'<>]+/gi, function (m) {
      try {
        var u = new URL(m);
        if ((u.pathname && u.pathname !== '/') || u.search || u.hash || u.username || u.password) {
          return u.origin + ((u.pathname && u.pathname !== '/') ? '/***' : '') + (u.search ? '?***' : '') + (u.hash ? '#***' : '');
        }
        return m;
      } catch (e) {
        return '[链接已脱敏]';
      }
    });
}

function isInQuietHours(quietHours, nowDate) {
  if (!quietHours || !quietHours.enabled) return false;
  var start = String(quietHours.start || '');
  var end = String(quietHours.end || '');
  if (!/^\d{2}:\d{2}$/.test(start) || !/^\d{2}:\d{2}$/.test(end)) return false;
  var d = nowDate || new Date();
  var cur = d.getHours() * 60 + d.getMinutes();
  var s = Number(start.slice(0, 2)) * 60 + Number(start.slice(3, 5));
  var e = Number(end.slice(0, 2)) * 60 + Number(end.slice(3, 5));
  if (s === e) return false;
  return s < e ? (cur >= s && cur < e) : (cur >= s || cur < e);
}

function normalizeNotifyConfig(raw) {
  var c = raw && typeof raw === 'object' ? raw : {};
  var events = Object.assign({}, DEFAULT_EVENTS);
  if (c.events && typeof c.events === 'object') {
    Object.keys(DEFAULT_EVENTS).forEach(function (k) {
      if (typeof c.events[k] === 'boolean') events[k] = c.events[k];
    });
  }
  var dedupSec = Number(c.dedupSec);
  var timeoutMs = Number(c.timeoutMs);
  return {
    enabled: c.enabled === true,
    webhookEnabled: c.webhookEnabled === true,
    webhook: typeof c.webhook === 'string' ? c.webhook.trim() : '',
    beep: c.beep !== false,
    redact: c.redact !== false,
    dedupSec: Number.isFinite(dedupSec) && dedupSec >= 0 ? Math.min(3600, dedupSec) : 60,
    timeoutMs: Number.isFinite(timeoutMs) && timeoutMs >= 200 ? Math.min(5000, timeoutMs) : 3000,
    quietHours: {
      enabled: Boolean(c.quietHours && c.quietHours.enabled),
      start: (c.quietHours && c.quietHours.start) || '23:00',
      end: (c.quietHours && c.quietHours.end) || '07:00'
    },
    events: events
  };
}

function isPrivateIpv4(ip) {
  var parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some(function (n) { return !Number.isInteger(n) || n < 0 || n > 255; })) return true;
  var a = parts[0], b = parts[1], c = parts[2];
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 0 && c === 0) return true;
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a >= 224) return true;
  return false;
}

function expandIpv6(ip) {
  var host = String(ip || '').toLowerCase().split('%')[0];
  var v4Tail = null;
  var lastColon = host.lastIndexOf(':');
  if (lastColon !== -1 && host.indexOf('.', lastColon) !== -1) {
    var tail = host.slice(lastColon + 1);
    var octets = tail.split('.').map(Number);
    if (octets.length !== 4 || octets.some(function (n) { return !Number.isInteger(n) || n < 0 || n > 255; })) return null;
    v4Tail = [((octets[0] << 8) | octets[1]), ((octets[2] << 8) | octets[3])];
    host = host.slice(0, lastColon);
  }
  var halves = host.split('::');
  if (halves.length > 2) return null;
  var left = halves[0] ? halves[0].split(':').filter(Boolean) : [];
  var right = halves.length === 2 && halves[1] ? halves[1].split(':').filter(Boolean) : [];
  var totalGroups = v4Tail ? 6 : 8;
  if (halves.length === 1 && left.length !== totalGroups) return null;
  if (halves.length === 2 && left.length + right.length >= totalGroups) return null;
  var missing = halves.length === 2 ? totalGroups - left.length - right.length : 0;
  var groups = left.concat(new Array(missing).fill('0'), right).map(function (g) { return parseInt(g, 16); });
  if (groups.some(function (n) { return !Number.isInteger(n) || n < 0 || n > 0xffff; })) return null;
  if (v4Tail) groups.push(v4Tail[0], v4Tail[1]);
  return groups.length === 8 ? groups : null;
}

function embeddedIpv4(groups) {
  var g = groups;
  return [(g[6] >> 8) & 255, g[6] & 255, (g[7] >> 8) & 255, g[7] & 255].join('.');
}

function isPrivateOrLoopbackHost(hostname) {
  var host = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (!host) return true;
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return true;
  var ipVer = net.isIP(host);
  if (ipVer === 4) return isPrivateIpv4(host);
  if (ipVer === 6) {
    var groups = expandIpv6(host);
    if (!groups) return true;
    var allZeroPrefix = groups[0] === 0 && groups[1] === 0 && groups[2] === 0 && groups[3] === 0 && groups[4] === 0;
    // :: (unspecified) 与 ::1 (loopback)
    if (allZeroPrefix && groups[5] === 0 && groups[6] === 0 && (groups[7] === 0 || groups[7] === 1)) return true;
    // IPv4-mapped (::ffff:a.b.c.d / 0:0:0:0:0:ffff:xxxx:xxxx)
    if (allZeroPrefix && groups[5] === 0xffff) return isPrivateIpv4(embeddedIpv4(groups));
    // IPv4-compatible (::a.b.c.d)
    if (allZeroPrefix && groups[5] === 0) return isPrivateIpv4(embeddedIpv4(groups));
    // NAT64 well-known (64:ff9b::/96) & local-use (64:ff9b:1::/48)
    if (groups[0] === 0x0064 && groups[1] === 0xff9b &&
        ((groups[2] === 0 && groups[3] === 0 && groups[4] === 0 && groups[5] === 0) || groups[2] === 1)) {
      return isPrivateIpv4(embeddedIpv4(groups));
    }
    // 6to4 (2002::/16)
    if (groups[0] === 0x2002) return true;
    // ULA fc00::/7 & Link-local fe80::/10
    if ((groups[0] & 0xfe00) === 0xfc00 || (groups[0] & 0xffc0) === 0xfe80) return true;
    return false;
  }
  return false;
}

function validateWebhookUrl(rawUrl) {
  var s = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (!s) return { ok: false, error: 'Webhook 地址不能为空。' };
  if (s.length > 2048) return { ok: false, error: 'Webhook 地址过长（最多 2048 字符）。' };
  var u;
  try { u = new URL(s); } catch (e) { return { ok: false, error: 'Webhook 地址格式无效。' }; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    return { ok: false, error: 'Webhook 地址只支持 HTTP 或 HTTPS。' };
  }
  if (u.username || u.password) {
    return { ok: false, error: 'Webhook 地址不能包含账号或密码。' };
  }
  if (isPrivateOrLoopbackHost(u.hostname)) {
    return { ok: false, error: 'Webhook 地址禁止指向本机、回环或内网地址。' };
  }
  return { ok: true, url: u };
}

function createNotifier(rawCfg, options) {
  var config = normalizeNotifyConfig(rawCfg);
  var opts = options || {};
  var postFn = opts.postFn || postWebhook;
  var nowFn = opts.nowFn || function () { return Date.now(); };
  var recent = new Map();

  function send(eventType, title, body, meta) {
    var status = meta && meta.status;
    // 严格规则：未知/待确认状态绝不能报成功
    if (eventType === 'success' && (status === 'unknown' || status === 'pending')) {
      eventType = 'review_required';
      title = '选课结果待确认（请勿视为成功）';
    }
    if (!config.enabled) return { sent: false, reason: 'disabled' };
    if (eventType && config.events[eventType] === false) return { sent: false, reason: 'unsubscribed' };
    if (isInQuietHours(config.quietHours, new Date(nowFn()))) return { sent: false, reason: 'quiet_hours' };

    var safeTitle = config.redact ? redactSensitive(title) : String(title || '');
    var safeBody = config.redact ? redactSensitive(body) : String(body || '');
    var dedupKey = [eventType || 'info', safeTitle, safeBody].join('|');
    var now = nowFn();
    var last = recent.get(dedupKey);
    if (last && (now - last) < config.dedupSec * 1000) {
      return { sent: false, reason: 'deduplicated' };
    }
    recent.set(dedupKey, now);
    if (recent.size > 200) {
      var oldest = recent.keys().next().value;
      recent.delete(oldest);
    }

    var webhookDispatched = false;
    if (config.webhookEnabled && config.webhook && validateWebhookUrl(config.webhook).ok) {
      webhookDispatched = true;
      // 非阻塞外发，超时自动销毁，绝不阻塞选课热路径
      try { postFn(config.webhook, safeTitle, safeBody, config.timeoutMs); } catch (e) {}
    }
    return { sent: true, webhookDispatched: webhookDispatched, title: safeTitle, body: safeBody };
  }

  return { config: config, send: send };
}

function makeLogger(cfg, write) {
  var logFile = path.resolve(__dirname, '..', cfg.logFile || 'grab.log');
  var stream = null;
  if (!cfg.managedLog) {
    try { stream = fs.createWriteStream(logFile, { flags: 'a', encoding: 'utf8' }); } catch (e) { stream = null; }
  }
  var lines = [];

  function log(msg, level) {
    level = level || 'info';
    var time = ts();
    var line = '[' + time + '] ' + msg;
    var color = LEVEL_COLOR[level] || '';
    if (write) write(line + '\n');
    else console.log(color ? color + line + RESET : line);
    if (stream) { try { stream.write(line + '\n'); } catch (e) {} }
    if (!cfg.managedLog) {
      lines.push({ t: time, level: level, msg: msg });
      if (lines.length > 200) lines.shift();
    }
  }

  var notifier = createNotifier(cfg.notify || {});

  function notify(title, body, eventType, meta) {
    var effectiveEvent = eventType || 'info';
    var effectiveTitle = title;
    if (effectiveEvent === 'success' && meta && (meta.status === 'unknown' || meta.status === 'pending')) {
      effectiveEvent = 'review_required';
      effectiveTitle = '选课结果待确认（请勿视为成功）';
    }
    var safeTitle = cfg.notify && cfg.notify.redact === false ? effectiveTitle : redactSensitive(effectiveTitle);
    var safeBody = cfg.notify && cfg.notify.redact === false ? body : redactSensitive(body);
    log('[通知] ' + safeTitle + (safeBody ? ' - ' + safeBody : ''), 'warn');
    if (cfg.notify && cfg.notify.enabled && cfg.notify.webhookEnabled && cfg.notify.webhook) {
      notifier.send(effectiveEvent, effectiveTitle, body || '', meta);
    } else if (cfg.notify && cfg.notify.webhook && cfg.notify.webhookEnabled === undefined) {
      // 旧配置未显式声明 webhookEnabled 时，默认不再静默外发，保持隐私安全。
    }
    if (cfg.notify && cfg.notify.beep) beep();
  }

  return { log: log, notify: notify, lines: lines, notifier: notifier };
}

function safeWebhookLookup(hostname, opts, cb) {
  if (typeof opts === 'function') { cb = opts; opts = {}; }
  dns.lookup(hostname, opts, function (err, address, family) {
    if (err) return cb(err);
    if (Array.isArray(address)) {
      if (!address.length) return cb(new Error('Empty webhook DNS result'));
      for (var i = 0; i < address.length; i++) {
        var entry = address[i];
        if (!entry || isPrivateOrLoopbackHost(entry.address)) {
          return cb(new Error('Blocked private webhook IP'));
        }
      }
      return cb(null, address);
    }
    if (isPrivateOrLoopbackHost(address)) {
      return cb(new Error('Blocked private webhook IP'));
    }
    return cb(null, address, family);
  });
}

// 通用 webhook：POST JSON {title, desp}。兼容 ServerChan / PushPlus 类推送。
function postWebhook(url, title, body, timeoutMs) {
  var checked = validateWebhookUrl(url);
  if (!checked.ok) return;
  var u = checked.url;
  var lib = u.protocol === 'https:' ? https : http;
  var payload = JSON.stringify({ title: title, desp: body });
  var options = {
    hostname: u.hostname,
    port: u.port || (lib === https ? 443 : 80),
    path: u.pathname + u.search,
    method: 'POST',
    lookup: safeWebhookLookup,
    headers: {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(payload)
    }
  };
  var req = lib.request(options, function (res) {
    res.resume();
    res.on('end', function () {});
  });
  req.on('error', function () {});
  req.setTimeout(Math.min(5000, Math.max(200, Number(timeoutMs) || 3000)), function () { req.destroy(); });
  req.end(payload);
}

module.exports = {
  DEFAULT_EVENTS: DEFAULT_EVENTS,
  makeLogger: makeLogger,
  beep: beep,
  maskWebhookUrl: maskWebhookUrl,
  redactSensitive: redactSensitive,
  isInQuietHours: isInQuietHours,
  normalizeNotifyConfig: normalizeNotifyConfig,
  createNotifier: createNotifier,
  validateWebhookUrl: validateWebhookUrl,
  isPrivateOrLoopbackHost: isPrivateOrLoopbackHost,
  postWebhook: postWebhook
};
