import { test, expect, type Page } from "@playwright/test";

declare global {
  interface Window {
    __MOTION_MOCK_JOB_MS__?: number;
    __MOTION_MOCK_EXPORT_MS__?: number;
  }
}

async function bootstrap(page: Page) {
  await page.addInitScript(() => {
    window.__MOTION_MOCK_JOB_MS__ = 250;
    window.__MOTION_MOCK_EXPORT_MS__ = 120;
  });
  await page.goto("/");
  await page.evaluate(() => localStorage.clear());
  await page.reload();
}

async function createProject(page: Page, name = "端到端测试项目") {
  await page.getByRole("button", { name: "新建项目" }).first().click();
  await page.getByPlaceholder("例如：城市夜景短片").fill(name);
  await page.getByRole("button", { name: "创建并打开" }).click();
  await expect(page.getByRole("button", { name: "画布", exact: true })).toBeVisible();
}

async function openSection(page: Page, label: string) {
  const back = page.getByRole("button", { name: "返回画布库" });
  if (await back.isVisible()) await back.click();
  await page.getByRole("button", { name: label, exact: true }).click();
}

/** 进入「画布」分区；若停留在画布库主页则打开第一个画布。 */
async function openCanvas(page: Page) {
  const back = page.getByRole("button", { name: "返回画布库" });
  if (!(await back.isVisible().catch(() => false))) {
    await page.getByRole("button", { name: "画布", exact: true }).click();
    if (!(await back.isVisible().catch(() => false))) {
      await page.getByRole("button", { name: /^打开画布 / }).first().click();
    }
  }
  await back.waitFor({ state: "visible", timeout: 10000 });
}

