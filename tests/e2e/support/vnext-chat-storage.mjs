import { expect } from '@playwright/test';
import { readVNextChatIndex, readVNextChatStorage } from './vnext-conversation-store.mjs';
export { readVNextChatStorage };

// A turn adds exactly the user's message and the assistant's reply to the active chat, persists its text, and writes the checkpoint.
export function expectTurnPersisted(before, after) {
  expect(after.messages, 'a turn adds exactly one user message and one reply to the active chat').toBe(before.messages + 2);
  expect(after.userTextPersisted, 'the user text is among the persisted messages').toBe(true);
  expect(after.vnextCoreKeys, 'an accepted turn writes the VNext checkpoint').toBeGreaterThan(0);
}

// Each independent scenario needs a new conversation, not a clean browser with an existing cloud chat.
// Use the real UI, leaving previous conversations intact. Do not call this on recovery/reload steps.
export async function startFreshVNextChat(page) {
  await expect(page.locator('.ai-planning-composer textarea')).toBeEnabled({ timeout: 60_000 });
  await expect(page.locator('.ai-planning-view-shell-v2[data-conversation-sync-state="checking"], .ai-planning-view-shell-v2[data-conversation-sync-state="loading"]')).toHaveCount(0);
  const before = await readVNextChatIndex(page);
  await page.getByLabel('チャット一覧を開く').click();
  await page.getByRole('button', { name: '新しいチャット', exact: true }).click();
  await expect(page.locator('.ai-planning-message-row')).toHaveCount(0);
  await expect.poll(async () => {
    const { activeChatId } = await readVNextChatIndex(page);
    return Boolean(activeChatId && activeChatId !== before.activeChatId);
  }).toBe(true);
}

export async function waitForVNextTurnPersisted(page, before, userText, weekStartDate = null) {
  let after;
  await expect(async () => {
    after = await readVNextChatStorage(page, userText, weekStartDate);
    expectTurnPersisted(before, after);
  }).toPass({ timeout: 10_000 });
  return after;
}

export const previewDialog = page => page.getByRole('dialog', { name: '計画プレビュー' });

// The preview dialog (AiPlanningPreviewDialog.tsx) always renders both actions. Before promotion the save button is
// disabled and the promote button reads 'この内容で仮予定にする'; promotion enables save and relabels the promote button
// ('仮予定にしました', disabled). Both states are asserted so a missing transition fails at the step that broke.
export async function promoteThenSave(dialog) {
  const promote = dialog.getByRole('button', { name: 'この内容で仮予定にする' });
  const save = dialog.getByRole('button', { name: 'この内容で保存' });
  await expect(promote).toBeEnabled();
  await expect(save).toBeDisabled();
  await promote.click();
  await expect(promote).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: '仮予定にしました' })).toBeDisabled();
  await expect(save).toBeEnabled();
  await save.click();
}
