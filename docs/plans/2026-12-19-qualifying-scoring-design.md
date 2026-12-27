# CSDC 分站排位赛人工打分系统设计文档

日期：2026-12-19  
状态：已确认（方案一：双入口分离 + 纯新增 3 张表 + 演示沙箱模式）  
适用分支：`dev`

---

## 1. 目标与边界

围绕「**人工执裁、系统仅负责汇总算均分、最终由裁判长/管理员人工确认发布**」原则，在现有静态前端 + Supabase（RLS & `SECURITY DEFINER` RPC）架构上增量建设分站排位赛打分能力：

- **首期范围**：分站排位赛（Run 1 / Run 2 或自定义 1–4 趟）多裁判独立人工打分 → 服务端自动汇总各趟算术平均分与提示预警 → 裁判长/管理员锁分复核（含同分人工裁定排序）→ 人工确认正式发布 → 公开排位榜（`schedule.html`）与个人中心战绩（`account.html`）展示。
- **不做内容**：
  - 不做任何自动打分或 AI 评分；
  - 不拆分、不修改现有任何线上数据表（不动 `profiles.role`、`events`、`registrations`、`drivers` 等）；
  - 首期不上 WebSocket / Realtime 直播推流与 OBS 叠层，但预留平滑升级空间。
- **后续扩展预留**：通过 `qualifying_entries.published_rank`、`qualified_for_tandem` 与 `qualifying_points` 字段，二期可直接基于排位结果生成双车追走（Tandem）对阵树及赛季总积分榜。

---

## 2. 数据库设计（纯新增 3 张表，零老表改动）

增量脚本位置：[sql/2026-12-19-qualifying-scoring.sql](../../sql/2026-12-19-qualifying-scoring.sql)（已被 `.github/workflows/static.yml` 构建产物排除，不会发布到 GitHub Pages）。

| 表名 | 粒度 / 唯一键 | 核心职责 |
|---|---|---|
| `public.qualifying_sessions` | `event_id` 主键（每分站 1 行） | 赛制配置（状态 `draft/open/locked/published`、趟数 `run_count`、模式 `breakdown/total_only`、分项权重 `criteria_schema`、盲打开关 `blind_judging`、车检要求 `require_vehicle_approved`、晋级名额 `cut_size`）、**本场授权裁判名单 `judge_user_ids uuid[]`**、`chief_judge_id`、`published_version`。 |
| `public.qualifying_entries` | `(event_id, user_id)` 唯一 | 排位正式发车名单（`run_order`、`entry_status`、`driver_number_snapshot`、`car_model_snapshot`、`manual_tiebreak_order`）及**发布成绩快照**（`published_rank`、`published_best_score`、`published_second_score`、`published_run_summaries`、`qualified_for_tandem`、`qualifying_points`）。 |
| `public.qualifying_judge_scores` | `(entry_id, run_number, judge_user_id)` 唯一 | 裁判原始人工打分真相源：`criteria_scores`（JSONB）、服务端校验计算的 `total_score`（0–100）、零分标记 `run_flag`（`normal/zero_spin/zero_offtrack/zero_incomplete/dns`）、简评 `comment`、修改计数 `revision`。 |

---

## 3. 人工打分规则与四阶段状态机

### 3.1 评分与 0 分标记
- **分项打分（默认）**：`走线 Line (0–35)` + `角度 Angle (0–35)` + `风格 Style (0–30)` = `100`；也支持分站切换为 `直接总分 (0–100)` 模式。
- **服务端权威校验**：前端只做实时加总预览；提交 RPC 在数据库内按 `criteria_schema` 校验分项范围并重新求和。
- **特殊状态强制 0 分**：选择 `zero_spin`（失控）、`zero_offtrack`（出界）、`zero_incomplete`（未完赛）、`dns`（未发车）时，强制记 `0` 分并保留原因标签。

