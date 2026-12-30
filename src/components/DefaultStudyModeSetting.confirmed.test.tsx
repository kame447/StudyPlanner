import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { WeeklyPlanningPersonalizationProvider } from '../features/weeklyPlanning/personalization/WeeklyPlanningPersonalizationContext';
import { useWeeklyPlanningPersonalizationProfile } from '../features/weeklyPlanning/personalization/useWeeklyPlanningPersonalizationProfile';
import {
  createLocalWeeklyPlanningPersonalizationRepository as createLocal,
  setWeeklyPlanningPersonalizationRepositoryForTests as setRepository,
} from '../features/weeklyPlanning/personalization/weeklyPlanningPersonalizationRepository';
import type { DefaultStudyMode } from '../features/weeklyPlanning/personalization/weeklyPlanningPersonalizationTypes';
import { deferred, MemoryStorage } from '../repositories/localPersistenceConcurrency.testUtils';
import { AppSettingsGeneral } from './AppSettingsGeneral';
import { DefaultStudyModeSetting } from './DefaultStudyModeSetting';

vi.mock('../lib/firebaseClient', () => ({ getFirestoreDb: () => null }));

const owner = 'fixture';
const custom = (focus: number, rest: number): DefaultStudyMode => ({
  mode: 'pomodoro', pomodoro: { preset: 'custom', customFocusMinutes: focus, customBreakMinutes: rest },
});
const preset: DefaultStudyMode = { mode: 'pomodoro', pomodoro: { preset: '50-10' } };
let renderer: ReactTestRenderer | undefined;
function Settings() {
  const state = useWeeklyPlanningPersonalizationProfile(owner);
  if (!state.profile?.weekStartsOn) return null;
  return <WeeklyPlanningPersonalizationProvider {...state} profile={state.profile} saving={state.loading}>
    <AppSettingsGeneral themeMode="light" themePalette="forest" onChangeTheme={vi.fn()} onChangeThemePalette={vi.fn()} />
  </WeeklyPlanningPersonalizationProvider>;
}
async function mount(initial = custom(40, 8)) {
  const storage = new MemoryStorage();
  const editor = createLocal(storage), other = createLocal(storage);
  setRepository(editor);
  await editor.setWeekStartsOn(owner, 'monday');
  await editor.setDefaultStudyMode(owner, initial);
  await act(async () => { renderer = create(<Settings />); });
  await vi.waitFor(() => expect(renderer!.root.findAllByType(DefaultStudyModeSetting)).toHaveLength(1));
  return { storage, editor, other };
}
const button = (label: string) => renderer!.root.findAllByType('button').find(node => node.children.includes(label))!;
const click = async (label: string) => { await act(async () => { button(label).props.onClick(); }); };
const inputs = () => renderer!.root.findAllByProps({ type: 'number' });
const minutes = () => inputs().map(input => input.props.value);
function typeMinutes(focus: string, rest: string) {
  act(() => { inputs()[0].props.onChange({ target: { value: focus } }); });
  act(() => { inputs()[1].props.onChange({ target: { value: rest } }); });
}

afterEach(() => {
  act(() => renderer?.unmount());
  renderer = undefined;
  setRepository(null);
  vi.restoreAllMocks();
});

it.each([custom(40, 8), preset])('uses confirmed custom minutes from a weekday save after %j', async initial => {
  const { storage, other } = await mount(initial);
  const view = renderer!.root.findByType(DefaultStudyModeSetting);
  await other.setDefaultStudyMode(owner, custom(55, 11));
  const reads = vi.spyOn(storage, 'getItem');
  const writes = vi.spyOn(storage, 'setItem');
  await click('日曜日');
  expect(renderer!.root.findByType(DefaultStudyModeSetting)).toBe(view);
  expect(button('日曜日').props['aria-pressed']).toBe(true);
  expect(reads).toHaveBeenCalledTimes(1);
  expect(writes).toHaveBeenCalledTimes(1);
  expect((await other.getProfile(owner))?.defaultStudyMode?.value).toEqual(custom(55, 11));
  expect.soft(minutes()).toEqual(['55', '11']);
  await click('保存');
  expect((await other.getProfile(owner))?.defaultStudyMode?.value).toEqual(custom(55, 11));
});

it('stops showing an untouched custom form when the returned profile now uses a preset', async () => {
  const { other } = await mount();
  await other.setDefaultStudyMode(owner, preset);
  await click('日曜日');
  expect(minutes()).toEqual([]);
  expect(button('50分 / 10分').props['aria-pressed']).toBe(true);
});

