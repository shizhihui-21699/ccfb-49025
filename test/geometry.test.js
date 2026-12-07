/* 几何引擎无头验证：node test/geometry.test.js
 * 覆盖：折法变换层数与范围、团花等角均分、安全样例零告警、风险样例三类告警齐全。
 */
const assert = require('assert');
const PC = require('../src/geometry.js');

let passed = 0;
function check(name, fn) {
  try { fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { console.error('  ✗ ' + name); console.error('    ' + e.message); process.exitCode = 1; }
}

const presets = [];
[1, 2, 3].forEach(k => presets.push(PC.getPreset({ family: 'half', k })));
[4, 6, 8, 10, 12].forEach(N => presets.push(PC.getPreset({ family: 'round', N })));

console.log('— 折法结构 —');
for (const p of presets) {
  check(`${p.id}: 展开副本数 = 层数 ${p.layers}`, () => {
    const probe = { x: p.family === 'round' ? 12.3 : (p.k === 3 ? 77 : 40), y: p.family === 'round' ? 58 : -33 };
    const copies = p.expand(probe);
    assert.strictEqual(copies.length, p.layers);
  });
  check(`${p.id}: 所有展开点在纸面 [-100,100] 内（样例坐标）`, () => {
    const ex = PC.buildSafeExample(p);
    for (const s of ex) for (const pt of s.points) {
      for (const c of p.expand(pt)) {
        assert.ok(c.x >= -100.01 && c.x <= 100.01 && c.y >= -100.01 && c.y <= 100.01,
          `${p.id} 越界点 ${JSON.stringify(c)} (源 ${JSON.stringify(pt)})`);
      }
    }
  });
}

check('团花夹角严格 = 360/N（无浮点误差）', () => {
  for (const N of [4, 6, 8, 10, 12]) {
    const p = PC.roundPreset(N);
    assert.ok(Math.abs(p.theta - 2 * Math.PI / N) < 1e-12);
    assert.ok(Math.abs(p.angleDeg - 360 / N) < 0.011, `N=${N} angle=${p.angleDeg}`);
    // 相邻折射线夹角
    for (let j = 0; j < N; j++) {
      const e1 = p.creaseLines[j], e2 = p.creaseLines[(j + 1) % N];
      const a1 = Math.atan2(e1.b.y, e1.b.x), a2 = Math.atan2(e2.b.y, e2.b.x);
      let d = Math.abs(a2 - a1);
      if (d > Math.PI) d = 2 * Math.PI - d;
      assert.ok(Math.abs(d - p.theta) < 1e-9, `N=${N} ray ${j} gap ${d}`);
    }
  }
});

check('团花风险环：单笔副本拼成闭合 N 边形且把纸分成两大片', () => {
  const p = PC.roundPreset(8);
  const risk = PC.buildRiskExample(p);
  const r = PC.analyze(risk, p);
  assert.ok(r.dangerIds.includes('risk-cut'), 'risk-cut 应被判为剪断，实际: ' + r.dangerIds);
  assert.ok(r.separation.majorPieces >= 2, '应至少 2 个大片，实际 ' + r.separation.majorPieces);
});

console.log('— 安全样例必须全部通过三项检查 —');
for (const p of presets) {
  check(`${p.id} 安全样例：无剪断/留边/冲突告警`, () => {
    const ex = PC.buildSafeExample(p);
    const r = PC.analyze(ex, p);
    assert.deepStrictEqual(r.dangerIds, [], `误报剪断: ${r.dangerIds}`);
    assert.deepStrictEqual(r.margin, [], `误报留边: ${JSON.stringify(r.margin)}`);
    assert.deepStrictEqual(r.conflict, [], `误报混用: ${JSON.stringify(r.conflict)}`);
  });
}

console.log('— 风险样例必须触发三类告警 —');
for (const p of presets) {
  check(`${p.id} 风险样例：剪断标红 + 留边不足 + 阴阳混用`, () => {
    const risk = PC.buildRiskExample(p);
    const r = PC.analyze(risk, p);
    assert.ok(r.dangerIds.includes('risk-cut'), `缺少剪断判定，danger=${r.dangerIds}`);
    assert.ok(r.margin.some(m => m.strokeId === 'risk-cut' || m.strokeId === 'risk-margin'),
      `缺少留边告警: ${JSON.stringify(r.margin)}`);
    assert.ok(r.margin.some(m => m.strokeId === 'risk-margin' && m.minDist < 8),
      `risk-margin 应 <8mm，实际 ${JSON.stringify(r.margin)}`);
    assert.ok(r.conflict.some(c => c.a === 'risk-cross' || c.b === 'risk-cross'),
      `缺少阴阳冲突: ${JSON.stringify(r.conflict)}`);
    assert.ok(r.separation.majorPieces >= 2, `majorPieces=${r.separation.majorPieces}`);
  });
}

console.log('— 专项几何 —');
check('线段距离：相交为 0；平行线段距离正确', () => {
  assert.strictEqual(PC.segSegDistance(P(0, 0), P(10, 0), P(5, -5), P(5, 5)), 0);
  assert.ok(Math.abs(PC.segSegDistance(P(0, 0), P(10, 0), P(0, 3), P(10, 3)) - 3) < 1e-9);
});
check('留边阈值常量为 8mm', () => assert.strictEqual(PC.constants.SAFE_MARGIN, 8));
check('H1 横贯一刀展开为整纸水平线并分离上下两半', () => {
  const p = PC.halfPreset(1);
  const s = { id: 'cut', type: 'yang', points: [P(0, -60), P(100, -60)] };
  const r = PC.analyze([s], p);
  assert.ok(r.dangerIds.includes('cut'), JSON.stringify(r.dangerIds));
  assert.strictEqual(r.separation.majorPieces, 2);
});
check('闭合阴刻圆孔只形成孔洞、不切断整张纸', () => {
  const p = PC.roundPreset(8);
  const s = { id: 'hole', type: 'yin', points: PC.circlePts(0, 70, 8) };
  const r = PC.analyze([s], p);
  assert.deepStrictEqual(r.dangerIds, []);
  assert.deepStrictEqual(r.margin, []);
});
check('不同位置的两笔阳刻不判冲突', () => {
  const p = PC.roundPreset(8);
  const a = { id: 'a', type: 'yang', points: [P(-30, 20), P(-20, 20)] };
  const b = { id: 'b', type: 'yang', points: [P(30, 80), P(40, 80)] };
  const r = PC.analyze([a, b], p);
  assert.deepStrictEqual(r.conflict, []);
});

function P(x, y) { return { x, y }; }

console.log(`\n通过 ${passed} 项断言${process.exitCode ? '，但存在失败' : '，全部成功'}`);
