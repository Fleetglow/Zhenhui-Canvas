// `NodeManager.annotationSource` 的**真执行**行为门禁（R-35 前置打样）。
//
// 为什么要单独开这一个脚本：本项目前端 32 个 check-*.mjs 里 891 处断言中，
// 只有 `check-annotation-editor.mjs` 一处真正把源码求值执行了（其余全是
// `assert.match(source, /…/)` —— 只证明"源码里有这个字符串"，不证明行为）。
// 而 R-35 要搬的 `annotationSource`（NodeManager.js:515-534）此前覆盖率是 0：
// 没有测试、没有契约断言，连"源码里有没有它"都没人问过。
//
// 所以这个脚本的意义不止于覆盖这一个函数，而是**验证一条路走得通**：
// 不引入 jsdom，也能对 NodeManager 的 DOM 无关方法做真执行断言。
// 做法沿用 check-annotation-editor.mjs:21-28 —— 用 `vm.runInThisContext`
// 把方法体从源码里切出来求值，再喂真实输入、断言真实返回值。
//
// 与 check-annotation-editor.mjs 的两点不同（也是这次要验证的增量）：
//   1) 被抽的方法**依赖 `this`**（`this.ensureGenerationData`）与**模块级自由变量**
//      （`isGenerationNode`）。解法是把它包进一个带形参的工厂函数里求值，
//      自由变量走形参注入；依赖的 `ensureGenerationData` 也**一起抽出来真执行**，
//      而不是在测试里照抄一份实现（抄一份就等于把实现细节固化成期望值）。
//   2) 注入的都是**真实常量**（`constants.js` 的 `isGenerationNode` /
//      `GENERATION_DEFAULTS`），不是测试自己编的等价物。
//
// 若 R-35 把 `annotationSource` 搬进 `ImageAnnotationEditor.js`，本脚本会自动跟随
// （见下面的 CANDIDATE_SOURCES）—— 这是刻意的：保护网应该在搬迁**期间**继续生效，
// 而不是搬迁那一刻就失忆。

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import vm from 'node:vm';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// 常量与判定函数一律用产品代码的真身：NodeManager.js 也是从同一个模块 import 的，
// 抽出来的方法体里引用的就是这两个名字。
import { GENERATION_DEFAULTS, IMAGE_GENERATION_TYPE, isGenerationNode } from '../src/constants.js';

const here = dirname(fileURLToPath(import.meta.url));
const srcDir = join(here, '..', 'src');

// R-35 搬迁后 `annotationSource` 会落到 ImageAnnotationEditor.js；两个位置都找一遍，
// 让这张网在搬迁期间不失效。顺序固定：先在 NodeManager.js 找。
const CANDIDATE_SOURCES = ['NodeManager.js', 'ImageAnnotationEditor.js'];

const SIGNATURE = 'annotationSource(node)';

function locateAnnotationSource() {
  const hits = CANDIDATE_SOURCES.filter((name) => {
    const path = join(srcDir, name);
    // [F-01] 候选文件在 R-35 搬迁后可能被改名或删除。此时直接 readFileSync 会抛
    // ENOENT 崩溃，错误信息是一堆栈；而这里的本意是给出「命中几处」的清晰断言。
    // 文件不存在即视为未命中，交给下面的 assert 统一报。
    if (!existsSync(path)) return false;
    const text = readFileSync(path, 'utf8');
    return text.includes(`  ${SIGNATURE} {`);
  });
  assert.equal(
    hits.length,
    1,
    `应在且仅在一份文件里找到 \`${SIGNATURE}\`，实际命中 ${hits.length} 处：${hits.join(', ') || '（无）'}`,
  );
  return hits[0];
}

const annotationSourceFile = locateAnnotationSource();
const annotationSourceText = readFileSync(join(srcDir, annotationSourceFile), 'utf8');
const nodeManagerText = readFileSync(join(srcDir, 'NodeManager.js'), 'utf8');

// 取出一个方法体（保留 2 空格缩进的原样文本）。
// 仓库源码是 CRLF，两种换行都要认，否则切片会静默取到空串 —— 见
// check-annotation-editor.mjs:20 的同一条坑。
function extractMethod(source, signature, fileLabel) {
  const start = source.indexOf(`  ${signature} {`);
  assert.ok(start >= 0, `在 ${fileLabel} 里未找到 \`${signature}\``);
  const ends = [source.indexOf('\n  }\n', start), source.indexOf('\n  }\r\n', start)].filter((index) => index > start);
  assert.ok(ends.length, `在 ${fileLabel} 里未找到 \`${signature}\` 的结束位置`);
  return source.slice(start, Math.min(...ends) + 5).trim();
}

