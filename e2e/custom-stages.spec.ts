/**
 * 自定义商机阶段 端到端（第一轮界面功能，第三轮回归）：管理员在“下拉选项 › 商机阶段”启用“自定义阶段 1”并命名、
 * 上移到商务谈判之前后保存；新建管道时可勾选该阶段（从未配置的自定义阶段不显示）；新增商机选该管道后，阶段下拉中有
 * 该阶段。结束时删除管道并还原商机阶段配置（同一测试库中的其他用例依赖默认配置）。
 * Custom deal stages end to end: enable, name and move "custom stage 1" above negotiation, use it in a new pipeline
 * (never-configured custom stages are hidden) and see it in the deal form; the pipeline and stage setup are restored.
 */
import { expect, test, type Page } from '@playwright/test';
import { nav, pickOption, signIn } from './helpers';

const SAVE = /保\s*存/;

/** 用当前会话调用接口 / call the API with the current session */
async function api(page: Page, method: 'GET' | 'PUT' | 'DELETE', path: string, data?: object) {
  const token = await page.evaluate(() => localStorage.getItem('yonlink-crm.token'));
  const res = await page.request.fetch(path, { method, headers: { Authorization: `Bearer ${token}` }, data });
  expect(res.ok()).toBe(true);
  return res.status() === 204 ? null : res.json();
}

test('启用自定义阶段并用于管道与商机 / enable a custom stage for pipelines and deals', async ({ page }) => {
  test.setTimeout(150_000);
  await signIn(page);
  type Opt = { value: string; label: string | null; isActive: boolean; probability: number | null };
  const original = ((await api(page, 'GET', '/api/picklists')).fields.DEAL_STAGE as Opt[]).map((o) => ({ value: o.value, label: o.label, isActive: o.isActive, probability: o.probability }));
  const name = `E2E 样品试用 ${Date.now().toString(36)}`;
  let pipelineId: string | null = null;
  try {
    // 下拉选项：启用、命名、上移 / pick lists: enable, name, move up
    await nav(page, '下拉选项');
    await page.getByText('商机阶段', { exact: true }).click();
    await expect(page.getByTestId('custom-stages-hint')).toBeVisible();
    const table = page.getByTestId('picklist-table');
    await table.getByRole('switch', { name: '启用 自定义阶段 1' }).click();
    await table.getByLabel('显示名称 自定义阶段 1').fill(name);
    await table.getByRole('button', { name: '上移 自定义阶段 1' }).click();
    await page.getByTestId('picklists-save').click();
    await expect(page.getByText('已保存，所有页面已按新选项显示')).toBeVisible();
    const saved = (await api(page, 'GET', '/api/picklists')).fields.DEAL_STAGE as Opt[];
    expect(saved.map((o) => o.value).indexOf('CUSTOM_1')).toBe(saved.map((o) => o.value).indexOf('NEGOTIATION') - 1);

    // 销售管道：可勾选启用的自定义阶段，未配置的不显示 / pipelines: the enabled custom stage is offered, unconfigured ones are not
    await nav(page, '销售管道');
    await expect(page).toHaveURL(/\/pipelines\/?$/);
    await page.getByTestId('pipeline-new').click();
    const dialog = page.getByRole('dialog', { name: '新建管道' });
    await dialog.getByLabel('管道名称').fill(`E2E 样品管道 ${Date.now().toString(36)}`);
    await expect(dialog.getByRole('checkbox', { name: '自定义阶段 2' })).toHaveCount(0);
    await dialog.getByRole('checkbox', { name }).check();
    await dialog.getByRole('button', { name: SAVE }).click();
    await expect(dialog).toBeHidden();
    const list = (await api(page, 'GET', '/api/pipelines')).items as { id: string; name: string; stages: string[] }[];
    const mine = list.find((p) => p.stages.includes('CUSTOM_1'))!;
    pipelineId = mine.id;
    expect(mine.stages.indexOf('CUSTOM_1')).toBe(mine.stages.indexOf('NEGOTIATION') - 1);

    // 新增商机：选该管道后阶段中有自定义阶段 / new deal: the stage list offers the custom stage
    await nav(page, '商机');
    await expect(page).toHaveURL(/\/deals\/?$/);
    await page.getByRole('button', { name: '新增商机' }).click();
    const form = page.getByRole('dialog', { name: '新增商机' });
    await pickOption(page, form, '管道', mine.name);
    await pickOption(page, form, '销售阶段', name);
    await form.getByRole('button', { name: /取\s*消/ }).click();
    await expect(form).toBeHidden();
  } finally {
    // 还原 / restore
    if (pipelineId) await api(page, 'DELETE', `/api/pipelines/${pipelineId}`);
    await api(page, 'PUT', '/api/picklists/DEAL_STAGE', { values: original });
  }
});
