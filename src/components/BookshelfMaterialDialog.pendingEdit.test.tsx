import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { BookshelfMaterialDialog } from './BookshelfMaterialDialog';
import { ActualMutationAdmissionError } from '../hooks/useActualMutationAdmission';
import { deferred } from '../repositories/localPersistenceConcurrency.testUtils';
import type { StudyMaterial, StudySubject } from '../types/domain';
import type { MaterialMetadataCandidate } from '../services/materialMetadataService';

const metadata = vi.hoisted(() => ({ search: vi.fn(), resolve: vi.fn() }));
vi.mock('../services/materialMetadataService', () => ({
  searchMaterialMetadata: metadata.search,
  resolveMaterialMetadataCandidate: metadata.resolve,
}));

const subject: StudySubject = { id: 'math', userId: 'owner', name: '数学', color: '#123456', createdAt: '', updatedAt: '' };
const material: StudyMaterial = {
  id: 'book', userId: 'owner', name: '教材', subjectId: subject.id, subjectName: subject.name,
  coverImageDataUrl: 'data:image/png;base64,AA==', paceEnabled: true, progressUnit: 'custom',
  progressUnitLabel: '講', createdAt: '', updatedAt: '',
};
const candidate: MaterialMetadataCandidate = { catalogEntryId: 'one', title: '選択候補', authors: [], aliases: [], pageCount: 100 };
let renderer: ReactTestRenderer;

afterEach(() => {
  act(() => renderer?.unmount());
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function mount(createNew: boolean) {
  const save = deferred<StudyMaterial>(), remove = deferred();
  const onClose = vi.fn(), onSave = vi.fn(() => save.promise), onDelete = vi.fn(() => remove.promise);
  vi.stubGlobal('window', { confirm: () => true });
  act(() => {
    renderer = create(<BookshelfMaterialDialog material={createNew ? null : material} userId="owner"
      subjects={[subject]} onSave={onSave} onDelete={onDelete} onClose={onClose} />);
  });
  act(() => renderer.root.findByProps({ 'aria-label': '教材名' }).props.onChange({ target: { value: '保存する名前' } }));
  return { save, remove, onClose, onSave, onDelete };
}

function submit() {
  act(() => { void renderer.root.findByType('form').props.onSubmit({ preventDefault() {} }); });
}

it.each(['create', 'edit', 'delete'] as const)('locks draft controls during %s but leaves dismissal available', async action => {
  const { save, remove, onClose, onSave, onDelete } = mount(action === 'create');
  const name = () => renderer.root.findByProps({ 'aria-label': '教材名' });
  expect(Boolean(name().props.disabled)).toBe(false);
  if (action === 'delete') act(() => renderer.root.findByProps({ className: 'ghost-button danger' }).props.onClick());
  else submit();
  expect(action === 'delete' ? onDelete : onSave).toHaveBeenCalledTimes(1);

  const controls = [...renderer.root.findAllByType('input'), ...renderer.root.findAllByType('select')];
  expect(controls.length).toBeGreaterThanOrEqual(action === 'create' ? 6 : 12);
  expect(controls.filter(node => !node.props.disabled).map(node => node.props['aria-label'] ?? node.props.type)).toEqual([]);
  const buttons = renderer.root.findAllByType('button');
  expect(buttons.filter(button => !button.props.disabled).map(button => button.props.children)).toEqual(['閉じる', 'キャンセル']);

  await act(async () => {
    if (action === 'delete') remove.resolve();
    else save.resolve(material);
  });
  expect(onClose).toHaveBeenCalledTimes(1);
});

it('disables late search results during submission and allows changing a refused draft', async () => {
  const { save, onClose } = mount(true);
  const results = deferred<{ results: MaterialMetadataCandidate[] }>();
  metadata.search.mockReturnValueOnce(results.promise);
  const byClass = (className: string) => renderer.root.findByProps({ className });
  act(() => byClass('field material-metadata-search-field').findByType('input').props.onChange({ target: { value: '教材' } }));
  act(() => byClass('ghost-button material-metadata-search-button').props.onClick());
  expect(metadata.search).toHaveBeenCalledTimes(1);
  submit();
  await act(async () => { results.resolve({ results: [candidate] }); });
  expect(byClass('material-metadata-result').props.disabled).toBe(true);
  expect(byClass('ghost-button material-metadata-search-button').props.disabled).toBe(true);

  await act(async () => { save.reject(new ActualMutationAdmissionError('再試行してください')); });
  expect(onClose).not.toHaveBeenCalled();
  const name = renderer.root.findByProps({ 'aria-label': '教材名' });
  expect(name.props.value).toBe('保存する名前');
  expect(Boolean(name.props.disabled)).toBe(false);
  expect(byClass('material-metadata-result').props.disabled).toBe(false);
  expect(renderer.root.findByProps({ type: 'submit' }).props.disabled).toBe(false);
  metadata.resolve.mockResolvedValueOnce(candidate);
  await act(async () => { byClass('material-metadata-result').props.onClick({ currentTarget: undefined }); });
  expect(renderer.root.findByProps({ 'aria-label': '教材名' }).props.value).toBe(candidate.title);
});

it('does not accept a title that would be lost when the pending save closes the dialog', async () => {
  const { save, onSave, onClose } = mount(false);
  submit();
  const title = () => renderer.root.findByProps({ 'aria-label': '教材名' });
  if (!title().props.disabled) {
    act(() => title().props.onChange({ target: { value: '保存完了前に入力した変更' } }));
  }
  const lastDisplayedTitle = title().props.value;
  await act(async () => { save.resolve(material); });
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(onSave).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ name: lastDisplayedTitle }), material.id, undefined);
});

it('retains the selected metadata and prevents applying the page count mid-save', async () => {
  const { save, onSave } = mount(true);
  metadata.search.mockResolvedValueOnce({ results: [candidate] });
  metadata.resolve.mockResolvedValueOnce(candidate);
  const byClass = (className: string) => renderer.root.findByProps({ className });
  act(() => byClass('field material-metadata-search-field').findByType('input').props.onChange({ target: { value: '教材' } }));
  await act(async () => { byClass('ghost-button material-metadata-search-button').props.onClick(); });
  await act(async () => { byClass('material-metadata-result').props.onClick({ currentTarget: undefined }); });
  const apply = () => renderer.root.findAllByType('button').find(button => button.props.children === 'ページ数をペース管理に使う')!;
  expect(Boolean(apply().props.disabled)).toBe(false);
  submit();
  expect(apply().props.disabled).toBe(true);
  expect(onSave).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    name: candidate.title, catalogEntryId: candidate.catalogEntryId, paceEnabled: false,
  }), undefined, undefined);
  await act(async () => { save.reject(new Error('未確認')); });
  expect(Boolean(apply().props.disabled)).toBe(false);
  expect(renderer.root.findByProps({ type: 'submit' }).props.disabled).toBe(true);
});
