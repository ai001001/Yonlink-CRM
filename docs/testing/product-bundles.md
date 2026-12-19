# 产品组合包（#105）— 三轮测试记录

日期：2026-12-19　环境：同 [leads.md](leads.md)　参考：Zoho CRM / Inventory Composite Items　依赖：[产品](products.md)、[库存](stock.md)、[多仓库](warehouses.md)、[销售订单](sales-orders.md)

数据库迁移：
- `20270115090000_product_bundles`：新增 `product_bundle_items` 表。删除组合包时组成一并删除；被用作组件的产品不能删除（`RESTRICT`）。
- `20270115090100_product_bundles_check`：
  - CHECK 约束：组件数量大于 0，不能包含自身。
  - 触发器：不允许嵌套（组合包不能作组件，组件不能是组合包），每个组合包最多 20 个组件。检查前按组织加事务级咨询锁。

## 功能
- **设置组件**：产品列表每行新增“组合包”。
  - 维护产品的用户（`product.manage`）可以为产品设置组件和数量（最多两位小数），整体保存；设置后该产品即为组合包，列表中显示“组合包”标记；清空后恢复为普通产品。
  - 组件必须是本组织启用的产品；不能包含自身，也不能嵌套。已被用作组件的产品不能设为组合包，界面会说明原因。
  - 组成有变化时写 `product.bundle` 审计。
- **查看**：所有人都可以查看组件、各组件库存和可组装数量。
  - 可组装数量 = 各组件“库存 ÷ 所需数量”向下取整后的最小值。
  - 显示组合包自身的单价，以及按组件合计的参考价（同币种组件的单价 × 数量之和；有其他币种的组件时不计入，并加以提示）。
- **销售**：组合包按自身单价加入商机、报价单和订单，与普通产品相同。
- **库存**：
  - 销售订单发货时，组合包明细按组件扣减库存（组合包数量 × 组件数量），从发货时选择的仓库扣减；组合包本身不记库存。
  - 取消已发货订单时，按原发货流水退回组件；之后修改组成，也不影响退回的内容。
  - 采购收货仍按单据上的产品入库。
- **删除**：被用作组件的产品删除时返回 409（`bundle_component`）；删除组合包时，组成一并删除。
- **接口**：`GET/PUT /api/products/:id/bundle`（整体替换）；产品列表的 `_count` 新增 `bundleItems`。
- **演示数据**：新增一个产品【演示】增压器维修套装（`DT-KIT-SVC`，99 美元），由垫片套件 ×2、进回油管 ×2、压气机轮 ×1 组成。它不出现在演示商机明细中。
- **不做**：
  - 报价单和发票打印时列出组件明细。
  - 组装与拆分单（把组件组装成组合包库存）。
  - 嵌套组合包。
  - 组合包价格随组件自动调整。

## 第一轮：功能测试
命令：`npx vitest run tests/product-bundles/product-bundles.r1-functional.test.ts`
结果：**3/3 通过**（第一次运行即通过）。原始输出：[results/product-bundles-r1-functional.txt](results/product-bundles-r1-functional.txt)

覆盖：
- **组成、可组装数量与参考价**：
  - 垫片库存 9、需要 2，油管库存 10、需要 1.5：可组装 4，参考价 51.75。
  - 混入美元组件后不计入参考价并提示；美元组件没有库存，可组装为 0。
  - 列表计数正确；清空后不再是组合包；组成相同时不写审计。
- **校验与权限**：
  - 自身返回 `self`；两个方向的嵌套都返回 `nested`。
  - 停用的产品、其他组织的产品返回 `invalid_product`。
  - 以下都返回 400：数量为 0、负数、三位小数、重复组件、缺数量、多余字段、21 个组件。
  - 销售可以查看，修改返回 403。
  - 组件产品不能删除；删除组合包后组成一并删除。
- **发货扣减**：3 套组合包和 2 个普通产品发货后，垫片 −6、油管 −3、普通产品 −2，组合包本身没有库存流水；取消后全部退回。

## 第二轮：集成测试
命令：`npx vitest run tests/product-bundles/product-bundles.r2-integration.test.ts tests/products tests/stock tests/low-stock tests/warehouses tests/sales-orders tests/purchase-orders tests/deal-items tests/quotes tests/audit tests/i18n tests/demo`
结果：**21 个文件 195/195 通过**。原始输出：[results/product-bundles-r2-integration.txt](results/product-bundles-r2-integration.txt)

覆盖：
- **仓库与修改组成**：
  - 从广州仓发货时，只扣广州仓的组件（10 → 6），总库存 20 → 16。
  - 发货后把组成改成油管，取消时仍退回原发货的垫片，广州仓恢复为 10。
- **并发与数据库兜底**：
  - 五轮两个产品同时互设为对方的组件，每轮都恰好一个成功、一个失败。
  - 直接写库时，包含自身、数量为 0、两个方向的嵌套都被拒绝；组件产品不能直接删除。
- **演示数据**：组合包名称带【演示】；组成和顺序正确；可组装数量与按库存计算的结果一致；重建后仍是 3 个组件。

## 第三轮：回归测试
命令：`bash scripts/regression.sh product-bundles`（lint、typecheck、全部单元/集成测试、Pages 构建、生产构建、全部端到端测试）
结果：**第 2 次通过**：lint、typecheck 通过；240 个测试文件 1573/1573；两种构建成功；端到端 194/194（含本功能新增的 1 个用例）。原始输出：[results/product-bundles-r3-regression.txt](results/product-bundles-r3-regression.txt)

端到端新增 `e2e/product-bundles.spec.ts`：
- 管理员搜索新建的套装，打开“组合包”，显示“这个产品还不是组合包”。
- 添加垫片 ×2、油管 ×1 并保存后，可组装数量为 4，参考价为 35.00；关闭后列表行显示“组合包”标记。

### 失败与修复
- **第三轮第 1 次失败**（原始输出：[results/product-bundles-r3-regression-run1.txt](results/product-bundles-r3-regression-run1.txt)）：lint、typecheck、单元/集成 1573/1573、两种构建都通过；端到端 189/194。失败原因均与本功能无关：
  - 最先运行的 4 个用例（`account-contact-scoring` 2 个、`accounts`、`activities`）在开始阶段打开页面超时（`browserContext.newPage` 30 秒），当时机器负载约 4–5，浏览器启动卡住。
  - `notifications` 用例点击通知后，详情抽屉超过 5 秒才出现。
  - 单独重跑这些文件，6 个用例全部通过。按“负载偶发失败最多再完整跑一次”的规则重跑，第 2 次全部通过。
- **测试写法**：
  - 第二轮的仓库用例起初在入库前就建了广州仓，广州仓因此成为默认仓库，两次入库都进了广州仓。改为先入默认仓库、再建广州仓。
  - 端到端起初用“搜索”模糊匹配输入框，匹配到了顶部的全局搜索，改为产品列表搜索框的完整提示文字。
- **已有测试的调整**：`tests/products` 的演示数据用例原先断言产品数等于目录数量。演示组合包多出一个产品，断言改为“目录数量 + 1”，并注明原因。
- **自查**：
  - 组合包对话框起初在 effect 中重置状态，被 lint 拦下；改为父组件按产品 ID 设置 `key`。
  - 组件候选查询起初用了错误的参数名 `isActive`，已改为接口实际支持的 `active`。
  - 演示数据重建时，需先删除组成再删除产品，否则会被 `RESTRICT` 外键拒绝。
