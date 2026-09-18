import { describe, it, expect, afterEach, vi } from 'vitest';
import {
  ERROR_MESSAGE_KEYS,
  repairMojibake,
  apiErrorMessage,
  responseErrorMessage,
  localizeGenerationError,
} from '../src/ErrorHandler.js';

// 仅覆盖 ErrorHandler.js 中的纯函数部分（repairMojibake / apiErrorMessage /
// localizeGenerationError / responseErrorMessage）。
// 文件后半段的 ErrorHandler 类依赖 document / window / requestAnimationFrame /
// navigator —— 属于需 jsdom 的 DOM 薄胶水层，本套 node 环境用例不覆盖。

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('repairMojibake', () => {
  it('对无乱码特征串仅做 trim', () => {
    expect(repairMojibake('  你好  ')).toBe('你好');
    expect(repairMojibake('hello')).toBe('hello');
    expect(repairMojibake('中文测试')).toBe('中文测试');
  });

  it('空值/非字符串归一为空串', () => {
    expect(repairMojibake('')).toBe('');
    expect(repairMojibake(null)).toBe('');
    expect(repairMojibake(undefined)).toBe('');
  });

  it('TextDecoder 不可用时原样返回（仅 trim）', () => {
    vi.stubGlobal('TextDecoder', undefined);
    expect(repairMojibake('  Ã©  ')).toBe('Ã©');
  });

  it('字节序列合法且能解出中文时完成修复', () => {
    // C3 A9 E4 B8 AD -> "é中"
    expect(repairMojibake('\u00c3\u00a9\u00e4\u00b8\u00ad')).toBe('é中');
  });

  it('字节序列非法时原样返回（不抛错）', () => {
    // C3 后应跟续字节，C2 非法 -> fatal 解码抛错 -> 回退原文
    expect(repairMojibake('ÃÂ')).toBe('ÃÂ');
  });

  // 【2026-09-18 修复】原实现的前置 guard /[ÃÂÐÏÍÎÓÇÊ]/ 与真实乱码字符集
  // （0xE4–0xE9 起始）完全不相交，修复逻辑从未执行。现改为「整串可映射为字节 +
  // 严格解码成功 + 结果含中日韩字符」三重校验。本用例由「缺陷哨兵」翻转为「修复验证」。
  it('修复 UTF-8 中文乱码（latin1 渲染）', () => {
    const realMojibake = Buffer.from('中文测试', 'utf8').toString('latin1');
    expect(repairMojibake(realMojibake)).toBe('中文测试');
  });

  it('修复 Windows-1252 渲染的乱码（0x80–0x9F 区间符号需反查）', () => {
    // '文' 的 UTF-8 字节 E6 96 87：0x96 在 cp1252 中是 U+2013，0x87 是 U+0087
    expect(repairMojibake('\u00e6\u2013\u0087')).toBe('文');
    // '一' 的 UTF-8 字节 E4 B8 80：0x80 在 cp1252 中是 U+20AC
    expect(repairMojibake('\u00e4\u00b8\u20ac')).toBe('一');
  });

  it('仅含 CJK 标点时按设计不修复（校验限定在 CJK 汉字区）', () => {
    // '。' 是 U+3002，落在 CJK 标点区（U+3000–303F），不在校验正则 \u3400-\u9fff 内。
    // 真实错误消息必然含基本区汉字，故此为记录性边界；若将来需支持纯标点，需同步放宽校验。
    const punctuationMojibake = '\u00e3\u20ac\u201a';
    expect(repairMojibake(punctuationMojibake)).toBe(punctuationMojibake);
  });

  it('含无法映射字符时原样返回（不误判普通文本）', () => {
    expect(repairMojibake('中文abc')).toBe('中文abc');
    expect(repairMojibake('\u{1d49c}中文')).toBe('\u{1d49c}中文');
  });
});

