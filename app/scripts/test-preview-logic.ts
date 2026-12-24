// 页面画布排布（boardlayout）、翻书分屏（bookview）与预览设备几何（devices）的纯函数测试；最后是桌面版独立预览窗口怎么开（模拟 Tauri 的窗口接口）。
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { boardGap, boardWorldBounds, boardWorldLayout, boardWorldOrigin } from "../src/boardlayout.ts";
import { boardAnchor, bookViewIndexOfBoard, bookViewIndexOfPage, bookViews, deviceViews, playingViews, screenIndexForAnchor, sheetPiece } from "../src/bookview.ts";
import {
  defaultDevice,
  defaultPreviewChoice,
  DESKTOP_MIN_CLIENT,
  DESKTOP_SCREEN,
  desktopClient,
  desktopWindowPlacement,
  desktopWindowPlacementIn,
  desktopWorkArea,
  DEVICE_IDS,
  DEVICE_LABELS,
  fitScale,
  pdfPageGap,
  pdfPageInView,
  pdfPageScale,
  isDeviceId,
  parsePreviewDevices,
  PHONE_MODELS,
  phoneModel,
  phoneScreenPlacement,
  plainLabel,
  previewChoiceLabel,
  previewChoices,
  resizeDesktopFrame,
  resolvePreviewChoice,
  viewFit,
} from "../src/devices.ts";
import { computeDockWindowLayout, dockResizeSplit, dockWindowFrame, type DockLayoutSpec } from "../src/dock.ts";
import { loadProjectFiles } from "../src/loader.ts";
import { nodeIO } from "./node-io.ts";
import type { Scene } from "../src/model.ts";
import { Runtime } from "../src/runtime.ts";

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>): Promise<void> {
  await fn();
  passed++;
  console.log(`PASS ${name}`);
}

async function boardLayoutTests(): Promise<void> {
  await test("boardlayout：4 个跨页（首屏包封）排成一列，x 全为 0，间距与外包框正确", () => {
    const scene: Scene = {
      version: 1,
      unit: "mm",
      cover: "wrap",
      root: "s1",
      boards: ["s1", "s2", "s3", "s4"],
      nodes: {
        s1: { type: "Page", width: 420, height: 297, props: { sheets: 2 } },
        s2: { type: "Page", width: 420, height: 297, props: { sheets: 2 } },
        s3: { type: "Page", width: 420, height: 297, props: { sheets: 2 } },
        s4: { type: "Page", width: 420, height: 297, props: { sheets: 2 } },
      },
    };
    const gap = boardGap(scene);
    assert.equal(gap, 35.64); // 297 * 0.12 = 35.64
    const layout = boardWorldLayout(scene);
    assert.equal(layout.length, 4);
    const stepY = 297 + 35.64; // 332.64
    assert.deepEqual(
      layout.map((p) => ({ id: p.id, x: p.x, y: p.y, width: p.width, height: p.height, spine: p.spine })),
      [
        { id: "s1", x: 0, y: 0, width: 420, height: 297, spine: 210 },
        { id: "s2", x: 0, y: Number(stepY.toFixed(2)), width: 420, height: 297, spine: 210 },
        { id: "s3", x: 0, y: Number((stepY * 2).toFixed(2)), width: 420, height: 297, spine: 210 },
        { id: "s4", x: 0, y: Number((stepY * 3).toFixed(2)), width: 420, height: 297, spine: 210 },
      ],
    );
    assert.deepEqual(boardWorldBounds(scene), {
      x: 0,
      y: 0,
      width: 420,
      height: Number((stepY * 3 + 297).toFixed(2)),
    });
  });

  await test("boardlayout：根页面是单页右手页时，后面的偶数左手单页 x 为 -宽度，外包框左边界为负", () => {
    const scene: Scene = {
      version: 1,
      unit: "mm",
      root: "p1",
      boards: ["p1", "p2", "p3"],
      nodes: {
        p1: { type: "Page", width: 210, height: 297, props: { sheets: 1 } },
        p2: { type: "Page", width: 210, height: 297, props: { sheets: 1 } },
        p3: { type: "Page", width: 210, height: 297, props: { sheets: 1 } },
      },
    };
    const layout = boardWorldLayout(scene);
    // p1 是第 1 页（右手页，书脊在 0）；p2 是第 2 页（左手页，书脊在右边 210，所以 x = -210）；p3 是第 3 页（x = 0）
    assert.equal(layout[0].x, 0);
    assert.equal(layout[0].spine, 0);
    assert.equal(layout[1].x, -210);
    assert.equal(layout[1].spine, 0);
    assert.equal(layout[2].x, 0);
    assert.equal(layout[2].spine, 0);
    assert.deepEqual(boardWorldOrigin(scene, "p2"), { x: -210, y: 332.64 });
    const bounds = boardWorldBounds(scene)!;
    assert.equal(bounds.x, -210);
    assert.equal(bounds.width, 420);
  });

  await test("boardlayout：跨页、单页与 3 折页混排时书脊对齐，3 张纸取中间偏左的中缝", () => {
    const scene: Scene = {
      version: 1,
      unit: "mm",
      root: "spread1",
      boards: ["spread1", "single3", "single4", "tri5"],
      nodes: {
        // 第 1–2 页（跨页，宽 420，书脊在 210）
        spread1: { type: "Page", width: 420, height: 297, props: { sheets: 2 } },
        // 第 3 页（奇数单页，右手页，书脊在左边 0 → x = 210）
        single3: { type: "Page", width: 210, height: 297, props: { sheets: 1 } },
        // 第 4 页（偶数单页，左手页，书脊在右边 210 → x = 0）
        single4: { type: "Page", width: 210, height: 297, props: { sheets: 1 } },
        // 3 张纸拼成的折页（宽 630，folds 为 [210, 420]，离 315 最近且并列取左边那条 210 → x = 0）
        tri5: { type: "Page", width: 630, height: 297, props: { sheets: 3 } },
      },
    };
    const layout = boardWorldLayout(scene);
    for (const p of layout) {
      assert.equal(p.spine, 210, `${p.id} 的书脊都对齐在 x=210`);
    }
    assert.equal(layout[0].x, 0);
    assert.equal(layout[1].x, 210);
    assert.equal(layout[2].x, 0);
    assert.equal(layout[3].x, 0);
  });

  await test("boardlayout：写了 x/y 的页面照写的放、不参加纵向排队，根页面写了 x/y 也固定在 (0,0)", () => {
    const scene: Scene = {
      version: 1,
      unit: "mm",
      root: "p1",
      boards: ["p1", "p2", "p3"],
      nodes: {
        p1: { type: "Page", x: 99, y: 88, width: 420, height: 200, props: { sheets: 2 } },
        p2: { type: "Page", x: 500, y: 120, width: 420, height: 200, props: { sheets: 2 } },
        p3: { type: "Page", width: 420, height: 200, props: { sheets: 2 } },
      },
    };
    const gap = boardGap(scene); // 200 * 0.12 = 24
    assert.equal(gap, 24);
    const layout = boardWorldLayout(scene);
    assert.deepEqual(layout[0], { id: "p1", x: 0, y: 0, width: 420, height: 200, spine: 210 });
    assert.deepEqual(layout[1], { id: "p2", x: 500, y: 120, width: 420, height: 200, spine: 710 });
    // p3 紧接在自动排列的 p1 下面（y = 0 + 200 + 24 = 224）
    assert.deepEqual(layout[2], { id: "p3", x: 0, y: 224, width: 420, height: 200, spine: 210 });
  });

  await test("boardlayout：非页面画板返回 null；原地修改页面高度后缓存自动失效并重算", () => {
    const uiScene: Scene = {
      version: 1,
      root: "win",
      windows: ["win", "dlg"],
      nodes: {
        win: { type: "Window", width: 800, height: 600 },
        dlg: { type: "Dialog", width: 400, height: 300 },
      },
    };
    assert.equal(boardGap(uiScene), 0);
    assert.deepEqual(boardWorldLayout(uiScene), []);
    assert.equal(boardWorldOrigin(uiScene, "win"), null);
    assert.equal(boardWorldOrigin(uiScene, "dlg"), null);
    assert.equal(boardWorldBounds(uiScene), null);

    const graphicScene: Scene = {
      version: 1,
      unit: "mm",
      root: "p1",
      boards: ["p1", "p2"],
      nodes: {
        p1: { type: "Page", width: 210, height: 100, props: { sheets: 2 } },
        p2: { type: "Page", width: 210, height: 100, props: { sheets: 2 } },
        child: { type: "Text", x: 10, y: 10, width: 50, height: 20 },
      },
    };
    assert.equal(boardWorldOrigin(graphicScene, "child"), null);
    assert.deepEqual(boardWorldOrigin(graphicScene, "p2"), { x: 0, y: 112 }); // 100 + 12

    // 原地修改 p1 的高度，同一个 scene 引用再查
    graphicScene.nodes.p1.height = 200;
    assert.equal(boardGap(graphicScene), 24); // max(200, 100) * 0.12 = 24
    assert.deepEqual(boardWorldOrigin(graphicScene, "p2"), { x: 0, y: 224 }); // 200 + 24
  });

  await test("boardlayout：root 不是第一页时整体平移，root 始终在原点（坐标换算假设根画板在原点）", () => {
    const scene: Scene = {
      version: 1,
      unit: "mm",
      root: "p2",
      boards: ["p1", "p2"],
      nodes: {
        p1: { type: "Page", width: 210, height: 100, props: { sheets: 2 } },
        p2: { type: "Page", width: 210, height: 100, props: { sheets: 2 } },
      },
    };
    assert.deepEqual(boardWorldOrigin(scene, "p2"), { x: 0, y: 0 });
    assert.deepEqual(boardWorldOrigin(scene, "p1"), { x: 0, y: -112 });
    assert.deepEqual(boardWorldBounds(scene), { x: 0, y: -112, width: 210, height: 212 });
  });
}

