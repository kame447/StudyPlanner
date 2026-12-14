import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { AiPlanningChatSidebar } from './AiPlanningChatSidebar';
let renderer: ReactTestRenderer | undefined;
afterEach(() => { act(() => renderer?.unmount()); renderer = undefined; });
it('dismisses a nested reset confirmation when navigation closes the retained sidebar', () => {
  const onCreate = vi.fn();
  const props = { chats: [], activeChatId: '', query: '', onQueryChange() {},
    onSelect() {}, onDelete() {}, onClose() {}, onCreate };
  act(() => { renderer = create(<AiPlanningChatSidebar {...props} open />); });
  act(() => { renderer!.root.findByProps({ className: 'ai-chat-week-reset-button' }).props.onClick(); });
  expect(renderer!.root.findAllByProps({ role: 'dialog' })).toHaveLength(1);
  act(() => { renderer!.update(<AiPlanningChatSidebar {...props} open={false} />); });
  expect(renderer!.toJSON()).toBeNull();
  act(() => { renderer!.update(<AiPlanningChatSidebar {...props} open />); });
  expect(renderer!.root.findAllByProps({ role: 'dialog' })).toHaveLength(0);
  expect(onCreate).not.toHaveBeenCalled();
});

it('formats valid timestamps with one local formatter per open render', () => {
  const dates = ['2026-12-31T23:59:00Z', 'invalid', '2027-01-01T00:00:00Z'];
  const chats = dates.map((updatedAt, i) => ({
    id: String(i), title: 'Chat '+i, updatedAt, createdAt: updatedAt, weekStartDate: null,
  }));
  const props = { chats, activeChatId: '0', query: '', onQueryChange() {},
    onSelect() {}, onDelete() {}, onClose() {}, onCreate() {} };
  const original = Intl.DateTimeFormat;
  const expected = dates.map(value => Number.isFinite(Date.parse(value))
    ? new original('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(value))
    : '');
  const spy = vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(function (...args) {
    return new original(...args);
  });
  try {
    act(() => { renderer = create(<AiPlanningChatSidebar {...props} open={false} />); });
    expect(spy).not.toHaveBeenCalled();
    act(() => { renderer!.update(<AiPlanningChatSidebar {...props} chats={[chats[1]!]} open />); });
    expect(spy).not.toHaveBeenCalled();
    act(() => { renderer!.update(<AiPlanningChatSidebar {...props} open />); });
    expect(renderer!.root.findAllByProps({ className: 'ai-chat-select' }).map(row => row.findByType('small').children.join(''))).toEqual(expected);
    expect(spy).toHaveBeenCalledTimes(1);
    act(() => { renderer!.update(<AiPlanningChatSidebar {...props} query="updated" open />); });
    expect(spy).toHaveBeenCalledTimes(2);
  } finally {
    spy.mockRestore();
  }
});
