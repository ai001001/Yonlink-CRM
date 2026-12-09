# 记录锁定规则（#90）— 三轮测试记录

日期：2026-12-09　环境：同 [leads.md](leads.md)　参考：Zoho CRM Record Locking　依赖：[布局规则](layout-rules.md)（条件与字段目录）

数据库迁移 `20270103090000_record_locks`：
- 新增 `record_lock_rules` 表。
- 名称在组织内唯一，不区分大小写。
- CHECK 约束：只用于线索、客户、商机；名称不能为空；条件 1–5 个；豁免角色中不能有系统管理员。

## 功能
- **规则**（菜单“设置 › 记录锁定”，需要 `validation.manage` 权限，即管理员或经理）：
  - 按对象（线索、客户、商机）维护，条件与布局规则相同：1–5 个条件，全部满足才算命中；可用自定义下拉、勾选等字段。
  - 可选豁免角色（销售经理、销售代表、只读用户）；系统管理员总是可以修改，不需要选择。
  - 规则可以启用、停用、修改、删除，均写审计。每个组织最多 20 条。
- **锁定效果**：记录命中任一启用规则后，除系统管理员和豁免角色外：
  - 不能修改，包括行内编辑、批量修改、看板拖动、流程蓝图转换；
  - 不能删除，包括批量删除；
  - 线索不能转化；
  - 不能参与查重合并，无论作为主记录还是重复记录；
  - 商机的产品明细不能增删改。
  - 不受影响的操作：备注、跟进、附件、关注、共享。
- **判断依据**：
  - 按修改前的记录判断，所以锁定后不能通过修改条件字段（例如把阶段改回）来解锁。
  - 条件引用的自定义字段停用或删除后，该条件不成立，记录不再锁定。
  - 工作流、导入等系统改动不检查。
- **错误**：返回 HTTP 423，错误码 `RECORD_LOCKED`，`details.rule` 为规则名称。批量操作中锁定的记录逐条失败，其余照常成功。
- **界面**：
  - 线索、客户、商机的详情抽屉与整页详情显示“已锁定：规则名”标签；悬停说明当前用户能否修改。
  - 不能修改时隐藏“编辑”、宏、销售节奏等入口，整页详情的行内编辑也禁用。
- **接口**：
  - `GET/POST /api/record-locks`、`PATCH/DELETE /api/record-locks/:id`：维护规则。
  - `GET /api/record-locks/status?entity=&recordId=`：返回 `{ locked, rule, canEdit }`；记录须可见，否则 404。
- **演示数据**：“【演示】赢单商机锁定”，条件为阶段等于赢单，豁免销售经理。
- **不做**：
  - 联系人锁定（联系人随客户）。
  - 只锁定部分字段。
  - 锁定后限制备注、附件等关联操作。

## 第一轮：功能测试
命令：`npx vitest run tests/record-locks/record-locks.r1-functional.test.ts`
结果：**2/2 通过**。原始输出：[results/record-locks-r1-functional.txt](results/record-locks-r1-functional.txt)

覆盖：
- **规则维护**：
  - 校验：未知字段、值不合法、文本字段不能用“等于”、空条件、联系人、豁免管理员、重复角色、多余字段。
  - 权限：销售不能维护也不能查看，经理可以。
  - 名称不区分大小写唯一。
  - 对象不可修改；修改、删除写审计（创建两次、修改一次、删除一次）。
  - 其他组织看不到、改不了、删不了。
  - 上限 20 条。
- **锁定与豁免**：
  - 赢单商机：负责人和经理都不能修改（错误给出规则名称），不能改阶段解锁，不能加产品明细；经理不能删除。
  - 进行中的商机不受影响；锁定的商机仍可添加备注。
  - 锁定状态接口：对销售为 `canEdit: false`，对管理员为 `true`；未锁定的商机为 `false/null/true`；其他组织 404。
  - 管理员可以修改。
  - 豁免经理后，经理可以修改，销售仍不行。
  - 停用规则后解锁，重新启用后再次锁定；删除规则后可以删除商机。

## 第二轮：集成测试
命令：`npx vitest run tests/record-locks tests/layout-rules tests/leads tests/accounts tests/deals tests/bulk tests/duplicates tests/blueprints tests/record-page tests/audit tests/demo tests/i18n tests/workflows tests/purchase-orders tests/quotes tests/mentions-follows tests/field-dependencies`
结果：**38 个文件 387/387 通过**。原始输出：[results/record-locks-r2-integration.txt](results/record-locks-r2-integration.txt)

覆盖：
- **线索**：
  - 规则条件为自定义下拉“已签署”且公司不为空，两个条件都满足才锁定。
  - 锁定的线索不能修改、转化、删除。
  - 批量改状态时锁定的线索失败（`RECORD_LOCKED`），其余成功；批量删除同样失败，记录仍在。
  - 条件字段停用后解锁。
- **客户**：锁定的客户不能修改，也不能作为重复记录被合并（423，两条客户都保留）；管理员可以合并。
- **演示数据**：规则存在且启用。王芳修改自己的赢单商机返回 423；经理查询状态为锁定但可修改。
- 布局规则的条件校验与判断改为导出的共用函数后，布局规则的测试全部通过。

## 第三轮：回归测试
命令：`bash scripts/regression.sh record-locks`（lint、typecheck、全部单元/集成测试、Pages 构建、生产构建、全部端到端测试）
结果：**第 1 次通过**：lint、typecheck 通过；210 个测试文件 1479/1479；两种构建成功；端到端 177/177（含本功能新增的 2 个用例）。原始输出：[results/record-locks-r3-regression.txt](results/record-locks-r3-regression.txt)

端到端新增 `e2e/record-locks.spec.ts`：
- 管理员在“记录锁定”中新建商机规则（阶段等于赢单、豁免销售经理），列表显示条件与豁免角色，随后删除。
- 演示销售王芳打开自己的赢单商机：详情显示“已锁定：【演示】赢单商机锁定”，没有“编辑”按钮；直接调用接口修改返回 423。

`e2e/navigation.spec.ts` 的管理员与经理菜单加入“记录锁定”。

### 失败与修复
- **第一轮**：测试中计算的规则数量少算了一条，修正测试的循环次数；功能没有问题。
- **端到端首次运行**：豁免角色是多选框，选中后下拉不会自动关闭，共用的单选帮助函数会一直等待关闭。已改为选中后按 Esc 关闭。
