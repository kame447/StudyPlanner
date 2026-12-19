// What the user is shown for a VNext question: the question text and, for a
// question answered by one of its options, one label per option. The session
// shows exactly this text, and the option-choice route offers exactly these
// labels, so a free-text reply is judged against what was displayed.
import type { VNextQuestion, WeeklyPlanningVNextState } from '../weeklyPlanningVNextTypes';
import { computeVNextWorkUnits, createVNextLineageResolver } from '../weeklyPlanningVNextWorkIdentity';

export interface WeeklyPlanningVNextQuestionPresentation {
  text: string;
  optionLabels: Record<string, string>;
}

export function presentWeeklyPlanningVNextQuestion(
  state: WeeklyPlanningVNextState,
  question: VNextQuestion,
): WeeklyPlanningVNextQuestionPresentation {
  if (question.optionalInvitation) return { text: question.optionalInvitation.message, optionLabels: {} };
  if (question.code === 'semantic_uncertainty') return {
    text: '計画する期間は、何年何月何日から何年何月何日までですか？', optionLabels: {},
  };
  const { graph } = state;
  const resolver = createVNextLineageResolver(graph);
  const title = graph.tasks.find((task) => task.id === (resolver.leafOf(question.taskId) ?? question.taskId))?.title ?? '';
  let directText: string | null = null;
  if (question.code === 'invalid_commitment_interval') {
    directText = `「${title}」は何時から何時までですか？`;
  } else if (question.code === 'missing_schedulable_work') {
    directText = `「${title}」は、どれくらいやりますか？（時間や量）`;
  } else if (question.code === 'missing_effort_estimate' && question.forWork) {
    directText = `「${title}」の${question.forWork.amount}は、全部で何分くらいかかりそうですか？`;
  }
  if (directText !== null && question.options.length === 0) return { text: directText, optionLabels: {} };

  const factOf = (factId: string) => {
    const leaf = resolver.leafOf(factId);
    return graph.workloads.find((workload) => workload.id === leaf);
  };
  const owner = computeVNextWorkUnits(graph, state.workRelations).find((candidate) => candidate.ownerKey === question.ownerKey);
  const unitOfWork = (lineageId: string) => owner?.units.find((unit) => unit.workLineageId === lineageId);
  const amountOf = (lineageId: string) => {
    const unit = unitOfWork(lineageId);
    if (unit) return `${unit.amount}${unit.workload.unitLabel}`;
    // An owner with a blocking issue has no units; a duplicate-quantity question still names its stated quantities.
    const fact = factOf(lineageId);
    return fact ? `${fact.amount}${fact.unitLabel}` : '';
  };

  const issue = owner?.issue?.code === 'remaining_inconsistent' ? owner.issue : null;
  const remainingUnit = issue ? factOf(issue.remainingFactId)?.unitLabel ?? '' : '';
  const optionLabels = Object.fromEntries(question.options.map((option) => {
    const label = option.optionId === 'remaining_follows_progress' ? `残りを${option.value}${remainingUnit}にする`
      : option.optionId === 'completed_follows_remaining' ? `終わった量を${option.value}${remainingUnit}にする`
        : option.optionId === 'distinct' ? '別々の作業として両方やる'
          : option.optionId === 'same' ? '同じ作業としてまとめる'
            : option.optionId.startsWith('keep:') ? `${amountOf(option.optionId.slice('keep:'.length))}の方だけにする`
              : option.optionId;
    return [option.optionId, label];
  }));
  const choices = question.options.length ? `（${question.options.map((option) => optionLabels[option.optionId]).join(' / ')}）` : '';

  let text: string;
  if (directText !== null) {
    text = directText;
  } else if (issue) {
    text = `「${title}」の残りの量が、全体${issue.totalAmount}${remainingUnit}と終わった${issue.totalAmount - issue.derivedAmount}${remainingUnit}`
      + `から計算した${issue.derivedAmount}${remainingUnit}と合いません（残りは${issue.statedAmount}${remainingUnit}と伺いました）。どちらに合わせますか？${choices}`;
  } else if (question.code === 'duplicate_quantity' && question.options.length) {
    text = `「${title}」に、同じ種類の量が${question.subjectLineageIds.map(amountOf).join('と')}と複数あります。どうしますか？${choices}`;
  } else if (question.code === 'same_or_distinct_work') {
    text = `「${title}」の${question.subjectLineageIds.map(amountOf).join('と')}は、同じ作業ですか？${choices}`;
  } else {
    const values = question.options.map((option) => option.value).join(' / ');
    text = `「${title}」について確認させてください（${question.code}${values ? `: ${values}` : ''}）。`;
  }
  return { text, optionLabels };
}
