import { expect, test, type Page } from "@playwright/test";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

async function choose(page: Page, name: string, option: string) {
  await page.getByRole("combobox", { name, exact: true }).click();
  await page.getByRole("option", { name: option, exact: true }).click();
}

test.use({ viewport: { width: 1024, height: 700 } });

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await button(page, "新建项目").first().click();
  await page.getByPlaceholder("例如：城市夜景短片").fill("生产管理测试");
  await button(page, "创建并打开").click();
});

test("视频参数预设可命名、保存、跨页面复用和删除，提示词不受影响", async ({ page }) => {
  await button(page, "批量生成").click();
  await choose(page, "时长", "8s");
  await choose(page, "画幅", "9:16");
  await button(page, "参数预设").click();
  const name = page.getByRole("textbox", { name: "预设名称" });
  await name.fill("  竖屏短片  ");
  await name.press("Enter");
  await expect(page.getByText("竖屏短片", { exact: true })).toBeVisible();
  await name.fill("竖屏短片");
  await expect(button(page, "保存预设")).toBeDisabled();
  await expect(page.getByRole("alert")).toContainText("预设名称已存在");
  await page.keyboard.press("Escape");

  await button(page, "任务").click();
  await button(page, "批量生成").click();
  await page.getByLabel("提示词 1").fill("光线穿过窗户");
  await button(page, "参数预设").click();
  await button(page, "应用").click();
  await expect(page.getByRole("combobox", { name: "时长" })).toHaveText("8s");
  await expect(page.getByRole("combobox", { name: "画幅" })).toHaveText("9:16");
  await expect(page.getByLabel("提示词 1")).toHaveValue("光线穿过窗户");

  await button(page, "画布").click();
  await page
    .getByRole("button", { name: /^打开画布 / })
    .first()
    .click();
  await button(page, "添加节点").first().click();
  await button(page, "视频生成").click();
  await page.getByLabel("生成提示词", { exact: true }).fill("晨间人像");
  await button(page, "参数预设").click();
  await button(page, "应用").click();
  await expect(page.getByRole("combobox", { name: "视频时长" })).toHaveText("8 秒");
  await expect(page.getByRole("combobox", { name: "视频画幅" })).toHaveText("9:16");
  await expect(page.getByLabel("生成提示词", { exact: true })).toHaveValue("晨间人像");

  await button(page, "参数预设").click();
  await button(page, "删除预设 竖屏短片").click();
  await button(page, "返回").click();
  await button(page, "删除预设 竖屏短片").click();
  await button(page, "确认删除").click();
  await page.keyboard.press("Escape");
  await button(page, "参数预设").click();
  await expect(page.getByText("我的预设 · 0")).toBeVisible();
});

test("任务中心只操作筛选范围内的所选项，混合状态分开确认取消与重试", async ({ page }) => {
  await button(page, "任务").click();
  await button(page, "暂停派发").click();
  await expect(button(page, "继续派发")).toBeVisible();
  await button(page, "批量生成").click();
  await page.getByPlaceholder("例如：第一幕 · 夜景镜头").fill("第二场");
  await page.getByLabel("提示词 1").fill("山间远景");
  await page.getByLabel("生成份数").fill("2");
  await button(page, "添加提示词行").click();
  await page.getByLabel("提示词 2").fill("湖面近景");
  await button(page, "创建批次并加入队列（3 个任务）").click();
  await page.locator("article").getByRole("button", { name: "查看任务" }).click();
  await expect(button(page, "清除批次筛选")).toBeVisible();
  const rows = page.locator("tbody tr");
  const selectAll = page.getByRole("checkbox", { name: /全选/ });
  await expect(rows).toHaveCount(3);
  await rows.first().getByRole("checkbox").check();
  await expect(selectAll).toHaveJSProperty("indeterminate", true);
  await page.getByRole("searchbox").fill("山间");
  await expect(rows).toHaveCount(2);
  await expect(page.getByRole("group", { name: "批量操作" })).toHaveCount(0);
  await selectAll.check();
  await expect(button(page, "批量重试（0）")).toBeDisabled();
  await button(page, "批量取消（2）").click();
  await expect(page.getByRole("dialog")).toContainText("仍可能计费");
  await page.keyboard.press("Escape");
  await expect(rows.getByText("排队中")).toHaveCount(2);
  await button(page, "批量取消（2）").click();
  await button(page, "确认取消").click();
  await expect(page.getByText("已请求取消 2 个任务。")).toBeVisible();
  await button(page, "清空搜索").click();
  await expect(rows.getByText("已取消")).toHaveCount(2);
  await expect(rows.filter({ hasText: "湖面近景" })).toContainText("排队中");

  await selectAll.check();
  await expect(button(page, "批量取消（1）")).toBeEnabled();
  await button(page, "批量重试（2）").click();
  await expect(page.getByRole("dialog")).not.toContainText("湖面近景");
  await expect(page.getByRole("dialog")).toContainText("可能再次计费");
  await button(page, "确认重试").click();
  await expect(page.getByText("2 个任务已重新排队。")).toBeVisible();
  await expect(rows.getByText("排队中")).toHaveCount(3);
  await expect(page.getByText("已选 1 个任务")).toBeVisible();
  await button(page, "清空选择").click();
  await button(page, "继续派发").click();
  await expect(rows.getByText("已完成")).toHaveCount(3, { timeout: 15000 });
  await expect(selectAll).toBeDisabled();
});

test("确认期间完成的任务不会被误报为已取消", async ({ page }) => {
  // Mock 并发为 2，暂停派发时第 3 个任务仍会保留在队列里。
  await page.evaluate(() => {
    window.__MOTION_MOCK_JOB_MS__ = 3000;
  });
  await button(page, "批量生成").click();
  await page.getByPlaceholder("例如：第一幕 · 夜景镜头").fill("实时更新");
  await page.getByLabel("提示词 1").fill("屋檐落雨");
  await page.getByLabel("生成份数").fill("3");
  await button(page, "创建批次并加入队列（3 个任务）").click();
  await button(page, "任务").click();
  const rows = page.locator("tbody tr");
  await expect(rows.getByText("生成中")).toHaveCount(2);
  await button(page, "暂停派发").click();
  await page.getByRole("checkbox", { name: /全选/ }).check();
  await button(page, "批量取消（3）").click();
  await expect(rows.getByText("已完成")).toHaveCount(2, { timeout: 10000 });
  await button(page, "确认取消").click();
  await expect(page.getByRole("alert")).toContainText("已请求取消 1 个任务，另有 2 个未处理");
  await page.getByText("查看未处理原因").click();
  await expect(page.getByText(/任务状态已变化/)).toHaveCount(2);
  await expect(rows.getByText("已取消")).toHaveCount(1);
  await expect(rows.getByText("已完成")).toHaveCount(2);
});
