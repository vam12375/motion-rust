import { expect, test, type Page } from "@playwright/test";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const combo = (page: Page, name: string) => page.getByRole("combobox", { name, exact: true });
async function choose(page: Page, name: string, option: string) {
  await combo(page, name).click();
  await page.getByRole("option").filter({ hasText: option }).first().click();
  await expect(combo(page, name)).toBeEnabled();
}
async function save(page: Page) {
  await button(page, "保存配置").click();
  await expect(page.getByText("模型连接配置已保存")).toBeVisible();
}
async function setup(page: Page) {
  await page.addInitScript(() => { window.__MOTION_MOCK_JOB_MS__ = 220; });
  await page.goto("/");
  await button(page, "新建项目").first().click();
  await page.getByPlaceholder("例如：城市夜景短片").fill("工作流测试");
  await button(page, "创建并打开").click();
  await button(page, "设置").click();
  await page.getByPlaceholder("sk-…").fill("example-channel-A");
  await combo(page, "文本模型（OpenAI 接口）").fill("writer-A");
  await combo(page, "生视频模型").fill("cinema-A");
  await save(page);
  await button(page, "添加供应商").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("供应商名称").fill("图片通道 B");
  await dialog.getByLabel("Base URL").fill("https://example.org/v1");
  await button(page, "添加并配置").click();
  await expect(page.getByText("模型连接 · 图片通道 B")).toBeVisible();
  await expect(combo(page, "生视频模型")).toHaveValue("");
  await page.getByPlaceholder("sk-…").fill("example-channel-B");
  await combo(page, "生图模型").fill("image-B");
  await choose(page, "图片接口风格", "OpenAI 兼容");
  await save(page);
  await choose(page, "图片生成默认供应商", "图片通道 B");
}

async function inspect(page: Page) {
  return page.evaluate(() => {
    const { canvas, gateways, projects, jobs, timelines, assets, routes } = JSON.parse(localStorage.getItem("motion-rust.browser-mock.v1")!);
    const id = projects[0].id;
    const graph = Object.values(canvas).find((entry: any) => entry.nodes.length) as any;
    return { nodes: graph?.nodes, jobs: jobs[id], clips: timelines[id]?.clips, assets: assets[id], gateways, routes };
  });
}

test.use({ reducedMotion: "reduce", viewport: { width: 1280, height: 820 } });

test("按能力分流，预检展示模型，AI 文本 → 图片 → 视频首帧 → 时间线", async ({ page }) => {
  await setup(page);
  await button(page, "画布").click();
  await button(page, "用图生短片模板创建画布").click();
  await button(page, "运行工作流").click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Tokon 中转站 · writer-A");
  await expect(dialog).toContainText("图片通道 B · image-B");
  await expect(dialog).toContainText("Tokon 中转站 · cinema-A");
  await expect(dialog).toContainText("上游图片作为首帧");
  await expect.poll(async () => (await inspect(page)).jobs ?? []).toHaveLength(0);
  await button(page, "确认运行（3 步）").click();
  await expect(page.getByText("工作流已完成")).toBeVisible({ timeout: 10000 });
  await expect(page.locator(".react-flow__node img")).toHaveCount(2);
  await button(page, "将 1 个视频加入时间线").click();
  await expect(button(page, "添加字幕")).toBeVisible();
  await expect.poll(async () => (await inspect(page)).clips).toHaveLength(1);
  const { nodes, jobs, assets, clips, gateways, routes } = await inspect(page);
  expect(gateways[0].imageApi).toBe("openai");
  expect(routes.image).toBe(gateways[0].id);
  expect(routes.video).toBe("tokon");
  expect(nodes[0].data.result).toContain("晨雾");
  expect(nodes[1].data.history[0].providerId).toBe(routes.image);
  expect(nodes[1].data.prompt).toBe("电影剧照，自然光，远景构图。");
  expect(jobs).toHaveLength(1);
  expect(jobs[0].params.referenceAssetId).toBe(nodes[1].data.assetId);
  expect(jobs[0].providerId).toBe("tokon");
  expect(assets).toHaveLength(2);
  expect(clips).toHaveLength(1);
  expect(clips[0].assetId).toBe(nodes[2].data.assetId);
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain("example-channel-");
});

test("分支执行范围、素材节点回填与独立密钥清除", async ({ page }) => {
  await setup(page);
  await button(page, "删除供应商").click();
  await expect(button(page, "确认删除")).toBeDisabled();
  await button(page, "取消").click();
  await button(page, "画布").click();
  await button(page, "用角色设计模板创建画布").click();
  await button(page, "工作流模板库").click();
  await button(page, "插入 镜头预演").click();
  await page.locator(".react-flow__node-image").click();
  await button(page, "运行工作流").click();
  await button(page, "选中节点及其上游").click();
  await expect(page.getByRole("dialog")).toContainText("旅人 · 深色短发");
  await button(page, "确认运行（1 步）").click();
  await expect(page.getByText("工作流已完成")).toBeVisible();
  await expect.poll(async () => (await inspect(page)).nodes[2].data.assetId).toBeTruthy();
  const { nodes, jobs } = await inspect(page);
  expect(jobs ?? []).toHaveLength(0);
  expect(nodes[1].data.assetId).toBeTruthy();
  expect(nodes[2].data.assetId).toBe(nodes[1].data.assetId);
  await button(page, "返回画布库").click();
  await button(page, "设置").click();
  await choose(page, "编辑供应商", "图片通道 B");
  await button(page, "清除 Key").click();
  await button(page, "确认清除").click();
  await expect(page.getByText("尚未保存 API Key")).toBeVisible();
  await choose(page, "编辑供应商", "Tokon 中转站");
  await expect(page.getByText("API Key 已保存")).toBeVisible();
  await button(page, "画布").click();
  await button(page, "用图生短片模板创建画布").click();
  await button(page, "运行工作流").click();
  await expect(page.getByRole("alert")).toContainText("图片通道 B 缺少 API Key");
  await expect(page.locator(".react-flow__node-textGen")).not.toContainText("浏览器 Mock");
});

