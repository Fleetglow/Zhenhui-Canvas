function greatestCommonDivisor(a, b) {
  while (b) [a, b] = [b, a % b];
  return a;
}

export function normalizeRatio(width, height) {
  width = Math.max(1, Math.round(Number(width) || 1));
  height = Math.max(1, Math.round(Number(height) || 1));
  const divisor = greatestCommonDivisor(width, height);
  width /= divisor;
  height /= divisor;
  if (Math.max(width, height) <= 21) return { width, height };

  const target = width / height;
  let best = { width: 1, height: 1, distance: Infinity };
  for (let candidateWidth = 1; candidateWidth <= 21; candidateWidth += 1) {
    for (let candidateHeight = 1; candidateHeight <= 21; candidateHeight += 1) {
      const distance = Math.abs(candidateWidth / candidateHeight - target) / target;
      if (distance < best.distance) best = { width: candidateWidth, height: candidateHeight, distance };
    }
  }
  return { width: best.width, height: best.height };
}

function chineseNumber(value) {
  const digits = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  if (value === '十') return 10;
  if (value.startsWith('十')) return 10 + (digits[value[1]] || 0);
  if (value.endsWith('十')) return (digits[value[0]] || 0) * 10;
  return digits[value] || Number(value);
}

function normalizeImageReferences(prompt) {
  return String(prompt)
    .replace(/第\s*([一二三四五六七八九十]+)\s*张(?:参考)?图(?:片)?/g, (_, value) => `图${chineseNumber(value)}`)
    .replace(/(?:参考)?图(?:片)?\s*([一二三四五六七八九十]+)/g, (_, value) => `图${chineseNumber(value)}`);
}

function lastExplicitRatio(prompt) {
  const text = String(prompt);
  const candidates = [...text.matchAll(/(\d{1,4})\s*[:：x×]\s*(\d{1,4})/gi)]
    .map((match) => ({ index: match.index, ratio: normalizeRatio(match[1], match[2]) }));
  for (const match of text.matchAll(/方形|正方形/g)) candidates.push({ index: match.index, ratio: { width: 1, height: 1 } });
  return candidates.sort((a, b) => a.index - b.index).at(-1)?.ratio || null;
}

function referencedImageIndex(prompt) {
  prompt = normalizeImageReferences(prompt);
  const image = '(?:参考)?图(?:片)?\\s*(\\d+)';
  const ratio = '(?:比例|宽高比|尺寸比例)';
  const ratioMatches = [
    ...String(prompt).matchAll(new RegExp(`${image}[^，。；;\\n]{0,12}${ratio}`, 'g')),
    ...String(prompt).matchAll(new RegExp(`${ratio}[^，。；;\\n]{0,12}${image}`, 'g')),
  ];
  if (ratioMatches.length) return Number(ratioMatches.sort((a, b) => a.index - b.index).at(-1)[1]);

  const basis = '(?:为(?:内容与)?(?:构图|画面|比例|宽高比)?基准|为准|作为基准|保持其?(?:构图|比例|宽高比))';
  const basisMatches = [
    ...String(prompt).matchAll(new RegExp(`${image}[^，。；;\\n]{0,16}${basis}`, 'g')),
    ...String(prompt).matchAll(new RegExp(`(?:以|按|按照|基于|保持)${image}[^，。；;\\n]{0,8}(?:构图|画面|比例|宽高比|为准|为基准)`, 'g')),
  ];
  if (basisMatches.length) return Number(basisMatches.sort((a, b) => a.index - b.index).at(-1)[1]);

  const edit = '(?:修改|编辑|重绘|扩图|修复|替换|调整|处理|重做)';
  const editMatches = [
    ...String(prompt).matchAll(new RegExp(`${edit}[^，。；;\\n]{0,8}${image}`, 'g')),
    ...String(prompt).matchAll(new RegExp(`${image}[^，。；;\\n]{0,8}${edit}`, 'g')),
  ];
  return editMatches.length ? Number(editMatches.sort((a, b) => a.index - b.index).at(-1)[1]) : null;
}

export function alignGenerationDimension(value) {
  return Math.max(16, Math.round((Number(value) || 16) / 16) * 16);
}

export function calculateGenerationDimensions(widthRatio, heightRatio, longSide, pixelLimit, alignTo16) {
  const ratio = normalizeRatio(widthRatio, heightRatio);
  const maxScale = Math.min(
    longSide / Math.max(ratio.width, ratio.height),
    Math.sqrt(pixelLimit / (ratio.width * ratio.height)),
  );
  const widthStep = 16 / greatestCommonDivisor(ratio.width, 16);
  const heightStep = 16 / greatestCommonDivisor(ratio.height, 16);
  const step = alignTo16 ? widthStep * heightStep / greatestCommonDivisor(widthStep, heightStep) : 1;
  const scale = Math.max(step, Math.floor(maxScale / step) * step);
  return { width: ratio.width * scale, height: ratio.height * scale };
}

export function resolveAutomaticRatio(prompt, images = []) {
  const explicitRatio = lastExplicitRatio(prompt);
  if (explicitRatio) return explicitRatio;

  const validImages = images.filter((image) => image.width > 0 && image.height > 0);
  const requestedIndex = referencedImageIndex(prompt);
  const image = validImages.find((item) => item.index === requestedIndex) || validImages[0];
  return image ? normalizeRatio(image.width, image.height) : null;
}
