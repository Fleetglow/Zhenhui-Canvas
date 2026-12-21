const { spawnSync } = require('node:child_process');
const path = require('node:path');

const python = process.env.ZHENHUI_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
const result = spawnSync(python, [path.join(__dirname, 'package-backend.py'), process.arch], { stdio: 'inherit' });
if (result.error) console.error(`无法运行 Python（${python}）。可用 ZHENHUI_PYTHON 指定解释器。`, result.error.message);
process.exitCode = result.status ?? 1;
