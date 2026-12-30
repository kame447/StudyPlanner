import { useMaterialCreateViewport } from '../hooks/useMaterialCreateViewport';
import { useEditorMutation } from '../hooks/useEditorMutation';
import { ActualMutationAdmissionError, materialUncertainMessage, type MaterialEditBaseline } from '../hooks/useActualMutationAdmission';
import {
  useLayoutEffect,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
  type ReactNode,
} from 'react';
import { BookOpen, Image as ImageIcon, Trash2 } from 'lucide-react';
import { getMaterialUnitLabel } from '../lib/materialPace';
import { createMaterialCoverDataUrl } from '../lib/materialImage';
import { saveMaterialDetailPreferences } from '../repositories/materialDetailPreferencesRepository';
import {
  getSubjectColor,
  getSubjectStyle,
  parseOptionalNumber,
  PROGRESS_UNIT_OPTIONS,
} from './BookshelfDialogFields';
import { BookshelfMaterialSearch } from './BookshelfMaterialSearch';
import type { MaterialMetadataCandidate } from '../services/materialMetadataService';
import type {
  StudyMaterial,
  StudyMaterialDraft,
  StudyMaterialProgressUnit,
  StudySubject,
} from '../types/domain';

interface BookshelfMaterialDialogProps {
  userId: string;
  material: StudyMaterial | null;
  baseline?: MaterialEditBaseline;
  subjects: StudySubject[];
  onClose: () => void;
  onSave: (
    draft: StudyMaterialDraft,
    targetMaterialId?: string,
    baseline?: MaterialEditBaseline,
  ) => Promise<StudyMaterial>;
  onDelete: (material: StudyMaterial, baseline?: MaterialEditBaseline) => Promise<void>;
}

function catalogMeta(candidate: MaterialMetadataCandidate): string {
  return [
    candidate.authors.join(' / '),
    candidate.publisher,
    candidate.edition,
    candidate.publishedYear ? `${candidate.publishedYear}年` : '',
    candidate.isbn13 ? `ISBN ${candidate.isbn13}` : candidate.isbn10 ? `ISBN ${candidate.isbn10}` : '',
  ]
    .filter(Boolean)
    .join(' ・ ');
}

function CreationLayout({ enabled, layoutClass, children }: {
  enabled: boolean;
  layoutClass?: string;
  children: ReactNode;
}) {
  return enabled ? <div className={layoutClass}>{children}</div> : <>{children}</>;
}

export function BookshelfMaterialDialog(props: BookshelfMaterialDialogProps) {
  if (props.material && props.material.userId !== props.userId) return null;
  return <BookshelfMaterialDialogSession key={JSON.stringify([props.userId, props.material?.id ?? null])} {...props} />;
}

