// The one audited seam through which the experimental VNext core (#926) reads
// Stable V5 contracts: the Fact Graph shape it keeps (and its lifecycle), the
// session envelope its checkpoint extends (read-only for migration), the deterministic preview
// scheduler it hands projected work to, and the dialogue renderer that explains a
// turn's result (its typed input, the context helpers that build it, and V5's
// contingency texts, and the recovery evidence for a failed turn; the renderer
// core is created without V5's prompt trace).
// VNext never writes V5 planning state, preview or storage through this seam.
// The sole external composition entry selects VNext in production and V5 only for local comparison.
// That application's gateway alone captures bounded invocation diagnostics for the existing
// trace owner; the core, interpreter and session never write trace or an outbox.
export { createWeeklyPlanningSystemDialogueRendererTrace, createWeeklyPlanningFallbackDialogueTrace,
  createWeeklyPlanningAiRenderedDialogueTrace } from '../dialogue/weeklyPlanningStableV5TurnDialogueTrace';
export { recordWeeklyPlanningStableV5DebugTrace, takeWeeklyPlanningStableV5DebugTrace } from '../trace/weeklyPlanningStableV5DebugTrace';
export {
  createEmptyWeeklyPlanningFactGraphV5,
  type EffortEstimateFactV5,
  type TemporalConstraintFactV5,
  type WeeklyPlanningFactDiffV5,
  type WeeklyPlanningFactGraphV5,
  type WeeklyPlanningFactKindV5,
  type WorkloadFactV5,
} from '../semantic/weeklyPlanningFactGraphV5';
export {
  parseWeeklyPlanningStableV5PersistedSession,
  WEEKLY_PLANNING_STABLE_V5_SESSION_STORAGE_VERSION,
  weeklyPlanningStableV5StorageKey,
} from '../application/weeklyPlanningStableV5SessionCodec';
export { scheduleWeeklyPlanningStableV5Preview, WEEKLY_PLANNING_STABLE_V5_PREVIEW_SCHEDULER_VERSION } from '../semantic/weeklyPlanningStableV5PlacementEngine';
export { createStableV5ExternalConstraintSources } from '../application/weeklyPlanningStableV5ExternalSources';
export type { ExternalConstraintSourceSnapshot } from '../semantic/weeklyPlanningAvailabilityResolver';
export { evaluateWeeklyPlanningLearningStrategyProposalsV5 } from '../application/weeklyPlanningStableV5LearningStrategyProposal';
export {
  WEEKLY_PLANNING_SEMANTIC_SCHEMA_VERSION_V5,
  type WeeklyPlanningSemanticDocumentV5,
} from '../semantic/weeklyPlanningSemanticDocumentV5';
export { createInitialPlanningIntakeState } from '../intake/weeklyPlanningIntakeReducer';
export { WEEKLY_PLANNING_SELECTED_STARTER_TARGET_INSTRUCTION_V5,
  type WeeklyPlanningSelectedStarterTargetV5 } from '../semantic/weeklyPlanningTurnEvidenceV5';
export type { WeeklyPlanningLearningStrategyProposalRecord, PlanningDraftGenerationIntent } from '../intake/weeklyPlanningIntakeTypes';
export { isWeeklyPlanningStableV5PreviewAuthorized } from '../application/weeklyPlanningStableV5PlanningEvaluation';
export { weeklyPlanningTemporalConstraintAppliesToTargetV5,
  isWeeklyPlanningWorkItemFixedByTemporalScopeV5 } from '../semantic/weeklyPlanningResolvedTemporalConstraintsV5';
export { resolveWeeklyPlanningWorkItemSessionDurationV5 } from '../semantic/weeklyPlanningSchedulerWorkDistributionV5';
export { projectWeeklyPlanningFixedEventRegistration, weeklyPlanningFixedEventRegistrationFacts,
  fixedEventOnlyInteractionStatus, fixedEventCommunicationFacts,
  type WeeklyPlanningFixedEventCommunicationFacts,
} from '../application/weeklyPlanningFixedEventOnlyInteraction';
export type { SemanticConversationActV5 } from '../semantic/weeklyPlanningConversationActsV5';
export { stableV5MissingSchedulableWorkQuestion } from '../application/weeklyPlanningStableV5RuntimeQuestions';
export { decideWeeklyPlanningStableDialogueV5 } from '../semantic/weeklyPlanningStableDialoguePolicyV5';
export { WEEKLY_PLANNING_SEMANTIC_MEANING_RULES_V5 } from '../semantic/weeklyPlanningSemanticMeaningPolicyV5';
export { applyAcceptedMemorySessionProjectionV5 } from '../semantic/weeklyPlanningAcceptedMemorySessionProjectionV5';
export { compileWeeklyPlanningMemoryCalibrationSchedulerInputV5 } from '../semantic/weeklyPlanningMemoryCalibrationSchedulerInputV5';
export { deriveWeeklyPlanningEstimateCalibration } from '../personalization/weeklyPlanningEstimateCalibration';
export { learningStrategyProposalIntentForStableV5Dialogue } from '../dialogue/weeklyPlanningStableV5DialogueContext';
export { createFocusedContextualAnswerMessagesV5, parseFocusedContextualAnswerDecisionV5,
  FOCUSED_CONTEXTUAL_ANSWER_RESPONSE_FORMAT_V5, FOCUSED_CONTEXTUAL_ANSWER_MAX_COMPLETION_TOKENS } from '../semantic/weeklyPlanningFocusedContextualAnswerV5';
export { createFocusedContextualBindingSnapshotV5, isFocusedContextualBindingCurrentV5 } from '../semantic/weeklyPlanningFocusedContextualBindingV5';
export { createWeeklyPlanningStableV5DialogueRendererCore } from '../dialogue/weeklyPlanningStableV5AiDialogueRendererCore';
export {
  questionIntentForStableV5Dialogue,
  questionTargetForStableV5Dialogue,
  recoveryQuestionEvidenceForStableV5Dialogue,
  requiredLabelsForStableV5Dialogue,
  WEEKLY_PLANNING_PREVIEW_PROMOTION_CONTROL_LABEL,
} from '../dialogue/weeklyPlanningStableV5DialogueContext';
export type {
  WeeklyPlanningDialogueOutputContract,
  WeeklyPlanningStableV5DialogueQuestionIntent,
  WeeklyPlanningStableV5DialogueRenderer,
  WeeklyPlanningStableV5DialogueRenderInput,
  WeeklyPlanningStableV5DialogueRenderResult,
} from '../dialogue/weeklyPlanningStableV5DialogueContracts';
export { createWeeklyPlanningStableV5CurrentTurnGrounding } from '../dialogue/weeklyPlanningStableV5CurrentTurnGrounding';
export { RENDERER_PREVIEW_CONTINGENCY, RENDERER_TECHNICAL_STOP } from '../dialogue/weeklyPlanningStableV5TurnDialogueCore';
export { createWeeklyPlanningStableV5DialogueProjection } from '../semantic/weeklyPlanningStableV5DialogueProjection';
// The learning-consultation contracts (#246): the strict turn-purpose and advice-answer documents the answer is validated against.
export { ADVICE_ANSWER_KEYS, validateAdviceAnswerDocument, validateTurnPurposeDocument, LEARNING_CONSULTATION_ANSWER_VERSION,
  LEARNING_CONSULTATION_TURN_PURPOSE_VERSION, type AdviceAnswerDocument, type TurnPurposeKind } from '../consultation';
