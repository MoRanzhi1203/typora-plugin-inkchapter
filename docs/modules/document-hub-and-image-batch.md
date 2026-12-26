# Document Hub & Image Batch（状态方块 / 一体化可展开工具栏 / 图片批量 / 导航器规则）

## 当前操作边界

![编辑区右上角的三个入口](../illustrations/hub.svg)

- 图片管理 → 本地图库 → 新图片保存位置：原相对目录、文档独立图库、指定项目、全局长期归档或保留原路径。在作用域面板查看当前有效路径。切换不会搬迁旧资产。
- 双链补齐确认后执行缺失端传输，同一地址合并，切换文档时停止后续任务。只知道本地存在不足以说明已上传。远程测试状态以统一台账为准。
- 命令「墨章：导出可移植图片副本」适用于已保存的文档或项目图库。在所选父目录创建独占的 `文档名-Package`，复制引用的本地图片并核对内容摘要，改写副本的引用。远程链接原样保留，不能据此断言离线可用。已有目录、未保存修改、范围外本地图片和扫描不完整均须先处理。失败时可能保留部分复制的图片，重试请选择新位置。

> 完整包共用“检测 / 图片 / 对象”工作台。图片按可见勾选处理资源，对象按既有编号和引用索引定位、修复；关闭或切稿后释放列表。组合包按已安装模块提供检查视图和命令，不装配三页工作台。
> 相关源码：`src/document-utilities/document-status-indicator.ts`、`document-hub-model.ts`、
> `document-hub-controller.ts`、`document-utility-overlay-host.ts`；
> `src/image-management/document-image-batch.ts`、`document-image-batch-service.ts`；
> 设置页 `src/settings/image-management-setting-tab.ts` 及三级作用域服务。

## §1 视觉根因（白色外壳）与最终外壳处理

右侧“白色圆角按钮/浮窗”并不是方块自身的样式，而是**祖先节点**：

```scss
/* src/style.scss（历史规则） */
.inkchapter-doc-toolbar {
  background: var(--ink-ui-utility-surface, #fff);
  border: 1px solid var(--ink-ui-utility-border, #ddd);
  border-radius: var(--ink-ui-utility-radius-toolbar, 6px);
  box-shadow: var(--ink-ui-shadow-float, 0 2px 10px rgba(0, 0, 0, .12));
  padding: 1px 4px;
}
```

V5.1/V5.2 的状态方块与标签栏都挂在这个容器内，所以只改内部方块会留下“白壳”。
当前处理：

- `.inkchapter-doc-toolbar` 只中和视觉外壳（`background: transparent`、`border-color: transparent`、
  `box-shadow: none`），**保留**历史 geometry 需要的 32px/4px 尺寸契约；
- 承载节点 `.inkchapter-doc-status-host` 显式 `32px × 32px`，避免 toolbar 宽度归零导致
  “不可渲染”判定；
- 组件根 `.inkchapter-doc-toolbar-ui` 以 host 的 rect 锚定 `top`，整个组件使用固定的
  `right: 12px` inset（不再由方块单独决定右端位置）；
- 旧 `.inkchapter-doc-toolbar` 仅作为 32×32 锚点容器，不再承担任何宽度/背景职责。

## §2 收起态：一个纯色方块

- 15px 纯色方块（圆角 3px），32px 透明热区：`background: transparent`、`border: 0`、`box-shadow: none`。
- 颜色以 document-status-indicator 为准：完成且无错误、警告为绿色，存在错误或警告为红色，未完成、关闭或无稿为中性灰。
- 锁定时仅在方块外显示 1.5px 中性细线框（22×22 框、`currentColor`），不改变三色；
  `focus-visible` 用虚线轮廓，与锁定实线框区分。
- 收起态 layout 宽 40px、高 36px（`root` 为 `pointer-events: none`），仅状态按钮的 32×32
  热区可命中；布局在 `pointer-events` 上不覆盖编辑区，点击热区外 20px 即命中编辑器。
- **收起/展开方块位置稳定**：header 的 grid 列由 `tabs { grid-column: 1 }` 与
  `status { grid-column: 2 }` 显式固定；tabs 隐藏时状态按钮仍留在 38px 状态列，不会自动
  落入第一列造成方块漂移。

## §3 展开态：单一等宽布局权威 + Fluent Compact 视觉

```text
.inkchapter-doc-toolbar-ui                 (fixed，right:12px / top 锚定；不承载宽度)
└─ .inkchapter-doc-expand__layout          (唯一宽度权威：收起 40px / 展开 min(360px, 可用))
   ├─ .inkchapter-doc-expand__row          (header，height 36px；grid = 1fr + 38px 状态列)
   │   ├─ .inkchapter-doc-expand__tabs     (3 等分 Segmented 标签，grid-column:1)
   │   └─ button.inkchapter-doc-status     (32px 热区、15px 方块，grid-column:2)
   └─ .inkchapter-doc-expand__panel        (content，width:100%；唯一内容区)
```