test("小窗口中画布隐藏导航，单步使用现有文案，循环连线在提交前拦截", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 700 });
  await setup(page);
  await button(page, "画布").click();
  await button(page, "用故事构思模板创建画布").click();
  await expect(button(page, "返回画布库")).toBeInViewport({ ratio: 1 });
  await expect(button(page, "运行工作流")).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole("navigation")).toHaveCount(0);
  await page.locator(".react-flow__node-textGen").click();
  await button(page, "生成文本").click();
  await expect(page.locator(".react-flow__node-textGen")).toContainText("故事起点");
  await button(page, "收起生成器").click();
  const source = page.locator(".react-flow__node-shot .react-flow__handle-right");
  const target = page.locator(".react-flow__node-text .react-flow__handle-left");
  await source.dragTo(target, { steps: 12 });
  await expect(page.locator(".react-flow__edge")).toHaveCount(3);
  await button(page, "运行工作流").click();
  await expect(page.getByRole("alert")).toContainText("循环连线");
  expect((await inspect(page)).nodes[1].data.history).toHaveLength(1);
});

test("同一模型可指定不同视频供应商，离开画布后仍回填，停止后不提交后续任务", async ({ page }) => {
  await setup(page);
  await combo(page, "生视频模型").fill("cinema-A");
  await save(page);
  await choose(page, "视频生成默认供应商", "图片通道 B");
  await button(page, "画布").click();
  await button(page, "用镜头预演模板创建画布").click();
  await button(page, "工作流模板库").click();
  await button(page, "插入 镜头预演").click();
  await button(page, "适应画布").click();
  await page.locator(".react-flow__node-videoGen").first().click();
  await choose(page, "视频模型", "Tokon 中转站");
  await button(page, "运行工作流").click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Tokon 中转站 · cinema-A");
  await expect(dialog).toContainText("图片通道 B · cinema-A");
  await button(page, "确认运行（2 步）").click();
  await expect(page.getByText(/已提交 1 个视频任务/)).toBeVisible();
  await button(page, "停止后续步骤").click();
  await button(page, "返回画布库").click();
  await expect(page.getByText("工作流运行中")).toBeVisible();
  await expect(page.getByText("工作流运行中")).toHaveCount(0);
  await page.getByRole("button", { name: /^打开画布 镜头预演/ }).click();
  await expect(page.getByText("工作流已停止")).toBeVisible();
  await expect(page.locator(".react-flow__node img")).toHaveCount(1);
  const { jobs } = await inspect(page);
  expect(jobs).toHaveLength(1);
  expect(jobs[0].providerId).toBe("tokon");
  expect(jobs[0].prompt).toContain("山间湖畔");
  await button(page, "关闭进度").click();
  await page.locator(".react-flow__node-videoGen").last().click();
  await button(page, "提交生成任务").click();
  await expect.poll(async () => (await inspect(page)).jobs.length).toBe(2);
  const saved = await inspect(page);
  expect(saved.jobs[1].providerId).toBe(saved.routes.video);
  expect(saved.jobs[1].providerId).not.toBe("tokon");
});

test("仅上游有文案也可完成图生视频，预检不支持首帧的通道", async ({ page }) => {
  await setup(page);
  await choose(page, "编辑供应商", "Tokon 中转站");
  await choose(page, "视频接口风格", "HappyWan");
  await save(page);
  await button(page, "画布").click();
  await button(page, "用图生短片模板创建画布").click();
  await button(page, "运行工作流").click();
  await expect(page.getByRole("alert")).toContainText("不支持首帧");
  await button(page, "前往设置").click();
  await choose(page, "视频接口风格", "Seedance");
  await save(page);
  await button(page, "画布").click();
  for (const type of ["imageGen", "videoGen"]) {
    await page.locator(".react-flow__node-" + type).click();
    await page.getByLabel("生成提示词", { exact: true }).fill("");
  }
  await button(page, "运行工作流").click();
  await button(page, "确认运行（3 步）").click();
  await button(page, "收起进度").click();
  await expect(page.getByText("工作流已完成")).toBeVisible();
  const { nodes, jobs } = await inspect(page);
  expect(jobs[0].prompt).toBe(nodes[0].data.result);
  expect(nodes[1].data.prompt).toBe("");
  expect(nodes[2].data.prompt).toBe("");
});