### 3.2 盲打与汇总提示
- **服务端盲打过滤（默认开启）**：裁判 A 提交某车手某一趟打分之前，数据库 RPC 不返回其他裁判对该趟的评分；提交后方可看到同趟其他裁判得分与实时均分。管理员总控台随时可查看全局进度。
- **算术平均汇总**：单趟得分取本分站所有授权裁判有效打分的算术平均值（保留 2 位小数）。
- **人工核对辅助提示**：
  - **漏打拦截**：有效参赛车手任意趟次缺少任一授权裁判打分时，禁止正式发布；
  - **分歧提示**：同趟裁判最高分与最低分差值 `>= 10` 分，或同时存在 `0` 分与正常分时标黄提示，提醒裁判长人工复核；
  - **同分提示与人工裁定**：默认按 `最高趟均分 desc → 次高趟均分 desc → 人工顺序/发车顺位` 排序；若存在完全同分，后台标出「同分待裁」并提供上移/下移按钮由裁判长人工确认先后。

### 3.3 状态流转
```text
draft（筹备配名单） ──▶ open（开放裁判打分） ──▶ locked（锁分人工核验） ──▶ published（正式公开）
                             ▲                         │                         │
                             └───── 解锁继续修改 ──────┘   （申诉复核：填原因解锁并留审计日志）
```

---

## 4. 双入口界面与安全边界

### 4.1 界面模块
- **裁判工作台（`judge.html` + `js/qualifying-judge.js`）**：独立轻量打分页，适配桌面与平板/手机现场录入；仅被指派到分站的裁判可见，并在 `account.html` 个人中心自动显示入口。
- **管理员总控（`admin.html`「赛事管理 → 排位赛打分管理」+ `js/qualifying-admin.js`）**：分三步完成「赛前配置与裁判指派 → 汇总核对表 → 人工确认与正式发布 / 导出 CSV」。
- **公开榜与个人战绩**：`schedule.html` 对应分站排位 tab 自动展示已发布成绩表；`account.html` 报名记录旁自动补充个人已发布排位名次与简评。
- **共享核心与双模式适配器（`js/qualifying-core.js`）**：纯函数校验/汇总/盲打过滤/CSV 防注入导出，并封装真实 Supabase RPC 与免数据库沙箱演示模式（仅在显式携带 `?demo=1` 时启用，使用 `localStorage` 持久化模拟数据，绝不请求或写入生产库）。

### 4.2 安全边界
- 3 张新表全部启用 RLS 且**不开放任何直接读写策略**，所有访问强制通过 `SECURITY DEFINER` RPC（`SET search_path = public, pg_temp`）。
- 显式 `REVOKE ALL ... FROM PUBLIC` 后按角色授予 `EXECUTE`。
- 禁止自评：裁判提交 RPC 校验 `entry.user_id <> auth.uid()`，防止参赛裁判给自己打分。
- 管理员 RPC 首行校验 `public.is_csdc_admin()`，发布带 `p_expected_version` 乐观并发保护。
- 关键操作（配置、锁分、解锁重评、发布）写入现有 `public.admin_logs`（通过兼容捕获封装，确保字段差异不阻断业务）。
- CSV 导出对以 `=`、`+`、`-`、`@` 开头的单元格做前置转义，防止表格公式注入。

---

## 5. 验证策略

1. **核心算法单元测试**（Node.js 校验 `js/qualifying-core.js`）：覆盖分项校验、0 分强制归零、总分模式、多裁判均分/漏打/分歧预警、盲打过滤、同分人工调序、完整沙箱发布生命周期与 CSV 防注入。
2. **浏览器端到端验证**：覆盖 `judge.html?demo=1`、`admin.html?demo=1&tab=qualifying`、`schedule.html?demo=1` 的桌面与移动端布局（零控制台错误、零横向溢出），以及无 `?demo=1` 时的正常权限门禁回归。
3. **部署安全校验**：确认 GitHub Pages 部署产物正常提供前端页面，且 `sql/2026-12-19-qualifying-scoring.sql` 返回 `404` 未暴露。
