import { E2E_FIXED_NOW, expect, test } from '../support/fixed-clock.mjs';
import { emulatorUserId } from '../support/schedule-event-ledger.mjs';
import { attachWriteLedger, protectedWritesIn } from '../support/vnext-firestore-writes.mjs';
import { inspectVNextConversationStore } from '../support/vnext-conversation-store.mjs';
import { conversationSyncPausedKey } from '../../../src/features/weeklyPlanning/vnext/sync/weeklyPlanningConversationSyncPolicy.ts';
import { createEmptyWeeklyPlanningFactGraphV5 } from '../../../src/features/weeklyPlanning/semantic/weeklyPlanningFactGraphV5.ts';
import { createInitialPlanningState } from '../../../src/features/weeklyPlanning/weeklyPlanningReducer.ts';
import { largestWeeklyPlanningStableV5Checkpoint, prepareWeeklyPlanningStableV5Checkpoint,
  weeklyPlanningStableV5StorageKey } from '../../../src/features/weeklyPlanning/application/weeklyPlanningStableV5SessionCodec.ts';

const WEEK = '2026-08-17';
const DATE = '2026-08-20';
const NOW = '2026-08-19T01:00:00.000Z';
const FIRESTORE = 'http://127.0.0.1:8180/v1/projects/demo-studyplanner/databases/(default)/documents';
const email = () => test.info().project.metadata.email;
const password = () => process.env.STUDYPLANNER_LIVE_PASSWORD;

function editedV5Checkpoint(ownerId) {
  const conversationId = 'c1-browser-v5-conversation';
  const block = {
    id: 'c1-edited-draft', userId: ownerId, date: DATE, startTime: '10:00', endTime: '10:30',
    title: '英単語 30分', subject: '英単語', type: 'study', label: '英単語', memo: '利用者が変更した未保存の仮予定',
    source: 'ai', status: 'draft', userEdited: true, createdAt: NOW, updatedAt: NOW,
    behaviorMetadata: {
      conversationId, stateRevision: 0, sourceFactRefs: [], usedAssumptionProposalRefs: [],
      taskRef: 'v5-task', opportunityTags: [], reasoningKey: 'stable-v5-explicit-duration',
      compatibility: { workItemSemantic: 'generic_semantic_task', schedulerInputSource: 'stable_v5_generic_scheduler_input', candidateSource: 'stable_v5' },
      previewMetadata: { previewId: 'stable-v5-preview', conversationId, stateRevision: 0,
        assumptionDependencies: [], approvalEligibility: 'eligible', stale: false, authorizedUserId: ownerId },
    },
  };
  const graph = createEmptyWeeklyPlanningFactGraphV5();
  const planningState = { ...createInitialPlanningState(WEEK), mode: 'awaiting_approval',
    draftBlocks: [block], previewCandidates: [], messages: [{
      id: 'c1-message', role: 'user', content: '英単語を30分進めたい', createdAt: NOW,
    }] };
  const prepared = prepareWeeklyPlanningStableV5Checkpoint({ ownerId, weekStartDate: WEEK, conversationId, graph, planningState });
  expect(prepared.status).toBe('ready');
  const written = largestWeeklyPlanningStableV5Checkpoint({ ownerId, weekStartDate: WEEK, conversationId,
    graph, planningState: prepared.planningState, savedAt: NOW });
  expect(written).not.toBeNull();
  return written.raw;
}

async function openWithV5Source(page, key, raw, pausedKey = null) {
  await page.goto('/');
  const signInTab = page.getByRole('tab', { name: 'ログイン', exact: true });
  await expect(signInTab).toBeVisible();
  await page.evaluate(({ key, raw, pausedKey }) => {
    localStorage.setItem(key, raw);
    if (pausedKey) localStorage.setItem(pausedKey, 'paused');
  }, { key, raw, pausedKey });
  await signInTab.click();
  await page.getByLabel('メールアドレス').fill(email());
  await page.getByLabel('パスワード', { exact: true }).fill(password());
  await page.getByRole('button', { name: 'ログインする' }).click();
  await expect(page.locator('.primary-bottom-nav')).toBeVisible();
  await page.locator('.primary-bottom-nav').getByRole('button', { name: 'AI計画' }).click();
  await expect(page.locator('.ai-planning-view')).toBeVisible();
}

async function ownerEvents(request, ownerId) {
  const response = await request.get(`${FIRESTORE}/schedule_events?pageSize=300`, { headers: { Authorization: 'Bearer owner' } });
  expect(response.ok()).toBe(true);
  return ((await response.json()).documents ?? []).filter(document => document.fields?.userId?.stringValue === ownerId);
}

async function activeDraft(page, ownerId) {
  const data = await inspectVNextConversationStore(page, { includeDraftBlocks: true, replicaMode: true });
  expect(data.ownerId).toBe(ownerId);
  return data.entries.find(row => row.chatId === data.activeChatId && row.weekStartDate === WEEK)
    ?.draftBlockDetails[0] ?? null;
}