// 把抽出来的方法体包进「形参即自由变量」的工厂里求值。
//
// 为什么用 `runInThisContext`（同 realm）而不是 `vm.runInNewContext`：跨 context
// 求值出来的对象原型不同，`assert.deepEqual` 会因原型不等而误报 ——
// check-annotation-editor.mjs:18-19 已经踩过一次。
function evaluateMethods(source, signatures, freeVariables, fileLabel) {
  const names = Object.keys(freeVariables);
  const body = signatures.map((signature) => extractMethod(source, signature, fileLabel)).join('\n');
  const factory = vm.runInThisContext(`(function (${names.join(', ')}) { return { ${body} }; })`);
  return factory(...names.map((name) => freeVariables[name]));
}

const methods = evaluateMethods(
  annotationSourceText,
  [SIGNATURE],
  { isGenerationNode },
  annotationSourceFile,
);

// `ensureGenerationData` 是 annotationSource 唯一的 `this` 依赖，也抽真身执行：
// 它只用到 `GENERATION_DEFAULTS`（NodeManager.js:2212-2218），无 DOM、无其它依赖。
const dataMethods = evaluateMethods(
  nodeManagerText,
  ['ensureGenerationData(node)'],
  { GENERATION_DEFAULTS },
  'NodeManager.js',
);

// 组装一个最小可用的 `this`：够跑 annotationSource 就行，不伪装完整 NodeManager。
const nodeManagerLike = {
  ensureGenerationData: dataMethods.ensureGenerationData,
};
const annotationSource = (node) => methods.annotationSource.call(nodeManagerLike, node);

// ---------------------------------------------------------------------------
// 用例
// ---------------------------------------------------------------------------

// 失败时报出具体场景名，而不是一堆无从定位的 deepEqual 差异。
let executed = 0;
function scenario(name, fn) {
  executed += 1;
  try {
    fn();
  } catch (error) {
    error.message = `[annotationSource / ${annotationSourceFile}] 场景「${name}」断言失败：${error.message}`;
    throw error;
  }
}

const result = (status, url, extra = {}) => ({ status, url, ...extra });

function generationNode(data) {
  return { id: 1, type: IMAGE_GENERATION_TYPE, x: 0, y: 0, w: 300, h: 200, data };
}

// ---- 场景 1：多结果且 selectedResultIndex 合法 → 返回该 index -------------------
scenario('多结果 + selectedResultIndex 合法 → 取该 index', () => {
  const node = generationNode({
    selectedResultIndex: 2,
    results: [
      result('success', '/api/assets/output/a.png'),
      result('error', ''),
      result('success', '/api/assets/output/c.png'),
    ],
  });

  assert.deepEqual(
    annotationSource(node),
    {
      kind: 'result',
      resultIndex: 2,
      successCount: 2,
      result: node.data.results[2],
      url: '/api/assets/output/c.png',
    },
    'selectedResultIndex 指向成功结果时必须原样采用，且 successCount 只数「成功且有 url」的项',
  );
});

// ---- 场景 2：selectedResultIndex 非法 / 指向失败结果 → 回退 successIndexes[0] ----
scenario('selectedResultIndex 指向失败结果 → 回退到第一个成功项', () => {
  const node = generationNode({
    selectedResultIndex: 1,
    results: [
      result('success', '/api/assets/output/a.png'),
      result('error', '/api/assets/output/b.png'), // status 不是 success
      result('success', '/api/assets/output/c.png'),
    ],
  });

  const source = annotationSource(node);
  assert.equal(source.kind, 'result');
  assert.equal(source.resultIndex, 0, 'selectedResultIndex 不在成功集合里时应回退到 successIndexes[0]');
  assert.equal(source.url, '/api/assets/output/a.png');
  assert.equal(source.successCount, 2);
});

scenario('selectedResultIndex 指向「success 但没有 url」的结果 → 同样回退', () => {
  // 真实数据形态：status 已置 success 但 url 为空（生成中被取消/落盘失败）。
  // 「成功」的判定是 status 与 url **同时**成立，缺一不算。
  const node = generationNode({
    selectedResultIndex: 0,
    results: [
      result('success', ''),
      result('success', '/api/assets/output/b.png'),
    ],
  });

  const source = annotationSource(node);
  assert.equal(source.resultIndex, 1, '无 url 的结果不算成功项，selectedResultIndex=0 应被回退到 1');
  assert.equal(source.successCount, 1, 'successCount 不得把无 url 的 success 算进去');
});

