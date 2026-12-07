/*!
 * 折剪团花 —— 折叠剪纸几何与安全分析引擎（纯函数，无 DOM 依赖，可在 Node 下测试）
 *
 * 坐标约定：
 *   整张纸为 200mm × 200mm 正方形，原点 O 在纸中心；x 向右、y 向下（与 canvas 一致）。
 *   折叠后的小纸片用“纸片坐标系”表示——本引擎中它就是折叠后静止区域在原纸坐标系中的位置，
 *   因此画笔指针反算后可直接得到 packet 坐标。
 *
 * 两类折法：
 *   half-k  对折 k 次（k=1..3）：折痕为过中心的网格线，展开得到 2^k 个镜像副本。
 *   round-N 团花 N 份（N 为偶数 4/6/8/10/12）：以 O 为顶点的扇形被严格等分为 N 份，
 *           相邻折射线夹角 = 360°/N；手风琴式正反折叠，展开得到 N 个交替镜像的扇区副本。
 */
(function (root, factory) {
  var api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.PaperCut = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /* ---------------- 常量（安全参数由本项目决定） ---------------- */
  var SHEET = 200;            // 纸宽/纸高 mm
  var HALF = SHEET / 2;       // 100
  var SAFE_MARGIN = 8;        // 最小留边 mm：纸宽的 4%，保证折脊纤维连续、层间咬合
  var CONFLICT_TOL = 2.5;     // 阴刻/阳刻判定“同一处混用”的几何容差 mm
  var CUT_HALF = 1.3;         // 连通性栅格中剪口半宽 mm（保证线条连续）
  var GRID = 400;             // 分析栅格 400×400（0.5mm/格）
  var MIN_PIECE_AREA = 200;   // 分离片面积阈值 mm²（约 14×14mm），小于此视为边角碎料

  /* ---------------- 基础向量/几何 ---------------- */
  function P(x, y) { return { x: x, y: y }; }
  function sub(a, b) { return { x: a.x - b.x, y: a.y - b.y }; }
  function add(a, b) { return { x: a.x + b.x, y: a.y + b.y }; }
  function mul(a, s) { return { x: a.x * s, y: a.y * s }; }
  function dot(a, b) { return a.x * b.x + a.y * b.y; }
  function cross(a, b) { return a.x * b.y - a.y * b.x; }
  function dist(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }
  function polar(r, ang) { return { x: r * Math.cos(ang), y: r * Math.sin(ang) }; }
  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function round1(v) { return Math.round(v * 10) / 10; }

  function distPointSeg(p, a, b) {
    var ab = sub(b, a);
    var l2 = dot(ab, ab);
    var t = l2 > 0 ? dot(sub(p, a), ab) / l2 : 0;
    t = clamp(t, 0, 1);
    return dist(p, add(a, mul(ab, t)));
  }

  // 线段-线段最短距离（标准参数化 + 夹取）
  function segSegDistance(p1, p2, p3, p4) {
    var d1 = sub(p2, p1), d2 = sub(p4, p3), r = sub(p1, p3);
    var a = dot(d1, d1), e = dot(d2, d2), f = dot(d2, r);
    var s, t;
    var EPS = 1e-9;
    if (a <= EPS && e <= EPS) return dist(p1, p3);
    if (a <= EPS) { s = 0; t = clamp(f / e, 0, 1); }
    else {
      var c = dot(d1, r);
      if (e <= EPS) { t = 0; s = clamp(-c / a, 0, 1); }
      else {
        var b = dot(d1, d2);
        var denom = a * e - b * b;
        s = denom !== 0 ? clamp((b * f - c * e) / denom, 0, 1) : 0;
        t = (b * s + f) / e;
        if (t < 0) { t = 0; s = clamp(-c / a, 0, 1); }
        else if (t > 1) { t = 1; s = clamp((b - c) / a, 0, 1); }
      }
    }
    var c1 = add(p1, mul(d1, s)), c2 = add(p3, mul(d2, t));
    return dist(c1, c2);
  }

  function pointInPolygon(p, verts) {
    var inside = false;
    for (var i = 0, j = verts.length - 1; i < verts.length; j = i++) {
      var a = verts[i], b = verts[j];
      if (((a.y > p.y) !== (b.y > p.y)) &&
        (p.x < (b.x - a.x) * (p.y - a.y) / ((b.y - a.y) || 1e-12) + a.x)) {
        inside = !inside;
      }
    }
    return inside;
  }

  function dedupePts(pts, eps) {
    var out = [];
    for (var i = 0; i < pts.length; i++) {
      if (!out.length || dist(out[out.length - 1], pts[i]) > eps) out.push(pts[i]);
    }
    if (out.length > 1 && dist(out[0], out[out.length - 1]) <= eps) out.pop();
    return out;
  }

  // Liang–Barsky 线段裁剪到正方形 [-100,100]^2；返回 [a',b'] 或 null
  function clipSegSquare(a, b) {
    var xmin = -HALF, xmax = HALF, ymin = -HALF, ymax = HALF;
    var dx = b.x - a.x, dy = b.y - a.y;
    var p = [-dx, dx, -dy, dy];
    var q = [a.x - xmin, xmax - a.x, a.y - ymin, ymax - a.y];
    var t0 = 0, t1 = 1;
    for (var i = 0; i < 4; i++) {
      if (p[i] === 0) { if (q[i] < 0) return null; }
      else {
        var r = q[i] / p[i];
        if (p[i] < 0) { if (r > t1) return null; t0 = Math.max(t0, r); }
        else { if (r < t0) return null; t1 = Math.min(t1, r); }
      }
    }
    return [
      { x: a.x + t0 * dx, y: a.y + t0 * dy },
      { x: a.x + t1 * dx, y: a.y + t1 * dy }
    ];
  }

  function clipHalfPlane(poly, inside, intersect) {
    if (!poly.length) return [];
    var out = [];
    var S = poly[poly.length - 1];
    var sIn = inside(S);
    for (var i = 0; i < poly.length; i++) {
      var E = poly[i];
      var eIn = inside(E);
      if (eIn) {
        if (!sIn) out.push(intersect(S, E));
        out.push(E);
      } else if (sIn) {
        out.push(intersect(S, E));
      }
      S = E; sIn = eIn;
    }
    return out;
  }

  function interpAxis(S, E, axis, val) {
    var t = axis === 'x' ? (val - S.x) / (E.x - S.x) : (val - S.y) / (E.y - S.y);
    t = clamp(t, 0, 1);
    return { x: S.x + (E.x - S.x) * t, y: S.y + (E.y - S.y) * t };
  }

  function clipPolygonSquare(poly) {
    var p = clipHalfPlane(poly, function (q) { return q.x >= -HALF; }, function (s, e) { return interpAxis(s, e, 'x', -HALF); });
    p = clipHalfPlane(p, function (q) { return q.x <= HALF; }, function (s, e) { return interpAxis(s, e, 'x', HALF); });
    p = clipHalfPlane(p, function (q) { return q.y >= -HALF; }, function (s, e) { return interpAxis(s, e, 'y', -HALF); });
    p = clipHalfPlane(p, function (q) { return q.y <= HALF; }, function (s, e) { return interpAxis(s, e, 'y', HALF); });
    return dedupePts(p, 1e-5);
  }

  function bboxOf(pts) {
    var b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
    pts.forEach(function (p) {
      b.minX = Math.min(b.minX, p.x); b.maxX = Math.max(b.maxX, p.x);
      b.minY = Math.min(b.minY, p.y); b.maxY = Math.max(b.maxY, p.y);
    });
    return b;
  }

  // 沿折线按最大步长采样（阴刻自动闭合）
  function densify(points, step, closed) {
    var out = [];
    var n = points.length;
    var segCount = closed ? n : n - 1;
    for (var i = 0; i < segCount; i++) {
      var a = points[i], b = points[(i + 1) % n];
      var L = dist(a, b);
      var k = Math.max(1, Math.ceil(L / step));
      for (var j = 0; j < k; j++) {
        var t = j / k;
        out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
      }
    }
    if (!closed) out.push(points[n - 1]);
    return out;
  }

  function polylineLength(points, closed) {
    var L = 0;
    for (var i = 0; i < points.length - 1; i++) L += dist(points[i], points[i + 1]);
    if (closed && points.length > 2) L += dist(points[points.length - 1], points[0]);
    return L;
  }

  /* ---------------- 折法预设 ---------------- */

  // 射线从纸中心出发与正方形边界的交点
  function raySquareEnd(ang) {
    var c = Math.abs(Math.cos(ang)), s = Math.abs(Math.sin(ang));
    var t = HALF / Math.max(c, s, 1e-9);
    return polar(t, ang);
  }

  function halfPreset(k) {
    var verts, foldPairs, creaseLines, desc;
    if (k === 1) {
      // 第 1 折：沿竖直中线 x=0 把左半折到右半；静止片区 F = 右半
      verts = [P(0, -HALF), P(HALF, -HALF), P(HALF, HALF), P(0, HALF)];
      foldPairs = [[0, 3]]; // 左边界 x=0 为折边
      creaseLines = [{ a: P(0, -HALF), b: P(0, HALF) }];
      desc = '沿竖直中线对折 1 次，纸片为半张长方形，展开 2 层对称';
    } else if (k === 2) {
      // 第 1 折竖中线 x=0；第 2 折横中线 y=0（下半折到上半）；F = 右上象限
      verts = [P(0, -HALF), P(HALF, -HALF), P(HALF, 0), P(0, 0)];
      foldPairs = [[0, 3], [3, 2]]; // 左 x=0（第1折）、下 y=0（第2折）
      creaseLines = [
        { a: P(0, -HALF), b: P(0, HALF) },
        { a: P(-HALF, 0), b: P(HALF, 0) }
      ];
      desc = '先竖折、再横折各 1 次，纸片为四分之一正方形，展开 4 层对称';
    } else {
      // 第 3 折：在四分之一小方上沿 x=50 竖折（左条折到右条）；F = 右 1/4 条
      verts = [P(50, -HALF), P(HALF, -HALF), P(HALF, 0), P(50, 0)];
      // 左 x=50=第3折折边；下 y=0=第2折折边；右 x=100 处叠合着第1折折脊的镜像，同样受留边保护
      foldPairs = [[3, 0], [2, 3], [1, 2]];
      creaseLines = [
        { a: P(-50, -HALF), b: P(-50, HALF) },
        { a: P(0, -HALF), b: P(0, HALF) },
        { a: P(50, -HALF), b: P(50, HALF) },
        { a: P(-HALF, 0), b: P(HALF, 0) }
      ];
      desc = '竖折 → 横折 → 再竖折（四分线）共 3 次，展开 8 层网格对称';
    }
    return {
      id: 'half-' + k, family: 'half', name: '对折 ' + k + ' 次',
      desc: desc, layers: Math.pow(2, k), k: k,
      packet: { vertices: verts, foldPairs: foldPairs },
      creaseLines: creaseLines, angleDeg: null,
      expand: function (p) {
        if (k === 1) {
          return [p, P(-p.x, p.y)];
        }
        if (k === 2) {
          return [p, P(-p.x, p.y), P(p.x, -p.y), P(-p.x, -p.y)];
        }
        // k=3：折树逐层取逆反射，共 8 个层位
        return [
          p,
          P(-p.x, p.y),
          P(p.x, -p.y),
          P(-p.x, -p.y),
          P(100 - p.x, p.y),
          P(p.x - 100, p.y),
          P(100 - p.x, -p.y),
          P(p.x - 100, -p.y)
        ];
      }
    };
  }

  function roundPreset(N) {
    var theta = Math.PI * 2 / N;          // 每份夹角，严格整份均分
    var a = Math.PI / 2 - theta / 2;      // 基准扇区起始射线（以向下方向为中线）
    var arcSteps = Math.max(36, N * 12);
    var Rc = HALF * Math.SQRT2 + 2;
    var sector = [P(0, 0)];
    for (var i = 0; i <= arcSteps; i++) {
      sector.push(polar(Rc, a + theta * i / arcSteps));
    }
    var verts = clipPolygonSquare(sector);
    // 找到顶点 O（纸中心），与它相邻的两条边就是扇区的两条折射线
    var oi = 0, best = Infinity;
    verts.forEach(function (v, idx) {
      var d = Math.hypot(v.x, v.y);
      if (d < best) { best = d; oi = idx; }
    });
    var foldPairs = [[oi, (oi + 1) % verts.length], [(oi - 1 + verts.length) % verts.length, oi]];
    var creaseLines = [];
    for (var j = 0; j < N; j++) {
      creaseLines.push({ a: P(0, 0), b: raySquareEnd(a + j * theta) });
    }
    return {
      id: 'round-' + N, family: 'round', name: '团花 ' + N + ' 份',
      desc: '团花扇形折：360° 严格均分为 ' + N + ' 份，每份 ' + round1(theta * 180 / Math.PI) +
            '°，手风琴正反折叠，展开为 ' + N + ' 个交替镜像扇区',
      layers: N, N: N, theta: theta, a: a,
      angleDeg: round1(theta * 180 / Math.PI),
      packet: { vertices: verts, foldPairs: foldPairs },
      creaseLines: creaseLines,
      expand: function (p) {
        var r = Math.hypot(p.x, p.y);
        var phi = Math.atan2(p.y, p.x);
        var out = [];
        for (var i = 0; i < N; i++) {
          var ph;
          if (i % 2 === 0) {
            ph = phi + i * theta;                       // 同向旋转复刻
          } else {
            ph = 2 * a + (i + 1) * theta - phi;        // 跨折射线镜像复刻
          }
          out.push(polar(r, ph));
        }
        return out;
      }
    };
  }

  function getPreset(cfg) {
    if (cfg && cfg.family === 'round') return roundPreset(Number(cfg.N) || 8);
    return halfPreset(Number(cfg && cfg.k) || 1);
  }

  function foldSegments(preset) {
    var v = preset.packet.vertices;
    return preset.packet.foldPairs.map(function (pair) {
      return { a: v[pair[0]], b: v[pair[1]] };
    });
  }

  // 把一笔（packet 坐标）展开为若干条副本折线（sheet 坐标）
  function expandStroke(stroke, preset) {
    var mapped = stroke.points.map(function (p) { return preset.expand(p); });
    var copies = mapped.length ? mapped[0].length : 0;
    var polys = [];
    for (var c = 0; c < copies; c++) {
      polys.push(mapped.map(function (mp) { return mp[c]; }));
    }
    return polys;
  }

  /* ---------------- 样例图案（坐标均在 packet 坐标系） ---------------- */
  function mkStroke(id, type, points) { return { id: id, type: type, points: points }; }
  function circlePts(cx, cy, r, n) {
    n = n || 44;
    var pts = [];
    for (var i = 0; i < n; i++) {
      var t = Math.PI * 2 * i / n;
      pts.push(P(cx + r * Math.cos(t), cy + r * Math.sin(t)));
    }
    return pts;
  }
  function quadPts(p0, c, p1, n) {
    n = n || 22;
    var pts = [];
    for (var i = 0; i <= n; i++) {
      var t = i / n, u = 1 - t;
      pts.push(P(
        u * u * p0.x + 2 * u * t * c.x + t * t * p1.x,
        u * u * p0.y + 2 * u * t * c.y + t * t * p1.y
      ));
    }
    return pts;
  }

  // 安全样例：所有剪口远离折边、互不跨类混用、不形成贯穿切断
  function buildSafeExample(preset) {
    if (preset.family === 'round') {
      return [
        mkStroke('safe-yin-outer', 'yin', circlePts(0, 74, 6)),
        mkStroke('safe-yin-inner', 'yin', circlePts(0, 46, 3.2, 32)),
        mkStroke('safe-yang-outer', 'yang', quadPts(P(-7, 84), P(0, 93), P(7, 84), 22)),
        mkStroke('safe-yang-inner', 'yang', quadPts(P(-5, 55), P(0, 62), P(5, 55), 18))
      ];
    }
    if (preset.k === 1) {
      return [
        mkStroke('safe-yin-a', 'yin', circlePts(55, -30, 10)),
        mkStroke('safe-yin-b', 'yin', circlePts(55, 35, 6)),
        mkStroke('safe-yang-a', 'yang', quadPts(P(45, -8), P(78, 0), P(45, 8), 24))
      ];
    }
    if (preset.k === 2) {
      return [
        mkStroke('safe-yin-a', 'yin', circlePts(62, -62, 9)),
        mkStroke('safe-yin-b', 'yin', circlePts(30, -30, 5)),
        mkStroke('safe-yang-a', 'yang', quadPts(P(45, -30), P(70, -16), P(90, -30), 22))
      ];
    }
    return [
      mkStroke('safe-yin-a', 'yin', circlePts(75, -60, 8)),
      mkStroke('safe-yin-b', 'yin', circlePts(68, -25, 4)),
      mkStroke('safe-yang-a', 'yang', quadPts(P(64, -88), P(80, -76), P(90, -88), 22))
    ];
  }

  // 风险样例：同时演示 剪断标红 / 留边不足 / 阴阳混用 三类告警
  function buildRiskExample(preset) {
    if (preset.family === 'round') {
      var N = preset.N, th = preset.theta, a = preset.a;
      var R = 55;
      var cut = mkStroke('risk-cut', 'yang', [polar(R, a), polar(R, a + th)]); // 跨两折边 → 展开成闭合环
      var yin = mkStroke('risk-yin', 'yin', circlePts(0, 72, 8));
      var cross = mkStroke('risk-cross', 'yang', [P(0, 60), P(0, 84)]);       // 穿过阴刻圆 → 混用
      var d1 = Math.asin(4 / 60), d2 = Math.asin(4 / 86);
      var margin = mkStroke('risk-margin', 'yang', [polar(60, a + d1), polar(86, a + d2)]); // 距折边约 4mm
      return [cut, yin, cross, margin];
    }
    if (preset.k === 1) {
      return [
        mkStroke('risk-cut', 'yang', [P(0, -60), P(100, -60)]),               // 展开成横贯整纸的一刀
        mkStroke('risk-yin', 'yin', circlePts(55, 40, 8)),
        mkStroke('risk-cross', 'yang', [P(40, 40), P(72, 40)]),
        mkStroke('risk-margin', 'yang', [P(4, 12), P(4, 62)])
      ];
    }
    if (preset.k === 2) {
      return [
        mkStroke('risk-cut', 'yang', [P(0, -50), P(50, 0)]),                  // 四副本拼成菱形闭合环
        mkStroke('risk-yin', 'yin', circlePts(65, -65, 8)),
        mkStroke('risk-cross', 'yang', [P(50, -65), P(82, -65)]),
        mkStroke('risk-margin', 'yang', [P(5, -18), P(5, -40)])
      ];
    }
    return [
      mkStroke('risk-cut', 'yang', [P(50, -50), P(100, -50)]),                // 8 副本拼成两条横贯线
      mkStroke('risk-yin', 'yin', circlePts(75, -80, 7)),
      mkStroke('risk-cross', 'yang', [P(62, -80), P(88, -80)]),
      mkStroke('risk-margin', 'yang', [P(54, -20), P(54, -46)])
    ];
  }

  /* ---------------- 安全分析 ---------------- */

  // 空间哈希：把线段按 5mm 网格索引，供阴阳冲突近邻查询
  function buildSegIndex(segs, cell) {
    var map = new Map();
    function add(sg) {
      var pad = CONFLICT_TOL;
      var x0 = Math.min(sg.a.x, sg.b.x) - pad, x1 = Math.max(sg.a.x, sg.b.x) + pad;
      var y0 = Math.min(sg.a.y, sg.b.y) - pad, y1 = Math.max(sg.a.y, sg.b.y) + pad;
      var i0 = Math.floor((x0 + HALF) / cell), i1 = Math.floor((x1 + HALF) / cell);
      var j0 = Math.floor((y0 + HALF) / cell), j1 = Math.floor((y1 + HALF) / cell);
      for (var i = i0; i <= i1; i++) for (var j = j0; j <= j1; j++) {
        var k = i + '|' + j;
        var arr = map.get(k);
        if (!arr) { arr = []; map.set(k, arr); }
        arr.push(sg);
      }
    }
    segs.forEach(add);
    return map;
  }

  function fillPolygonGrid(poly, barrier, G, cell) {
    if (poly.length < 3) return;
    for (var j = 0; j < G; j++) {
      var y = -HALF + (j + 0.5) * cell;
      var xs = [];
      for (var i = 0; i < poly.length; i++) {
        var A = poly[i], B = poly[(i + 1) % poly.length];
        if ((A.y <= y && B.y > y) || (B.y <= y && A.y > y)) {
          var t = (y - A.y) / (B.y - A.y);
          xs.push(A.x + t * (B.x - A.x));
        }
      }
      xs.sort(function (u, v) { return u - v; });
      for (var k = 0; k + 1 < xs.length; k += 2) {
        var i0 = Math.ceil((xs[k] + HALF) / cell - 0.5);
        var i1 = Math.floor((xs[k + 1] + HALF) / cell - 0.5);
        i0 = clamp(i0, 0, G - 1); i1 = clamp(i1, 0, G - 1);
        for (var ii = i0; ii <= i1; ii++) barrier[j * G + ii] = 1;
      }
    }
  }

  function analyze(strokes, preset) {
    var list = (strokes || []).filter(function (s) { return s && s.points && s.points.length; });
    var flags = {};
    list.forEach(function (s) {
      flags[s.id] = { minMargin: Infinity, marginBad: false, conflict: false, danger: false };
    });

    var foldSegs = foldSegments(preset);

    // ---- 检查 1：最小留边（packet 坐标，逐采样点到折边线段距离） ----
    var marginRows = [];
    list.forEach(function (s) {
      var closed = s.type === 'yin';
      var samples = densify(s.points, 1.0, closed);
      var minD = Infinity;
      samples.forEach(function (p) {
        foldSegs.forEach(function (e) {
          var d = distPointSeg(p, e.a, e.b);
          if (d < minD) minD = d;
        });
      });
      flags[s.id].minMargin = minD;
      if (minD < SAFE_MARGIN - 1e-6) {
        flags[s.id].marginBad = true;
        marginRows.push({ strokeId: s.id, minDist: round1(minD) });
      }
    });

    // ---- 展开所有副本并收集线段（裁剪到纸面） ----
    var exPolys = [];
    var exSegs = [];
    list.forEach(function (s) {
      var polys = expandStroke(s, preset);
      polys.forEach(function (pts) {
        var closed = s.type === 'yin';
        exPolys.push({ sid: s.id, type: s.type, pts: pts, closed: closed });
        var m = pts.length;
        var count = closed ? m : m - 1;
        for (var i = 0; i < count; i++) {
          var a = pts[i], b = pts[(i + 1) % m];
          var clipped = clipSegSquare(a, b);
          if (clipped) exSegs.push({ sid: s.id, type: s.type, a: clipped[0], b: clipped[1] });
        }
      });
    });

    // ---- 检查 2：阴刻/阳刻不得在同一处混用（展开坐标，跨副本） ----
    var yangSegs = exSegs.filter(function (g) { return g.type === 'yang'; });
    var yinSegs = exSegs.filter(function (g) { return g.type === 'yin'; });
    var index = buildSegIndex(yangSegs, 5);
    var pairMap = new Map();
    yinSegs.forEach(function (ys) {
      var pad = CONFLICT_TOL;
      var i0 = Math.floor((Math.min(ys.a.x, ys.b.x) - pad + HALF) / 5);
      var i1 = Math.floor((Math.max(ys.a.x, ys.b.x) + pad + HALF) / 5);
      var j0 = Math.floor((Math.min(ys.a.y, ys.b.y) - pad + HALF) / 5);
      var j1 = Math.floor((Math.max(ys.a.y, ys.b.y) + pad + HALF) / 5);
      for (var i = i0; i <= i1; i++) for (var j = j0; j <= j1; j++) {
        var arr = index.get(i + '|' + j);
        if (!arr) continue;
        arr.forEach(function (yg) {
          if (yg.sid === ys.sid) return;
          var d = segSegDistance(ys.a, ys.b, yg.a, yg.b);
          if (d <= CONFLICT_TOL) {
            var key = yg.sid + '|' + ys.sid;
            if (!pairMap.has(key)) pairMap.set(key, { a: yg.sid, b: ys.sid, dist: round1(d) });
          }
        });
      }
    });
    var conflictRows = [];
    pairMap.forEach(function (row) {
      conflictRows.push(row);
      if (flags[row.a]) flags[row.a].conflict = true;
      if (flags[row.b]) flags[row.b].conflict = true;
    });

    // ---- 检查 3：栅格化剪口 → 连通分量 → 找出把纸面切断的剪口 ----
    var G = GRID, CELL = SHEET / G;
    var barrier = new Uint8Array(G * G);
    exSegs.forEach(function (sg) {
      var half = CUT_HALF;
      var x0 = Math.min(sg.a.x, sg.b.x) - half, x1 = Math.max(sg.a.x, sg.b.x) + half;
      var y0 = Math.min(sg.a.y, sg.b.y) - half, y1 = Math.max(sg.a.y, sg.b.y) + half;
      var ci0 = clamp(Math.floor((x0 + HALF) / CELL), 0, G - 1);
      var ci1 = clamp(Math.floor((x1 + HALF) / CELL), 0, G - 1);
      var cj0 = clamp(Math.floor((y0 + HALF) / CELL), 0, G - 1);
      var cj1 = clamp(Math.floor((y1 + HALF) / CELL), 0, G - 1);
      for (var jj = cj0; jj <= cj1; jj++) {
        var cy = -HALF + (jj + 0.5) * CELL;
        for (var ii = ci0; ii <= ci1; ii++) {
          var cx = -HALF + (ii + 0.5) * CELL;
          if (distPointSeg({ x: cx, y: cy }, sg.a, sg.b) <= half + CELL * 0.35) {
            barrier[jj * G + ii] = 1;
          }
        }
      }
    });
    // 阴刻闭合区域整体挖空
    exPolys.filter(function (p) { return p.closed; }).forEach(function (p) {
      fillPolygonGrid(clipPolygonSquare(p.pts), barrier, G, CELL);
    });

    var labels = new Int32Array(G * G);
    for (var li = 0; li < labels.length; li++) labels[li] = -1;
    var comps = [];
    var stack = new Int32Array(G * G);
    for (var idx = 0; idx < G * G; idx++) {
      if (barrier[idx] || labels[idx] !== -1) continue;
      var id = comps.length, size = 0, sp = 0;
      labels[idx] = id; stack[sp++] = idx;
      while (sp > 0) {
        var cur = stack[--sp];
        size++;
        var ci = cur % G, cj = (cur / G) | 0;
        var n;
        if (ci > 0) { n = cur - 1; if (!barrier[n] && labels[n] === -1) { labels[n] = id; stack[sp++] = n; } }
        if (ci < G - 1) { n = cur + 1; if (!barrier[n] && labels[n] === -1) { labels[n] = id; stack[sp++] = n; } }
        if (cj > 0) { n = cur - G; if (!barrier[n] && labels[n] === -1) { labels[n] = id; stack[sp++] = n; } }
        if (cj < G - 1) { n = cur + G; if (!barrier[n] && labels[n] === -1) { labels[n] = id; stack[sp++] = n; } }
      }
      comps.push({ id: id, size: size, area: size * CELL * CELL });
    }
    var major = comps.filter(function (c) { return c.area >= MIN_PIECE_AREA; });

    function labelAtMm(x, y) {
      var i = Math.floor((x + HALF) / CELL), j = Math.floor((y + HALF) / CELL);
      if (i < 0 || j < 0 || i >= G || j >= G) return -1;
      return labels[j * G + i];
    }

    // 沿每条展开线段两侧取样：若两侧分属两个足够大的连通片，该剪口即“切断线”
    var OFF = CUT_HALF + CELL * 2.4;
    var dangerSet = new Set();
    exSegs.forEach(function (sg) {
      var L = dist(sg.a, sg.b);
      if (L < 1e-6) return;
      var ux = (sg.b.x - sg.a.x) / L, uy = (sg.b.y - sg.a.y) / L;
      var nx = -uy, ny = ux;
      var steps = Math.max(1, Math.ceil(L / 1.0));
      var hit = false;
      for (var k = 0; k <= steps && !hit; k++) {
        var t = k / steps;
        var px = sg.a.x + (sg.b.x - sg.a.x) * t;
        var py = sg.a.y + (sg.b.y - sg.a.y) * t;
        var l1 = labelAtMm(px + nx * OFF, py + ny * OFF);
        var l2 = labelAtMm(px - nx * OFF, py - ny * OFF);
        if (l1 >= 0 && l2 >= 0 && l1 !== l2 &&
            comps[l1].area >= MIN_PIECE_AREA && comps[l2].area >= MIN_PIECE_AREA) {
          hit = true;
        }
      }
      if (hit) dangerSet.add(sg.sid);
    });
    dangerSet.forEach(function (sid) { if (flags[sid]) flags[sid].danger = true; });

    return {
      flags: flags,
      dangerIds: Array.from(dangerSet),
      margin: marginRows,
      conflict: conflictRows,
      separation: {
        majorPieces: major.length,
        totalComponents: comps.length,
        areas: major.map(function (c) { return Math.round(c.area); }).sort(function (a, b) { return b - a; })
      }
    };
  }

  return {
    constants: {
      SHEET: SHEET, HALF: HALF, SAFE_MARGIN: SAFE_MARGIN,
      CONFLICT_TOL: CONFLICT_TOL, GRID: GRID, MIN_PIECE_AREA: MIN_PIECE_AREA
    },
    // 工具
    P: P, dist: dist, distPointSeg: distPointSeg, segSegDistance: segSegDistance,
    pointInPolygon: pointInPolygon, clipSegSquare: clipSegSquare, clipPolygonSquare: clipPolygonSquare,
    bboxOf: bboxOf, densify: densify, polylineLength: polylineLength,
    // 折法
    getPreset: getPreset, halfPreset: halfPreset, roundPreset: roundPreset,
    foldSegments: foldSegments, expandStroke: expandStroke,
    // 样例
    buildSafeExample: buildSafeExample, buildRiskExample: buildRiskExample,
    circlePts: circlePts, quadPts: quadPts,
    // 分析
    analyze: analyze
  };
});
