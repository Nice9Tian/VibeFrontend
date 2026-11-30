// 切换编辑模式和预览模式时，设计窗口在屏幕上的位置不能动：
// 用无头 Chrome 打开真实的编辑器，在几种窗口大小、缩放和滚动位置下来回切换，比较切换前后的位置。
//
// 这个错位出现过两次，来源都是“切换模式改变了某个东西的尺寸”：
// 1. 中间栏占着画布上方的空间，切到预览时换一组按钮，栏的高度一变，画布区域就跟着变；
// 2. 预览模式把设计窗口的边框加粗，窗口尺寸一变，里面的内容就挪了。
// 所以预览时要改外观，只能用不占尺寸的办法（颜色、box-shadow），不要改边框粗细、内外边距或显隐占位的元素。
//
// 同一个编辑器里顺带看右侧页签：打开时停在哪个页签、顺序对不对；YAML 自动保存后整个编辑器重画，YAML 框的滚动位置不能跳。
import "./test-env.ts";
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { launchHeadlessBrowser, type HeadlessBrowser } from "./headless-browser.ts";

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as net.AddressInfo;
      probe.close(() => resolve(port));
    });
  });
}

class Cdp {
  private nextId = 1;
  private pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
  private socket: WebSocket;

  private constructor(socket: WebSocket) {
    this.socket = socket;
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data)) as { id?: number; result?: unknown; error?: { message: string } };
      const waiting = message.id === undefined ? undefined : this.pending.get(message.id);
      if (!waiting) return;
      this.pending.delete(message.id!);
      if (message.error) waiting.reject(new Error(message.error.message));
      else waiting.resolve(message.result);
    });
  }

  static connect(url: string): Promise<Cdp> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(url);
      socket.addEventListener("open", () => resolve(new Cdp(socket)));
      socket.addEventListener("error", () => reject(new Error("连接浏览器调试端口失败")));
    });
  }

  send<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate<T>(expression: string): Promise<T> {
    const result = await this.send<{ result: { value: T }; exceptionDetails?: { text: string; exception?: { description?: string } } }>("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  }

  close(): void {
    this.socket.close();
  }
}

/** 等页面稳定：两帧之后再等一小会儿，ResizeObserver 和重排都该走完了。 */
const SETTLE = `new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 120))))`;

interface Measure {
  scrollArea: number[];
  scrollOffset: number[];
  stage: number[];
  controls: Record<string, number[]>;
}

/** 量画布区域、滚动位置、设计窗口内容和每个看得见的控件。 */
const MEASURE = `(() => {
  const box = (el) => { const r = el.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map((v) => Math.round(v * 100) / 100); };
  const scroll = document.getElementById("stage-scroll");
  const frame = document.getElementById("stage-iframe");
  const controls = {};
  for (const el of frame.contentDocument.querySelectorAll(".vf-node")) {
    if (getComputedStyle(el).display !== "none" && el.getClientRects().length > 0) controls[el.dataset.vfId] = box(el);
  }
  return { scrollArea: box(scroll), scrollOffset: [scroll.scrollLeft, scroll.scrollTop], stage: box(document.getElementById("stage")), controls };
})()`;

const clickZoom = (label: string) => `[...document.querySelectorAll("#zoom-bar button")].find((b) => b.textContent === ${JSON.stringify(label)}).click()`;

function differences(name: string, a: Measure, b: Measure): string[] {
  const found: string[] = [];
  for (const key of ["scrollArea", "scrollOffset", "stage"] as const) {
    if (JSON.stringify(a[key]) !== JSON.stringify(b[key])) found.push(`${name} ${key}: ${JSON.stringify(a[key])} → ${JSON.stringify(b[key])}`);
  }
  for (const [id, rect] of Object.entries(a.controls)) {
    const other = b.controls[id];
    if (other && JSON.stringify(rect) !== JSON.stringify(other)) found.push(`${name} 控件 ${id}: ${JSON.stringify(rect)} → ${JSON.stringify(other)}`);
  }
  return found;
}

async function main(): Promise<void> {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "vf-mode-switch-"));
  // 复制一份，这样测试不依赖工作区里没提交的设计文件
  const designDir = path.join(workDir, "design");
  fs.cpSync(path.resolve(appRoot, "../examples/animean/design"), designDir, { recursive: true });
  // 预览默认套电脑的外框，窗口会挪到桌面中间：这里比的是“原样”预览（不套外框、1:1）里位置变没变
  fs.mkdirSync(path.join(designDir, ".designer"), { recursive: true });
  fs.writeFileSync(path.join(designDir, ".designer/preview.json"), JSON.stringify({ device: "plain" }) + "\n");
  process.env.VF_PROJECT = designDir;

  const { createServer } = await import("vite");
  const vitePort = await freePort();
  const server = await createServer({
    root: appRoot,
    configFile: path.join(appRoot, "vite.config.ts"),
    server: { port: vitePort, strictPort: true, host: "127.0.0.1" },
    logLevel: "silent",
  });
  await server.listen();

  const cdpPort = await freePort();
  let browser: HeadlessBrowser | null = null;
  let cdp: Cdp | null = null;
  try {
    browser = launchHeadlessBrowser(`http://127.0.0.1:${vitePort}/`, [`--remote-debugging-port=${cdpPort}`]);

    let pageUrl = "";
    const deadline = Date.now() + 30000;
    while (!pageUrl && Date.now() < deadline) {
      try {
        const targets = (await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json()) as Array<{ type: string; webSocketDebuggerUrl?: string }>;
        pageUrl = targets.find((t) => t.type === "page" && t.webSocketDebuggerUrl)?.webSocketDebuggerUrl ?? "";
      } catch {
        // 浏览器还没起来
      }
      if (!pageUrl) await new Promise((resolve) => setTimeout(resolve, 80));
    }
    assert.ok(pageUrl, "30 秒内没有连上无头浏览器");
    cdp = await Cdp.connect(pageUrl);
    const page = cdp;
    // vite 第一次预构建依赖时会刷新页面，要连续一段时间都就绪才算数
    let readySince = 0;
    while (Date.now() - readySince < 1000 || readySince === 0) {
      assert.ok(Date.now() < deadline + 30000, "编辑器 60 秒内没有加载完");
      let ready = false;
      try {
        ready = await page.evaluate<boolean>(`Boolean(document.querySelector("#layers .layer"))`);
      } catch {
        // 页面正在刷新
      }
      if (!ready) readySince = 0;
      else if (readySince === 0) readySince = Date.now();
      await new Promise((resolve) => setTimeout(resolve, 100));
    }

    // 界面设计项目打开时停在“文档”页签，页签顺序和以前一样。
    // 右栏放不下时一部分页签收在“…”里，先把右栏拉宽让它们全回到一排，再看顺序
    await page.evaluate(`document.getElementById("right").style.width = "1200px"`);
    await new Promise((r) => setTimeout(r, 400));
    const tabs = await page.evaluate<{ selected: string; order: string[] }>(`(() => ({
      selected: document.querySelector('#right .tabs [aria-selected="true"]')?.id ?? "",
      order: [...document.querySelectorAll("#right .tabs > [role=tab]")].filter((t) => !t.hidden).map((t) => t.id),
    }))()`);
    await page.evaluate(`document.getElementById("right").style.width = ""`);
    assert.equal(tabs.selected, "tab-doc");
    assert.deepEqual(tabs.order, ["tab-layout", "tab-menu", "tab-state", "tab-events", "tab-doc", "tab-yaml"]);

    const views: Array<[string, string]> = [
      ["刚打开", ""],
      ["适应窗口", clickZoom("适应")],
      ["100% 并滚动过", `document.getElementById("zoom-level").click(); document.getElementById("stage-scroll").scrollBy(60, 120)`],
    ];
    const failures: string[] = [];
    let checked = 0;
    for (const [width, height] of [
      [1600, 1000],
      [1000, 760],
    ]) {
      await page.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
      await page.evaluate(SETTLE);
      for (const [viewName, setup] of views) {
        if (setup) await page.evaluate(setup);
        await page.evaluate(SETTLE);
        const label = `${width}x${height} ${viewName}`;
        const edit = await page.evaluate<Measure>(MEASURE);
        await page.evaluate(`document.getElementById("mode-preview").click()`);
        await page.evaluate(SETTLE);
        const preview = await page.evaluate<Measure>(MEASURE);
        await page.evaluate(`document.getElementById("mode-edit").click()`);
        await page.evaluate(SETTLE);
        const back = await page.evaluate<Measure>(MEASURE);
        failures.push(...differences(`${label} 编辑→预览`, edit, preview), ...differences(`${label} 预览→编辑`, preview, back));
        checked += Object.keys(edit.controls).length;
        console.log(`${differences(label, edit, preview).length + differences(label, preview, back).length === 0 ? "PASS" : "FAIL"} ${label}：比较了 ${Object.keys(edit.controls).length} 个控件`);
      }
    }
    assert.ok(checked > 0, "没有量到任何控件，测试没有起作用");
    assert.deepEqual(failures.slice(0, 12), [], `切换模式时位置变了，共 ${failures.length} 处`);
    console.log(`\n全部通过：切换模式时位置没有变化（共比较 ${checked} 个控件）。`);

    // YAML 页签：选中的控件有条目时，打开页签滚到它那里；之后在文件别处打字，自动保存后重画，滚动位置不能跳回那个控件
    await page.evaluate(`document.getElementById("layers-expand").click()`);
    await page.evaluate(SETTLE);
    await page.evaluate(`document.querySelector('#layers .layer[data-id="newProjectBtn"]').click()`);
    await page.evaluate(`document.getElementById("tab-yaml").click()`);
    await page.evaluate(SETTLE);
    const yaml = `document.getElementById("yaml-text")`;
    const opened = await page.evaluate<{ top: number; client: number; height: number }>(`(() => { const t = ${yaml}; return { top: t.scrollTop, client: t.clientHeight, height: t.scrollHeight }; })()`);
    assert.ok(opened.client > 0 && opened.height > opened.client * 2, `YAML 框要看得见、内容要比框长：${JSON.stringify(opened)}`);
    assert.ok(opened.top > 0, "打开 YAML 页签时滚到了选中控件的条目");
    // 滚到最后，在最后一行后面加一行注释（和用户打字一样触发自动保存）
    const bottom = await page.evaluate<number>(`(() => {
      const t = ${yaml};
      t.scrollTop = t.scrollHeight;
      t.focus();
      t.setSelectionRange(t.value.length, t.value.length);
      t.setRangeText("\\n# 在别处打字", t.value.length, t.value.length, "end");
      t.dispatchEvent(new Event("input", { bubbles: true }));
      return t.scrollTop;
    })()`);
    assert.ok(bottom > opened.top, "滚到了比选中控件的条目更靠后的地方");
    const logicFile = path.join(designDir, "logic/app.logic.yaml");
    const saveDeadline = Date.now() + 10000;
    while (!fs.readFileSync(logicFile, "utf8").includes("# 在别处打字")) {
      assert.ok(Date.now() < saveDeadline, "10 秒内 YAML 没有自动保存");
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    // 存完会重新读项目、重画整个编辑器
    await new Promise((resolve) => setTimeout(resolve, 800));
    await page.evaluate(SETTLE);
    const after = await page.evaluate<number>(`${yaml}.scrollTop`);
    assert.equal(after, bottom, "自动保存重画之后，YAML 框还停在刚才打字的地方");
    console.log("PASS YAML 页签：自动保存重画之后滚动位置不变");
  } finally {
    cdp?.close();
    await browser?.close();
    await server.close();
    try {
      // Windows 上文件句柄偶尔释放得慢，重试几次
      fs.rmSync(workDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    } catch (error) {
      console.warn(`没能删掉临时目录 ${workDir}：${(error as Error).message}`);
    }
  }
}

main().catch((error) => {
  console.error(error instanceof assert.AssertionError ? `${error.message}\n${JSON.stringify(error.actual, null, 1)}` : error);
  process.exitCode = 1;
});
