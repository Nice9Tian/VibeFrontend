// 把设计项目导出成 Qt 工程。这里只做“项目内容 → 一组文件的文字”，不读写磁盘，
// 所以同样的输入一定得到同样的输出。读写磁盘在 scripts/export-qt.ts 里。
//
// 导出的工程分五层，结构和约束见 app/qt-templates/generated/AGENTS.md（它会被原样放进导出的工程）。
import { windowDockIds } from "../dock.ts";
import type { Value } from "../expr.ts";
import {
  allStateLeaves,
  allConditions,
  allWindowIds,
  businessEvent,
  ensureComponentSvgFiles,
  isBuiltinType,
  isBusinessState,
  isPartitionedWindow,
  layoutOf,
  paintEffectForNode,
  requestEvent,
  STANDARD_COMPONENTS,
  visibleEffectForNode,
  type ComponentDecl,
  type DockArea,
  type LayoutSpec,
  type MenuBarSpec,
  type MenuItemSpec,
  type Problem,
  type Project,
  type QtMapping,
  type SizePolicy,
  type StateImagesDecl,
} from "../model.ts";
import * as code from "./qt-code.ts";
import type { RuntimeData } from "./qt-runtime.ts";

/** 导出要用到、但不是从设计项目来的东西。由调用方读好传进来。 */
export interface QtAssets {
  /** 逻辑运行层打包成的脚本（src/export/qt-runtime.ts 和它引用的文件） */
  runtimeJs: string;
  /** app/qt-templates/generated/ 里的文件：路径 → 内容 */
  generated: Record<string, string>;
  /** app/qt-templates/scaffold/ 里的文件：路径 → 内容 */
  scaffold: Record<string, string>;
}

// ---------- 接口的内容 ----------

export interface BusinessState {
  /** 状态路径，例如 layer.visible */
  path: string;
  type: "string" | "number" | "boolean" | "enum" | "array" | "object";
  values?: string[];
  /** 生成的函数名 */
  setter: string;
  getter: string;
}

export interface EventParam {
  name: string;
  type: "string" | "number" | "boolean";
}

export interface BusinessEvent {
  name: string;
  text: string;
  /** 生成的信号名 */
  signal: string;
  params?: EventParam[];
}

export interface RequestEvent {
  name: string;
  text: string;
  /** 生成的函数名 */
  method: string;
  params: EventParam[];
}

export interface ActionSlot {
  name: string;
  text: string;
  /** 触发动作时发出的信号名 */
  signal: string;
  /** 业务完成动作时调用的函数名 */
  finishSuccess: string;
  /** 业务报告动作失败时调用的函数名 */
  finishError: string;
  inputs: string[];
}

export interface ExternalContainer {
  /** 控件 ID */
  id: string;
  /** 生成的函数名 */
  setter: string;
}

export interface EffectSlot {
  name: string;
  label: string;
  kind: string;
  /** 8 位十六进制 */
  hash: string;
  /** 效果在设计项目里的位置，给翻译的人看 */
  source: string;
  /** 生成的名字 */
  className: string;
  setter: string;
  getter: string;
}

export interface InterfaceSummary {
  states: BusinessState[];
  events: BusinessEvent[];
  requests?: RequestEvent[];
  actions?: ActionSlot[];
  externals: ExternalContainer[];
  effects: EffectSlot[];
}

/** 上一次导出留下的记录，放在导出目录的 vf-export.json 里。 */
export interface Manifest {
  generator: "VibeFrontend";
  formatVersion: 1;
  project: string;
  /** 工具生成的文件，下次导出时整个覆盖；不在新名单里的会被删掉 */
  generated: string[];
  interface: InterfaceSummary;
  /** 最近一次接口有变化时的变化清单 */
  lastChanges: string[];
}