test.describe("浏览器 Mock 全流程", () => {
  test.beforeEach(async ({ page }) => {
    await bootstrap(page);
  });

  test("画布 → 分镜 → 批次 → 任务 → 素材 → 时间线 → 导出", async ({ page }) => {
    await createProject(page);
    // 画布库主页 → 打开默认画布，添加节点并自动保存
    await page.getByRole("button", { name: /^打开画布 / }).first().click();
    await page.getByRole("button", { name: "添加节点" }).first().click();
    await page.getByRole("button", { name: "文本", exact: true }).click();
    const textArea = page.locator("aside textarea").first();
    await textArea.fill("端到端测试的画布文本");
    await expect(page.getByText(/已保存/)).toBeVisible({ timeout: 5000 });

    // 分镜：新建镜头（默认使用当前服务商模型）
    await openSection(page, "分镜");
    await page.getByRole("button", { name: "新建镜头" }).first().click();
    await page
      .getByPlaceholder("例如：夜晚霓虹街道，镜头缓慢推进，电影感光影…")
      .fill("海边日落，镜头缓慢推进");
    await page.getByRole("button", { name: "创建镜头" }).click();
    await expect(page.getByText("海边日落，镜头缓慢推进")).toBeVisible();

    // 选择镜头 → 创建生成批次 → 自动进入任务中心
    await page.locator("tbody input[type=checkbox]").first().check();
    await page.getByRole("button", { name: "创建生成批次" }).click();
    await page.getByRole("button", { name: "创建并加入队列" }).click();
    await expect(page.getByRole("heading", { name: "任务中心" })).toBeVisible();

    // 等待 Mock 任务完成
    await expect(page.locator("tbody").getByText("已完成", { exact: true }).first()).toBeVisible({ timeout: 15000 });

    // 任务详情
    await page.getByRole("button", { name: "详情" }).first().click();
    await expect(page.getByText("Attempts / 尝试记录")).toBeVisible();
    await page.getByRole("button", { name: "关闭" }).last().click();

    // 素材：生成结果进入素材库并可加入时间线
    await openSection(page, "素材");
    await expect(page.getByText(/生成片段/).first()).toBeVisible({ timeout: 10000 });
    await expect(page.locator("article img").first()).toBeVisible({ timeout: 10000 });
    await page.getByRole("button", { name: "加入时间线" }).first().click();
    await expect(page.getByText(/添加到时间线的视频轨/)).toBeVisible();

    // 时间线：添加字幕并导出
    await openSection(page, "时间线");
    await expect(page.getByText("添加字幕")).toBeVisible();
    await page.getByRole("button", { name: "添加字幕" }).click();
    await page.getByRole("button", { name: "导出成片" }).click();
    await page.getByRole("button", { name: "开始导出" }).click();
    await expect(page.getByText("导出完成").first()).toBeVisible({ timeout: 15000 });
    await page.getByRole("button", { name: "关闭" }).last().click();
    await expect(page.getByText("最近导出")).toBeVisible();
  });

  test("画布：双击空白快速创建节点、右键节点副本与删除", async ({ page }) => {
    await createProject(page, "画布交互项目");
    await openCanvas(page);

    // 双击画布空白处打开快捷创建菜单
    await page.locator(".react-flow__pane").dblclick({ position: { x: 60, y: 500 } });
    await expect(page.getByText("快速添加节点")).toBeVisible();
    await expect(page.getByText("上传图片 / 视频到此处")).toBeVisible();
    await page.getByRole("button", { name: "文本", exact: true }).click();
    await expect(page.locator(".react-flow__node")).toHaveCount(1);

    // 右键画布空白处也能打开同一菜单
    await page.locator(".react-flow__pane").click({ button: "right", position: { x: 60, y: 420 } });
    await expect(page.getByText("快速添加节点")).toBeVisible();
    await page.keyboard.press("Escape");

    // 右键节点：创建副本（保留连线）与删除
    await page.locator(".react-flow__node").first().click({ button: "right" });
    await expect(page.getByRole("button", { name: "创建副本（保留连线）" })).toBeVisible();
    await page.getByRole("button", { name: "创建副本（保留连线）" }).click();
    await expect(page.locator(".react-flow__node")).toHaveCount(2);

    await page.locator(".react-flow__node").first().click({ button: "right" });
    await page.getByRole("button", { name: "删除节点" }).last().click();
    await expect(page.locator(".react-flow__node")).toHaveCount(1);

    // 颜色标签与快捷键面板
    await page.locator(".react-flow__node").first().click();
    await page.getByRole("button", { name: "颜色 冷蓝" }).click();
    await expect(page.getByRole("button", { name: "颜色 冷蓝" })).toHaveAttribute("aria-pressed", "true");
    await page.getByRole("button", { name: "快捷键" }).click();
    await expect(page.getByText("快捷键与画布操作")).toBeVisible();
    await page.getByRole("button", { name: "知道了" }).click();
    await expect(page.getByText("快捷键与画布操作")).toHaveCount(0);
  });

  test("画布：多选编组、取消编组与网格布局", async ({ page }) => {
    await createProject(page, "编组测试项目");
    await openCanvas(page);

    await page.locator(".react-flow__pane").dblclick({ position: { x: 80, y: 300 } });
    await page.getByRole("button", { name: "文本", exact: true }).click();
    await page.locator(".react-flow__pane").dblclick({ position: { x: 80, y: 480 } });
    await page.getByRole("button", { name: "文本", exact: true }).click();
    await expect(page.locator(".react-flow__node")).toHaveCount(2);

    // 多选后工具栏出现编组 / 网格
    await page.locator(".react-flow__node").first().click();
    await page.keyboard.down("Meta");
    await page.locator(".react-flow__node").last().click();
    await page.keyboard.up("Meta");
    await expect(page.locator(".react-flow__node.selected")).toHaveCount(2);
    await expect(page.getByRole("button", { name: "编组" })).toBeVisible();
    await expect(page.getByRole("button", { name: "网格" })).toBeVisible();
    await expect(page.getByRole("button", { name: "左齐" })).toBeVisible();
    await expect(page.getByRole("button", { name: "顶齐" })).toBeVisible();

    // Cmd+G 编组
    await page.keyboard.press("Meta+g");
    await expect(page.locator(".react-flow__node")).toHaveCount(3);
    await expect(page.locator(".react-flow__node").filter({ hasText: "分组" })).toBeVisible();
    await expect(page.getByRole("button", { name: "取消编组" })).toBeVisible();

    // 取消编组
    await page.getByRole("button", { name: "取消编组" }).click();
    await expect(page.locator(".react-flow__node")).toHaveCount(2);
    await expect(page.getByRole("button", { name: "取消编组" })).toHaveCount(0);
  });

  test("大画布：10 万节点切换虚拟化模式并限制渲染数量", async ({ page }) => {
    await createProject(page, "十万节点压测项目");
    await openCanvas(page);
    await page.getByRole("button", { name: "压测" }).click();
    await expect(page.getByText(/大图模式/)).toBeVisible({ timeout: 20000 });
    await expect(page.getByText(/100,000 节点/)).toBeVisible({ timeout: 10000 });
    await expect(page.locator(".large-node").first()).toBeVisible({ timeout: 10000 });
    const nodeCount = await page.locator(".large-node").count();
    expect(nodeCount).toBeGreaterThan(0);
    expect(nodeCount).toBeLessThanOrEqual(600);
    await expect(page.getByRole("button", { name: "适应全部" })).toBeVisible();
    await expect(page.getByLabel("画布缩略图")).toBeVisible();

    // 大图模式下通过搜索定位「文本」节点（节点 18 为文本类型）→ 编辑属性 → 撤销 / 重做
    await page.getByLabel("搜索画布节点").fill("节点 18");
    const textHit = page.getByRole("button", { name: /节点 18(\s|$)/ }).first();
    await expect(textHit).toBeVisible({ timeout: 10000 });
    await textHit.click();
    await expect(page.locator("aside h3").first()).toHaveText("文本", { timeout: 10000 });
    await page.getByLabel("搜索画布节点").fill("");
    const textArea = page.getByPlaceholder("记录创意、故事梗概或提示词草稿…");
    await expect(textArea).toHaveValue(/^节点 \d+$/);
    const originalText = await textArea.inputValue();
    await textArea.fill("大图撤销测试");
    await page.getByRole("button", { name: "撤销", exact: true }).click();
    await expect(textArea).toHaveValue(originalText);
    await page.getByRole("button", { name: "重做", exact: true }).click();
    await expect(textArea).toHaveValue("大图撤销测试");

    // 大画布搜索定位（Rust canvas_search → 点击结果 → 选中并定位到目标节点）
    await page.getByLabel("搜索画布节点").fill("节点 123");
    const largeHit = page.getByRole("button", { name: /节点 123/ }).first();
    await expect(largeHit).toBeVisible({ timeout: 10000 });
    await largeHit.click();
    await expect(page.locator("aside h3").first()).toHaveText("图片生成", { timeout: 10000 });
  });

  test("画布：搜索定位与底部生成器（生图回填 / 视频入队）", async ({ page }) => {
    await createProject(page, "生成器测试项目");
    await openCanvas(page);

    // 先配置网关的 API Key 与生图模型
    await openSection(page, "设置");
    await page.getByPlaceholder("sk-…").fill("sk-test-token-12345678");
    await page.getByPlaceholder("例如：gpt-image-2").fill("gpt-image-2");
    await page.getByRole("button", { name: "保存配置" }).click();
    await expect(page.getByText(/模型连接配置已保存/)).toBeVisible();
    await openCanvas(page);

    // 双击空白 → 图片生成节点 → 底部生成器 → 生图并回填缩略图
    await page.locator(".react-flow__pane").dblclick({ position: { x: 60, y: 500 } });
    await page.getByRole("button", { name: "图片生成", exact: true }).click();
    await expect(page.getByText("Image generator / 图片生成")).toBeVisible();
    await page
      .getByPlaceholder("描述你想生成的图片，例如：一张干净的科技产品海报…")
      .fill("一张测试海报");
    await page.getByRole("button", { name: "生成图片" }).click();
    await expect(page.getByText(/已生成图片/)).toBeVisible({ timeout: 10000 });
    await expect(page.locator(".react-flow__node img").first()).toBeVisible();
    await expect(page.getByText("生成历史（1）")).toBeVisible();

    // 搜索节点并定位
    await page.getByLabel("搜索画布节点").fill("测试海报");
    const hit = page.getByRole("button", { name: /一张测试海报/ });
    await expect(hit).toBeVisible();
    await hit.click();
    await expect(page.locator(".react-flow__node.selected")).toHaveCount(1);

    // 添加视频生成节点并通过底部生成器提交任务
    await page.locator(".react-flow__pane").dblclick({ position: { x: 420, y: 180 } });
    await page.getByRole("button", { name: "视频生成", exact: true }).click();
    await expect(page.getByText("Video generator / 视频生成")).toBeVisible();
    await page
      .getByPlaceholder("描述镜头运动与画面，例如：夜晚霓虹街道，镜头缓慢推进…")
      .fill("海边日落，镜头缓慢推进");
    await page.getByRole("button", { name: "提交生成任务" }).click();
    await expect(page.getByText(/已提交 1 个视频任务/)).toBeVisible();
    await page.getByRole("button", { name: "查看任务 →" }).click();
    await expect(page.getByRole("heading", { name: "任务中心" })).toBeVisible();
    await expect(page.locator("tbody").getByText("已完成", { exact: true }).first()).toBeVisible({ timeout: 15000 });

    // 任务完成后结果回填到画布 videoGen 节点，两个生成节点都显示缩略图
    await openCanvas(page);
    await expect(page.locator(".react-flow__node img")).toHaveCount(2, { timeout: 10000 });
  });

  test("画布：AI 文本生成节点（OpenAI / Anthropic）", async ({ page }) => {
    await createProject(page, "文本生成测试项目");
    await openCanvas(page);
    await openSection(page, "设置");
    await page.getByPlaceholder("sk-…").fill("sk-test-token-12345678");
    await page.getByPlaceholder("例如：gpt-5.4-mini").fill("gpt-5.4-mini");
    await page.getByPlaceholder("例如：claude-sonnet-4-5").fill("claude-sonnet-4-5");
    await page.getByRole("button", { name: "保存配置" }).click();
    await expect(page.getByText(/模型连接配置已保存/)).toBeVisible();
    await openCanvas(page);

    await page.locator(".react-flow__pane").dblclick({ position: { x: 60, y: 500 } });
    await page.getByRole("button", { name: "AI 文本", exact: true }).click();
    await expect(page.getByText("Text generator / 文本生成")).toBeVisible();
    const barPrompt = page.getByPlaceholder(
      "输入要生成的内容，例如：写一段 15 秒短片的分镜脚本…",
    );
    await barPrompt.fill("写一句开场白");
    await page.getByRole("button", { name: "生成文本" }).click();
    await expect(page.getByText(/已生成文本（gpt-5\.4-mini/)).toBeVisible({
      timeout: 10000,
    });
    await expect(
      page
        .locator(".react-flow__node")
        .filter({ hasText: /浏览器 Mock.*OpenAI 已收到：写一句开场白/ }),
    ).toBeVisible();

    // 切换 Anthropic 接口（自定义 Select：combobox + listbox 选项）
    const barProtocol = page.locator(".canvas-ui").getByRole("combobox", {
      name: "文本接口",
    });
    await barProtocol.click();
    await page.getByRole("option", { name: "Anthropic 兼容" }).click();
    await expect(barProtocol).toHaveAttribute("data-value", "anthropic");
    await barPrompt.fill("写一句结尾");
    await page.getByRole("button", { name: "生成文本" }).click();
    await expect(page.getByText(/已生成文本（claude-sonnet-4-5/)).toBeVisible({
      timeout: 10000,
    });
    await expect(
      page
        .locator(".react-flow__node")
        .filter({ hasText: /浏览器 Mock.*Anthropic 已收到：写一句结尾/ }),
    ).toBeVisible();
    await expect(page.getByText("生成历史（2）")).toBeVisible();
  });

  test("画布库：新建画布、侧边栏折叠与全屏画布", async ({ page }) => {
    await createProject(page, "画布库测试项目");

    // 新建项目后先进入画布库主页
    await expect(page.getByRole("heading", { name: "画布库", level: 1 })).toBeVisible();
    await expect(page.getByRole("button", { name: /^打开画布 画布 1/ })).toBeVisible();

    // 新建第二个画布后直接进入全屏画布（无顶部标题栏）
    await page.getByRole("button", { name: /新建画布/ }).click();
    await expect(page.getByRole("button", { name: "返回画布库" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "画布库", level: 1 })).toHaveCount(0);

    await expect(page.getByRole("navigation", { name: "项目工作区" })).toHaveCount(0);
    await expect(page.getByText("退出画布")).toBeVisible();
    expect((await page.locator("main").boundingBox())?.x).toBe(0);
    await page.getByRole("button", { name: "返回画布库" }).click();
    // 回到画布库后恢复侧边栏
    const collapse = page.getByRole("button", { name: "收起侧边栏" });
    await expect(collapse).toBeVisible();
    await collapse.click();
    await expect(page.getByRole("button", { name: "展开侧边栏" })).toBeVisible();
    await expect
      .poll(async () =>
        page.locator("aside").first().evaluate((el) => el.getBoundingClientRect().width),
      )
      .toBeLessThanOrEqual(64);
    await page.getByRole("button", { name: "展开侧边栏" }).click();
    await expect
      .poll(async () =>
        page.locator("aside").first().evaluate((el) => el.getBoundingClientRect().width),
      )
      .toBeGreaterThan(180);
    const expandedWidth = await page.locator("aside").first().evaluate((el) => el.getBoundingClientRect().width);
    expect(expandedWidth).toBeLessThan(240);

    // 返回画布库：两个画布都在
    await expect(page.getByRole("button", { name: /^打开画布 画布 1/ })).toBeVisible();
    await expect(page.getByRole("button", { name: /^打开画布 画布 2/ })).toBeVisible();
    await expect(page.getByRole("heading", { name: "画布库", level: 1 })).toBeVisible();
  });

  test("设置页配置 Tokon 网关并测试四类能力", async ({ page }) => {
    await createProject(page, "网关测试项目");
    await openSection(page, "设置");

    await expect(page.getByText("运行环境诊断")).toBeVisible();
    await expect(page.getByText("可用").first()).toBeVisible();
    await expect(page.getByText("模型连接 · Tokon 中转站")).toBeVisible();
    await page.getByPlaceholder("sk-…").fill("sk-test-token-12345678");
    await page.getByPlaceholder("例如：gpt-5.4-mini").fill("gpt-5.4-mini");
    await page.getByPlaceholder("例如：claude-sonnet-4-5").fill("claude-sonnet-4-5");
    await page.getByPlaceholder("例如：gpt-image-2").fill("gpt-image-2");
    await page.getByPlaceholder("例如：doubao-seedance-2.0").fill("doubao-seedance-2.0");

    // 获取模型列表（内部先保存配置）
    await page.getByRole("button", { name: "从服务端获取模型列表" }).click();
    await expect(page.getByText("已从服务端获取 4 个模型")).toBeVisible();

    // 模型选择器：自定义 Combobox 弹层（替代原生 datalist），可选择候选模型
    await page.getByRole("combobox", { name: "生视频模型" }).click();
    await expect(page.getByRole("listbox")).toBeVisible();
    await page.getByRole("option", { name: /doubao-seedance-2\.0/ }).click();
    await expect(page.getByRole("combobox", { name: "生视频模型" })).toHaveValue(
      "doubao-seedance-2.0",
    );

    // OpenAI 文本
    await page.getByRole("button", { name: "测试 OpenAI 文本" }).click();
    await expect(page.getByText(/OpenAI · gpt-5\.4-mini · \d+ms/)).toBeVisible();
    // Anthropic 文本
    await page.getByRole("button", { name: "测试 Anthropic 文本" }).click();
    await expect(page.getByText(/Anthropic · claude-sonnet-4-5 · \d+ms/)).toBeVisible();

    // 生图测试
    await page.getByRole("button", { name: "测试生图（会计费）" }).click();
    await expect(page.getByText(/已生成 1 张图片并加入素材库/)).toBeVisible();

    // 视频测试：触发真实批次创建（Mock 后端下进入队列）
    await page.getByRole("button", { name: "提交测试视频任务（会计费）" }).click();
    await expect(page.getByText(/已提交 1 个视频任务/)).toBeVisible();
    await page.getByRole("button", { name: "查看任务进度 →" }).click();
    await expect(page.getByText("海边日落").or(page.getByText("夜晚霓虹街道")).first()).toBeVisible({
      timeout: 5000,
    });
  });
});
