// 平面设计项目的检查：页面、单位、样式类、压中缝的文字。结果和别的检查一起显示在问题栏里。
// 只看文件里的数据，不量网页上的实际排版（文字放不放得下要在设计窗口里量，那在编辑器里做）。
import { classNamesIn, splitClasses } from "./classstyles.ts";
import { formatLength } from "./kinds.ts";
import { allWindowIds, childrenOfNode, LAYOUT_TYPE_KINDS, unitOf, type Problem, type Project } from "./model.ts";
import { coverWrapId, pageGeometry, pageLabel, sheetCount } from "./pages.ts";
import { isValidPartPath, MAX_PART_DEPTH, partBoard, partRefOf, referencedParts } from "./parts.ts";

/** 只有界面设计才有的节点类型，放进平面设计里没有意义。 */
const UI_ONLY_TYPES = new Set(["Window", "Dialog", "Dock", "External", ...Object.keys(LAYOUT_TYPE_KINDS)]);

/**
 * 平面设计的页面和子项目：界面设计项目里放了（又没有同名的项目控件）时由 checkUiKind 报出来，
 * 共用检查（check.ts）就不再报一遍“控件类型找不到”。组（Group）不在这里：界面设计里常有叫 Group 的项目控件，忘了建文件夹时按普通的找不到报。
 */
export const UI_MISPLACED_TYPES = new Set(["Page", "Part"]);

export function checkGraphic(project: Project): Problem[] {
  const problems: Problem[] = [];
  const error = (message: string, nodeId?: string) => problems.push({ level: "error", message, nodeId });
  const hint = (message: string, nodeId?: string) => problems.push({ level: "hint", message, nodeId });
  const { scene } = project;
  const unit = unitOf(scene);

  if (scene.unit !== undefined && scene.unit !== "px" && scene.unit !== "mm") {
    error(`ui/scene.json 的 unit 写的是 ${JSON.stringify(scene.unit)}，只能是 "mm" 或 "px"；现在按像素处理`);
  }

  const boards = allWindowIds(scene, "graphic");
  const pages = boards.filter((id) => scene.nodes[id]?.type === "Page");
  if (pages.length === 0) error("平面设计项目至少要有一个页面（类型为 Page 的顶层节点，并列在 ui/scene.json 的 boards 里）");
  for (const id of scene.boards ?? []) {
    if (!scene.nodes[id]) error(`ui/scene.json 的 boards 里写了“${id}”，画布里没有这个节点`);
    else if (scene.nodes[id].type !== "Page") error(`ui/scene.json 的 boards 里的“${id}”不是页面（类型是 ${scene.nodes[id].type}）`, id);
  }
  for (const id of pages) {
    if (scene.boards && !scene.boards.includes(id)) hint(`页面 ${id} 没有列在 ui/scene.json 的 boards 里，页序按它在文件里出现的先后排`, id);
  }
  const cover: unknown = scene.cover;
  if (cover !== undefined && cover !== "wrap") {
    error(`ui/scene.json 的 cover 写的是 ${JSON.stringify(cover)}，只能是 "wrap"（第一个页面是包封）或者不写`);
  } else if (cover === "wrap" && pages.length > 0 && !coverWrapId(scene)) {
    hint(
      `ui/scene.json 写了 cover: "wrap"，但第一个页面 ${pages[0]} 不是两张纸拼成的跨页（左封底、右封面），页码现在照顺序排`,
      pages[0],
    );
  }

  const knownClasses = classNamesIn(project.styles ?? []);
  const hasStyles = (project.styles ?? []).length > 0;

  for (const [id, node] of Object.entries(scene.nodes)) {
    if (UI_ONLY_TYPES.has(node.type)) {
      error(`节点 ${id} 的类型 ${node.type} 只在界面设计里有；平面设计里用页面（Page）、容器、文本框、图片、图形和项目自己的控件`, id);
      continue;
    }
    if (node.type === "Part") {
      checkPartNode(project, id, error, hint);
      continue;
    }
    if (node.type === "Page") {
      const raw = node.props?.sheets;
      if (raw !== undefined && (typeof raw !== "number" || !Number.isInteger(raw) || raw < 1)) {
        error(`页面 ${id} 的拼页数（sheets）要是不小于 1 的整数，现在是 ${JSON.stringify(raw)}`, id);
      }
      if (!(node.width > 0) || !(node.height > 0)) error(`页面 ${id} 的尺寸要大于 0`, id);
    }
    // 样式类写了，但项目的样式表里找不到：多半是写错了名字
    if (hasStyles) {
      for (const name of splitClasses(node.props?.class)) {
        if (!knownClasses.has(name)) hint(`${id} 用的样式类“${name}”在项目的样式表里找不到`, id);
      }
    }
  }

  // 压在中缝上的文字：跨页从中间裁开或装订后，这一行字会被切断或吃进订口
  for (const pageId of pages) {
    const page = scene.nodes[pageId];
    if (sheetCount(page) < 2) continue;
    const { folds } = pageGeometry(page);
    for (const childId of childrenOfNode(page)) {
      const child = scene.nodes[childId];
      if (!child || child.type !== "Text" || child.rotation) continue;
      const left = child.x ?? 0;
      const right = left + child.width;
      for (const fold of folds) {
        if (left < fold - 1e-6 && right > fold + 1e-6) {
          hint(
            `文本框 ${childId} 压在${pageLabel(scene, pageId)}的中缝上（中缝在 ${formatLength(unit, fold)}${unit.css}，文本框从 ${formatLength(unit, left)} 到 ${formatLength(unit, right)}）`,
            childId,
          );
        }
      }
    }
  }
  return problems;
}

