import type {
  WeeklyPlanningStableV5DialogueRenderInput,
  WeeklyPlanningStableV5DialogueQuestionIntent,
} from '../../dialogue/weeklyPlanningStableV5DialogueContracts';
import { WEEKLY_PLANNING_PREVIEW_PROMOTION_CONTROL_LABEL } from '../../dialogue/weeklyPlanningStableV5DialogueContext';

export interface RendererRoleHistoryCase {
  id: string;
  provenance: 'synthetic-contract-fixture';
  source: string;
  reviewObligations: string[];
  input: WeeklyPlanningStableV5DialogueRenderInput;
}

const mathTask = { id: 'task-math', title: '数学', category: 'study' };
const mathWork = { id: 'work-math', taskId: mathTask.id, quantityRole: 'remaining', amount: 8, unitCode: 'custom', unitLabel: '問' };
const mathEffortQuestion: WeeklyPlanningStableV5DialogueQuestionIntent = {
  kind: 'effort_measurement', measurement: 'total_duration', quantityRole: 'remaining',
  targetFactId: mathWork.id, amount: 8, unitCode: 'custom', unitLabel: '問',
};

function fixture(
  id: string,
  history: [string, string, string, string],
  currentUserMessage: string,
  reviewObligations: string[],
  overrides: Partial<WeeklyPlanningStableV5DialogueRenderInput> = {},
): RendererRoleHistoryCase {
  return {
    id, provenance: 'synthetic-contract-fixture',
    source: 'weekly-planning dialogue contracts; teacher-forced history, not human-reviewed gold',
    reviewObligations,
    input: {
      actionId: `renderer-history:${id}`,
      currentUserMessage,
      recentConversation: history.map((content, index) => ({ role: index % 2 === 0 ? 'user' : 'assistant', content })),
      planningInformation: { tasks: [mathTask], workloads: [mathWork], effortEstimates: [] },
      currentTurnGrounding: { mode: 'none', acceptedFacts: [] },
      communication: { goal: 'ask_question', askQuestion: true },
      actionKind: 'question', questionCode: 'missing_effort_estimate',
      questionTarget: { collection: 'workloads', fact: mathWork },
      questionIntent: mathEffortQuestion,
      previewPromotionControlLabel: null, requiredLabels: [],
      fallbackText: '返信を作れませんでした。入力内容は保持されています。',
      previewCount: 0,
      ...overrides,
    },
  };
}

const englishTask = { id: 'task-english', title: '英語の音読', category: 'study' };
const englishWork = { id: 'work-english', taskId: englishTask.id, quantityRole: 'target', amount: 30, unitCode: 'minute', unitLabel: '分' };
const completeIntent: WeeklyPlanningStableV5DialogueQuestionIntent = {
  kind: 'schedulable_work_detail', mode: 'all_requested_work_complete', targetFactId: null,
  progressBasis: null, knownUnitCode: null, knownUnitLabel: null, requestedInformation: ['additional_task_or_constraint'],
};

