import { expect, test, type Page } from "@playwright/test";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const checkbox = (page: Page, name: string) => page.getByRole("checkbox", { name, exact: true });

async function createProject(page: Page) {
  await button(page, "新建项目").first().click();
  await page.getByPlaceholder("例如：城市夜景短片").fill("素材迁移");
  await button(page, "创建并打开").click();
}

test("素材多选、版本对比、分组、收藏与图片剪辑", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 700 });
  await page.goto("/");
  await createProject(page);
  await button(page, "素材").click();
  const chooser = page.waitForEvent("filechooser");
  await button(page, "导入素材").click();
  const buffer = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
  await (await chooser).setFiles(["片头初稿", "片头终稿", "片尾"].map((name) => ({ name: name + ".png", mimeType: "image/png", buffer })));
  await expect(page.getByRole("article")).toHaveCount(3);
  await checkbox(page, "选择 片头初稿").check();
  await expect(button(page, "版本对比")).toBeDisabled();
  await checkbox(page, "选择 片头终稿").check();
  await button(page, "版本对比").click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "片头终稿" })).toBeVisible();
  await expect(dialog.locator("img[src^='blob:']")).toHaveCount(2);
  await page.keyboard.press("Escape");
  await button(page, "批量导出").click();
  await expect(dialog.getByRole("listitem")).toHaveCount(2);
  await expect(button(page, "选择保存位置")).toBeDisabled();
  await button(page, "取消").click();
  await button(page, "收藏选中").click();
  await expect(button(page, "取消收藏")).toBeVisible();
  await button(page, "设置分组").click();
  await dialog.getByRole("combobox", { name: "分组名称" }).fill("片头");
  await button(page, "确认分组").click();
  await expect(page.getByText("已将 2 个素材移入「片头」")).toBeVisible();
  await button(page, "列表视图").click();
  await button(page, "仅看收藏").click();
  await expect(page.getByRole("article")).toHaveCount(2);
  await button(page, "收藏 片头初稿").click();
  await expect(page.getByRole("article")).toHaveCount(1);
  await button(page, "加入时间线").click();
  await expect(page.getByText(/已将「片头终稿」添加到时间线/)).toBeVisible();
  await button(page, "时间线").click();
  await expect(page.getByRole("region", { name: "时间线轨道" }).getByRole("button", { name: "片头终稿" })).toBeVisible();
  await button(page, "素材").click();
  await expect(button(page, "收藏 片头终稿")).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("combobox", { name: "筛选分组" }).click();
  await page.getByRole("option", { name: "片头", exact: true }).click();
  await expect(page.getByRole("article")).toHaveCount(2);
  await checkbox(page, "全选可见素材").check();
  await button(page, "设置分组").click();
  await button(page, "移出分组").click();
  await expect(page.getByRole("article")).toHaveCount(3);
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("项目库提供备份和恢复入口，浏览器模拟不写系统文件", async ({ page }) => {
  await page.goto("/");
  await button(page, "从备份恢复").click();
  await expect(button(page, "选择备份文件夹")).toBeDisabled();
  await page.keyboard.press("Escape");
  await createProject(page);
  await button(page, "所有项目").click();
  await button(page, "备份项目 素材迁移").click();
  await expect(page.getByRole("dialog").getByText(/供应商配置、密钥/)).toBeVisible();
  await expect(button(page, "选择保存位置")).toBeDisabled();
  await button(page, "取消").click();
  await expect(button(page, "打开项目 素材迁移")).toBeVisible();
});
