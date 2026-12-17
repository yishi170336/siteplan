import { chromium } from "playwright";
import assert from "node:assert/strict";
import fs from "node:fs";
const browser = await chromium.launch({
  channel: "chrome",
  headless: true,
  args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.setDefaultTimeout(20000);
await page.addInitScript(() => {
  const proto = CanvasRenderingContext2D.prototype;
  const curve = proto.quadraticCurveTo;
  proto.quadraticCurveTo = function (...args) {
    if (this.canvas.classList.contains("overlay"))
      window.drawnContours = (window.drawnContours ?? 0) + 1;
    return curve.apply(this, args);
  };
  const stroke = proto.stroke,
    arc = proto.arc,
    begin = proto.beginPath;
  proto.beginPath = function (...args) {
    this.rings = 0;
    return begin.apply(this, args);
  };
  proto.arc = function (x, y, r, ...args) {
    if (r > 20 && this.canvas.classList.contains("overlay")) this.rings++;
    return arc.call(this, x, y, r, ...args);
  };
  proto.stroke = function (...args) {
    if (this.rings > 1)
      window.drawnOutlines = Math.max(window.drawnOutlines || 0, this.rings);
    return stroke.apply(this, args);
  };
});
const failures = [],
  outside = [];
page.on("pageerror", (e) => {
  console.log("ERROR", e.message, e.stack?.slice(0, 220));
  failures.push(e.message);
});
page.on("console", (m) => {
  if (m.type() === "error") failures.push(m.text().slice(0, 320));
});
page.on("response", (r) => {
  if (r.status() >= 400) failures.push(r.status() + " " + r.url());
});
await page.route("**/*", (r) => {
  const u = r.request().url();
  if (u.startsWith("http://127.0.0.1:8731/api/monitor/"))
    failures.push("Unexpected device polling: " + u);
  if (!u.startsWith("http://127.0.0.1:8731/") && !/^(data:|blob:)/.test(u)) {
    outside.push(u);
    return r.abort();
  }
  return r.continue();
});
const snap = async (n) => page.screenshot({ path: "cache/" + n + ".png" });
const btn = (name) => page.getByRole("button", { name, exact: true });
try {
  await page.goto("http://127.0.0.1:8731/", { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".coverage-legend", { timeout: 100000 });
  assert.equal(await page.title(), "站点部署测算");
  assert.equal(await page.locator("header h1").innerText(), "站点部署测算");
  await page.waitForTimeout(3400);
  await snap("home");
  console.log("page", (await page.locator("aside").innerText()).slice(0, 220));
  if (process.argv.includes("quick")) process.exit(0);
  const demo = await (
    await page.request.get("http://127.0.0.1:8731/api/run/demo")
  ).json();
  assert.equal(await btn("覆盖轮廓").getAttribute("aria-pressed"), "true");
  assert(await page.evaluate(() => window.drawnContours > 10));
  if (demo.optimization?.packing) {
    assert(demo.boundary.airGain > 0);
    const switcher = page.getByRole("group", { name: "机动补缺对比" });
    const buttons = switcher.getByRole("button");
    const displayed = async () =>
      parseFloat(await page.locator(".legend-head strong").innerText());
    await btn("覆盖筛选").click();
    await buttons.first().click();
    assert(Math.abs(await displayed() - demo.decision.stages.groundCoverage[4]) < 0.06);
    await buttons.last().click();
    assert(Math.abs(await displayed() - demo.stats[4].fixed) < 0.06);
    await btn("覆盖筛选").click();
    await page.waitForTimeout(600);
    await snap("stages-coverage");
  }
  await page.locator(".fringe-toggle").click();
  await page.waitForTimeout(880);
  await snap("boundary");
  assert.equal(
    await page.locator(".fringe-toggle").getAttribute("aria-pressed"),
    "true",
  );
  await page.locator(".fringe-toggle").click();
  await btn("等效圆").click();
  await page.waitForTimeout(650);
  await snap("stages-discs");
  assert.equal(await page.evaluate(() => window.drawnOutlines), demo.counts[0]);
  assert(
    !/任务覆盖|门限|终端发射预警|点波束观测/.test(
      await page.locator("aside").innerText(),
    ),
  );
  assert.equal(await page.locator(".numbers img.station-icon").count(), 3);
  await page.evaluate(() => {
    window.drawnContours = 0;
  });
  await btn("覆盖筛选").click();
  await page.getByLabel("采集频窗").selectOption("0");
  await page.waitForTimeout(320);
  assert.equal(
    await page.evaluate(() => window.drawnContours),
    0,
    "The equal-area view must not render the green field",
  );
  await page.getByLabel("采集频窗").selectOption("4");
  await btn("覆盖筛选").click();
  const summary = await page.locator(".overall b").innerText();
  const sats = demo.nodes.filter((n) => n.kind === "sat");
  if (sats.length) {
    await btn("过境对比").click();
    const panel = page.getByLabel("过境覆盖对比");
    await panel.waitFor();
    const slider = page.getByLabel("本次过境时刻");
    const peak = +(await slider.inputValue());
    const N = demo.weights.length,
      stride = Math.ceil(N / 8);
    const base = Buffer.from(demo.frames.frames, "base64");
    const masks = sats
      .filter((n) => n.ticks.includes(peak))
      .map((n) =>
        Buffer.from(n.extra, "base64").subarray(n.ticks.indexOf(peak) * stride),
      );
    assert(masks.length);
    let without = 0,
      withSat = 0;
    for (let i = 0; i < N; i++) {
      const has = base[(peak % 12) * N + i] & 1;
      if (has) without += demo.weights[i];
      if (has || masks.some((bytes) => (bytes[i >> 3] >> (i % 8)) & 1))
        withSat += demo.weights[i];
    }
    const rates = (await panel.locator(".pass-switch b").allTextContents()).map(
      parseFloat,
    );
    assert(Math.abs(without * 100 - rates[0]) < 0.051);
    assert(Math.abs(withSat * 100 - rates[1]) < 0.051);
    console.log(
      "satellite",
      peak,
      without,
      withSat,
      (withSat - without) * demo.area,
    );
    await panel.locator(".pass-switch button").first().click();
    assert.equal(+(await slider.inputValue()), peak);
    assert.equal(await page.locator(".orbit-inset").count(), 0);
    await panel.locator(".pass-switch button").last().click();
    await page.getByTitle("下一次过境").click();
    assert.notEqual(+(await slider.inputValue()), peak);
    await page.getByTitle("退出卫星对比").click();
    assert.equal(await btn("等效圆").getAttribute("aria-pressed"), "true");
    assert.equal(summary, await page.locator(".overall b").innerText());
  }
  await btn("覆盖轮廓").click();
  assert.equal(await btn("覆盖轮廓").getAttribute("aria-pressed"), "true");
  assert.equal(summary, await page.locator(".overall b").innerText());
  assert.equal(await btn("等效圆").getAttribute("aria-pressed"), "false");
  await btn("覆盖筛选").click();
  const rate = page.locator(".legend-head strong");
  if (demo.decision.stages.backbone > 0) {
    await page.getByLabel("覆盖时段").selectOption("core");
    assert(
      Math.abs(
        parseFloat(await rate.innerText()) -
          demo.decision.stages.backboneCoverage[4],
      ) < 0.051,
    );
    await page.getByLabel("覆盖时段").selectOption("day");
  } else {
    assert.equal(
      await page.getByLabel("覆盖时段").locator('option[value="core"]').count(),
      0,
    );
  }
  assert(
    Math.abs(parseFloat(await rate.innerText()) - demo.stats[4].fixed) < 0.051,
  );
  await page.getByTitle("图层管理").click();
  const airLayer = page
    .locator(".layer-pop")
    .getByRole("button", { name: "无人机", exact: true });
  await airLayer.click();
  assert(
    Math.abs(
      parseFloat(await rate.innerText()) -
        demo.decision.stages.groundCoverage[4],
    ) < 0.06,
  );
  await airLayer.click();
  assert(
    Math.abs(parseFloat(await rate.innerText()) - demo.stats[4].fixed) < 0.06,
  );
  await page.getByTitle("图层管理").click();
  assert.equal(await btn("采集状态").count(), 0);
  if (!(await page.getByLabel("采集频窗").isVisible()))
    await btn("覆盖筛选").click();
  await page.getByLabel("采集频窗").selectOption("5");
  assert(
    Math.abs(parseFloat(await rate.innerText()) - demo.stats[5].fixed) < 0.051,
  );
  await page.getByLabel("采集频窗").selectOption("4");
  await btn("时间轴").click();
  if (sats.length) {
    const sim = page.getByLabel("仿真时间", { exact: true }),
      inset = page.getByLabel("卫星过境模拟");
    await page.getByLabel("仿真日期").selectOption("0");
    // An orbit can end while another is still visible. Check the network
    // inset against the union of passes and the individual icon separately.
    const ticks = new Set(sats.flatMap((n)=>n.ticks));
    const start = [...ticks].sort((a,b)=>a-b).find(t=>t>0 && t<8640 && !ticks.has(t-1) && ticks.has(t+11));
    assert(start);
    const sat=sats.find(n=>n.ticks.includes(start));
    const lo = start*10;
    let hi=lo+10;
    while(ticks.has(hi/10)) hi+=10;
    await sim.fill(String(lo / 10 - 1));
    assert.equal(await inset.count(), 0);
    await btn("跳至下次过境").click();
    assert.equal(+(await sim.inputValue()), lo / 10);
    await inset.waitFor();
    assert.equal(await page.locator(".sat-hatch").count(), 1);
    const icon = inset.locator("[data-station='" + sat.id + "']");
    const from = await icon.getAttribute("x");
    await btn("播放").click();
    await page.waitForTimeout(600);
    await btn("暂停").click();
    assert.notEqual(await icon.getAttribute("x"), from);
    await snap("satellite-playback");
    const stopped = await sim.inputValue();
    await btn("过境对比").click();
    assert.equal(await page.getByLabel("本次过境时刻").inputValue(), stopped);
    await page.getByTitle("退出卫星对比").click();
    await sim.fill(String(hi / 10 - 1));
    await inset.waitFor();
    await sim.fill(String(hi / 10));
    assert.equal(await inset.count(), 0);
    assert.equal(await page.locator(".sat-hatch").count(), 0);
    await sim.fill(String(lo / 10 + 1));
    await page.getByLabel("采集频窗").selectOption("2");
    assert.equal(await inset.count(), 0);
    await page.getByLabel("采集频窗").selectOption("4");
    await page.getByTitle("图层管理").click();
    const satLayer = page
      .locator(".layer-pop")
      .getByRole("button", { name: /卫星|天基/ })
      .first();
    await satLayer.click();
    assert.equal(await inset.count(), 0);
    await satLayer.click();
    await inset.waitFor();
    await page.getByTitle("图层管理").click();
    assert.equal(summary, await page.locator(".overall b").innerText());
  }
  await page.getByLabel("仿真日期").selectOption("6");
  assert.equal(await page.getByLabel("覆盖时段").inputValue(), "now");
  await page.getByLabel("仿真日期").selectOption("0");
  await page.getByLabel("覆盖时段").selectOption("day");
  for (const [index, kind] of ["ground", "sat", "uav"].entries()) {
    await page.locator(".numbers button").nth(index).click();
    if (!demo.counts[index]) {
      assert.equal(await page.locator(".list button").count(), 0);
      assert((await page.locator(".list p").innerText()).length > 5);
      continue;
    }
    await page.locator(".list button").first().click();
    await btn("返回全网").waitFor();
    assert.equal(
      await page.getByLabel("采集频窗").inputValue(),
      String(
        kind === "ground"
          ? 4
          : kind === "sat"
            ? 0
            : demo.nodes.find((n) => n.kind === "uav").window,
      ),
    );
    if (kind === "ground") {
      await page
        .locator(".inspector")
        .getByText("距选区边界", { exact: false })
        .waitFor();
      await page.locator(".inspector button.jump").last().click();
      assert.equal(await page.getByLabel("采集频窗").inputValue(), "1");
      assert(
        Math.abs(
          parseFloat(await rate.innerText()) -
            Buffer.from(demo.nodes[0].mask, "base64").reduce(
              (s, v, i) => s + ((v & 2) === 2 ? demo.weights[i] * 100 : 0),
              0,
            ),
        ) < 0.11,
      );
    }
    await page.waitForTimeout(620);
    await snap("station-" + kind);
    await page.getByTitle("查看三维模型").click();
    const model = page.getByRole("dialog", { name: "设备三维模型" });
    await model.locator("canvas").waitFor();
    await page.waitForTimeout(780);
    await snap("model-" + kind);
    await btn("关闭模型").click();
    await model.waitFor({ state: "hidden" });
    await btn("返回全网").click();
    assert.equal(await page.getByLabel("采集频窗").inputValue(), "4");

    await page.waitForTimeout(360);
  }
  assert.equal(await page.getByText("未达标", { exact: true }).count(), 0);
  await btn("方案分析").click();
  await page.getByText("覆盖与最少站数", { exact: true }).waitFor();
  await page.getByText("至少 95%", {exact:true}).waitFor();
  await snap("choices");
  assert(
    !/干扰|预警|授权|终端|任务|波束/.test(
      await page.locator(".modal-content").textContent(),
    ),
  );
  assert.equal(await page.locator(".modal-content .week-min b").count(), 7);
  await page
    .locator(".modal-content")
    .getByText("补盲效果", { exact: true })
    .waitFor();
  await page.keyboard.press("Escape");
  await page.mouse.click(890, 410);
  await page.waitForTimeout(450);
  await snap("inspect");
  await page.keyboard.press("Escape");
  await btn("模型与依据").click();
  await page.waitForSelector(".katex");
  assert(
    !/干扰|预警|授权|终端|任务|波束/.test(
      await page.locator(".modal-content").textContent(),
    ),
  );
  assert.equal(await page.locator(".modal-content .katex-error").count(), 0);
  await page.keyboard.press("Escape");
  await btn("部署条件").click();
  await page.getByLabel("部署条件图例").getByText("坡度或道路受限").waitFor();
  assert(demo.boundary.setback > 0);
  assert.equal(
    await page.getByLabel("部署条件图例").getByText(/内退/).count(),
    0,
  );
  await page.waitForTimeout(400);
  await snap("siting");
  await page
    .getByLabel("部署条件图例")
    .getByRole("button", { name: "返回覆盖图" })
    .click();
  await btn("地形与水系").click();
  await page.getByLabel("地形与水系图例").getByText("3,000 m").waitFor();
  await page.mouse.click(910, 430);
  await page
    .locator(".inspector .line")
    .getByText("水域判定", { exact: false })
    .waitFor();
  await snap("terrain");
  await page.getByRole("button", { name: "退出地形与水系" }).click();
  if (!(await btn("双站覆盖").isVisible())) await btn("覆盖筛选").click();
  await btn("双站覆盖").click();
  await page.waitForTimeout(200);
  await snap("repeat");
  await btn("双站覆盖").click();
  await btn("三维地球").click();
  await page.waitForTimeout(5600);
  await snap("globe");
  assert.equal(await page.locator(".globe-msg").count(), 0);
  await btn("选区近景").click();
  await page.waitForTimeout(3000);
  await snap("near");
  await page.getByTitle("图层管理").click();
  await airLayer.click();
  await page.waitForTimeout(400);
  await airLayer.click();
  await page.getByTitle("图层管理").click();
  await btn("二维地图").click();
  await btn("圈画区域").click();
  await btn("矩形").click();
  await page.mouse.click(790, 355);
  await page.mouse.move(990, 540, { steps: 8 });
  await page.mouse.click(990, 540);
  const submitted = page.waitForResponse(
    (r) => r.url().endsWith("/api/run") && r.request().method() === "POST",
  );
  await btn("开始部署测算").click();
  const testId = (await (await submitted).json()).id;
  console.log("test id", testId);
  await page.waitForSelector(".coverage-legend", { timeout: 100000 });
  await page.waitForTimeout(2500);
  await snap("newrun");
  const endpoint = "http://127.0.0.1:8731/api/monitor/" + testId;
  const probe = await page.request.post(endpoint, {
    data: {
      station: "G01",
      kind: "spectrum",
      time: new Date(Date.now() - 500).toISOString(),
      frequencyMHz: 1995,
      bandwidthHz: 25000,
      powerDbm: -90,
      noiseDbm: -100,
    },
  });
  assert.equal(probe.status(), 200);
  const report = await (await page.request.get(endpoint)).json();
  assert(report.stations.includes("G01"));
  assert.equal(report.samples[0].frequencyMHz, 1995);
  assert.equal(await btn("采集状态").count(), 0);
  await btn("时间轴").click();
  await btn("播放").click();
  await page.waitForTimeout(600);
  await btn("暂停").click();
  await btn("导出成果").click();
  for (let i of [1, 2, 3]) {
    const task = page.waitForEvent("download");
    await page.locator(".record").nth(i).click();
    const dl = await task;
    console.log(dl.suggestedFilename(), fs.statSync(await dl.path()).size);
  }
  assert.equal(await page.locator("#print details:not([open])").count(), 0);
  assert(
    !/干扰|预警|授权|终端|任务|波束/.test(
      await page.locator("#print").textContent(),
    ),
  );
  await page.pdf({
    path: "cache/test-report.pdf",
    format: "A4",
    printBackground: true,
  });
  await page.keyboard.press("Escape");
  await btn("测算记录").click();
  await page.waitForSelector(".record");
  console.log("history", await page.locator(".record").count());
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.waitForTimeout(700);
  await snap("small");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await page.waitForSelector(".coverage-legend", { timeout: 100000 });
  await page.waitForTimeout(1500);
  assert.equal(
    await page.locator("main").evaluate((el) => el.scrollWidth),
    390,
  );
  await snap("mobile");
  console.log({ outside, failures });
  assert(!failures.length && !outside.length);
} finally {
  await snap("last");
  await browser.close();
}