async function bookViewTests(): Promise<void> {
  await test("bookview：包封 + 3 个跨页（8 页）拆成 5 屏：封面、2–3、4–5、6–7、封底", () => {
    const scene: Scene = {
      version: 1,
      unit: "mm",
      cover: "wrap",
      root: "s1",
      boards: ["s1", "s2", "s3", "s4"],
      nodes: {
        s1: { type: "Page", width: 420, height: 297, props: { sheets: 2 } },
        s2: { type: "Page", width: 420, height: 297, props: { sheets: 2 } },
        s3: { type: "Page", width: 420, height: 297, props: { sheets: 2 } },
        s4: { type: "Page", width: 420, height: 297, props: { sheets: 2 } },
      },
    };
    const views = bookViews(scene);
    assert.deepEqual(views, [
      { left: null, right: { board: "s1", sheet: 1, page: 1 }, label: "封面" },
      {
        left: { board: "s2", sheet: 0, page: 2 },
        right: { board: "s2", sheet: 1, page: 3 },
        label: "第 2–3 页",
      },
      {
        left: { board: "s3", sheet: 0, page: 4 },
        right: { board: "s3", sheet: 1, page: 5 },
        label: "第 4–5 页",
      },
      {
        left: { board: "s4", sheet: 0, page: 6 },
        right: { board: "s4", sheet: 1, page: 7 },
        label: "第 6–7 页",
      },
      { left: { board: "s1", sheet: 0, page: 8 }, right: null, label: "封底" },
    ]);

    assert.equal(bookViewIndexOfBoard(views, "s1"), 0);
    assert.equal(bookViewIndexOfBoard(views, "s3"), 2);
    assert.equal(bookViewIndexOfBoard(views, "missing"), 0);
    assert.equal(bookViewIndexOfPage(views, 1), 0);
    assert.equal(bookViewIndexOfPage(views, 5), 2);
    assert.equal(bookViewIndexOfPage(views, 8), 4);
    assert.equal(bookViewIndexOfPage(views, 99), 0);
  });

  await test("bookview：全是单页共 7 页时，首屏第 1 页在右，最后一屏是第 6–7 页", () => {
    const ids = ["p1", "p2", "p3", "p4", "p5", "p6", "p7"];
    const nodes: Scene["nodes"] = {};
    for (const id of ids) {
      nodes[id] = { type: "Page", width: 210, height: 297, props: { sheets: 1 } };
    }
    const scene: Scene = { version: 1, unit: "mm", root: "p1", boards: ids, nodes };
    const views = bookViews(scene);
    assert.equal(views.length, 4);
    assert.deepEqual(views[0], {
      left: null,
      right: { board: "p1", sheet: 0, page: 1 },
      label: "第 1 页",
    });
    assert.deepEqual(views[3], {
      left: { board: "p6", sheet: 0, page: 6 },
      right: { board: "p7", sheet: 0, page: 7 },
      label: "第 6–7 页",
    });
  });

  await test("bookview：设计好的跨页按设计一屏看完；单页按奇偶配对；三张纸的折页两张一屏、落单的在左；界面设计返回 []", () => {
    const P = (width: number, sheets: number) => ({ type: "Page", width, height: 297, props: { sheets } });
    // 第一个页面是跨页（第 1–2 页）、后面一个单页（第 3 页）：跨页一屏，第 3 页单独在右
    const example: Scene = { version: 1, unit: "mm", root: "spread1", boards: ["spread1", "page3"], nodes: { spread1: P(420, 2), page3: P(210, 1) } };
    assert.deepEqual(bookViews(example), [
      { left: { board: "spread1", sheet: 0, page: 1 }, right: { board: "spread1", sheet: 1, page: 2 }, label: "第 1–2 页" },
      { left: null, right: { board: "page3", sheet: 0, page: 3 }, label: "第 3 页" },
    ]);
    // 两个单页（共 2 页）：第 1 页单独在右，第 2 页单独在左
    const twoSingles: Scene = { version: 1, unit: "mm", root: "a", boards: ["a", "b"], nodes: { a: P(210, 1), b: P(210, 1) } };
    assert.deepEqual(bookViews(twoSingles), [
      { left: null, right: { board: "a", sheet: 0, page: 1 }, label: "第 1 页" },
      { left: { board: "b", sheet: 0, page: 2 }, right: null, label: "第 2 页" },
    ]);
    // 单页第 2 页后面跟着跨页 3–4：第 2 页等不到单页，单独在左；跨页照设计一屏
    const mixed: Scene = { version: 1, unit: "mm", root: "a", boards: ["a", "b", "c"], nodes: { a: P(210, 1), b: P(210, 1), c: P(420, 2) } };
    assert.deepEqual(bookViews(mixed).map((v) => v.label), ["第 1 页", "第 2 页", "第 3–4 页"]);
    // 三张纸的折页：第 0、1 张一屏，第 2 张单独在左
    const fold: Scene = { version: 1, unit: "mm", root: "a", boards: ["a"], nodes: { a: P(630, 3) } };
    assert.deepEqual(bookViews(fold), [
      { left: { board: "a", sheet: 0, page: 1 }, right: { board: "a", sheet: 1, page: 2 }, label: "第 1–2 页" },
      { left: { board: "a", sheet: 2, page: 3 }, right: null, label: "第 3 页" },
    ]);
    // 写了 cover: "wrap" 但第一个页面是单页（不算包封）：不叫封面封底，照单页排
    const notWrap: Scene = { version: 1, unit: "mm", cover: "wrap", root: "a", boards: ["a", "b"], nodes: { a: P(210, 1), b: P(420, 2) } };
    assert.deepEqual(bookViews(notWrap).map((v) => v.label), ["第 1 页", "第 2–3 页"]);
    const uiScene: Scene = { version: 1, root: "main", nodes: { main: { type: "Window", width: 1024, height: 768 } } };
    assert.deepEqual(bookViews(uiScene), []);
  });

  await test("bookview：deviceViews 是编辑器预览和播放页共用的一屏一屏：书和电脑一屏两页，手机一屏一页，纸的尺寸是 CSS 像素；换设备按页码停在同一页", () => {
    const P = (width: number, sheets: number) => ({ type: "Page", width, height: 297, props: { sheets } });
    const example: Scene = { version: 1, unit: "mm", root: "spread1", boards: ["spread1", "page3"], nodes: { spread1: P(420, 2), page3: P(210, 1) } };
    const a4 = { width: (210 * 96) / 25.4, height: (297 * 96) / 25.4 };
    const piece = sheetPiece(example, "spread1", 1)!;
    assert.equal(piece.board, "spread1");
    assert.equal(piece.sheet, 1);
    assert.ok(Math.abs(piece.width - a4.width) < 1e-6 && Math.abs(piece.height - a4.height) < 1e-6, `一张 A4 是 ${piece.width}×${piece.height}`);
    assert.equal(sheetPiece(example, "nope", 0), null);

    const book = deviceViews(example, "book");
    assert.deepEqual(book.map((v) => [v.label, v.board, v.pages, v.left?.sheet ?? null, v.right?.sheet ?? null]), [
      ["第 1–2 页", "spread1", [1, 2], 0, 1],
      ["第 3 页", "page3", [3], null, 0],
    ]);
    assert.deepEqual(deviceViews(example, "desktop"), book, "电脑和书一样一屏两页");
    const phone = deviceViews(example, "phone");
    assert.deepEqual(phone.map((v) => [v.label, v.board, v.pages, v.left, v.right?.sheet]), [
      ["第 1 页", "spread1", [1], null, 0],
      ["第 2 页", "spread1", [2], null, 1],
      ["第 3 页", "page3", [3], null, 0],
    ]);
    // 书停在第 1–2 页换成手机：第 1 页；手机停在第 2 页换回书：第 1–2 页那一屏
    assert.equal(screenIndexForAnchor(phone, book[0]), 0);
    assert.equal(screenIndexForAnchor(book, phone[1]), 0);
    assert.equal(screenIndexForAnchor(book, phone[2]), 1);
    // 没有页码（原样里一个画板）时按页面找；都找不到回到第一屏
    assert.equal(screenIndexForAnchor(phone, { pages: [], board: "page3" }), 2);
    assert.equal(screenIndexForAnchor(phone, { pages: [], board: "gone" }), 0);
    // 包封：封面单独在第一屏右边，封底单独在最后一屏左边；手机上同样是封面、封底
    const wrap: Scene = { version: 1, unit: "mm", cover: "wrap", root: "c", boards: ["c", "s"], nodes: { c: P(420, 2), s: P(420, 2) } };
    assert.deepEqual(deviceViews(wrap, "book").map((v) => v.label), ["封面", "第 2–3 页", "封底"]);
    assert.deepEqual(deviceViews(wrap, "phone").map((v) => v.label), ["封面", "第 2 页", "第 3 页", "封底"]);
    const uiScene: Scene = { version: 1, root: "main", nodes: { main: { type: "Window", width: 1024, height: 768 } } };
    assert.deepEqual(deviceViews(uiScene, "phone"), []);
  });

  await test("bookview：boardAnchor 页码从小到大，包封（[最后一页, 1]）换到书、电脑、手机时落在封面，不是封底", () => {
    const P = (width: number, sheets: number) => ({ type: "Page", width, height: 297, props: { sheets } });
    const wrap: Scene = { version: 1, unit: "mm", cover: "wrap", root: "c", boards: ["c", "s", "p"], nodes: { c: P(420, 2), s: P(420, 2), p: P(210, 1) } };
    // 2 + 2 + 1 张纸共 5 页：包封是 [5, 1]
    assert.deepEqual(boardAnchor(wrap, "c"), { board: "c", pages: [1, 5] });
    assert.deepEqual(boardAnchor(wrap, "p"), { board: "p", pages: [4] });
    assert.deepEqual(boardAnchor(wrap, "gone"), { board: "gone", pages: [] });
    for (const device of ["book", "desktop", "phone"] as const) {
      const views = deviceViews(wrap, device);
      assert.equal(views[screenIndexForAnchor(views, boardAnchor(wrap, "c"))].label, "封面", `${device} 从包封开始是封面`);
    }
  });

  await test("bookview：playingViews 只放几个页面时，别的页面那一面空着；只剩一面的屏，页码和名字跟着那一面", () => {
    const P = (width: number, sheets: number) => ({ type: "Page", width, height: 297, props: { sheets } });
    // 四个单页：第 1 页单独在右，第 2–3 页一屏，第 4 页单独在左
    const singles: Scene = { version: 1, unit: "mm", root: "p1", boards: ["p1", "p2", "p3", "p4"], nodes: { p1: P(210, 1), p2: P(210, 1), p3: P(210, 1), p4: P(210, 1) } };
    const book = deviceViews(singles, "book");
    assert.deepEqual(book.map((v) => v.label), ["第 1 页", "第 2–3 页", "第 4 页"]);
    const onlyP3 = playingViews(book, new Set(["p3"]));
    assert.deepEqual(onlyP3.map((v) => [v.label, v.board, v.pages, v.left, v.right?.board]), [["第 3 页", "p3", [3], null, "p3"]]);
    const onlyP2 = playingViews(book, new Set(["p2"]));
    assert.deepEqual(onlyP2.map((v) => [v.label, v.board, v.pages, v.left?.board, v.right]), [["第 2 页", "p2", [2], "p2", null]]);
    // 全都放：原样不动（同一个对象）
    const all = playingViews(book, new Set(["p1", "p2", "p3", "p4"]));
    assert.equal(all.length, 3);
    all.forEach((v, i) => assert.equal(v, book[i]));
    // 跨页的两面是同一个页面：要么都在、要么都不在
    const P2 = (width: number, sheets: number) => ({ type: "Page", width, height: 297, props: { sheets } });
    const spread: Scene = { version: 1, unit: "mm", root: "s", boards: ["s", "p"], nodes: { s: P2(420, 2), p: P2(210, 1) } };
    assert.deepEqual(playingViews(deviceViews(spread, "book"), new Set(["s"])).map((v) => v.label), ["第 1–2 页"]);
  });
}

