// 测试计划第 5 项“编辑模式支持布局和停靠”：
// 1) 纯函数与单元断言：布局容器拖入、顺序与伸缩调整、尺寸规则（SizePolicy）、停靠面板（Dock）四侧配置、
//    菜单栏与菜单项增删改排、状态归属（owner: ui | business）标注、锁定保护与撤销/重做（history）；
// 2) 真实无头浏览器（Headless Chrome + CDP 真实鼠标事件）端到端验收：
//    从全新空项目出发，仅通过编辑模式鼠标拖拽与面板交互搭出“图层面板”（Dock + HBox 工具栏 + 列表 + 显隐栏 + 视图菜单项 + 业务状态 layer.visible），
//    并在真实浏览器内验证锁定拦截与 Ctrl+Z / Ctrl+Y 撤销重做，最后与 examples/animean/design 对跑同一套图层面板用例，结果完全一致。
import "./test-env.ts";
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { parseDocument } from "yaml";
import { check } from "../src/check.ts";
import { exportQt } from "../src/export/qt.ts";
import {
  canRedo,
  canUndo,
  cloneScene,
  createHistory,
  parseScene,
  pushHistory,
  redoHistory,
  snapshotOf,
  undoHistory,
} from "../src/history.ts";
import {
  insertOrMoveNodeInLayout,
  placeNewNodeInScene,
  reorderChildInLayout,
  setDockPanelArea,
  setWindowPartitionRole,
  updateContainerLayoutSpec,
  updateNodeGridCell,
  updateNodePropsAndMeta,
  updateNodeSizePolicy,
} from "../src/layoutedit.ts";
import { loadProjectFiles } from "../src/loader.ts";
import {
  addMenuItemToMenu,
  addMenuToWindow,
  bindDockToggleMenuItem,
  removeMenuFromWindow,
  removeMenuItemFromMenu,
  renameObjectIdInYaml,
  reorderMenuInWindow,
  reorderMenuItemInMenu,
  updateMenuInWindow,
  updateMenuItemInMenu,
} from "../src/menuedit.ts";
import {
  allStateLeaves,
  computeDockDropTarget,
  computeLayoutDropTarget,
  computeSceneLayout,
  findMenuItem,
  findStateLeaf,
  isBusinessState,
  isSceneNodeLocked,
  isValidIdentifier,
  parentOfNode,
  type Project,
  type Scene,
} from "../src/model.ts";
import { Runtime } from "../src/runtime.ts";
import {
  isValidStatePath,
  removeStateLeafInDoc,
  setStateOwnerInDoc,
  setStateOwnerInYaml,
  updateStateInitialInDoc,
  upsertBusinessEventInDoc,
  upsertGlobalConditionInDoc,
  upsertStateLeafInDoc,
  validateSimulateSteps,
  validateStateOwnerChange,
} from "../src/stateedit.ts";
import { setNodesLocked } from "../src/transform.ts";
import { nodeIO, readTree } from "./node-io.ts";
import { launchHeadlessBrowser, type HeadlessBrowser } from "./headless-browser.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..");
const animeanDesignDir = path.join(repoRoot, "examples", "animean", "design");

let passed = 0;
const queue: Array<{ name: string; fn: () => void | Promise<void> }> = [];
function test(name: string, fn: () => void | Promise<void>): void {
  queue.push({ name, fn });
}

function makeEmptyScene(): Scene {
  return {
    version: 1,
    root: "window",
    nodes: {
      window: {
        type: "Window",
        width: 1080,
        height: 680,
        title: "测试窗口",
        children: [],
      },
    },
  };
}

// ---------- 1. 纯函数与历史/锁定测试 ----------

test("布局容器拖入、顺序重排、伸缩与尺寸规则（SizePolicy）及撤销重做", () => {
  let scene = makeEmptyScene();
  let history = createHistory();

  const applySceneOp = (label: string, mut: (s: Scene) => boolean) => {
    const before = snapshotOf(scene, "");
    const next = cloneScene(scene);
    const changed = mut(next);
    assert.equal(changed, true, `操作“${label}”应当生效`);
    const after = snapshotOf(next, "");
    history = pushHistory(history, before, after, label);
    scene = next;
  };

  // 1) 拖入左停靠面板 layersDock 并设为 VBox 排版
  applySceneOp("添加停靠面板", (s) =>
    placeNewNodeInScene(s, "Dock", "layersDock", 60, 200, { width: 240, height: 580 }),
  );
  assert.deepEqual(scene.nodes.window.docks, ["layersDock"]);
  assert.equal(scene.nodes.layersDock.dockArea, "left");

  applySceneOp("开启 VBox 排版", (s) =>
    updateContainerLayoutSpec(s, "layersDock", { kind: "vbox", padding: 10, gap: 8 }),
  );
  assert.equal(scene.nodes.layersDock.layout?.kind, "vbox");

  // 2) 往 VBox 容器内依次拖入 3 个子控件，验证按落点坐标计算插入位置
  applySceneOp("放入 toolbar", (s) =>
    placeNewNodeInScene(s, "HBox", "layerToolbar", 80, 50, { width: 220, height: 30 }, { targetContainerId: "layersDock" }),
  );
  applySceneOp("放入 visBar", (s) =>
    placeNewNodeInScene(s, "HBox", "layerVisibilityBar", 80, 500, { width: 220, height: 32 }, { targetContainerId: "layersDock" }),
  );
  // 落在 toolbar 与 visBar 中间时，computeLayoutDropTarget 应算出 insertIndex = 1
  const boxesMid = computeSceneLayout(scene);
  const dropMid = computeLayoutDropTarget(scene, "layersDock", { x: 80, y: 75 }, boxesMid);
  assert.ok(dropMid);
  assert.equal(dropMid.insertIndex, 1);

  applySceneOp("中间插入 layerList", (s) =>
    placeNewNodeInScene(s, "List", "layerList", 80, 75, { width: 220, height: 220 }, { targetContainerId: "layersDock", boxes: boxesMid }),
  );
  assert.deepEqual(scene.nodes.layersDock.children, ["layerToolbar", "layerList", "layerVisibilityBar"]);

  // 3) 设置 layerList 的 stretch = 1 与 vertical = expanding，验证排版高度自动撑满剩余空间
  applySceneOp("设置 layerList 伸缩", (s) =>
    updateNodeSizePolicy(s, "layerList", { stretch: 1, vertical: "expanding", minHeight: 100 }),
  );
  const boxesAfterStretch = computeSceneLayout(scene);
  const listBox = boxesAfterStretch.get("layerList")!;
  assert.ok(listBox.height > 400, `layerList 应撑满停靠面板剩余高度，实际高度 ${listBox.height}`);

  // 4) 调整子控件顺序（上移/下移）
  applySceneOp("上移 layerList", (s) => reorderChildInLayout(s, "layerList", -1, true));
  assert.deepEqual(scene.nodes.layersDock.children, ["layerList", "layerToolbar", "layerVisibilityBar"]);

  // 5) 撤销与重做验证
  assert.equal(canUndo(history), true);
  const u1 = undoHistory(history, snapshotOf(scene, ""));
  history = u1.stack;
  scene = parseScene(u1.snapshot!.sceneText);
  assert.deepEqual(scene.nodes.layersDock.children, ["layerToolbar", "layerList", "layerVisibilityBar"]);

  assert.equal(canRedo(history), true);
  const r1 = redoHistory(history, snapshotOf(scene, ""));
  history = r1.stack;
  scene = parseScene(r1.snapshot!.sceneText);
  assert.deepEqual(scene.nodes.layersDock.children, ["layerList", "layerToolbar", "layerVisibilityBar"]);
});

test("停靠面板四侧切换、窗口分区角色与网格单元格设置", () => {
  const scene = makeEmptyScene();
  placeNewNodeInScene(scene, "Dock", "dockA", 50, 200, { width: 200, height: 300 });
  assert.equal(scene.nodes.dockA.dockArea, "left");

  // 切换到右侧、顶部、底部
  for (const area of ["right", "top", "bottom", "left"] as const) {
    assert.equal(setDockPanelArea(scene, "dockA", area, undefined, { title: `面板-${area}`, headerHeight: 28 }), true);
    assert.equal(scene.nodes.dockA.dockArea, area);
    assert.equal(scene.nodes.dockA.headerHeight, 28);
  }

  // computeDockDropTarget 四侧落点判定
  assert.equal(computeDockDropTarget(scene, { x: 40, y: 300 })?.dockArea, "left");
  assert.equal(computeDockDropTarget(scene, { x: 1020, y: 300 })?.dockArea, "right");
  assert.equal(computeDockDropTarget(scene, { x: 540, y: 30 })?.dockArea, "top");
  assert.equal(computeDockDropTarget(scene, { x: 540, y: 640 })?.dockArea, "bottom");

  // 主窗口 central 与 statusBar 分区角色
  placeNewNodeInScene(scene, "Grid", "mainGrid", 500, 300, { width: 400, height: 300 });
  assert.equal(setWindowPartitionRole(scene, "mainGrid", "central"), true);
  assert.equal(scene.nodes.window.central, "mainGrid");

  updateContainerLayoutSpec(scene, "mainGrid", { kind: "grid", columns: 3, columnStretch: [1, 2, 1], rowStretch: [0, 1] });
  placeNewNodeInScene(scene, "Button", "cellBtn", 520, 320, { width: 80, height: 32 }, { targetContainerId: "mainGrid" });
  assert.equal(updateNodeGridCell(scene, "cellBtn", { row: 1, column: 2, rowSpan: 2, columnSpan: 1 }), true);
  assert.equal(scene.nodes.cellBtn.row, 1);
  assert.equal(scene.nodes.cellBtn.column, 2);
  assert.equal(scene.nodes.cellBtn.rowSpan, 2);
});

test("窗口顶部菜单与菜单项增删改排及停靠面板绑定", () => {
  const scene = makeEmptyScene();
  placeNewNodeInScene(scene, "Dock", "layersDock", 60, 200, { width: 240, height: 580 });
  updateNodePropsAndMeta(scene, "layersDock", { title: "图层" });

  // 一键绑定停靠面板到视图菜单
  const toggleId = bindDockToggleMenuItem(scene, "layersDock");
  assert.equal(toggleId, "menuToggleLayers");
  const item = findMenuItem(scene, "menuToggleLayers");
  assert.ok(item);
  assert.equal(item.dock, "layersDock");
  assert.equal(item.text, "图层面板");
  assert.equal(item.checkable, true);
  assert.equal(item.checked, true);

  // 新增顶层菜单与菜单项、排序与修改
  const fileMenuId = addMenuToWindow(scene, { id: "fileMenu", title: "文件" });
  assert.equal(fileMenuId, "fileMenu");
  assert.equal(reorderMenuInWindow(scene, "fileMenu", -1), true);
  assert.equal(scene.nodes.window.menuBar?.menus[0].id, "fileMenu");

  const saveItemId = addMenuItemToMenu(scene, "fileMenu", {
    id: "menuSave",
    text: "保存",
    shortcut: "Ctrl+S",
    emit: "fileSave",
  });
  assert.equal(saveItemId, "menuSave");
  assert.equal(updateMenuItemInMenu(scene, "menuSave", { text: "保存项目" }), true);
  assert.equal(findMenuItem(scene, "menuSave")?.text, "保存项目");

  const quitItemId = addMenuItemToMenu(scene, "fileMenu", { id: "menuQuit", text: "退出" });
  assert.equal(quitItemId, "menuQuit");
  assert.equal(reorderMenuItemInMenu(scene, "menuQuit", -1), true);
  assert.equal(scene.nodes.window.menuBar?.menus[0].items[0].id, "menuQuit");

  assert.equal(removeMenuItemFromMenu(scene, "menuQuit"), true);
  assert.equal(findMenuItem(scene, "menuQuit"), null);
  assert.equal(updateMenuInWindow(scene, "fileMenu", { title: "文件管理" }), true);
  assert.equal(removeMenuFromWindow(scene, "fileMenu"), true);
});

test("状态归属（owner: ui | business）标注、状态增删改与撤销重做", () => {
  const initialYaml = [
    "# 顶部注释保留",
    "state:",
    "  layer:",
    "    visible:",
    "      type: boolean",
    "      initial: true",
    "  project:",
    "    statusMessage:",
    "      type: string",
    "      initial: 就绪",
    "",
  ].join("\n");

  // 标注 layer.visible 为 business
  const afterBiz = setStateOwnerInYaml(initialYaml, "layer.visible", "business");
  assert.ok(afterBiz.includes("# 顶部注释保留"), "YAML 注释应当保留");
  assert.ok(afterBiz.includes("owner: business"), "应写入 owner: business");

  const docBiz = parseDocument(afterBiz);
  const logicBiz = docBiz.toJSON();
  assert.equal(isBusinessState(findStateLeaf(logicBiz, "layer.visible")), true);
  assert.equal(isBusinessState(findStateLeaf(logicBiz, "project.statusMessage")), false);

  // 切换回 ui
  const afterUi = setStateOwnerInYaml(afterBiz, "layer.visible", "ui");
  const logicUi = parseDocument(afterUi).toJSON();
  assert.equal(isBusinessState(findStateLeaf(logicUi, "layer.visible")), false);

  // 新增状态、修改初始值、新增业务事件、新增条件、删除状态
  const doc = parseDocument(afterBiz);
  assert.equal(
    upsertStateLeafInDoc(doc, "layers.selectedIndex", { type: "number", initial: 0, owner: "ui" }),
    true,
  );
  assert.equal(updateStateInitialInDoc(doc, "layers.selectedIndex", 2), true);
  assert.equal(
    upsertBusinessEventInDoc(doc, "layerToggleVisible", { simulateSet: "layer.visible = not layer.visible" }),
    true,
  );
  assert.equal(
    upsertGlobalConditionInDoc(doc, "canMoveLayerUp", { type: "symbol", expr: "layers.selectedIndex > 0" }),
    true,
  );
  const parsedLogic = doc.toJSON();
  assert.equal(findStateLeaf(parsedLogic, "layers.selectedIndex")?.initial, 2);
  assert.equal(parsedLogic.events.layerToggleVisible.owner, "business");
  assert.equal(parsedLogic.conditions.canMoveLayerUp.expr, "layers.selectedIndex > 0");

  assert.equal(removeStateLeafInDoc(doc, "layers.selectedIndex"), true);
  assert.equal(findStateLeaf(doc.toJSON(), "layers.selectedIndex"), null);
});

