import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useStudyProgressPreference } from './useStudyProgressPreference';
import { AppSettingsGeneral } from '../components/AppSettingsGeneral';
vi.mock('../features/weeklyPlanning/personalization/WeeklyPlanningPersonalizationContext', () => ({
  useWeeklyPlanningPersonalization: () => ({ weekStartsOn: 'monday', setWeekStartsOn: vi.fn(), defaultStudyMode: { mode: 'normal', pomodoro: { preset: '25-5' } }, setDefaultStudyMode: vi.fn(), resetProfile: vi.fn() }),
}));
let current: ReturnType<typeof useStudyProgressPreference>;
let renderer: ReactTestRenderer;
function Probe({ owner }: { owner?: string }) {
  current = useStudyProgressPreference(owner);
  return <AppSettingsGeneral themeMode="light" themePalette="forest" onChangeTheme={vi.fn()} onChangeThemePalette={vi.fn()}
    progressPreferences={current.preferences} onChangeProgressPreferences={current.setPreferences} progressPreferencesError={current.error} />;
}
function mount(owner?: string) { act(() => { renderer = create(<Probe owner={owner} />); }); }
afterEach(() => { act(() => renderer?.unmount()); vi.unstubAllGlobals(); });

describe('Home progress preferences', () => {
  it('defaults OFF, toggles independently in settings, persists and reloads per owner', () => {
    const values = new Map<string, string>();
    vi.stubGlobal('window', { localStorage: { getItem: (key: string) => values.get(key), setItem: (key: string, value: string) => values.set(key, value) } });
    mount('a');
    expect(current.preferences).toEqual({ includeGeneralEvents: false, includeTimetable: false });
    const inputs = () => renderer.root.findAllByType('input');
    act(() => inputs().find(item => item.props['aria-label'] === '月の主要予定を進捗に含める')!.props.onChange({ target: { checked: true } }));
    expect(current.preferences).toEqual({ includeGeneralEvents: true, includeTimetable: false });
    act(() => inputs().find(item => item.props['aria-label'] === '時間割を進捗に含める')!.props.onChange({ target: { checked: true } }));
    expect(current.preferences.includeTimetable).toBe(true);
    act(() => renderer.update(<Probe owner="b" />));
    expect(current.preferences).toEqual({ includeGeneralEvents: false, includeTimetable: false });
    act(() => renderer.update(<Probe owner="a" />));
    expect(current.preferences).toEqual({ includeGeneralEvents: true, includeTimetable: true });
    act(() => renderer.unmount()); mount('a');
    expect(inputs().every(item => item.props.checked)).toBe(true);
  });

  it('fails closed for malformed storage and failed writes, without claiming persistence', () => {
    const getItem = vi.fn(() => '{broken');
    vi.stubGlobal('window', { localStorage: { getItem, setItem: () => { throw new Error('blocked'); } } });
    mount('a');
    expect(current.preferences).toEqual({ includeGeneralEvents: false, includeTimetable: false });
    act(() => current.setPreferences({ includeGeneralEvents: true, includeTimetable: true }));
    expect(current.preferences.includeGeneralEvents).toBe(false);
    expect(renderer.root.findByProps({ role: 'alert' }).children.join('')).toContain('設定を保存できませんでした');
    getItem.mockReturnValue('{"includeGeneralEvents":"true","includeTimetable":1}');
    act(() => renderer.update(<Probe owner="b" />));
    expect(current.preferences).toEqual({ includeGeneralEvents: false, includeTimetable: false });
  });

  it('revokes callbacks across owner changes, logout, remount and return to the same owner', () => {
    const setItem = vi.fn();
    vi.stubGlobal('window', { localStorage: { getItem: () => null, setItem } });
    mount('a');
    const old = current.setPreferences;
    act(() => renderer.update(<Probe owner="b" />));
    act(() => old({ includeGeneralEvents: true, includeTimetable: true }));
    act(() => renderer.update(<Probe owner="a" />));
    act(() => old({ includeGeneralEvents: true, includeTimetable: true }));
    act(() => renderer.update(<Probe />));
    act(() => current.setPreferences({ includeGeneralEvents: true, includeTimetable: true }));
    expect(setItem).not.toHaveBeenCalled();
    act(() => renderer.unmount());
    act(() => old({ includeGeneralEvents: true, includeTimetable: true }));
    expect(setItem).not.toHaveBeenCalled();
  });

  for (const first of ['月の主要予定を進捗に含める', '時間割を進捗に含める']) {
    it('keeps the other setting after a transient read error and write retry: ' + first, () => {
      const checked = first === '月の主要予定を進捗に含める';
      const original = JSON.stringify({ includeGeneralEvents: !checked, includeTimetable: checked });
      let saved = original;
      const getItem = vi.fn(() => saved).mockImplementationOnce(() => { throw new Error('temporarily unavailable'); });
      const setItem = vi.fn((_key: string, raw: string) => { saved = raw; })
        .mockImplementationOnce(() => { throw new Error('write failed'); });
      vi.stubGlobal('window', { localStorage: { getItem, setItem } });
      mount('a');
      const choose = () => act(() => renderer.root.findByProps({ 'aria-label': first }).props.onChange({ target: { checked: true } }));
      choose();
      expect(saved).toBe(original);
      expect(renderer.root.findByProps({ role: 'alert' }).children.join('')).toContain('設定を保存できませんでした');
      choose();
      expect(JSON.parse(saved)).toEqual({ includeGeneralEvents: true, includeTimetable: true });
      expect(renderer.root.findAllByProps({ role: 'alert' })).toHaveLength(0);
      act(() => renderer.unmount());
      mount('a');
      expect(renderer.root.findAllByType('input').every(item => item.props.checked)).toBe(true);
    });
  }

  it('does not overwrite saved study progress while an initial read remains unavailable', () => {
    const original = JSON.stringify({ includeGeneralEvents: true, includeTimetable: false });
    let saved = original;
    let readable = false;
    const getItem = vi.fn(() => {
      if (!readable) throw new Error('temporarily unavailable');
      return saved;
    });
    const setItem = vi.fn((_key: string, raw: string) => { saved = raw; });
    vi.stubGlobal('window', { localStorage: { getItem, setItem } });
    mount('a');

    const checkbox = (name: string) => renderer.root.findByProps({ 'aria-label': name });
    const general = () => checkbox('月の主要予定を進捗に含める');
    const timetable = () => checkbox('時間割を進捗に含める');
    expect(general().props.checked).toBe(false);
    expect(timetable().props.checked).toBe(false);

    const enableTimetable = () => act(() => timetable().props.onChange({ target: { checked: true } }));
    enableTimetable();
    expect(setItem).not.toHaveBeenCalled();
    expect(saved).toBe(original);
    expect(timetable().props.checked).toBe(false);
    expect(renderer.root.findByProps({ role: 'alert' }).children.join('')).toContain('設定を保存できませんでした');

    readable = true;
    expect(setItem).not.toHaveBeenCalled();
    enableTimetable();
    expect(setItem).toHaveBeenCalledTimes(1);
    expect(JSON.parse(saved)).toEqual({ includeGeneralEvents: true, includeTimetable: true });
    expect(general().props.checked).toBe(true);
    expect(timetable().props.checked).toBe(true);
    expect(renderer.root.findAllByProps({ role: 'alert' })).toHaveLength(0);
  });

  it('re-reads recovered preferences before toggling after malformed JSON', () => {
    let saved = '{broken';
    const setItem = vi.fn((_key: string, raw: string) => { saved = raw; });
    vi.stubGlobal('window', { localStorage: { getItem: () => saved, setItem } });
    mount('a');

    saved = '{"includeGeneralEvents":true}';
    act(() => renderer.root.findByProps({ 'aria-label': '時間割を進捗に含める' }).props.onChange({ target: { checked: true } }));
    expect(setItem).toHaveBeenCalledTimes(1);
    expect(JSON.parse(saved)).toEqual({ includeGeneralEvents: true, includeTimetable: true });
    expect(current.error).toBeNull();
  });

  it('refuses a full preference write while the stored JSON is malformed', () => {
    const setItem = vi.fn();
    vi.stubGlobal('window', { localStorage: { getItem: () => '{broken', setItem } });
    mount('a');
    act(() => current.setPreferences({ includeGeneralEvents: true, includeTimetable: true }));
    expect(setItem).not.toHaveBeenCalled();
    expect(current.error).toContain('設定を保存できませんでした');
  });

  it.each([
    [null, false],
    ['null', false],
    ['true', false],
    ['[]', false],
    ['{"includeGeneralEvents":true,"includeTimetable":1,"legacy":true}', true],
  ] as const)('continues to accept missing and valid legacy values: %s', (input, general) => {
    const getItem = vi.fn(() => input);
    const setItem = vi.fn();
    vi.stubGlobal('window', { localStorage: { getItem, setItem } });
    mount('a');
    act(() => renderer.root.findByProps({ 'aria-label': '時間割を進捗に含める' }).props.onChange({ target: { checked: true } }));
    expect(setItem).toHaveBeenCalledTimes(1);
    expect(JSON.parse(setItem.mock.calls[0][1])).toEqual({ includeGeneralEvents: general, includeTimetable: true });
    expect(current.error).toBeNull();
  });
});
