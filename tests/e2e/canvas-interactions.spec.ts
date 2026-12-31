import { expect, test, type Locator, type Page } from "@playwright/test";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

async function start(page: Page) {
  await page.goto("/");
  await button(page, "新建项目").first().click();
  await page.getByPlaceholder("例如：城市夜景短片").fill("画布工作流");
  await button(page, "创建并打开").click();
  await expect(button(page, "工作流模板库")).toBeVisible();
}

async function frame(item: Locator) {
  await expect(item).toBeVisible();
  return (await item.boundingBox())!;
}

async function drag(page: Page, x: number, y: number, endX: number, endY: number) {
  await page.mouse.move(x, y);
  await page.mouse.down();
  // 先越过 React Flow 的拖动阈值，再测量水平方向吸附。
  await page.mouse.move(x, y + 2);
  await page.mouse.move(endX, endY, { steps: 12 });
}

test("拖动吸附显示辅助线，松手保留坐标，支持撤销、关闭吸附与临时绕过", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 700 });
  await start(page);
  await button(page, "新建画布").click();
  const pane = page.locator(".react-flow__pane");
  const nodes = page.locator(".react-flow__node");
  for (const position of [{ x: 60, y: 170 }, { x: 160, y: 350 }]) {
    await pane.dblclick({ position });
    await button(page, "文本").click();
  }
  const first = await frame(nodes.first());
  const second = await frame(nodes.last());
  const magnet = button(page, "节点吸附");
  await expect(magnet).toHaveAttribute("aria-pressed", "true");
  for (const mode of ["on", "off", "alt"]) {
    if (mode === "off") await magnet.click();
    if (mode === "alt") {
      await page.keyboard.press("s");
      await expect(magnet).toHaveAttribute("aria-pressed", "true");
      await page.keyboard.down("Alt");
    }
    await drag(page, second.x + 25, second.y + 35, first.x + 28, second.y + 35);
    await expect(page.locator(".canvas-guides line")).toHaveCount(mode === "on" ? 1 : 0);
    await page.mouse.up();
    if (mode === "alt") await page.keyboard.up("Alt");
    await expect(page.locator(".canvas-guides")).toHaveCount(0);
    await expect.poll(async () => (await frame(nodes.last())).x).toBeCloseTo(first.x + (mode === "on" ? 0 : 3), 0);
    await button(page, "撤销").click();
    await expect.poll(async () => (await frame(nodes.last())).x).toBeCloseTo(second.x, 0);
  }
  await expect(page.getByLabel("搜索画布节点")).toBeInViewport({ ratio: 1 });
});

test("框选保存分组和内部连线，工作流可插入、撤销、跨画布复用及管理", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 820 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await start(page);
  await button(page, "用故事构思模板创建画布").click();
  const nodes = page.locator(".react-flow__node");
  const edges = page.locator(".react-flow__edge");
  await expect(nodes).toHaveCount(3);
  await expect(edges).toHaveCount(2);
  await expect.poll(async () => (await frame(nodes.first())).y).toBeGreaterThan(150);
  const a = await frame(nodes.first());
  const b = await frame(nodes.nth(1));
  await button(page, "框选工具").click();
  await drag(page, a.x - 10, a.y - 12, b.x + b.width + 10, b.y + b.height + 12);
  await page.mouse.up();
  await expect(page.locator(".react-flow__node.selected")).toHaveCount(2);
  await page.keyboard.press("Escape");
  await expect(button(page, "框选工具")).toHaveAttribute("aria-pressed", "false");
  await button(page, "编组").click();
  await button(page, "保存为工作流").click();
  await expect(page.getByText("3 个节点 · 1 条连线")).toBeVisible();
  await page.getByLabel("工作流名称").fill("故事草稿");
  await button(page, "保存工作流").click();
  await button(page, "工作流模板库").click();
  await button(page, "插入 故事草稿").click();
  await expect(nodes).toHaveCount(7);
  await expect(edges).toHaveCount(3);
  await expect(page.locator(".react-flow__node.selected")).toBeInViewport({ ratio: .9 });
  await button(page, "撤销").click();
  await expect(nodes).toHaveCount(4);
  await expect(edges).toHaveCount(2);
  await button(page, "重做").click();
  await expect(nodes).toHaveCount(7);
  await button(page, "返回画布库").click();
  await button(page, "工作流模板库").click();
  await button(page, "重命名 故事草稿").click();
  await page.getByLabel("工作流名称").fill("分组故事");
  await button(page, "保存").click();
  await page.getByLabel("搜索工作流").fill("分组故事");
  await button(page, "创建画布 分组故事").click();
  await expect(nodes).toHaveCount(3);
  await expect(edges).toHaveCount(1);
  await page.locator(".react-flow__node-group").click({ position: { x: 15, y: 15 } });
  await button(page, "取消编组").click();
  await expect(nodes).toHaveCount(2);
  await expect(edges).toHaveCount(1);
  await button(page, "工作流模板库").click();
  await button(page, "删除 分组故事").click();
  await button(page, "确认删除").click();
  await expect(button(page, "插入 分组故事")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(nodes).toHaveCount(2);
});