it('keeps custom edits on a failed weekday save and retry; follows confirmed values after explicit save', async () => {
  const { other, storage } = await mount();
  typeMinutes('47', '9');
  await other.setDefaultStudyMode(owner, custom(55, 11));
  vi.spyOn(storage, 'setItem').mockImplementationOnce(() => { throw new Error('write failed'); });
  await click('日曜日');
  expect(renderer!.root.findByProps({ role: 'alert' }).children).toContain('write failed');
  expect(button('月曜日').props['aria-pressed']).toBe(true);
  expect(minutes()).toEqual(['47', '9']);
  await click('日曜日');
  expect(minutes()).toEqual(['47', '9']);
  expect((await other.getProfile(owner))?.defaultStudyMode?.value).toEqual(custom(55, 11));
  await click('保存');
  expect((await other.getProfile(owner))?.defaultStudyMode?.value).toEqual(custom(47, 9));
  await other.setDefaultStudyMode(owner, custom(37, 6));
  await click('月曜日');
  expect(minutes()).toEqual(['37', '6']);
});

it('preserves an edited blank but refreshes the untouched duration', async () => {
  const { other } = await mount();
  act(() => { inputs()[0].props.onChange({ target: { value: '' } }); });
  await other.setDefaultStudyMode(owner, custom(55, 11));
  await click('日曜日');
  expect(minutes()).toEqual(['', '11']);
  expect(button('保存').props.disabled).toBe(true);
  expect((await other.getProfile(owner))?.defaultStudyMode?.value).toEqual(custom(55, 11));
});

it('keeps the visible pair during editing even when a preset no longer carries custom minutes', async () => {
  const { other } = await mount();
  act(() => { inputs()[0].props.onChange({ target: { value: '43' } }); });
  await other.setDefaultStudyMode(owner, preset);
  await click('日曜日');
  expect(minutes()).toEqual(['43', '8']);
  expect((await other.getProfile(owner))?.defaultStudyMode?.value).toEqual(preset);
});

it('does not dismiss a pending draft on preset failure and remembers it for manual reopening', async () => {
  const { storage, other } = await mount(preset);
  await click('カスタム');
  typeMinutes('42', '9');
  vi.spyOn(storage, 'setItem').mockImplementationOnce(() => { throw new Error('preset failed'); });
  await click('25分 / 5分');
  expect(renderer!.root.findByProps({ role: 'alert' }).children).toContain('preset failed');
  expect(minutes()).toEqual(['42', '9']);
  await click('25分 / 5分');
  expect(minutes()).toEqual([]);
  expect((await other.getProfile(owner))?.defaultStudyMode?.value.pomodoro.preset).toBe('25-5');
  await click('カスタム');
  expect(minutes()).toEqual(['42', '9']);
});

it('retains edits made while saving and releases only the submitted values', async () => {
  const { other, editor } = await mount();
  const pending = deferred();
  const commit = editor.setDefaultStudyMode.bind(editor);
  vi.spyOn(editor, 'setDefaultStudyMode').mockImplementationOnce(async (user, value) => {
    await pending.promise;
    return commit(user, value);
  });
  typeMinutes('45', '9');
  await click('保存');
  expect(button('日曜日').props.disabled).toBe(true);
  expect(button('保存').props.disabled).toBe(true);
  act(() => { inputs()[0].props.onChange({ target: { value: '46' } }); });
  await act(async () => { pending.resolve(); });
  expect((await other.getProfile(owner))?.defaultStudyMode?.value).toEqual(custom(45, 9));
  expect(minutes()).toEqual(['46', '9']);
  await other.setDefaultStudyMode(owner, custom(55, 11));
  await click('日曜日');
  expect(minutes()).toEqual(['46', '11']);
});

it('retains the pair on a failed custom save and saves it only on retry', async () => {
  const { storage, other } = await mount();
  typeMinutes('42', '7');
  vi.spyOn(storage, 'setItem').mockImplementationOnce(() => { throw new Error('offline'); });
  await click('保存');
  expect(renderer!.root.findByProps({ role: 'alert' }).children).toContain('offline');
  expect(minutes()).toEqual(['42', '7']);
  expect((await other.getProfile(owner))?.defaultStudyMode?.value).toEqual(custom(40, 8));
  await click('保存');
  expect(renderer!.root.findAllByProps({ role: 'alert' })).toHaveLength(0);
  expect((await other.getProfile(owner))?.defaultStudyMode?.value).toEqual(custom(42, 7));
  await click('日曜日');
  expect(minutes()).toEqual(['42', '7']);
  expect((await other.getProfile(owner))?.weekStartsOn?.value).toBe('sunday');
});
