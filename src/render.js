/*!
 * 折剪团花 —— Canvas 渲染：左侧折叠纸片（编辑）与右侧展开图样（实时预览）
 * 依赖全局 PaperCut（geometry.js 先加载）。
 */
(function (root) {
  'use strict';
  var PC = root.PaperCut;

  // 用 Path2D 构建平滑折线（多笔画复用同一路径）
  function tracePath(path, pts, closed) {
    if (!pts || !pts.length) return;
    if (pts.length === 1) { path.moveTo(pts[0].x, pts[0].y); return; }
    if (!closed) {
      path.moveTo(pts[0].x, pts[0].y);
      if (pts.length === 2) { path.lineTo(pts[1].x, pts[1].y); return; }
      for (var i = 1; i < pts.length - 1; i++) {
        var mx = (pts[i].x + pts[i + 1].x) / 2;
        var my = (pts[i].y + pts[i + 1].y) / 2;
        path.quadraticCurveTo(pts[i].x, pts[i].y, mx, my);
      }
      var last = pts[pts.length - 1];
      path.lineTo(last.x, last.y);
    } else {
      var n = pts.length;
      var m0x = (pts[n - 1].x + pts[0].x) / 2;
      var m0y = (pts[n - 1].y + pts[0].y) / 2;
      path.moveTo(m0x, m0y);
      for (var k = 0; k < n; k++) {
        var cur = pts[k], nxt = pts[(k + 1) % n];
        var mx2 = (cur.x + nxt.x) / 2, my2 = (cur.y + nxt.y) / 2;
        path.quadraticCurveTo(cur.x, cur.y, mx2, my2);
      }
      path.closePath();
    }
  }

  function polygonPath(ctx, verts) {
    ctx.beginPath();
    ctx.moveTo(verts[0].x, verts[0].y);
    for (var i = 1; i < verts.length; i++) ctx.lineTo(verts[i].x, verts[i].y);
    ctx.closePath();
  }

  function fitView(pts, cw, ch, padRatio) {
    var bb = PC.bboxOf(pts);
    var pad = Math.max(22, Math.min(cw, ch) * (padRatio || 0.07));
    var bw = Math.max(bb.maxX - bb.minX, 1e-6);
    var bh = Math.max(bb.maxY - bb.minY, 1e-6);
    var sc = Math.min((cw - pad * 2) / bw, (ch - pad * 2) / bh);
    return {
      sc: sc,
      ox: cw / 2 - ((bb.minX + bb.maxX) / 2) * sc,
      oy: ch / 2 - ((bb.minY + bb.maxY) / 2) * sc
    };
  }

  function allStrokes(model) {
    return model.draft ? model.strokes.concat([model.draft]) : model.strokes;
  }

  /* ---------------- 左侧：折叠后的小纸片 ---------------- */
  function paintFold(ctx, cw, ch, dpr, model) {
    var preset = model.preset;
    var ui = model.ui || {};
    var time = model.time || 0;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cw, ch);

    var verts = preset.packet.vertices;
    var view = fitView(verts, cw, ch, 0.08);
    model.foldView = view;

    ctx.save();
    ctx.translate(view.ox, view.oy);
    ctx.scale(view.sc, view.sc);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    // 叠层厚度阴影（向右下偏移的暗红底）
    polygonPath(ctx, verts);
    ctx.save();
    ctx.translate(2.0, 2.4);
    ctx.fillStyle = 'rgba(120, 12, 24, 0.55)';
    ctx.fill();
    ctx.restore();

    // 红纸本体
    polygonPath(ctx, verts);
    var bb = PC.bboxOf(verts);
    var g = ctx.createLinearGradient(bb.minX, bb.minY, bb.maxX, bb.maxY);
    g.addColorStop(0, '#e23541');
    g.addColorStop(0.55, '#cf2230');
    g.addColorStop(1, '#b31826');
    ctx.fillStyle = g;
    ctx.shadowColor = 'rgba(96, 12, 24, 0.4)';
    ctx.shadowBlur = 16;
    ctx.shadowOffsetY = 5;
    ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;

    // 纸片外轮廓（ raw edge ）
    polygonPath(ctx, verts);
    ctx.strokeStyle = 'rgba(122, 12, 26, 0.85)';
    ctx.lineWidth = 1.1;
    ctx.stroke();

    // 8mm 最小留边保护区：沿每条折边向纸片内侧生成等宽带状区，并画出 8mm 内边界
    if (ui.showMargin !== false) {
      var margin = PC.constants.SAFE_MARGIN;
      var cxAll = 0, cyAll = 0;
      verts.forEach(function (v) { cxAll += v.x; cyAll += v.y; });
      cxAll /= verts.length; cyAll /= verts.length;
      var foldSegsNow = PC.foldSegments(preset);
      ctx.fillStyle = 'rgba(245, 158, 11, 0.22)';
      foldSegsNow.forEach(function (e) {
        var mx = (e.a.x + e.b.x) / 2, my = (e.a.y + e.b.y) / 2;
        var dx = e.b.x - e.a.x, dy = e.b.y - e.a.y;
        var L = Math.hypot(dx, dy) || 1;
        var nx = -dy / L, ny = dx / L; // 边的单位法向
        if ((cxAll - mx) * nx + (cyAll - my) * ny < 0) { nx = -nx; ny = -ny; } // 朝向内部
        var a2 = { x: e.a.x + nx * margin, y: e.a.y + ny * margin };
        var b2 = { x: e.b.x + nx * margin, y: e.b.y + ny * margin };
        ctx.beginPath();
        ctx.moveTo(e.a.x, e.a.y); ctx.lineTo(e.b.x, e.b.y);
        ctx.lineTo(b2.x, b2.y); ctx.lineTo(a2.x, a2.y);
        ctx.closePath();
        ctx.fill();
        ctx.beginPath(); ctx.moveTo(a2.x, a2.y); ctx.lineTo(b2.x, b2.y);
        ctx.strokeStyle = 'rgba(217, 119, 6, 0.85)';
        ctx.lineWidth = 0.8;
        ctx.setLineDash([2.6, 2.2]);
        ctx.stroke();
        ctx.setLineDash([]);
      });
    }

    // 折边：金白虚线
    var fsegs = PC.foldSegments(preset);
    ctx.strokeStyle = 'rgba(255, 240, 205, 0.95)';
    ctx.lineWidth = 1.25;
    ctx.setLineDash([4.2, 3.0]);
    fsegs.forEach(function (e) {
      ctx.beginPath(); ctx.moveTo(e.a.x, e.a.y); ctx.lineTo(e.b.x, e.b.y); ctx.stroke();
    });
    ctx.setLineDash([]);

    // 团花：顶点 O 与等分夹角弧
    if (preset.family === 'round') {
      ctx.beginPath();
      ctx.arc(0, 0, 16, preset.a, preset.a + preset.theta);
      ctx.strokeStyle = 'rgba(255, 246, 220, 0.95)';
      ctx.lineWidth = 1.0;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, 0, 1.5, 0, Math.PI * 2);
      ctx.fillStyle = '#ffe9b8';
      ctx.fill();
    }

    // 剪口
    var list = allStrokes(model);
    list.forEach(function (s) { paintFoldStroke(ctx, s, model.flags && model.flags[s.id], time, model.focusId === s.id); });

    ctx.restore();

    // 屏幕空间文字标注（避免随缩放变形）
    if (preset.family === 'round') {
      var am = preset.a + preset.theta / 2;
      var lr = 27;
      var lx = view.ox + Math.cos(am) * lr * view.sc;
      var ly = view.oy + Math.sin(am) * lr * view.sc;
      var label = '每份 ' + preset.angleDeg + '°';
      ctx.font = '600 12px "PingFang SC", "Microsoft YaHei", sans-serif';
      var tw = ctx.measureText(label).width;
      ctx.fillStyle = 'rgba(255, 252, 244, 0.92)';
      roundRectScreen(ctx, lx - tw / 2 - 8, ly - 11, tw + 16, 22, 11);
      ctx.fill();
      ctx.strokeStyle = 'rgba(190, 30, 44, 0.35)';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = '#a31626';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, lx, ly + 0.5);
      ctx.textAlign = 'start';
      ctx.textBaseline = 'alphabetic';
    }
  }

  function roundRectScreen(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function paintFoldStroke(ctx, s, flag, time, focused) {
    var closed = s.type === 'yin';
    var path = new Path2D();
    tracePath(path, s.points, closed);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    // 阴刻：先铺镂空区的浅色底（编辑态提示将被挖去）
    if (closed) {
      ctx.fillStyle = 'rgba(255, 246, 222, 0.50)';
      ctx.fill(path);
    }

    var pulse = 0.55 + 0.45 * Math.sin(time / 170);

    if (flag && flag.danger) {
      ctx.save();
      ctx.shadowColor = 'rgba(255, 0, 0, 0.9)';
      ctx.shadowBlur = 9;
      ctx.strokeStyle = 'rgba(255, 45, 45, 0.30)';
      ctx.lineWidth = 4.8;
      ctx.stroke(path);
      ctx.shadowBlur = 0;
      ctx.strokeStyle = '#ff2424';
      ctx.lineWidth = 2.0;
      ctx.stroke(path);
      ctx.setLineDash([3.6, 2.6]);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.95)';
      ctx.lineWidth = 0.75;
      ctx.stroke(path);
      ctx.setLineDash([]);
      ctx.restore();
    } else if (flag && flag.conflict) {
      ctx.save();
      ctx.shadowColor = 'rgba(217, 70, 239, 0.85)';
      ctx.shadowBlur = 9;
      ctx.strokeStyle = 'rgba(217, 70, 239, 0.32)';
      ctx.lineWidth = 4.4;
      ctx.stroke(path);
      ctx.shadowBlur = 0;
      ctx.strokeStyle = '#c026d3';
      ctx.lineWidth = 1.8;
      ctx.stroke(path);
      ctx.restore();
    } else if (flag && flag.marginBad) {
      ctx.strokeStyle = 'rgba(245, 158, 11, 0.6)';
      ctx.lineWidth = 3.8;
      ctx.stroke(path);
      paintCore(ctx, s);
    } else {
      paintCore(ctx, s);
    }

    if (focused) {
      ctx.save();
      ctx.strokeStyle = 'rgba(255, 255, 255,' + (0.55 + 0.4 * pulse).toFixed(3) + ')';
      ctx.lineWidth = 3.2;
      ctx.setLineDash([5, 3]);
      ctx.stroke(path);
      ctx.restore();
    }
  }

  function paintCore(ctx, s) {
    var path = new Path2D();
    tracePath(path, s.points, s.type === 'yin');
    if (s.type === 'yin') {
      ctx.strokeStyle = '#ffd98a';
      ctx.lineWidth = 1.5;
    } else {
      ctx.strokeStyle = '#2a1717';
      ctx.lineWidth = 1.6;
    }
    ctx.stroke(path);
  }

  /* ---------------- 右侧：展开整幅图样 ---------------- */
  function paintPreview(ctx, cw, ch, dpr, model) {
    var preset = model.preset;
    var ui = model.ui || {};
    var time = model.time || 0;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cw, ch);

    // 桌面底色（与 canvas CSS 背景一致；destination-out 挖空后露出同色）
    ctx.fillStyle = '#f1e7d0';
    ctx.fillRect(0, 0, cw, ch);

    var pad = Math.max(16, Math.min(cw, ch) * 0.055);
    var sc = (Math.min(cw, ch) - pad * 2) / PC.constants.SHEET;
    var ox = cw / 2, oy = ch / 2;
    model.previewView = { sc: sc, ox: ox, oy: oy };

    ctx.save();
    ctx.translate(ox, oy);
    ctx.scale(sc, sc);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    // 红纸
    var g = ctx.createLinearGradient(-100, -100, 100, 100);
    g.addColorStop(0, '#e23541');
    g.addColorStop(0.55, '#cf2230');
    g.addColorStop(1, '#b31826');
    ctx.save();
    ctx.shadowColor = 'rgba(84, 44, 12, 0.38)';
    ctx.shadowBlur = 20;
    ctx.shadowOffsetY = 6;
    ctx.fillStyle = g;
    ctx.fillRect(-100, -100, 200, 200);
    ctx.restore();

    // 纸边
    ctx.strokeStyle = 'rgba(122, 12, 26, 0.5)';
    ctx.lineWidth = 1.1;
    ctx.strokeRect(-99.4, -99.4, 198.8, 198.8);

    // 折痕/等分线
    if (ui.showCreases !== false) {
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.30)';
      ctx.lineWidth = 0.7;
      ctx.setLineDash([3.6, 3.0]);
      preset.creaseLines.forEach(function (e) {
        ctx.beginPath(); ctx.moveTo(e.a.x, e.a.y); ctx.lineTo(e.b.x, e.b.y); ctx.stroke();
      });
      ctx.setLineDash([]);
    }

    var list = allStrokes(model);

    // 剪口 = 真正挖空（destination-out 露出桌面底色）
    ctx.globalCompositeOperation = 'destination-out';
    ctx.strokeStyle = '#000';
    ctx.fillStyle = '#000';
    ctx.lineWidth = 2.7;
    list.forEach(function (s) {
      var polys = PC.expandStroke(s, preset);
      polys.forEach(function (pts) {
        var path = new Path2D();
        tracePath(path, pts, s.type === 'yin');
        if (s.type === 'yin') ctx.fill(path);
        ctx.stroke(path);
      });
    });
    ctx.globalCompositeOperation = 'source-over';

    // 告警叠加：红=剪断风险，紫=阴阳混用，橙=留边不足
    list.forEach(function (s) {
      var flag = model.flags && model.flags[s.id];
      if (!flag || (!flag.danger && !flag.conflict && !flag.marginBad)) return;
      var polys = PC.expandStroke(s, preset);
      polys.forEach(function (pts) {
        var path = new Path2D();
        tracePath(path, pts, s.type === 'yin');
        if (flag.danger) {
          ctx.save();
          ctx.shadowColor = 'rgba(255, 0, 0, 0.95)';
          ctx.shadowBlur = 10;
          ctx.strokeStyle = 'rgba(255, 40, 40, 0.35)';
          ctx.lineWidth = 4.6;
          ctx.stroke(path);
          ctx.shadowBlur = 0;
          ctx.strokeStyle = '#ff1f1f';
          ctx.lineWidth = 1.9;
          ctx.stroke(path);
          ctx.setLineDash([4, 2.8]);
          ctx.strokeStyle = 'rgba(255, 255, 255, 0.95)';
          ctx.lineWidth = 0.7;
          ctx.stroke(path);
          ctx.setLineDash([]);
          ctx.restore();
        } else if (flag.conflict) {
          ctx.save();
          ctx.shadowColor = 'rgba(217, 70, 239, 0.9)';
          ctx.shadowBlur = 9;
          ctx.strokeStyle = '#d946ef';
          ctx.lineWidth = 1.7;
          ctx.stroke(path);
          ctx.restore();
        } else if (flag.marginBad) {
          ctx.save();
          ctx.setLineDash([3, 2.4]);
          ctx.strokeStyle = 'rgba(245, 158, 11, 0.95)';
          ctx.lineWidth = 1.5;
          ctx.stroke(path);
          ctx.restore();
        }
      });
    });

    ctx.restore();
  }

  root.PaperCutRender = { paintFold: paintFold, paintPreview: paintPreview, fitView: fitView, tracePath: tracePath };
})(typeof globalThis !== 'undefined' ? globalThis : this);