function BookshelfMaterialDialogSession({
  userId,
  material,
  baseline,
  subjects,
  onClose,
  onSave,
  onDelete,
}: BookshelfMaterialDialogProps) {
  const beginMutation = useEditorMutation();
  const overlayRef = useRef<HTMLDivElement | null>(null);
  useMaterialCreateViewport(overlayRef, !material);
  const [editBaseline] = useState(baseline);
  const [requiresInspection, setRequiresInspection] = useState(false);
  const firstSubject = subjects[0] ?? null;
  const [studyStatus, setStudyStatus] = useState<NonNullable<StudyMaterial['studyStatus']>>(
    material?.studyStatus ?? 'studying',
  );
  const [name, setName] = useState(material?.name ?? '');
  const nameRevision = useRef(0);
  const catalogNameRevision = useRef(0);
  const [subjectId, setSubjectId] = useState(material?.subjectId ?? firstSubject?.id ?? '');
  const [coverImageDataUrl, setCoverImageDataUrl] = useState(
    material?.coverImageDataUrl ?? '',
  );
  const [catalogCoverUrl, setCatalogCoverUrl] = useState(material?.coverImageUrl ?? '');
  const [catalogCandidate, setCatalogCandidate] = useState<MaterialMetadataCandidate | null>(null);
  const [catalogFocusRequest, setCatalogFocusRequest] = useState(0);
  const catalogSummaryRef = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (catalogFocusRequest > 0) catalogSummaryRef.current?.focus();
  }, [catalogFocusRequest]);
  const [paceEnabled, setPaceEnabled] = useState(material?.paceEnabled === true);
  const [progressUnit, setProgressUnit] = useState<StudyMaterialProgressUnit>(
    material?.progressUnit ?? 'page',
  );
  const [progressUnitLabel, setProgressUnitLabel] = useState(
    material?.progressUnitLabel ?? '',
  );
  const [totalUnits, setTotalUnits] = useState(
    material?.totalUnits !== undefined ? String(material.totalUnits) : '',
  );
  const [currentUnit, setCurrentUnit] = useState(
    material?.currentUnit !== undefined ? String(material.currentUnit) : '',
  );
  const [targetDate, setTargetDate] = useState(material?.targetDate ?? '');
  const [estimatedMinutesPerUnit, setEstimatedMinutesPerUnit] = useState(
    material?.estimatedMinutesPerUnit !== undefined
      ? String(material.estimatedMinutesPerUnit)
      : '',
  );
  const [maxUnitsPerDay, setMaxUnitsPerDay] = useState(
    material?.maxUnitsPerDay !== undefined ? String(material.maxUnitsPerDay) : '',
  );
  const [status, setStatus] = useState('');
  const [statusTone, setStatusTone] = useState<'info' | 'error'>('info');
  // The submitted snapshot is fixed. Do not accept edits that would be lost on close.
  const [isSubmitting, setIsSubmitting] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const coverRevision = useRef(0);
  // The search component allows only one catalogue resolution at a time.
  const catalogCoverRevision = useRef(0);
  const pendingPhotoRevision = useRef<number | null>(null);
  const pendingCatalogSelection = useRef(false);
  const [isResolvingCatalog, setIsResolvingCatalog] = useState(false);
  const [isProcessingPhoto, setIsProcessingPhoto] = useState(false);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; coverRevision.current += 1; };
  }, []);

  function beginCoverSelection() {
    coverRevision.current += 1;
    pendingPhotoRevision.current = null;
    setIsProcessingPhoto(false);
    return coverRevision.current;
  }
  const selectedSubject = subjects.find((subject) => subject.id === subjectId) ?? null;
  const parsedTotalUnits = parseOptionalNumber(totalUnits);
  const unitLabel =
    progressUnit === 'custom'
      ? progressUnitLabel.trim() || '単位'
      : getMaterialUnitLabel({ progressUnit });
  const canSave = name.trim().length > 0 && Boolean(selectedSubject) && !isSubmitting && !requiresInspection && !isProcessingPhoto && !isResolvingCatalog;
  const coverPreviewSource = coverImageDataUrl || catalogCoverUrl;
  const coverPreview = (
    <div
      className="bookshelf-cover-preview"
      style={getSubjectStyle(getSubjectColor(selectedSubject))}
    >
      {coverPreviewSource ? (
        <img src={coverPreviewSource} alt={name.trim() || '教材写真'} />
      ) : (
        <ImageIcon aria-hidden="true" size={34} strokeWidth={1.7} />
      )}
    </div>
  );

  async function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];

    if (!file || !mounted.current) {
      return;
    }

    // Clear this selection immediately; an older completion must not clear a newer input.
    event.target.value = '';
    const revision = beginCoverSelection();
    pendingPhotoRevision.current = revision;
    setIsProcessingPhoto(true);
    setStatus('画像を処理しています...');
    setStatusTone('info');

    try {
      const nextDataUrl = await createMaterialCoverDataUrl(file);
      if (!mounted.current || coverRevision.current !== revision) return;
      setCoverImageDataUrl(nextDataUrl);
      setCatalogCoverUrl('');
      setStatus('写真を読み込みました。保存すると反映されます。');
      setStatusTone('info');
    } catch (error) {
      if (!mounted.current || coverRevision.current !== revision) return;
      setStatus(error instanceof Error ? error.message : '写真を読み込めませんでした。');
      setStatusTone('error');
    } finally {
      if (mounted.current && pendingPhotoRevision.current === revision) {
        pendingPhotoRevision.current = null;
        setIsProcessingPhoto(false);
      }
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (!canSave || !selectedSubject || pendingPhotoRevision.current !== null || pendingCatalogSelection.current) {
      return;
    }

    const operation = beginMutation();
    if (!operation) return;
    setIsSubmitting(true);
    try {
      const nextCurrentUnit = parseOptionalNumber(currentUnit);
      const savedMaterial = await onSave(
        {
          userId,
          name,
          subjectId: selectedSubject.id,
          subjectName: selectedSubject.name,
          color: selectedSubject.color,
          coverImageUrl: catalogCoverUrl || undefined,
          coverImageDataUrl: coverImageDataUrl || undefined,
          catalogEntryId: catalogCandidate?.catalogEntryId ?? material?.catalogEntryId,
          catalogTitle: catalogCandidate?.title ?? material?.catalogTitle,
          catalogIsbn10: catalogCandidate?.isbn10 ?? material?.catalogIsbn10,
          catalogIsbn13: catalogCandidate?.isbn13 ?? material?.catalogIsbn13,
          aliases: catalogCandidate?.aliases ?? material?.aliases ?? [],
          status: material?.status ?? 'active',
          studyStatus,
          paceEnabled,
          progressUnit,
          progressUnitLabel:
            progressUnit === 'custom' ? progressUnitLabel.trim() : undefined,
          totalUnits: parsedTotalUnits,
          currentUnit:
            nextCurrentUnit !== undefined && parsedTotalUnits !== undefined
              ? Math.min(nextCurrentUnit, parsedTotalUnits)
              : nextCurrentUnit,
          targetDate: targetDate || undefined,
          estimatedMinutesPerUnit: parseOptionalNumber(estimatedMinutesPerUnit),
          maxUnitsPerDay: parseOptionalNumber(maxUnitsPerDay),
        },
        material?.id,
        editBaseline,
      );

      if (!material && catalogCandidate?.tableOfContents?.length) {
        saveMaterialDetailPreferences(userId, savedMaterial.id, {
          structureEnabled: true,
          structureVisible: true,
          favorite: false,
          structureItems: catalogCandidate.tableOfContents.map((title, index) => ({
            id: `catalog-toc-${index + 1}`,
            title,
          })),
        });
      }

      if (operation.isCurrent()) onClose();
    } catch (error) {
      if (!operation.isCurrent()) return;
      const uncertain = !(error instanceof ActualMutationAdmissionError);
      setRequiresInspection(uncertain);
      setStatus(`${error instanceof Error ? error.message : '教材を保存できませんでした。'}${uncertain ? ` ${materialUncertainMessage}` : ''}`);
      setStatusTone('error');
    } finally {
      if (operation.finish()) setIsSubmitting(false);
    }
  }

  async function handleDelete() {
    if (!material || isSubmitting || requiresInspection) {
      return;
    }

    const operation = beginMutation();
    if (!operation) return;
    const confirmed = window.confirm(`${material.name} を削除しますか？`);
    if (!confirmed) {
      operation.finish();
      return;
    }

    setIsSubmitting(true);
    try {
      await onDelete(material, editBaseline);
      if (operation.isCurrent()) onClose();
    } catch (error) {
      if (!operation.isCurrent()) return;
      const uncertain = !(error instanceof ActualMutationAdmissionError);
      setRequiresInspection(uncertain);
      setStatus(`${error instanceof Error ? error.message : '教材を削除できませんでした。'}${uncertain ? ` ${materialUncertainMessage}` : ''}`);
      setStatusTone('error');
    } finally {
      if (operation.finish()) setIsSubmitting(false);
    }
  }

  function applyCatalogPageCount() {
    if (!catalogCandidate?.pageCount) return;
    setPaceEnabled(true);
    setProgressUnit('page');
    setProgressUnitLabel('');
    setTotalUnits(String(catalogCandidate.pageCount));
    setStatus(`${catalogCandidate.pageCount}ページを教材の総量へ反映しました。`);
    setStatusTone('info');
  }

  return (
    <div ref={overlayRef} className="overlay modal-overlay" onClick={onClose}>
      <form
        className={`modal-card bookshelf-modal${material ? '' : ' material-create-dialog'}`}
        role={material ? undefined : 'dialog'}
        aria-modal={material ? undefined : true}
        aria-label={material ? undefined : '教材を追加'}
        onClick={(event) => event.stopPropagation()}
        onSubmit={handleSubmit}
      >
        <div className={material ? 'section-stack' : 'material-create-layout'}>
          <div className="section-header">
            <div>
              <h2>{material ? '教材を編集' : '教材を追加'}</h2>
            </div>
            <button className="ghost-button" onClick={onClose} type="button">
              閉じる
            </button>
          </div>

          <CreationLayout enabled={!material} layoutClass="material-create-body">
            {subjects.length === 0 ? (
              <p className="inline-error">
                教材を追加する前に教科を1つ作成してください。
              </p>
            ) : null}

            {!material ? (
              <BookshelfMaterialSearch
                compact
                disabled={isSubmitting}
                onSelectionFocusReturn={() => setCatalogFocusRequest(request => request + 1)}
                onSelectionPendingChange={(pending) => {
                  pendingCatalogSelection.current = pending;
                  setIsResolvingCatalog(pending);
                  if (pending) {
                    catalogNameRevision.current = nameRevision.current;
                    catalogCoverRevision.current = beginCoverSelection();
                    setStatus('');
                  }
                }}
                onSelect={(candidate) => {
                  setCatalogCandidate(candidate);
                  // A later typed name takes precedence over this delayed selection.
                  if (nameRevision.current === catalogNameRevision.current) {
                    setName(candidate.title);
                  }
                  // Metadata remains selected even when a later custom photo wins.
                  if (coverRevision.current === catalogCoverRevision.current) {
                    setCatalogCoverUrl(candidate.coverImageUrl ?? '');
                    setCoverImageDataUrl('');
                    setStatus('');
                    setStatusTone('info');
                  }
                }}
              />
            ) : null}

            {material?.catalogEntryId ? (
              <p className="detail-note">
                教材DBに紐付け済み
                {material.catalogTitle ? ` ・ ${material.catalogTitle}` : ''}
                {material.catalogIsbn13
                  ? ` ・ ISBN ${material.catalogIsbn13}`
                  : material.catalogIsbn10
                    ? ` ・ ISBN ${material.catalogIsbn10}`
                    : ''}
              </p>
            ) : null}

            {catalogCandidate ? (
              <section aria-label="選択した教材の情報">
                <details className="material-create-catalog">
                  <summary ref={catalogSummaryRef}>書誌・目次を確認{catalogCandidate.tableOfContents?.length ? `（目次${catalogCandidate.tableOfContents.length}項目）` : ''}</summary>
                  <div className="material-metadata-selected">
                    <div className="material-metadata-selected-cover" aria-hidden="true">
                      {catalogCandidate.coverImageUrl ? (
                        <img src={catalogCandidate.coverImageUrl} alt="" />
                      ) : (
                        <BookOpen size={30} strokeWidth={1.7} />
                      )}
                    </div>
                    <div className="material-metadata-selected-copy">
                      <strong>{catalogCandidate.title}</strong>
                      {catalogMeta(catalogCandidate) ? <small>{catalogMeta(catalogCandidate)}</small> : null}
                      {catalogCandidate.pageCount ? (
                        <p>{catalogCandidate.pageCount}ページ</p>
                      ) : (
                        <p className="detail-note">総ページ数は取得できませんでした。</p>
                      )}
                      <div className="material-metadata-selected-actions">
                        {catalogCandidate.pageCount ? (
                          <button className="ghost-button" disabled={isSubmitting} onClick={applyCatalogPageCount} type="button">
                            ページ数をペース管理に使う
                          </button>
                        ) : null}
                      </div>
                    </div>
                    {catalogCandidate.tableOfContents?.length ? (
                      <div className="material-metadata-toc">
                        <strong>取得できた教材構成</strong>
                        <ul>
                          {catalogCandidate.tableOfContents.slice(0, 10).map((title, index) => (
                            <li key={`${title}-${index}`}>{title}</li>
                          ))}
                        </ul>
                        {catalogCandidate.tableOfContents.length > 10 ? (
                          <small>ほか {catalogCandidate.tableOfContents.length - 10} 項目</small>
                        ) : null}
                        <p className="detail-note">
                          保存すると目次の初期項目として使います。あとから非表示・編集できます。
                        </p>
                      </div>
                    ) : null}
                  </div>
                </details>
              </section>
            ) : null}

            <div className="bookshelf-material-edit-grid">
              {material ? coverPreview : null}

              <div className="section-stack">
                <CreationLayout enabled={!material} layoutClass="material-create-fields">
                  <label className="field">
                    <span>教材名{!material ? <small className="material-create-required" aria-hidden="true">必須</small> : null}</span>
                    <input
                      disabled={isSubmitting}
                      aria-label="教材名"
                      aria-required={!material || undefined}
                      value={name}
                      onChange={(event) => {
                        nameRevision.current += 1;
                        setName(event.target.value);
                      }}
                      placeholder="黄色チャート"
                    />
                  </label>

                  <label className="field">
                    <span>教科{!material ? <small className="material-create-required" aria-hidden="true">必須</small> : null}</span>
                    <select
                      disabled={isSubmitting}
                      aria-label="教科"
                      aria-required={!material || undefined}
                      value={subjectId}
                      onChange={(event) => setSubjectId(event.target.value)}
                    >
                      {subjects.map((subject) => (
                        <option key={subject.id} value={subject.id}>
                          {subject.name}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="field">
                    <span>学習状態</span>
                    <select
                      disabled={isSubmitting}
                      aria-label="学習状態"
                      value={studyStatus}
                      onChange={(event) => setStudyStatus(event.target.value === 'completed' ? 'completed' : 'studying')}
                    >
                      <option value="studying">学習中</option>
                      <option value="completed">学習済み</option>
                    </select>
                  </label>

                </CreationLayout>
                <CreationLayout enabled={!material} layoutClass="material-create-cover">
                  {!material ? coverPreview : null}
                  <CreationLayout enabled={!material}>
                    <div className="row-actions">
                      <button
                        disabled={isSubmitting}
                        className="ghost-button"
                        onClick={() => fileInputRef.current?.click()}
                        type="button"
                      >
                        写真を選ぶ
                      </button>
                      {coverPreviewSource ? (
                        <button
                          disabled={isSubmitting}
                          className="ghost-button"
                          onClick={() => {
                            beginCoverSelection();
                            setStatus('');
                            setStatusTone('info');
                            setCoverImageDataUrl('');
                            setCatalogCoverUrl('');
                          }}
                          type="button"
                        >
                          写真を外す
                        </button>
                      ) : null}
                      <input
                        disabled={isSubmitting}
                        ref={fileInputRef}
                        className="hidden-file-input"
                        accept="image/jpeg,image/png,image/webp"
                        onChange={handleFileChange}
                        type="file"
                      />
                    </div>
                    <p className="detail-note">
                      {material ? '対応形式: JPEG / PNG / WebP' : '表紙は任意 · JPEG / PNG / WebP'}
                    </p>
                  </CreationLayout>
                </CreationLayout>
              </div>
            </div>

            <section className="material-pace-settings">
              <label className="material-pace-toggle">
                <input
                  disabled={isSubmitting}
                  checked={paceEnabled}
                  onChange={(event) => setPaceEnabled(event.target.checked)}
                  type="checkbox"
                />
                <span>
                  <strong>教材ペース管理を使う</strong>
                </span>
              </label>

              {paceEnabled ? (
                <div className="material-pace-form-grid">
                  <label className="field">
                    <span>単位</span>
                    <select
                      disabled={isSubmitting}
                      value={progressUnit}
                      onChange={(event) =>
                        setProgressUnit(event.target.value as StudyMaterialProgressUnit)
                      }
                    >
                      {PROGRESS_UNIT_OPTIONS.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  </label>

                  {progressUnit === 'custom' ? (
                    <label className="field">
                      <span>単位名</span>
                      <input
                        disabled={isSubmitting}
                        value={progressUnitLabel}
                        onChange={(event) => setProgressUnitLabel(event.target.value)}
                        placeholder="例: レッスン"
                      />
                    </label>
                  ) : null}

                  <label className="field">
                    <span>総量</span>
                    <input
                      disabled={isSubmitting}
                      min="0"
                      step="1"
                      value={totalUnits}
                      onChange={(event) => setTotalUnits(event.target.value)}
                      placeholder={`例: 300${unitLabel}`}
                      type="number"
                    />
                  </label>

                  <label className="field">
                    <span>現在位置</span>
                    <input
                      disabled={isSubmitting}
                      max={parsedTotalUnits ?? undefined}
                      min="0"
                      step="1"
                      value={currentUnit}
                      onChange={(event) => setCurrentUnit(event.target.value)}
                      placeholder={`例: 45${unitLabel}`}
                      type="number"
                    />
                  </label>

                  <label className="field">
                    <span>目標日</span>
                    <input
                      disabled={isSubmitting}
                      value={targetDate}
                      onChange={(event) => setTargetDate(event.target.value)}
                      type="date"
                    />
                  </label>

                  <label className="field">
                    <span>1単位あたりの目安時間</span>
                    <input
                      disabled={isSubmitting}
                      min="0"
                      step="1"
                      value={estimatedMinutesPerUnit}
                      onChange={(event) => setEstimatedMinutesPerUnit(event.target.value)}
                      placeholder="分"
                      type="number"
                    />
                  </label>

                  <label className="field">
                    <span>1日の最大量</span>
                    <input
                      disabled={isSubmitting}
                      min="0"
                      step="1"
                      value={maxUnitsPerDay}
                      onChange={(event) => setMaxUnitsPerDay(event.target.value)}
                      placeholder="任意"
                      type="number"
                    />
                  </label>
                </div>
              ) : null}
            </section>

            {!material && status ? (
              <p role={statusTone === 'error' ? 'alert' : 'status'} className={statusTone === 'error' ? 'inline-error' : 'inline-note'}>
                {status}
              </p>
            ) : null}
          </CreationLayout>
          <div className={material ? 'row-actions' : 'material-create-footer'}>
            <button className="primary-button" disabled={!canSave} type="submit">
              保存
            </button>
            <button className="ghost-button" onClick={onClose} type="button">
              キャンセル
            </button>
            {material ? (
              <button
                className="ghost-button danger"
                disabled={isSubmitting || requiresInspection}
                onClick={() => void handleDelete()}
                type="button"
              >
                <Trash2 aria-hidden="true" size={18} strokeWidth={1.9} />
                削除
              </button>
            ) : null}
            {material && status ? (
              <span className={statusTone === 'error' ? 'inline-error' : 'inline-note'}>
                {status}
              </span>
            ) : null}
          </div>
        </div>
      </form>
    </div>
  );
}