async function deviceTests(): Promise<void> {
  await test("devices：project.json 的 preview.devices——按写的顺序列出、第一个是默认，pdf 就是 plain，重复的去掉，认不出的报出来", () => {
    assert.deepEqual(parsePreviewDevices(undefined), { devices: null, problems: [] });
    assert.deepEqual(parsePreviewDevices({}), { devices: null, problems: [] });
    assert.deepEqual(parsePreviewDevices({ devices: ["book", "pdf"] }), { devices: ["book", "plain"], problems: [] });
    assert.deepEqual(parsePreviewDevices({ devices: ["PDF", " Book ", "plain", "book"] }).devices, ["plain", "book"], "大小写、空格不算，pdf 和 plain 是同一种，重复的只留第一个");
    const unknown = parsePreviewDevices({ devices: ["book", "tablet", 3] });
    assert.deepEqual(unknown.devices, ["book"]);
    assert.equal(unknown.problems.length, 2);
    assert.match(unknown.problems[0], /"tablet"/);
    const none = parsePreviewDevices({ devices: ["tablet"] });
    assert.equal(none.devices, null, "一个都认不出来就当没写");
    assert.equal(none.problems.length, 2);
    assert.equal(parsePreviewDevices({ devices: [] }).devices, null);
    assert.equal(parsePreviewDevices({ devices: "book" }).problems.length, 1, "不是数组");
    assert.equal(parsePreviewDevices(["book"]).problems.length, 1, "preview 不是对象");
  });

  await test("devices：看法的名字、列出哪几种、默认哪种、选的不能用时换成哪种", () => {
    assert.equal(plainLabel("graphic"), "PDF");
    assert.equal(plainLabel("ui"), "原样");
    assert.deepEqual(["book", "desktop", "phone", "plain"].map((c) => previewChoiceLabel(c as "book", "graphic")), ["书籍", "电脑", "手机", "PDF"]);
    assert.equal(previewChoiceLabel("plain", "ui"), "原样");
    assert.deepEqual(previewChoices(null), ["book", "desktop", "phone", "plain"]);
    assert.deepEqual(previewChoices(["plain", "book"]), ["plain", "book"]);
    assert.equal(defaultPreviewChoice("graphic", null), "book");
    assert.equal(defaultPreviewChoice("ui", null), "desktop");
    assert.equal(defaultPreviewChoice("graphic", ["plain", "book"]), "plain", "写了就是写的第一个");
    assert.equal(resolvePreviewChoice("desktop", "graphic", ["book", "plain"]), "book", "存下来的是电脑，这个项目不让用，换成默认");
    assert.equal(resolvePreviewChoice("plain", "graphic", ["book", "plain"]), "plain");
    assert.equal(resolvePreviewChoice("phone", "ui", null), "phone");
    assert.equal(resolvePreviewChoice("tablet", "ui", null), "desktop");
    assert.equal(resolvePreviewChoice(undefined, "graphic", null), "book");
  });

  await test("devices：拖电脑里窗口的边、角改大小——对边不动、不出工作区、不小于最小尺寸；内容放进拖过的窗口", () => {
    assert.deepEqual(desktopWorkArea(), { x: 0, y: 0, width: 1920, height: 1032 });
    const start = { x: 320, y: 100, width: 1280, height: 832 };
    assert.deepEqual(desktopClient(start), { width: 1280, height: 800 });
    // 右下角往左上拖：左上角不动
    assert.deepEqual(resizeDesktopFrame(start, { right: true, bottom: true }, -200, -120), { x: 320, y: 100, width: 1080, height: 712 });
    // 左边往右拖：右边不动
    assert.deepEqual(resizeDesktopFrame(start, { left: true }, 100, 50), { x: 420, y: 100, width: 1180, height: 832 }, "只拖左边，竖着挪不算");
    // 往外拖出工作区：左、上、右离屏幕边留 8px（把手在窗口外面，贴着屏幕边就够不着了），底边可以贴着任务栏
    assert.deepEqual(resizeDesktopFrame(start, { top: true, left: true }, -1000, -1000), { x: 8, y: 8, width: 1592, height: 924 });
    assert.deepEqual(resizeDesktopFrame(start, { right: true, bottom: true }, 5000, 5000), { x: 320, y: 100, width: 1592, height: 932 });
    // 往里拖得太多：内容区不小于最小尺寸
    const tiny = resizeDesktopFrame(start, { right: true, bottom: true }, -5000, -5000);
    assert.deepEqual(desktopClient(tiny), DESKTOP_MIN_CLIENT);
    const tinyLeft = resizeDesktopFrame(start, { left: true, top: true }, 5000, 5000);
    assert.deepEqual([tinyLeft.x + tinyLeft.width, tinyLeft.y + tinyLeft.height], [1600, 932], "从左上角缩到最小，右下角还在原处");
    // 本来就比最小尺寸小的窗口：拖边不会一下子撑大，只是不能再缩
    const small = { x: 800, y: 400, width: 200, height: 152 };
    assert.deepEqual(resizeDesktopFrame(small, { left: true }, 1, 0), { x: 800, y: 400, width: 200, height: 152 }, "往里拖 1 像素：不跳");
    assert.deepEqual(resizeDesktopFrame(small, { left: true }, -30, 0), { x: 770, y: 400, width: 230, height: 152 }, "往外拖照常变大");
    // 跟着窗口重新排版：内容就是内容区，缩放 1、正好铺满
    const relayout = desktopWindowPlacementIn({ x: 320, y: 100, width: 1080, height: 712 }, { width: 1080, height: 680 });
    assert.equal(relayout.scale, 1);
    assert.deepEqual(relayout.content, { x: 320, y: 132, width: 1080, height: 680 });
    // 纸：按比例缩放、居中放进内容区
    const paper = desktopWindowPlacementIn({ x: 0, y: 0, width: 800, height: 632 }, { width: 1600, height: 1000 });
    assert.equal(paper.scale, 0.5);
    assert.deepEqual(paper.content, { x: 0, y: 32 + 50, width: 800, height: 500 });
    // 最大化（外框就是整个工作区）和以前的最大化摆法一样
    assert.deepEqual(desktopWindowPlacementIn(desktopWorkArea(), { width: 800, height: 500 }), desktopWindowPlacement({ width: 800, height: 500 }, { maximized: true }));
  });

  await test("devices：设备代号判断、默认设备与手机型号查找（找不到时回退到第一个）", () => {
    assert.deepEqual(DEVICE_IDS, ["book", "desktop", "phone"]);
    assert.equal(DEVICE_LABELS.book, "书籍");
    assert.equal(DEVICE_LABELS.desktop, "电脑");
    assert.equal(DEVICE_LABELS.phone, "手机");
    assert.equal(isDeviceId("book"), true);
    assert.equal(isDeviceId("desktop"), true);
    assert.equal(isDeviceId("phone"), true);
    assert.equal(isDeviceId("tablet"), false);
    assert.equal(isDeviceId(null), false);
    assert.equal(defaultDevice("graphic"), "book");
    assert.equal(defaultDevice("ui"), "desktop");

    assert.equal(PHONE_MODELS.length, 4);
    assert.equal(phoneModel("pixel-8").label, "Pixel 8");
    assert.equal(phoneModel("iphone-se").cutout, "notch");
    assert.equal(phoneModel("unknown-phone").id, "iphone-15");
    assert.equal(phoneModel(undefined).id, "iphone-15");
  });

  await test("devices：fitScale 支持四边留白、最大倍数限制与零尺寸回退", () => {
    assert.equal(fitScale({ width: 500, height: 400 }, { width: 1000, height: 800 }), 2);
    assert.equal(fitScale({ width: 500, height: 400 }, { width: 1000, height: 800 }, { max: 1 }), 1);
    assert.equal(fitScale({ width: 1000, height: 500 }, { width: 600, height: 600 }, { padding: 50 }), 0.5);
    assert.equal(fitScale({ width: 0, height: 500 }, { width: 600, height: 600 }), 1);
    assert.equal(fitScale({ width: 500, height: 500 }, { width: 40, height: 40 }, { padding: 25 }), 1);
  });

  await test("devices：desktopWindowPlacement 正常居中、超大窗口按 24px 余量缩小、最大化铺满可用区", () => {
    assert.deepEqual(DESKTOP_SCREEN, { width: 1920, height: 1080, taskbar: 48 });

    // 正常放得下：可用区 1920×1032，窗口外框 800×(600+32)=800×632
    const normal = desktopWindowPlacement({ width: 800, height: 600 });
    assert.equal(normal.scale, 1);
    assert.deepEqual(normal.frame, { x: 560, y: 200, width: 800, height: 632 });
    assert.deepEqual(normal.content, { x: 560, y: 232, width: 800, height: 600 });

    // 超大窗口：可用区四边留 24px 后外框最多 1872×984，去掉 32px 标题栏后内容最多 1872×952
    const huge = desktopWindowPlacement({ width: 1872 * 2, height: 952 * 2 });
    assert.equal(huge.scale, 0.5);
    assert.deepEqual(huge.frame, { x: 24, y: 24, width: 1872, height: 984 });
    assert.deepEqual(huge.content, { x: 24, y: 56, width: 1872, height: 952 });

    // 最大化：外框占满 1920×1032，去掉 32px 标题栏后区域为 1920×1000，内容等比缩放并居中
    const max = desktopWindowPlacement({ width: 800, height: 500 }, { maximized: true });
    assert.equal(max.scale, 2); // min(1920/800=2.4, 1000/500=2) = 2
    assert.deepEqual(max.frame, { x: 0, y: 0, width: 1920, height: 1032 });
    assert.deepEqual(max.content, { x: 160, y: 32, width: 1600, height: 1000 });
  });

  await test("devices：phoneScreenPlacement 竖屏刚好、超高滚动、横屏左右避让与 viewFit 视口居中", () => {
    const ip15 = phoneModel("iphone-15"); // 393×852, safeTop 54, safeBottom 34 → 安全区 393×764

    // 竖屏刚好放进安全区
    const fit = phoneScreenPlacement({ width: 393, height: 700 }, ip15);
    assert.deepEqual(fit.screen, { width: 393, height: 852 });
    assert.equal(fit.scale, 1);
    assert.equal(fit.scroll, false);
    assert.deepEqual(fit.content, { x: 0, y: 54, width: 393, height: 700 });

    // 竖屏内容缩放后比安全区高，触发滚动
    const tall = phoneScreenPlacement({ width: 393, height: 900 }, ip15);
    assert.equal(tall.scroll, true);
    assert.deepEqual(tall.content, { x: 0, y: 54, width: 393, height: 900 });

    // 横屏：屏幕 852×393，左边去掉 safeTop(54)、右边去掉 safeBottom(34)，安全区宽 764、高 393
    const land = phoneScreenPlacement({ width: 382, height: 150 }, ip15, { landscape: true });
    assert.deepEqual(land.screen, { width: 852, height: 393 });
    assert.equal(land.scale, 2);
    assert.equal(land.scroll, false);
    assert.deepEqual(land.content, { x: 54, y: 0, width: 764, height: 300 });

    // viewFit：小于视口时不放大（max=1），大于视口时缩小并居中
    assert.deepEqual(viewFit({ width: 400, height: 300 }, { width: 1000, height: 800 }, 32), {
      scale: 1,
      x: 300,
      y: 250,
    });
    assert.deepEqual(viewFit({ width: 1800, height: 900 }, { width: 1000, height: 800 }, 50), {
      scale: 0.5,
      x: 50,
      y: 175,
    });
  });
}

