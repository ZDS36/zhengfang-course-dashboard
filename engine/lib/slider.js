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

// 正方教务 zfdun 滑块验证（`.zfdun_container`）自动处理。
// 只读取当前页面（或同源可见 iframe）上已经加载的同源图片与 DOM，用真实鼠标事件拖动滑块；
// 验证请求由页面自身的 zfdun_captcha.js 在 mouseup 后发出，这里不构造任何请求。
//
// 缺口识别：拼图块（带透明通道）是缺口处的原始纹理；在拼图 alpha>200 的掩码内，
// 优先对「拼图亮度」与「背景图在 dx 处的亮度」做归一化互相关（NCC），dx 扫 0..maxMove 取峰值；
// 低置信度或平坦底图场景进入复核路径，融合「拼图边界轮廓带定向通量/阶跃」与「内部 3x3 Sobel 梯度幅值 NCC」。
// 轨迹：按下后停顿 → 先加速后减速 → 不等间隔采样 → x/y 抖动 → 中途轻微回拉 →
// 超调 2~5px 再回正 → 松手前停顿。

var DEFAULT_ATTEMPTS = 6;
var MIN_SCORE = 0.15; // NCC/融合峰值低于该值视为识别不可靠

function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }

function smoothstep5(u) { return u * u * u * (10 + u * (-15 + 6 * u)); }

function safeOrigin(raw) {
  try {
    var u = new URL(String(raw || ''));
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    return u.origin;
  } catch (e) { return ''; }
}

function sameOriginUrl(url, base) {
  var o1 = safeOrigin(url), o2 = safeOrigin(base);
  return !!(o1 && o2 && o1 === o2);
}

