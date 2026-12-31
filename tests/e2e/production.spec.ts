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

test("任务中心只操作筛选范围内的所选项，混合状态分开确认取消与恢复", async ({ page }) => {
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
  await expect(button(page, "批量恢复（0）")).toBeDisabled();
  await button(page, "批量取消（2）").click();
  await expect(page.getByRole("dialog")).toContainText("远端仍可能继续执行并计费");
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
  await button(page, "批量恢复（2）").click();
  await expect(page.getByRole("dialog")).not.toContainText("湖面近景");
  await expect(page.getByRole("dialog")).toContainText("2 个未受理的任务将重新排队，提交后可能计费");
  await button(page, "确认恢复").click();
  await expect(page.getByText("已恢复 2 个任务。")).toBeVisible();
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

test("中断后按远端 ID 恢复，批量操作跳过待确认任务，核对后才能继续", async ({ page }) => {
  await button(page, "任务").click();
  await button(page, "暂停派发").click();
  await button(page, "批量生成").click();
  await page.getByPlaceholder("例如：第一幕 · 夜景镜头").fill("中断恢复");
  await page.getByLabel("提示词 1").fill("海边");
  await page.getByLabel("生成份数").fill("3");
  await button(page, "创建批次并加入队列（3 个任务）").click();
  await expect(button(page, "删除批次")).toBeDisabled();

  // 模拟一次提交中断、一次旧版断线后自动排队和一次已知 ID 的查询失败。
  await page.waitForFunction(() => {
    const state = JSON.parse(localStorage.getItem("motion-rust.browser-mock.v1") ?? "null");
    return state?.jobs[state.projects[0].id]?.length === 3;
  });
  await page.evaluate(() => {
    const key = "motion-rust.browser-mock.v1";
    const state = JSON.parse(localStorage.getItem(key)!);
    const list = state.jobs[state.projects[0].id];
    for (const [i, job] of list.entries()) {
      job.prompt = ["断线甲", "断线乙", "查询失败"][i];
      job.status = ["submitting", "queued", "failed"][i];
      if (i === 1) {
        delete job.canRetry;
        delete job.sourceJobId;
        job.errorType = "network";
        job.errorMessage = "接收响应时断线";
      }
      job.remoteTaskId = i === 2 ? "remote-1" : null;
      job.attemptCount = 1;
      job._attempts = [{ id: job.id, attemptNo: 1, startedAt: job.createdAt,
        status: i === 0 ? "running" : "failed", providerJobId: job.remoteTaskId }];
    }
    localStorage.setItem(key, JSON.stringify(state));
  });
  await page.reload();
  await button(page, "打开项目 生产管理测试").click();
  await button(page, "批量生成").click();
  const card = page.locator("article");
  await expect(card).toContainText("待确认 2");
  await expect(card).toContainText("失败 1");
  await expect(button(page, "删除批次")).toBeDisabled();
  await button(page, "恢复（1）").click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("跳过待确认任务");
  await button(page, "恢复任务").click();
  await card.getByRole("button", { name: "查看任务" }).click();
  const rows = page.locator("tbody tr");
  await expect(rows.getByText("已完成")).toHaveCount(1);
  await expect(rows.getByText("待确认", { exact: true })).toHaveCount(2);
  await expect(page.getByRole("checkbox", { name: /全选/ })).toBeDisabled();
  await rows.filter({ hasText: "查询失败" }).getByRole("button", { name: "详情" }).click();
  await expect(dialog).toContainText("remote-1");
  await expect(dialog).toContainText("恢复原任务，未重新提交");
  await page.keyboard.press("Escape");

  const first = rows.filter({ hasText: "断线甲" });
  await first.getByRole("button", { name: "详情" }).click();
  await button(page, "重新生成").click();
  await expect(dialog).toContainText("原任务可能已受理并计费");
  await button(page, "返回").click();
  await button(page, "核对结果").click();
  await expect(button(page, "恢复查询")).toBeDisabled();
  const remote = dialog.getByLabel("远端任务 ID");
  await remote.fill("../other");
  await button(page, "恢复查询").click();
  await expect(dialog.getByRole("alert")).toContainText("请填写有效的远端任务 ID");
  await remote.fill("remote-1");
  await button(page, "恢复查询").click();
  await expect(dialog.getByRole("alert")).toContainText("已关联其他任务");
  await remote.fill("task:remote-2~v1");
  await button(page, "恢复查询").click();
  await expect(dialog).toContainText("task:remote-2~v1");
  await expect(dialog).toContainText("已完成");
  await page.keyboard.press("Escape");
  const second = rows.filter({ hasText: "断线乙" });
  await second.getByRole("button", { name: "详情" }).click();
  await button(page, "核对结果").click();
  await dialog.getByRole("checkbox").check();
  await button(page, "结束原任务").click();
  await expect(dialog).toContainText("已取消");
  await expect(dialog).toContainText("用户已向服务商确认未受理");
  await page.keyboard.press("Escape");
  await expect(second.getByRole("button", { name: "恢复任务" })).toBeEnabled();
  await expect(rows).toHaveCount(3);
});

test("取消已受理任务后按原 ID 继续查询，重启后只登记一份素材", async ({ page }) => {
  await page.evaluate(() => { window.__MOTION_MOCK_JOB_MS__ = 60_000; });
  await button(page, "批量生成").click();
  await page.getByPlaceholder("例如：第一幕 · 夜景镜头").fill("停止跟踪");
  await page.getByLabel("提示词 1").fill("雨中的松林");
  await button(page, "创建批次并加入队列（1 个任务）").click();
  await button(page, "任务").click();
  const rows = page.locator("tbody tr");
  await expect(rows).toContainText("生成中");
  await button(page, "取消任务").click();
  await button(page, "确认取消").click();
  await expect(rows).toContainText("已取消");
  await button(page, "恢复任务").click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("不会重新提交");
  await expect(dialog).not.toContainText("重新排队");
  await button(page, "确认恢复").click();
  await page.waitForFunction(() => {
    const state = JSON.parse(localStorage.getItem("motion-rust.browser-mock.v1") ?? "null");
    return state?.jobs[state.projects[0].id]?.[0]?.attemptCount === 2;
  });
  const remoteId = await page.evaluate(() => {
    const key = "motion-rust.browser-mock.v1";
    const state = JSON.parse(localStorage.getItem(key)!);
    const job = state.jobs[state.projects[0].id][0];
    job._duration = 0;
    localStorage.setItem(key, JSON.stringify(state));
    return job._attempts[0].providerJobId;
  });
  await page.reload();
  await button(page, "打开项目 生产管理测试").click();
  await button(page, "任务").click();
  await expect(rows).toContainText("已完成");
  await button(page, "详情").click();
  await expect(dialog).toContainText("尝试 2 次");
  await expect(dialog.getByText(remoteId, { exact: true })).toHaveCount(3);
  await expect.poll(() => page.evaluate(() => {
    const state = JSON.parse(localStorage.getItem("motion-rust.browser-mock.v1")!);
    return state.assets[state.projects[0].id]?.length;
  })).toBe(1);
});

test("重新生成须确认计费，创建独立任务并保留双向关联", async ({ page }) => {
  await button(page, "批量生成").click();
  await page.getByPlaceholder("例如：第一幕 · 夜景镜头").fill("独立生成");
  await page.getByLabel("提示词 1").fill("山谷中的溪流");
  await button(page, "创建批次并加入队列（1 个任务）").click();
  await page.locator("article").getByRole("button", { name: "查看任务" }).click();
  const rows = page.locator("tbody tr");
  await expect(rows).toContainText("已完成");
  await button(page, "暂停派发").click();
  await button(page, "详情").click();
  await button(page, "重新生成").click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("可能再次计费");
  await button(page, "返回").click();
  await expect(dialog.getByRole("button", { name: /^新任务 / })).toHaveCount(0);
  await button(page, "重新生成").click();
  await button(page, "确认重新生成").click();
  await expect(dialog).toContainText("排队中");
  await dialog.getByRole("button", { name: /^原任务 / }).click();
  await expect(dialog).toContainText("已完成");
  await dialog.getByRole("button", { name: /^新任务 / }).click();
  await expect(dialog).toContainText("尝试 0 次");
  await page.keyboard.press("Escape");
  await expect(rows).toHaveCount(1);
  await button(page, "清除批次筛选").click();
  await expect(rows).toHaveCount(2);
  await expect(rows.getByText("山谷中的溪流")).toHaveCount(2);
  await button(page, "批量生成").click();
  await button(page, "删除批次").click();
  await dialog.getByRole("button", { name: "删除批次" }).click();
  await button(page, "任务").click();
  await expect(rows).toHaveCount(2);
  await expect(rows.filter({ hasText: "来自任务" })).toContainText("排队中");
});