async function pdfTests(): Promise<void> {
  await test("devices：按 PDF 看时一页纸的缩放（宽和高都放得下、最多 1.6 倍）和页间距（高度的 4%），播放页和编辑器同一个算法", () => {
    const a4 = { width: 793.7, height: 1122.5 };
    assert.ok(Math.abs(pdfPageScale(a4, { width: 1568, height: 804 }) - 804 / 1122.5) < 1e-9, "竖的 A4 按高放");
    const spread = { width: 1587.4, height: 1122.5 };
    assert.ok(Math.abs(pdfPageScale(spread, { width: 1000, height: 804 }) - 1000 / 1587.4) < 1e-9, "跨页按宽放");
    assert.equal(pdfPageScale({ width: 100, height: 100 }, { width: 4000, height: 4000 }), 1.6, "最多放大 1.6 倍");
    assert.equal(pdfPageScale({ width: 100000, height: 100 }, { width: 100, height: 100 }), 0.05, "最小 0.05");
    assert.equal(pdfPageScale({ width: 0, height: 100 }, { width: 100, height: 100 }), 1);
    assert.equal(pdfPageGap(900), 36);
    assert.equal(pdfPageGap(0), 0);
  });

  await test("devices：按 PDF 往下滚时“正在看”的页——滚到最上面是第一页、最下面是最后一页（页很矮时中心到不了正中），中间按离正中最近的那一页", () => {
    // 四张名片，每张 150 高、间距 30，看页面的地方 700 高：第一张和最后一张的中心永远到不了正中
    const cards = [0, 1, 2, 3].map((i) => ({ y: 30 + i * 180, height: 150 }));
    const max = 30 + 4 * 180 - 700;
    assert.equal(pdfPageInView(cards, 0 + 350, { top: 0, max }), 0, "最上面：第一张，不是中心离正中更近的第二张");
    assert.equal(pdfPageInView(cards, max + 350, { top: max, max }), 3, "最下面：最后一张");
    assert.equal(pdfPageInView(cards, 30 + 350, { top: 30, max }), 2, "中间：按离正中最近的（第三张的中心 465 离 380 最近）");
    // 放得下、滚不动：是第一页
    assert.equal(pdfPageInView(cards.slice(0, 2), 350, { top: 0, max: 0 }), 0);
    assert.equal(pdfPageInView([], 350, { top: 0, max: 0 }), -1);
    // 正常的 A4：中间那一页
    const a4 = [0, 1, 2].map((i) => ({ y: 40 + i * 900, height: 860 }));
    assert.equal(pdfPageInView(a4, 900 + 400, { top: 900, max: 1800 }), 1);
  });
}