export interface QtExport {
  /** 工具生成的文件：路径 → 内容。每次导出整个覆盖 */
  files: Map<string, string>;
  /** 交给 Agent 写的文件的起始内容：只在文件不存在时写入，之后不再碰 */
  scaffold: Map<string, string>;
  manifest: Manifest;
  /** 这一次和上一次相比，接口变了什么 */
  changes: string[];
  /** 导出时发现的问题。有错误时 files 是空的 */
  problems: Problem[];
}

// ---------- 画布里的一个控件，导出成什么 ----------

export interface ControlPlan {
  id: string;
  /** C++ 里的变量名 */
  variable: string;
  /** 子控件挂载的父变量名（例如 QDockWidget 内部装内容的 QWidget） */
  bodyVariable: string;
  parentVariable: string;
  kind: "component" | "container" | "external" | "placeholder" | "dock" | "dialog" | "floatbox" | "shape" | "line" | "stateImage" | "paintEffect";
  rotation?: number;
  /** 设计项目里的类型名 */
  type: string;
  qtClass: string;
  x: number;
  y: number;
  width: number;
  height: number;
  /** 控件属性名 → Qt 属性名 */
  props: Array<[string, string]>;
  /** 固定写死的 Qt 属性 */
  fixed: Array<[string, Value]>;
  /** 控件自己的事件 → Qt 信号 */
  events: Array<{ event: string; signal: string; type?: "string" | "number" | "boolean" }>;
  /** 显示隐藏时播放的效果在 effects 里的下标，没有是 -1 */
  effect: number;
  /** 自绘效果在 effects 里的下标，没有是 -1 */
  paintEffect: number;
  paintEffectName?: string;
  stateImages?: StateImagesDecl;
  /** 占位时显示的文字 */
  placeholder: string | null;
  hasChildren: boolean;
  childIds: string[];
  layout?: LayoutSpec;
  size?: SizePolicy;
  row?: number;
  column?: number;
  rowSpan?: number;
  columnSpan?: number;
  dockArea?: DockArea;
  headerHeight?: number;
  title?: string;
  modal?: boolean;
  isStatusBar?: boolean;
  isCentral?: boolean;
  contextMenu?: MenuItemSpec[];
  popupMenu?: MenuItemSpec[];
}

export interface WindowPlan {
  id: string;
  variable: string;
  title: string;
  width: number;
  height: number;
  partitioned: boolean;
  menuBar?: MenuBarSpec;
  statusBarId?: string;
  centralId?: string;
  dockIds: string[];
  layout?: LayoutSpec;
  childIds: string[];
}

const IDENTIFIER = /^[A-Za-z][A-Za-z0-9_]*$/;
const QT_CLASS = /^Q[A-Za-z0-9]+$/;
/** QObject 和界面类自己已经有的函数名，生成的名字不能和它们相同。 */
const RESERVED = new Set([
  "blockSignals", "children", "clock", "connect", "deleteLater", "destroyed", "disconnect", "dockDump", "dumpObjectInfo", "dumpObjectTree",
  "dynamicPropertyNames", "effects", "event", "eventFilter", "findChild", "findChildren", "inherits", "installEventFilter",
  "isWidgetType", "isWindowType", "killTimer", "layoutDump", "metaObject", "moveToThread", "objectName", "objectNameChanged", "parent",
  "property", "removeEventFilter", "reorderControl", "runDockOp", "sender", "setActionSimulation", "setClock", "setDataFormField", "setObjectName", "setParent", "setProperty", "show", "signalsBlocked",
  "start", "startTimer", "stateDump", "thread", "toggleTreeCheck", "toggleTreeCollapse", "triggerRequest", "widgetDump", "window",
]);

