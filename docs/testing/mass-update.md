# 批量修改任意字段（#98）— 三轮测试记录

日期：2026-12-14　环境：同 [leads.md](leads.md)　参考：Zoho CRM Mass Update　依赖：[批量操作](bulk.md)、[字段级权限](field-permissions.md)、[记录锁定](record-locks.md)、[审批流程](approval-processes.md)

无数据库迁移。

## 功能
- **入口**：线索、客户、商机列表勾选记录后，批量操作栏新增“修改字段”。选择字段并填写新值，点“下一步”，确认后执行。
- **可修改的字段**：
  - 线索：公司、职位、电话、手机、邮箱、来源、状态、描述、退订邮件、市场活动。
  - 客户：行业、电话、网站、地址、描述。
  - 商机：阶段、金额、币种、预计成交日期、描述、市场活动。
  - 启用的自定义字段，公式、自动编号、查找字段除外。
- **不能批量修改**：名称、负责人（改负责人用已有的“批量指派负责人”），以及线索状态“已转化”。
- **清空**：文本留空即清空该字段；状态、阶段、币种、金额必须填写。
- **服务端检查**：
  - 整批检查：字段不在白名单、自定义字段不存在或不可修改、值格式错误（如邮箱、日期），整批拒绝，返回 400。
  - 逐条检查：每条记录调用与单条编辑相同的服务，所以记录权限、字段权限（只读、隐藏）、记录锁定、待审批、布局规则必填、验证规则、工作流照常生效。不能修改的记录逐条列出错误码，其余记录照常修改。
  - 每条修改单独写审计（`lead.update` 等）。
- **接口**：沿用 `POST /api/{leads|accounts|deals}/bulk`，新增 `action: 'update'`，参数为 `field` 与 `value`。
- **不做**：
  - 一次修改多个字段。
  - 联系人、工单等其他列表。
  - 后台异步执行（仍沿用每批最多 100 条的同步处理）。

## 第一轮：功能测试
命令：`npx vitest run tests/mass-update/mass-update.r1-functional.test.ts`
结果：**2/2 通过**（第一次运行即通过）。原始输出：[results/mass-update-r1-functional.txt](results/mass-update-r1-functional.txt)

覆盖：
- **线索**：标准字段、来源、自定义下拉字段批量修改；清空；每条记录写审计。
- **逐条检查**：销售批量修改时，别人的线索返回 NOT_FOUND，自己的照常修改。
- **整批拒绝**：名称、负责人、不存在的自定义字段返回 `invalid_field`；邮箱格式错误、状态“已转化”返回 400。
- **逐条校验**：自定义下拉字段的值不在选项中时，每条返回 VALIDATION_ERROR，原值不变。
- **客户与商机**：行业、预计成交日期、金额；公式与自动编号字段被拒绝；不存在的日期返回 400；其他组织的记录逐条返回 NOT_FOUND。

## 第二轮：集成测试
命令：`npx vitest run tests/mass-update/mass-update.r2-integration.test.ts tests/bulk tests/leads tests/accounts tests/deals tests/record-locks tests/approval-processes tests/field-permissions tests/layout-rules tests/i18n tests/demo`
结果：**25 个文件 263/263 通过**。原始输出：[results/mass-update-r2-integration.txt](results/mass-update-r2-integration.txt)

覆盖：
- **字段权限**：电话对销售只读时，批量修改返回 FORBIDDEN，值不变；同一销售修改职位成功。
- **锁定与审批**：同一批中，被锁定规则锁定的商机返回 RECORD_LOCKED，待审批的返回 APPROVAL_PENDING，其余商机修改成功。
- **布局规则**：规则要求“已确认”线索必须填写公司。批量改为“已确认”时，有公司的成功，没有公司的返回 VALIDATION_ERROR。

## 第三轮：回归测试
命令：`bash scripts/regression.sh mass-update`（lint、typecheck、全部单元/集成测试、Pages 构建、生产构建、全部端到端测试）
结果：**第 1 次通过**：lint、typecheck 通过；226 个测试文件 1524/1524；两种构建成功；端到端 187/187（含本功能新增的 1 个用例）。原始输出：[results/mass-update-r3-regression.txt](results/mass-update-r3-regression.txt)

端到端新增 `e2e/mass-update.spec.ts`：线索列表勾选两条线索，点“修改字段”，选“公司”并填写新值，下一步后确认；两行的公司都变为新值。

### 失败与修复
- **测试写法**：第二轮的字段权限用例起初把“公司”设为只读。公司不在可限制字段中，这条规则被忽略，用例因此失败。改用可限制的“电话”后通过；功能代码没有改动。
- **自查**：把批量操作栏接到三个页面时，替换脚本误匹配了标签组件的 `path=` 属性，已改为只匹配批量操作栏那一行；确认按钮起初引用了不存在的翻译键 `common.next`，已改为 `massUpdate.next`。

## 线上检查（2026-12-14）
部署 `eb42648`：服务器迁移状态为最新，Pages 流水线成功。

用演示销售王芳做只读检查，只发送会被整批拒绝的请求，没有修改任何数据。登录用演示登录接口，检查后退出：退出返回 204，之后再请求返回 401。
- 批量修改字段“名称”：返回 400，错误为 `invalid_field`。
- 批量修改邮箱为不合法的值：返回 400。