test("锁定节点及父容器继承锁定保护：禁止一切布局、尺寸、停靠与菜单改动", () => {
  const scene = makeEmptyScene();
  placeNewNodeInScene(scene, "Dock", "layersDock", 60, 200, { width: 240, height: 580 });
  updateContainerLayoutSpec(scene, "layersDock", { kind: "vbox", padding: 10, gap: 8 });
  placeNewNodeInScene(scene, "Button", "btn1", 80, 60, { width: 80, height: 30 }, { targetContainerId: "layersDock" });
  placeNewNodeInScene(scene, "Button", "btn2", 80, 120, { width: 80, height: 30 }, { targetContainerId: "layersDock" });

  // 锁定父容器 layersDock 后，子控件 btn1 继承锁定
  setNodesLocked(scene, ["layersDock"], true);
  assert.equal(isSceneNodeLocked(scene, "layersDock"), true);
  assert.equal(isSceneNodeLocked(scene, "btn1"), true);

  const snapBefore = JSON.stringify(scene);
  assert.equal(placeNewNodeInScene(scene, "Button", "btn3", 80, 160, { width: 80, height: 30 }, { targetContainerId: "layersDock" }), false);
  // 即使是 Dock 类型，目标容器锁定时也必须拒绝放入
  assert.equal(placeNewNodeInScene(scene, "Dock", "dockLocked", 80, 160, { width: 120, height: 120 }, { targetContainerId: "layersDock" }), false);
  assert.equal(reorderChildInLayout(scene, "btn1", 1, true), false);
  assert.equal(updateContainerLayoutSpec(scene, "layersDock", { kind: "hbox" }), false);
  assert.equal(updateNodeSizePolicy(scene, "btn1", { stretch: 2 }), false);
  assert.equal(setDockPanelArea(scene, "layersDock", "right"), false);
  assert.equal(updateNodePropsAndMeta(scene, "btn1", { width: 120 }, { text: "被改了" }), false);
  assert.equal(JSON.stringify(scene), snapBefore, "锁定状态下 scene 不得发生任何改动");

  // 解锁后恢复可编辑
  setNodesLocked(scene, ["layersDock"], false);
  assert.equal(reorderChildInLayout(scene, "btn1", 1, true), true);
  assert.deepEqual(scene.nodes.layersDock.children, ["btn2", "btn1"]);

  // 当容器未锁定但子控件 btn1 锁定时，修改容器排版（如切换为自由定位或改变排版参数）会被拒绝，不改动锁定子控件
  setNodesLocked(scene, ["btn1"], true);
  const snapChildLocked = JSON.stringify(scene);
  assert.equal(updateContainerLayoutSpec(scene, "layersDock", null, true), false);
  assert.equal(updateContainerLayoutSpec(scene, "layersDock", { kind: "hbox" }), false);
  assert.equal(JSON.stringify(scene), snapChildLocked, "子控件锁定时不得改写父容器排版参数");
  setNodesLocked(scene, ["btn1"], false);
});

test("审核回归：主窗口分区切换防孤儿/防双挂载、Dock 移入普通容器降级及导出 Qt 合法性", async () => {
  const animeanProj = await loadProjectFiles(nodeIO(animeanDesignDir), null);
  const scene = cloneScene(animeanProj.scene);
  assert.equal(scene.nodes.window.central, "centralArea");

  // 新增一个容器 otherBox，验证替换 centralArea 时：
  // 1) 若原 centralArea 锁定，则拒绝替换；
  // 2) 若原 centralArea 未锁定，替换后原 centralArea 降级保留在 window.children 中，绝不变成无父孤儿节点。
  placeNewNodeInScene(scene, "VBox", "otherBox", 500, 300, { width: 400, height: 300 });
  assert.equal(scene.nodes.otherBox.layout?.kind, "vbox", "新建 VBox 应自动初始化 layout: { kind: 'vbox' }");

  setNodesLocked(scene, ["centralArea"], true);
  assert.equal(setWindowPartitionRole(scene, "otherBox", "central"), false, "原 central 锁定时应拒绝替换");
  assert.equal(scene.nodes.window.central, "centralArea");

  setNodesLocked(scene, ["centralArea"], false);
  assert.equal(setWindowPartitionRole(scene, "otherBox", "central"), true);
  assert.equal(scene.nodes.window.central, "otherBox");
  assert.equal(parentOfNode(scene, "centralArea"), "window", "被顶替的旧 centralArea 必须保留在 window.children 中而不变成孤儿");

  // 把当前作为 central 的 otherBox 直接通过 setDockPanelArea 改为停靠面板：window.central 必须同步清空，不得双重挂载
  assert.equal(setDockPanelArea(scene, "otherBox", "right"), true);
  assert.equal(scene.nodes.window.central, undefined, "central 节点转为 Dock 后应清理 window.central");
  assert.ok(scene.nodes.window.docks?.includes("otherBox"));

  // 恢复 centralArea 为 central，并把原本是 Dock 的 layersDock 移入 centralArea.children：
  // 必须自动清理 Dock 专属字段（dockArea、headerHeight、type: Dock -> VBox）以及菜单项关联
  assert.equal(setWindowPartitionRole(scene, "centralArea", "central"), true);
  assert.equal(insertOrMoveNodeInLayout(scene, "layersDock", "centralArea", 0), true);
  assert.equal(scene.nodes.window.docks?.includes("layersDock"), false);
  assert.equal(scene.nodes.layersDock.type, "VBox");
  assert.equal(scene.nodes.layersDock.dockArea, undefined);
  assert.equal(scene.nodes.layersDock.headerHeight, undefined);
  assert.equal(findMenuItem(scene, "menuToggleLayers")?.dock, undefined);

  // 验证此时项目检查 0 错误，且导出 Qt 生成的 Ui.cpp 不会重复把 layersDock 声明为 QDockWidget
  const testProj: Project = { ...animeanProj, scene };
  const errs = check(testProj).filter((p) => p.level === "error");
  assert.deepEqual(errs, []);
  const qtRes = exportQt(
    testProj,
    {
      runtimeJs: "",
      generated: readTree(path.join(repoRoot, "app", "qt-templates", "generated")),
      scaffold: readTree(path.join(repoRoot, "app", "qt-templates", "scaffold")),
    },
    null,
  );
  assert.deepEqual(qtRes.problems.filter((p) => p.level === "error"), []);
  const uiCpp = qtRes.files.get("ui_binding/Ui.cpp") ?? "";
  const dockDeclMatches = uiCpp.match(/QDockWidget\s*\*\s*layersDock\b/g) ?? [];
  assert.equal(dockDeclMatches.length, 0, "降级为普通子容器后不应再生成 QDockWidget* layersDock");
});

test("审核回归：状态归属冲突拦截、simulate 目标归属校验、跨表唯一性、保留字拦截与菜单项重命名同步 YAML", () => {
  // 1) 保留字与状态路径段数校验
  assert.equal(isValidIdentifier("true"), false);
  assert.equal(isValidIdentifier("and"), false);
  assert.equal(isValidIdentifier("value"), false);
  assert.equal(isValidIdentifier("validName1"), true);
  assert.equal(isValidStatePath("singleSeg"), false, "单段路径不得作为状态路径");
  assert.equal(isValidStatePath("true.flag"), false, "含保留字的路径应被拒绝");
  assert.equal(isValidStatePath("layer.visible"), true);

  // 2) 状态叶子与分组前缀覆盖保护、归属双向冲突拦截与 simulate 目标校验
  const yamlText = [
    "state:",
    "  layer:",
    "    visible:",
    "      type: boolean",
    "      initial: true",
    "      owner: business",
    "  layers:",
    "    selectedIndex:",
    "      type: number",
    "      initial: 0",
    "events:",
    "  layerToggleVisible:",
    "    owner: business",
    "    simulate:",
    "      - set: layer.visible = not layer.visible",
    "objects:",
    "  layerList:",
    "    bind: layers.selectedIndex",
    "",
  ].join("\n");
  const doc = parseDocument(yamlText);
  const scene = makeEmptyScene();
  placeNewNodeInScene(scene, "Dock", "layersDock", 60, 200, { width: 240, height: 580 });
  addMenuToWindow(scene, { id: "viewMenu", title: "视图" });
  addMenuItemToMenu(scene, "viewMenu", { id: "menuSave", text: "保存" });

  // 穿过已有叶子 layer.visible 写入子路径 layer.visible.sub 应拒绝；覆盖已有分组 layer 应拒绝
  assert.equal(upsertStateLeafInDoc(doc, "layer.visible.sub", { type: "boolean", initial: false }, scene), false);
  assert.equal(upsertStateLeafInDoc(doc, "layer", { type: "string", initial: "" }, scene), false);

  // layer.visible 在业务事件 simulate 中被修改，禁止切回 ui
  assert.ok(validateStateOwnerChange(doc.toJSON(), "layer.visible", "ui") !== null);
  assert.equal(setStateOwnerInDoc(doc, "layer.visible", "ui"), false);

  // layers.selectedIndex 被 layerList.bind 绑定，禁止切为 business
  assert.ok(validateStateOwnerChange(doc.toJSON(), "layers.selectedIndex", "business") !== null);
  assert.equal(setStateOwnerInDoc(doc, "layers.selectedIndex", "business"), false);

  // 业务事件 simulate 试图修改 ui 状态 layers.selectedIndex 或不存在的状态时应被拒绝
  assert.ok(validateSimulateSteps(doc.toJSON(), [{ set: "layers.selectedIndex = 1" }]) !== null);
  assert.equal(upsertBusinessEventInDoc(doc, "badBizEvent", { simulateSet: "layers.selectedIndex = 1" }), false);
  assert.equal(upsertBusinessEventInDoc(doc, "badBizEvent2", { simulateSet: "unknown.state = 1" }), false);

  // 3) 跨表重名拦截（控件、菜单/菜单项、状态根名、全局条件）
  assert.equal(upsertStateLeafInDoc(doc, "layersDock.flag", { type: "boolean", initial: false }, scene), false, "状态根名与控件重名应拒绝");
  assert.equal(upsertStateLeafInDoc(doc, "viewMenu.flag", { type: "boolean", initial: false }, scene), false, "状态根名与菜单重名应拒绝");
  assert.equal(upsertGlobalConditionInDoc(doc, "layers", { type: "symbol", expr: "layers.selectedIndex >= 0" }, scene), false, "条件名与状态根名重名应拒绝");
  assert.equal(upsertGlobalConditionInDoc(doc, "layersDock", { type: "symbol", expr: "layers.selectedIndex >= 0" }, scene), false, "条件名与控件重名应拒绝");
  assert.equal(upsertGlobalConditionInDoc(doc, "menuSave", { type: "symbol", expr: "layers.selectedIndex >= 0" }, scene), false, "条件名与菜单项重名应拒绝");
  assert.equal(addMenuToWindow(scene, { id: "layers", title: "冲突菜单" }, "window", doc.toJSON()), null, "菜单 ID 与状态根名重名应拒绝");
  assert.equal(addMenuItemToMenu(scene, "viewMenu", { id: "layersDock", text: "冲突项" }, "window", doc.toJSON()), null, "菜单项 ID 与控件重名应拒绝");

  // 4) 菜单项重命名时同步更新 YAML 中的 objects.<itemId>
  const yamlWithMenuObj = [
    "state:",
    "  layers:",
    "    selectedIndex:",
    "      type: number",
    "      initial: 0",
    "objects:",
    "  menuSave:",
    "    props:",
    "      enabled: layers.selectedIndex >= 0",
    "",
  ].join("\n");
  const logicObj = parseDocument(yamlWithMenuObj).toJSON();
  assert.equal(updateMenuItemInMenu(scene, "menuSave", { id: "menuSaveProject" }, "window", logicObj), true);
  const renamedYaml = renameObjectIdInYaml(yamlWithMenuObj, "menuSave", "menuSaveProject");
  assert.ok(renamedYaml.includes("menuSaveProject:"), "YAML 中 objects.menuSave 应同步重命名为 menuSaveProject");
  assert.ok(!renamedYaml.includes("menuSave:"), "YAML 中不应残留旧键 menuSave");
});

// ---------- 2. 真实无头浏览器（Headless Chrome + CDP 真实鼠标事件）端到端测试 ----------

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
    srv.on("error", reject);
  });
}