scenario('selectedResultIndex 非整数 / 缺失 → 回退到第一个成功项', () => {
  for (const selectedResultIndex of [undefined, null, 1.5, '1']) {
    const node = generationNode({
      selectedResultIndex,
      results: [
        result('success', '/api/assets/output/a.png'),
        result('success', '/api/assets/output/b.png'),
      ],
    });
    const source = annotationSource(node);
    assert.equal(
      source.resultIndex,
      0,
      `selectedResultIndex=${String(selectedResultIndex)} 不是整数索引时必须回退到 0（Number.isInteger 守卫）`,
    );
    assert.equal(source.successCount, 2);
  }
});

// ---- 场景 3：无成功结果但有 data.image → { kind: 'upload', successCount: 0 } ----
scenario('无成功结果但有 data.image → upload 源', () => {
  const node = generationNode({
    image: '/api/assets/input/uploaded.png',
    results: [result('error', '')],
  });

  assert.deepEqual(
    annotationSource(node),
    { kind: 'upload', successCount: 0, url: '/api/assets/input/uploaded.png' },
    '没有可标注的生成结果时应回退到节点自身上传的图',
  );
});

scenario('results 为空数组时同样走 upload 兜底（selectedIndex 是 undefined）', () => {
  // 这里锁的是源码里那个 `selectedIndex != null` 的**宽松比较**：
  // 空数组时 successIndexes[0] 是 undefined，`undefined != null` 为 false，
  // 于是正确落到 upload 分支。若被"顺手改成" `!== null`，这里会返回
  // { kind: 'result', resultIndex: undefined } 这种畸形对象，而 TS/ESLint 都不会报错。
  const node = generationNode({
    image: '/api/assets/input/uploaded.png',
    results: [],
  });

  const source = annotationSource(node);
  assert.equal(source.kind, 'upload', 'results 为空时必须走 upload 兜底，不能返回 resultIndex 为 undefined 的畸形对象');
  assert.equal(source.successCount, 0);
});

// ---- 场景 4：都没有 → null；非生成节点 → null ----------------------------------
scenario('既无成功结果也无 image → null', () => {
  const node = generationNode({ results: [result('error', '')] });
  assert.equal(annotationSource(node), null, '没有任何可标注来源时必须返回 null，调用方靠它判断是否打开编辑器');
});

scenario('非生成节点 → null，且不得顺手改写节点数据', () => {
  // `isGenerationNode` 守卫必须早于 `ensureGenerationData`：后者会往 data 里
  // 灌 GENERATION_DEFAULTS。对文本节点做这种"顺手补全"会污染其它类型的节点。
  const node = { id: 2, type: 'text', data: { text: 'hello' } };

  assert.equal(annotationSource(node), null, '非生成节点一律返回 null');
  assert.deepEqual(node.data, { text: 'hello' }, '非生成节点的 data 不应被 ensureGenerationData 改写');
});

scenario('生成节点但 data 缺失 → 不抛错，返回 null', () => {
  // `ensureGenerationData` 里的 `node.data ||= {}` 兜住了这一档；
  // 存量项目里 data 为 null 的节点确实存在（后端 ProjectSchemaTolerance 也容了）。
  const node = generationNode(null);
  assert.equal(annotationSource(node), null);
  assert.deepEqual(node.data.results, [], 'ensureGenerationData 应把缺失的 results 归一为空数组');
});

scenario('results 是非数组脏数据 → 归一为空数组，不抛错', () => {
  const node = generationNode({ results: 'not-an-array' });
  assert.equal(annotationSource(node), null);
  assert.deepEqual(node.data.results, [], '非数组的 results 必须被归一，否则 .map 会抛 TypeError');
});

// [4.1] 防空转守卫：场景被误删、或方法抽取静默失败时，executed 会变小，
// 而脚本照样往下走到 console.log —— 「通过」就成了假绿灯。这里显式设下限。
assert.ok(
  executed >= 10,
  `场景数过少（${executed} < 10）：疑似场景被误删或方法抽取失效，不要让它静默变绿`,
);

console.log(`annotationSource 真执行检查通过（${annotationSourceFile}，${executed} 个场景）`);
