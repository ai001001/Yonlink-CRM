# 定时报表（#104）— 三轮测试记录

日期：2026-12-17　环境：同 [leads.md](leads.md)　参考：Zoho CRM Schedule Reports　依赖：[自定义报表](custom-reports.md)、[通知](notifications.md)、[定时工作流](scheduled-workflows.md)

数据库迁移：
- `20270114090000_report_schedules`：
  - 新增 `ReportFrequency` 枚举和通知类型 `REPORT_READY`。
  - 新增 `report_schedules`、`report_schedule_recipients`、`report_snapshots` 三张表；通知表新增 `report_snapshot_id`。
  - 删除报表时，定时任务、快照与通知一并删除；删除定时任务时快照保留，`schedule_id` 置空。
- `20270114090100_report_schedules_check`：
  - CHECK 约束：整点 0–23；每周任务需要星期、每月任务需要 1–28 号、每日任务两者都不能有；时区不能为空。
  - 通知的“恰好一个关联对象”规则加入定时报表结果。

## 功能
- **定时发送**：自定义报表页新增“定时发送”。
  - 可按每天、每周（星期几）或每月（1–28 号）在指定时区的整点运行；每个报表最多 5 个任务，每个任务 1–20 位收件人。
  - 列表显示时间、收件人和下次运行时间；可以修改、删除和“立即发送”。
- **谁能设置**：报表创建人；共享报表也可以由有 `view.share` 的人设置。
  - 未共享的报表只能发给创建人自己，因为别人看不到。
  - 收件人必须是本组织启用的用户；已有的停用收件人可以保留，运行时跳过。
  - 能看到报表的人都能查看定时任务。
- **运行**：由服务器定时任务 `workflow-sweep`（每 15 分钟，systemd 不用改）执行。
  - 到期任务加行锁（`SKIP LOCKED`），多个进程同时运行只执行一次。
  - 以每位收件人的身份运行报表，结果按其可见范围；快照保存运行时的报表定义和最多 100 行明细，并发送站内通知。
  - 以下收件人跳过，其他人照常：已停用、报表已取消共享、报表用到了其被字段权限隐藏的字段。
  - 错过多次只补跑一次。
  - 每人每个任务保留最近 10 份快照，旧快照的通知一并删除。
- **立即发送**：立即运行一次，不改变下次运行时间，写审计（`report.schedule.run`）。
- **查看结果**：点击通知打开 `/report-snapshot?id=`；不带 id 时列出最近收到的结果。只有收件人本人能看。
- **审计**：新建、修改、删除写 `report.schedule.*` 审计。
- **接口**：
  - `GET/POST /api/report-schedules`。
  - `PUT/DELETE /api/report-schedules/:id`。
  - `POST /api/report-schedules/:id/run`。
  - `GET /api/report-snapshots`、`GET /api/report-snapshots/:id`。
- **演示数据**：每周一 08:00（上海）把共享报表“【演示】各阶段商机金额（美元）”发给郑经理和王芳，各按自己的可见范围。
- **不做**：
  - 邮件发送和附件：邮件集成暂缓。
  - 分钟级的时间。
  - 仪表盘的定时发送。
  - 导航菜单中的结果入口：从通知或地址进入。

## 第一轮：功能测试
命令：`npx vitest run tests/report-schedules/report-schedules.r1-functional.test.ts`
结果：**3/3 通过**。原始输出：[results/report-schedules-r1-functional.txt](results/report-schedules-r1-functional.txt)。加入“立即发送”和跳过逻辑后重新运行并保存。

覆盖：
- **下次运行时间**：
  - 每天、每周（当天已过与未到）、每月（当月与下月）。
  - 纽约夏令时开始前后的整点换算。
- **增删改、校验与权限**：
  - 新建与修改（改为每天、停用）；删除；都有审计。
  - 未共享报表发给别人返回 `not_shared`。
  - 别人的私有报表返回 404；没有 `view.share` 的销售不能设置共享报表（403），`canEdit` 为 false。
  - 以下都返回 400：空收件人、重复收件人、整点 24、每周缺星期、29 号、每天带星期、无效时区、多余字段。
  - 其他组织的用户返回 `invalid_user`；第 6 个任务返回上限错误。
- **运行与查看**：
  - 未到期不运行；到期后为两人生成快照，下次运行推进一周；同一时刻再跑不重复。
  - 销售的快照只统计自己的 1 个商机，经理的是 2 个；快照只有本人能看；通知指向快照。
  - 立即发送生成 2 份，下次运行时间不变；销售不能立即发送；有审计。
  - 停用收件人被跳过；多次运行后每人只保留 10 份快照和 10 条通知。

