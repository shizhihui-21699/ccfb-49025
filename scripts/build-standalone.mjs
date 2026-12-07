/* 把 index.html 的 CSS/JS 全部内联，生成零依赖单文件，便于分享或作为 Artifact 发布。
 * 运行：node scripts/build-standalone.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8');
// 防止 JS 中的 </script> 提前闭合内联脚本
const safeJs = s => s.replace(/<\/script>/g, '<\\/script>');

let html = read('index.html');
const css = read('styles.css');
const vue = read('vendor/vue.global.prod.js');
const geo = read('src/geometry.js');
const render = read('src/render.js');
const app = read('src/app.js');

html = html.replace('<link rel="stylesheet" href="styles.css" />', `<style>\n${css}\n</style>`);
html = html.replace('<script src="vendor/vue.global.prod.js"></script>', `<script>\n${safeJs(vue)}\n</script>`);
html = html.replace('<script src="src/geometry.js"></script>', `<script>\n${safeJs(geo)}\n</script>`);
html = html.replace('<script src="src/render.js"></script>', `<script>\n${safeJs(render)}\n</script>`);
html = html.replace('<script src="src/app.js"></script>', `<script>\n${safeJs(app)}\n</script>`);

if (/src=|href="styles/.test(html)) {
  console.error('仍有未内联的外部引用，构建中止');
  process.exit(1);
}

const outDir = path.join(ROOT, 'artifact');
fs.mkdirSync(outDir, { recursive: true });
const out = path.join(outDir, 'paper-cut-standalone.html');
fs.writeFileSync(out, html);
console.log('已生成 ' + out + '（' + (Buffer.byteLength(html) / 1024).toFixed(1) + ' KB）');
