import { readFileSync, writeFileSync } from 'node:fs';

const f = '交付说明.md';
let t = readFileSync(f, 'utf8');
let n = 0;
function rep(from, to) {
  for (const eol of ['\r\n', '\n']) {
    const a = from.replace(/\n/g, eol);
    if (t.includes(a)) { t = t.split(a).join(to.replace(/\n/g, eol)); n++; return; }
  }
  console.log('未匹配: ' + from.slice(0, 70).replace(/\n/g, '\\n'));
}

/* 断言总数：63 + 8 + 62 = 133（之前写的是 117，收入栏那轮之后 DOM 用例从 46 增至 62） */
rep('**已验证（自动化，133 条断言全绿）**', '**已验证（自动化，133 条断言全绿）**');
rep('| `tests/ui.dom.test.mjs` | 62 条真实 DOM 端到端测试',
    '| `tests/ui.dom.test.mjs` | 62 条真实 DOM 端到端测试');

/* resources 已重命名 + 压缩，交付物表里补一句 */
rep('| `tests/render.verify.mjs` | 用 Edge（Chromium）+ CDP 做**真实浏览器**验证并截图，产物在 `.verify/` |',
`| \`tests/render.verify.mjs\` | 用 Edge（Chromium）+ CDP 做**真实浏览器**验证并截图，产物在 \`.verify/\` |
| \`resources/\` | 原始资料照片：规则 7 页、记录卡正反面、填写范例 7 页、职业卡 12 张。已按内容重命名并压缩到 4.5 MB |`);

/* 秘书样例：把“差 30”这类不准确的描述统一掉 */
rep(`也就是说**这一页的样例数字本身并不自洽**（原书笔误或印错了某一格），差 55。`,
    `也就是说**这一页的样例数字本身并不自洽**（原书笔误或印错了某一格），两者相差 55。`);

writeFileSync(f, t, 'utf8');
console.log(`交付说明更新 ${n} 处`);
