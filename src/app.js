/*!
 * 折剪团花 —— Vue 3 应用层：状态、指针绘制、安全分析调度、双画布渲染循环、导出
 * 依赖：vendor/vue.global.prod.js（全局 Vue）、src/geometry.js（PaperCut）、src/render.js（PaperCutRender）
 */
(function () {
  'use strict';
  var Vue = window.Vue;
  var PC = window.PaperCut;
  var Render = window.PaperCutRender;

  // 不进入 Vue 响应式的运行时句柄
  var runtime = {
    anTimer: null,
    focusTimer: null,
    raf: 0,
    uid: 0,
    foldView: null
  };

  Vue.createApp({
    data: function () {
      var q = new URLSearchParams(window.location.search);
      var cfg = { family: 'round', k: 2, N: 8 };
      var presetParam = q.get('preset');
      if (presetParam) {
        var m = /^(round|half)-(\d+)$/.exec(presetParam);
        if (m) {
          cfg.family = m[1];
          if (m[1] === 'round') cfg.N = Number(m[2]);
          else cfg.k = Number(m[2]);
        }
      }
      return {
        cfg: cfg,
        preset: PC.getPreset(cfg),
        tool: 'yang',                 // yang=阳刻刻线 / yin=阴刻镂空
        ui: { showMargin: true, showCreases: true },
        strokes: [],
        redoStack: [],
        draft: null,
        drawing: false,
        flags: {},
        issues: { danger: [], margin: [], conflict: [] },
        separation: { majorPieces: 0, areas: [] },
        focusId: null,
        rafTime: 0,
        noCounter: 0,
        demoKind: q.get('demo') === 'risk' ? 'risk' : 'safe'
      };
    },
    computed: {
      strokeCount: function () { return this.strokes.length; },
      issueCount: function () {
        return this.issues.danger.length + this.issues.margin.length + this.issues.conflict.length;
      },
      hasDanger: function () { return this.issues.danger.length > 0; },
      fanDiagram: function () {
        var p = this.preset;
        if (p.family !== 'round') return null;
        var cx = 60, cy = 60, R = 47;
        var rays = [];
        for (var j = 0; j < p.N; j++) {
          var ph = p.a + j * p.theta;
          rays.push({ x2: cx + Math.cos(ph) * R, y2: cy + Math.sin(ph) * R });
        }
        var w0 = { x: cx + Math.cos(p.a) * R, y: cy + Math.sin(p.a) * R };
        var w1 = { x: cx + Math.cos(p.a + p.theta) * R, y: cy + Math.sin(p.a + p.theta) * R };
        var wedge = 'M' + cx + ',' + cy + ' L' + w0.x.toFixed(2) + ',' + w0.y.toFixed(2) +
          ' A' + R + ',' + R + ' 0 0,1 ' + w1.x.toFixed(2) + ',' + w1.y.toFixed(2) + ' Z';
        return { rays: rays, wedge: wedge, cx: cx, cy: cy };
      }
    },
    mounted: function () {
      this.fc = this.$refs.foldCanvas;
      this.pc = this.$refs.previewCanvas;
      this.fctx = this.fc.getContext('2d');
      this.pctx = this.pc.getContext('2d');

      this.loadDemo(this.demoKind);
      this.runAnalyze();

      var self = this;
      runtime.frame = function (t) { self.frame(t); };
      runtime.raf = requestAnimationFrame(runtime.frame);
      window.addEventListener('keydown', this.onKey);
      window.__cutVm = this; // 便于冒烟测试/调试
    },
    beforeUnmount: function () {
      cancelAnimationFrame(runtime.raf);
      clearTimeout(runtime.anTimer);
      clearTimeout(runtime.focusTimer);
      window.removeEventListener('keydown', this.onKey);
    },
    methods: {
      /* ---------- 折叠设置 ---------- */
      setFamily: function (f) {
        if (this.cfg.family === f) return;
        this.cfg.family = f;
        if (f === 'round' && [4, 6, 8, 10, 12].indexOf(this.cfg.N) < 0) this.cfg.N = 8;
        this.applyPreset();
      },
      setHalfK: function (k) {
        this.cfg.family = 'half';
        this.cfg.k = k;
        this.applyPreset();
      },
      setRoundN: function (n) {
        this.cfg.family = 'round';
        this.cfg.N = n;
        this.applyPreset();
      },
      applyPreset: function () {
        this.preset = PC.getPreset(this.cfg);
        this.loadDemo('safe');
      },

      /* ---------- 样例 / 历史 ---------- */
      loadDemo: function (kind) {
        var src = kind === 'risk' ? PC.buildRiskExample(this.preset) : PC.buildSafeExample(this.preset);
        this.strokes = src.map(function (s, i) {
          return { id: s.id, type: s.type, points: s.points, no: i + 1 };
        });
        this.noCounter = src.length;
        this.redoStack = [];
        this.draft = null;
        this.runAnalyze();
      },
      undo: function () {
        if (!this.strokes.length) return;
        this.redoStack.push(this.strokes.pop());
        this.scheduleAnalyze();
      },
      redo: function () {
        if (!this.redoStack.length) return;
        this.strokes.push(this.redoStack.pop());
        this.scheduleAnalyze();
      },
      clearAll: function () {
        if (!this.strokes.length) return;
        this.strokes = [];
        this.redoStack = [];
        this.scheduleAnalyze();
      },
      focusStroke: function (id) {
        this.focusId = id;
        clearTimeout(runtime.focusTimer);
        var self = this;
        runtime.focusTimer = setTimeout(function () { self.focusId = null; }, 2200);
      },

      /* ---------- 指针绘制 ---------- */
      toPacket: function (e) {
        var rect = this.fc.getBoundingClientRect();
        var sx = e.clientX - rect.left;
        var sy = e.clientY - rect.top;
        var v = runtime.foldView;
        if (!v) return null;
        return { x: (sx - v.ox) / v.sc, y: (sy - v.oy) / v.sc };
      },
      insidePacket: function (p) {
        var verts = this.preset.packet.vertices;
        if (PC.pointInPolygon(p, verts)) return true;
        for (var i = 0; i < verts.length; i++) {
          if (PC.distPointSeg(p, verts[i], verts[(i + 1) % verts.length]) <= 2.5) return true;
        }
        return false;
      },
      onDown: function (e) {
        if (e.button !== undefined && e.button !== 0) return;
        var p = this.toPacket(e);
        if (!p || !this.insidePacket(p)) return;
        e.preventDefault();
        try { this.fc.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
        this.drawing = true;
        this.draft = { id: '__draft', type: this.tool, points: [p] };
      },
      onMove: function (e) {
        if (!this.drawing || !this.draft) return;
        var events = (typeof e.getCoalescedEvents === 'function') ? e.getCoalescedEvents() : [e];
        for (var i = 0; i < events.length; i++) {
          var p = this.toPacket(events[i]);
          if (!p || !this.insidePacket(p)) continue;
          var pts = this.draft.points;
          var last = pts[pts.length - 1];
          if (PC.dist(last, p) >= 0.7) pts.push(p);
        }
      },
      onUp: function () {
        if (!this.drawing) return;
        this.drawing = false;
        var s = this.draft;
        this.draft = null;
        if (!s) return;
        var closed = s.type === 'yin';
        if (s.points.length >= 2 && PC.polylineLength(s.points, closed) >= 4) {
          runtime.uid += 1;
          this.noCounter += 1;
          s.id = 'u' + runtime.uid;
          s.no = this.noCounter;
          this.strokes.push(s);
          this.scheduleAnalyze();
        } else {
          this.scheduleAnalyze();
        }
      },
      onKey: function (e) {
        var mod = e.metaKey || e.ctrlKey;
        if (!mod) return;
        var k = (e.key || '').toLowerCase();
        if (k === 'z') { e.preventDefault(); if (e.shiftKey) this.redo(); else this.undo(); }
        else if (k === 'y') { e.preventDefault(); this.redo(); }
      },

      /* ---------- 安全分析 ---------- */
      scheduleAnalyze: function () {
        var self = this;
        clearTimeout(runtime.anTimer);
        runtime.anTimer = setTimeout(function () { self.runAnalyze(); }, 90);
      },
      runAnalyze: function () {
        var list = this.strokes.slice();
        if (this.draft) list.push(this.draft);
        var r = PC.analyze(list, this.preset);
        this.flags = r.flags;
        var byId = new Map(this.strokes.map(function (s) { return [s.id, s]; }));

        var danger = r.dangerIds.filter(function (id) { return byId.has(id); }).map(function (id) {
          var s = byId.get(id);
          return {
            key: 'd-' + id, strokeId: id, no: s.no,
            typeLabel: s.type === 'yin' ? '阴刻' : '阳刻',
            parts: r.separation.majorPieces
          };
        });
        var margin = r.margin.filter(function (m) { return byId.has(m.strokeId); }).map(function (m) {
          var s = byId.get(m.strokeId);
          return { key: 'm-' + m.strokeId, strokeId: m.strokeId, no: s.no, minDist: m.minDist };
        });
        var conflict = r.conflict.filter(function (c) { return byId.has(c.a) && byId.has(c.b); }).map(function (c) {
          var a = byId.get(c.a), b = byId.get(c.b);
          var yang = a.type === 'yang' ? a : b;
          var yin = a.type === 'yin' ? a : b;
          return { key: 'c-' + c.a + '-' + c.b, aNo: yang.no, bNo: yin.no, dist: c.dist };
        });
        this.issues = { danger: danger, margin: margin, conflict: conflict };
        this.separation = r.separation;
      },

      /* ---------- 渲染循环 ---------- */
      dpr: function () { return Math.min(window.devicePixelRatio || 1, 2); },
      sizeCanvas: function (cv) {
        var dpr = this.dpr();
        var w = cv.clientWidth, h = cv.clientHeight;
        if (!w || !h) return dpr;
        var W = Math.round(w * dpr), H = Math.round(h * dpr);
        if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
        return dpr;
      },
      renderModel: function () {
        return {
          preset: this.preset,
          strokes: this.strokes,
          draft: this.draft,
          flags: this.flags,
          ui: this.ui,
          focusId: this.focusId,
          time: this.rafTime
        };
      },
      frame: function (t) {
        this.rafTime = t || 0;
        var dprF = this.sizeCanvas(this.fc);
        var dprP = this.sizeCanvas(this.pc);
        var model = this.renderModel();
        Render.paintFold(this.fctx, this.fc.clientWidth, this.fc.clientHeight, dprF, model);
        runtime.foldView = model.foldView;
        Render.paintPreview(this.pctx, this.pc.clientWidth, this.pc.clientHeight, dprP, model);
        runtime.raf = requestAnimationFrame(runtime.frame);
      },

      /* ---------- 导出 ---------- */
      exportPng: function () {
        var size = 1400;
        var c = document.createElement('canvas');
        c.width = size; c.height = size;
        var ctx = c.getContext('2d');
        Render.paintPreview(ctx, size, size, 1, {
          preset: this.preset, strokes: this.strokes, draft: null,
          flags: this.flags, ui: this.ui, focusId: null, time: performance.now()
        });
        var a = document.createElement('a');
        a.href = c.toDataURL('image/png');
        a.download = '折叠剪纸展开图-' + this.preset.id + '.png';
        document.body.appendChild(a);
        a.click();
        a.remove();
      }
    }
  }).mount('#app');
})();