class CdpSession {
  private ws: WebSocket;
  private seq = 1;
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(String(ev.data)) as { id?: number; result?: unknown; error?: { message: string } };
      if (msg.id && this.pending.has(msg.id)) {
        const p = this.pending.get(msg.id)!;
        this.pending.delete(msg.id);
        if (msg.error) p.reject(new Error(msg.error.message));
        else p.resolve(msg.result);
      }
    });
  }

  static async connect(wsUrl: string): Promise<CdpSession> {
    const ws = new WebSocket(wsUrl);
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener("open", () => resolve(), { once: true });
      ws.addEventListener("error", (e) => reject(new Error(`CDP WebSocket error: ${String(e)}`)), { once: true });
    });
    return new CdpSession(ws);
  }

  send<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const id = this.seq++;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
    });
  }

  async eval<T = unknown>(expression: string): Promise<T> {
    const res = await this.send<{ result: { value?: T }; exceptionDetails?: { text: string } }>(
      "Runtime.evaluate",
      { expression, returnByValue: true, awaitPromise: true },
    );
    if (res.exceptionDetails) {
      throw new Error(`Browser eval error: ${res.exceptionDetails.text}\nExpr: ${expression}`);
    }
    return res.result.value as T;
  }

  async waitForSelector(selector: string, timeoutMs = 8000): Promise<{ x: number; y: number; width: number; height: number }> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const box = await this.eval<{ x: number; y: number; width: number; height: number } | null>(`(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        if (!el) return null;
        el.scrollIntoView({ block: "nearest", inline: "nearest" });
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) return null;
        return { x: r.left + r.width / 2, y: r.top + r.height / 2, width: r.width, height: r.height };
      })()`);
      if (box) return box;
      await new Promise((r) => setTimeout(r, 40));
    }
    const debugInfo = await this.eval<string>(`JSON.stringify({ url: location.href, body: document.body?.innerText?.slice(0, 500) })`).catch(() => "unknown");
    throw new Error(`等待选择器超时: ${selector} (${debugInfo})`);
  }

  async mouseClick(x: number, y: number): Promise<void> {
    await this.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y, button: "left" });
    await this.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1 });
    await this.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", buttons: 0, clickCount: 1 });
    await new Promise((r) => setTimeout(r, 25));
  }

  async clickSelector(selector: string): Promise<void> {
    const box = await this.waitForSelector(selector);
    await this.mouseClick(Math.round(box.x), Math.round(box.y));
  }

  async mouseDrag(x1: number, y1: number, x2: number, y2: number, steps = 5): Promise<void> {
    await this.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: Math.round(x1), y: Math.round(y1), button: "none" });
    await this.send("Input.dispatchMouseEvent", {
      type: "mousePressed",
      x: Math.round(x1),
      y: Math.round(y1),
      button: "left",
      buttons: 1,
      clickCount: 1,
    });
    for (let i = 1; i <= steps; i++) {
      const cx = Math.round(x1 + ((x2 - x1) * i) / steps);
      const cy = Math.round(y1 + ((y2 - y1) * i) / steps);
      await this.send("Input.dispatchMouseEvent", {
        type: "mouseMoved",
        x: cx,
        y: cy,
        button: "left",
        buttons: 1,
      });
      await new Promise((r) => setTimeout(r, 8));
    }
    await this.send("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x: Math.round(x2),
      y: Math.round(y2),
      button: "left",
      buttons: 0,
      clickCount: 1,
    });
    await new Promise((r) => setTimeout(r, 45));
  }

  async setInputValue(selector: string, value: string): Promise<void> {
    await this.waitForSelector(selector);
    await this.eval(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) throw new Error("Missing input: " + ${JSON.stringify(selector)});
      el.focus();
      el.value = ${JSON.stringify(value)};
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      el.blur();
    })()`);
    await new Promise((r) => setTimeout(r, 25));
  }

  close(): void {
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
}

/**
 * 对任意项目的图层面板运行同一套交互用例，返回每一步后的状态与视图快照。
 */
function runLayerPanelSuite(project: Project) {
  const runtime = new Runtime(project);
  runtime.start();

  const snap = (tag: string) => {
    const boxes = computeSceneLayout(project.scene, {
      isVisible: (id) => runtime.view(id).visible,
      getProp: (id, prop) => runtime.view(id).props[prop] ?? null,
    });
    const dockBox = boxes.get("layersDock");
    const listBox = boxes.get("layerList");
    const rawItems = runtime.getState("layers.items");
    const items = Array.isArray(rawItems) ? (rawItems as Array<Record<string, unknown>>) : [];
    const listViewProps = runtime.view("layerList").props;
    const listViewItems = Array.isArray(listViewProps.items) ? listViewProps.items : [];
    const rawPad = project.scene.nodes.layersDock.layout?.padding ?? 0;
    const dockPadding = Array.isArray(rawPad) ? rawPad[1] + rawPad[3] : rawPad * 2;
    return {
      tag,
      layerVisible: runtime.getState("layer.visible"),
      selectedIndex: runtime.getState("layers.selectedIndex"),
      nextId: runtime.getState("layers.nextId"),
      itemCount: items.length,
      itemLockedFlags: items.map((it) => Boolean(it.locked)),
      itemVisibleFlags: items.map((it) => Boolean(it.visible)),
      statusMessage: runtime.getState("project.statusMessage"),
      views: {
        layersDockVis: runtime.view("layersDock").visible,
        layerListValue: listViewProps.value,
        layerListCount: listViewItems.length,
        layerListEnabled: listViewProps.enabled,
        addBtnEnabled: runtime.view("addLayerBtn").enabled,
        removeBtnEnabled: runtime.view("removeLayerBtn").enabled,
        upBtnEnabled: runtime.view("moveLayerUpBtn").enabled,
        downBtnEnabled: runtime.view("moveLayerDownBtn").enabled,
        visLabelProps: runtime.view("layerVisibleLabel").props,
        toggleBtnProps: runtime.view("toggleVisibleBtn").props,
      },
      geometry: {
        listFillsDockWidth: (listBox?.width ?? 0) === (dockBox?.width ?? 0) - dockPadding,
        listExpanding:
          project.scene.nodes.layerList.size?.vertical === "expanding" && (listBox?.height ?? 0) > 100,
      },
    };
  };

  const click = (id: string) => {
    runtime.dispatch(id, "mousedown");
    runtime.dispatch(id, "mouseup");
    runtime.dispatch(id, "click");
    runtime.dispatch(null, "window.click");
  };

  const results = [];
  results.push(snap("initial"));

  // 1) 点击新建图层按钮
  click("addLayerBtn");
  results.push(snap("after-add"));

  // 2) 点击上移图层按钮
  click("moveLayerUpBtn");
  results.push(snap("after-move-up"));

  // 3) 点击下移图层按钮
  click("moveLayerDownBtn");
  results.push(snap("after-move-down"));

  // 4) 点击切换显隐按钮（触发业务事件 layerToggleVisible 的 simulate）
  click("toggleVisibleBtn");
  results.push(snap("after-toggle-visible-1"));
  click("toggleVisibleBtn");
  results.push(snap("after-toggle-visible-2"));

  // 5) 点击删除图层按钮
  click("removeLayerBtn");
  results.push(snap("after-remove"));

  // 6) 点击顶部菜单项 menuToggleLayers 隐藏再显示停靠面板
  click("menuToggleLayers");
  results.push(snap("after-menu-hide-dock"));
  click("menuToggleLayers");
  results.push(snap("after-menu-show-dock"));

  return results;
}

test("Headless Chrome 真实鼠标拖拽与面板操作：从空项目搭出图层面板并与 examples/animean/design 对跑用例", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "vf-layout-edit-"));
  fs.mkdirSync(path.join(tmpDir, "ui"), { recursive: true });
  fs.mkdirSync(path.join(tmpDir, "logic"), { recursive: true });
  fs.mkdirSync(path.join(tmpDir, "docs"), { recursive: true });

  fs.writeFileSync(
    path.join(tmpDir, "project.json"),
    JSON.stringify({ name: "图层面板验收", pageDoc: "docs/窗口.md" }, null, 2) + "\n",
  );
  fs.writeFileSync(path.join(tmpDir, "docs", "窗口.md"), "# 图层面板验收\n");
  fs.writeFileSync(
    path.join(tmpDir, "ui", "scene.json"),
    JSON.stringify(
      {
        version: 1,
        root: "window",
        nodes: {
          window: {
            type: "Window",
            width: 1080,
            height: 680,
            title: "AnimeAn 动画工作台",
            children: [],
          },
        },
      },
      null,
      2,
    ) + "\n",
  );
  fs.writeFileSync(
    path.join(tmpDir, "logic", "app.logic.yaml"),
    "state: {}\nconditions: {}\nevents: {}\nobjects: {}\n",
  );

  const prevEnv = process.env.VF_PROJECT;
  process.env.VF_PROJECT = tmpDir;

  const vitePort = await getFreePort();
  const cdpPort = await getFreePort();

  const { createServer } = await import("vite");
  const server = await createServer({
    root: path.join(repoRoot, "app"),
    configFile: path.join(repoRoot, "app", "vite.config.ts"),
    server: { port: vitePort, strictPort: true, host: "127.0.0.1" },
    logLevel: "silent",
  });
  await server.listen();

  let browser: HeadlessBrowser | null = null;
  let cdp: CdpSession | null = null;

  try {
    browser = launchHeadlessBrowser(`http://127.0.0.1:${vitePort}/`, ["--window-size=1600,1000", `--remote-debugging-port=${cdpPort}`]);

    // 等待 CDP 端口就绪并连接页面
    let wsUrl = "";
    let chromeExit: string | null = null;
    browser.process.once("exit", (code, signal) => {
      chromeExit = `code=${code} signal=${signal}`;
    });
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
      try {
        const res = await fetch(`http://127.0.0.1:${cdpPort}/json/list`);
        if (res.ok) {
          const targets = (await res.json()) as Array<{ type: string; webSocketDebuggerUrl?: string; url?: string }>;
          const page = targets.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
          if (page?.webSocketDebuggerUrl) {
            wsUrl = page.webSocketDebuggerUrl;
            break;
          }
        }
      } catch {
        // wait
      }
      await new Promise((r) => setTimeout(r, 80));
    }
    assert.ok(wsUrl, `应当成功连接 Headless Chrome CDP（30 秒内未就绪，Chrome ${chromeExit ?? "仍在运行"}）`);

    cdp = await CdpSession.connect(wsUrl);
    await cdp.waitForSelector("#stage");
    await cdp.waitForSelector("#tab-layout");
    await cdp.waitForSelector("#tab-menu");
    await cdp.waitForSelector("#tab-state");

    const stagePointToClient = async (sx: number, sy: number) => {
      return cdp!.eval<{ x: number; y: number }>(`(() => {
        const el = document.getElementById("stage");
        const r = el.getBoundingClientRect();
        const scaleX = r.width / (el.offsetWidth || 1);
        const scaleY = r.height / (el.offsetHeight || 1);
        return { x: r.left + ${sx} * scaleX, y: r.top + ${sy} * scaleY };
      })()`);
    };

    const dragFromPaletteToStage = async (type: string, sx: number, sy: number) => {
      // 素材面板按组收着：先进到这样素材所在的组（总览卡片上的缩略只是看的，拖不动）
      await cdp!.eval(`(() => {
        const item = document.querySelector('.palette-item[data-type="${type}"]:not(.asset-preview-item)');
        const group = item?.closest("[data-asset-group]")?.dataset.assetGroup;
        if (group && !item.closest(".asset-detail")) document.querySelector('.asset-chip.back')?.click();
        if (group && !item.closest(".asset-detail")) document.querySelector('.asset-group[data-group="' + group + '"]')?.click();
      })()`);
      const itemBox = await cdp!.waitForSelector(`.asset-detail .palette-item[data-type="${type}"]`);
      const targetPt = await stagePointToClient(sx, sy);
      await cdp!.mouseDrag(itemBox.x, itemBox.y, targetPt.x, targetPt.y);
    };

    // 1) 从左侧素材栏把 Dock 拖到主窗口左侧，重命名为 layersDock，开启 VBox 排版
    await dragFromPaletteToStage("Dock", 60, 260);
    await cdp.clickSelector("#tab-layout");
    await cdp.setInputValue("#selection-id", "layersDock");
    await cdp.setInputValue('[data-layout-field="title"]', "图层");
    await cdp.setInputValue('[data-layout-field="width"]', "240");
    await cdp.setInputValue('[data-layout-field="height"]', "580");
    await cdp.clickSelector('[data-dock-area="left"]');
    await cdp.clickSelector('[data-layout-kind="vbox"]');
    await cdp.setInputValue('[data-layout-spec="padding"]', "10");
    await cdp.setInputValue('[data-layout-spec="gap"]', "8");

    // 2) 往 layersDock 容器内拖入 HBox (layerToolbar)、HBox (layerVisibilityBar) 与 List (layerList)
    await dragFromPaletteToStage("HBox", 100, 60);
    await cdp.setInputValue("#selection-id", "layerToolbar");
    await cdp.setInputValue('[data-layout-field="width"]', "220");
    await cdp.setInputValue('[data-layout-field="height"]', "30");
    await cdp.setInputValue('[data-layout-spec="gap"]', "6");

    await dragFromPaletteToStage("HBox", 100, 140);
    await cdp.setInputValue("#selection-id", "layerVisibilityBar");
    await cdp.setInputValue('[data-layout-field="width"]', "220");
    await cdp.setInputValue('[data-layout-field="height"]', "32");
    await cdp.setInputValue('[data-layout-spec="gap"]', "8");

    // 先拖到末尾，再在画布上用真实鼠标把 layerList 拖到 layerVisibilityBar 上方完成重排，并设置主轴伸缩 stretch = 1
    await dragFromPaletteToStage("List", 100, 240);
    await cdp.setInputValue("#selection-id", "layerList");
    await cdp.setInputValue('[data-layout-field="width"]', "220");
    await cdp.setInputValue('[data-layout-field="height"]', "220");
    await cdp.clickSelector('[data-size-stretch="1"]');
    const listStartPt = await stagePointToClient(100, 240);
    const listDropPt = await stagePointToClient(100, 72);
    await cdp.mouseDrag(listStartPt.x, listStartPt.y, listDropPt.x, listDropPt.y);

    // 验证此时 layersDock.children 顺序为 ["layerToolbar", "layerList", "layerVisibilityBar"]
    const sceneAfterList = JSON.parse(fs.readFileSync(path.join(tmpDir, "ui", "scene.json"), "utf8")) as Scene;
    assert.deepEqual(sceneAfterList.nodes.layersDock.children, ["layerToolbar", "layerList", "layerVisibilityBar"]);
    assert.equal(sceneAfterList.nodes.layerList.size?.stretch, 1);
    assert.equal(sceneAfterList.nodes.layerList.size?.vertical, "expanding");

    // 3) 往 layerToolbar 内拖入 4 个按钮：addLayerBtn、removeLayerBtn、moveLayerUpBtn、moveLayerDownBtn
    const toolbarButtons = [
      { id: "addLayerBtn", text: "新建", variant: "primary", x: 30 },
      { id: "removeLayerBtn", text: "删除", variant: "danger", x: 85 },
      { id: "moveLayerUpBtn", text: "上移", variant: "secondary", x: 140 },
      { id: "moveLayerDownBtn", text: "下移", variant: "secondary", x: 195 },
    ];
    for (const b of toolbarButtons) {
      await dragFromPaletteToStage("Button", b.x, 48);
      await cdp.setInputValue("#selection-id", b.id);
      await cdp.setInputValue('[data-layout-field="width"]', "50");
      await cdp.setInputValue('[data-layout-field="height"]', "30");
      await cdp.setInputValue('[data-node-prop="text"]', b.text);
      await cdp.setInputValue('[data-node-prop="variant"]', b.variant);
    }

    // 4) 往 layerVisibilityBar (位于底部 y≈654) 内拖入 Label (layerVisibleLabel) 与 Button (toggleVisibleBtn)
    await dragFromPaletteToStage("Label", 60, 654);
    await cdp.setInputValue("#selection-id", "layerVisibleLabel");
    await cdp.setInputValue('[data-layout-field="width"]', "112");
    await cdp.setInputValue('[data-layout-field="height"]', "32");
    await cdp.clickSelector('[data-size-stretch="1"]');
    await cdp.setInputValue('[data-node-prop="text"]', "当前图层：显示");
    await cdp.setInputValue('[data-node-prop="tone"]', "normal");

    await dragFromPaletteToStage("Button", 190, 654);
    await cdp.setInputValue("#selection-id", "toggleVisibleBtn");
    await cdp.setInputValue('[data-layout-field="width"]', "100");
    await cdp.setInputValue('[data-layout-field="height"]', "32");
    await cdp.setInputValue('[data-node-prop="text"]', "隐藏图层");
    await cdp.setInputValue('[data-node-prop="variant"]', "secondary");

    // 5) 切换到“菜单”页签，一键绑定 layersDock 到“视图”菜单（生成 menuToggleLayers）
    await cdp.clickSelector("#tab-menu");
    await cdp.clickSelector('[data-menu-bind-dock="layersDock"]');
    const sceneAfterMenu = JSON.parse(fs.readFileSync(path.join(tmpDir, "ui", "scene.json"), "utf8")) as Scene;
    assert.equal(findMenuItem(sceneAfterMenu, "menuToggleLayers")?.dock, "layersDock");

    // 6) 切换到“状态”页签，创建状态、将 layer.visible 标注为 owner: business、添加业务事件与条件
    await cdp.clickSelector("#tab-state");

    const addStateViaUi = async (sPath: string, sType: string, sInit: string) => {
      await cdp!.setInputValue("[data-new-state-path]", sPath);
      await cdp!.setInputValue("[data-new-state-type]", sType);
      await cdp!.setInputValue("[data-new-state-initial]", sInit);
      await cdp!.clickSelector('[data-state-action="add-state"]');
    };

    await addStateViaUi("project.statusMessage", "string", "就绪");
    await addStateViaUi("layer.visible", "boolean", "true");
    // 点击按钮将 layer.visible 标注为业务管 (owner: business)
    await cdp.clickSelector('[data-state-owner-business="layer.visible"]');

    await addStateViaUi(
      "layers.items",
      "array",
      JSON.stringify([
        { id: 1, name: "背景层", visible: true, locked: false },
        { id: 2, name: "人物线稿", visible: true, locked: false },
        { id: 3, name: "高光层", visible: true, locked: false },
      ]),
    );
    await addStateViaUi("layers.selectedIndex", "number", "0");
    await addStateViaUi("layers.nextId", "number", "4");

    // 添加业务事件 layerToggleVisible
    await cdp.setInputValue("[data-new-bizevent-name]", "layerToggleVisible");
    await cdp.setInputValue("[data-new-bizevent-sim]", "layer.visible = not layer.visible");
    await cdp.clickSelector('[data-state-action="add-bizevent"]');

    // 添加 3 个全局条件
    const addCondViaUi = async (cid: string, expr: string) => {
      await cdp!.setInputValue("[data-new-cond-id]", cid);
      await cdp!.setInputValue("[data-new-cond-expr]", expr);
      await cdp!.clickSelector('[data-state-action="add-condition"]');
    };
    await addCondViaUi(
      "canRemoveLayer",
      "layers.items.length > 1 and layers.selectedIndex >= 0",
    );
    await addCondViaUi(
      "canMoveLayerUp",
      "layers.selectedIndex > 0",
    );
    await addCondViaUi(
      "canMoveLayerDown",
      "layers.selectedIndex >= 0 and layers.selectedIndex < layers.items.length - 1",
    );

    // 7) 在“布局”页签为各控件配置逻辑绑定（bind、动态 props、点击事件步骤）
    await cdp.clickSelector("#tab-layout");
    const selectLayerInTree = async (id: string) => {
      await cdp!.clickSelector(`#layers .layer[data-id="${id}"]`);
    };

    await selectLayerInTree("layerList");
    await cdp.setInputValue('[data-logic-bind="layerList"]', "layers.selectedIndex");
    await cdp.setInputValue('[data-logic-prop="items"]', "layers.items");
    await cdp.setInputValue('[data-logic-prop="value"]', "layers.selectedIndex");

    await selectLayerInTree("addLayerBtn");
    await cdp.setInputValue(
      '[data-logic-click-steps="addLayerBtn"]',
      JSON.stringify([
        {
          push: {
            to: "layers.items",
            item: { id: "layers.nextId", name: '"图层 " + layers.nextId', visible: true, locked: false },
          },
        },
        { set: "layers.selectedIndex = layers.items.length - 1" },
        { set: "layers.nextId = layers.nextId + 1" },
        { set: 'project.statusMessage = "已新建图层"' },
      ]),
    );

    await selectLayerInTree("removeLayerBtn");
    await cdp.setInputValue('[data-logic-prop="enabled"]', "canRemoveLayer");
    await cdp.setInputValue(
      '[data-logic-click-steps="removeLayerBtn"]',
      JSON.stringify([
        {
          if: "canRemoveLayer",
          then: [
            { remove: { from: "layers.items", index: "layers.selectedIndex" } },
            {
              if: "layers.selectedIndex >= layers.items.length",
              then: [{ set: "layers.selectedIndex = layers.items.length - 1" }],
            },
            { set: 'project.statusMessage = "已删除图层"' },
          ],
        },
      ]),
    );

    await selectLayerInTree("moveLayerUpBtn");
    await cdp.setInputValue('[data-logic-prop="enabled"]', "canMoveLayerUp");
    await cdp.setInputValue(
      '[data-logic-click-steps="moveLayerUpBtn"]',
      JSON.stringify([
        {
          if: "canMoveLayerUp",
          then: [
            { move: { in: "layers.items", from: "layers.selectedIndex", to: "layers.selectedIndex - 1" } },
            { set: "layers.selectedIndex = layers.selectedIndex - 1" },
            { set: 'project.statusMessage = "图层已上移"' },
          ],
        },
      ]),
    );

    await selectLayerInTree("moveLayerDownBtn");
    await cdp.setInputValue('[data-logic-prop="enabled"]', "canMoveLayerDown");
    await cdp.setInputValue(
      '[data-logic-click-steps="moveLayerDownBtn"]',
      JSON.stringify([
        {
          if: "canMoveLayerDown",
          then: [
            { move: { in: "layers.items", from: "layers.selectedIndex", to: "layers.selectedIndex + 1" } },
            { set: "layers.selectedIndex = layers.selectedIndex + 1" },
            { set: 'project.statusMessage = "图层已下移"' },
          ],
        },
      ]),
    );

    await selectLayerInTree("layerVisibleLabel");
    await cdp.setInputValue('[data-logic-prop="text"]', 'layer.visible ? "当前图层：显示" : "当前图层：隐藏"');

    await selectLayerInTree("toggleVisibleBtn");
    await cdp.setInputValue('[data-logic-prop="text"]', 'layer.visible ? "隐藏图层" : "显示图层"');
    await cdp.setInputValue('[data-logic-click-steps="toggleVisibleBtn"]', JSON.stringify([{ emit: "layerToggleVisible" }]));

    // 8) 在真实浏览器中验证锁定保护（含向已锁定容器拖拽控件拒绝穿透）与撤销/重做
    await selectLayerInTree("layersDock");
    await cdp.clickSelector('[data-action="lock"]');
    const lockBannerExists = await cdp.eval<boolean>(`Boolean(document.querySelector('[data-layout-locked="true"]'))`);
    assert.equal(lockBannerExists, true, "锁定 layersDock 后布局页签应显示锁定横幅并禁用控件");

    // 实操验证审核项 1：当 layersDock 已锁定时，从素材栏拖 Button 到 layersDock (100, 200) 必须被拦截，不得穿透落入 window
    const sceneWhileDockLocked = fs.readFileSync(path.join(tmpDir, "ui", "scene.json"), "utf8");
    await dragFromPaletteToStage("Button", 100, 200);
    assert.equal(
      fs.readFileSync(path.join(tmpDir, "ui", "scene.json"), "utf8"),
      sceneWhileDockLocked,
      "向已锁定的 layersDock 拖入控件应被拦截，scene.json 不得改变",
    );

    // 点击撤销按钮恢复解锁状态，再点击重做与撤销验证历史栈工作正常
    await cdp.clickSelector('[data-action="undo"]');
    const unlockedAfterUndo = await cdp.eval<boolean>(`!document.querySelector('[data-layout-locked="true"]')`);
    assert.equal(unlockedAfterUndo, true, "点击撤销应解除刚才的锁定");

    await cdp.clickSelector('[data-action="redo"]');
    const relockedAfterRedo = await cdp.eval<boolean>(`Boolean(document.querySelector('[data-layout-locked="true"]'))`);
    assert.equal(relockedAfterRedo, true, "点击重做应恢复锁定");

    await cdp.clickSelector('[data-action="undo"]');

    // 实操验证审核项 1（嵌套子容器锁定）：单独锁定子容器 layerToolbar 后，向其内部 (100, 78) 拖入 Button 不得穿透落入父容器 layersDock
    await selectLayerInTree("layerToolbar");
    await cdp.clickSelector('[data-action="lock"]');
    const sceneWhileToolbarLocked = fs.readFileSync(path.join(tmpDir, "ui", "scene.json"), "utf8");
    await dragFromPaletteToStage("Button", 100, 78);
    assert.equal(
      fs.readFileSync(path.join(tmpDir, "ui", "scene.json"), "utf8"),
      sceneWhileToolbarLocked,
      "向已锁定的子容器 layerToolbar 拖入控件应被拦截，不得穿透落入未锁定的父容器 layersDock",
    );
    await cdp.clickSelector('[data-action="undo"]');

    // 实操验证审核项 3：选中分区主窗口 window 时，布局页签应通过 childrenOfNode 列出分区子节点 layersDock
    await selectLayerInTree("window");
    const winHasDockRow = await cdp.eval<boolean>(
      `Boolean(document.querySelector('[data-layout-children="window"] [data-child-row="layersDock"]'))`,
    );
    assert.equal(winHasDockRow, true, "选中分区主窗口 window 时布局页签应显示其分区子节点列表");

    // 实操验证审核项 5：在菜单页签中尝试把菜单项 menuToggleLayers 重命名为已存在的控件名 layersDock 或保留字 true 均被拦截
    await cdp.clickSelector("#tab-menu");
    await cdp.setInputValue('[data-item-id="menuToggleLayers"]', "layersDock");
    await cdp.setInputValue('[data-item-id="menuToggleLayers"]', "true");
    const sceneAfterInvalidMenuRename = JSON.parse(fs.readFileSync(path.join(tmpDir, "ui", "scene.json"), "utf8")) as Scene;
    assert.ok(findMenuItem(sceneAfterInvalidMenuRename, "menuToggleLayers"), "与控件重名或使用保留字重命名菜单项应被拒绝");
    await cdp.clickSelector("#tab-layout");

    // 实操验证审核项 4 与审核项 6：
    // - 在状态页签中点击已被业务事件 simulate 修改的 layer.visible 的 ui 按钮、以及已被 layerList.bind 绑定的 layers.selectedIndex 的 business 按钮，均应被拦截；
    // - 含有 `<` 号的条件表达式（canMoveLayerDown）必须按纯文本渲染，不得被当作 HTML 标签吞掉或注入节点；
    // - 磁盘上的 logic/app.logic.yaml 必须为多行块格式（不含 state: { / objects: { 单行流式映射）。
    await cdp.clickSelector("#tab-state");
    await cdp.clickSelector('[data-state-owner-ui="layer.visible"]');
    await cdp.clickSelector('[data-state-owner-business="layers.selectedIndex"]');
    await cdp.setInputValue("[data-new-bizevent-name]", "badSimEvent");
    await cdp.setInputValue("[data-new-bizevent-sim]", "layers.selectedIndex = 0");
    await cdp.clickSelector('[data-state-action="add-bizevent"]');

    const condDomCheck = await cdp.eval<{ text: string; childCount: number }>(`(() => {
      const note = document.querySelector('[data-condition-row="canMoveLayerDown"] .vf-muted-note');
      return { text: note?.textContent ?? "", childCount: note?.childElementCount ?? -1 };
    })()`);
    assert.equal(
      condDomCheck.text,
      "layers.selectedIndex >= 0 and layers.selectedIndex < layers.items.length - 1",
      "含 < 的表达式应完整以纯文本显示，不被当作 HTML 标签截断",
    );
    assert.equal(condDomCheck.childCount, 0, "状态面板渲染表达式时不得注入任何 HTML 子元素");

    const savedLogicText = fs.readFileSync(path.join(tmpDir, "logic", "app.logic.yaml"), "utf8");
    assert.ok(!savedLogicText.includes("state: {"), "logic/app.logic.yaml 的 state 应使用多行块格式而非单行流式 {}");
    assert.ok(!savedLogicText.includes("objects: {"), "logic/app.logic.yaml 的 objects 应使用多行块格式而非单行流式 {}");
    assert.ok(!savedLogicText.includes("events: {"), "logic/app.logic.yaml 的 events 应使用多行块格式而非单行流式 {}");
    assert.ok(!savedLogicText.includes("conditions: {"), "logic/app.logic.yaml 的 conditions 应使用多行块格式而非单行流式 {}");

    // 9) 加载搭出来的项目与 examples/animean/design，检查无错误并对比运行结果
    const builtProject = await loadProjectFiles(nodeIO(tmpDir), null);
    const problems = check(builtProject);
    const errors = problems.filter((p) => p.level === "error");
    assert.deepEqual(errors, [], `搭出的项目不应有任何检查错误: ${JSON.stringify(errors)}`);

    // 验证 layer.visible 仍为 business，layers.selectedIndex 仍为 ui，且非法业务事件未写入
    const visLeaf = findStateLeaf(builtProject.logic, "layer.visible");
    assert.ok(visLeaf);
    assert.equal(visLeaf.owner, "business");
    assert.equal(findStateLeaf(builtProject.logic, "layers.selectedIndex")?.owner, undefined);
    assert.equal(builtProject.logic.events?.badSimEvent, undefined);
    assert.equal(allStateLeaves(builtProject.logic).length, 5);

    const animeanProject = await loadProjectFiles(nodeIO(animeanDesignDir), null);
    const builtResults = runLayerPanelSuite(builtProject);
    const animeanResults = runLayerPanelSuite(animeanProject);
    assert.deepEqual(builtResults, animeanResults, "新建项目搭出的图层面板与 examples/animean/design 对跑结果应完全一致");
    // 10) 保存与重载的时序：外部工具改文件要自动刷新，但不能丢掉界面上还没提交的东西和已经发出的修改
    const logicFile = path.join(tmpDir, "logic", "app.logic.yaml");
    const sceneFile = path.join(tmpDir, "ui", "scene.json");
    const timingProblems: string[] = [];
    const waitUntil = async (what: string, ok: () => Promise<boolean> | boolean, timeoutMs = 4000): Promise<boolean> => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (await ok()) return true;
        await new Promise((r) => setTimeout(r, 30));
      }
      timingProblems.push(what);
      return false;
    };
    const yamlEditorHas = (text: string) =>
      cdp!.eval<boolean>(`document.querySelector("#yaml-text").value.includes(${JSON.stringify(text)})`);
    const inputValue = (selector: string) =>
      cdp!.eval<string>(`document.querySelector(${JSON.stringify(selector)})?.value ?? ""`);
    const addCondition = async (cid: string) => {
      await cdp!.setInputValue("[data-new-cond-id]", cid);
      await cdp!.setInputValue("[data-new-cond-expr]", "layers.selectedIndex > 0");
      await cdp!.clickSelector('[data-state-action="add-condition"]');
    };
    await cdp.clickSelector("#tab-state");

    // 外部工具改逻辑和场景后自动刷新；表单里填了一半的内容不被重绘清掉
    await cdp.setInputValue("[data-new-cond-id]", "draftCond");
    fs.appendFileSync(logicFile, "# 外部工具改的逻辑\n");
    await waitUntil("外部修改 logic 后界面应自动刷新", () => yamlEditorHas("外部工具改的逻辑"));
    if ((await inputValue("[data-new-cond-id]")) !== "draftCond") timingProblems.push("重绘清掉了填了一半的表单");
    await cdp.setInputValue("[data-new-cond-id]", "");
    const externalScene = JSON.parse(fs.readFileSync(sceneFile, "utf8")) as Scene;
    externalScene.nodes.externalLabel = { type: "Label", x: 8, y: 8, width: 80, height: 24, props: { text: "外部" } };
    externalScene.nodes[externalScene.root].children = [...(externalScene.nodes[externalScene.root].children ?? []), "externalLabel"];
    fs.writeFileSync(sceneFile, JSON.stringify(externalScene, null, 2) + "\n");
    await waitUntil("外部修改 scene 后界面应自动刷新", () =>
      cdp!.eval<boolean>(`Boolean(document.querySelector('#layers .layer[data-id="externalLabel"]'))`),
    );

    // 鼠标按住时来了外部修改：这次点击不能因为重绘而丢掉
    const heldBox = await cdp.waitForSelector('#layers .layer[data-id="layerList"]');
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: Math.round(heldBox.x), y: Math.round(heldBox.y), button: "left" });
    await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: Math.round(heldBox.x), y: Math.round(heldBox.y), button: "left", buttons: 1, clickCount: 1 });
    fs.appendFileSync(logicFile, "# 按住时外部改的\n");
    await new Promise((r) => setTimeout(r, 650));
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: Math.round(heldBox.x), y: Math.round(heldBox.y), button: "left", buttons: 0, clickCount: 1 });
    await waitUntil("鼠标按住时的外部修改不应吞掉这次点击", () =>
      cdp!.eval<boolean>(`Boolean(document.querySelector('#layers .layer.selected[data-id="layerList"]'))`),
    );
    await waitUntil("松开鼠标后补上延后的刷新", () => yamlEditorHas("按住时外部改的"));
    await cdp.clickSelector("#tab-state");

    // 前一个写入被人为拖慢：后发的修改不能被它盖掉，两次修改都要在
    await cdp.eval(`(() => {
      const original = window.fetch;
      let delayed = 0;
      window.__vfRealFetch = original;
      window.fetch = (url, init) => {
        if (String(url).includes("/__fs/write") && String(url).includes("logic") && ++delayed === 1) {
          return new Promise((r) => setTimeout(r, 400)).then(() => original(url, init));
        }
        return original(url, init);
      };
    })()`);
    await addCondition("orderFirst");
    await addCondition("orderSecond");
    await waitUntil("前一个写入变慢时两次修改都应落盘", () => {
      const text = fs.readFileSync(logicFile, "utf8");
      return text.includes("orderFirst") && text.includes("orderSecond");
    });
    await cdp.eval(`window.fetch = window.__vfRealFetch`);

    // reload 读文件时被拖慢，期间发生本地修改：旧内容不能回到内存
    await cdp.eval(`(() => {
      const original = window.fetch;
      let delayed = 0;
      window.fetch = (url, init) => {
        if (String(url).includes("/__fs/read") && String(url).includes("logic") && ++delayed === 1) {
          return original(url, init).then((res) => new Promise((r) => setTimeout(() => r(res), 450)));
        }
        return original(url, init);
      };
    })()`);
    fs.appendFileSync(logicFile, "# 触发一次慢读取\n");
    await new Promise((r) => setTimeout(r, 300));
    await addCondition("duringSlowRead");
    await waitUntil("慢读取结束后界面应是最新内容", () => yamlEditorHas("duringSlowRead"));
    await new Promise((r) => setTimeout(r, 500));
    if (!(await yamlEditorHas("duringSlowRead"))) timingProblems.push("慢读取把旧内容带回了内存");
    await cdp.eval(`window.fetch = window.__vfRealFetch`);
    await addCondition("afterSlowRead");
    await waitUntil("慢读取之后的修改应基于最新内容", () => {
      const text = fs.readFileSync(logicFile, "utf8");
      return text.includes("duringSlowRead") && text.includes("afterSlowRead");
    });

    // 规则：YAML 编辑器里有还没保存的内容时，外部修改不覆盖编辑器，停止输入后以编辑器为准，并提示用户外部修改被忽略
    await cdp.eval(`(() => {
      const t = document.getElementById("toast");
      if (t) { t.textContent = ""; t.classList.remove("show"); }
      const el = document.querySelector("#yaml-text");
      el.value = el.value + "# 本地还没保存\\n";
      el.dispatchEvent(new Event("input", { bubbles: true }));
    })()`);
    fs.appendFileSync(logicFile, "# 编辑时外部改的\n");
    await new Promise((r) => setTimeout(r, 350));
    if (!(await yamlEditorHas("本地还没保存"))) timingProblems.push("外部修改覆盖了编辑器里没保存的内容");
    await waitUntil("YAML 防抖窗口内外部修改应弹出忽略提示", () =>
      cdp!.eval<boolean>(`(() => {
        const t = document.getElementById("toast");
        return Boolean(t && t.textContent && t.textContent.includes("外部修改") && t.textContent.includes("忽略"));
      })()`),
    );
    await waitUntil("编辑器里的内容应在停止输入后落盘", () => fs.readFileSync(logicFile, "utf8").includes("本地还没保存"));

    // 文档编辑器在 600ms 防抖窗口内遇到外部修改同一文件时，同样保留编辑器内容、事后覆盖并提示用户
    const docFile = path.join(tmpDir, "docs", "page.md");
    await cdp.clickSelector("#tab-doc");
    if (await cdp.eval<boolean>(`Boolean(document.querySelector("#doc-note button"))`)) {
      await cdp.clickSelector("#doc-note button");
      await waitUntil("创建控件说明后文档编辑框应可编辑", () => cdp!.eval<boolean>(`!document.querySelector("#doc-text").disabled`));
    }
    await cdp.eval(`(() => {
      const t = document.getElementById("toast");
      if (t) { t.textContent = ""; t.classList.remove("show"); }
      const el = document.querySelector("#doc-text");
      el.value = el.value + "\\n本地文档还没保存\\n";
      el.dispatchEvent(new Event("input", { bubbles: true }));
    })()`);
    fs.appendFileSync(docFile, "\n外部改的文档\n");
    await new Promise((r) => setTimeout(r, 350));
    await waitUntil("文档防抖窗口内外部修改应弹出忽略提示", () =>
      cdp!.eval<boolean>(`(() => {
        const t = document.getElementById("toast");
        return Boolean(t && t.textContent && t.textContent.includes("外部修改") && t.textContent.includes("忽略"));
      })()`),
    );
    await waitUntil("文档编辑器里的内容应在停止输入后落盘", () => fs.readFileSync(docFile, "utf8").includes("本地文档还没保存"));

    // 预览模式下 #stage-iframe 内部按住控件（含 iframe 重建后）时，外部修改不应在按下途中触发 renderAll()
    await cdp.eval(`(() => {
      document.getElementById("stage-iframe")?.remove();
    })()`);
    await cdp.clickSelector("#mode-preview");
    const iframeBtnPt = await cdp.eval<{ x: number; y: number } | null>(`(() => {
      const iframe = document.getElementById("stage-iframe");
      const doc = iframe?.contentDocument;
      const wrapper = doc?.querySelector('.vf-node[data-vf-id="moveLayerDownBtn"]');
      if (!iframe || !wrapper) return null;
      wrapper.__vfHeldMarker = true;
      wrapper.scrollIntoView({ block: "center", inline: "center" });
      const ir = iframe.getBoundingClientRect();
      const wr = wrapper.getBoundingClientRect();
      const scaleX = ir.width / (iframe.offsetWidth || 1);
      const scaleY = ir.height / (iframe.offsetHeight || 1);
      return {
        x: ir.left + (wr.left + wr.width / 2) * scaleX,
        y: ir.top + (wr.top + wr.height / 2) * scaleY,
      };
    })()`);
    assert.ok(iframeBtnPt, "预览模式下应能在重建后的 #stage-iframe 内找到 addLayerBtn");
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: Math.round(iframeBtnPt.x), y: Math.round(iframeBtnPt.y), button: "left" });
    await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: Math.round(iframeBtnPt.x), y: Math.round(iframeBtnPt.y), button: "left", buttons: 1, clickCount: 1 });
    fs.appendFileSync(logicFile, "# 预览按住时外部改的\n");
    await new Promise((r) => setTimeout(r, 650));
    const markerStillAliveWhileHeld = await cdp.eval<boolean>(`(() => {
      const doc = document.getElementById("stage-iframe")?.contentDocument;
      const wrapper = doc?.querySelector('.vf-node[data-vf-id="moveLayerDownBtn"]');
      return Boolean(wrapper && wrapper.__vfHeldMarker === true);
    })()`);
    if (!markerStillAliveWhileHeld) {
      timingProblems.push("预览模式下 #stage-iframe 内按住鼠标时外部修改仍在途中触发了重绘");
    }
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: Math.round(iframeBtnPt.x), y: Math.round(iframeBtnPt.y), button: "left", buttons: 0, clickCount: 1 });
    await waitUntil("预览模式下松开鼠标后补上延后的刷新", () => yamlEditorHas("预览按住时外部改的"));
    await cdp.clickSelector("#mode-edit");

    // devFetch 写入与删除失败时应抛出 Error，readText 对 404 仍返回 null
    const fsErrorCheck = await cdp.eval<{ read404Null: boolean; write400Threw: boolean; remove400Threw: boolean; write500Threw: boolean }>(`(async () => {
      const fsMod = await import("/src/fs.ts");
      const read404Null = (await fsMod.readText("no-such-file-404.txt")) === null;
      let write400Threw = false;
      try {
        await fsMod.writeText("../outside-bad-path.txt", "x");
      } catch {
        write400Threw = true;
      }
      let remove400Threw = false;
      try {
        await fsMod.removeFile("../outside-bad-path.txt");
      } catch {
        remove400Threw = true;
      }
      const origFetch = window.fetch;
      window.fetch = (url, init) => {
        if (String(url).includes("/__fs/write")) {
          return Promise.resolve(new Response("disk full", { status: 500 }));
        }
        return origFetch(url, init);
      };
      let write500Threw = false;
      try {
        await fsMod.writeText("docs/main.md", "fail");
      } catch {
        write500Threw = true;
      } finally {
        window.fetch = origFetch;
      }
      return { read404Null, write400Threw, remove400Threw, write500Threw };
    })()`);
    if (!fsErrorCheck.read404Null) timingProblems.push("readText 对 404 应返回 null");
    if (!fsErrorCheck.write400Threw) timingProblems.push("writeText 越界 400 未抛异常");
    if (!fsErrorCheck.remove400Threw) timingProblems.push("removeFile 越界 400 未抛异常");
    if (!fsErrorCheck.write500Threw) timingProblems.push("writeText 500 未抛异常");

    // 回归 1：saveYaml / saveDoc 在 readText 延迟期间用户继续打字时，不能把自身连续输入误报为外部修改，且内容必须写盘
    const selfEditDuringReadCheck = await cdp.eval<{
      yamlToasts: string[];
      docToasts: string[];
    }>(`(async () => {
      const origFetch = window.fetch;
      const toastEl = document.getElementById("toast");
      const yamlToasts = [];
      const docToasts = [];
      const obs = new MutationObserver(() => {
        const txt = toastEl?.textContent?.trim() ?? "";
        if (txt) {
          if (window.__vfWatchPhase === "yaml") yamlToasts.push(txt);
          if (window.__vfWatchPhase === "doc") docToasts.push(txt);
        }
      });
      if (toastEl) obs.observe(toastEl, { childList: true, characterData: true, subtree: true, attributes: true });

      try {
        window.__vfWatchPhase = "yaml";
        if (toastEl) { toastEl.textContent = ""; toastEl.classList.remove("show"); }
        let yamlReadHooked = false;
        window.fetch = async (url, init) => {
          const u = String(url);
          if (!yamlReadHooked && u.includes("/__fs/read") && u.includes("app.logic.yaml")) {
            yamlReadHooked = true;
            const res = await origFetch(url, init);
            const el = document.querySelector("#yaml-text");
            el.value = el.value + "# 连续打字V2\\n";
            el.dispatchEvent(new Event("input", { bubbles: true }));
            return res;
          }
          return origFetch(url, init);
        };
        const yamlEl = document.querySelector("#yaml-text");
        yamlEl.value = yamlEl.value + "# 连续打字V1\\n";
        yamlEl.dispatchEvent(new Event("input", { bubbles: true }));
        await new Promise((r) => setTimeout(r, 1500));

        window.__vfWatchPhase = "doc";
        if (toastEl) { toastEl.textContent = ""; toastEl.classList.remove("show"); }
        let docReadHooked = false;
        window.fetch = async (url, init) => {
          const u = String(url);
          if (!docReadHooked && u.includes("/__fs/read") && u.includes("docs%2Fpage.md")) {
            docReadHooked = true;
            const res = await origFetch(url, init);
            const el = document.querySelector("#doc-text");
            el.value = el.value + "\\n连续打字文档V2\\n";
            el.dispatchEvent(new Event("input", { bubbles: true }));
            return res;
          }
          return origFetch(url, init);
        };
        const docEl = document.querySelector("#doc-text");
        docEl.value = docEl.value + "\\n连续打字文档V1\\n";
        docEl.dispatchEvent(new Event("input", { bubbles: true }));
        await new Promise((r) => setTimeout(r, 1500));
      } finally {
        window.fetch = origFetch;
        window.__vfWatchPhase = "";
        obs.disconnect();
      }
      return { yamlToasts, docToasts };
    })()`);
    if (selfEditDuringReadCheck.yamlToasts.some((t) => t.includes("外部修改"))) {
      timingProblems.push(`YAML 连续打字误报外部修改：${selfEditDuringReadCheck.yamlToasts.join(" | ")}`);
    }
    if (selfEditDuringReadCheck.docToasts.some((t) => t.includes("外部修改"))) {
      timingProblems.push(`文档连续打字误报外部修改：${selfEditDuringReadCheck.docToasts.join(" | ")}`);
    }
    if (!fs.readFileSync(logicFile, "utf8").includes("# 连续打字V2")) {
      timingProblems.push("YAML 在 readText 延迟期间连续打字后未写入磁盘");
    }
    if (!fs.readFileSync(docFile, "utf8").includes("连续打字文档V2")) {
      timingProblems.push("文档在 readText 延迟期间连续打字后未写入磁盘");
    }

    // 回归 2：写失败时用 toast 提示、保留 dirty 以便重试、不出现 unhandledrejection、导出流程给出明确错误
    const writeFailCheck = await cdp.eval<{
      unhandled: string[];
      failToasts: string[];
      modalOpenedOrHandled: boolean;
    }>(`(async () => {
      const origFetch = window.fetch;
      const unhandled = [];
      const failToasts = [];
      const onUnhandled = (e) => {
        unhandled.push(String(e.reason?.message || e.reason || e));
        e.preventDefault();
      };
      window.addEventListener("unhandledrejection", onUnhandled);
      const toastEl = document.getElementById("toast");
      const obs = new MutationObserver(() => {
        const txt = toastEl?.textContent?.trim() ?? "";
        if (txt) failToasts.push(txt);
      });
      if (toastEl) {
        toastEl.textContent = "";
        toastEl.classList.remove("show");
        obs.observe(toastEl, { childList: true, characterData: true, subtree: true, attributes: true });
      }
      let modalOpenedOrHandled = false;
      try {
        window.fetch = async (url, init) => {
          if (String(url).includes("/__fs/write")) {
            return new Response("模拟磁盘已满 500", { status: 500 });
          }
          return origFetch(url, init);
        };
        const yamlEl = document.querySelector("#yaml-text");
        yamlEl.value = yamlEl.value + "# 失败后重试保存的内容\\n";
        yamlEl.dispatchEvent(new Event("input", { bubbles: true }));
        yamlEl.dispatchEvent(new Event("blur"));
        const docEl = document.querySelector("#doc-text");
        docEl.value = docEl.value + "\\n失败后重试保存的文档\\n";
        docEl.dispatchEvent(new Event("input", { bubbles: true }));
        docEl.dispatchEvent(new Event("blur"));
        await new Promise((r) => setTimeout(r, 150));
        if (toastEl) toastEl.textContent = "";
        document.getElementById("export-qt-btn")?.click();
        await new Promise((r) => setTimeout(r, 150));
        const modal = document.getElementById("export-qt-modal");
        modalOpenedOrHandled = !modal && Boolean(toastEl?.textContent?.includes("失败") || toastEl?.textContent?.includes("500"));
        modal?.remove();

        // 恢复写盘后不再重新输入，仅靠之前保留的 dirty 触发 blur 重试落盘
        window.fetch = origFetch;
        yamlEl.dispatchEvent(new Event("blur"));
        docEl.dispatchEvent(new Event("blur"));
        await new Promise((r) => setTimeout(r, 300));
      } finally {
        window.fetch = origFetch;
        window.removeEventListener("unhandledrejection", onUnhandled);
        obs.disconnect();
      }
      return { unhandled, failToasts, modalOpenedOrHandled };
    })()`);
    if (writeFailCheck.unhandled.length > 0) {
      timingProblems.push(`写失败产生了未处理的 Promise 拒绝：${writeFailCheck.unhandled.join(" | ")}`);
    }
    if (!writeFailCheck.failToasts.some((t) => t.includes("失败") || t.includes("500"))) {
      timingProblems.push(`写失败未弹出 toast 错误提示：${writeFailCheck.failToasts.join(" | ")}`);
    }
    if (!writeFailCheck.modalOpenedOrHandled) {
      timingProblems.push("导出前写失败未中止弹窗并给出明确错误提示");
    }
    if (!fs.readFileSync(logicFile, "utf8").includes("# 失败后重试保存的内容")) {
      timingProblems.push("YAML 写失败后 dirty 丢失，恢复写盘后重试未能把内容写入磁盘");
    }
    if (!fs.readFileSync(docFile, "utf8").includes("失败后重试保存的文档")) {
      timingProblems.push("文档写失败后 dirty 丢失，恢复写盘后重试未能把内容写入磁盘");
    }

    // 11) 保存途中切换选中、写失败时的状态。延迟和失败都在页面里用 fetch 包装注入
    await cdp.clickSelector("#tab-doc");
    const fsRule = (rule: string) =>
      cdp!.eval(`(() => {
        window.__vfOrigFetch ??= window.fetch;
        const original = window.__vfOrigFetch;
        const counts = {};
        const rule = ${rule};
        window.fetch = async (url, init) => {
          const u = decodeURIComponent(String(url));
          const key = u.includes("/__fs/write") ? "write" : u.includes("/__fs/read") ? "read" : "";
          if (!key) return original(url, init);
          const name = key + ":" + u.split("path=")[1];
          counts[name] = (counts[name] ?? 0) + 1;
          const act = rule(key, u, counts[name]);
          if (act === "fail") return new Response("模拟磁盘已满", { status: 500 });
          if (typeof act === "number") await new Promise((r) => setTimeout(r, act));
          return original(url, init);
        };
      })()`);
    const clearFsRule = () => cdp!.eval(`window.fetch = window.__vfOrigFetch ?? window.fetch`);
    const typeDoc = (text: string) =>
      cdp!.eval(`(() => {
        const el = document.querySelector("#doc-text");
        el.value = ${JSON.stringify(text)};
        el.dispatchEvent(new Event("input", { bubbles: true }));
      })()`);
    const docValue = () => inputValue("#doc-text");
    const docNote = () => cdp!.eval<string>(`document.querySelector("#doc-note").textContent`);
    const toastText = () => cdp!.eval<string>(`document.querySelector("#toast").textContent`);
    const clearToast = () => cdp!.eval(`document.querySelector("#toast").textContent = ""`);
    const clickNoteButton = () => cdp!.eval(`document.querySelector("#doc-note button")?.click()`);
    const sectionOnDisk = (name: string) =>
      new RegExp(`<!-- ui-section: ${name} -->([\\s\\S]*?)<!-- /ui-section -->`).exec(fs.readFileSync(docFile, "utf8"))?.[1] ?? "";
    const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const hasLayer = (id: string) =>
      cdp!.eval<boolean>(`Boolean(document.querySelector('#layers .layer[data-id="${id}"]'))`);
    const saveProblems: string[] = [];
    const expectTrue = (what: string, ok: boolean) => {
      if (!ok) saveProblems.push(what);
    };

    await clearFsRule();
    for (const [id, section] of [["layerList", "layer-list"], ["addLayerBtn", "add-layer-btn"]] as const) {
      if ((await inputValue("#selection-id")) !== id) await selectLayerInTree(id);
      if ((await docNote()).includes("没有说明")) await clickNoteButton();
      await waitUntil(`创建 ${id} 的说明`, async () => (await docNote()).includes(`#${section}`));
    }

    // 情形 A：改了又删回原样，保存途中切到别的控件，文档页要立刻跟过去
    await selectLayerInTree("layerList");
    await waitUntil("选中 layerList 后文档页跟过去", async () => (await docNote()).includes("#layer-list"));
    const layerListBase = await docValue();
    await fsRule(`(key) => (key === "read" ? 500 : undefined)`);
    await typeDoc(layerListBase + "临时");
    await typeDoc(layerListBase);
    await selectLayerInTree("addLayerBtn");
    await pause(120);
    expectTrue("情形 A：保存途中切换，文档页没有立刻跟到新控件", (await docNote()).includes("#add-layer-btn"));
    await pause(800);
    expectTrue("情形 A：保存结束后文档页停在旧控件", (await docNote()).includes("#add-layer-btn"));
    await clearFsRule();

    // 情形 B：切换后立即打字，两份文字各写进自己的小节
    await selectLayerInTree("layerList");
    await waitUntil("回到 layerList", async () => (await docNote()).includes("#layer-list"));
    const firstDraft = (await docValue()) + "\n写给列表的说明";
    await fsRule(`(key, url, n) => (key === "write" && n === 1 ? 500 : undefined)`);
    await typeDoc(firstDraft);
    await selectLayerInTree("addLayerBtn");
    await waitUntil("切到 addLayerBtn", async () => (await docNote()).includes("#add-layer-btn"), 300);
    const secondDraft = (await docValue()) + "\n写给按钮的说明";
    await typeDoc(secondDraft);
    await cdp.eval(`document.querySelector("#doc-text").dispatchEvent(new Event("blur"))`);
    await waitUntil("情形 B：两份说明都应落盘", () => sectionOnDisk("layer-list").includes("写给列表的说明") && sectionOnDisk("add-layer-btn").includes("写给按钮的说明"));
    expectTrue("情形 B：新控件的文字被写进了旧控件的小节", !sectionOnDisk("layer-list").includes("写给按钮的说明"));
    expectTrue("情形 B：旧控件的文字被写进了新控件的小节", !sectionOnDisk("add-layer-btn").includes("写给列表的说明"));
    await clearFsRule();
    await pause(100);

    // 情形 C：保存失败时切换，界面跟到新控件，内容不丢，能重试；回到旧控件能看到没保存的内容
    await selectLayerInTree("layerList");
    await waitUntil("回到 layerList", async () => (await docNote()).includes("#layer-list"));
    const failedDraft = (await docValue()) + "\n失败时写的说明";
    await fsRule(`(key) => (key === "write" ? "fail" : undefined)`);
    await typeDoc(failedDraft);
    await selectLayerInTree("addLayerBtn");
    await pause(300);
    expectTrue("情形 C：保存失败时文档页没有跟到新控件", (await docNote()).includes("#add-layer-btn"));
    expectTrue("情形 C：选中和文档目标错位", (await inputValue("#selection-id")) === "addLayerBtn" && !(await docValue()).includes("失败时写的说明"));
    await selectLayerInTree("layerList");
    await pause(150);
    expectTrue("情形 C：回到旧控件时看不到没保存的内容", (await docValue()).includes("失败时写的说明"));
    await selectLayerInTree("addLayerBtn");
    await pause(150);
    await clearFsRule();
    await cdp.eval(`document.querySelector("[data-doc-retry]")?.click()`);
    await waitUntil("情形 C：恢复后重试应把内容写进旧控件的小节", () => sectionOnDisk("layer-list").includes("失败时写的说明"));

    // 改名同时写 logic 和 scene，第二个失败：写回 logic，内存和界面回到改名之前
    const renameTo = async (from: string, to: string) => {
      await selectLayerInTree(from);
      await waitUntil(`选中 ${from}`, async () => (await inputValue("#selection-id")) === from);
      await clearToast();
      await cdp!.setInputValue("#selection-id", to);
    };
    const logicBefore = fs.readFileSync(logicFile, "utf8");
    await fsRule(`(key, url) => (key === "write" && url.includes("scene.json") ? "fail" : undefined)`);
    await renameTo("layerList", "layerListRenamed");
    await waitUntil("部分写入失败应提示", async () => (await toastText()).includes("失败"));
    await pause(500);
    await clearFsRule();
    await pause(400);
    expectTrue("两文件写入第二个失败：logic 没有写回原内容", fs.readFileSync(logicFile, "utf8") === logicBefore);
    expectTrue("两文件写入第二个失败：界面没有回到改名之前", (await hasLayer("layerList")) && !(await hasLayer("layerListRenamed")));
    expectTrue("两文件写入第二个失败：选中没有回到原控件", (await inputValue("#selection-id")) === "layerList");

    // 写回也失败：明确告诉用户磁盘的状态
    await fsRule(`(key, url, n) => (key === "write" && (url.includes("scene.json") || n >= 2) ? "fail" : undefined)`);
    await renameTo("layerList", "layerListRenamed2");
    await waitUntil("写回也失败时应提示", async () => (await toastText()).includes("失败"));
    await pause(150);
    expectTrue(`写回失败要说明磁盘不一致，实际：${await toastText()}`, (await toastText()).includes("不一致"));
    await clearFsRule();
    fs.writeFileSync(logicFile, logicBefore);
    await waitUntil("手动修好文件后界面恢复", () => yamlEditorHas("layerList:"));
    await pause(400);

    // 单文件写失败：内存回到之前，下一次修改不带上失败的内容
    await fsRule(`(key, url) => (key === "write" && url.includes("scene.json") ? "fail" : undefined)`);
    await renameTo("externalLabel", "failedLabelName");
    await waitUntil("单文件写失败应提示", async () => (await toastText()).includes("失败"));
    await pause(100);
    await clearFsRule();
    expectTrue("单文件写失败：界面停在失败的新值", (await hasLayer("externalLabel")) && !(await hasLayer("failedLabelName")));
    if (await hasLayer("externalLabel")) await renameTo("externalLabel", "savedLabelName");
    await waitUntil("恢复后下一次修改落盘", () => fs.readFileSync(sceneFile, "utf8").includes("savedLabelName"));
    expectTrue("单文件写失败：下一次修改带上了失败的内容", !fs.readFileSync(sceneFile, "utf8").includes("failedLabelName"));
    await pause(200);

    // 撤销、重做、恢复版本写失败：历史不丢这一步
    await fsRule(`(key) => (key === "write" ? "fail" : undefined)`);
    await clearToast();
    await cdp.clickSelector('[data-action="undo"]');
    await waitUntil("撤销写失败应提示", async () => (await toastText()).includes("失败"));
    await clearFsRule();
    expectTrue("撤销写失败：界面变了", await hasLayer("savedLabelName"));
    await cdp.clickSelector('[data-action="undo"]');
    await waitUntil("撤销写失败后再撤销应恢复这一步", () => fs.readFileSync(sceneFile, "utf8").includes('"externalLabel"'));
    await pause(250);
    await fsRule(`(key) => (key === "write" ? "fail" : undefined)`);
    await clearToast();
    await cdp.clickSelector('[data-action="redo"]');
    await waitUntil("重做写失败应提示", async () => (await toastText()).includes("失败"));
    await clearFsRule();
    await cdp.clickSelector('[data-action="redo"]');
    await waitUntil("重做写失败后再重做应恢复这一步", () => fs.readFileSync(sceneFile, "utf8").includes("savedLabelName"));
    await pause(250);
    const versionItems = `[...document.body.querySelectorAll("*")].filter((e) => e.children.length === 0 && /#\\d+ /.test(e.textContent))`;
    await cdp.clickSelector('[data-action="versions"]');
    const currentVersion = await cdp.eval<string>(`${versionItems}.find((e) => e.textContent.includes("●"))?.textContent ?? ""`);
    await fsRule(`(key) => (key === "write" ? "fail" : undefined)`);
    await clearToast();
    await cdp.eval(`${versionItems}.find((e) => !e.textContent.includes("●"))?.click()`);
    await waitUntil("恢复版本写失败应提示", async () => (await toastText()).includes("失败"));
    expectTrue("恢复版本写失败：仍提示已恢复", !(await toastText()).includes("已恢复"));
    await clearFsRule();
    await cdp.eval(`document.body.click()`);
    await cdp.clickSelector('[data-action="versions"]');
    expectTrue("恢复版本写失败：历史游标动了", (await cdp.eval<string>(`${versionItems}.find((e) => e.textContent.includes("●"))?.textContent ?? ""`)) === currentVersion);
    await cdp.eval(`document.body.click()`);

    // 创建说明写两个文件，第二个失败：写回文档，界面不变，之后能重新创建
    await selectLayerInTree("toggleVisibleBtn");
    await waitUntil("选中没有说明的控件", async () => (await docNote()).includes("没有说明"));
    const docBeforeCreate = fs.readFileSync(docFile, "utf8");
    await fsRule(`(key, url) => (key === "write" && url.includes("app.logic.yaml") ? "fail" : undefined)`);
    await clearToast();
    await clickNoteButton();
    await waitUntil("创建说明失败应提示", async () => (await toastText()).includes("失败"));
    await pause(300);
    await clearFsRule();
    expectTrue("创建说明第二个文件失败：文档没有写回原内容", fs.readFileSync(docFile, "utf8") === docBeforeCreate);
    expectTrue("创建说明失败：界面不是原来的样子", (await docNote()).includes("没有说明"));
    await clickNoteButton();
    await waitUntil("恢复后能重新创建说明", () => sectionOnDisk("toggle-visible-btn") !== "");

    // 12) 素材库和预设的写入失败：内存、磁盘回到操作之前，并提示用户
    const widgetDir = path.join(tmpDir, "components", "LocalWidget");
    const renamedDir = path.join(tmpDir, "components", "RenamedWidget");
    const originsFile = path.join(tmpDir, ".designer", "origins.json");
    const presetsFile = path.join(tmpDir, "ui", "presets.json");
    fs.mkdirSync(widgetDir, { recursive: true });
    fs.mkdirSync(path.dirname(originsFile), { recursive: true });
    fs.writeFileSync(path.join(widgetDir, "component.json"), JSON.stringify({ type: "LocalWidget", label: "本地控件", entry: "index.js", defaultSize: { width: 80, height: 30 } }, null, 2) + "\n");
    fs.writeFileSync(path.join(widgetDir, "index.js"), "export default function create() { return { el: document.createElement('div') }; }\n");
    fs.writeFileSync(path.join(widgetDir, "style.css"), "");
    const originsBefore = JSON.stringify({ version: 1, origins: { LocalWidget: { libraryId: "lib-x", baseHash: "h", sourceProject: "p" } } }, null, 2) + "\n";
    fs.writeFileSync(originsFile, originsBefore);
    const sceneForLibrary = JSON.parse(fs.readFileSync(sceneFile, "utf8")) as Scene;
    sceneForLibrary.nodes.localWidgetNode = { type: "LocalWidget", x: 8, y: 40, width: 80, height: 30 };
    sceneForLibrary.nodes.presetShape = { type: "Shape", x: 8, y: 80, width: 60, height: 40, props: { shape: "rect" } };
    sceneForLibrary.nodes[sceneForLibrary.root].children = [...(sceneForLibrary.nodes[sceneForLibrary.root].children ?? []), "localWidgetNode", "presetShape"];
    fs.writeFileSync(sceneFile, JSON.stringify(sceneForLibrary, null, 2) + "\n");
    await waitUntil("外部添加的控件出现在素材栏", () =>
      cdp!.eval<boolean>(`Boolean(document.querySelector('.palette-item[data-type="LocalWidget"]'))`),
    );
    await waitUntil("外部添加的节点出现在图层", () => hasLayer("presetShape"));
    await pause(500); // 外部修改引发的素材栏重绘是异步的，等它换完元素再操作
    await cdp.eval(`(() => {
      window.__vfUnhandled = [];
      window.addEventListener("unhandledrejection", (e) => {
        window.__vfUnhandled.push(String(e.reason?.message ?? e.reason));
        e.preventDefault();
      });
      window.prompt = () => "RenamedWidget";
    })()`);
    const paletteAction = async (label: string) => {
      await clearToast();
      const menuItem = `[...document.body.querySelectorAll("*")].find((e) => e.children.length === 0 && e.textContent.trim() === ${JSON.stringify(label)})`;
      const openPaletteMenu = `document.querySelector('.palette-item[data-type="LocalWidget"]:not(.asset-preview-item)')?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 120, clientY: 120 }))`;
      // 素材栏重绘时元素会被换掉，菜单没出现就是还没绑上，等界面就绪
      await waitUntil(`素材栏菜单出现 ${label}`, async () => {
        await cdp!.eval(openPaletteMenu);
        await pause(150);
        return cdp!.eval<boolean>(`Boolean(${menuItem})`);
      }, 8000);
      await cdp!.eval(`${menuItem}?.click()`);
    };
    const nodeTypeOnDisk = () => (JSON.parse(fs.readFileSync(sceneFile, "utf8")) as Scene).nodes.localWidgetNode?.type;
    const unhandledCount = () => cdp!.eval<number>(`window.__vfUnhandled.length`);
    const expectRenameRolledBack = async (what: string) => {
      await waitUntil(`${what}：应提示失败`, async () => (await toastText()).includes("失败"));
      await pause(300);
      await clearFsRule();
      expectTrue(`${what}：scene.json 里的类型变了`, nodeTypeOnDisk() === "LocalWidget");
      expectTrue(`${what}：旧控件目录没有恢复`, fs.existsSync(path.join(widgetDir, "index.js")) && fs.existsSync(path.join(widgetDir, "component.json")));
      expectTrue(`${what}：新控件目录有残留`, !fs.existsSync(path.join(renamedDir, "component.json")) && !fs.existsSync(path.join(renamedDir, "index.js")));
      expectTrue(`${what}：origins.json 变了`, fs.readFileSync(originsFile, "utf8") === originsBefore);
      await selectLayerInTree("localWidgetNode");
      await pause(120);
      expectTrue(`${what}：内存里的类型没有回退，实际 ${await cdp!.eval<string>(`document.querySelector("#selection-type").textContent`)}`, (await cdp!.eval<string>(`document.querySelector("#selection-type").textContent`)).includes("LocalWidget"));
      await selectLayerInTree("localWidgetNode");
      await pause(80);
    };

    // 读文件拖慢：错误一出来就看内存，这时重载还没把磁盘内容读回来，看到的是回退本身
    await fsRule(`(key, url) => (key === "write" && url.includes("scene.json") ? "fail" : key === "read" ? 1500 : undefined)`);
    await selectLayerInTree("localWidgetNode");
    await pause(120);
    await paletteAction("重命名控件");
    await waitUntil("重命名写 scene.json 失败：应提示失败", async () => (await toastText()).includes("失败"), 12000);
    await selectLayerInTree("presetShape");
    await selectLayerInTree("localWidgetNode");
    const typeRightAfterFailure = await cdp.eval<string>(`document.querySelector("#selection-type").textContent`);
    expectTrue(`重命名写 scene.json 失败：内存里的 n.type 没有回退，实际 ${typeRightAfterFailure}`, typeRightAfterFailure.includes("LocalWidget"));
    await selectLayerInTree("presetShape");
    await expectRenameRolledBack("重命名写 scene.json 失败");

    await fsRule(`(key, url) => (key === "write" && url.includes("RenamedWidget/index.js") ? "fail" : undefined)`);
    await paletteAction("重命名控件");
    await expectRenameRolledBack("重命名写控件文件失败");

    await fsRule(`(key, url) => (key === "write" && url.includes("origins.json") ? "fail" : undefined)`);
    await paletteAction("重命名控件");
    await expectRenameRolledBack("重命名写 origins.json 失败");

    // 收藏时写 origins.json 失败：要提示，不能只留一个未处理的 Promise 拒绝
    await fsRule(`(key, url) => (key === "write" && url.includes("origins.json") ? "fail" : undefined)`);
    await paletteAction("收藏素材");
    await waitUntil("收藏写 origins.json 失败应提示", async () => (await toastText()).includes("失败"));
    await clearFsRule();
    expectTrue("收藏写失败：不应提示已收藏", !(await toastText()).includes("已收藏"));
    expectTrue(`素材库写失败不应有未处理的 Promise 拒绝：${await cdp.eval<string>(`window.__vfUnhandled.join(" | ")`)}`, (await unhandledCount()) === 0);

    // 存预设写失败：错误提示不能被“已存为预设”盖掉
    await selectLayerInTree("presetShape");
    await pause(120);
    const presetsBefore = fs.existsSync(presetsFile) ? fs.readFileSync(presetsFile, "utf8") : null;
    await fsRule(`(key, url) => (key === "write" && url.includes("presets.json") ? "fail" : undefined)`);
    await clearToast();
    await cdp.eval(`[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "存为预设")?.click()`);
    await waitUntil("存预设写失败应提示", async () => (await toastText()).includes("失败"));
    await pause(150);
    await clearFsRule();
    expectTrue(`存预设写失败：提示被成功消息盖掉，实际 ${await toastText()}`, !(await toastText()).includes("已存为预设"));
    expectTrue("存预设写失败：磁盘变了", (fs.existsSync(presetsFile) ? fs.readFileSync(presetsFile, "utf8") : null) === presetsBefore);

    // 恢复后重命名能完整成功
    await paletteAction("重命名控件");
    await waitUntil("恢复后重命名成功", () => nodeTypeOnDisk() === "RenamedWidget" && fs.existsSync(path.join(renamedDir, "component.json")));
    await pause(300);
    expectTrue("重命名成功后 origins 应改到新名字", (JSON.parse(fs.readFileSync(originsFile, "utf8")) as { origins: Record<string, unknown> }).origins.RenamedWidget !== undefined);
    expectTrue("重命名成功后旧目录应清掉", !fs.existsSync(path.join(widgetDir, "component.json")));

    assert.deepEqual(saveProblems, [], "保存途中切换与写失败");

    assert.deepEqual(timingProblems, [], "保存与重载时序");
  } finally {
    cdp?.close();
    await browser?.close();
    await server.close();
    if (prevEnv === undefined) delete process.env.VF_PROJECT;
    else process.env.VF_PROJECT = prevEnv;
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup error on Windows
    }
  }
});