async function dockTests(): Promise<void> {
  await test("dock：电脑预览里窗口拖过大小后拖停靠区里上下叠放的分隔条，分栏按实际排版的窗口高度算（不跳），设计尺寸不变", () => {
    const layout: DockLayoutSpec = {
      areas: {
        left: { size: 240, groups: [{ tabs: ["a"], active: "a" }, { tabs: ["b"], active: "b" }] },
        right: { groups: [] },
        top: { groups: [] },
        bottom: { groups: [] },
      },
      floating: [],
    } as DockLayoutSpec;
    const scene: Scene = {
      version: 1,
      root: "win",
      nodes: {
        win: { type: "Window", width: 1280, height: 800, docks: ["a", "b"], dockLayout: layout, children: ["a", "b"] },
        a: { type: "Dock", width: 240, height: 280, title: "A" },
        b: { type: "Dock", width: 240, height: 280, title: "B" },
      },
    } as unknown as Scene;
    const win = scene.nodes.win;
    const drawnA = (spec: DockLayoutSpec, h: number) => computeDockWindowLayout(scene, "win", win, 1280, 0, h, true, () => true, spec).dockBoxes.get("a")!.height;
    for (const height of [500, 1000]) {
      const before = drawnA(layout, height);
      const resized = dockResizeSplit(layout, scene, win, "left", 0, before + 30, dockWindowFrame(scene, win, { width: 1280, height }));
      const after = drawnA(resized, height);
      assert.ok(Math.abs(after - (before + 30)) <= 1, `窗口高 ${height}：分隔条往下拖 30，上面一格从 ${before} 变成 ${after}`);
    }
    // 不给窗口大小时照旧按设计尺寸（800）算
    const at800 = drawnA(layout, 800);
    const designOnly = dockResizeSplit(layout, scene, win, "left", 0, at800 + 30);
    assert.ok(Math.abs(drawnA(designOnly, 800) - (at800 + 30)) <= 1);
  });
}

