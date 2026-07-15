process.env.NODE_PATH = 'C:/Users/Administrator/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/.pnpm/node_modules';
require('module').Module._initPaths();
const { chromium } = require('C:/Users/Administrator/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');

(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 2400, height: 1200 }, deviceScaleFactor: 1 });
    page.setDefaultTimeout(8000);
    page.on('pageerror', error => console.log('PAGEERROR ' + (error.stack || error)));
    await page.addInitScript(() => {
      const original = EventTarget.prototype.addEventListener;
      EventTarget.prototype.addEventListener = function(type, listener, options) {
        if (type === 'click' && this instanceof Element && this.matches('.generation-run-btn, .generation-param-trigger')) {
          this.dataset.boundClickListeners = String(Number(this.dataset.boundClickListeners || 0) + 1);
        }
        return original.call(this, type, listener, options);
      };
    });
    const fail = message => { throw new Error(message); };
    const near = (actual, expected, tolerance, label) => {
      if (Math.abs(actual - expected) > tolerance) fail(label + ': expected ' + expected + ' +/- ' + tolerance + ', got ' + actual);
    };
    const mark = text => console.log('STEP ' + text);

    mark('open');
    await page.goto('http://127.0.0.1:3004/', { waitUntil: 'domcontentloaded' });
    await page.evaluate(() => localStorage.clear());
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator('#context-menu').waitFor({ state: 'attached' });

    async function createNode(type, x, y) {
      await page.mouse.click(x, y, { button: 'right' });
      const item = page.locator('#context-menu [data-node-type=' + type + ']');
      await item.waitFor({ state: 'visible' });
      await item.click();
    }

    mark('create nodes');
    await createNode('text', 250, 250);
    await createNode('text', 600, 250);
    await createNode('preview', 950, 250);
    await createNode('preview', 1300, 250);
    await createNode('generation', 1700, 250);

    const texts = page.locator('.canvas-node-text');
    const previews = page.locator('.canvas-node-preview');
    const generation = page.locator('.canvas-node-generation').first();
    if (await texts.count() !== 2) fail('text node count mismatch');
    if (await previews.count() !== 2) fail('preview node count mismatch');
    if (await page.locator('.canvas-node-generation').count() !== 1) fail('generation node count mismatch');

    async function connect(from, to) {
      const a = await from.locator('.canvas-node-port-out').boundingBox();
      const b = await to.locator('.canvas-node-port-in').boundingBox();
      if (!a || !b) fail('connection port missing');
      await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
      await page.mouse.down();
      await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 20 });
      await page.mouse.up();
      await page.waitForTimeout(100);
    }

    const disconnectedNodeBox = await generation.boundingBox();
    if (!disconnectedNodeBox) fail("generation node missing before connections");

    mark('connect nodes');
    await connect(texts.nth(0), generation);
    await connect(texts.nth(1), generation);
    await connect(previews.nth(0), generation);
    await connect(previews.nth(1), generation);

    mark('verify inputs');
    const inputs = generation.locator('.generation-inputs-panel .generation-input-item');
    await inputs.first().waitFor({ state: 'visible' });
    const inputValues = await inputs.evaluateAll(items => items.map(item => ({
      title: item.title,
      badge: item.querySelector('.generation-input-badge')?.textContent.trim(),
      label: item.querySelector('.generation-input-label')?.textContent.trim(),
    })));
    const expectedInputs = [
      { title: '\u6587\u672c 1', badge: '1', label: '\u6587\u672c 1' },
      { title: '\u6587\u672c 2', badge: '2', label: '\u6587\u672c 2' },
      { title: '\u56fe\u7247 1', badge: '1', label: '\u56fe\u7247 1' },
      { title: '\u56fe\u7247 2', badge: '2', label: '\u56fe\u7247 2' },
    ];
    if (JSON.stringify(inputValues) !== JSON.stringify(expectedInputs)) fail('input source ordering mismatch: ' + JSON.stringify(inputValues));
    console.log('PASS source badges and labels: ' + JSON.stringify(inputValues));

    const connectedNodeBox = await generation.boundingBox();
    const cardBox = await generation.locator(".canvas-node-card").boundingBox();
    const nodeRunButtonBox = await generation.locator(".canvas-generate-button").boundingBox();
    if (!connectedNodeBox || !cardBox || !nodeRunButtonBox) fail("generation layout missing after connections");
    if (connectedNodeBox.height <= disconnectedNodeBox.height + 4) fail("connected inputs did not increase node height: " + disconnectedNodeBox.height + " -> " + connectedNodeBox.height + "; card " + JSON.stringify(cardBox) + "; button " + JSON.stringify(nodeRunButtonBox));
    if (nodeRunButtonBox.y + nodeRunButtonBox.height > cardBox.y + cardBox.height + 1) fail("generation button overflows node card");
    console.log("PASS connected inputs update node height and stay inside card: " + disconnectedNodeBox.height + " -> " + connectedNodeBox.height);

    const stage = generation.locator(".generation-stage");
    const defaultStageBox = await stage.boundingBox();
    if (!defaultStageBox) fail("default generation stage missing");
    near(defaultStageBox.width / defaultStageBox.height, 16 / 9, 0.02, "default 16:9 stage ratio");
    console.log("PASS default stage ratio: " + defaultStageBox.width + "x" + defaultStageBox.height);

    mark('select generation');
    const generationBox = await generation.boundingBox();
    if (!generationBox) fail('generation node missing');
    await page.mouse.click(generationBox.x + generationBox.width / 2, generationBox.y + 24);
    const panel = page.locator('.generation-node-params-panel');
    await panel.waitFor({ state: 'visible' });

    mark('outside close');
    const platformTrigger = panel.locator('.generation-param-trigger[data-menu=platform]');
    await platformTrigger.click();
    await panel.locator('.generation-param-menu-platform').waitFor({ state: 'visible' });
    await page.mouse.click(2250, 1000);
    await page.waitForTimeout(50);
    if (await page.locator('.generation-param-menu').count() !== 0) fail('outside click did not close menu');
    console.log('PASS outside click closes parameter menu');

    const reselectBox = await generation.boundingBox();
    if (!reselectBox) fail('generation node missing before ratio selection');
    await page.mouse.click(reselectBox.x + reselectBox.width / 2, reselectBox.y + 24);
    await panel.waitFor({ state: 'visible' });

    mark("set ratio");
    const resolutionTrigger = panel.locator(".generation-param-trigger[data-menu=resolution]");
    await resolutionTrigger.click();
    await page.locator(".generation-param-option[data-key=ratio]").filter({ hasText: "1:1" }).first().click();
    await page.waitForTimeout(100);
    const squareStageBox = await stage.boundingBox();
    if (!squareStageBox) fail("generation stage missing after ratio change");
    near(squareStageBox.width / squareStageBox.height, 1, 0.02, "stage ratio after selecting 1:1");
    console.log("PASS 1:1 stage ratio: " + squareStageBox.width + "x" + squareStageBox.height);

    mark("set count and run");
    const countTrigger = panel.locator(".generation-param-trigger[data-menu=count]");
    await countTrigger.click();
    await page.locator(".generation-param-option[data-key=count]").filter({ hasText: "4" }).first().click();
    const beforeRunNode = await generation.boundingBox();
    const beforeRunStage = await stage.boundingBox();
    const runButton = panel.locator(".generation-panel-run");
    await runButton.click();
    await generation.locator(".generation-status-generating").waitFor({ state: "visible" });
    const generatingNode = await generation.boundingBox();
    const generatingStage = await stage.boundingBox();
    if (!beforeRunNode || !beforeRunStage || !generatingNode || !generatingStage) fail("generation geometry missing while running");
    near(generatingStage.width / generatingStage.height, 1, 0.02, "generating stage ratio");
    near(generatingNode.width, beforeRunNode.width, 1, "node width while generating");
    near(generatingNode.height, beforeRunNode.height, 1, "node height while generating");
    console.log("PASS generating state preserves stage geometry");
    await generation.locator(".generation-status-generating").waitFor({ state: "detached", timeout: 4000 });
    const resultCount = await generation.locator(".generation-result-tile").count();
    if (resultCount !== 4) fail("result tile count mismatch: " + resultCount);
    const resultNode = await generation.boundingBox();
    const resultStage = await stage.boundingBox();
    if (!resultNode || !resultStage) fail("generation geometry missing after completion");
    near(resultStage.width / resultStage.height, 1, 0.02, "result stage ratio");
    near(resultNode.width, beforeRunNode.width, 1, "node width after generation");
    near(resultNode.height, beforeRunNode.height, 1, "node height after generation");
    console.log("PASS generation completed with 4 results and stable geometry");

    mark("set portrait ratio");
    await resolutionTrigger.click();
    await page.locator(".generation-param-option[data-key=ratio]").filter({ hasText: "2:3" }).first().click();
    await page.waitForTimeout(100);
    const portraitStage = await stage.boundingBox();
    if (!portraitStage) fail("generation stage missing after selecting 2:3");
    near(portraitStage.width / portraitStage.height, 2 / 3, 0.02, "stage ratio after selecting 2:3");
    console.log("PASS 2:3 stage ratio: " + portraitStage.width + "x" + portraitStage.height);
    await resolutionTrigger.click();

    mark("resize");
    const handle = generation.locator(".canvas-node-resize-handle");
    const handleBox = await handle.boundingBox();
    if (!handleBox) fail("resize handle missing");
    const beforeResize = await generation.boundingBox();
    await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(handleBox.x + 120, handleBox.y + 40, { steps: 15 });
    await page.mouse.up();
    await page.waitForTimeout(100);
    const afterResize = await generation.boundingBox();
    const resizedStage = await stage.boundingBox();
    if (!beforeResize || !afterResize || !resizedStage) fail("node missing around resize");
    if (afterResize.width <= beforeResize.width) fail("resize did not enlarge node");
    near(resizedStage.width / resizedStage.height, 2 / 3, 0.02, "stage ratio after manual resize");
    console.log("PASS manual resize preserves 2:3 stage ratio: " + resizedStage.width + "x" + resizedStage.height);

    await page.screenshot({ path: 'D:/AI/ZhenHui Canvas/.cache/generation-final-verify.png', fullPage: true });
  } finally {
    await browser.close();
  }
})().catch(error => {
  console.error(error.stack || error);
  process.exit(1);
});

