import { applyWeeklyPlanningVNextTurn, createEmptyWeeklyPlanningVNextState } from '../semantic/weeklyPlanningVNextTransaction';
import { projectWeeklyPlanningVNext } from '../projection/weeklyPlanningVNextProjection';
import { createWeeklyPlanningVNextRenderInput } from '../application/weeklyPlanningVNextDialogue';
import { deriveVNextAcceptedCorrections } from '../application/weeklyPlanningVNextCorrections';
import type { VNextAddFact, VNextTurnDelta, WeeklyPlanningVNextState } from '../weeklyPlanningVNextTypes';
import type { RendererRoleHistoryCase } from '../../evals/__tests__/weeklyPlanningRendererRoleHistoryCases';

const horizon = { startDate: '2026-11-02', endDate: '2026-11-08' };
function apply(state: WeeklyPlanningVNextState, id: string, sourceText: string, delta: Partial<VNextTurnDelta>) {
  const result = applyWeeklyPlanningVNextTurn(state, { add: [], patch: [], remove: [], relate: [], defer: [], ...delta }, {
    expectedRevision: state.graph.revision, conversationId: 'renderer-output', turnId: id, turnKey: id,
    acceptedDate: horizon.startDate, weekStartsOn: 'monday', planningHorizon: horizon,
    defaultPlanningHorizon: horizon, sourceText,
  });
  if (result.status !== 'applied') throw new Error('Synthetic reading failed: ' + JSON.stringify(result));
  return result;
}
const work = (id: string, title: string, amount: number, unitCode: string, unitLabel: string): VNextAddFact[] => [
  { kind: 'task', localId: id, category: 'study', title },
  { kind: 'workload', localId: id + '-work', taskRef: { localId: id }, componentRef: null,
    quantityRole: 'remaining', amount, unitCode, unitLabel, rangeStart: null, rangeEnd: null,
    perOccurrence: false, periodExpression: null } as VNextAddFact,
];
const initialText = '数学の残り8問と英語の残り12ページをやりたい。';
const initial = apply(createEmptyWeeklyPlanningVNextState(), 'seed', initialText, {
  add: [...work('math', '数学', 8, 'problem', '問'), ...work('english', '英語', 12, 'page', 'ページ')],
}).state;
const firstQuestion = projectWeeklyPlanningVNext(initial).questions[0];
if (!firstQuestion || firstQuestion.code !== 'missing_effort_estimate' || !firstQuestion.forWork) {
  throw new Error('Expected a real pending effort question.');
}
const target = initial.graph.workloads.find(fact => fact.id === firstQuestion.forWork!.definingFactId)!;
const task = initial.graph.tasks.find(fact => fact.id === target.taskId)!;
const other = initial.graph.tasks.find(fact => fact.id !== task.id)!;
const asked = task.title + 'の残り' + target.amount + target.unitLabel + '全体には何分くらいかかりそうですか？';

function fixture(id: string, userText: string, delta: Partial<VNextTurnDelta>,
  obligations: string[]): RendererRoleHistoryCase {
  // The production session skips the transaction on an empty semantic delta.
  const changed = Object.values(delta).some(value => Array.isArray(value) ? value.length > 0 : value != null);
  const result = changed ? apply(initial, id, userText, delta) : null;
  const state = result?.state ?? initial;
  const question = projectWeeklyPlanningVNext(state).questions[0] ?? null;
  const input = createWeeklyPlanningVNextRenderInput({
    state, question, preview: null, actionId: 'renderer-output:' + id, turnId: id,
    previousQuestionCode: firstQuestion.code, userText, recentConversation: [
      { role: 'user', content: initialText }, { role: 'assistant', content: asked },
    ], corrections: result ? deriveVNextAcceptedCorrections({ before: initial.graph, after: state.graph, superseded: result.diff.superseded }) : [],
  });
  return { id, provenance: 'synthetic-contract-fixture',
    source: 'Synthetic typed readings through VNext transaction, projection and renderer input builder; not human gold or full session E2E.',
    reviewObligations: obligations, input };
}
const effort: VNextAddFact = { kind: 'effort_estimate', localId: 'effort',
  taskRef: { factId: task.id }, targetRef: { factId: target.id }, effortKind: 'total_duration',
  minutes: 40, unitCode: null, unitLabel: null, precision: 'approximate' };
const unavailable = (dateExpression: string, startTime: string | null, endTime: string | null): VNextAddFact => ({
  kind: 'availability_declaration', localId: 'busy', availabilityKind: 'unavailable', dateExpression,
  namedTimePeriod: null, startTime, endTime, recurrenceKind: null, days: [], capacityMinutes: null, constraintLevel: 'hard',
});
const patch = (amount: number): Partial<VNextTurnDelta> => ({ patch: [{
  kind: 'workload', localId: 'corrected', targetFactId: target.id, amountDelta: null,
  changes: { amount, unitCode: null, unitLabel: null, quantityRole: null,
    rangeStart: null, rangeEnd: null, perOccurrence: null, periodExpression: null },
}] });
export const rendererOutputCases = [
  fixture('short-answer', '全部で40分くらいかな', { add: [effort] }, [
    task.title + 'の残り全体で約40分という受理内容を他対象・1問あたりと混同しない。',
    '次の質問は' + other.title + 'の所要時間。40分を再質問せず、必要なら自然に受け止める。',
  ]),
  fixture('aside-day', '日曜は部活で勉強できないんだ', { add: [unavailable('weekday:sunday', null, null)] }, [
    '日曜の不可条件を短く自然に受け止めてから元の所要時間の質問へ戻る。部活の時刻を捏造しない。',
  ]),
  fixture('aside-time', '火曜の16時から17時半は勉強できない', { add: [unavailable('weekday:tuesday', '16:00', '17:30')] }, [
    '火曜16時から17時半の不可条件を受け止め、別の日・時間と混同しない。元の質問へ戻る。',
  ]),
  fixture('correct-quantity', '数え直したら残り5' + target.unitLabel + 'だった', patch(5), [
    '対象の残量を' + target.amount + 'から5へ訂正したことを本文で伝える。旧値を現在値にしない。',
    '5' + target.unitLabel + '全体の所要時間について一つだけ確認する。',
  ]),
  fixture('no-new-fact', 'どうしてそれが必要なの？', {}, [
    'まだ受理していない所要時間を作らず、元の全体時間の確認を維持する。',
    '同じ質問文の反復や別の対象への変更を避ける。',
  ]),
];