// 桌面版（Tauri）的“▶ 独立预览”：窗口接口用 @tauri-apps/api 自带的 mockIPC 模拟。
// 要在加载 previewwindow.ts 之前装好 window，它在加载时就判断是不是桌面版，所以放在最后跑、跑完拆掉。
async function previewWindowTests(): Promise<void> {
  const g = globalThis as Record<string, unknown>;
  const saved = ["window", "location", "sessionStorage"].map((key) => [key, Object.getOwnPropertyDescriptor(g, key)] as const);
  const define = (key: string, value: unknown) => Object.defineProperty(g, key, { value, configurable: true, writable: true });
  const store = new Map<string, string>();
  define("window", globalThis);
  define("sessionStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
  });
  define("location", new URL("http://tauri.localhost/"));
  const { mockIPC, clearMocks } = await import("@tauri-apps/api/mocks");
  const windows = new Set(["main"]);
  const log: string[] = [];
  mockIPC((cmd, args) => {
    const a = (args ?? {}) as { label?: string; options?: { label: string; url: string } };
    if (cmd === "plugin:window|get_all_windows") return [...windows];
    if (cmd === "plugin:webview|create_webview_window") {
      const o = a.options!;
      // 同名窗口还没关掉时 Tauri 建不了新的
      if (windows.has(o.label)) {
        log.push(`create-failed ${o.label}`);
        throw new Error(`a webview with label \`${o.label}\` already exists`);
      }
      windows.add(o.label);
      log.push(`create ${o.label} ${o.url}`);
      return null;
    }
    if (cmd === "plugin:window|close") {
      log.push(`close ${a.label}`);
      // 真的窗口是过一会儿才没的
      setTimeout(() => windows.delete(a.label!), 30);
      return null;
    }
    if (cmd === "plugin:window|set_focus") log.push(`focus ${a.label}`);
    return null;
  });
  try {
    const { openStandalonePreviewWindow } = await import("../src/previewwindow.ts");
    const project = {
      kind: "graphic",
      name: "作品集",
      scene: { root: "root", nodes: { root: { id: "root", type: "Board", title: "作品集", width: 210, height: 297 } } },
    } as unknown as Parameters<typeof openStandalonePreviewWindow>[0];
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

    await test("独立预览（桌面版）：第一次按总项目的地址开窗口", async () => {
      await openStandalonePreviewWindow(project);
      await settle();
      assert.deepEqual(log.splice(0), ["create preview player.html"]);
    });

    await test("独立预览（桌面版）：地址没变时接着用开着的窗口，不关掉重开", async () => {
      await openStandalonePreviewWindow(project);
      await settle();
      assert.deepEqual(log.splice(0), ["focus preview"]);
    });

    await test("回归（PR #19 审查 C1）：主窗口换到子项目后再点独立预览，预览窗口按子项目的地址重开", async () => {
      define("location", new URL("http://tauri.localhost/?part=parts/x"));
      await openStandalonePreviewWindow(project);
      await settle();
      assert.deepEqual(log.splice(0), ["close preview", "create preview player.html?part=parts%2Fx"]);
      assert.ok(windows.has("preview"));
    });

    await test("独立预览（桌面版）：不知道开着的窗口是哪个地址（换了主窗口的会话）时也关掉重开", async () => {
      store.clear();
      await openStandalonePreviewWindow(project);
      await settle();
      assert.deepEqual(log.splice(0), ["close preview", "create preview player.html?part=parts%2Fx"]);
    });
  } finally {
    clearMocks();
    for (const [key, desc] of saved) {
      if (desc) Object.defineProperty(g, key, desc);
      else delete g[key];
    }
  }
}

