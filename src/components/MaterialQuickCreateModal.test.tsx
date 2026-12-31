import { deferred } from '../repositories/localPersistenceConcurrency.testUtils';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import type { StudyMaterial } from '../types/domain';
import { MaterialQuickCreateModal } from './MaterialQuickCreateModal';

const material: StudyMaterial = {
  id: 'material-1',
  userId: 'user-1',
  name: '数学問題集',
  subjectId: 'subject-math',
  subjectName: '数学',
  status: 'active',
  createdAt: '2026-08-01T00:00:00.000Z',
  updatedAt: '2026-08-01T00:00:00.000Z',
};

function renderModal({
  onSavePlan = vi.fn().mockResolvedValue(undefined),
  onSaveStandaloneActual = vi.fn().mockResolvedValue(undefined),
  onClose = vi.fn(),
} = {}) {
  let renderer!: ReactTestRenderer;

  act(() => {
    renderer = create(
      <MaterialQuickCreateModal
        userId="user-1"
        selectedDate="2026-08-14"
        material={material}
        onClose={onClose}
        onSavePlan={onSavePlan}
        onSaveStandaloneActual={onSaveStandaloneActual}
      />,
    );
  });

  return { renderer, onSavePlan, onSaveStandaloneActual, onClose };
}

describe('MaterialQuickCreateModal', () => {
  for (const kind of ['予定', '記録']) {
    it.each([
      ['date', ''], ['date', '2026-02-30'], ['date', '2026-13-01'], ['date', 'invalid'],
      ['time', ''], ['time', '25:00'], ['time', '19:90'], ['time', '7:00'],
    ])(`rejects invalid %s=%s for ${kind} and allows correction`, async (type, value) => {
      const { renderer, onSavePlan, onSaveStandaloneActual, onClose } = renderModal();
      const root = renderer.root;
      act(() => root.findAllByType('button').find(button => button.props.role === 'tab' && button.props.children === kind)!.props.onClick());
      const input = () => root.findAllByType('input').find(input => input.props.type === type)!;
      act(() => input().props.onChange({ target: { value } }));
      expect(root.findByProps({ type: 'submit' }).props.disabled).toBe(true);
      await act(async () => { await root.findByType('form').props.onSubmit({ preventDefault: vi.fn() }); });
      expect(onSavePlan).not.toHaveBeenCalled();
      expect(onSaveStandaloneActual).not.toHaveBeenCalled();
      expect(onClose).not.toHaveBeenCalled();
      expect(JSON.stringify(renderer.toJSON())).toContain(type === 'date'
        ? '有効な日付を入力してください。' : '有効な開始時間を入力してください。');
      expect(input().props.value).toBe(value);
      act(() => input().props.onChange({ target: { value: type === 'date' ? '2028-02-29' : '19:00' } }));
      expect(root.findByProps({ type: 'submit' }).props.disabled).toBe(false);
      await act(async () => { await root.findByType('form').props.onSubmit({ preventDefault: vi.fn() }); });
      expect(kind === '予定' ? onSavePlan : onSaveStandaloneActual).toHaveBeenCalledOnce();
      expect(onClose).toHaveBeenCalledOnce();
      act(() => renderer.unmount());
    });
  }

  it('keeps the default material quick-create path as a standalone actual', async () => {
    const { renderer, onSaveStandaloneActual, onClose } = renderModal();

    await act(async () => {
      await renderer.root.findByType('form').props.onSubmit({ preventDefault: vi.fn() });
    });

    expect(onSaveStandaloneActual).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user-1',
        planId: null,
        occurrenceDate: '2026-08-14',
        actualStartTime: '19:00',
        actualEndTime: '19:30',
        title: '数学問題集',
        subject: '数学',
        materialId: 'material-1',
        materialName: '数学問題集',
        isAlignedToPlan: false,
      }),
    );
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('preserves the existing cross-midnight clock behavior after extraction', async () => {
    const { renderer, onSaveStandaloneActual } = renderModal();
    const timeInput = renderer.root.findAllByType('input').find(
      (input) => input.props.type === 'time',
    );

    expect(timeInput).toBeDefined();

    act(() => {
      timeInput?.props.onChange({ target: { value: '23:45' } });
    });

    await act(async () => {
      await renderer.root.findByType('form').props.onSubmit({ preventDefault: vi.fn() });
    });

    expect(onSaveStandaloneActual).toHaveBeenCalledWith(
      expect.objectContaining({
        actualStartTime: '23:45',
        actualEndTime: '00:15',
      }),
    );
  });

  it('keeps the plan tab mapped to the original material plan draft contract', async () => {
    const { renderer, onSavePlan, onSaveStandaloneActual } = renderModal();
    const planTab = renderer.root.findAllByType('button').find(
      (button) => button.props.role === 'tab' && button.props.children === '予定',
    );

    expect(planTab).toBeDefined();

    act(() => {
      planTab?.props.onClick();
    });

    await act(async () => {
      await renderer.root.findByType('form').props.onSubmit({ preventDefault: vi.fn() });
    });

    expect(onSavePlan).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user-1',
        date: '2026-08-14',
        startTime: '19:00',
        endTime: '19:30',
        title: '数学問題集',
        subject: '数学',
        materialId: 'material-1',
        repeat: 'none',
        type: 'study',
        sourceType: 'manual',
      }),
    );
    expect(onSaveStandaloneActual).not.toHaveBeenCalled();
  });
});


