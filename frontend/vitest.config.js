// vitest.config.js —— 单独配置（不并入 vite.config.js）。
//
// 理由：
//   1) vitest.config.js 优先级高于 vite.config.js，二者互不影响：vite build/dev
//      仍读 vite.config.js，vitest 只读本文件。
//   2) 这三个被测模块均为纯逻辑（零 import / 零 DOM），无需任何 Vite 插件/别名，
//      单独配置比在 vite.config.js 里塞 test 字段更清晰、职责单一。
//   3) environment 使用默认的 node —— 不引入 jsdom（详见交付说明）。
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.js'],
  },
});
