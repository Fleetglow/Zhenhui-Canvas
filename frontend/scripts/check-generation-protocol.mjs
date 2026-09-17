import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(here, '..', '..', 'backend', 'main.py'), 'utf8');
const errorSource = readFileSync(join(here, '..', '..', 'backend', 'utils', 'error_handlers.py'), 'utf8');
const schemaSource = readFileSync(join(here, '..', '..', 'backend', 'models', 'schemas.py'), 'utf8');
const controllerSource = readFileSync(join(here, '..', 'src', 'GenerationController.js'), 'utf8');
const frontendSource = readFileSync(join(here, '..', 'src', 'NodeManager.js'), 'utf8');
const eventSource = readFileSync(join(here, '..', 'src', 'NodeEventHandler.js'), 'utf8');
const errorHandlerSource = readFileSync(join(here, '..', 'src', 'ErrorHandler.js'), 'utf8');
const agentSource = readFileSync(join(here, '..', 'src', 'AgentPanel.js'), 'utf8');
const connectionSource = readFileSync(join(here, '..', 'src', 'ConnectionManager.js'), 'utf8');

assert.match(errorSource, /def upstream_error_message\(payload, fallback="上游服务未返回具体错误", _depth=0\)[\s\S]*?detail[\s\S]*?error[\s\S]*?message/);
assert.match(errorSource, /def raise_for_upstream\(response, label\)[\s\S]*?response\.json\(\)[\s\S]*?response\.text[\s\S]*?HTTPException\(status_code=502[\s\S]*?reason/);
assert.match(source, /request_openai_image[\s\S]*?raise_for_upstream\(response, "OpenAI 图片生成失败"\)/);
assert.match(source, /submit_apimart_task[\s\S]*?raise_for_upstream\(response, "图片生成任务提交失败"\)/);

const runGeneration = controllerSource.match(/  async runGeneration\(id\) \{[\s\S]*?\n  \}/)?.[0] ?? '';
const runTextGeneration = frontendSource.match(/  async runTextGeneration\(id\) \{[\s\S]*?\n  \}/)?.[0] ?? '';
const resolveAutomaticRatio = frontendSource.match(/  async resolveAutomaticGenerationRatio\(node\) \{[\s\S]*?\n  \}/)?.[0] ?? '';
const restoreNodes = frontendSource.match(/  restoreNodes\(savedNodes = \[\]\) \{[\s\S]*?\n  \}/)?.[0] ?? '';
const getGenerationInputs = frontendSource.match(/  getGenerationInputs\(node\) \{[\s\S]*?\n  \}/)?.[0] ?? '';

// [R8-stale] 原断言"apiErrorMessage 内联硬编码 ['detail','error','message','msg']"已过期：
// 键序已抽成 ErrorHandler.js 顶部导出的单源常量 ERROR_MESSAGE_KEYS（ErrorHandler.js:4，
// 由 R6 契约冻结引入）。意图不变：前端按固定键序取第一个可读错误信息。
assert.match(errorHandlerSource, /export const ERROR_MESSAGE_KEYS = \['detail', 'error', 'message', 'msg'\];/);
assert.match(errorHandlerSource, /function apiErrorMessage\(payload, fallback = '请求失败'\)[\s\S]*?ERROR_MESSAGE_KEYS[\s\S]*?payload\[key\]/);
assert.match(errorHandlerSource, /function localizeGenerationError\(message\)[\s\S]*?余额或额度不足[\s\S]*?原始信息：/);
assert.match(frontendSource, /generation-error-content[\s\S]*?generation-error-text[\s\S]*?generation-error-copy/);
assert.match(frontendSource, /copyGenerationError\(text, button\)[\s\S]*?document\.execCommand\('copy'\)[\s\S]*?navigator\.clipboard\?\.writeText/);
assert.match(errorHandlerSource, /async function responseErrorMessage\(response, fallback = '请求失败'\)[\s\S]*?response\.clone\(\)\.json\(\)[\s\S]*?response\.text\(\)/);
assert.match(runGeneration, /await this\.pollGenerationJob\(id, controller, request, batchId, previewIds, snapshot, true\)/);
assert.match(controllerSource, /async pollGenerationJob\(id, controller, request[\s\S]*?\/api\/generate\/image\/jobs\//);
assert.match(controllerSource, /response\.status === 404[\s\S]*?throw new Error\('生成任务不存在，请手动重试'\)/);
assert.doesNotMatch(controllerSource, /response\.status === 404 && !createJob/);
assert.match(runTextGeneration, /response\.ok\) throw new Error\(await responseErrorMessage\(response/);

assert.match(runGeneration, /platformId:\s*data\.platformId/);
assert.match(runGeneration, /model:\s*data\.model/);
assert.match(runGeneration, /prompt:\s*snapshot\.prompt/);
assert.match(runGeneration, /count:\s*Number\(data\.count\)/);
assert.match(runGeneration, /width:\s*Number\(data\.customWidth\)/);
assert.match(runGeneration, /height:\s*Number\(data\.customHeight\)/);
assert.match(runGeneration, /quality:\s*data\.quality/);
assert.match(runGeneration, /size:\s*data\.ratio === '自动' && !automaticRatio \? 'auto' : undefined/);
assert.match(runGeneration, /referenceImages:\s*snapshot\.refs\.map\(\(ref\) => ref\.url\)/);
assert.match(runGeneration, /AbortController/);
assert.match(runGeneration, /controller = new AbortController\(\)[\s\S]*?this\.timers\.set\(id, \{ controller \}\)[\s\S]*?await this\.nodeManager\.resolveAutomaticGenerationRatio\(node\)[\s\S]*?controller\.signal\.aborted[\s\S]*?this\.timers\.get\(id\)\?\.controller !== controller/);
assert.match(runGeneration, /const automaticRatio = await this\.nodeManager\.resolveAutomaticGenerationRatio\(node\)[\s\S]*?this\.timers\.get\(id\)\?\.controller !== controller[\s\S]*?if \(automaticRatio\)[\s\S]*?automaticRatioWidth = automaticRatio\.width[\s\S]*?calculateGenerationSize\(node\)/);
assert.match(runGeneration, /controller\?\.signal\.aborted[\s\S]*?this\.timers\.get\(id\)\?\.controller !== controller[\s\S]*?!this\.nodeManager\.nodes\.has\(id\)/);
assert.doesNotMatch(runGeneration, /apiKey|baseURL|apiConfig/);
assert.match(runTextGeneration, /const imageInputs = this\.getGenerationInputs\(node\)\.filter\(\(input\) => input\.kind === 'image' && input\.value\)/);
assert.match(runTextGeneration, /const useImageToText = hasImageInput && !prompt/);
assert.match(runTextGeneration, /const endpoint = useImageToText \? '\/api\/image-to-text' : '\/api\/generate\/text'/);
assert.match(runTextGeneration, /imageUrls: imageInputs\.map\(\(input\) => input\.value\)/);
assert.match(runTextGeneration, /if \(useImageToText && imageInputs\.length > 32\) throw new Error\('图片描述最多支持 32 张图片'\)/);
assert.match(runTextGeneration, /prompt/);
assert.match(runTextGeneration, /this\.textGenerationTimers\.set\(id, setTimeout\([\s\S]*?15000\)/);
assert.match(runTextGeneration, /currentButton\.classList\.add\('is-stop'\)/);
assert.match(frontendSource, /const textRunState = oldTextRunButton &&[\s\S]*?if \(textRunButton && textRunState\?\.loading && this\.textGenerationControllers\.has\(node\.id\)\)/);
assert.match(frontendSource, /stop:\s*`<svg/);
assert.match(runTextGeneration, /const controller = new AbortController\(\)/);
assert.match(runTextGeneration, /signal: controller\.signal/);
assert.match(runTextGeneration, /error\?\.name === 'AbortError'/);
assert.match(frontendSource, /stopGeneration\(id\)[\s\S]*?node\.type === 'text'\) return this\.clearTextGeneration\(node\.id\)/);
assert.doesNotMatch(runTextGeneration, /apiKey|baseURL|apiConfig/);
assert.doesNotMatch(getGenerationInputs, /seenImages/);
assert.match(frontendSource, /text-node-image-limit-error/);
assert.match(frontendSource, /limitError\.hidden = this\.getGenerationInputs\(node\)\.filter/);
assert.match(eventSource, /this\.nm\.runTextGeneration\(id\)/);
assert.match(eventSource, /this\.nm\.runGeneration\(id\)/);
assert.match(frontendSource, /const platformOptions = this\.platformsForKind\('text'\)/);
assert.match(frontendSource, /const platforms = this\.platformsForKind\('image'\)/);
assert.match(resolveAutomaticRatio, /return resolveAutomaticRatio\(this\.getGenerationPrompt\(node\), images\)/);
assert.match(schemaSource, /size: Optional\[str\] = Field\(default=None, pattern=r"\^auto\$"\)/);
assert.match(source, /"size": size or f"\{width\}x\{height\}"/);
assert.match(agentSource, /resolveAutomaticRatio\(prompt, await this\.loadReferenceImageDimensions\(refs\)\)/);
assert.match(agentSource, /referenceImageUrls\(values = \[\]\)/);
assert.match(agentSource, /operation\.tool === "generate_images"[\s\S]*?referenceImageUrls\(/);
assert.match(agentSource, /const operationErrors = \(message\.results \|\| \[\]\)/);
assert.match(agentSource, /size: params\.autoSize \? "auto" : undefined/);
assert.doesNotMatch(resolveAutomaticRatio, /automaticRatioWidth|automaticRatioHeight|calculateGenerationSize/);
assert.match(restoreNodes, /Array\.from\(this\.generationController\.timers\.keys\(\)\)\.forEach\(\(id\) => this\.generationController\.clearGenerationTimer\(id\)\)/);

assert.match(frontendSource, /const hasConnectedText = this\.hasConnectedTextInput\(node\)[\s\S]*?当前提示词已由上游节点提供[\s\S]*?generation-param-utilities \[data-translation-action\], \.generation-param-utilities \[data-action="open-prompt-library"\]/);
// [R8-stale] 原断言"建立连线时 target.data.prompt = ''"已过期：加载路径（updateParamPanels）
// 刻意保留 data.prompt（getGenerationPrompt 优先连接文本，断开后旧 prompt 恢复），
// 建立连线时清空会永久销毁用户输入，两处语义已统一为"保留"。意图不变：连接文本上游时
// 编辑器显示清空仍由 updateParamPanels 处理。
assert.doesNotMatch(connectionSource, /target\.data\.prompt = ''/);
assert.match(connectionSource, /createConnection\(fromNodeId, toNodeId, captureHistory = true\)[\s\S]*?this\.state\.nodeManager\?\.updateParamPanels\(\)/);

// [R27] 部分失败契约：成功/失败必须写入 result.index 对应的定长槽位。
// 原实现"成功项 map 压实 + 失败项 push 尾部"会让瓦片顺序与原始序号错位（回归防护）。
const finishSuccess = controllerSource.match(/  async finishGenerationSuccess\(id, controller, payload[\s\S]*?\n  \}/)?.[0] ?? '';
assert.match(finishSuccess, /successResults\.forEach\(\(result\) => \{ nextResults\[result\.index\] = result; \}\)/);
assert.match(finishSuccess, /failedResults\[index\] = \{/);
assert.doesNotMatch(finishSuccess, /data\.results\.push\(/);
assert.match(finishSuccess, /resultCount: data\.results\.length/);

// [R31] 连线粗筛包围盒必须纳入贝塞尔控制点：反向连线（to.x < from.x）时
// 控制点在端点 AABB 外，按端点建盒会误杀外凸段的合法命中（回归防护）。
assert.match(connectionSource, /Math\.min\(from\.x, to\.x, from\.x \+ bboxControlOffset, to\.x - bboxControlOffset\)/);
assert.match(connectionSource, /Math\.max\(from\.x, to\.x, from\.x \+ bboxControlOffset, to\.x - bboxControlOffset\)/);

console.log('image generation frontend protocol is wired without provider credentials');
