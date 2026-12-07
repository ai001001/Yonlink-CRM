# 查找字段（#85）— 三轮测试记录

日期：2026-12-07　环境：同 [leads.md](leads.md)　参考：Zoho CRM Lookup 字段　依赖：[自定义字段](custom-fields.md)、[单条记录共享](record-shares.md)、[区域管理](territories.md)

迁移：
- `20261231090000_lookup_fields`：
  - 自定义字段类型增加 `LOOKUP`。
  - `custom_fields` 增加关联对象 `lookup_entity`。
- `20261231090100_lookup_fields_check`：
  - 只有查找字段有关联对象，取值为 LEAD/ACCOUNT/CONTACT/DEAL。
  - 自定义模块的字段不能是查找。
- `prisma migrate diff` 为空迁移，没有漂移。

## 功能
- **设置**（设置 › 自定义字段，需 customfield.manage）：
  - 线索、客户、联系人、商机可新建“查找（关联记录）”字段，选择关联对象（线索、客户、联系人或商机），创建后不能修改。
  - 表格中显示“关联：对象”。
  - 可设必填、启停、改名、删除，与其他自定义字段相同。
- **填写**：表单中为远程搜索选择器，只能搜到自己能看到的记录；编辑时显示当前值的名称；可清除。
- **服务端检查**：
  - 新填或改变的值必须是本组织中当前用户可见的记录：共享规则、单条共享、区域只读范围都计入，联系人随所属客户。
  - 格式不对报 `invalid`；不存在、其他组织或看不到的记录报 `lookup_not_found`。
  - 未改变的旧值不再检查，因此别人关联了你看不到的记录时，你仍可以修改这条记录的其他字段。
  - 系统写入（无身份）只检查组织。
- **显示**：
  - 详情、整页详情中显示为指向该记录的链接。
  - 看不到或已删除的记录显示“已删除或无权查看”，不泄露名称或是否存在。
  - 导出（CSV 与 Excel）输出导出人可见的记录名称，看不到或已删除的为空。
- **名称接口** `GET /api/lookup?entity=&ids=`：
  - 按当前用户的可见范围返回名称，看不到的不返回。
  - 一次最多 100 个 ID，格式不对返回 400。
- **与其他功能**：
  - 字段权限可隐藏或设为只读。
  - 布局规则可按“为空/不为空”作条件，也可作为目标。
  - 公式不能引用查找字段（值是记录 ID）。
  - 导入不含查找字段。
  - 自定义模块不支持查找字段。
- **演示数据**：商机“【演示】技术对接人”关联联系人，取所属客户的第一个联系人。
- **不做**：
  - 被关联记录上的“反向相关列表”。
  - 导入查找字段（按名称匹配）。
  - 整页详情中就地修改查找字段（在编辑表单中修改）。
  - 自定义模块中的查找字段。
  - 关联到用户。

## 第一轮：功能测试
命令：`npx vitest run tests/lookup-fields/lookup-fields.r1-functional.test.ts`
结果：**2/2 通过**。原始输出：[results/lookup-fields-r1-functional.txt](results/lookup-fields-r1-functional.txt)

覆盖：
- **定义**：
  - 新建查找字段；缺关联对象、其他类型带关联对象、未知对象都被拒。
  - 修改关联对象被拒；改名与必填可改。
  - 自定义模块不能建查找字段；公式引用查找字段报 `unknown_field`。
- **取值**：
  - ID 统一为小写保存。
  - 格式不对、不存在、其他组织的记录被拒。
  - 销售不能关联看不到的客户。
  - 管理员关联了销售看不到的客户后，销售修改其他字段不受影响。
- **名称接口**：只返回可见记录；格式与数量上限校验。
- **必填与清除**：必填时缺值报 `required`；传空清除。
- **联系人查找**：可以关联，名称可以解析。
- **导出**：导出显示客户名称；该客户删除后为空。

## 第二轮：集成测试
命令：`npx vitest run tests/lookup-fields tests/custom-fields tests/custom-modules tests/formula-fields tests/layout-rules tests/field-dependencies tests/field-permissions tests/import-export tests/import-wizard tests/contact-deal-import tests/record-shares tests/leads tests/accounts tests/contacts tests/deals tests/demo tests/i18n tests/audit tests/record-page tests/workflows`
结果：**第 2 次 46 个文件 385/385 通过**。原始输出：[results/lookup-fields-r2-integration.txt](results/lookup-fields-r2-integration.txt)

覆盖：
- **单条共享**：共享后销售可以关联并看到名称；取消后名称隐藏。
- **字段权限**：隐藏的查找字段在详情中不返回，也不能写入（403）。
- **布局规则**：“查找字段不为空时备注必填”生效。
- **导入**：商机导入的可选字段不含查找字段。
- **演示数据**：每个演示商机的“技术对接人”都是同一客户的联系人。
- **第 1 次**：1 个失败，为行为变化，已更新测试：演示数据增加查找字段后，自定义字段的演示数据测试把查找字段单独核对。

## 第三轮：回归测试
命令：`bash scripts/regression.sh lookup-fields`（lint、typecheck、全部单元/集成测试、Pages 构建、生产构建、全部端到端测试）
结果：**第 1 次通过**：lint、typecheck 通过；200 个测试文件 1450/1450；两种构建成功；端到端 171/171（含本功能新增的 1 个用例）。原始输出：[results/lookup-fields-r3-regression.txt](results/lookup-fields-r3-regression.txt)

端到端新增 `e2e/lookup-fields.spec.ts`：
- 管理员在自定义字段页（商机）新建查找字段，关联联系人；表格显示“关联：联系人”。
- 在商机编辑表单中搜索并选择联系人后保存。
- 详情显示联系人名称，链接指向联系人页。
- 结束时删除字段。

### 失败与修复
| 现象 | 原因 | 修复 |
|---|---|---|
| R2：布局规则创建失败 | 测试问题：布局规则的必填目标字段名为 `requireFields` | 改正请求体 |
| R2：自定义字段演示数据测试失败 | 行为变化：演示数据增加查找字段 | 查找字段单独核对 |
| 开发中：ESLint 报副作用中同步设置状态 | 写法问题 | 名称解析改为按键保存结果，键变化即为加载中 |

### 行为变化导致的测试更新
- `tests/custom-fields/custom-fields.r2-integration.test.ts`：演示数据的查找字段单独核对。

## 线上检查（2026-12-07）
部署 `d705b37`：服务器迁移状态为最新，演示数据已重建（含 1 个查找字段）；Pages 流水线成功。以演示账号陈静（销售代表）一键登录做只读检查，结束后退出（退出接口 204，之后会话 401）：
- **字段定义**：商机的查找字段“【演示】技术对接人”，关联联系人。
- **商机详情**（陈静负责的“【演示】安纳托利亚再制造 · 核心部件季度补货”）：
  - 显示联系人“【演示】Mehmet Yilmaz”。
  - 链接指向 `/contacts/?id=…`。
- **名称接口**：返回该联系人的名称。
- **服务端校验**：把查找值改为不存在的记录返回 400 `lookup_not_found`，没有写入。
- **未在线上验证**：新建查找字段与修改查找值（会改动演示数据），已由三轮测试与端到端覆盖。