test("大图模式按视口框选与复用工作流，不加载整张画布", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 820 });
  await start(page);
  await button(page, "新建画布").click();
  await button(page, "压测").click();
  await expect(page.getByText(/100,000 节点/)).toBeVisible({ timeout: 20000 });
  await page.keyboard.press("Control+k");
  const command = page.getByRole("combobox", { name: "搜索命令" });
  await command.fill("工作流模板库");
  await command.press("Enter");
  await button(page, "插入 角色设计").click();
  const cards = page.locator(".large-node");
  await expect(page.getByText(/100,003 节点/)).toBeVisible();
  await expect(cards.filter({ hasText: "旅人" }).first()).toBeVisible();
  await expect(page.locator(".canvas-stage svg path[marker-end]")).toHaveCount(2);
  const first = await frame(cards.filter({ hasText: "角色" }).filter({ hasText: "旅人" }));
  const second = await frame(cards.filter({ hasText: "深色短发" }));
  await button(page, "框选工具").click();
  await drag(page, first.x - 5, first.y - 20, second.x + second.width + 5, second.y + second.height + 5);
  await page.mouse.up();
  await button(page, "保存为工作流").click();
  await expect(page.getByText("2 个节点 · 1 条连线")).toBeVisible();
  await page.getByLabel("工作流名称").fill("大图角色");
  await button(page, "保存工作流").click();
  await button(page, "撤销").click();
  await expect(page.getByText(/100,000 节点/)).toBeVisible();
  await button(page, "工作流模板库").click();
  await button(page, "插入 大图角色").click();
  await expect(page.getByText(/100,002 节点/)).toBeVisible();
  await expect(page.locator(".canvas-stage svg path[marker-end]")).toHaveCount(1);
  expect(await cards.count()).toBeLessThanOrEqual(600);
});

test("十万节点图在远景保存完整工作流，撤销删除时恢复屏幕外的两条连线", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 820 });
  await start(page);
  await button(page, "新建画布").click();
  await button(page, "压测").click();
  await expect(page.getByText(/100,000 节点/)).toBeVisible({ timeout: 20000 });
  await button(page, "工作流模板库").click();
  await button(page, "插入 角色设计").click();
  const edges = page.locator(".canvas-stage svg path[marker-end]");
  await expect(page.getByText(/100,003 节点/)).toBeVisible();
  await expect(edges).toHaveCount(2);
  for (let i = 0; i < 6; i++) await button(page, "缩小画布").click();
  await expect(edges).toHaveCount(0);
  await button(page, "保存为工作流").click();
  await expect(page.getByText("3 个节点 · 2 条连线")).toBeVisible();
  await button(page, "取消").click();

  // 放大至工作流只有中间的图片生成节点可见，删除后再撤销。
  for (let i = 0; i < 12; i++) await button(page, "放大画布").click();
  const cards = page.locator(".large-node").filter({ hasNotText: /节点 \d+/ });
  await expect(cards).toHaveCount(1);
  await expect(cards.first()).toContainText("深色短发");
  await expect(edges).toHaveCount(0);
  await button(page, "删除选中").click();
  await expect(page.getByText(/100,002 节点/)).toBeVisible();
  await button(page, "撤销").click();
  await expect(page.getByText(/100,003 节点/)).toBeVisible();
  for (let i = 0; i < 6; i++) await button(page, "缩小画布").click();
  await expect(edges).toHaveCount(2);
});