function upperFirst(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function lowerFirst(text: string): string {
  return text.charAt(0).toLowerCase() + text.slice(1);
}

/** layer.visible → LayerVisible */
function pascal(path: string): string {
  return path.split(/[._]/).filter(Boolean).map(upperFirst).join("");
}

function sanitize(id: string): string {
  return id.replace(/[^A-Za-z0-9_]/g, "_");
}

// ---------- 导出 ----------

export function exportQt(project: Project, assets: QtAssets, previous: Manifest | null): QtExport {
  ensureComponentSvgFiles(project);
  const problems: Problem[] = [];
  const error = (message: string, nodeId?: string) => problems.push({ level: "error", message, nodeId });
  const hint = (message: string, nodeId?: string) => problems.push({ level: "hint", message, nodeId });
  const { scene, logic } = project;

  // 生成的函数名不能重复，也不能和 Qt 自带的重名
  const taken = new Map<string, string>();
  const claim = (name: string, what: string) => {
    if (RESERVED.has(name)) error(`${what}：生成的函数名 ${name} 和 Qt 自带的函数重名，请改名`);
    else if (taken.has(name)) error(`${what}：生成的函数名 ${name} 和“${taken.get(name)}”的重复，请改名`);
    else taken.set(name, what);
  };
  const needIdentifier = (name: string, what: string): boolean => {
    const ok = name.split(".").every((part) => IDENTIFIER.test(part));
    if (!ok) error(`${what}：导出成 C++ 的名字只能用英文字母、数字和下划线，并以字母开头`);
    return ok;
  };

  // ---- 业务接口 ----
  const states: BusinessState[] = [];
  for (const { path, leaf } of allStateLeaves(logic)) {
    if (!isBusinessState(leaf)) continue;
    if (!needIdentifier(path, `业务管的状态 ${path}`)) continue;
    const state: BusinessState = { path, type: leaf.type, setter: `set${pascal(path)}`, getter: lowerFirst(pascal(path)) };
    if (leaf.type === "enum") state.values = leaf.values ?? [];
    claim(state.setter, `状态 ${path}`);
    claim(state.getter, `状态 ${path}`);
    states.push(state);
  }

  const events: BusinessEvent[] = [];
  for (const name of Object.keys(logic.events ?? {})) {
    const def = businessEvent(logic, name);
    if (!def) continue;
    if (!needIdentifier(name, `业务事件 ${name}`)) continue;
    const params: EventParam[] = [];
    for (const [pName, pType] of Object.entries(def.params ?? {})) {
      if (!needIdentifier(pName, `业务事件 ${name} 的参数 ${pName}`)) continue;
      params.push({ name: pName, type: pType });
    }
    const event: BusinessEvent = {
      name,
      text: def.text ?? "",
      signal: `${lowerFirst(pascal(name))}Requested`,
      ...(params.length > 0 ? { params } : {}),
    };
    claim(event.signal, `业务事件 ${name}`);
    events.push(event);
  }

  const requests: RequestEvent[] = [];
  for (const name of Object.keys(logic.events ?? {})) {
    const def = requestEvent(logic, name);
    if (!def) continue;
    if (!needIdentifier(name, `请求事件 ${name}`)) continue;
    const params: EventParam[] = [];
    for (const [pName, pType] of Object.entries(def.params ?? {})) {
      if (!needIdentifier(pName, `请求事件 ${name} 的参数 ${pName}`)) continue;
      params.push({ name: pName, type: pType });
    }
    const req: RequestEvent = {
      name,
      text: def.text ?? "",
      method: `request${pascal(name)}`,
      params,
    };
    claim(req.method, `请求事件 ${name}`);
    requests.push(req);
  }

  const actions: ActionSlot[] = [];
  for (const [name, def] of Object.entries(logic.actions ?? {})) {
    if (!def || typeof def !== "object") continue;
    if (!needIdentifier(name, `动作 ${name}`)) continue;
    const p = pascal(name);
    const slot: ActionSlot = {
      name,
      text: def.text ?? "",
      signal: `action${p}Requested`,
      finishSuccess: `finish${p}Success`,
      finishError: `finish${p}Error`,
      inputs: Object.keys(def.input ?? {}),
    };
    claim(slot.signal, `动作 ${name}`);
    claim(slot.finishSuccess, `动作 ${name}`);
    claim(slot.finishError, `动作 ${name}`);
    actions.push(slot);
  }

  // ---- 界面接口 ----
  const effects: EffectSlot[] = [];
  for (const [name, effect] of project.effects) {
    if (effect.error) continue;
    if (!needIdentifier(name, `效果 ${name}`) || name.includes(".")) continue;
    effects.push({
      name,
      label: effect.decl.label ?? name,
      kind: effect.decl.kind,
      hash: effect.hash,
      source: `effects/${effect.folder}/${effect.decl.entry ?? "index.js"}`,
      className: `${upperFirst(name)}Effect`,
      setter: `set${upperFirst(name)}`,
      getter: lowerFirst(name),
    });
  }
  effects.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const effectNames = new Map<string, string>();
  for (const effect of effects) {
    if (effectNames.has(effect.getter)) error(`效果 ${effect.name}：和效果 ${effectNames.get(effect.getter)} 只有首字母大小写不同，请改名`);
    effectNames.set(effect.getter, effect.name);
  }

  // ---- 控件树 ----
  const root = scene.nodes[scene.root];
  if (!root) error(`画布里找不到根窗口 ${scene.root}`);
  const partitioned = isPartitionedWindow(root) || (root?.children ?? []).some((cid) => scene.nodes[cid]?.type === "Dock");
  const dockIds = windowDockIds(scene, root);
  const window: WindowPlan = {
    id: scene.root,
    variable: `w_${sanitize(scene.root)}`,
    title: root?.title ?? scene.root,
    width: root?.width ?? 480,
    height: root?.height ?? 320,
    partitioned,
    menuBar: root?.menuBar,
    statusBarId: root?.statusBar,
    centralId: root?.central,
    dockIds,
    layout: layoutOf(root) ?? undefined,
    childIds: root?.children ?? [],
  };
  const controls: ControlPlan[] = [];
  const externals: ExternalContainer[] = [];
  const variables = new Set<string>([window.variable]);
  const visited = new Set<string>([scene.root]);
  const unmappedTypes = new Set<string>();
  const unmappedProps = new Set<string>();

  const visit = (id: string, parentVariable: string) => {
    if (visited.has(id)) return;
    visited.add(id);
    const node = scene.nodes[id];
    if (!node) return error(`画布里找不到节点 ${id}`);
    let variable = `w_${sanitize(id)}`;
    for (let n = 2; variables.has(variable); n++) variable = `w_${sanitize(id)}_${n}`;
    variables.add(variable);

    const object = logic.objects?.[id];
    const effectName = visibleEffectForNode(project, id);
    const paintEffName = paintEffectForNode(project, id);
    const isStatusBar = id === root?.statusBar;
    const isCentral = id === root?.central;
    const plan: ControlPlan = {
      id,
      variable,
      bodyVariable: variable,
      parentVariable: node.type === "Dialog" || node.type === "Dock" ? "&window" : parentVariable,
      kind: "container",
      type: node.type,
      qtClass: "QFrame",
      x: Math.round(node.x ?? 0),
      y: Math.round(node.y ?? 0),
      width: Math.round(node.width),
      height: Math.round(node.height),
      props: [],
      fixed: [],
      events: [],
      effect: effectName ? effects.findIndex((effect) => effect.name === effectName) : -1,
      paintEffect: paintEffName ? effects.findIndex((effect) => effect.name === paintEffName) : -1,
      ...(paintEffName ? { paintEffectName: paintEffName } : {}),
      placeholder: null,
      hasChildren: (node.children?.length ?? 0) > 0,
      childIds: [...(node.children ?? [])],
      layout: layoutOf(node) ?? undefined,
      size: node.size,
      row: node.row,
      column: node.column,
      rowSpan: node.rowSpan,
      columnSpan: node.columnSpan,
      isStatusBar,
      isCentral,
      contextMenu: node.contextMenu,
      popupMenu: node.popupMenu,
    };

    if (node.type === "External") {
      plan.kind = "external";
      plan.placeholder = `外部容器 ${id}\n（业务还没有放入控件）`;
      if (needIdentifier(id, `外部容器 ${id}`)) {
        const external: ExternalContainer = { id, setter: `set${upperFirst(id)}Widget` };
        claim(external.setter, `外部容器 ${id}`);
        externals.push(external);
      }
    } else if (node.type === "Dock") {
      plan.kind = "dock";
      plan.qtClass = "QDockWidget";
      plan.bodyVariable = `body_${variable}`;
      variables.add(plan.bodyVariable);
      plan.dockArea = node.dockArea ?? "left";
      plan.headerHeight = node.headerHeight ?? 26;
      plan.title = node.title ?? (typeof node.props?.title === "string" ? node.props.title : id);
      plan.props = [["title", "windowTitle"]];
    } else if (node.type === "Dialog") {
      plan.kind = "dialog";
      plan.qtClass = "QDialog";
      plan.title = node.title ?? (typeof node.props?.title === "string" ? node.props.title : id);
      plan.modal = node.modal !== false;
    } else if (node.type === "FloatBox") {
      plan.kind = "floatbox";
      plan.qtClass = "QFrame";
      plan.bodyVariable = `body_${variable}`;
      variables.add(plan.bodyVariable);
      plan.headerHeight = Math.max(0, Number(node.props?.headerHeight ?? node.headerHeight ?? 24));
      plan.title = node.title ?? (typeof node.props?.title === "string" ? node.props.title : "浮动面板");
      plan.props = [
        ["title", "vfTitle"],
        ["floating", "vfFloating"],
        ["headerHeight", "vfHeaderHeight"],
        ["floatX", "vfFloatX"],
        ["floatY", "vfFloatY"],
        ["floatWidth", "vfFloatWidth"],
        ["floatHeight", "vfFloatHeight"],
      ];
    } else if (
      node.type === "Container" ||
      node.type === "VBox" ||
      node.type === "HBox" ||
      node.type === "Flow" ||
      node.type === "Grid" ||
      node.type === "Form" ||
      node.type === "Stack"
    ) {
      // 没有转换、里面也没有东西的容器，和工具里一样显示自己的 ID
      if (node.type === "Container" && !plan.hasChildren && !plan.layout && !isStatusBar && !isCentral) {
        plan.placeholder = id;
      }
    } else {
      if (node.type === "Shape") {
      plan.kind = "shape";
      plan.qtClass = "VfGraphicWidget";
      if (typeof node.rotation === "number" && node.rotation !== 0) plan.rotation = node.rotation;
    } else if (node.type === "Line") {
      plan.kind = "line";
      plan.qtClass = "VfGraphicWidget";
    } else {
      const decl: ComponentDecl | undefined = project.components.get(node.type)?.decl ?? STANDARD_COMPONENTS.get(node.type)?.decl;
      const qt: QtMapping | undefined = decl?.qt;
      if (decl?.stateImages && typeof decl.stateImages === "object" && decl.stateImages.normal) {
        plan.kind = "stateImage";
        plan.qtClass = "StateImageWidget";
        plan.stateImages = decl.stateImages;
        const propNames = [...new Set([
          ...Object.keys(decl.props ?? {}),
          ...Object.keys(node.props ?? {}),
          ...Object.keys(object?.props ?? {}),
        ])].filter((name) => name !== "visible" && name !== "enabled").sort();
        plan.props = propNames.map((name): [string, string] => [name, name]);
      } else if (paintEffName && !qt) {
        plan.kind = "paintEffect";
        plan.qtClass = "PaintEffectWidget";
        const propNames = [...new Set([
          ...Object.keys(decl?.props ?? {}),
          ...Object.keys(node.props ?? {}),
          ...Object.keys(object?.props ?? {}),
        ])].filter((name) => name !== "visible" && name !== "enabled").sort();
        plan.props = propNames.map((name): [string, string] => [name, name]);
      } else if (qt && QT_CLASS.test(qt.widget)) {
        plan.kind = "component";
        plan.qtClass = qt.widget;
        plan.props = Object.keys(qt.props ?? {}).map((name): [string, string] => [name, qt.props![name]]);
        plan.fixed = Object.keys(qt.set ?? {}).map((name): [string, Value] => [name, qt.set![name]]);
        for (const event of Object.keys(qt.events ?? {})) {
          const mapping = qt.events![event];
          if (!IDENTIFIER.test(mapping.signal)) error(`控件类型 ${node.type}：事件 ${event} 对应的 Qt 信号名“${mapping.signal}”不对`);
          else plan.events.push({ event, signal: mapping.signal, type: mapping.type });
        }
        // 用到了、但在 Qt 里没有对应的属性，导出后不起作用，提示出来
        const used = new Set([...Object.keys(node.props ?? {}), ...Object.keys(object?.props ?? {})]);
        used.delete("visible");
        used.delete("enabled");
        for (const name of used) {
          if (!qt.props?.[name]) unmappedProps.add(`${node.type}.${name}`);
        }
        for (const event of Object.keys(object?.events ?? {})) {
          if (decl?.events?.includes(event) && !qt.events?.[event]) {
            error(`控件 ${id}：事件 ${event} 在 ${node.type} 的 qt.events 里没有对应的 Qt 信号，导出后不会触发`, id);
          }
        }
        if (object?.bind && !qt.props?.value) {
          error(`控件 ${id}：用了 bind，但 ${node.type} 的 qt.props 里没有写 value 对应哪个 Qt 属性`, id);
        }
      } else {
        if (qt) error(`控件类型 ${node.type}：qt.widget 应该是一个 Qt 控件的类名，现在是“${qt.widget}”`);
        plan.kind = "placeholder";
        plan.placeholder = `${node.type}\n${id}`;
        unmappedTypes.add(node.type);
      }
    }
    }
    if (node.type !== "Shape" && node.type !== "Line" && typeof node.rotation === "number" && node.rotation !== 0) {
      hint(`控件 ${id} 设置了旋转（${node.rotation}°），普通控件导出成 Qt 时暂不处理旋转（仅基础图形 Shape 支持导出旋转）`, id);
    }
    controls.push(plan);
    for (const child of node.children ?? []) visit(child, plan.bodyVariable);
  };

  const rootParentVar = partitioned ? "&window" : window.variable;
  const topIds: string[] = [];
  const addTop = (id: string | undefined) => {
    if (id && id !== scene.root && scene.nodes[id] && !topIds.includes(id)) topIds.push(id);
  };
  for (const cid of root?.children ?? []) addTop(cid);
  for (const did of dockIds) addTop(did);
  addTop(root?.central);
  addTop(root?.statusBar);
  for (const wid of allWindowIds(scene, project.kind)) {
    if (wid !== scene.root) addTop(wid);
  }
  for (const child of topIds) visit(child, rootParentVar);

  for (const type of [...unmappedTypes].sort()) {
    hint(`控件类型 ${type} 没有写在 Qt 里对应什么（component.json 的 qt），导出后是一个占位框；事件、状态和逻辑照常工作`);
  }
  for (const name of [...unmappedProps].sort()) {
    hint(`属性 ${name} 在 Qt 里没有对应的属性，导出后不起作用`);
  }
  for (const { id, def } of allConditions(logic)) {
    if (def?.type === "text") hint(`文字条件 ${id} 还没有改写成符号条件，导出后它固定为 ${def.preview === true ? "真" : "假"}`);
  }
  for (const type of new Set(controls.map((control) => control.type))) {
    if (!isBuiltinType(type, project.kind) && !project.components.has(type) && !STANDARD_COMPONENTS.has(type)) {
      error(`控件类型 ${type} 在 components/ 中找不到`);
    }
  }

  const summary: InterfaceSummary = {
    states,
    events,
    ...(requests.length > 0 ? { requests } : {}),
    ...(actions.length > 0 ? { actions } : {}),
    externals,
    effects,
  };
  const changes = diffInterface(previous?.interface ?? null, summary);
  const manifest: Manifest = {
    generator: "VibeFrontend",
    formatVersion: 1,
    project: project.name,
    generated: [],
    interface: summary,
    lastChanges: changes.length > 0 || !previous ? changes : previous.lastChanges ?? [],
  };

  const files = new Map<string, string>();
  const scaffold = new Map<string, string>();
  if (problems.some((problem) => problem.level === "error")) return { files, scaffold, manifest, changes, problems };

  const components: Record<string, ComponentDecl> = {};
  const usedTypes = new Set(controls.map((c) => c.type));
  for (const [type, std] of STANDARD_COMPONENTS) {
    if (usedTypes.has(type) && !project.components.has(type)) components[type] = std.decl;
  }
  for (const type of [...project.components.keys()].sort()) components[type] = project.components.get(type)!.decl;
  const data: RuntimeData = {
    scene,
    logic,
    components,
    ...(Object.keys(project.functions ?? {}).length > 0 ? { functions: project.functions } : {}),
    ...(Object.keys(project.actionSources ?? {}).length > 0 ? { actionSources: project.actionSources } : {}),
  };

  const context: code.Context = { projectName: project.name, window, controls, summary, lastChanges: manifest.lastChanges };
  // 固定的文件原样放进去，其中带标记的行换成生成的内容
  const fills: Record<string, Record<string, string>> = {
    "ui_binding/Ui.h": { businessOverrides: code.businessOverrides(context) },
    "ui_binding/Ui.cpp": { includes: code.includes(context), generated: code.generatedPart(context) },
    "ui_effects/EffectsSetup.cpp": { effectList: code.effectList(context) },
  };
  for (const path of Object.keys(assets.generated).sort()) files.set(path, code.fill(assets.generated[path], fills[path] ?? {}));
  for (const path of Object.keys(assets.scaffold).sort()) scaffold.set(path, code.fill(assets.scaffold[path], fills[path] ?? {}));

  // 状态图片控件的 SVG 资源文件：写入 ui_binding/logic/components/<type>/ 并加入 qt_add_resources
  const extraResourceFiles: string[] = [];
  for (const type of [...project.components.keys()].sort()) {
    const comp = project.components.get(type)!;
    if (!comp.decl.stateImages || !comp.svgFiles) continue;
    for (const svgName of Object.keys(comp.svgFiles).sort()) {
      const relInBinding = `logic/components/${comp.decl.type}/${svgName}`;
      files.set(`ui_binding/${relInBinding}`, comp.svgFiles[svgName].replace(/\r\n/g, "\n"));
      extraResourceFiles.push(relInBinding);
    }
  }
  if (extraResourceFiles.length > 0 && files.has("ui_binding/CMakeLists.txt")) {
    const cmake = files.get("ui_binding/CMakeLists.txt")!;
    files.set(
      "ui_binding/CMakeLists.txt",
      cmake.replace(
        "FILES logic/runtime.js logic/project.json)",
        `FILES logic/runtime.js logic/project.json ${extraResourceFiles.join(" ")})`,
      ),
    );
  }

  // 如果项目从素材库带入了已配对的客户端效果文件（.designer/paired-effects.json），在导出时放入 scaffold
  const g = globalThis as {
    process?: { versions?: { node?: string }; getBuiltinModule?: (id: string) => unknown };
  };
  if (project.root && g.process?.versions?.node && typeof g.process.getBuiltinModule === "function") {
    try {
      const fs = g.process.getBuiltinModule("node:fs") as {
        existsSync(p: string): boolean;
        readFileSync(p: string, enc: "utf8"): string;
      };
      const pathMod = g.process.getBuiltinModule("node:path") as { join(...parts: string[]): string };
      const pairedPath = pathMod.join(project.root, ".designer/paired-effects.json");
      if (fs.existsSync(pairedPath)) {
        const parsed = JSON.parse(fs.readFileSync(pairedPath, "utf8")) as {
          effects?: Record<string, { hash?: string; qtFiles?: Record<string, string> }>;
        };
        const isSafeSegment = (seg: string): boolean => {
          if (!seg || typeof seg !== "string") return false;
          const trimmed = seg.trim();
          if (!trimmed || trimmed !== seg || seg === "." || seg === "..") return false;
          return !/[/\\:\u0000-\u001f<>|?*]/.test(seg);
        };
        for (const eff of effects) {
          if (!isSafeSegment(eff.name)) continue;
          const paired = parsed.effects?.[eff.name];
          if (paired && paired.hash === eff.hash && paired.qtFiles && typeof paired.qtFiles === "object") {
            for (const [fName, content] of Object.entries(paired.qtFiles)) {
              if (!isSafeSegment(fName) || typeof content !== "string") continue;
              scaffold.set(`ui_effects/${fName}`, content.replace(/\r\n/g, "\n").replace(/\r/g, "\n"));
            }
          }
        }
      }
    } catch {
      // 忽略
    }
  }

  files.set("INTERFACE.md", code.interfaceDoc(context));
  files.set("business_interface/BusinessInterface.h", code.businessInterfaceHeader(context));
  files.set("ui_interface/UiEffects.h", code.uiEffectsHeader(context));
  files.set("ui_binding/logic/runtime.js", assets.runtimeJs);
  files.set("ui_binding/logic/project.json", JSON.stringify(data, null, 2) + "\n");

  manifest.generated = [...files.keys(), "vf-export.json"].sort();
  files.set("vf-export.json", JSON.stringify(manifest, null, 2) + "\n");
  return { files, scaffold, manifest, changes, problems };
}

// ---------- 接口变化清单 ----------

function byKey<T>(list: T[], key: (item: T) => string): Map<string, T> {
  const map = new Map<string, T>();
  for (const item of list) map.set(key(item), item);
  return map;
}

/** 列出接口相对上一次导出的变化。没有上一次时，返回空（全部都是新的，不用逐条列）。 */
export function diffInterface(before: InterfaceSummary | null, after: InterfaceSummary): string[] {
  if (!before) return [];
  const changes: string[] = [];
  const compare = <T>(
    label: string,
    oldList: T[],
    newList: T[],
    key: (item: T) => string,
    describe: (item: T) => string,
    changed: (a: T, b: T) => string | null,
  ) => {
    const oldMap = byKey(oldList ?? [], key);
    const newMap = byKey(newList, key);
    for (const [name, item] of newMap) {
      const old = oldMap.get(name);
      if (!old) changes.push(`新增${label} ${describe(item)}`);
      else {
        const difference = changed(old, item);
        if (difference) changes.push(`${label} ${name}：${difference}`);
      }
    }
    for (const [name, item] of oldMap) {
      if (!newMap.has(name)) changes.push(`删除${label} ${describe(item)}`);
    }
  };
  const stateType = (state: BusinessState) => (state.type === "enum" ? `enum [${(state.values ?? []).join(", ")}]` : state.type);

  compare("业务管的状态", before.states, after.states, (s) => s.path, (s) => `${s.path}（${stateType(s)}）`,
    (a, b) => (stateType(a) !== stateType(b) ? `类型从 ${stateType(a)} 变成 ${stateType(b)}，业务那边的读写要跟着改` : null));
  compare("业务事件", before.events, after.events, (e) => e.name, (e) => e.name, () => null);
  compare("请求事件", before.requests ?? [], after.requests ?? [], (r) => r.name, (r) => r.name, () => null);
  compare("动作", before.actions ?? [], after.actions ?? [], (a) => a.name, (a) => a.name, () => null);
  compare("外部容器", before.externals, after.externals, (e) => e.id, (e) => e.id, () => null);
  compare("效果", before.effects, after.effects, (e) => e.name, (e) => `${e.name}（哈希 ${e.hash}）`,
    (a, b) =>
      a.kind !== b.kind
        ? `种类从 ${a.kind} 变成 ${b.kind}，需要重新翻译`
        : a.hash !== b.hash
          ? `在工具里的实现改了，哈希从 ${a.hash} 变成 ${b.hash}，需要对照 ${b.source} 重新翻译`
          : null);
  return changes;
}
