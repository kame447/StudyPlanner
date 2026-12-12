import { describe, expect, it } from 'vitest';
import {
  projectUserPlanningContextScopeV2,
  selectUserPlanningContextPromptRecordsV2,
  selectUserPlanningContextCandidatesV2,
} from './userPlanningContextPromptSelectionV2';
import type { UserPlanningContextRecordV1 } from './userPlanningContextTypes';

function record(
  id: string,
  kind: UserPlanningContextRecordV1['kind'],
  label: string,
  status: UserPlanningContextRecordV1['status'] = 'active',
): UserPlanningContextRecordV1 {
  return {
    id,
    ownerId: 'owner-1',
    kind,
    label,
    value: kind === 'concern' ? '苦手' : '内容',
    dateExpression: null,
    observedDate: '2026-08-29',
    resolvedDate: null,
    sourceText: `${label}について覚える`,
    sourceConversationId: 'conversation-1',
    sourceTurnId: `turn-${id}`,
    recordedAt: `2026-08-29T00:00:${id.padStart(2, '0')}.000Z`,
    status,
    origin: 'user_confirmed',
  };
}

describe('user planning context prompt selection v2', () => {
  it('projects compatibility kinds into user-facing scope classes without raw-text routing', () => {
    expect(projectUserPlanningContextScopeV2(record('1', 'study_goal', '第一志望'))).toEqual({
      type: 'global',
      key: null,
    });
    expect(projectUserPlanningContextScopeV2(record('2', 'concern', '数学'))).toEqual({
      type: 'subject',
      key: '数学',
    });
    expect(projectUserPlanningContextScopeV2(record('3', 'learning_preference', '暗記'))).toEqual({
      type: 'activity_kind',
      key: '暗記',
    });
  });

  it('keeps core context, prioritizes exact structured scope matches, and does not send every active record', () => {
    const records = [
      record('1', 'study_goal', '第一志望'),
      record('2', 'concern', '数学'),
      record('3', 'concern', '英語'),
      ...Array.from({ length: 12 }, (_, index) =>
        record(String(index + 4), 'concern', `分野${index + 1}`)),
      record('99', 'concern', '削除済み', 'revoked'),
    ];

    const selected = selectUserPlanningContextPromptRecordsV2({
      records,
      relevantScopeKeys: ['数学'],
    });

    expect(selected[0]).toMatchObject({
      id: '1',
      relevanceTier: 'core',
      scope: { type: 'global', key: null },
    });
    expect(selected.some((item) => item.id === '2')).toBe(true);
    expect(selected.find((item) => item.id === '2')).toMatchObject({
      relevanceTier: 'relevant',
      scope: { type: 'subject', key: '数学' },
    });
    expect(selected.some((item) => item.id === '99')).toBe(false);
    expect(selected.length).toBeLessThan(records.filter((item) => item.status === 'active').length);
  });
  it('shares the exact-scope candidates while keeping recent fallback exclusive to the V5 prompt policy', () => {
    const records = [
      ...Array.from({ length: 12 }, (_, index) => record(String(index + 1), 'study_goal', '志望校')),
      record('13', 'concern', '英語'),
      record('14', 'concern', '数学'),
      record('15', 'concern', '数学', 'superseded'),
      record('16', 'concern', '数学', 'revoked'),
    ];
    const strict = selectUserPlanningContextCandidatesV2({ records, relevantScopeKeys: [' 数学 '], scopePolicy: 'exact_only' });
    expect(selectUserPlanningContextCandidatesV2({ records: [
      { ...records[0], ownerId: 'other' },
      { ...records[13], origin: 'ai_inferred' }, ...records,
    ], confirmedOwnerId: 'owner-1', relevantScopeKeys: [' 数学 '], scopePolicy: 'exact_only' })).toEqual(strict);
    expect(strict.map(candidate => candidate.record.id)).toEqual([...Array.from({ length: 10 }, (_, index) => String(index + 1)), '14']);
    expect(strict[10]).toMatchObject({ record: records[13], scope: { type: 'subject', key: '数学' }, relevanceTier: 'relevant' });
    expect(selectUserPlanningContextPromptRecordsV2({ records, relevantScopeKeys: [' 数学 '] }).map(candidate => candidate.id))
      .toEqual([...strict.map(candidate => candidate.record.id), '11', '12', '13']);
  });

  it('preserves the prefiltered owner/confirmation policy without scanning the entire unscoped input', () => {
    for (const size of [20, 200]) {
      const records = [
        { ...record('foreign', 'study_goal', '志望校'), ownerId: 'other' },
        { ...record('inferred', 'study_goal', '志望校'), origin: 'ai_inferred' as const },
        record('revoked', 'study_goal', '志望校', 'revoked'),
        ...Array.from({ length: size - 3 }, (_, index) =>
          record(String(index), 'study_goal', '志望校')),
      ];
      let reads = 0;
      const counted = records.map(item => ({ ...item, get ownerId() { reads += 1; return item.ownerId; } }));
      const baseline = selectUserPlanningContextCandidatesV2({
        records: counted.filter(item => item.ownerId === 'owner-1' && item.origin === 'user_confirmed'),
        scopePolicy: 'exact_only',
      });
      expect(reads).toBe(size);
      reads = 0;
      const actual = selectUserPlanningContextCandidatesV2({ records: counted, confirmedOwnerId: 'owner-1', scopePolicy: 'exact_only' });
      expect(reads).toBe(13);
      expect(actual).toEqual(baseline);
    }
  });

  it('keeps the first ten exact matches ahead of recent unrelated memory under both policies', () => {
    const records = [
      record('1', 'concern', '英語'),
      ...Array.from({ length: 18 }, (_, index) =>
        record(String(index + 2), 'concern', '数学')),
      record('20', 'concern', '国語'),
    ];
    const expected = records.slice(1, 11).map(item => item.id);
    for (const scopePolicy of ['exact_only', 'allow_recent'] as const) {
      expect(selectUserPlanningContextCandidatesV2({ records, relevantScopeKeys: ['数学'], scopePolicy })
        .map(candidate => candidate.record.id)).toEqual(expected);
    }

    // Nine exact matches leave room for only one recent record, not four.
    const underfilled = [...records.slice(0, 10), records[19]];
    expect(selectUserPlanningContextCandidatesV2({ records: underfilled, relevantScopeKeys: ['数学'], scopePolicy: 'allow_recent' })
      .map(candidate => candidate.record.id)).toEqual([...expected.slice(0, 9), '1']);
  });

});
