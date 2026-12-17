import { chromium } from "playwright";
import assert from "node:assert/strict";
import { getDistance } from "ol/sphere.js";

const base = "http://127.0.0.1:8731/";
const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.setDefaultTimeout(12000);
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("response", (r) => {
  if (r.status() >= 400) errors.push(r.url());
});
const button = (name) => page.getByRole("button", { name, exact: true });
const snap = (name) =>
  page.screenshot({ path: "cache/circle-" + name + ".png" });
const readRadius = () => page.locator(".selection-radius").innerText();
const drag = async (x, y, toX, toY) => {
  await page.mouse.move(x, y);
  await page.waitForTimeout(120);
  await page.mouse.down();
  await page.mouse.move(toX, toY, { steps: 10 });
  await page.mouse.up();
  await page.locator(".tip").waitFor({ state: "hidden" });
};
const ready = async () => {
  await page.waitForSelector(".coverage-legend", { timeout: 120000 });
  await page.waitForTimeout(850);
};
try {
  await page.goto(base);
  await ready();
  await button("圆形选区").click();
  await page.mouse.click(880, 431);
  await page.mouse.move(940, 420);
  await page.getByTitle("撤销上一点").click();
  await page.keyboard.press("Escape");
  await ready();
  await button("圈画区域").click();
  await button("圆形").click();
  await page.mouse.click(880, 431);
  await page.mouse.move(1040, 431, { steps: 10 });
  const original = await readRadius();
  await snap("preview");
  await page.mouse.click(1040, 431);
  await button("开始部署测算").waitFor();
  assert.equal(await readRadius(), original);
  await button("编辑边界").click();
  await drag(1040, 431, 1060, 431);
  const radius = await readRadius();
  assert.notEqual(original, radius);
  await button("编辑边界").click();
  await drag(880, 431, 854, 453);
  assert.equal(await readRadius(), radius);
  const preview = await page.locator(".area .big").innerText();
  const post = page.waitForResponse(
    (r) => r.url() === base + "api/run" && r.request().method() === "POST",
  );
  await button("开始部署测算").click();
  const res = await post;
  const id = (await res.json()).id;
  console.log("test id", id);
  const ring = res.request().postDataJSON().ring;
  assert.equal(ring.length, 257);
  assert.deepEqual(ring[0], ring.at(-1));
  await ready();
  const plan = await (await page.request.get(base + "api/run/" + id)).json();
  assert.equal(plan.ring.length, ring.length);
  assert.equal(await page.locator(".area .big").innerText(), preview);
  const center = [ring[0][0], (ring[0][1] + ring[128][1]) / 2];
  const distances = plan.ring.map((p) => getDistance(center, p));
  assert(Math.max(...distances) - Math.min(...distances) < 0.01);
  assert(
    Math.abs((Math.PI * (distances[0] / 1000) ** 2) / plan.area - 1) < 0.002,
  );
  assert(
    plan.ids.length > 0 &&
      plan.stats[4].fixed >= 0 &&
      plan.stats[4].fixed <= 100,
  );
  console.log(
    "circle",
    center,
    distances[0],
    plan.area,
    plan.counts,
    plan.stats[4].fixed,
  );
  await snap("result");
  await button("等效圆").click();
  await page.waitForTimeout(400);
  assert.equal(await readRadius(), radius);
  await snap("discs");
  await button("覆盖轮廓").click();
  if (plan.counts[1]) {
    await button("时间轴").click();
    await page.getByLabel("卫星过境模拟").waitFor();
    await page.waitForTimeout(680);
    await snap("pass");
    await button("时间轴").click();
  }
  await button("测算记录").click();
  await button("查看示例区域").click();
  await ready();
  assert.equal(await page.locator(".selection-radius").count(), 0);
  await button("测算记录").click();
  const loaded = page.waitForResponse(
    (r) => r.url() === base + "api/run/" + id,
  );
  await page
    .locator(".record")
    .filter({ hasText: plan.area.toFixed(2) + " km²" })
    .first()
    .click();
  await loaded;
  await ready();
  assert.equal(await page.locator(".area .big").innerText(), preview);
  await button("编辑边界").click();
  await page
    .locator(".tip")
    .getByText(/拖动圆心/)
    .waitFor();
  await button("取消").click();
  const phone = await browser.newPage({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
  });
  phone.on("pageerror", (e) => errors.push(e.message));
  await phone.goto(base);
  await phone.waitForSelector(".coverage-legend");
  await phone.waitForTimeout(850);
  await phone.getByRole("button", { name: "圈画区域", exact: true }).tap();
  await phone.getByRole("button", { name: "圆形", exact: true }).tap();
  await phone.touchscreen.tap(175, 400);
  await phone.touchscreen.tap(260, 435);
  await phone.locator(".selection-radius").waitFor({ timeout: 6000 });
  assert(await phone.getByRole("button", { name: "开始部署测算" }).isEnabled());
  assert.equal(
    await phone.locator("main").evaluate((el) => el.scrollWidth),
    390,
  );
  await phone.screenshot({ path: "cache/circle-touch.png" });
  assert.deepEqual(errors, []);
  console.log(
    "Circle selection, editing, deployment, history and touch passed",
  );
} finally {
  await snap("last");
  await browser.close();
}