/** 子项目节点：指向的子项目在不在、页面对不对、尺寸对不对得上 */
function checkPartNode(project: Project, id: string, error: (m: string, n?: string) => void, hint: (m: string, n?: string) => void): void {
  const node = project.scene.nodes[id];
  if (childrenOfNode(node).length > 0) error(`子项目 ${id} 里不能直接放东西：打开子项目去加`, id);
  const ref = partRefOf(node);
  if (!ref) return error(`子项目 ${id} 没写是哪个子项目（props.part，形如 "parts/<名字>"）`, id);
  if (!isValidPartPath(ref.part)) return error(`子项目 ${id} 的 part 写的是 ${JSON.stringify(ref.part)}，要写成 "parts/<名字>"，名字只用字母、数字、- 和 _`, id);
  if (ref.part === project.partOf?.part) return error(`子项目 ${id} 指向的就是正在编辑的这个子项目 ${ref.part}，画不出来`, id);
  const loaded = project.parts?.get(ref.part);
  if (!loaded?.scene) return error(`子项目 ${id}：${loaded?.error ?? `找不到 ${ref.part}/ui/scene.json`}`, id);
  const board = partBoard(loaded.scene, ref.board);
  if (!board) return error(`子项目 ${id}：${ref.part} 里没有页面`, id);
  if (ref.board && board !== ref.board) hint(`子项目 ${id}：${ref.part} 里没有页面“${ref.board}”，显示的是第一页 ${board}`, id);
  // 子项目套子项目，绕回来了，或者套得太深：和画法（render.ts 的 renderPartContent）同一个规则，
  // 沿着一路套下来的子项目往下走，碰到已经在路上的、或者路已经有 MAX_PART_DEPTH 层，就画不出来
  const loops = (part: string, stack: string[]): boolean => {
    if (stack.includes(part) || stack.length >= MAX_PART_DEPTH) return true;
    const scene = project.parts?.get(part)?.scene;
    return scene ? referencedParts(scene).some((child) => loops(child, [...stack, part])) : false;
  };
  if (loops(ref.part, project.partOf?.part ? [project.partOf.part] : [])) {
    error(`子项目 ${id}：${ref.part} 里套了自己（或者从总项目算起套得超过 ${MAX_PART_DEPTH} 层），有一部分画不出来`, id);
  }
  const page = loaded.scene.nodes[board];
  const unit = unitOf(project.scene);
  if (page && (Math.abs(page.width - node.width) > 1e-6 || Math.abs(page.height - node.height) > 1e-6)) {
    hint(
      `子项目 ${id} 的方框是 ${formatLength(unit, node.width)}×${formatLength(unit, node.height)}${unit.css}，${ref.part} 的页面是 ${formatLength(unit, page.width)}×${formatLength(unit, page.height)}${unit.css}：超出方框的部分看不到`,
      id,
    );
  }
}

/**
 * 界面设计项目里出现了页面、子项目：提醒一下，免得误以为能用。
 * 项目自己有同名的控件（components/Page/ 这样的）时，那是项目控件，照旧可用，不报。
 */
export function checkUiKind(project: Project): Problem[] {
  const problems: Problem[] = [];
  for (const [id, node] of Object.entries(project.scene.nodes)) {
    if (UI_MISPLACED_TYPES.has(node.type) && !project.components.has(node.type)) {
      problems.push({ level: "error", message: `节点 ${id} 的类型 ${node.type} 只在平面设计里有；要做平面设计，把 project.json 的 kind 写成 "graphic"`, nodeId: id });
    }
  }
  if (project.scene.unit === "mm") {
    problems.push({ level: "error", message: `界面设计的画布按像素算，ui/scene.json 的 unit 不能是 "mm"` });
  }
  return problems;
}