function randn(rnd) {
  var r = typeof rnd === 'function' ? rnd : Math.random;
  var u = 0, v = 0;
  while (u === 0) u = r();
  while (v === 0) v = r();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

// dist：拼图需要移动的像素；maxMove：控制条可移动上限。返回相对按下点的坐标与相对毫秒。
function buildTrack(dist, maxMove, rnd) {
  var r = typeof rnd === 'function' ? rnd : Math.random;
  dist = Number(dist); maxMove = Number(maxMove);
  if (!isFinite(dist) || dist < 0) dist = 0;
  if (!isFinite(maxMove) || maxMove < 0) maxMove = 0;
  if (dist > maxMove) dist = maxMove;
  function range(a, b) { return a + r() * (b - a); }
  var points = [];
  var reaction = range(70, 120);
  var moveDur = clamp(dist * range(6, 8.5) + range(120, 220), 480, 1100);
  var room = Math.max(0, maxMove - dist);
  var overshoot = Math.min(range(2, 5), room);
  var baseEnd = dist + overshoot;
  var dipAt = range(0.35, 0.75);
  var dipAmp = r() < 0.7 ? range(0.5, 1.8) : 0;
  var nx = 0, yy = 0, vy = 0, u = 0;
  while (u < 1) {
    var dt = clamp(randn(r) * 3.0 + 17, 9, 34);
    u = Math.min(1, u + dt / moveDur);
    var t = reaction + u * moveDur;
    var p = smoothstep5(u);
    var env = u >= 1 ? 0 : Math.pow(Math.sin(Math.PI * u), 0.7);
    nx = nx * 0.86 + randn(r) * 0.7;
    var jitter = nx * env * (0.9 + dist * 0.012);
    var dip = u >= 1 ? 0 : dipAmp * Math.exp(-Math.pow(u - dipAt, 2) / (2 * 0.03 * 0.03));
    var x = clamp(baseEnd * p + jitter - dip, 0, maxMove);
    vy = vy * 0.8 + randn(r) * 0.35;
    yy = clamp(yy + vy, -3, 3);
    points.push({ t: t, x: u >= 1 ? baseEnd : x, y: yy });
    if (u >= 1) break;
  }
  var corrDur = range(50, 100);
  var tc = 0;
  while (tc < corrDur) {
    var cdt = clamp(randn(r) * 2.5 + 13, 7, 28);
    tc = Math.min(corrDur, tc + cdt);
    var cp = smoothstep5(tc / corrDur);
    var cx = baseEnd - overshoot * cp;
    nx = nx * 0.85 + randn(r) * 0.4;
    vy = vy * 0.8 + randn(r) * 0.3;
    yy = clamp(yy + vy, -3, 3);
    points.push({ t: reaction + moveDur + tc, x: tc >= corrDur ? dist : clamp(cx + nx * 0.4, 0, maxMove), y: yy });
  }
  var hold = range(50, 80);
  return {
    points: points, hold: hold, reaction: reaction, moveDur: moveDur,
    overshoot: overshoot, totalMs: reaction + moveDur + corrDur + hold
  };
}

function summarizeTrack(points) {
  var dts = [], reversals = 0, yMin = 0, yMax = 0;
  for (var i = 1; i < points.length; i++) {
    dts.push(Math.round(points[i].t - points[i - 1].t));
    if (points[i].x - points[i - 1].x < -0.05) reversals++;
    if (points[i].y < yMin) yMin = points[i].y;
    if (points[i].y > yMax) yMax = points[i].y;
  }
  dts.sort(function (a, b) { return a - b; });
  return {
    steps: points.length - 1,
    durationMs: points.length ? Math.round(points[points.length - 1].t - points[0].t) : 0,
    dtMin: dts[0] || 0, dtMax: dts[dts.length - 1] || 0,
    dtDistinct: new Set(dts).size,
    reversals: reversals,
    yMin: yMin, yMax: yMax,
    finalDx: points.length ? points[points.length - 1].x : 0
  };
}

// 低置信度/平坦底图复核：融合「边界轮廓带定向通量与阶跃」+「内部 3x3 Sobel 梯度幅值 NCC」+ 亮度 NCC。
function refineLocateGap(lum, pieceLum, alpha, W, H, PW, PH, minX, maxX, minY, maxY, limit, lumScores, pvar, n, nonAdjMargin) {
  var totalDx = limit + 1;
  var x, y, k, dx;

  // --- 信号 A：拼图 4 邻域边界轮廓带定向通量与无符号阶跃 ---
  var capCross = 0;
  var dirs = [[-1, 0], [1, 0], [0, -1], [0, 1]];
  var di, ox, oy, nx, ny, rowOff;
  for (y = minY; y <= maxY; y++) {
    rowOff = y * PW;
    for (x = minX; x <= maxX; x++) {
      if (alpha[rowOff + x] <= 200) continue;
      for (di = 0; di < 4; di++) {
        nx = x + dirs[di][0];
        ny = y + dirs[di][1];
        if (nx < 0 || nx >= PW || ny < 0 || ny >= PH || alpha[ny * PW + nx] <= 200) capCross++;
      }
    }
  }
  var contourScores = new Float64Array(totalDx);
  var maxC = 0;
  if (capCross > 0) {
    var cInOff = new Int32Array(capCross);
    var cOutOff = new Int32Array(capCross);
    var cOutX = new Int32Array(capCross);
    var cOutYValid = new Uint8Array(capCross);
    var cIsHoriz = new Uint8Array(capCross);
    var ci = 0;
    for (y = minY; y <= maxY; y++) {
      rowOff = y * PW;
      var bgInRow = y * W;
      for (x = minX; x <= maxX; x++) {
        if (alpha[rowOff + x] <= 200) continue;
        for (di = 0; di < 4; di++) {
          ox = dirs[di][0]; oy = dirs[di][1];
          nx = x + ox; ny = y + oy;
          if (nx < 0 || nx >= PW || ny < 0 || ny >= PH || alpha[ny * PW + nx] <= 200) {
            cInOff[ci] = bgInRow + x;
            cOutOff[ci] = ny * W + nx;
            cOutX[ci] = nx;
            cOutYValid[ci] = (ny >= 0 && ny < H) ? 1 : 0;
            cIsHoriz[ci] = ox !== 0 ? 1 : 0;
            ci++;
          }
        }
      }
    }
    var flux = new Float64Array(totalDx);
    var edge = new Float64Array(totalDx);
    var hvBal = new Float64Array(totalDx);
    var sumF = 0, sumE = 0;
    for (dx = 0; dx <= limit; dx++) {
      var signedSum = 0, absSum = 0, cnt = 0;
      var absH = 0, cntH = 0, absV = 0, cntV = 0;
      for (var c = 0; c < ci; c++) {
        if (!cOutYValid[c]) continue;
        var outX = cOutX[c] + dx;
        if (outX < 0 || outX >= W) continue;
        var diff = lum[cInOff[c] + dx] - lum[cOutOff[c] + dx];
        var ad = diff < 0 ? -diff : diff;
        signedSum += diff;
        absSum += ad;
        cnt++;
        if (cIsHoriz[c]) { absH += ad; cntH++; }
        else { absV += ad; cntV++; }
      }
      var fVal = cnt ? (signedSum < 0 ? -signedSum : signedSum) / cnt : 0;
      var eVal = cnt ? absSum / cnt : 0;
      var eH = cntH ? absH / cntH : 0;
      var eV = cntV ? absV / cntV : 0;
      var eMaxHV = eH > eV ? eH : eV;
      var eMinHV = eH < eV ? eH : eV;
      flux[dx] = fVal;
      edge[dx] = eVal;
      hvBal[dx] = (cntH > 0 && cntV > 0 && eMaxHV > 1e-6) ? (eMinHV / eMaxHV) : 0;
      sumF += fVal;
      sumE += eVal;
    }
    var muF = sumF / totalDx, muE = sumE / totalDx;
    var varF = 0, varE = 0;
    for (dx = 0; dx <= limit; dx++) {
      var df = flux[dx] - muF;
      var de = edge[dx] - muE;
      varF += df * df;
      varE += de * de;
    }
    var sdF = Math.sqrt(varF / totalDx);
    var sdE = Math.sqrt(varE / totalDx);
    for (dx = 0; dx <= limit; dx++) {
      var f = flux[dx], e = edge[dx];
      var hvGate = clamp(hvBal[dx] / 0.25, 0, 1);
      var zF = sdF > 1e-6 ? (f - muF) / sdF : 0;
      var fStr = f >= 2.5 ? f / (f + 10) : 0;
      var fCoh = e > 1e-6 ? f / e : 0;
      var fCohGate = fCoh >= 0.5 ? clamp((fCoh - 0.3) / 0.55, 0, 1) : 0.12 * (fCoh / 0.5) * (fCoh / 0.5);
      var fPeak = clamp((zF - 2.2) / 4.5, 0, 1);
      var cFlux = fStr * fCohGate * fPeak * hvGate;

      var zE = sdE > 1e-6 ? (e - muE) / sdE : 0;
      var eStr = e >= 3.0 ? e / (e + 12) : 0;
      var eRel = clamp((e - muE) / (muE + 10), 0, 1);
      var ePeak = clamp((zE - 2.8) / 4.2, 0, 1);
      var cEdge = eStr * eRel * ePeak * hvGate;

      var cs = cFlux > cEdge ? cFlux : cEdge;
      contourScores[dx] = cs;
      if (cs > maxC) maxC = cs;
    }
  }

  // --- 信号 B：拼图内部 3x3 Sobel 梯度幅值 NCC（仅内部有足够纹理时计算）---
  var iMinY = minY + 1, iMaxY = maxY - 1, iMinX = minX + 1, iMaxX = maxX - 1;
  var intRowActive = new Uint8Array(PH);
  var irY = [], irX0 = [], irX1 = [], irPStart = [];
  var nInt = 0, pGsum = 0;
  var gradRuns = 0;
  if (iMinY <= iMaxY && iMinX <= iMaxX) {
    for (y = iMinY; y <= iMaxY; y++) {
      var pR0 = (y - 1) * PW, pR1 = y * PW, pR2 = (y + 1) * PW;
      var inRun = false;
      for (x = iMinX; x <= iMaxX; x++) {
        var inside8 =
          alpha[pR1 + x] > 200 &&
          alpha[pR0 + x - 1] > 200 && alpha[pR0 + x] > 200 && alpha[pR0 + x + 1] > 200 &&
          alpha[pR1 + x - 1] > 200 && alpha[pR1 + x + 1] > 200 &&
          alpha[pR2 + x - 1] > 200 && alpha[pR2 + x] > 200 && alpha[pR2 + x + 1] > 200;
        if (inside8) {
          if (!inRun) { inRun = true; irY.push(y); irX0.push(x); irPStart.push(nInt); intRowActive[y] = 1; }
          nInt++;
        } else if (inRun) {
          irX1.push(x - 1);
          gradRuns++;
          inRun = false;
        }
      }
      if (inRun) { irX1.push(iMaxX); gradRuns++; }
    }
  }
  var pGPacked = null;
  var pGvar = 0;
  var pGmean = 0;
  if (nInt >= 16 && gradRuns > 0) {
    pGPacked = new Int32Array(nInt);
    var gi = 0;
    for (var gr = 0; gr < gradRuns; gr++) {
      y = irY[gr];
      var r0 = (y - 1) * PW, r1 = y * PW, r2 = (y + 1) * PW;
      for (x = irX0[gr]; x <= irX1[gr]; x++) {
        var p00 = pieceLum[r0 + x - 1], p01 = pieceLum[r0 + x], p02 = pieceLum[r0 + x + 1];
        var p10 = pieceLum[r1 + x - 1],                        p12 = pieceLum[r1 + x + 1];
        var p20 = pieceLum[r2 + x - 1], p21 = pieceLum[r2 + x], p22 = pieceLum[r2 + x + 1];
        var gx = (p02 + 2 * p12 + p22) - (p00 + 2 * p10 + p20);
        var gy = (p20 + 2 * p21 + p22) - (p00 + 2 * p01 + p02);
        var gmag = (gx < 0 ? -gx : gx) + (gy < 0 ? -gy : gy);
        pGPacked[gi++] = gmag;
        pGsum += gmag;
      }
    }
    pGmean = pGsum / nInt;
    for (gi = 0; gi < nInt; gi++) {
      var gdv = pGPacked[gi] - pGmean;
      pGvar += gdv * gdv;
    }
  }
  var hasGrad = !!(nInt >= 16 && pGvar >= 9 * nInt);
  var gradScores = null;
  var maxG = 0;
  if (hasGrad) {
    var intActiveMap = new Int32Array(PH);
    var intActiveRows = 0;
    for (y = iMinY; y <= iMaxY; y++) {
      if (intRowActive[y]) intActiveMap[y] = intActiveRows++;
    }
    var gStride = W + 1;
    var bgGrad = new Int32Array(intActiveRows * W);
    var rowG = W > 32768 ? new Float64Array(intActiveRows * gStride) : new Int32Array(intActiveRows * gStride);
    var rowG2 = new Float64Array(intActiveRows * gStride);
    for (y = iMinY; y <= iMaxY; y++) {
      if (!intRowActive[y]) continue;
      var iar = intActiveMap[y];
      var gOut = iar * W;
      var gPref = iar * gStride;
      var bR0 = (y > 0 ? y - 1 : 0) * W;
      var bR1 = y * W;
      var bR2 = (y + 1 < H ? y + 1 : H - 1) * W;
      var gAcc = 0, gAcc2 = 0;
      for (x = 0; x < W; x++) {
        var xm = x > 0 ? x - 1 : 0;
        var xp = x + 1 < W ? x + 1 : W - 1;
        var a00 = lum[bR0 + xm], a01 = lum[bR0 + x], a02 = lum[bR0 + xp];
        var a10 = lum[bR1 + xm],                     a12 = lum[bR1 + xp];
        var a20 = lum[bR2 + xm], a21 = lum[bR2 + x], a22 = lum[bR2 + xp];
        var bgx = (a02 + 2 * a12 + a22) - (a00 + 2 * a10 + a20);
        var bgy = (a20 + 2 * a21 + a22) - (a00 + 2 * a01 + a02);
        var bgm = (bgx < 0 ? -bgx : bgx) + (bgy < 0 ? -bgy : bgy);
        bgGrad[gOut + x] = bgm;
        gAcc += bgm;
        gAcc2 += bgm * bgm;
        rowG[gPref + x + 1] = gAcc;
        rowG2[gPref + x + 1] = gAcc2;
      }
    }
    var gRowOff = new Int32Array(gradRuns);
    var gPrefOff = new Int32Array(gradRuns);
    var gX0 = new Int32Array(gradRuns);
    var gX1 = new Int32Array(gradRuns);
    var gLen = new Int32Array(gradRuns);
    var gPStart = new Int32Array(gradRuns);
    for (gr = 0; gr < gradRuns; gr++) {
      var gry = intActiveMap[irY[gr]];
      gRowOff[gr] = gry * W;
      gPrefOff[gr] = gry * gStride;
      gX0[gr] = irX0[gr];
      gX1[gr] = irX1[gr];
      gLen[gr] = irX1[gr] - irX0[gr] + 1;
      gPStart[gr] = irPStart[gr];
    }
    var invPGnorm = 1 / (Math.sqrt(pGvar) || 1e-6);
    var invNInt = 1 / nInt;
    gradScores = new Float64Array(totalDx);
    for (dx = 0; dx <= limit; dx++) {
      var gs = 0, gs2 = 0, gdot = 0;
      for (gr = 0; gr < gradRuns; gr++) {
        var gx0 = gX0[gr] + dx;
        var gx1p = gX1[gr] + dx + 1;
        var gp = gPrefOff[gr];
        gs += rowG[gp + gx1p] - rowG[gp + gx0];
        gs2 += rowG2[gp + gx1p] - rowG2[gp + gx0];
        var gbOff = gRowOff[gr] + gx0;
        var gpi = gPStart[gr];
        var glen = gLen[gr];
        var gj = 0;
        for (; gj + 3 < glen; gj += 4) {
          gdot += pGPacked[gpi + gj] * bgGrad[gbOff + gj] +
                  pGPacked[gpi + gj + 1] * bgGrad[gbOff + gj + 1] +
                  pGPacked[gpi + gj + 2] * bgGrad[gbOff + gj + 2] +
                  pGPacked[gpi + gj + 3] * bgGrad[gbOff + gj + 3];
        }
        for (; gj < glen; gj++) gdot += pGPacked[gpi + gj] * bgGrad[gbOff + gj];
      }
      var gcov = gdot - pGmean * gs;
      var gvarr = gs2 - gs * gs * invNInt;
      var gsc = gvarr > 1e-6 ? gcov * invPGnorm / Math.sqrt(gvarr) : -2;
      gradScores[dx] = gsc;
      if (gsc > maxG) maxG = gsc;
    }
  }

  // --- 自适应权重融合 ---
  var maxL = -2;
  for (dx = 0; dx <= limit; dx++) {
    if (lumScores[dx] > maxL) maxL = lumScores[dx];
  }
  var texW = pvar > 1e-6 ? clamp((Math.sqrt(pvar / n) - 1.5) / 8.0, 0, 1) : 0;
  var lumDistinct = clamp(nonAdjMargin / 0.18, 0, 1);
  var lumSupport = (maxL > 0 ? maxL : 0) * lumDistinct;
  var wL = texW * (0.20 + 0.35 * lumDistinct);
  var gradW = hasGrad ? clamp((Math.sqrt(pGvar / nInt) - 3.0) / 16.0, 0, 1) : 0;
  var wG = hasGrad ? gradW * (maxG >= 0.15 ? 0.45 : 0.15) : 0;
  // 防误报门控：当拼图本身具有显著内部纹理（hasGrad）但亮度 NCC 与内部梯度 NCC 均无支撑时，
  // 禁止仅凭背景边缘对齐拼图轮廓把无缺口/无关底图推过 MIN_SCORE。
  var unsupportedTextured = hasGrad && maxG < 0.18 && lumSupport < 0.22;
  var wC = (wL + wG) <= 1e-6 ? 1 : (unsupportedTextured ? 0 : (maxC >= 0.12 ? 0.55 : 0.15));
  var wSum = wL + wG + wC;
  var fBestDx = 0, fBestScore = -2, fSecond = -2;
  for (dx = 0; dx <= limit; dx++) {
    var lPos = lumScores[dx] > 0 ? lumScores[dx] : 0;
    var gPos = (hasGrad && gradScores[dx] > 0) ? gradScores[dx] : 0;
    var cPos = wC > 0 ? contourScores[dx] : 0;
    var fused = wSum > 0 ? (wL * lPos + wG * gPos + wC * cPos) / wSum : 0;
    if (fused > fBestScore) { fSecond = fBestScore; fBestScore = fused; fBestDx = dx; }
    else if (fused > fSecond) fSecond = fused;
  }
  return { dx: fBestDx, score: fBestScore, margin: fBestScore - fSecond, refined: true };
}

// probe：readProbe() 取到的亮度/alpha 数组。返回 {dx, score, margin[, refined]} 或 null。
function locateGapFull(probe) {
  if (!probe) return null;
  var W = probe.W, H = probe.H, PW = probe.PW, PH = probe.PH;
  if (!(W > 0) || !(H > 0) || !(PW > 0) || !(PH > 0) ||
      !isFinite(W) || !isFinite(H) || !isFinite(PW) || !isFinite(PH) ||
      Math.floor(W) !== W || Math.floor(H) !== H ||
      Math.floor(PW) !== PW || Math.floor(PH) !== PH ||
      PW > W || PH > H) return null;
  if (!probe.lum || probe.lum.length < W * H) return null;
  if (!probe.pieceLum || probe.pieceLum.length < PW * PH) return null;
  if (!probe.alpha || probe.alpha.length < PW * PH) return null;
  var lum = probe.lum, pieceLum = probe.pieceLum, alpha = probe.alpha;
  // maxMoveNatural 为图片自然像素单位（与 NCC 的 dx 同单位）；旧调用只给 maxMove 时按自然像素处理。
  var rawMaxMove = probe.maxMoveNatural != null ? probe.maxMoveNatural : probe.maxMove;
  if (rawMaxMove != null && (typeof rawMaxMove !== 'number' || !isFinite(rawMaxMove))) return null;
  var maxMove = rawMaxMove | 0;
  var minX = PW, maxX = -1, minY = PH, maxY = -1;
  var x, y, k;
  for (y = 0; y < PH; y++) {
    for (x = 0; x < PW; x++) {
      if (alpha[y * PW + x] > 200) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return null;
  var n = 0, psum = 0;
  var runCount = 0;
  var runY = [], runX0 = [], runX1 = [], runPStart = [];
  var rowActive = new Uint8Array(PH);
  for (y = minY; y <= maxY; y++) {
    var rowOff = y * PW;
    var inRun = false;
    for (x = minX; x <= maxX; x++) {
      k = rowOff + x;
      if (alpha[k] > 200) {
        if (!inRun) { inRun = true; runY.push(y); runX0.push(x); runPStart.push(n); rowActive[y] = 1; }
        n++; psum += pieceLum[k];
      } else if (inRun) {
        runX1.push(x - 1);
        runCount++;
        inRun = false;
      }
    }
    if (inRun) { runX1.push(maxX); runCount++; }
  }
  if (!n || !runCount) return null;
  var limit = Math.min(maxMove, W - 1 - maxX);
  if (limit < 0) return null;
  var pPacked = new Uint8Array(n);
  var pmean = psum / n;
  var pvar = 0;
  var m = 0;
  for (y = minY; y <= maxY; y++) {
    if (!rowActive[y]) continue;
    var pRow = y * PW;
    for (x = minX; x <= maxX; x++) {
      k = pRow + x;
      if (alpha[k] > 200) {
        var pv = pieceLum[k];
        pPacked[m++] = pv;
        var dv = pv - pmean;
        pvar += dv * dv;
      }
    }
  }
  // 按活跃行建立 1D 前缀和，dx 循环里仅按游程 O(runs) 查表得 s / s2。
  var stride = W + 1;
  var activeRowMap = new Int32Array(PH);
  var activeRows = 0;
  for (y = minY; y <= maxY; y++) {
    if (rowActive[y]) activeRowMap[y] = activeRows++;
  }
  var useF64 = W > 32768;
  var rowSum = useF64 ? new Float64Array(activeRows * stride) : new Int32Array(activeRows * stride);
  var rowSum2 = useF64 ? new Float64Array(activeRows * stride) : new Int32Array(activeRows * stride);
  for (y = minY; y <= maxY; y++) {
    if (!rowActive[y]) continue;
    var ar = activeRowMap[y] * stride;
    var bBase = y * W;
    var acc = 0, acc2 = 0;
    for (x = 0; x < W; x++) {
      var lv = lum[bBase + x];
      acc += lv;
      acc2 += lv * lv;
      rowSum[ar + x + 1] = acc;
      rowSum2[ar + x + 1] = acc2;
    }
  }
  var rRowOff = new Int32Array(runCount);
  var rPrefixOff = new Int32Array(runCount);
  var rX0 = new Int32Array(runCount);
  var rX1 = new Int32Array(runCount);
  var rLen = new Int32Array(runCount);
  var rPStart = new Int32Array(runCount);
  for (var ri = 0; ri < runCount; ri++) {
    var ry = runY[ri];
    rRowOff[ri] = ry * W;
    rPrefixOff[ri] = activeRowMap[ry] * stride;
    rX0[ri] = runX0[ri];
    rX1[ri] = runX1[ri];
    rLen[ri] = runX1[ri] - runX0[ri] + 1;
    rPStart[ri] = runPStart[ri];
  }
  var invPnorm = 1 / (Math.sqrt(pvar) || 1e-6);
  var invN = 1 / n;
  var lumScores = new Float64Array(limit + 1);
  var bestDx = 0, bestScore = -2, second = -2;
  for (var dx = 0; dx <= limit; dx++) {
    var s = 0, s2 = 0, dot = 0;
    for (var r = 0; r < runCount; r++) {
      var x0 = rX0[r] + dx;
      var x1p = rX1[r] + dx + 1;
      var pref = rPrefixOff[r];
      s += rowSum[pref + x1p] - rowSum[pref + x0];
      s2 += rowSum2[pref + x1p] - rowSum2[pref + x0];
      var bOff = rRowOff[r] + x0;
      var pi = rPStart[r];
      var len = rLen[r];
      var j = 0;
      for (; j + 3 < len; j += 4) {
        dot += pPacked[pi + j] * lum[bOff + j] +
               pPacked[pi + j + 1] * lum[bOff + j + 1] +
               pPacked[pi + j + 2] * lum[bOff + j + 2] +
               pPacked[pi + j + 3] * lum[bOff + j + 3];
      }
      for (; j < len; j++) dot += pPacked[pi + j] * lum[bOff + j];
    }
    var cov = dot - pmean * s;
    var varr = s2 - s * s * invN;
    var score = varr > 1e-6 ? cov * invPnorm / Math.sqrt(varr) : -2;
    lumScores[dx] = score;
    if (score > bestScore) { second = bestScore; bestScore = score; bestDx = dx; }
    else if (score > second) second = score;
  }
  var nonAdjMargin = 0;
  if (limit === 0 || n < 16) {
    return { dx: bestDx, score: bestScore, margin: bestScore - second };
  }
  var nonAdjSecond = -2;
  for (dx = 0; dx <= limit; dx++) {
    var distDx = dx - bestDx;
    if (distDx < 0) distDx = -distDx;
    if (distDx > 2 && lumScores[dx] > nonAdjSecond) nonAdjSecond = lumScores[dx];
  }
  nonAdjMargin = bestScore - nonAdjSecond;
  // 高置信度快路径：保持与纯亮度 NCC 完全等价（误差 < 1e-9）与 <1ms 耗时
  if ((pvar >= 16 * n && bestScore >= 0.65 && nonAdjMargin >= 0.18) ||
      (pvar >= 100 * n && bestScore >= 0.99 && nonAdjMargin >= 0.01)) {
    return { dx: bestDx, score: bestScore, margin: bestScore - second };
  }
  return refineLocateGap(lum, pieceLum, alpha, W, H, PW, PH, minX, maxX, minY, maxY, limit, lumScores, pvar, n, nonAdjMargin);
}

// 缺口识别快速路径。
// 完整计算对每个 dx 都要遍历全部拼图像素，再做轮廓/梯度复核；实际滑块图片的拼图掩码在连续
// 失败重试间通常不变。这里按掩码内容缓存像素游程与探针样本，先用少量高对比采样点在全部 dx
// 上粗筛峰值，峰值足够高且与次优有明显间隔时直接返回 dx；低置信度、周期纹理或形状改变
// 时原样回落到 locateGapFull，精度阈值与复核路径不变。score/margin 仍然对外保持精确值，
// 只有调用方主动读取时才按需执行完整校验。
var GAP_GEOM_CACHE_MAX = 4;
var GAP_SAMPLE_POOL = 128;
var GAP_FAST_SAMPLES = 8;
var GAP_FAST_CANDIDATES = 8;
var GAP_FAST_MIN_SCORE = 0.80;
var GAP_FAST_MIN_MARGIN = 0.15;
var gapGeomCache = [];
var gapFullCache = typeof WeakMap === 'function' ? new WeakMap() : null;

function maskBuffer(alpha, length) {
  if (typeof Buffer === 'undefined' || !alpha || typeof alpha.byteOffset !== 'number' || !alpha.buffer) return null;
  return Buffer.from(alpha.buffer, alpha.byteOffset, length);
}

function gapGeometry(probe) {
  var W = probe.W, H = probe.H, PW = probe.PW, PH = probe.PH;
  var buf = maskBuffer(probe.alpha, PW * PH);
  if (!buf) return null;
  var i;
  for (i = 0; i < gapGeomCache.length; i++) {
    var cached = gapGeomCache[i];
    if (cached.W === W && cached.H === H && cached.PW === PW && cached.PH === PH &&
        cached.alpha.length === buf.length && buf.equals(cached.alpha)) return cached;
  }
  var minX = PW, maxX = -1, minY = PH, maxY = -1;
  var x, y;
  for (y = 0; y < PH; y++) {
    for (x = 0; x < PW; x++) {
      if (probe.alpha[y * PW + x] > 200) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return null;
  var pIdx = [], pBg = [];
  for (y = minY; y <= maxY; y++) {
    for (x = minX; x <= maxX; x++) {
      var k = y * PW + x;
      if (probe.alpha[k] > 200) {
        pIdx.push(k);
        pBg.push(y * W + x);
      }
    }
  }
  var n = pIdx.length;
  if (n < 8) return null;
  var poolLen = Math.min(GAP_SAMPLE_POOL, n);
  var pool = new Int32Array(poolLen);
  var hs = 0x9e3779b9;
  for (i = 0; i < poolLen; i++) {
    var lo = Math.floor(i * n / poolLen);
    var hi = Math.floor((i + 1) * n / poolLen);
    hs = (Math.imul(hs, 1664525) + 1013904223) >>> 0;
    pool[i] = lo + (hi > lo ? (hs % (hi - lo)) : 0);
  }
  var geom = {
    W: W, H: H, PW: PW, PH: PH,
    alpha: Buffer.from(buf),
    minX: minX, maxX: maxX, minY: minY, maxY: maxY,
    n: n, pIdx: Int32Array.from(pIdx), pBg: Int32Array.from(pBg),
    pool: pool,
    // 快速路径是同步计算，游程缓存命中时复用这些临时数组，避免每次重试重复分配。
    pv: new Uint8Array(poolLen),
    pick: new Int32Array(Math.min(GAP_FAST_SAMPLES, poolLen)),
    sP: new Int32Array(Math.min(GAP_FAST_SAMPLES, poolLen)),
    sBg: new Int32Array(Math.min(GAP_FAST_SAMPLES, poolLen)),
    sVal: new Uint8Array(Math.min(GAP_FAST_SAMPLES, poolLen)),
    used: new Uint8Array(poolLen),
    vP: new Int32Array(poolLen),
    vBg: new Int32Array(poolLen),
    topDx: new Int32Array(GAP_FAST_CANDIDATES),
    topScore: new Float64Array(GAP_FAST_CANDIDATES),
    scores: new Float64Array(W)
  };
  gapGeomCache.unshift(geom);
  if (gapGeomCache.length > GAP_GEOM_CACHE_MAX) gapGeomCache.pop();
  return geom;
}

function fastGapResult(probe, dx, confidence) {
  var full = null;
  function resolveFull() {
    if (!full) full = locateGapFull(probe);
    return full;
  }
  var out = { dx: dx, confidence: confidence, refined: false, fast: true };
  Object.defineProperty(out, 'score', {
    enumerable: true,
    get: function () {
      var r = resolveFull();
      return r ? r.score : confidence;
    }
  });
  Object.defineProperty(out, 'margin', {
    enumerable: true,
    get: function () {
      var r = resolveFull();
      return r ? r.margin : confidence;
    }
  });
  return out;
}

function locateGapFast(probe) {
  if (!probe) return null;
  var W = probe.W, H = probe.H, PW = probe.PW, PH = probe.PH;
  if (!(W > 0) || !(H > 0) || !(PW > 0) || !(PH > 0) ||
      !isFinite(W) || !isFinite(H) || !isFinite(PW) || !isFinite(PH) ||
      Math.floor(W) !== W || Math.floor(H) !== H ||
      Math.floor(PW) !== PW || Math.floor(PH) !== PH ||
      PW > W || PH > H) return null;
  if (!probe.lum || probe.lum.length < W * H ||
      !probe.pieceLum || probe.pieceLum.length < PW * PH ||
      !probe.alpha || probe.alpha.length < PW * PH) return null;
  // 真实链路 readProbe 固定回传 Uint8；其他数值类型（如 >255 的 Float64 边界输入）
  // 直接走完整路径，避免采样值按字节截断后与完整路径语义不一致。
  if (!(probe.lum instanceof Uint8Array) || !(probe.pieceLum instanceof Uint8Array) ||
      !(probe.alpha instanceof Uint8Array)) return null;
  var rawMaxMove = probe.maxMoveNatural != null ? probe.maxMoveNatural : probe.maxMove;
  if (rawMaxMove != null && (typeof rawMaxMove !== 'number' || !isFinite(rawMaxMove))) return null;
  var geom = gapGeometry(probe);
  if (!geom) return null;
  var maxMove = rawMaxMove | 0;
  var limit = Math.min(maxMove, W - 1 - geom.maxX);
  if (limit < 0) return null;

  var lum = probe.lum, pieceLum = probe.pieceLum;
  var pool = geom.pool, P = pool.length;
  if (P < 4) return null;
  var S = Math.min(GAP_FAST_SAMPLES, P);
  var pv = geom.pv;
  var i, k, q;
  for (i = 0; i < P; i++) {
    var value = pieceLum[geom.pIdx[pool[i]]];
    pv[i] = value;
  }
  var pick = geom.pick;
  for (k = 0; k < S; k++) pick[k] = Math.floor((k + 0.5) * P / S);
  var sP = geom.sP, sBg = geom.sBg, sVal = geom.sVal;
  var sSum = 0, sSum2 = 0;
  for (k = 0; k < S; k++) {
    var j = pool[pick[k]];
    sP[k] = geom.pIdx[j];
    sBg[k] = geom.pBg[j];
    var sv = pv[pick[k]];
    sVal[k] = sv;
    sSum += sv;
    sSum2 += sv * sv;
  }
  var sMean = sSum / S;
  var sVar = sSum2 - sSum * sSum / S;
  if (sVar <= 1e-6) return null;
  var invSNorm = 1 / Math.sqrt(sVar);
  var K = Math.min(GAP_FAST_CANDIDATES, limit + 1);
  var topDx = geom.topDx, topScore = geom.topScore;
  var scores = geom.scores;
  var topN = 0;
  var minScore = 2;
  for (var dx = 0; dx <= limit; dx++) {
    var bs = 0, bs2 = 0, dot = 0;
    if (S === 8) {
      var b0 = lum[sBg[0] + dx], b1 = lum[sBg[1] + dx], b2 = lum[sBg[2] + dx], b3 = lum[sBg[3] + dx];
      var b4 = lum[sBg[4] + dx], b5 = lum[sBg[5] + dx], b6 = lum[sBg[6] + dx], b7 = lum[sBg[7] + dx];
      bs = b0 + b1 + b2 + b3 + b4 + b5 + b6 + b7;
      bs2 = b0 * b0 + b1 * b1 + b2 * b2 + b3 * b3 + b4 * b4 + b5 * b5 + b6 * b6 + b7 * b7;
      dot = sVal[0] * b0 + sVal[1] * b1 + sVal[2] * b2 + sVal[3] * b3 +
        sVal[4] * b4 + sVal[5] * b5 + sVal[6] * b6 + sVal[7] * b7;
    } else {
      for (q = 0; q < S; q++) {
        var bv = lum[sBg[q] + dx];
        bs += bv;
        bs2 += bv * bv;
        dot += pieceLum[sP[q]] * bv;
      }
    }
    var cov = dot - sMean * bs;
    var varr = bs2 - bs * bs / S;
    var score = varr > 1e-6 ? cov * invSNorm / Math.sqrt(varr) : -2;
    scores[dx] = score;
    if (score < minScore) minScore = score;
    var at = topN;
    if (topN < K) topN++;
    else if (score <= topScore[K - 1]) continue;
    else at = K - 1;
    while (at > 0 && score > topScore[at - 1]) {
      topScore[at] = topScore[at - 1];
      topDx[at] = topDx[at - 1];
      at--;
    }
    topScore[at] = score;
    topDx[at] = dx;
  }
  if (topN < 2) return null;
  // 强负相关意味着缺口可能整体亮度反转，纯亮度正峰不可信，交给完整路径的梯度/轮廓复核。
  if (minScore <= -0.95) return null;
  // 周期/重复纹理会有多组几乎同分的 dx；候选池只保留前 K 个不足以保证召回真值，必须回落。
  var near = 0, nearFloor = topScore[0] - 0.02;
  for (dx = 0; dx <= limit; dx++) if (scores[dx] >= nearFloor) near++;
  if (near > topN + 2) return null;


  // 第二组验证样本使用缩放池里未被首轮抽中的点，且只复算首轮前 K 个候选。
  // 这样既能过滤“小数样本碰巧相关”的假峰，也不必为验证重新扫描全部 dx。
  var used = geom.used, vP = geom.vP, vBg = geom.vBg;
  for (i = 0; i < P; i++) used[i] = 0;
  for (k = 0; k < S; k++) used[pick[k]] = 1;
  var vN = 0, vSumA = 0, vSum2A = 0, vSumB = 0, vSum2B = 0;
  for (i = 0; i < P; i++) {
    if (used[i]) continue;
    var vj = pool[i];
    vP[vN] = geom.pIdx[vj];
    vBg[vN] = geom.pBg[vj];
    var vv = pv[i];
    if (vN & 1) { vSumB += vv; vSum2B += vv * vv; }
    else { vSumA += vv; vSum2A += vv * vv; }
    vN++;
  }
  if (vN < 8) return null;
  var nA = (vN + 1) >> 1, nB = vN >> 1;
  var vMeanA = vSumA / nA, vVarA = vSum2A - vSumA * vSumA / nA;
  var vMeanB = vSumB / nB, vVarB = vSum2B - vSumB * vSumB / nB;
  if (vVarA <= 1e-6 || vVarB <= 1e-6) return null;
  var invVNormA = 1 / Math.sqrt(vVarA), invVNormB = 1 / Math.sqrt(vVarB);
  var bestA = -2, secondA = -2, bestDxA = -1;
  var bestB = -2, secondB = -2, bestDxB = -1;
  for (k = 0; k < topN; k++) {
    var cdx = topDx[k];
    var sA = 0, s2A = 0, dA = 0, sB = 0, s2B = 0, dB = 0;
    for (q = 0; q < vN; q++) {
      var bv2 = lum[vBg[q] + cdx];
      var pd = pieceLum[vP[q]] * bv2;
      if (q & 1) { sB += bv2; s2B += bv2 * bv2; dB += pd; }
      else { sA += bv2; s2A += bv2 * bv2; dA += pd; }
    }
    var vcovA = dA - vMeanA * sA;
    var vvarrA = s2A - sA * sA / nA;
    var scoreA = vvarrA > 1e-6 ? vcovA * invVNormA / Math.sqrt(vvarrA) : -2;
    var vcovB = dB - vMeanB * sB;
    var vvarrB = s2B - sB * sB / nB;
    var scoreB = vvarrB > 1e-6 ? vcovB * invVNormB / Math.sqrt(vvarrB) : -2;
    if (scoreA > bestA) { secondA = bestA; bestA = scoreA; bestDxA = cdx; }
    else if (scoreA > secondA) secondA = scoreA;
    if (scoreB > bestB) { secondB = bestB; bestB = scoreB; bestDxB = cdx; }
    else if (scoreB > secondB) secondB = scoreB;
  }
  if (bestDxA !== bestDxB || bestA < GAP_FAST_MIN_SCORE || bestA - secondA < GAP_FAST_MIN_MARGIN ||
      bestB < GAP_FAST_MIN_SCORE || bestB - secondB < GAP_FAST_MIN_MARGIN) return null;
  // 首轮 8 点对 ±1px 邻近 dx 可能只差浮点末位；对验证胜者再查两侧。
  // 邻位仍在 0.15 间隔内时回落完整路径，避免 1px 级的并列错位。
  for (var no = -1; no <= 1; no += 2) {
    var nq = bestDxA + no;
    if (nq < 0 || nq > limit) continue;
    var nsA = 0, ns2A = 0, ndA = 0, nsB = 0, ns2B = 0, ndB = 0;
    for (q = 0; q < vN; q++) {
      var nv = lum[vBg[q] + nq];
      var npd = pieceLum[vP[q]] * nv;
      if (q & 1) { nsB += nv; ns2B += nv * nv; ndB += npd; }
      else { nsA += nv; ns2A += nv * nv; ndA += npd; }
    }
    var ncovA = ndA - vMeanA * nsA;
    var nvarrA = ns2A - nsA * nsA / nA;
    var nscoreA = nvarrA > 1e-6 ? ncovA * invVNormA / Math.sqrt(nvarrA) : -2;
    var ncovB = ndB - vMeanB * nsB;
    var nvarrB = ns2B - nsB * nsB / nB;
    var nscoreB = nvarrB > 1e-6 ? ncovB * invVNormB / Math.sqrt(nvarrB) : -2;
    if (nscoreA >= bestA - GAP_FAST_MIN_MARGIN || nscoreB >= bestB - GAP_FAST_MIN_MARGIN) return null;
  }
  var confidence = (bestA + bestB) / 2;
  return fastGapResult(probe, bestDxA, confidence > 1 ? 1 : confidence);
}

function locateGap(probe) {
  var fast = locateGapFast(probe);
  if (fast) return fast;
  // 同一探针对象的完整回落结果可复用；readProbe 每次生成新对象，跨图片不会串用。
  if (gapFullCache && probe && typeof probe === 'object') {
    if (gapFullCache.has(probe)) return gapFullCache.get(probe);
    var out = locateGapFull(probe);
    gapFullCache.set(probe, out);
    return out;
  }
  return locateGapFull(probe);
}

// 检查单个 frame 元素在父文档中是否可见，并在 finally 中释放句柄。
async function isFrameElementVisible(frame) {
  if (!frame || typeof frame.frameElement !== 'function') return true;
  var handle = null;
  try {
    handle = await frame.frameElement();
    if (!handle) return false;
    return !!(await handle.evaluate(function (el) {
      if (!el || !el.isConnected || !el.getClientRects().length) return false;
      var cur = el;
      while (cur && cur.nodeType === 1) {
        var st = getComputedStyle(cur);
        if (st.display === 'none' || st.visibility === 'hidden' || st.visibility === 'collapse') return false;
        if (parseFloat(st.opacity || '1') <= 0.01) return false;
        cur = cur.parentElement;
      }
      return true;
    }));
  } catch (e) {
    return false;
  } finally {
    if (handle && typeof handle.dispose === 'function') {
      try { await handle.dispose(); } catch (e) {}
    }
  }
}

async function isFrameChainVisible(frame, mainFrame) {
  var cur = frame;
  var guard = 0;
  while (cur && cur !== mainFrame && guard++ < 16) {
    if (typeof cur.isDetached === 'function' && cur.isDetached()) return false;
    if (!(await isFrameElementVisible(cur))) return false;
    cur = typeof cur.parentFrame === 'function' ? cur.parentFrame() : null;
  }
  return true;
}

function candidateFrames(page, base) {
  if (!page) return [];
  if (typeof page.frames !== 'function') return [page];
  var mainFrame = typeof page.mainFrame === 'function' ? page.mainFrame() : null;
  var expectedOrigin = base ? safeOrigin(base) : (mainFrame && typeof mainFrame.url === 'function' ? safeOrigin(mainFrame.url()) : (typeof page.url === 'function' ? safeOrigin(page.url()) : ''));
  if (!expectedOrigin) return [];
  if (base) {
    var pageUrl = typeof page.url === 'function' ? page.url() : (mainFrame && typeof mainFrame.url === 'function' ? mainFrame.url() : '');
    if (safeOrigin(pageUrl) !== expectedOrigin) return [];
  }
  var all = page.frames() || [];
  var out = [];
  if (mainFrame) out.push(mainFrame);
  for (var i = 0; i < all.length; i++) {
    var f = all[i];
    if (!f || f === mainFrame) continue;
    if (typeof f.isDetached === 'function' && f.isDetached()) continue;
    var ok = true;
    var cur = f;
    var guard = 0;
    while (cur && cur !== mainFrame && guard++ < 16) {
      if (typeof cur.isDetached === 'function' && cur.isDetached()) { ok = false; break; }
      var fo = typeof cur.url === 'function' ? safeOrigin(cur.url()) : '';
      if (!fo || fo !== expectedOrigin) { ok = false; break; }
      cur = typeof cur.parentFrame === 'function' ? cur.parentFrame() : null;
    }
    if (ok && mainFrame && cur !== mainFrame) ok = false;
    if (ok) out.push(f);
  }
  return out;
}

async function detectInFrame(target) {
  try {
    return !!(await target.evaluate(function () {
      var box = document.querySelector('.zfdun_container');
      if (!box || !box.getClientRects().length) return false;
      var style = getComputedStyle(box);
      if (style.visibility === 'hidden' || style.display === 'none') return false;
      var btn = document.querySelector('.zfdun_slider_bar_btn');
      var bg = document.querySelector('.zfdun_bgimg_img');
      var pc = document.querySelector('.zfdun_bgimg_jigsaw');
      if (!btn || !bg || !pc) return false;
      var ic = document.querySelector('.zfdun_slider_icon');
      if (ic && ic.classList.contains('zfdun_slider_icon_success')) return false;
      var bar = document.querySelector('.zfdun_slider_bar p');
      if (bar && /(?:验证通过|验证成功)/.test(bar.textContent || '')) return false;
      return true;
    }));
  } catch (e) { return false; }
}

async function findTargetFrame(page, base) {
  var frames = candidateFrames(page, base);
  var mainFrame = (page && typeof page.mainFrame === 'function') ? page.mainFrame() : page;
  for (var i = 0; i < frames.length; i++) {
    var f = frames[i];
    if (f !== mainFrame && !(await isFrameChainVisible(f, mainFrame))) continue;
    if (await detectInFrame(f)) return f;
  }
  return null;
}

async function detect(page, opts) {
  try {
    if (!page) return false;
    var base = opts && opts.base;
    if (typeof page.frames !== 'function') return await detectInFrame(page);
    return !!(await findTargetFrame(page, base));
  } catch (e) { return false; }
}

async function readProbeFromTarget(target) {
  try {
    var probe = await target.evaluate(function () {
      var bg = document.querySelector('.zfdun_bgimg_img');
      var pc = document.querySelector('.zfdun_bgimg_jigsaw');
      var control = document.querySelector('.zfdun_captcha_control');
      var btn = document.querySelector('.zfdun_slider_bar_btn');
      if (!bg || !pc || !control || !btn) return null;
      if (!bg.complete || !pc.complete || !bg.naturalWidth || !pc.naturalWidth) return null;
      var W = bg.naturalWidth, H = bg.naturalHeight;
      var PW = pc.naturalWidth, PH = pc.naturalHeight;
      // 背景/拼图可能被 CSS 缩放渲染：NCC 在自然像素域里算 dx，拖动距离是 CSS 像素，
      // 需要 scale = 渲染宽 / 自然宽 换算；两块图缩放比例必须一致，否则（或纵向裁剪）放弃自动处理。
      var bgRect = bg.getBoundingClientRect(), jigRect = pc.getBoundingClientRect();
      var scale = bgRect.width / W;
      if (!(scale > 0) || !isFinite(scale)) return null;
      var jscale = jigRect.width / PW;
      if (!(jscale > 0) || Math.abs(jscale - scale) > 0.02 * Math.max(1, scale)) return null;
      if (PH !== H) return null;
      var btnWidth = btn.getBoundingClientRect().width;
      var maxMoveCss = Math.round(control.getBoundingClientRect().width - btnWidth);
      var maxMoveNatural = Math.floor(maxMoveCss / scale);
      function pixels(img, w, h) {
        var c = document.createElement('canvas');
        c.width = w; c.height = h;
        var cx = c.getContext('2d', { willReadFrequently: true });
        cx.drawImage(img, 0, 0);
        return cx.getImageData(0, 0, w, h).data;
      }
      // 像素数据用 base64 回传（比 JSON 数字数组小一个数量级），在 Node 侧解码后再交给 locateGap。
      function b64(u8) {
        var s = '';
        for (var off = 0; off < u8.length; off += 0x8000) {
          s += String.fromCharCode.apply(null, u8.subarray(off, Math.min(u8.length, off + 0x8000)));
        }
        return btoa(s);
      }
      var d1 = pixels(bg, W, H);
      var lum = new Uint8Array(W * H);
      for (var i = 0, j = 0; i < d1.length; i += 4, j++) {
        lum[j] = ((d1[i] + d1[i + 1] + d1[i + 2] + 1) / 3) | 0;
      }
      var d2 = pixels(pc, PW, PH);
      var pieceLum = new Uint8Array(PW * PH), alpha = new Uint8Array(PW * PH);
      for (i = 0, j = 0; i < d2.length; i += 4, j++) {
        pieceLum[j] = ((d2[i] + d2[i + 1] + d2[i + 2] + 1) / 3) | 0;
        alpha[j] = d2[i + 3];
      }
      return {
        W: W, H: H, PW: PW, PH: PH,
        scale: scale, btnWidth: btnWidth, maxMove: maxMoveCss, maxMoveNatural: maxMoveNatural,
        lumB64: b64(lum), pieceLumB64: b64(pieceLum), alphaB64: b64(alpha),
        sig: String(bg.src || '') + '|' + String(pc.src || '')
      };
    });
    if (!probe || typeof probe.lumB64 !== 'string' || typeof probe.pieceLumB64 !== 'string' ||
        typeof probe.alphaB64 !== 'string') return null;
    probe.lum = Buffer.from(probe.lumB64, 'base64');
    probe.pieceLum = Buffer.from(probe.pieceLumB64, 'base64');
    probe.alpha = Buffer.from(probe.alphaB64, 'base64');
    delete probe.lumB64; delete probe.pieceLumB64; delete probe.alphaB64;
    return probe;
  } catch (e) { return null; }
}

async function readProbe(pageOrFrame, opts) {
  try {
    if (!pageOrFrame) return null;
    if (typeof pageOrFrame.frames !== 'function') return await readProbeFromTarget(pageOrFrame);
    var target = await findTargetFrame(pageOrFrame, opts && opts.base);
    if (!target) return null;
    return await readProbeFromTarget(target);
  } catch (e) { return null; }
}

function defaultSleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

async function waitReady(page, sleep, prevSig, cancelled, timeoutMs, opts) {
  var start = Date.now();
  var base = opts && opts.base;
  var mainFrame = (page && typeof page.mainFrame === 'function') ? page.mainFrame() : page;
  while (Date.now() - start < timeoutMs) {
    if (cancelled()) return null;
    var frames = candidateFrames(page, base);
    for (var i = 0; i < frames.length; i++) {
      var f = frames[i];
      if (f !== mainFrame && !(await isFrameChainVisible(f, mainFrame))) continue;
      var st = await f.evaluate(function (prev) {
        var bg = document.querySelector('.zfdun_bgimg_img');
        var pc = document.querySelector('.zfdun_bgimg_jigsaw');
        var btn = document.querySelector('.zfdun_slider_bar_btn');
        if (!bg || !pc || !btn) return { ready: false };
        var sig = String(bg.src || '') + '|' + String(pc.src || '');
        var ready = !!(bg.complete && pc.complete && bg.naturalWidth > 0 && pc.naturalWidth > 0 &&
          !btn.classList.contains('zfdun_slider_bar_btn_fail') &&
          parseFloat(getComputedStyle(btn).left || '0') < 0.5);
        if (prev && sig === prev) ready = false; // 失败后必须等页面刷新出新图
        return { ready: ready, sig: sig };
      }, prevSig).catch(function () { return { ready: false }; });
      if (st && st.ready) return { sig: st.sig, target: f };
    }
    await sleep(25);
  }
  return null;
}

async function waitOutcome(target, sleep, cancelled, timeoutMs, opts) {
  opts = opts || {};
  var hostPage = opts.page || target;
  var base = opts.base;
  var initialUrl = opts.initialUrl || (hostPage && typeof hostPage.url === 'function' ? hostPage.url() : '');
  var start = Date.now();
  var goneSince = 0;
  var changedSince = 0;
  while (Date.now() - start < timeoutMs) {
    if (cancelled() || (hostPage && typeof hostPage.isClosed === 'function' && hostPage.isClosed())) return 'cancelled';
    var observed = await target.evaluate(function () {
      var bg = document.querySelector('.zfdun_bgimg_img');
      var pc = document.querySelector('.zfdun_bgimg_jigsaw');
      var sig = (bg && pc) ? String(bg.src || '') + '|' + String(pc.src || '') : '';
      var iconEl = document.querySelector('.zfdun_slider_icon');
      var btn = iconEl && iconEl.parentElement;
      var reset = !!(btn && parseFloat(btn.style.left || '0') < 0.5);
      var box = document.querySelector('.zfdun_container');
      if (!box || !box.getClientRects().length) return { state: 'gone', sig: sig, reset: reset };
      var style = getComputedStyle(box);
      if (style.visibility === 'hidden' || style.display === 'none') return { state: 'gone', sig: sig, reset: reset };
      var ic = document.querySelector('.zfdun_slider_icon');
      if (ic) {
        if (ic.classList.contains('zfdun_slider_icon_success')) return { state: 'success', sig: sig, reset: reset };
        if (ic.classList.contains('zfdun_slider_icon_fail')) return { state: 'fail', sig: sig, reset: reset };
      }
      var bar = document.querySelector('.zfdun_slider_bar p');
      if (bar && /(?:验证通过|验证成功)/.test(bar.textContent || '')) return { state: 'success', sig: sig, reset: reset };
      return { state: '', sig: sig, reset: reset };
    }).catch(function () { return 'err'; });
    var st = (observed && typeof observed === 'object') ? observed.state : observed;
    var curSig = (observed && typeof observed === 'object') ? observed.sig : '';
    var reset = !!(observed && typeof observed === 'object' && observed.reset);
    if (st === 'success' || st === 'fail') return st;
    if (cancelled() || (hostPage && typeof hostPage.isClosed === 'function' && hostPage.isClosed())) return 'cancelled';
    // 服务端拒绝后通常直接换一张新图、按钮回起点，而不一定先亮失败图标。新图且按钮已回起点
    // 连续 1000ms 仍未给出成功标记，就按本轮失败处理，避免白等满 resultTimeoutMs 才重试；
    // 成功图标/文案始终优先，延迟出现的成功也不会被这一条抢先判失败。
    if (st === '' && reset && opts.imageSig && curSig && curSig !== opts.imageSig) {
      if (!changedSince) changedSince = Date.now();
      else if (Date.now() - changedSince >= 1000) return 'fail';
    } else {
      changedSince = 0;
    }

    if (st === 'err') {
      var hostUrlErr = (hostPage && typeof hostPage.url === 'function') ? hostPage.url() : '';
      var isChildDetached = target !== hostPage && typeof target.isDetached === 'function' && target.isDetached();
      if (isChildDetached) {
        if (base && !sameOriginUrl(hostUrlErr, base)) {
          goneSince = 0;
        } else {
          var nextTarget = await findTargetFrame(hostPage, base);
          if (nextTarget) {
            target = nextTarget;
            goneSince = 0;
            await sleep(25);
            continue;
          }
          st = 'gone';
        }
      } else {
        var sameNavInFlight = initialUrl && hostUrlErr && hostUrlErr !== initialUrl &&
          (!base || sameOriginUrl(hostUrlErr, base));
        if (!sameNavInFlight || (base && !sameOriginUrl(hostUrlErr, base))) {
          goneSince = 0;
        }
        await sleep(25);
        continue;
      }
    }

    if (st === 'gone') {
      var curHostUrl = (hostPage && typeof hostPage.url === 'function') ? hostPage.url() : '';
      if (base && !sameOriginUrl(curHostUrl, base)) {
        goneSince = 0;
      } else {
        // 验证通过后页面可能直接跳转/收起控件：连续不见 400ms 视为已通过，避免白等超时后误判失败再重试。
        if (!goneSince) goneSince = Date.now();
        else if (Date.now() - goneSince >= 400) return 'success';
      }
    } else {
      goneSince = 0;
    }
    await sleep(25);
  }
  return 'timeout';
}

// 真实鼠标拖动。startX/startY 为视口坐标，dist 为像素距离。
async function humanDrag(page, startX, startY, dist, maxMove, sleep, cancelled) {
  var track = buildTrack(dist, maxMove);
  var ix = Math.round(startX), iy = Math.round(startY);
  var fromX = ix + (Math.random() * 80 - 40), fromY = iy + 10 + Math.random() * 24;
  await page.mouse.move(fromX, fromY);
  await sleep(12 + Math.random() * 18);
  for (var i = 1; i <= 3; i++) {
    var k = smoothstep5(i / 3);
    await page.mouse.move(fromX + (ix - fromX) * k + (Math.random() * 2 - 1),
      fromY + (iy - fromY) * k + (Math.random() * 2 - 1));
    await sleep(3 + Math.random() * 4);
  }
  await page.mouse.move(ix, iy);
  await sleep(15 + Math.random() * 25);
  if (cancelled()) return;
  await page.mouse.down();
  var downWall = Date.now();
  var last = { x: 0, y: 0 };
  for (var j = 0; j < track.points.length; j++) {
    if (cancelled()) break;
    var p = track.points[j];
    var wait = downWall + Math.round(p.t) - Date.now();
    if (wait > 0) await sleep(wait);
    await page.mouse.move(ix + p.x, iy + p.y);
    last = p;
  }
  if (!cancelled()) {
    await page.mouse.move(ix + dist, iy + last.y);
    await sleep(track.hold);
  }
  await page.mouse.up();
}

async function solve(page, opts) {
  opts = opts || {};
  var attempts = clamp(Number(opts.attempts) || DEFAULT_ATTEMPTS, 1, 12);
  var sleep = opts.sleep || defaultSleep;
  var cancelled = opts.isCancelled || function () { return false; };
  var log = opts.log || function () {};
  var base = opts.base;
  var prevSig = null;
  for (var attempt = 1; attempt <= attempts; attempt++) {
    if (cancelled()) return { solved: false, cancelled: true, attempts: attempt - 1 };
    var ready = await waitReady(page, sleep, prevSig, cancelled, opts.attemptTimeoutMs || 9000, { base: base });
    if (!ready) {
      if (cancelled()) return { solved: false, cancelled: true, attempts: attempt - 1 };
      log('等待滑块图片超时或未刷新', 'warn');
      continue;
    }
    var readySig = ready.sig;
    var target = ready.target || page;
    var probe = await readProbeFromTarget(target);
    if (!probe) continue;
    // 判稳后、取像素前页面换了图：本次不拖，等下一轮重新取图，避免用错位的缺口拖动。
    if (readySig && probe.sig !== readySig) { await sleep(25); continue; }
    var gap = locateGap(probe);
    var confidence = gap ? (gap.confidence != null ? gap.confidence : gap.score) : null;
    if (!gap || confidence < MIN_SCORE) {
      log('未能可靠识别缺口（score=' + (confidence != null ? confidence.toFixed(2) : 'null') + '）', 'warn');
      await sleep(60);
      continue;
    }
    var btn = target.locator('.zfdun_slider_bar_btn');
    await btn.scrollIntoViewIfNeeded().catch(function () {});
    var box = await btn.boundingBox();
    if (!box) continue;
    var startX = box.x + box.width * (0.35 + Math.random() * 0.3);
    var startY = box.y + box.height * (0.35 + Math.random() * 0.3);
    var scale = (probe.scale > 0 && isFinite(probe.scale)) ? probe.scale : 1;
    var iframeScale = (box.width > 0 && probe.btnWidth > 0 && isFinite(probe.btnWidth)) ? (box.width / probe.btnWidth) : 1;
    var distCss = gap.dx * scale * iframeScale;
    var maxMoveCss = probe.maxMove * iframeScale;
    log('缺口 dx=' + gap.dx + (Math.abs(scale * iframeScale - 1) > 0.001
      ? '（CSS ' + distCss.toFixed(1) + 'px，scale=' + (scale * iframeScale).toFixed(2) + '）' : '') +
      '（' + (gap.refined ? '融合 ' : 'NCC ') + confidence.toFixed(2) + '，第 ' + attempt + ' 次）', 'info');
    var initialUrl = typeof page.url === 'function' ? page.url() : '';
    await humanDrag(page, startX, startY, distCss, maxMoveCss, sleep, cancelled);
    if (cancelled()) return { solved: false, cancelled: true, attempts: attempt };
    var outcome = await waitOutcome(target, sleep, cancelled, opts.resultTimeoutMs || 10000, {
      page: page, base: base, initialUrl: initialUrl, imageSig: readySig
    });
    if (outcome === 'success') return { solved: true, attempts: attempt, dx: gap.dx };
    if (outcome === 'cancelled') return { solved: false, cancelled: true, attempts: attempt };
    log('本次未通过（' + outcome + '），等待页面刷新后重试', 'warn');
    prevSig = readySig;
    await sleep(50);
  }
  return { solved: false, attempts: attempts };
}

module.exports = {
  detect: detect,
  solve: solve,
  waitOutcome: waitOutcome,
  readProbe: readProbe,
  buildTrack: buildTrack,
  summarizeTrack: summarizeTrack,
  locateGap: locateGap,
  locateGapFull: locateGapFull,
  smoothstep5: smoothstep5
};
