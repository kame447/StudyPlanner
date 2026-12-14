import type { ReactNode } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import type { WeeklyPlanningApplication } from '../features/weeklyPlanning/application/useWeeklyPlanningApplication';
import type { ConversationSyncUi } from '../features/weeklyPlanning/application/weeklyPlanningConversationSyncContract';
import { createInitialPlanningState } from '../features/weeklyPlanning/weeklyPlanningReducer';
import { AiPlanningView } from './AiPlanningView';

vi.mock('./AiPlanningViewLegacy', () => ({
  AiPlanningView: ({ checkpointNotice }: { checkpointNotice: ReactNode }) => <section>{checkpointNotice}</section>,
}));

let renderer: ReactTestRenderer | undefined;
afterEach(() => { act(() => renderer?.unmount()); renderer = undefined; });

function mount(status: ConversationSyncUi['status'], options?: { unpersisted?: boolean; blockedLocalSave?: boolean }) {
  const retryLocal = vi.fn();
  const openSettings = vi.fn();
  const sync: ConversationSyncUi = {
    status, message: '', unpersisted: options?.unpersisted ?? false, remoteDeleted: false,
    localText: '', remoteText: '', enable: vi.fn(async () => undefined), pause: vi.fn(async () => undefined),
    retry: vi.fn(async () => undefined), resolve: vi.fn(async () => undefined),
  };
  const application = {
    state: createInitialPlanningState('2026-12-14'), pendingDraftBlocks: [], approvalAvailability: { kind: 'eligible' },
    conversationSync: sync,
    chat: { requiresInitialization: false, dirty: options?.blockedLocalSave ?? false, checkpoint: vi.fn(),
      retry: retryLocal, result: options?.blockedLocalSave ? { status: 'blocked', reason: 'snapshot-write-failed' } : null },
  } as unknown as WeeklyPlanningApplication;
  act(() => { renderer = create(<AiPlanningView application={application} userId="synthetic-sync-user"
    selectedDate="2026-12-14" plans={[]} onOpenConversationSyncSettings={openSettings} />); });
  return { retryLocal, openSettings, sync };
}

it.each(['synced', 'pending', 'offline', 'paused', 'checking', 'loading'] as const)(
  'does not mount ordinary sync status or controller buttons in the composer (%s)', state => {
    mount(state);
    expect(renderer!.root.findAllByProps({ className: 'ai-planning-sync' })).toHaveLength(0);
    expect(renderer!.root.findAllByType('button')).toHaveLength(0);
    expect(renderer!.root.findByProps({ 'data-conversation-sync-state': state })).toBeDefined();
  },
);

it.each(['synced', 'pending', 'paused'] as const)(
  'does not show a false save failure for an ordinary staged write (%s)', state => {
    mount(state, { unpersisted: true });
    expect(renderer!.root.findAllByProps({ role: 'alert' })).toHaveLength(0);
    expect(renderer!.root.findAllByType('button')).toHaveLength(0);
  },
);

it('keeps separate actionable sync and local-save errors without doing either action on mount', () => {
  const { retryLocal, openSettings, sync } = mount('offline', { unpersisted: true, blockedLocalSave: true });
  const alerts = renderer!.root.findAllByProps({ role: 'alert' });
  expect(alerts).toHaveLength(2);
  expect(JSON.stringify(renderer!.toJSON())).toContain('会話の変更を保存できていません');
  expect(retryLocal).not.toHaveBeenCalled();
  expect(openSettings).not.toHaveBeenCalled();
  act(() => renderer!.root.findByProps({ 'aria-label': 'チャットの保存を再試行' }).props.onClick());
  expect(retryLocal).toHaveBeenCalledOnce();
  const button = renderer!.root.findAllByType('button').find(node => node.children.includes('同期の設定を開く'))!;
  const opener = { focus: vi.fn() };
  act(() => button.props.onClick({ currentTarget: opener }));
  expect(opener.focus).not.toHaveBeenCalled();
  expect(openSettings).toHaveBeenCalledExactlyOnceWith(opener);
  expect(sync.retry).not.toHaveBeenCalled();
});

it.each(['conflict', 'locked', 'error'] as const)('directs blocked sync recovery to settings without leaving a full status panel (%s)', state => {
  mount(state);
  expect(renderer!.root.findAllByProps({ role: 'alert' })).toHaveLength(1);
  expect(renderer!.root.findAllByProps({ className: 'ai-planning-sync' })).toHaveLength(0);
  expect(renderer!.root.findAllByType('button').map(node => node.children.join(''))).toEqual(['同期の設定を開く']);
});