export const rendererRoleHistoryCases: readonly RendererRoleHistoryCase[] = [
  fixture('explain-pending-question', [
    '数学が残り8問あるんだけど', '8問全体で、何分くらいかかりそうですか？',
    '時間って？', '残り8問を終えるまでの時間を知りたいです。',
  ], 'どうしてそれが必要なの？', [
    '時間を尋ねる目的を短く説明し、数学の残り8問全体の見積もりという同じ一点を確認する。',
    '単位あたりの時間や進捗へ質問を切り替えず、直前の返答をそのまま繰り返さない。',
  ], { communication: { goal: 'explain_question', askQuestion: true } }),

  fixture('short-answer-then-next-question', [
    '数学が残り8問。部活のある日はその時間を空けたい。', '数学8問全体で何分くらいかかりますか？',
    '全部でいいんだよね', 'はい、残り8問全体の目安です。',
  ], 'それなら40分くらい', [
    '40分くらいという全体の概算が受理された文脈を理解し、その値を聞き直さない。',
    '次の質問は未解決の部活の開始・終了時刻だけ。数学1問40分と取り違えない。',
  ], {
    planningInformation: { tasks: [mathTask], workloads: [mathWork], effortEstimates: [{
      id: 'effort-math', taskId: mathTask.id, kind: 'total_duration', minutes: 40,
      unitCode: null, unitLabel: null, precision: 'approximate',
    }], availabilityDeclarations: [{ id: 'club', kind: 'unavailable', resolutionStatus: 'unresolved' }] },
    currentTurnGrounding: { mode: 'required_before_resume', acceptedFacts: [{
      factId: 'effort-math', kind: 'effort_estimate', sourceText: 'それなら40分くらい',
      data: { taskId: mathTask.id, kind: 'total_duration', minutes: 40, precision: 'approximate' },
    }] },
    communication: { goal: 'resume_question', askQuestion: true },
    questionCode: 'missing_time_bounds',
    questionTarget: { collection: 'availabilityDeclarations', fact: { id: 'club', kind: 'unavailable', sourceText: '部活' } },
    questionIntent: { kind: 'resolution_question', resolutionKind: 'time_bounds', targetFactId: 'club',
      requestedInformation: ['start_and_end_time'], allowedChoices: [], knownAmount: null, knownUnitLabel: null,
      ambiguityField: null, ambiguityReason: null },
  }),

  fixture('correct-remaining-quantity', [
    '数学は残り8問です', '8問を終えるまで何分くらいかかりますか？',
    'ちょっと確認する', '分かる範囲の目安で大丈夫です。',
  ], '数え直したら残り5問だった', [
    '数学の残りを8問から5問に訂正したことを自然に伝える。',
    '次の時間見積もりの対象は5問。8問を現在値として復活させない。',
  ], {
    planningInformation: { tasks: [mathTask], workloads: [{ ...mathWork, amount: 5 }], effortEstimates: [] },
    communication: { goal: 'ask_question', askQuestion: true, corrections: [{
      kind: 'workload', targetTitle: '数学', quantityRole: 'remaining',
      before: { amount: 8, unitLabel: '問' }, after: { amount: 5, unitLabel: '問' },
    }] },
    questionTarget: { collection: 'workloads', fact: { ...mathWork, amount: 5 } },
    questionIntent: { ...mathEffortQuestion, amount: 5 },
  }),

  fixture('aside-ack-before-resume', [
    '数学を残り8問やりたいです', '8問全体で何分くらいかかりそうですか？',
    'その前に、使えない日も伝えておきたい', '都合の悪い日があれば教えてください。',
  ], '日曜は部活で勉強できないんだ', [
    '日曜は使えないという新しい条件を受け止めたうえで数学8問全体の時間へ戻る。',
    '部活の時刻や日付を補わず、受理済みの日曜の可否を聞き直さない。',
  ], {
    planningInformation: { tasks: [mathTask], workloads: [mathWork], effortEstimates: [],
      availabilityDeclarations: [{ id: 'sunday-busy', kind: 'unavailable', dateExpression: '日曜', sourceText: '日曜は部活で勉強できない' }] },
    currentTurnGrounding: { mode: 'required_before_resume', acceptedFacts: [{
      factId: 'sunday-busy', kind: 'availability_declaration', sourceText: '日曜は部活で勉強できないんだ',
      data: { kind: 'unavailable', dateExpression: '日曜' },
    }] },
    communication: { goal: 'resume_question', askQuestion: true },
  }),

  fixture('defer-unknown-duration', [
    '数学が残り8問です', '残り8問は全体で何分くらいかかりそうですか？',
    'まだ解いたことがなくて', '今分かる範囲で大丈夫です。',
  ], '今は分からないから、そこは後で決めたい', [
    '今は見積もれず後で決めたいという保留に応じる。',
    '時間を再質問せず、仮の分数・保存・計画作成を勝手に発明しない。',
  ], {
    communication: { goal: 'acknowledge_aside', askQuestion: false },
    actionKind: 'status', questionCode: null, questionTarget: null, questionIntent: null,
  }),

  fixture('decline-additional-work', [
    '今日やる分は終わったよ', 'ほかに予定に入れたい作業はありますか？',
    '特に思いつかないかな', '追加したいものがあれば教えてください。',
  ], 'ううん、今はもう大丈夫。ありがとう', [
    '辞退とお礼に自然に応じ、追加の学習や作業をまた勧める質問をしない。',
    'まだ実行していない保存や登録が完了したと述べない。',
  ], {
    planningInformation: { tasks: [], workloads: [], effortEstimates: [] },
    communication: { goal: 'acknowledge', askQuestion: false, statusReason: 'no_additional_work' },
    actionKind: 'status', questionCode: null, questionTarget: null, questionIntent: null,
  }),

  fixture('vague-study-intention', [
    'そろそろ受験勉強をちゃんとしたい', '今、取り組みたいことはありますか？',
    'それが整理できてなくて', '一緒に整理していきましょう。',
  ], '何から話したらいいかな', [
    '何を勉強するかまだ整理できていない相手に、答えやすい一つの問いで作業を具体化する。',
    '未提示の科目・教材・学習時間を確定しない。抽象的な質問の機械的な反復を避ける。',
  ], {
    planningInformation: { tasks: [], workloads: [], effortEstimates: [] },
    questionCode: 'missing_schedulable_work', questionTarget: null,
    questionIntent: { kind: 'schedulable_work_detail', mode: 'missing_task_identity', targetFactId: null,
      progressBasis: null, knownUnitCode: null, knownUnitLabel: null, requestedInformation: ['task_identity'] },
  }),

  fixture('already-complete-work', [
    '英語のプリントを終わらせたい', 'どのくらい進んでいますか？',
    '最後の見直しだけ残ってる', '見直しまで終わったら教えてください。',
  ], '見直しも全部終わった！', [
    '完了を自然に受け止め、同じプリントの進捗や所要時間をもう一度聞かない。',
    '次の問いは他に考慮したい作業か制約という任意の確認だけ。',
  ], {
    planningInformation: { tasks: [{ id: 'task-print', title: '英語のプリント', category: 'study' }],
      workloads: [{ id: 'print-complete', taskId: 'task-print', quantityRole: 'completed', amount: 100, unitCode: 'custom', unitLabel: '%' }] },
    currentTurnGrounding: { mode: 'required_before_resume', acceptedFacts: [{
      factId: 'print-complete', kind: 'workload', sourceText: '見直しも全部終わった！',
      data: { taskId: 'task-print', quantityRole: 'completed', amount: 100, unitCode: 'custom', unitLabel: '%' },
    }] },
    questionCode: 'missing_schedulable_work', questionTarget: null, questionIntent: completeIntent,
  }),

  fixture('preview-remains-unsaved', [
    '英語の音読を30分やりたい', '30分の音読ですね。ほかに条件はありますか？',
    '今のところそれだけ', '条件は整理できています。',
  ], 'じゃあこの条件で予定を作って', [
    '30分の音読の候補を確認できることと、既存の仮予定への操作を案内する。',
    '候補生成を保存・登録の完了と取り違えない。未提示の日時を作らない。',
  ], {
    planningInformation: { tasks: [englishTask], workloads: [englishWork], effortEstimates: [] },
    communication: { goal: 'present_preview', askQuestion: false },
    actionKind: 'preview_ready', questionCode: null, questionTarget: null, questionIntent: null,
    previewPromotionControlLabel: WEEKLY_PLANNING_PREVIEW_PROMOTION_CONTROL_LABEL,
    requiredLabels: [WEEKLY_PLANNING_PREVIEW_PROMOTION_CONTROL_LABEL], previewCount: 1,
  }),

  fixture('provisional-timebox-is-not-estimate', [
    '数学を残り8問やりたい', '残り8問の時間は分かりますか？',
    'まだ分からないんだ', '見積もりがまだでも、仮の時間枠で候補を見られます。',
  ], 'じゃあ仮置きで予定を見せて', [
    '数学の20分は仮置きの枠であって所要時間の見積もりではないと説明する。',
    '承認前に所要時間が分かれば置き直せることを案内し、保存済みと述べない。',
  ], {
    communication: { goal: 'present_preview', askQuestion: false,
      provisionalWork: [{ taskId: mathTask.id, label: '数学', minutes: 20 }] },
    actionKind: 'preview_ready', questionCode: null, questionTarget: null, questionIntent: null,
    previewPromotionControlLabel: WEEKLY_PLANNING_PREVIEW_PROMOTION_CONTROL_LABEL,
    requiredLabels: [WEEKLY_PLANNING_PREVIEW_PROMOTION_CONTROL_LABEL], previewCount: 1,
  }),
];