async function dragBy(locator, page, deltaY) {
  await locator.hover({ trial: true });
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + deltaY, { steps: 5 });
  await page.mouse.up();
}

test('C1 migration: an edited V5 draft stays visible and editable without regaining approval', async ({ page, browser, request }) => {
  const cleanStorage = await page.context().storageState();
  const ownerId = await emulatorUserId(request, { email: email(), password: password() });
  const key = weeklyPlanningStableV5StorageKey(ownerId, WEEK);
  const raw = editedV5Checkpoint(ownerId);
  const writes = attachWriteLedger(page);
  const eventsBefore = await ownerEvents(request, ownerId);

  await openWithV5Source(page, key, raw);
  await expect(page.locator('.ai-planning-sync')).toHaveAttribute('data-sync-state', 'synced', { timeout: 20_000 });
  await expect(page.locator('.ai-planning-plan-card')).toContainText('1件');
  await expect.poll(() => activeDraft(page, ownerId)).toMatchObject({
    id: 'c1-edited-draft', memo: '利用者が変更した未保存の仮予定', userEdited: true,
  });
  await page.getByRole('button', { name: '計画プレビューを確認' }).click();
  const preview = page.getByRole('dialog', { name: '計画プレビュー' });
  await expect(preview).toBeVisible();
  const draft = preview.locator('.ai-planning-draft-block').first();
  await expect(draft).toContainText('英単語 30分');
  await expect(draft).toContainText('10:00-10:30');
  await expect(preview.getByRole('button', { name: 'この内容で保存' })).toBeDisabled();
  expect(await page.evaluate(key => localStorage.getItem(key), key)).toBe(raw);
  expect(await ownerEvents(request, ownerId)).toEqual(eventsBefore);

  await page.reload();
  await page.locator('.primary-bottom-nav').getByRole('button', { name: 'AI計画' }).click();
  await expect(page.locator('.ai-planning-sync')).toHaveAttribute('data-sync-state', 'synced', { timeout: 20_000 });
  await expect(page.locator('.ai-planning-plan-card')).toContainText('1件');
  await expect.poll(() => activeDraft(page, ownerId)).toMatchObject({
    id: 'c1-edited-draft', memo: '利用者が変更した未保存の仮予定', userEdited: true,
  });
  await page.getByRole('button', { name: '計画プレビューを確認' }).click();
  const reopened = page.getByRole('dialog', { name: '計画プレビュー' });
  await expect(reopened.locator('.ai-planning-draft-block').first()).toContainText('10:00-10:30');
  await expect(reopened.getByRole('button', { name: 'この内容で保存' })).toBeDisabled();
  await reopened.getByRole('tab', { name: '日別' }).click();
  const editable = reopened.locator('.ai-planning-preview-day-column-detail .ai-planning-draft-block');
  await expect(editable).toHaveCount(1);
  await dragBy(editable, page, 38);
  await expect(editable.locator('small')).toHaveText('11:00-11:30');
  await expect(reopened.getByRole('button', { name: 'この内容で保存' })).toBeDisabled();
  expect(await page.evaluate(key => localStorage.getItem(key), key)).toBe(raw);
  expect(await ownerEvents(request, ownerId)).toEqual(eventsBefore);
  expect(protectedWritesIn(writes.writes())).toEqual([]);

  // A fresh browser alone is not isolated from the same owner's cloud history.
  // Pause the new device before sign-in so these cases exercise only the supplied
  // rejected legacy source, not the legitimate draft synchronized above.
  for (const rejectedRaw of [editedV5Checkpoint('different-owner'), '{invalid-json']) {
    const context = await browser.newContext({ baseURL: 'http://127.0.0.1:4176', storageState: cleanStorage,
      timezoneId: 'Asia/Tokyo' });
    try {
      await context.clock.install({ time: E2E_FIXED_NOW });
      const isolated = await context.newPage();
      const rejectedWrites = attachWriteLedger(isolated);
      await openWithV5Source(isolated, key, rejectedRaw, conversationSyncPausedKey(ownerId));
      await expect(isolated.locator('.ai-planning-sync')).toHaveAttribute('data-sync-state', 'paused');
      await expect(isolated.locator('.ai-planning-plan-card')).toHaveCount(0);
      const rejectedStore = await inspectVNextConversationStore(isolated, { replicaMode: true });
      expect(rejectedStore.ownerId).toBe(ownerId);
      expect(rejectedStore.entries.every(row => row.draftBlocks === 0)).toBe(true);
      expect(await ownerEvents(request, ownerId)).toEqual(eventsBefore);
      expect(protectedWritesIn(rejectedWrites.writes())).toEqual([]);
    } finally {
      await context.close();
    }
  }
});