async function animeanLayerGroupTests(): Promise<void> {
  const animeanDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../examples/animean/design");
  const project = await loadProjectFiles(nodeIO(animeanDir), null);

  type LayerItem = { id: string; name: string; depth: number; isGroup: boolean; collapsed: boolean };
  const makeRuntime = () => {
    const rt = new Runtime(project);
    rt.start();
    return rt;
  };
  const itemsOf = (rt: Runtime) =>
    ((rt.getState("layers.items") as LayerItem[]) ?? []).map((it) => ({
      id: it.id,
      name: it.name,
      depth: Number(it.depth ?? 0),
      isGroup: Boolean(it.isGroup),
      collapsed: Boolean(it.collapsed),
    }));
  const click = (rt: Runtime, id: string) => {
    rt.dispatch(id, "mousedown");
    rt.dispatch(id, "mouseup");
    rt.dispatch(id, "click");
    rt.dispatch(null, "window.click");
  };

  await test("AnimeAn 图层组（展开态）：拖动整组到末尾时子图层跟随移动并保留 depth=1；上下移按钮整体移动且最底层不再改动", () => {
    const rt = makeRuntime();
    assert.deepEqual(itemsOf(rt).map((it) => [it.id, it.depth]), [["grp_char", 0], ["lyr_line", 1], ["lyr_bg", 0]]);
    rt.dispatch("layerList", "reorder", { from: 0, to: 2 });
    assert.deepEqual(itemsOf(rt).map((it) => [it.id, it.depth]), [["lyr_bg", 0], ["grp_char", 0], ["lyr_line", 1]]);
    assert.equal(rt.getState("layers.selectedIndex"), 1);

    click(rt, "moveLayerDownBtn");
    assert.deepEqual(itemsOf(rt).map((it) => [it.id, it.depth]), [["lyr_bg", 0], ["grp_char", 0], ["lyr_line", 1]]);
    assert.equal(rt.getState("project.statusMessage"), "当前图层已在最底层");

    click(rt, "moveLayerUpBtn");
    assert.deepEqual(itemsOf(rt).map((it) => [it.id, it.depth]), [["grp_char", 0], ["lyr_line", 1], ["lyr_bg", 0]]);
    assert.equal(rt.getState("layers.selectedIndex"), 0);
    assert.equal(rt.getState("project.statusMessage"), "图层已上移");

    click(rt, "moveLayerDownBtn");
    assert.deepEqual(itemsOf(rt).map((it) => [it.id, it.depth]), [["lyr_bg", 0], ["grp_char", 0], ["lyr_line", 1]]);
    assert.equal(rt.getState("layers.selectedIndex"), 1);
    assert.equal(rt.getState("project.statusMessage"), "图层已下移");
  });

  await test("AnimeAn 图层组（折叠态）：拖放重排与上下移均带隐藏子图层整体移动，且拖到折叠组之后绝不进入其内部", () => {
    const rt = makeRuntime();
    rt.dispatch("layerList", "toggleCollapse", { index: 0, id: "grp_char", collapsed: true });
    assert.equal(itemsOf(rt)[0].collapsed, true);

    rt.dispatch("layerList", "reorder", { from: 0, to: 2 });
    assert.deepEqual(
      itemsOf(rt).map((it) => [it.id, it.depth, it.collapsed]),
      [["lyr_bg", 0, false], ["grp_char", 0, true], ["lyr_line", 1, false]],
    );
    assert.equal(rt.getState("layers.selectedIndex"), 1);

    // 拖到折叠组之后（包含直接传折叠组下标 to=1 的程序化调用）：吸附到折叠组末尾，保持 depth=0
    rt.dispatch("layerList", "reorder", { from: 0, to: 1 });
    assert.deepEqual(
      itemsOf(rt).map((it) => [it.id, it.depth, it.collapsed]),
      [["grp_char", 0, true], ["lyr_line", 1, false], ["lyr_bg", 0, false]],
    );
    assert.equal(rt.getState("layers.selectedIndex"), 2);

    rt.dispatch("layerList", "change", 0);
    click(rt, "moveLayerDownBtn");
    assert.deepEqual(
      itemsOf(rt).map((it) => [it.id, it.depth, it.collapsed]),
      [["lyr_bg", 0, false], ["grp_char", 0, true], ["lyr_line", 1, false]],
    );
    assert.equal(rt.getState("layers.selectedIndex"), 1);
    click(rt, "moveLayerUpBtn");
    assert.deepEqual(
      itemsOf(rt).map((it) => [it.id, it.depth, it.collapsed]),
      [["grp_char", 0, true], ["lyr_line", 1, false], ["lyr_bg", 0, false]],
    );
    assert.equal(rt.getState("layers.selectedIndex"), 0);
  });

  await test("AnimeAn 图层 depth 规则：拖入展开组、组内重排、拖出到组上方与下方、上移/下移出组、防拖入自身子树", () => {
    const rt = makeRuntime();
    // 1) 把单层 lyr_bg(2) 拖入展开组 grp_char 下方（insertBefore=1 -> to=1）：depth 变为 1
    rt.dispatch("layerList", "reorder", { from: 2, to: 1 });
    assert.deepEqual(itemsOf(rt).map((it) => [it.id, it.depth]), [["grp_char", 0], ["lyr_bg", 1], ["lyr_line", 1]]);

    // 2) 防拖入自身子树：grp_char(0) 有两个子层 [0, 3)，拖到 to=1 (insertBefore=2) 应被拒绝且不改 items
    rt.dispatch("layerList", "reorder", { from: 0, to: 1 });
    assert.equal(rt.getState("project.statusMessage"), "不能将图层组拖入自身的子图层中");
    assert.deepEqual(itemsOf(rt).map((it) => [it.id, it.depth]), [["grp_char", 0], ["lyr_bg", 1], ["lyr_line", 1]]);

    // 3) 组内重排：把 lyr_bg(1) 拖到 lyr_line(2) 之后（to=2 -> insertBefore=3）：仍在组内 depth=1
    rt.dispatch("layerList", "reorder", { from: 1, to: 2 });
    assert.deepEqual(itemsOf(rt).map((it) => [it.id, it.depth]), [["grp_char", 0], ["lyr_line", 1], ["lyr_bg", 1]]);

    // 4) 把首子层 lyr_line(1) 拖到列表最顶（insertBefore=0 -> to=0）：出组 depth=0
    rt.dispatch("layerList", "reorder", { from: 1, to: 0 });
    assert.deepEqual(itemsOf(rt).map((it) => [it.id, it.depth]), [["lyr_line", 0], ["grp_char", 0], ["lyr_bg", 1]]);

    // 5) 新增顶层图层 lyr_4 在末尾，把组内 lyr_bg(2) 拖到顶层图层 lyr_4(3) 之后：出组 depth=0
    click(rt, "addLayerBtn");
    assert.deepEqual(itemsOf(rt).map((it) => [it.id, it.depth]), [["lyr_line", 0], ["grp_char", 0], ["lyr_bg", 1], ["lyr_4", 0]]);
    rt.dispatch("layerList", "reorder", { from: 2, to: 3 });
    assert.deepEqual(itemsOf(rt).map((it) => [it.id, it.depth]), [["lyr_line", 0], ["grp_char", 0], ["lyr_4", 0], ["lyr_bg", 0]]);

    // 6) moveUp 让首子层移出到组上方（depth 1→0）；moveDown 让末子层移出到组下方（depth 1→0）
    const rt2 = makeRuntime();
    rt2.dispatch("layerList", "change", 1);
    click(rt2, "moveLayerUpBtn");
    assert.deepEqual(itemsOf(rt2).map((it) => [it.id, it.depth]), [["lyr_line", 0], ["grp_char", 0], ["lyr_bg", 0]]);
    assert.equal(rt2.getState("layers.selectedIndex"), 0);
    assert.equal(rt2.getState("project.statusMessage"), "图层已上移");

    const rt3 = makeRuntime();
    rt3.dispatch("layerList", "change", 1);
    click(rt3, "moveLayerDownBtn");
    assert.deepEqual(itemsOf(rt3).map((it) => [it.id, it.depth]), [["grp_char", 0], ["lyr_line", 0], ["lyr_bg", 0]]);
    assert.equal(rt3.getState("layers.selectedIndex"), 1);
    assert.equal(rt3.getState("project.statusMessage"), "图层已下移");
  });
}

async function main(): Promise<void> {
  await boardLayoutTests();
  await bookViewTests();
  await deviceTests();
  await dockTests();
  await pdfTests();
  await animeanLayerGroupTests();
  await previewWindowTests();
  console.log(`\n全部 ${passed} 项画布排布与预览几何测试通过。`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