test("Headless Chrome 编辑器图层面板 (#layers) 拖放重排、换父容器、锁定/非法目标反馈与撤销/重做", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "vf-layers-dnd-"));
  fs.mkdirSync(path.join(tmpDir, "ui"), { recursive: true });
  fs.mkdirSync(path.join(tmpDir, "logic"), { recursive: true });
  fs.mkdirSync(path.join(tmpDir, "docs"), { recursive: true });

  fs.writeFileSync(path.join(tmpDir, "project.json"), JSON.stringify({ name: "图层拖放验收", pageDoc: "docs/窗口.md" }, null, 2) + "\n");
  fs.writeFileSync(path.join(tmpDir, "docs", "窗口.md"), "# 图层拖放验收\n");
  fs.writeFileSync(path.join(tmpDir, "logic", "app.logic.yaml"), "state: {}\nconditions: {}\nevents: {}\nobjects: {}\n");
  fs.writeFileSync(
    path.join(tmpDir, "ui", "scene.json"),
    JSON.stringify(
      {
        version: 1,
        root: "window",
        nodes: {
          window: {
            type: "Window",
            width: 800,
            height: 600,
            title: "图层拖放测试",
            children: ["boxA", "boxB", "lockedBox"],
          },
          boxA: {
            type: "VBox",
            x: 20,
            y: 20,
            width: 240,
            height: 220,
            layout: { kind: "vbox", padding: 8, gap: 6 },
            children: ["btn1", "btn2", "btn3"],
          },
          btn1: { type: "Button", width: 100, height: 30, props: { text: "按钮1" } },
          btn2: { type: "Button", width: 100, height: 30, props: { text: "按钮2" } },
          btn3: { type: "Button", width: 100, height: 30, props: { text: "按钮3" } },
          boxB: {
            type: "VBox",
            x: 280,
            y: 20,
            width: 240,
            height: 220,
            layout: { kind: "vbox", padding: 8, gap: 6 },
            children: ["lbl1", "lbl2"],
          },
          lbl1: { type: "Label", width: 120, height: 24, props: { text: "标签1" } },
          lbl2: { type: "Label", width: 120, height: 24, props: { text: "标签2" } },
          lockedBox: {
            type: "Container",
            x: 540,
            y: 20,
            width: 200,
            height: 180,
            locked: true,
            children: ["lockedChild"],
          },
          lockedChild: { type: "Button", x: 10, y: 10, width: 90, height: 28, props: { text: "已锁" } },
        },
      },
      null,
      2,
    ) + "\n",
  );

  const prevEnv = process.env.VF_PROJECT;
  process.env.VF_PROJECT = tmpDir;
  const vitePort = await getFreePort();
  const cdpPort = await getFreePort();
  const { createServer } = await import("vite");
  const server = await createServer({
    root: path.join(repoRoot, "app"),
    configFile: path.join(repoRoot, "app", "vite.config.ts"),
    server: { port: vitePort, strictPort: true, host: "127.0.0.1" },
    logLevel: "silent",
  });
  await server.listen();

  let browser: HeadlessBrowser | null = null;
  let cdp: CdpSession | null = null;

  try {
    browser = launchHeadlessBrowser(`http://127.0.0.1:${vitePort}/`, ["--window-size=1600,1000", `--remote-debugging-port=${cdpPort}`]);
    let wsUrl = "";
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
      try {
        const res = await fetch(`http://127.0.0.1:${cdpPort}/json/list`);
        if (res.ok) {
          const targets = (await res.json()) as Array<{ type: string; webSocketDebuggerUrl?: string }>;
          const page = targets.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
          if (page?.webSocketDebuggerUrl) {
            wsUrl = page.webSocketDebuggerUrl;
            break;
          }
        }
      } catch {
        // wait
      }
      await new Promise((r) => setTimeout(r, 80));
    }
    assert.ok(wsUrl, "应当成功连接 Headless Chrome CDP");
    cdp = await CdpSession.connect(wsUrl);
    await cdp.waitForSelector('#layers .layer[data-id="btn1"]');

    const sceneFile = path.join(tmpDir, "ui", "scene.json");
    const readScene = () => JSON.parse(fs.readFileSync(sceneFile, "utf8")) as Scene;
    const waitForScene = async (checkFn: (s: Scene) => boolean, desc: string) => {
      const end = Date.now() + 5000;
      while (Date.now() < end) {
        if (checkFn(readScene())) return;
        await new Promise((r) => setTimeout(r, 40));
      }
      assert.ok(checkFn(readScene()), desc);
    };
    const stageChildIds = (containerId: string) =>
      cdp!.eval<string[]>(`(() => {
        const doc = document.getElementById("stage-iframe")?.contentDocument;
        const host = doc?.querySelector('.vf-node[data-vf-id="${containerId}"]');
        if (!host) return [];
        return [...host.children].filter((el) => el.classList.contains("vf-node")).map((el) => el.dataset.vfId ?? "");
      })()`);
    const layerIds = () =>
      cdp!.eval<string[]>(`[...document.querySelectorAll("#layers .layer[data-id]")].map((r) => r.dataset.id)`);

    const dragLayerRow = (fromId: string, toId: string, ratio: number) =>
      cdp!.eval<{
        hasDropInto: boolean;
        hasDropLine: boolean;
        hasDropInvalid: boolean;
        hintText: string;
        toastAfterDrop: string;
      }>(`(() => {
        const layers = document.getElementById("layers");
        const src = layers.querySelector('.layer[data-id="${fromId}"]');
        const dst = layers.querySelector('.layer[data-id="${toId}"]');
        if (!src || !dst) throw new Error("Missing row: ${fromId} -> ${toId}");
        const srcR = src.getBoundingClientRect();
        const dstR = dst.getBoundingClientRect();
        const clientX = Math.round(dstR.left + dstR.width / 2);
        const clientY = dstR.top + dstR.height * ${ratio};
        const dt = new DataTransfer();
        const toastEl = document.getElementById("toast");
        if (toastEl) toastEl.textContent = "";
        src.dispatchEvent(new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer: dt, clientX, clientY: Math.round(srcR.top + srcR.height / 2) }));
        layers.dispatchEvent(new DragEvent("dragenter", { bubbles: true, cancelable: true, dataTransfer: dt, clientX, clientY }));
        layers.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: dt, clientX, clientY }));
        const hasDropInto = dst.classList.contains("drop-into");
        const hasDropLine = Boolean(layers.querySelector(".layer-drop-line"));
        const hasDropInvalid = dst.classList.contains("drop-invalid");
        const hintText = layers.querySelector(".layer-drop-hint")?.textContent ?? "";
        layers.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt, clientX, clientY }));
        src.dispatchEvent(new DragEvent("dragend", { bubbles: true, cancelable: true, dataTransfer: dt, clientX, clientY }));
        return {
          hasDropInto,
          hasDropLine,
          hasDropInvalid,
          hintText,
          toastAfterDrop: toastEl?.textContent ?? "",
        };
      })()`);

    // 1) 锁定保护：lockedBox、lockedChild 和画板根 window 均不可拖动（draggable=false），未锁定控件可拖动
    const draggability = await cdp.eval<Record<string, boolean>>(`(() => {
      const ids = ["window", "boxA", "btn1", "lockedBox", "lockedChild"];
      const out = {};
      for (const id of ids) {
        out[id] = Boolean(document.querySelector('#layers .layer[data-id="' + id + '"]')?.draggable);
      }
      return out;
    })()`);
    assert.deepEqual(draggability, { window: false, boxA: true, btn1: true, lockedBox: false, lockedChild: false });

    // 2) 同容器逆序重排：boxA.children=["btn1","btn2","btn3"]（图层中从上到下为 btn3, btn2, btn1）
    // 把最下面的 btn1 拖到最上面 btn3 的上半部（ratio=0.1）-> btn1 来到 children 末尾且在 #layers 与 #stage-iframe 视觉最前
    const sameTop = await dragLayerRow("btn1", "btn3", 0.1);
    assert.equal(sameTop.hasDropLine, true, "同容器重排 dragover 应显示插入线 .layer-drop-line");
    await waitForScene((s) => JSON.stringify(s.nodes.boxA.children) === JSON.stringify(["btn2", "btn3", "btn1"]), "btn1 应移到 boxA.children 末尾");
    assert.deepEqual(await stageChildIds("boxA"), ["btn2", "btn3", "btn1"], "#stage-iframe 中 boxA 的 DOM 顺序应同步更新");
    const idsAfterTop = await layerIds();
    assert.ok(idsAfterTop.indexOf("btn1") < idsAfterTop.indexOf("btn3"), "#layers 中 btn1 应排在 btn3 上方");

    // 把最上面的 btn1 拖到最下面 btn2 的下半部（ratio=0.9）-> btn1 回到 index 0
    const sameBottom = await dragLayerRow("btn1", "btn2", 0.9);
    assert.equal(sameBottom.hasDropLine, true);
    await waitForScene((s) => JSON.stringify(s.nodes.boxA.children) === JSON.stringify(["btn1", "btn2", "btn3"]), "btn1 应回到 boxA.children[0]");
    assert.deepEqual(await stageChildIds("boxA"), ["btn1", "btn2", "btn3"]);

    // 3) 跨容器换父容器（拖入目标容器中间区域 .layer.drop-into）：btn2 拖入 boxB 中间 50%
    const intoBoxB = await dragLayerRow("btn2", "boxB", 0.5);
    assert.equal(intoBoxB.hasDropInto, true, "拖入容器中间区域应高亮 .layer.drop-into");
    await waitForScene(
      (s) =>
        JSON.stringify(s.nodes.boxA.children) === JSON.stringify(["btn1", "btn3"]) &&
        JSON.stringify(s.nodes.boxB.children) === JSON.stringify(["lbl1", "lbl2", "btn2"]),
      "btn2 应跨容器移入 boxB 末尾（视觉顶部）",
    );
    assert.deepEqual(await stageChildIds("boxA"), ["btn1", "btn3"]);
    assert.deepEqual(await stageChildIds("boxB"), ["lbl1", "lbl2", "btn2"]);

    // 4) 跨容器拖到目标容器子控件之间：btn3 拖到 boxB 内 lbl1 上方（ratio=0.1 -> index 1，位于 lbl1 与 lbl2 之间）
    const betweenB = await dragLayerRow("btn3", "lbl1", 0.1);
    assert.equal(betweenB.hasDropLine, true);
    await waitForScene(
      (s) =>
        JSON.stringify(s.nodes.boxA.children) === JSON.stringify(["btn1"]) &&
        JSON.stringify(s.nodes.boxB.children) === JSON.stringify(["lbl1", "btn3", "lbl2", "btn2"]),
      "btn3 应插入到 boxB 的 lbl1 与 lbl2 之间",
    );
    assert.deepEqual(await stageChildIds("boxB"), ["lbl1", "btn3", "lbl2", "btn2"]);

    // 5) 非法落点视觉反馈 + 零改动：
    // 5a) 拖入非容器叶节点中间 50%
    const sceneBeforeInvalid = fs.readFileSync(sceneFile, "utf8");
    const invalidLeaf = await dragLayerRow("btn1", "lbl1", 0.5);
    assert.equal(invalidLeaf.hasDropInvalid, true, "非容器叶节点中间区应显示 .layer.drop-invalid");
    assert.match(invalidLeaf.hintText, /不是容器/);
    assert.match(invalidLeaf.toastAfterDrop, /不是容器/);
    assert.equal(fs.readFileSync(sceneFile, "utf8"), sceneBeforeInvalid, "拖到非容器上不得修改 scene.json");

    // 5b) 拖入已锁定容器
    const invalidLocked = await dragLayerRow("btn1", "lockedBox", 0.5);
    assert.equal(invalidLocked.hasDropInvalid, true, "已锁定容器应显示 .layer.drop-invalid");
    assert.match(invalidLocked.hintText, /已锁定/);
    assert.equal(fs.readFileSync(sceneFile, "utf8"), sceneBeforeInvalid, "拖到已锁定容器不得修改 scene.json");

    // 5c) 拖入自身后代（把 boxA 拖入其子节点 btn1 上方/中间）
    const invalidDesc = await dragLayerRow("boxA", "btn1", 0.5);
    assert.equal(invalidDesc.hasDropInvalid, true, "拖入自身子控件应显示 .layer.drop-invalid");
    assert.match(invalidDesc.hintText, /自身/);
    assert.equal(fs.readFileSync(sceneFile, "utf8"), sceneBeforeInvalid, "拖入自身子控件不得修改 scene.json");

    // 6) Ctrl+Z / Ctrl+Y 撤销与重做：验证 scene.json 与 #layers + #stage-iframe DOM 同步回退和重放
    const waitForDomAndScene = async (
      wantA: string[],
      wantB: string[],
      desc: string,
    ) => {
      const end = Date.now() + 5000;
      while (Date.now() < end) {
        const s = readScene();
        const diskOk =
          JSON.stringify(s.nodes.boxA.children) === JSON.stringify(wantA) &&
          JSON.stringify(s.nodes.boxB.children) === JSON.stringify(wantB);
        if (diskOk) {
          const domA = await stageChildIds("boxA");
          const domB = await stageChildIds("boxB");
          const layers = await layerIds();
          const aStart = layers.indexOf("boxA");
          const bStart = layers.indexOf("boxB");
          const layersA = aStart >= 0 ? layers.slice(aStart + 1, aStart + 1 + wantA.length) : [];
          const layersB = bStart >= 0 ? layers.slice(bStart + 1, bStart + 1 + wantB.length) : [];
          const domOk =
            JSON.stringify(domA) === JSON.stringify(wantA) &&
            JSON.stringify(domB) === JSON.stringify(wantB) &&
            JSON.stringify(layersA) === JSON.stringify([...wantA].reverse()) &&
            JSON.stringify(layersB) === JSON.stringify([...wantB].reverse());
          if (domOk) return;
        }
        await new Promise((r) => setTimeout(r, 40));
      }
      const s = readScene();
      assert.deepEqual(s.nodes.boxA.children, wantA, `${desc}（scene.json boxA）`);
      assert.deepEqual(s.nodes.boxB.children, wantB, `${desc}（scene.json boxB）`);
      assert.deepEqual(await stageChildIds("boxA"), wantA, `${desc}（#stage-iframe boxA）`);
      assert.deepEqual(await stageChildIds("boxB"), wantB, `${desc}（#stage-iframe boxB）`);
    };
    const sendCtrlKey = async (key: string, code: string, vk: number) => {
      await cdp!.send("Input.dispatchKeyEvent", { type: "keyDown", key, code, windowsVirtualKeyCode: vk, modifiers: 2 });
      await cdp!.send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: vk, modifiers: 2 });
    };
    await sendCtrlKey("z", "KeyZ", 90);
    await waitForDomAndScene(["btn1", "btn3"], ["lbl1", "lbl2", "btn2"], "Ctrl+Z 应撤销 btn3 跨容器移动");

    await sendCtrlKey("z", "KeyZ", 90);
    await waitForDomAndScene(["btn1", "btn2", "btn3"], ["lbl1", "lbl2"], "第二次 Ctrl+Z 应撤销 btn2 跨容器移动");

    await sendCtrlKey("y", "KeyY", 89);
    await waitForDomAndScene(["btn1", "btn3"], ["lbl1", "lbl2", "btn2"], "Ctrl+Y 应重做 btn2 跨容器移动");
  } finally {
    cdp?.close();
    await browser?.close();
    await server.close();
    if (prevEnv === undefined) delete process.env.VF_PROJECT;
    else process.env.VF_PROJECT = prevEnv;
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup error on Windows
    }
  }
});

for (const item of queue) {
  await item.fn();
  passed++;
  console.log(`PASS ${item.name}`);
}
console.log(`全部 ${passed} 项测试通过`);
