# 客户层级（#99）— 三轮测试记录

日期：2026-12-14　环境：同 [leads.md](leads.md)　参考：Zoho CRM Parent Account / Account Hierarchy　依赖：[区域管理](territories.md)、[查重合并](duplicates.md)、[回收站](recycle.md)

数据库迁移 `20270109090000_parent_accounts`：
- 客户表新增 `parent_id`，使用同组织复合外键；删除上级客户时，只把下级的 `parent_id` 置空。
- CHECK 约束：上级不能是自身。
- 触发器：禁止成环，整棵树最多 10 级。检查前按组织加事务级咨询锁，防止两个并发修改各自通过检查后成环。

## 功能
- **设置上级**：客户新增、编辑表单新增“上级客户”，可以搜索选择，也可以清空。
- **详情**：客户详情显示上级客户链接。上级客户对当前用户不可见时，显示为“无权查看”，名称不返回给前端。
- **层级页签**：客户详情新增“层级”页签，用树形显示当前客户所在的整棵层级，并标出行业和负责人；当前客户加粗，点击其他客户即可打开。
- **服务端检查**：
  - 上级客户必须是当前用户可见的同组织客户，否则返回 400（`not_found`）。
  - 不能选自身或自己的下级（`cycle`），整棵树不能超过 10 级（`too_deep`）。
  - 表单中这些错误码会翻译成提示文字。
  - 数据库触发器以同样的规则兜底。
- **可见范围**：层级只列出可见的客户。上级不可见的客户显示在最上层，不泄露不可见客户的名称或数量。最多显示 500 个客户，超过时提示。
- **合并客户**：被合并客户的下级转到主客户。主客户自己的上级链中的客户不转移，以免成环；超过层级上限的也不转移，这两类在被合并客户删除时，上级自动置空。
- **回收站**：恢复客户时，如果上级客户已被删除，上级置空，并在跳过项中注明。
- **审计**：上级变化记入 `account.update` 审计。
- **接口**：
  - 客户接口新增 `parentId` 字段，详情额外返回 `parentName`。
  - 新增 `GET /api/accounts/:id/hierarchy`。
- **演示数据**：【演示】北方重卡配件集团为上级，下设【演示】中原柴油机配件公司、【演示】东北客车动力维修公司。
- **不做**：
  - 层级汇总金额（下级商机合计）。
  - 客户列表按上级筛选。
  - 导入导出上级客户。
  - 整页详情（`/accounts/view`）中的层级页签。

## 第一轮：功能测试
命令：`npx vitest run tests/parent-accounts/parent-accounts.r1-functional.test.ts`
结果：**3/3 通过**。原始输出：[results/parent-accounts-r1-functional.txt](results/parent-accounts-r1-functional.txt)

覆盖：
- **设置与读取**：新建与修改时设置上级；详情返回上级名称；层级接口返回整棵四个客户的树；没有上下级的客户只返回自身；审计记录上级变化；用 null 和空字符串都能清空。
- **拒绝的情况**：
  - 自身、下级、下下级都返回 `cycle`。
  - 不存在、其他组织的客户都返回 `not_found`；格式错误返回 400。
  - 其他组织读取层级返回 404。
  - 第 11 级返回 `too_deep`；把两级子树挂到第 9 级下超限，挂到第 8 级下成功。
  - 失败的修改不写审计。
- **删除与兜底**：删除上级后，下级的上级置空；直接写库造成成环或指向自身，被触发器或约束拒绝。

## 第二轮：集成测试
命令：`npx vitest run tests/parent-accounts/parent-accounts.r2-integration.test.ts tests/accounts tests/duplicates tests/recycle-bin tests/territories tests/mass-update tests/bulk tests/i18n tests/demo tests/audit tests/lookup-fields`
结果：**19 个文件 175/175 通过**。原始输出：[results/parent-accounts-r2-integration.txt](results/parent-accounts-r2-integration.txt)

覆盖：
- **可见范围**：
  - 销售选择不可见的客户作为上级，返回 `not_found`。
  - 管理员设置后，销售看到上级 ID，但看不到上级名称。
  - 销售看到的层级只有自己的两个客户，子公司在最上层；管理员看到完整三级。
  - 销售修改其他字段时，不可见的上级保持不变。
- **合并**：重复客户的两个下级转到主客户；主客户的上级（也是重复客户的下级）没有转移，随重复客户删除而置空。
- **回收站**：上级已删除时，恢复后上级为空；上级仍在时，恢复原上级。
- **并发**：五轮同时互设上级，每轮都恰好一个成功、一个失败，没有成环。
- **演示数据**：集团与两个子公司的层级正确，名称带【演示】。

## 第三轮：回归测试
命令：`bash scripts/regression.sh parent-accounts`（lint、typecheck、全部单元/集成测试、Pages 构建、生产构建、全部端到端测试）
结果：**第 1 次通过**：lint、typecheck 通过；228 个测试文件 1532/1532；两种构建成功；端到端 188/188（含本功能新增的 1 个用例）。原始输出：[results/parent-accounts-r3-regression.txt](results/parent-accounts-r3-regression.txt)

端到端新增 `e2e/parent-accounts.spec.ts`：
- 编辑子公司，选择上级客户并保存，详情显示上级链接。
- 在“层级”页签中可以看到集团、子公司和门店三级；点击集团，打开集团的详情。

### 失败与修复
- **测试写法**：
  - 审计中字段变化的格式是 `[旧值, 新值]`，不是测试最初假设的对象。
  - 层级节点按名称排序，测试最初假设了另一种顺序。
  - 这两处都改为按真实格式和无序比较，功能代码没有改动。
- **自查**：插入错误码常量时，把常量放到了函数的 JSDoc 和函数之间，已移到 JSDoc 之前。