- **P0 几何契约**：header 与 content 是同一 layout 的两个 `width:100%`、`box-sizing:border-box`
  子项；`abs(left 差) / abs(right 差) / abs(width 差)` 均 ≤ 1 CSS px。状态列（38px，含
  32px 热区与方块右侧留白）计入 header 总宽度。
- 展开宽度由 JS 写入 `--inkchapter-toolbar-available`，CSS `width: min(360px, var(...))`
  只收缩不移动右锚点；窗口 resize 时重算。
- 单击色块：`data-expanded=true` 立即切换布局宽度（无宽度动画），tabs 以 `clip-path`
  从右向左揭示（180ms）、panel 淡入（120ms）；右端方块不动。
- 再次点击当前标签不再制造空白内容区；点其他标签只替换同一 `content` 内的内容。
- 再次单击色块 / Esc / 外部点击 / 切换文档：整体收起；tabs/panel `hidden`，layout 缩回
  40px，不拦截指针；不重建 DOM。
- 双击色块：只切换真实锁定（260ms 手势仲裁）。
- 视觉 tokens（局部 `.inkchapter-doc-toolbar-ui`，浅色）：`--ink-doc-surface #fafaf9`、
  `--ink-doc-hairline #e7e9ec`、`--ink-doc-text #293241`、`--ink-doc-secondary #737d89`、
  `--ink-doc-selection #e9eef4`、`--ink-doc-radius 6px`；深色覆盖为 `#252526 / #3a3a3a /
  #e6e6e6 / #a0a0a0 / #333333`。
- 面板为单一浅色面：`background: var(--ink-doc-surface)`、1px hairline、6px 圆角、无阴影；
  header 36px，三标签 12.5px，选中为低饱和 `--ink-doc-selection` 背景 + 主文字色（Fluent
  Segmented 感），未选中为 secondary 色。

### §3.1 检测与定位

状态方块和检测页共用当前文档已准入的结果。计数按事件，一个事件有多个目标时可以展开为多行。未验证的提示不显示通过。YELLOW 是兼容的警告级别码，显示与错误相同的红色；CHECKING 保留“检测中”提示。无问题时只显示摘要和必要操作。点击记录定位；有可执行计划才显示修复或处理入口。关闭时不刷新列表。

## §4 图片、对象与编辑锁

- [图片管理](../features/image-management.md)：摘要、筛选和列表使用同一份源码租约。无图时可接收资源包；传输服务只处理适用的本地和远程目标。已确认缺失的本地文件不计入可上传数量。异步核验必须仍属于当前面板和版本。
- [文档对象](../features/document-objects.md)：复用对象管理表单、标题事实、定位和事务，按文档实例查找题名、编号与引用。对象页不管理资源文件。
- 标题栏的锁与双击方块共用编辑保护；外框指示是否锁定。设置按钮打开已有墨章设置。

## §5 生命周期与隔离

- 文档切换（host `reconcileActiveDocument` 的 full 分支）调用 `close()`，清空上一文档详情。
- 图片摘要/工具栏渲染失败只影响自身（fail-open），不中断诊断、几何或导航器。
- 导航器规则保持：只有真实纵向滚动范围才显示；短文档隐藏；长短切换与窗口尺寸变化后重算。
- UI 节点仅在 overlay 宿主内，绝不进入 `#write` 或 Markdown 序列化内容。
- 单实例：一个 `.inkchapter-doc-toolbar-ui` / `.inkchapter-doc-expand__layout` / panel；
  标签切换只替换 content 子节点。

## §6 测试

- document-hub-controller、document-hub-status-authority-v1、document-status-indicator、document-hub-model 分别覆盖交互、准入、颜色与动作条件。
- document-image-list 和 document-image-batch-service 覆盖选择范围、异步操作与传输预检。

## §7 历史 GUI 验收（V5.2，入口与颜色以当前说明为准）

- 已完成（2026-11-10，125% DPI，1536×782 视口）：
  - 论文 `01-中文学术论文模板.md`：1 项警告 → `data-status=YELLOW`，方块 `rgb(212,154,38)`
    （`#d49a26`），summary `1 项警告`；
  - `Document-Diagnostics-Code-Integrity-Test.md`：11 项警告 → YELLOW / 11 项；
  - `Figure-Standalone-Block-Invariant-Test.md`：7 项错误 → RED `rgb(210,77,87)`；
  - 展开 header/content `1164.8–1523.2`，宽 `358.4`，差值 `0/0/0`；header 36px、panel padding 12px；
  - 锁定标签：锁图标 + `编辑中` + 右侧按钮，切换标签后颜色不变；
  - 展开/收起方块位置稳定；无 360px 透明覆盖层。
- 待人工（NEEDS_MANUAL）：
  - `Phase7-Formula-Runtime-Test.md` 的 GRAY/`未检查` 文案（代码 + 单测固化；GUI 快速打开未切换成功）；
  - 有图文档的 `可上传/可下载/缺失/可复用` 事实行（单测覆盖；GUI 有图文档未重测）；
  - 深色主题与 100%/150% DPI 下的新色值截图；
  - 窗口拖拽/侧栏拖拽、锁定状态真实键入阻断、图片网络传输。
