// 主题引导：在首屏绘制前同步写好 data-theme，避免深色模式闪白。
//
// 三条约束互相咬合，改动前请一起想清楚：
// 1. 必须是**经典脚本**（HTML 里不加 type="module"）：module 一律 defer 到 HTML 解析完
//    才执行，那样闪烁又回来了。同理这里不能用 import —— 键名的唯一真相源是
//    src/storageKeys.js，但 import 会把它变成 module，只能在此同步一份字符串。
// 2. 必须**外置**：它是 HTML 内联脚本时，在 CSP script-src 不含 'unsafe-inline' 的前提下
//    每次加载都产生一条违例上报，属于永久噪音。
// 3. 必须放 public/：Vite 只打包 type="module" 的 script src，经典脚本会原样输出
//    `<script src="/src/theme-bootstrap.js">`，dev 能跑、dist 直接 404。public/ 下的文件
//    原样拷进产物根目录，dev 与 build 走同一条路径。
(function () {
  var t = localStorage.getItem('zhenhui-canvas-theme');
  if (t === null) t = localStorage.getItem('mace-canvas-theme');
  if (t === 'dark') document.documentElement.dataset.theme = 'dark';
})();
