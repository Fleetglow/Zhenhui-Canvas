# Figma 变量使用规则

`tokens/figma` 是 Figma Variables 的项目内源文件目录。这里保存 Figma 直接导出的 `.tokens.json`，不要手工改这些 JSON。

## 目录

```text
tokens/
  figma/
    Color scheme/
      Light.tokens.json
      Dark.tokens.json
    Theme/
      Theme A.tokens.json
    Radius/
      Mode 1.tokens.json
    Scaling/
      Mode 1.tokens.json
```

## 生成

修改或重新导出 Figma 变量后运行：

```bash
rtk powershell -NoProfile -Command "cd 'D:\AI\ZhenHui Canvas\mace-canvas\frontend'; npm run tokens"
```

生成物：

```text
src/design-tokens.css
src/design-tokens-dark.css
src/design-tokens-radius.css
src/design-tokens.js
```

这些生成物不要手工编辑。

## 命名规则

代码里的 CSS 变量名必须能直接对应 Figma 变量路径：

```text
Figma: Colors/Neutral/Neutral/12
CSS:   --Colors-Neutral-Neutral-12

Figma: Colors/Neutral/Neutral Alpha/8
CSS:   --Colors-Neutral-Neutral-Alpha-8

Figma: Text/Main
CSS:   --Text-Main
```

规则：

- `/` 转成 `-`
- 空格转成 `-`
- 保留 Figma 中的大小写和词语顺序

## 代码约定

使用变量时直接写 Figma 可读变量名：

```css
color: var(--Colors-Neutral-Neutral-12);
background: var(--Colors-Neutral-Neutral-Alpha-3);
font-size: calc(var(--Typography-Font-size-14) * 1px);
```

不要再使用旧的小写变量名，例如：

```css
var(--colors-neutral-neutral-12)
var(--text-main)
var(--spacing-8)
```

`--panel-shadow`、`--font` 这类项目辅助变量不是 Figma token，可以保留。

