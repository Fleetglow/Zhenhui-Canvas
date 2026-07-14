### Task 4: 浏览器对照验证

**Files:**
- Check: 前端完整测试套件和开发构建

**Interfaces:**
- Tests: `check-prompt-template-ui.mjs`, `check-canvas-template-ui.mjs`
- Build: `vite build` 零错误
- Dev Server: `npm run dev` 启动无错误
- Manual: 在浏览器中验证视图切换、卡片交互、详情和编辑

- [ ] **Step 1: 运行完整单元测试套件**

Run: `cd "d:/AI/ZhenHui Canvas/mace-canvas/frontend"; npm run test:templates`

Expected: `check-prompt-template-ui.mjs` 和 `check-canvas-template-ui.mjs` 都报告通过。

- [ ] **Step 2: 运行生产构建**

Run: `cd "d:/AI/ZhenHui Canvas/mace-canvas/frontend"; npm run build`

Expected: Vite 打包成功，退出码 `0`，无 TypeScript 类型错误或构建警告。

- [ ] **Step 3: 启动开发服务器**

Run: `cd "d:/AI/ZhenHui Canvas/mace-canvas/frontend"; npm run dev`

Expected: Vite 开发服务器成功启动并监听端口，控制台无初始化错误。

- [ ] **Step 4: 浏览器手动验证**

在浏览器中打开开发服务器地址，进入提示词模板库：

1. **视图切换**
   - 默认显示网格视图卡片
   - 点击切换按钮切换到列表视图
   - 再次点击返回网格视图
   - 刷新页面，恢复上次选择的视图

2. **网格卡片交互**
   - 点击模板卡片进入全宽详情页
   - 点击返回按钮回到卡片网格
   - 点击新增按钮进入全宽编辑表单
   - 点击取消返回卡片网格

3. **网格详情和编辑**
   - 详情页显示模板内容、标签、操作按钮
   - 点击编辑进入编辑表单
   - 编辑表单显示名称、内容、标签、图片上传
   - 保存后返回详情页
   - 删除、复制、追加、替换按钮功能正常

4. **列表视图保持**
   - 切换到列表视图后，左列表右详情布局正常
   - 选择模板、新建、编辑、删除功能与之前一致

5. **搜索功能**
   - 在网格视图搜索时，卡片局部更新，不清空输入焦点
   - 在列表视图搜索时，列表局部更新，不清空输入焦点
   - 搜索结果正确过滤模板

6. **样式和响应式**
   - 网格卡片 200×200px，图片区域 150px
   - 切换按钮 36×36px
   - 窄屏下网格自适应
   - 焦点样式、hover 效果正常
   - 滚动条样式统一

Expected: 所有交互按预期工作，视图偏好跨刷新保存，无控制台错误。

- [ ] **Step 5: 总结验证结果**

如所有测试和手动验证通过，确认功能完整实现并符合 Figma 设计。
