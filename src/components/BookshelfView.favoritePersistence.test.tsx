import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BookshelfView } from './BookshelfView';
import { getDefaultMaterialDetailPreferences } from '../lib/bookshelfMaterialDetails';
import { actual, MemoryStorage } from '../repositories/localPersistenceConcurrency.testUtils';
import { saveMaterialDetailPreferences } from '../repositories/materialDetailPreferencesRepository';
import type { StudyMaterial } from '../types/domain';

const key = 'studyplanner:material-detail:v1:owner:book';
const material: StudyMaterial = {
  id: 'book', userId: 'owner', name: '単語', subjectId: 'english', subjectName: '英語',
  createdAt: '2026-12-15T00:00:00.000Z', updatedAt: '2026-12-15T00:00:00.000Z',
};
const saved = {
  ...getDefaultMaterialDetailPreferences(),
  structureEnabled: true,
  structureItems: [{ id: 'unit', title: '第1章', children: [{ id: 'part', title: '第1節' }] }],
};
let storage: MemoryStorage;
let view: ReactTestRenderer | undefined;

beforeEach(() => {
  storage = new MemoryStorage();
  vi.stubGlobal('window', { localStorage: storage });
  vi.stubGlobal('localStorage', storage);
  expect(saveMaterialDetailPreferences('owner', 'book', saved)).toBe(true);
});
afterEach(() => {
  act(() => view?.unmount());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function mount(materials = [material], actuals: ReturnType<typeof actual>[] = []) {
  act(() => {
    view = create(<BookshelfView userId="owner" subjects={[]} materials={materials} plans={[]} actuals={actuals}
      onSaveSubject={vi.fn()} onDeleteSubject={vi.fn()} onCaptureMaterialBaseline={vi.fn()}
      onSaveMaterial={vi.fn()} onDeleteMaterial={vi.fn()} onAddMaterialToPlan={vi.fn()} />);
  });
}
function openManager() {
  const edit = view!.root.findAllByType('button').find(node => node.props.children === '編集')!;
  act(() => edit.props.onClick());
}
function toggle() {
  const manager = view!.root.findByProps({ className: 'bookshelf-favorite-manager-list' });
  const row = manager.findAllByType('button').find(node => node.findByType('strong').children.includes(material.name))!;
  act(() => row.props.onClick());
}
const alerts = () => view!.root.findAllByProps({ role: 'alert' });
const cards = () => view!.root.findAllByProps({ className: 'bookshelf-featured-card' })
  .map(card => card.props['data-motion-key']);

it('moves the saved favorite ahead of tied same-name books, not an orphan ID match', () => {
  const same = { ...material, name: '共通' };
  const legacy = actual({ materialId: null, materialName: '　共通 ' });
  const stale = actual({ materialId: 'removed', materialName: material.name });
  mount([material, ...['a', 'b', 'c'].map(id => ({ ...same, id }))], [legacy, legacy, stale, stale, stale]);
  expect(cards()).toEqual(['featured:a', 'featured:b', 'featured:c']);
  openManager();
  toggle();
  expect(cards()).toEqual(['featured:book', 'featured:a', 'featured:b']);
  toggle();
  expect(cards()).toEqual(['featured:a', 'featured:b', 'featured:c']);
  expect(storage.getItem(key)).toBe(JSON.stringify(saved));
});

it('changes only favorite, preserving a newer outline and unrecognized fields saved after render', () => {
  mount();
  openManager();
  const updated = { ...saved, structureItems: [{ id: 'new', title: '次章', hint: 4 }], custom: 7 };
  storage.setItem(key, JSON.stringify(updated));
  toggle();
  expect(JSON.parse(storage.getItem(key)!)).toEqual({ ...updated, favorite: true });
  expect(alerts()).toHaveLength(0);
});

it('does not write if the latest preferences cannot be read, even when setItem would succeed', () => {
  mount();
  openManager();
  const read = vi.spyOn(storage, 'getItem').mockImplementation(() => { throw new DOMException('Denied', 'SecurityError'); });
  const write = vi.spyOn(storage, 'setItem');
  toggle();
  expect(write).not.toHaveBeenCalled();
  expect(alerts()).toHaveLength(1);
  read.mockRestore();
  toggle();
  expect(alerts()).toHaveLength(0);
  expect(storage.getItem(key)).toBe(JSON.stringify({ ...saved, favorite: true }));
});

it('renders when storage access is denied, then preserves the existing chapters on retry', () => {
  vi.stubGlobal('window', { get localStorage() { throw new DOMException('Denied', 'SecurityError'); } });
  mount();
  openManager();
  toggle();
  expect(alerts()).toHaveLength(1);
  expect(storage.getItem(key)).toBe(JSON.stringify(saved));
  vi.stubGlobal('window', { localStorage: storage });
  toggle();
  expect(alerts()).toHaveLength(0);
  expect(storage.getItem(key)).toBe(JSON.stringify({ ...saved, favorite: true }));
});

it.each([null, 'null', '[]', 'not-json'])('does not restore a deleted entry or replace an invalid value (%j)', raw => {
  mount();
  openManager();
  if (raw === null) storage.removeItem(key);
  else storage.setItem(key, raw);
  toggle();
  expect(storage.getItem(key)).toBe(raw);
  expect(alerts()).toHaveLength(1);
});

it('lets first-time users save a favorite with the normal defaults', () => {
  storage.removeItem(key);
  mount();
  openManager();
  toggle();
  expect(storage.getItem(key)).toBe(JSON.stringify({ ...getDefaultMaterialDetailPreferences(), favorite: true }));
});

it('keeps the menu open after a failed write and closes it only after saving', () => {
  mount();
  const open = view!.root.findAllByProps({ 'aria-label': '単語のメニュー' })[0];
  act(() => open.props.onClick({ stopPropagation: vi.fn() }));
  const choose = () => {
    const add = view!.root.findAllByType('button').find(node => node.children.includes('よく使う教材に追加'))!;
    act(() => add.props.onClick());
  };
  const write = vi.spyOn(storage, 'setItem').mockImplementation(() => { throw new DOMException('Full', 'QuotaExceededError'); });
  choose();
  expect(alerts()).toHaveLength(1);
  expect(storage.getItem(key)).toBe(JSON.stringify(saved));
  write.mockRestore();
  choose();
  expect(view!.root.findAllByProps({ className: 'bookshelf-action-sheet' })).toHaveLength(0);
  expect(alerts()).toHaveLength(0);
  expect(storage.getItem(key)).toBe(JSON.stringify({ ...saved, favorite: true }));
});
