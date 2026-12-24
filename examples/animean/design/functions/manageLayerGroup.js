// 处理图层面板中的图层分组与重排操作（拖放重排、整体上移/下移、解组保留图层、删除分组及成员、素材转图层）。
function itemDepth(item) {
  return Number(item && item.depth != null ? item.depth : 0);
}

function blockEndOf(items, idx) {
  if (idx < 0 || idx >= items.length) return idx;
  const baseDepth = itemDepth(items[idx]);
  if (!Boolean(items[idx] && items[idx].isGroup)) return idx + 1;
  let endIdx = idx + 1;
  while (endIdx < items.length && itemDepth(items[endIdx]) > baseDepth) {
    endIdx++;
  }
  return endIdx;
}

export default function manageLayerGroup(state, args) {
  const mode = String(args && args.mode != null ? args.mode : "");
  const layersState = state && state.layers ? state.layers : {};
  const rawItems = Array.isArray(layersState.items) ? layersState.items.slice() : [];
  const sel = Number(layersState.selectedIndex != null ? layersState.selectedIndex : 0);
  const nextId = Number(layersState.nextId != null ? layersState.nextId : rawItems.length + 1);

  if (mode === "assetToLayer") {
    const assetsState = state && state.assets ? state.assets : {};
    const assets = Array.isArray(assetsState.items) ? assetsState.items : [];
    const assetIdx = Number(assetsState.selectedIndex != null ? assetsState.selectedIndex : 0);
    const asset = assets[assetIdx] || assets[0] || { id: 1, name: "默认素材.png" };
    const newLayer = {
      id: "lyr_asset_" + nextId,
      name: "素材层：" + String(asset.name != null ? asset.name : "素材"),
      kind: "Asset",
      isGroup: false,
      depth: 0,
      collapsed: false,
      checked: true,
      visible: true,
      locked: false,
    };
    rawItems.push(newLayer);
    return {
      "layers.items": rawItems,
      "layers.selectedIndex": rawItems.length - 1,
      "layers.nextId": nextId + 1,
      "project.statusMessage": "已将素材转为图层：" + newLayer.name,
    };
  }

  if (mode === "reorder") {
    const fromIdx = Number(args && args.from != null ? args.from : -1);
    const toIdx = Number(args && args.to != null ? args.to : -1);
    if (
      !Number.isInteger(fromIdx) ||
      !Number.isInteger(toIdx) ||
      fromIdx < 0 ||
      fromIdx >= rawItems.length ||
      toIdx < 0 ||
      toIdx >= rawItems.length ||
      fromIdx === toIdx
    ) {
      return {};
    }

    let insertBefore = toIdx < fromIdx ? toIdx : toIdx + 1;
    const blockEnd = blockEndOf(rawItems, fromIdx);
    const oldBaseDepth = itemDepth(rawItems[fromIdx]);

    // 禁止将图层组拖入自身子树内部
    if (fromIdx < insertBefore && insertBefore < blockEnd) {
      return {
        "project.statusMessage": "不能将图层组拖入自身的子图层中",
      };
    }

    // 避免落入已折叠分组内部，自动吸附到该折叠分组末尾之后
    for (let cg = 0; cg < rawItems.length; cg++) {
      if (cg === fromIdx) continue;
      if (rawItems[cg] && rawItems[cg].isGroup && rawItems[cg].collapsed) {
        const cgEnd = blockEndOf(rawItems, cg);
        if (cg < insertBefore && insertBefore < cgEnd) {
          insertBefore = cgEnd;
        }
      }
    }

    if (insertBefore === fromIdx || insertBefore === blockEnd) {
      return {};
    }

    // 根据插入位置前一条可见行确定新的基准缩进层级
    let visPrev = null;
    let collapsedDepth = -1;
    for (let i = 0; i < insertBefore; i++) {
      const d = itemDepth(rawItems[i]);
      if (collapsedDepth >= 0) {
        if (d > collapsedDepth) continue;
        collapsedDepth = -1;
      }
      visPrev = rawItems[i];
      if (visPrev && visPrev.isGroup && visPrev.collapsed) {
        collapsedDepth = d;
      }
    }

    let newBaseDepth = 0;
    if (!visPrev) {
      newBaseDepth = 0;
    } else if (Boolean(visPrev.isGroup) && !Boolean(visPrev.collapsed)) {
      newBaseDepth = itemDepth(visPrev) + 1;
    } else {
      newBaseDepth = itemDepth(visPrev);
    }

    const deltaDepth = newBaseDepth - oldBaseDepth;
    const moving = rawItems.slice(fromIdx, blockEnd).map(function (it) {
      return Object.assign({}, it, {
        depth: Math.max(0, itemDepth(it) + deltaDepth),
      });
    });

    const withoutBlock = rawItems.slice(0, fromIdx).concat(rawItems.slice(blockEnd));
    const targetIdx = insertBefore > blockEnd ? insertBefore - (blockEnd - fromIdx) : insertBefore;
    const updated = withoutBlock
      .slice(0, targetIdx)
      .concat(moving, withoutBlock.slice(targetIdx));

    return {
      "layers.items": updated,
      "layers.selectedIndex": targetIdx,
      "project.statusMessage": "图层树已重排：" + fromIdx + " → " + targetIdx,
    };
  }

  if (mode === "moveUp") {
    if (sel <= 0 || sel >= rawItems.length) {
      return {};
    }
    const selEnd = blockEndOf(rawItems, sel);
    const selDepth = itemDepth(rawItems[sel]);
    const prevDepth = itemDepth(rawItems[sel - 1]);

    if (prevDepth < selDepth) {
      const moving = rawItems.slice(sel, selEnd).map(function (it) {
        return Object.assign({}, it, {
          depth: Math.max(0, itemDepth(it) - 1),
        });
      });
      const updated = rawItems
        .slice(0, sel - 1)
        .concat(moving, [rawItems[sel - 1]], rawItems.slice(selEnd));
      return {
        "layers.items": updated,
        "layers.selectedIndex": sel - 1,
        "project.statusMessage": "图层已上移",
      };
    }

    let prevStart = sel - 1;
    while (prevStart > 0 && itemDepth(rawItems[prevStart]) > selDepth) {
      prevStart--;
    }
    const moving = rawItems.slice(sel, selEnd);
    const prevBlock = rawItems.slice(prevStart, sel);
    const updated = rawItems
      .slice(0, prevStart)
      .concat(moving, prevBlock, rawItems.slice(selEnd));
    return {
      "layers.items": updated,
      "layers.selectedIndex": prevStart,
      "project.statusMessage": "图层已上移",
    };
  }

  if (mode === "moveDown") {
    if (sel < 0 || sel >= rawItems.length) {
      return {};
    }
    const selEnd = blockEndOf(rawItems, sel);
    const selDepth = itemDepth(rawItems[sel]);

    if (selEnd >= rawItems.length) {
      if (selDepth > 0) {
        const updated = rawItems.slice();
        for (let i = sel; i < selEnd; i++) {
          updated[i] = Object.assign({}, updated[i], {
            depth: Math.max(0, itemDepth(updated[i]) - 1),
          });
        }
        return {
          "layers.items": updated,
          "layers.selectedIndex": sel,
          "project.statusMessage": "图层已下移",
        };
      }
      return {
        "project.statusMessage": "当前图层已在最底层",
      };
    }

    const nextDepth = itemDepth(rawItems[selEnd]);
    if (nextDepth < selDepth) {
      const updated = rawItems.slice();
      for (let i = sel; i < selEnd; i++) {
        updated[i] = Object.assign({}, updated[i], {
          depth: Math.max(0, itemDepth(updated[i]) - 1),
        });
      }
      return {
        "layers.items": updated,
        "layers.selectedIndex": sel,
        "project.statusMessage": "图层已下移",
      };
    }

    const nextEnd = blockEndOf(rawItems, selEnd);
    const moving = rawItems.slice(sel, selEnd);
    const afterBlock = rawItems.slice(selEnd, nextEnd);
    const updated = rawItems
      .slice(0, sel)
      .concat(afterBlock, moving, rawItems.slice(nextEnd));
    return {
      "layers.items": updated,
      "layers.selectedIndex": sel + afterBlock.length,
      "project.statusMessage": "图层已下移",
    };
  }

  let groupIdx = -1;
  if (sel >= 0 && sel < rawItems.length && rawItems[sel] && rawItems[sel].isGroup) {
    groupIdx = sel;
  } else if (sel >= 0 && sel < rawItems.length && itemDepth(rawItems[sel]) > 0) {
    for (let i = sel - 1; i >= 0; i--) {
      if (rawItems[i] && rawItems[i].isGroup) {
        groupIdx = i;
        break;
      }
    }
  }
  if (groupIdx < 0) {
    groupIdx = rawItems.findIndex(function (it) {
      return Boolean(it && it.isGroup);
    });
  }
  if (groupIdx < 0) {
    return {
      "project.statusMessage": "当前没有可操作的图层组",
    };
  }

  const groupName = String(rawItems[groupIdx] && rawItems[groupIdx].name != null ? rawItems[groupIdx].name : "图层组");
  const endChildIdx = blockEndOf(rawItems, groupIdx);

  if (mode === "dissolve") {
    const updated = [];
    for (let i = 0; i < rawItems.length; i++) {
      if (i === groupIdx) continue;
      const item = Object.assign({}, rawItems[i]);
      if (i > groupIdx && i < endChildIdx) {
        item.depth = Math.max(0, Number(item.depth != null ? item.depth : 1) - 1);
      }
      updated.push(item);
    }
    const nextSel = Math.min(groupIdx, Math.max(0, updated.length - 1));
    return {
      "layers.items": updated,
      "layers.selectedIndex": nextSel,
      "project.statusMessage": "已解组并保留成员图层：" + groupName,
    };
  }

  if (mode === "deleteGroup") {
    const updated = rawItems.filter(function (_, i) {
      return i < groupIdx || i >= endChildIdx;
    });
    if (updated.length === 0) {
      updated.push({
        id: "lyr_default",
        name: "默认背景层",
        kind: "Raster",
        isGroup: false,
        depth: 0,
        collapsed: false,
        checked: true,
        visible: true,
        locked: false,
      });
    }
    const nextSel = Math.min(groupIdx, Math.max(0, updated.length - 1));
    return {
      "layers.items": updated,
      "layers.selectedIndex": nextSel,
      "project.statusMessage": "已删除图层组及成员：" + groupName,
    };
  }

  return {};
}
