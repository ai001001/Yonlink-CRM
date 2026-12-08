# 查找字段的相关列表（#87）— 三轮测试记录

日期：2026-12-08　环境：同 [leads.md](leads.md)　参考：Zoho CRM Related Lists（查找字段的相关列表）　依赖：[查找字段](lookup-fields.md)

无数据库迁移。

## 功能
- **位置**：
  - 线索、客户、联系人、商机的详情抽屉中，在自定义字段之后显示“关联了这条记录的”。
  - 整页详情在左侧概览卡片之下显示同样的内容。
  - 没有任何关联时不显示。
- **内容**：
  - 按查找字段分组，每组显示“对象 · 字段名（N 条）”与记录名称链接，最新的在前。
  - 每组最多 20 条，超出时提示“另有 N 条”。
- **接口** `GET /api/lookup/related?entity=&id=`：
  - 被关联的记录本身须对当前用户可见，否则 404（其他组织同样 404）。
  - 只统计、列出当前用户可见的记录（共享规则、单条共享、区域只读范围计入；联系人随客户）。
  - 查找字段对当前用户隐藏时不返回该组；停用的查找字段不返回。
- **不做**：
  - 在相关列表中新建或解除关联。
  - 分页查看全部关联记录。
  - 为查找值建立数据库索引（按组织范围查询，数据量大时再评估）。

## 第一轮：功能测试
命令：`npx vitest run tests/lookup-related/lookup-related.r1-functional.test.ts`
结果：**1/1 通过**。原始输出：[results/lookup-related-r1-functional.txt](results/lookup-related-r1-functional.txt)

覆盖：
- **分组与计数**：
  - 没有关联时为空。
  - 线索、联系人、商机三组按对象顺序返回，计数正确（商机 22 条，返回 20 条，最新在前）。
- **可见范围**：
  - 销售看不到目标客户时 404。
  - 在自己的客户上只看到自己能看到的那条商机（管理员的商机不计入）。
- **字段状态**：查找字段对销售隐藏时该组消失；停用的字段不再显示。
- **删除**：关联的商机删除后计数减少。
- **其他**：其他组织 404；ID 格式错误 400。

## 第二轮：集成测试
命令：`npx vitest run tests/lookup-related tests/lookup-fields tests/custom-fields tests/field-permissions tests/record-shares tests/record-page tests/leads tests/accounts tests/contacts tests/deals tests/demo tests/i18n`
结果：**28 个文件 254/254 通过**。原始输出：[results/lookup-related-r2-integration.txt](results/lookup-related-r2-integration.txt)

覆盖：
- **单条共享**：单条共享后，关联记录出现在销售的相关列表中；取消共享后消失。
- **同对象关联**：商机的查找字段关联另一个商机。
- **演示数据**：联系人的相关列表列出把其作为“【演示】技术对接人”的商机，条数与数据一致。

## 第三轮：回归测试
命令：`bash scripts/regression.sh lookup-related`（lint、typecheck、全部单元/集成测试、Pages 构建、生产构建、全部端到端测试）
结果：**第 1 次通过**：lint、typecheck 通过；204 个测试文件 1458/1458；两种构建成功；端到端 173/173（含本功能新增的 1 个用例）。原始输出：[results/lookup-related-r3-regression.txt](results/lookup-related-r3-regression.txt)

端到端新增 `e2e/lookup-related.spec.ts`：
- 新建商机查找字段（关联客户），一个商机关联目标客户。
- 客户详情抽屉显示“商机 · 字段名（1 条）”与链接到该商机的名称。
- 客户整页详情同样显示。
- 结束时删除字段。

### 失败与修复
三轮与端到端首次运行均通过，没有需要修复的问题。

## 线上检查（2026-12-08）
部署 `902cc97`：Pages 流水线成功。以演示账号林管理一键登录做只读检查，结束后退出（退出接口 204，之后会话 401）：
- **联系人“【演示】Mehmet Yilmaz”的详情**：
  - 显示“关联了这条记录的 · 商机 · 【演示】技术对接人（2 条）”。
  - 列出“…核心部件季度补货”“…中间体 CHRA年度框架采购”两个商机，链接指向对应商机。
- **接口**：返回内容与页面一致。
- 只读检查，没有修改数据。