## 第二轮：集成测试
命令：`npx vitest run tests/report-schedules/report-schedules.r2-integration.test.ts tests/custom-reports tests/notifications tests/scheduled-workflows tests/field-permissions tests/dashboards tests/audit tests/i18n tests/demo`
结果：**17 个文件 123/123 通过**。原始输出：[results/report-schedules-r2-integration.txt](results/report-schedules-r2-integration.txt)

覆盖：
- **字段权限**：报表列包含对销售隐藏的邮箱时，只跳过销售，经理照常收到（含邮箱），没有失败。
- **取消共享、删除与并发**：
  - 两个运行同时进行，总共只生成 2 份快照。
  - 报表取消共享后只发给创建人，另一人跳过。
  - 删除定时任务后快照保留且 `schedule_id` 为空。
  - 删除报表后快照与通知一并删除。
- **演示数据**：1 个任务，对应带【演示】的共享报表；收件人为郑经理和王芳，下次运行时间在未来；重建后仍是 1 个。

## 第三轮：回归测试
命令：`bash scripts/regression.sh report-schedules`（lint、typecheck、全部单元/集成测试、Pages 构建、生产构建、全部端到端测试）
结果：**第 2 次通过**（第 1 次失败见下方“失败与修复”）：lint、typecheck 通过；238 个测试文件 1567/1567；两种构建成功；端到端 193/193（含本功能新增的 1 个用例）。原始输出：[results/report-schedules-r3-regression.txt](results/report-schedules-r3-regression.txt)

端到端新增 `e2e/report-schedules.spec.ts`：
- 郑经理打开演示共享报表的“定时发送”，看到“每周一 08:00”。
- 新建每天 09:00 的任务，点“立即发送”，提示“已发送 1 份”。
- 在“收到的定时报表”中打开结果，看到生成时间和报表结果。
- 结束时删除新建的任务。

### 失败与修复
- **第三轮第 1 次失败**（原始输出：[results/report-schedules-r3-regression-run1.txt](results/report-schedules-r3-regression-run1.txt)）：lint、typecheck、两种构建都通过；单元/集成 1566/1567；端到端 192/193。两个失败都不涉及本功能改动的代码：
  1. **审批并发**：`multi-level-approval` 的同级两人并发批准用例中，一人返回 403（应为 409）。单独重跑 5 次，4 次通过、1 次失败，是报价单审批模块原有的竞态，已另开待办排查。
  2. **客户流程超时**：`accounts.spec` 总耗时超过默认 30 秒上限，失败截图里流程正常推进。当时机器负载约 7（2 核），单独运行也要 33.9 秒。经负责人同意（2026-12-18），把该用例的上限放宽到 60 秒，放宽后单独运行 50.8 秒通过。
- **功能问题（第二轮发现）**：报表用到某位收件人被隐藏的字段时，报表模块会返回 403，起初会让整个定时任务失败、所有收件人都收不到。已改为只跳过该收件人。
- **新增功能**：端到端无法直接触发服务器定时任务，因此增加了“立即发送”。它本身也是常用功能，有对应测试。
- **写法问题**：
  - 新建任务时，起初在嵌套写入中同时指定组织，被 Prisma 拒绝；改为分开写入收件人。
  - 第二轮起初对报表用了 `PATCH`，实际接口是 `PUT`；起初用了报表不支持的商机描述列，改为线索邮箱。
  - 第二轮命令起初写了不存在的 `tests/workflow-schedule`，改为 `tests/scheduled-workflows` 后重新运行。
  - 界面上“时间（时区）”的括号起初写在代码里，已改为翻译键。

## 线上检查（2026-12-18）
部署 `8d7d395`：服务器迁移状态为最新，Pages 流水线成功；重建演示数据后有 1 个定时报表。

只读检查，没有修改任何数据。
- **演示销售王芳**（演示登录接口登录，检查后退出：退出返回 204，之后再请求返回 401）：
  - 演示报表的定时任务为每周一 08:00（Asia/Shanghai），收件人郑经理、王芳，下次运行 2026-12-21T00:00Z。
  - 王芳的 `canEdit` 为 false，“立即发送”返回 403。
  - 尚未收到结果（0 份），因为还没到运行时间。
- **服务器定时任务**：15:30 的 `yonlink-workflow` 运行日志新增一行“定时报表完成：任务 0 个，生成快照 0 份，跳过 0 位收件人，出错 0 个”。说明新步骤已在线上运行；当前没有到期的任务。
