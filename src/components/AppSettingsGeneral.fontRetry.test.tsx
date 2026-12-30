import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { useThemePreference } from '../hooks/useThemePreference';
import { resetWebFontStylesheetsForTest, type FontPreset } from '../lib/fontPreset';
import { AppSettingsGeneral } from './AppSettingsGeneral';

const key = 'study-planner-font-preset';
const selected = 'noto-sans-jp';
let renderer: ReactTestRenderer;
function Settings() {
  const theme = useThemePreference();
  return <AppSettingsGeneral themeMode={theme.themeMode} themePalette={theme.themePalette}
    onChangeTheme={theme.setThemeMode} onChangeThemePalette={theme.setThemePalette}
    fontPreset={theme.fontPreset} onChangeFontPreset={theme.setFontPreset} fontError={theme.fontError} />;
}
class Link extends EventTarget {
  dataset: Record<string, string> = {};
  remove() {}
  finish(kind: 'load' | 'error') { this.dispatchEvent(new Event(kind)); }
}
async function openPicker() {
  const links: Link[] = [];
  const values = new Map<string, string>();
  const setItem = vi.fn((name: string, value: string) => { values.set(name, value); });
  vi.stubGlobal('window', { localStorage: { getItem: (name: string) => values.get(name) ?? null, setItem } });
  vi.stubGlobal('document', {
    documentElement: { dataset: {}, style: { setProperty: vi.fn() } },
    createElement: () => new Link(), head: { append: (link: Link) => links.push(link) },
  });
  await act(async () => { renderer = create(<Settings />); });
  expect(links).toHaveLength(0);
  await act(async () => { renderer.root.findByProps({ 'aria-controls': 'settings-font-options' }).props.onClick(); });
  expect(links).toHaveLength(3);
  return { links, values, setItem };
}
const pick = async (font: FontPreset) => {
  await act(async () => { renderer.root.findByProps({ 'data-font-option': font }).props.onClick(); });
};
const settlePreview = async (links: Link[]) => {
  await act(async () => {
    for (const link of links) link.finish(link.dataset.fontPreset === selected ? 'error' : 'load');
  });
};
const alerts = () => renderer.root.findAllByProps({ role: 'alert' }).map(node => node.children.join(''));
const notes = () => renderer.root.findAllByProps({ className: 'font-preset-note' });
afterEach(() => {
  act(() => renderer?.unmount());
  resetWebFontStylesheetsForTest();
  vi.unstubAllGlobals();
});

it.each([true, false])('retries only the selected failed face on explicit reselection, storage failed: %s', async blocked => {
  const { links, values, setItem } = await openPicker();
  if (blocked) setItem.mockImplementationOnce(() => { throw new Error('storage full'); });
  await pick(selected);
  expect(links).toHaveLength(3);
  await settlePreview(links);
  expect(values.get(key)).toBe(blocked ? undefined : selected);
  expect(alerts()[0]).toContain(blocked ? 'フォント設定を保存できませんでした' : 'フォントを読み込めませんでした');
  expect(notes()).toHaveLength(1);
  await pick(selected);
  expect(values.get(key)).toBe(selected);
  expect(links.slice(3).map(link => link.dataset.fontPreset)).toEqual([selected]);
  await pick(selected);
  expect(links).toHaveLength(4);
  await act(async () => { links[3].finish('load'); });
  expect(alerts()).toEqual([]);
  expect(notes()).toHaveLength(0);
  await pick(selected);
  expect(links).toHaveLength(4);
});

it('keeps a failed comparison warning until the other failed face also recovers', async () => {
  const { links } = await openPicker();
  await pick(selected);
  await act(async () => {
    for (const link of links) link.finish(link.dataset.fontPreset === 'biz-udpgothic' ? 'load' : 'error');
  });
  await pick(selected);
  expect(links.slice(3).map(link => link.dataset.fontPreset)).toEqual([selected]);
  await act(async () => { links[3].finish('load'); });
  expect(alerts()).toEqual([]);
  expect(notes()).toHaveLength(1);
  await pick('m-plus-rounded-1c');
  expect(links.slice(4).map(link => link.dataset.fontPreset)).toEqual(['m-plus-rounded-1c']);
  await act(async () => { links[4].finish('load'); });
  expect(notes()).toHaveLength(0);
});

it('does not apply a late failure to the system choice or redownload an unrelated face', async () => {
  const { links, values } = await openPicker();
  await pick(selected);
  await pick('system');
  await settlePreview(links);
  expect(links).toHaveLength(3);
  expect(values.get(key)).toBe('system');
  expect(alerts()).toEqual([]);
  expect(notes()).toHaveLength(1);
});

it('retains the write error when the face recovers before storage does', async () => {
  const { links, values, setItem } = await openPicker();
  const deny = () => { throw new Error('storage full'); };
  setItem.mockImplementationOnce(deny).mockImplementationOnce(deny);
  await pick(selected);
  await settlePreview(links);
  await pick(selected);
  expect(links).toHaveLength(4);
  await act(async () => { links[3].finish('load'); });
  expect(values.has(key)).toBe(false);
  expect(alerts()[0]).toContain('フォント設定を保存できませんでした');
  expect(notes()).toHaveLength(0);
  await pick(selected);
  expect(links).toHaveLength(4);
  expect(values.get(key)).toBe(selected);
  expect(alerts()).toEqual([]);
});

it('does not mask a second request failure after storage recovers', async () => {
  const { links, values, setItem } = await openPicker();
  setItem.mockImplementationOnce(() => { throw new Error('storage full'); });
  await pick(selected);
  await settlePreview(links);
  await pick(selected);
  expect(links).toHaveLength(4);
  await act(async () => { links[3].finish('error'); });
  expect(alerts()[0]).toContain('フォントを読み込めませんでした');
  expect(values.get(key)).toBe(selected);
  expect(notes()).toHaveLength(1);
  await pick(selected);
  expect(links).toHaveLength(5);
  await act(async () => { links[4].finish('load'); });
  expect(alerts()).toEqual([]);
  expect(notes()).toHaveLength(0);
});

it('keeps an in-flight comparison from restoring a stale warning after recovery', async () => {
  const { links } = await openPicker();
  const selectedLink = links.find(link => link.dataset.fontPreset === selected)!;
  await pick(selected);
  await act(async () => { selectedLink.finish('error'); });
  expect(alerts()[0]).toContain('フォントを読み込めませんでした');
  await pick(selected);
  expect(links).toHaveLength(4);
  await act(async () => { links[3].finish('load'); });
  await act(async () => { for (const link of links.slice(0, 3)) if (link !== selectedLink) link.finish('load'); });
  expect(alerts()).toEqual([]);
  expect(notes()).toHaveLength(0);
});
