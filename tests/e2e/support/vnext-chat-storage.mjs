import { expect } from '@playwright/test';
import { inspectVNextConversationStore } from './vnext-conversation-store.mjs';

// Shared by the production smoke (weekly-planning-vnext-production.live.mjs) and the CI emulator spec
// (emulator/vnext-conversation.emulator.mjs) so one contract runs before and after every deploy.
//
// What a VNext turn persists, per chat (weeklyPlanningVNextLocalSession.ts):
//   <prefix>.ui   the chat's UI snapshot. It is written when the chat opens and rewritten by every turn,
//                 so its key COUNT never grows on a first turn; the contract is its message count.
//   <prefix>.core the accepted-fact checkpoint, written by every accepted turn, consultation included.
// Only counts and booleans leave the page: never message bodies, ids or tokens.
export const readVNextChatStorage = async (page, userText = null, weekStartDate = null) => {
  const data = await inspectVNextConversationStore(page, { userText });
  const active = data.entries.filter(row => row.hasUi && row.chatId === data.activeChatId
    && (weekStartDate === null || row.weekStartDate === weekStartDate));
  if (active.length > 1) throw new Error('Ambiguous active-chat storage: name the planning week.');
  const states = data.entries.filter(row => row.hasUi);
  return {
    vnextUiKeys: states.length,
    vnextCoreKeys: data.entries.filter(row => row.hasCore).length,
    stableV5Keys: data.stableV5Keys,
    chats: data.chats,
    messages: active[0]?.messages ?? 0,
    userTextPersisted: userText === null ? null : active[0]?.userTextPersisted ?? false,
    previewSources: states.flatMap(row => row.previewSources),
    draftBlocks: states.reduce((sum, row) => sum + row.draftBlocks, 0),
  };
};

// A turn adds exactly the user's message and the assistant's reply to the active chat, persists its text, and writes the checkpoint.
export function expectTurnPersisted(before, after) {
  expect(after.messages, 'a turn adds exactly one user message and one reply to the active chat').toBe(before.messages + 2);
  expect(after.userTextPersisted, 'the user text is among the persisted messages').toBe(true);
  expect(after.vnextCoreKeys, 'an accepted turn writes the VNext checkpoint').toBeGreaterThan(0);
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
