import { expect, test, type Page } from "@playwright/test";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

test("新建项目可恢复默认位置，取消后不会沿用上次选择", async ({ page }) => {
  await page.goto("/");
  await button(page, "新建项目").click();
  const dialog = page.getByRole("dialog", { name: "新建项目" });
  const location = dialog.getByRole("textbox", { name: "项目位置" });
  await expect(location).toHaveValue("/browser-mock/projects");
  await expect(location).toHaveJSProperty("readOnly", true);
  await expect(dialog.getByText("项目画幅")).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: /^画幅 / })).toHaveCount(0);

  await button(page, "选择文件夹").click();
  await expect(location).toHaveValue("/browser-mock/Movies");
  await button(page, "恢复默认").click();
  await expect(location).toHaveValue("/browser-mock/projects");

  await button(page, "选择文件夹").click();
  await expect(location).toHaveValue("/browser-mock/Movies");
  await button(page, "取消").click();
  await button(page, "新建项目").click();
  await expect(location).toHaveValue("/browser-mock/projects");
});

test("自选位置创建的项目沿用默认画幅，改名和修改画幅后目录不变", async ({ page }) => {
  await page.goto("/");
  await button(page, "设置").click();
  await button(page, "默认画幅 9:16").click();
  await expect(button(page, "默认画幅 9:16")).toHaveAttribute("aria-pressed", "true");
  await button(page, "返回项目库").click();

  await button(page, "新建项目").click();
  const name = page.getByRole("textbox", { name: /项目名称/ });
  await name.fill("城市夜景");
  await button(page, "选择文件夹").click();
  await button(page, "创建并打开").click();
  await button(page, "所有项目").click();

  await button(page, "编辑项目").click();
  const edit = page.getByRole("dialog", { name: "编辑项目" });
  const path = edit.getByText("/browser-mock/Movies/城市夜景");
  await expect(path).toBeVisible();
  await expect(button(page, "画幅 9:16")).toHaveAttribute("aria-pressed", "true");
  await name.fill("夜景短片");
  await button(page, "画幅 1:1").click();
  await button(page, "保存").click();
  await expect(button(page, "打开项目 夜景短片")).toBeVisible();
  await button(page, "编辑项目").click();
  await expect(path).toBeVisible();
  await expect(button(page, "画幅 1:1")).toHaveAttribute("aria-pressed", "true");
});

test("自选位置重名时可在原弹窗重试，删除提示说明保留文件", async ({ page }) => {
  await page.goto("/");
  const name = page.getByRole("textbox", { name: /项目名称/ });
  for (let attempt = 0; attempt < 2; attempt++) {
    await button(page, "新建项目").click();
    await name.fill("片头");
    await button(page, "选择文件夹").click();
    await button(page, "创建并打开").click();
    if (attempt === 0) await button(page, "所有项目").click();
  }
  const dialog = page.getByRole("dialog", { name: "新建项目" });
  await expect(dialog.getByRole("alert")).toContainText("同名");
  await expect(name).toHaveValue("片头");
  await expect(dialog.getByRole("textbox", { name: "项目位置" })).toHaveValue("/browser-mock/Movies");
  await name.fill("片尾");
  await name.press("Enter");
  await button(page, "所有项目").click();
  await page.getByRole("article").filter({ hasText: "片尾" }).getByRole("button", { name: "删除项目" }).click();
  await expect(page.getByRole("dialog", { name: "删除项目" })).toContainText("会保留");
});