describe('apiErrorMessage', () => {
  it('空 payload 返回 fallback', () => {
    expect(apiErrorMessage(null)).toBe('请求失败');
    expect(apiErrorMessage(undefined)).toBe('请求失败');
    expect(apiErrorMessage(0)).toBe('请求失败');
  });

  it('字符串 payload 去空白后返回', () => {
    expect(apiErrorMessage('  出错啦  ')).toBe('出错啦');
    expect(apiErrorMessage('   ')).toBe('请求失败'); // trim 后为空 -> fallback
  });

  it('对象按 detail > error > message > msg 顺序取值', () => {
    expect(apiErrorMessage({ detail: '详情错误', error: '英文 err' })).toBe('详情错误');
    expect(apiErrorMessage({ error: '只有 error' })).toBe('只有 error');
    expect(apiErrorMessage({ message: '来自 message', msg: '来自 msg' })).toBe('来自 message');
    expect(apiErrorMessage({ msg: '来自 msg' })).toBe('来自 msg');
  });

  it('对象消息均为非中文时仍返回首个可读信息', () => {
    expect(apiErrorMessage({ error: 'boom' })).toBe('boom');
  });

  it('数组优先取首个中文项，否则拼接', () => {
    expect(apiErrorMessage(['first', '中文二'])).toBe('中文二');
    expect(apiErrorMessage(['a', 'b'])).toBe('a；b');
    expect(apiErrorMessage([])).toBe('请求失败');
  });

  it('嵌套结构递归抽取', () => {
    expect(apiErrorMessage({ detail: ['a', '中文'] })).toBe('中文');
  });

  it('无任何可读键时回退为 JSON 字符串', () => {
    expect(apiErrorMessage({})).toBe('{}');
    expect(apiErrorMessage({ code: 500 })).toBe('{"code":500}');
  });

  it('ERROR_MESSAGE_KEYS 契约顺序未被改动', () => {
    expect(ERROR_MESSAGE_KEYS).toEqual(['detail', 'error', 'message', 'msg']);
  });
});

describe('responseErrorMessage', () => {
  it('优先解析 JSON 体', async () => {
    const response = {
      clone: () => ({ json: async () => ({ detail: 'JSON 错误' }) }),
      text: async () => 'raw',
    };
    await expect(responseErrorMessage(response)).resolves.toBe('JSON 错误');
  });

  it('JSON 解析失败时回退到 text()', async () => {
    const response = {
      clone: () => ({ json: async () => { throw new Error('bad json'); } }),
      text: async () => '纯文本错误',
    };
    await expect(responseErrorMessage(response)).resolves.toBe('纯文本错误');
  });

  it('全部失败时返回 fallback', async () => {
    const response = {
      clone: () => ({ json: async () => { throw new Error('bad json'); } }),
      text: async () => { throw new Error('bad text'); },
    };
    await expect(responseErrorMessage(response, '兜底')).resolves.toBe('兜底');
  });
});

describe('localizeGenerationError', () => {
  it('按关键字映射到中文并附带原始信息', () => {
    expect(localizeGenerationError('insufficient balance')).toBe('余额或额度不足\n原始信息：insufficient balance');
    expect(localizeGenerationError('Rate Limit exceeded')).toBe('请求过于频繁，请稍后重试\n原始信息：Rate Limit exceeded');
    expect(localizeGenerationError('timeout')).toBe('请求超时，请稍后重试\n原始信息：timeout');
    expect(localizeGenerationError('Content policy violation')).toBe('内容未通过安全审核\n原始信息：Content policy violation');
    expect(localizeGenerationError('model not found')).toBe('模型不存在或无权访问\n原始信息：model not found');
    expect(localizeGenerationError('model_not_found')).toBe('模型不存在或无权访问\n原始信息：model_not_found');
    expect(localizeGenerationError('unauthorized')).toBe('API Key 无效或已过期\n原始信息：unauthorized');
  });

  it('匹配大小写不敏感', () => {
    expect(localizeGenerationError('RATE LIMIT')).toContain('请求过于频繁，请稍后重试');
  });

  it('无法匹配时原样返回', () => {
    expect(localizeGenerationError('unknown weird error')).toBe('unknown weird error');
  });

  it('空信息回退到默认文案', () => {
    expect(localizeGenerationError('')).toBe('上游生图接口错误，请重试');
    expect(localizeGenerationError(null)).toBe('上游生图接口错误，请重试');
  });

  it('原始信息已包含本地化文案时不重复附加', () => {
    expect(localizeGenerationError('余额或额度不足')).toBe('余额或额度不足');
  });
});
