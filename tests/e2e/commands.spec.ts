import { expect, test, type Page } from "@playwright/test";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const search = (page: Page) => page.getByRole("combobox", { name: "搜索命令" });

async function run(page: Page, query: string, label: string) {
  await page.keyboard.press("Control+k");
  const input = search(page);
  await expect(input).toBeFocused();
  await input.fill(query);
  await expect(page.getByRole("option", { selected: true })).toHaveAccessibleName(label);
  await input.press("Enter");
  await expect(input).toHaveCount(0);
}

async function start(page: Page) {
  await page.goto("/");
  await expect(button(page, "命令面板")).toBeVisible();
  await run(page, "新建", "新建项目");
  const name = page.getByPlaceholder("例如：城市夜景短片");
  await expect(name).toBeFocused();
  await name.fill("月光列车");
  await name.press("Control+k");
  await expect(search(page)).toHaveCount(0);
  await button(page, "创建并打开").click();
  await expect(button(page, "画布")).toBeVisible();
}

test("命令面板支持键盘筛选、无结果、IME、切换主题和返回项目", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 700 });
  await start(page);
  await button(page, "命令面板").click();
  await expect(search(page)).toBeFocused();
  await expect(page.getByRole("dialog")).toBeInViewport({ ratio: 1 });
  await search(page).fill("不存在的动作");
  await search(page).press("Enter");
  await expect(page.getByText(/没有匹配的命令/)).toBeVisible();
  await search(page).fill("主题");
  await search(page).press("ArrowUp");
  const dark = page.getByRole("option", { name: "夜间模式" });
  await expect(dark).toHaveAttribute("aria-selected", "true");
  await search(page).dispatchEvent("keydown", { key: "Enter", isComposing: true });
  await expect(search(page)).toBeFocused();
  await search(page).press("Enter");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(button(page, "命令面板")).toBeFocused();
  await page.keyboard.press("Meta+k");
  await search(page).press("Escape");
  await expect(button(page, "命令面板")).toBeFocused();
  await run(page, "timeline 剪辑", "时间线");
  await expect(button(page, "添加字幕")).toBeVisible();
  await run(page, "收起", "收起侧边栏");
  await expect(button(page, "展开侧边栏")).toBeVisible();
  await run(page, "项目库", "返回项目库");
  await expect(page.getByRole("heading", { name: /我的项目/ })).toBeVisible();
  await run(page, "列车", "月光列车");
  await expect(button(page, "画布")).toBeVisible();
});

test("从全屏画布通过命令切换画布时保留未完成的自动保存", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 820 });
  await start(page);
  await button(page, "新建画布").click();
  await button(page, "添加节点").first().click();
  await button(page, "文本").click();
  const field = page.locator("aside textarea").first();
  await field.fill("画布二的故事");
  await run(page, "画布 1", "画布 1");
  await expect(page.locator(".react-flow__node")).toHaveCount(0);
  await run(page, "画布 2", "画布 2");
  await expect(page.locator(".react-flow__node")).toContainText("画布二的故事");
});

test("面板按页面提供快捷操作，也能跨页打开工作流并创建画布", async ({ page }) => {
  await start(page);
  await run(page, "timeline", "时间线");
  await expect(button(page, "添加字幕")).toBeVisible();
  await run(page, "添加字幕", "添加字幕");
  await expect(page.getByRole("textbox", { name: "字幕内容" })).toHaveValue("字幕文本");
  await run(page, "workflow", "工作流模板库");
  await button(page, "创建画布 故事构思").click();
  await expect(page.locator(".react-flow__node")).toHaveCount(3);
  await run(page, "框选", "开启框选工具");
  await expect(button(page, "框选工具")).toHaveAttribute("aria-pressed", "true");
  await run(page, "模板库", "工作流模板库");
  await button(page, "插入 角色设计").click();
  await expect(page.locator(".react-flow__node")).toHaveCount(6);
  await run(page, "batch", "批量生成");
  await expect(button(page, "参数预设")).toBeEnabled();
  await run(page, "参数预设", "视频参数预设");
  await expect(page.getByRole("textbox", { name: "预设名称" })).toBeFocused();
});