it('keeps a replacement quick-entry session open and admits a pending submission only once', async () => {
  const gate = deferred(); const save = vi.fn(() => gate.promise), close = vi.fn();
  let renderer!: ReactTestRenderer;
  const view = (date: string) => <MaterialQuickCreateModal userId="user-1" selectedDate={date} material={material}
    onClose={close} onSavePlan={vi.fn()} onSaveStandaloneActual={save} />;
  act(() => { renderer = create(view('2026-08-14')); });
  const submit = renderer.root.findByType('form').props.onSubmit;
  let pending!: Promise<void>;
  act(() => { pending = submit({ preventDefault: vi.fn() }); void submit({ preventDefault: vi.fn() }); });
  expect(save).toHaveBeenCalledOnce();
  act(() => { renderer.update(view('2026-08-15')); });
  await act(async () => { gate.resolve(); await pending; });
  expect(close).not.toHaveBeenCalled();
  expect(renderer.root.findAllByType('input').find(input => input.props.type === 'date')!.props.value).toBe('2026-08-15');
  await act(async () => { await submit({ preventDefault: vi.fn() }); });
  expect(save).toHaveBeenCalledOnce();
  await act(async () => { await renderer.root.findByType('form').props.onSubmit({ preventDefault: vi.fn() }); });
  expect(close).toHaveBeenCalledOnce(); expect(save).toHaveBeenCalledTimes(2);
  act(() => renderer.unmount());
});

