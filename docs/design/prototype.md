# UI 原型与组件

> 状态：原型 v0（2026-12-11）。页面清单与代码一一对应；改设计先改本表，再改 `src/ui/screens/`。

## 1. 源文件

| 项 | 值 |
|---|---|
| 文件 | `%USERPROFILE%\designs\out\fps-training-prototype.figcraft` |
| 编辑 | FigCraft（GUI 打开，存回原处） |
| 结构 | 7 个 1440×900 帧，单列纵向排列（x=0，间距 1000） |
| 版式 | 灰阶：主色 `#111`、面板 `#F7F7F7`、发丝线 `#E5E5E5`、底色 `#F5F5F5` |
| 仓库副本 | `designs/`（当前为空；同步策略见 §6） |

FigCraft MCP 的写根固定为 `%USERPROFILE%\designs\out`，无法直接写仓库内路径；因此以该文件为设计源，仓库只保留导出副本。

## 2. 页面与代码映射

| 序 | 帧 | 路由 | 代码 | 核心内容 |
|---|---|---|---|---|
| 01 | Home | `#/home` | `ui/screens/home.ts` | 主 CTA、上次参数摘要、最近 3 局、目标示意 |
| 02 | Setup | `#/setup` | `ui/screens/setup.ts` | 时长/半径/区域/延迟、难度预设、暗色预览、开始 |
| 03 | Playing | `#/playing` | `ui/screens/playing.ts` | 准星、目标、命中/点击/倒计时/实时准确率、Esc 提示 |
| 04 | Paused | `#/paused` | `ui/screens/paused.ts` | 冻结画面 + 遮罩 + 继续/重开/调参/退出 |
| 05 | Result | `#/result` | `ui/screens/result.ts` | 大号准确率、6 项指标、命中分布、对比上局、三出口 |
| 06 | Stats | `#/stats` | `ui/screens/stats.ts` | 准确率实线 + 反应虚线、筛选、历史表 |
| 07 | Settings | `#/settings` | `ui/screens/settings.ts` | 输入/准星/音效/数据/关于 五张卡 |
| 08 | Calibration | `#/calibration` | `ui/screens/calibration.ts` | 已实装，设计稿待补；指针锁定 + 三次划动 |

## 3. 组件清单

| 组件 | 出现页面 | 代码形态 | 说明 |
|---|---|---|---|
| Header（品牌 + 导航） | 全部外壳页 | `index.html` `.app-nav` | 仅 `home/setup/stats/settings` 显示 |
| 主按钮 / 次按钮 | Home/Setup/Paused/Result | `.btn`、`.btn--primary` | 每屏最多一个主按钮 |
| 参数滑杆 | Setup/Settings | `input[type=range]` | 数值显示在轨道右侧 |
| 分段芯片 | Setup（时长/难度） | `data-action="duration-*"` / `preset-*` | 单选，激活态反色 |
| 开关 | Settings（Y 轴/静音） | `input[type=checkbox].toggle` | 与 `data-setting` 绑定 |
| 数据表 | Home/Stats | `table` | 首行表头，数值右对齐 |
| 趋势与汇总 | Stats | 内联 SVG + 聚合摘要（真实历史局） | 准确率/平均反应双序列，缺失值留空，7/30 天筛选 |
| 准星 | Playing | `render/crosshair.ts` | 参数化线条/描边；移动与点击扩散仅影响内线 |
| 命中反馈 | Playing | `render/fx.ts` | ring + × marker；reduced-motion 退化 |
| 文件导入 | Settings | `input[type=file]` + 隐藏 input | 命中音导入；格式/大小错误走页内提示 |
| 音频状态提示 | Playing/Settings | `data-hud=audio` + `aria-live` | 未解锁、静音或不支持时说明原因；解锁后更新 |
| 校准区 | Calibration | `[data-hook=cal-pad]` + `data-action=cal-*` | 锁定、划动、空格结束、重测/保存 |
| 目标球 | Playing | `render/canvas.ts` | 圆 + 半径由 `TargetSpec` 决定 |
| 暂停遮罩 | Paused | 居中卡片 | 带「本局作废」说明 |
| 提示条 | 全局底部 | `.note` | 弱化文字，说明键位与约束 |

## 4. 交互与状态约定

- 点击意图统一走 `data-action`；表单值统一走 `data-setting`（全局设置）或 `data-training`（本局参数）。
- `Esc` 只在 `playing ↔ paused` 之间切换，不直接返回首页；退出需显式选择（本局作废）。
- 每屏单一根节点，带 `data-screen="<route>"`，用于冒烟测试与样式隔离。
- 空数据：无历史局时统计表显示空态；所选时间范围无记录时可切回「全部」。旧局到期漏球未知时准确率显示 `—`；可计算的 0% 仍显示 `0%`。
- Stats「清空历史」须确认，只删除历史局和对应行为日志；Settings「清空全部数据」须确认，删除本应用元数据、素材和日志并重载，不触碰同源其它应用的键。

## 5. 与需求的对应关系

- 准确率口径、暂停语义、计时起点见 [`../requirements/index.md`](../requirements/index.md) §4。
- 准星参数、动效、命中反馈的视觉规则见 [`../architecture/runtime-model.md`](../architecture/runtime-model.md) §1/§3/§7。

## 6. 设计变更流程

1. 在 FigCraft 修改并保存；
2. 更新本文件的页面/组件表；
3. 同步 `src/ui/screens/` 与必要的测试；
4. 需要入库时导出 PNG/SVG 到 `designs/`，并在提交信息注明原型版本。

未完成的界面（设计待补）：校准页视觉稿、准星编辑器、统计筛选细节、结算多模式变体。