it.each(['予定', '記録'])('locks only the submitting %s draft until the save resolves', async (kind) => {
  const gate = deferred();
  const save = vi.fn(() => gate.promise);
  const otherSave = vi.fn();
  const { renderer, onClose } = renderModal({
    onSavePlan: kind === '予定' ? save : otherSave,
    onSaveStandaloneActual: kind === '記録' ? save : otherSave,
  });
  const root = renderer.root;
  const button = (label: string) => root.findAllByType('button').find(node => node.props.children === label)!;
  const input = (type: string) => root.findAllByType('input').find(node => node.props.type === type)!;
  const edit = (change: (event: unknown) => void, value: string) => change({ target: { value } });
  act(() => { button(kind).props.onClick(); button('自由').props.onClick(); });
  act(() => edit(input('number').props.onChange, '45'));
  const submit = root.findByType('form').props.onSubmit;
  const changeDate = input('date').props.onChange;
  const changeStart = input('time').props.onChange;
  const changeDuration = input('number').props.onChange;
  const switchKind = button(kind === '予定' ? '記録' : '予定').props.onClick;
  const choosePreset = button('60分').props.onClick;
  let pending!: Promise<void>;
  try {
    act(() => {
      pending = submit({ preventDefault: vi.fn() });
      // Already captured callbacks must not edit the submitted draft before React flushes disabled.
      edit(changeDate, '2026-08-15');
      edit(changeStart, '21:00');
      edit(changeDuration, '75');
      switchKind();
      choosePreset();
      void submit({ preventDefault: vi.fn() });
    });
    expect(save).toHaveBeenCalledOnce();
    expect(save).toHaveBeenCalledWith(expect.objectContaining(kind === '予定'
      ? { date: '2026-08-14', startTime: '19:00', endTime: '19:45' }
      : { occurrenceDate: '2026-08-14', actualStartTime: '19:00', actualEndTime: '19:45' }));
    expect(otherSave).not.toHaveBeenCalled();
    expect(input('date').props.value).toBe('2026-08-14');
    expect(input('time').props.value).toBe('19:00');
    expect(input('number').props.value).toBe('45');
    expect(button(kind).props['aria-selected']).toBe(true);
    for (const field of root.findAllByType('input')) expect(field.props.disabled).toBe(true);
    for (const label of ['予定', '記録', '15分', '30分', '45分', '60分', '90分', '120分', '自由']) {
      expect(button(label).props.disabled).toBe(true);
    }
    expect(button('閉じる').props.disabled).not.toBe(true);
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => { gate.resolve(); await pending; });
    expect(onClose).toHaveBeenCalledOnce();
    expect(save).toHaveBeenCalledOnce();
  } finally {
    await act(async () => { gate.resolve(); await pending; renderer.unmount(); });
  }
});

it('unlocks the same draft after a failed save and retries only when requested', async () => {
  const gate = deferred();
  const save = vi.fn<() => Promise<void>>().mockImplementationOnce(() => gate.promise).mockResolvedValue(undefined);
  const { renderer, onClose } = renderModal({ onSaveStandaloneActual: save });
  const root = renderer.root;
  const input = () => root.findAllByType('input').find(node => node.props.type === 'date')!;
  act(() => input().props.onChange({ target: { value: '2026-08-16' } }));
  const submit = () => root.findByType('form').props.onSubmit({ preventDefault: vi.fn() });
  let pending!: Promise<void>;
  try {
    act(() => { pending = submit(); });
    expect(input().props.disabled).toBe(true);
    await act(async () => { gate.reject(new Error('synthetic save failure')); await pending; });
    expect(save).toHaveBeenCalledOnce();
    expect(onClose).not.toHaveBeenCalled();
    expect(input().props.disabled).toBe(false);
    expect(input().props.value).toBe('2026-08-16');
    expect(JSON.stringify(renderer.toJSON())).toContain('記録を保存できませんでした。');
    act(() => input().props.onChange({ target: { value: '2026-08-17' } }));
    expect(save).toHaveBeenCalledOnce();
    await act(async () => { await submit(); });
    expect(save).toHaveBeenCalledTimes(2);
    expect(save).toHaveBeenNthCalledWith(1, expect.objectContaining({ occurrenceDate: '2026-08-16' }));
    expect(save).toHaveBeenNthCalledWith(2, expect.objectContaining({ occurrenceDate: '2026-08-17' }));
    expect(onClose).toHaveBeenCalledOnce();
  } finally {
    await act(async () => { gate.resolve(); await pending; renderer.unmount(); });
  }
});

it('allows an explicit close during a save without closing again on completion', async () => {
  const gate = deferred();
  const save = vi.fn(() => gate.promise);
  const close = vi.fn(() => renderer.unmount());
  const { renderer } = renderModal({ onSaveStandaloneActual: save, onClose: close });
  let pending!: Promise<void>;
  act(() => { pending = renderer.root.findByType('form').props.onSubmit({ preventDefault: vi.fn() }); });
  const closeButton = renderer.root.findAllByType('button').find(node => node.props.children === '閉じる')!;
  expect(closeButton.props.disabled).not.toBe(true);
  act(() => closeButton.props.onClick());
  await act(async () => { gate.resolve(); await pending; });
  expect(close).toHaveBeenCalledOnce();
  expect(save).toHaveBeenCalledOnce();
});
