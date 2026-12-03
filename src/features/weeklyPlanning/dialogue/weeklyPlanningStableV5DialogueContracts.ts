import type { AiProviderFailure } from '../../../../shared/aiProviderFailure';
import type { WeeklyPlanningPreviewConstraintSatisfaction } from '../application/weeklyPlanningPreviewConstraintSatisfaction';
import type { WeeklyPlanningFixedEventCommunicationFacts } from '../application/weeklyPlanningFixedEventOnlyInteraction';
import type { JsonSchemaResponseFormat } from '../../../services/ai/openAiCompatibleClientTypes';

export type WeeklyPlanningStableV5DialogueActionKind =
  | 'question'
  | 'status'
  | 'preview_ready';

export interface WeeklyPlanningStableV5DialogueConversationTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface WeeklyPlanningStableV5DialogueQuestionTarget {
  collection: string;
  fact: Record<string, unknown>;
}

export interface WeeklyPlanningStableV5DialogueEffortQuestionIntent {
  kind: 'effort_measurement';
  measurement: 'total_duration' | 'duration_per_unit' | 'session_duration';
  quantityRole: 'declared' | 'target' | 'remaining' | 'completed' | 'unknown';
  targetFactId: string;
  amount: number;
  unitCode: string | null;
  unitLabel: string | null;
}

export type WeeklyPlanningStableV5ProgressBasis =
  | 'known_bounded_quantity'
  | 'known_registered_material_progress'
  | 'completion_progress_without_known_unit';

export interface WeeklyPlanningStableV5DialogueSchedulableWorkQuestionIntent {
  kind: 'schedulable_work_detail';
  mode:
    | 'existing_target_progress'
    | 'open_ended_session'
    | 'registered_material_target_scope'
    | 'missing_task_identity'
    | 'all_requested_work_complete';
  targetFactId: string | null;
  progressBasis: WeeklyPlanningStableV5ProgressBasis | null;
  knownUnitCode: string | null;
  knownUnitLabel: string | null;
  knownTotalUnits?: number | null;
  knownCurrentUnits?: number | null;
  knownRemainingUnits?: number | null;
  requestedInformation:
    | readonly ['current_progress']
    | readonly ['session_allocation']
    | readonly ['plan_target_scope']
    | readonly ['task_identity']
    | readonly ['additional_task_or_constraint'];
}

export type WeeklyPlanningStableV5DialogueResolutionKind =
  | 'semantic_clarification'
  | 'planning_horizon'
  | 'planning_window_choice'
  | 'quantity_role'
  | 'effort_estimate_choice'
  | 'availability_date_scope'
  | 'temporal_date_scope'
  | 'time_bounds'
  | 'named_time_period_bounds'
  | 'commitment_date_scope'
  | 'commitment_time_bounds'
  | 'task_date_rule_conflict'
  | 'constraint_source_choice'
  | 'task_relation_reference'
  | 'task_relation_self_reference';

export type WeeklyPlanningStableV5DialogueRequestedInformation =
  | 'clarify_ambiguous_meaning'
  | 'planning_period'
  | 'single_planning_window'
  | 'quantity_role'
  | 'choose_effort_estimate'
  | 'availability_date_scope'
  | 'applicable_start_or_deadline_date'
  | 'start_and_end_time'
  | 'named_time_period_start_and_end'
  | 'commitment_date'
  | 'commitment_start_and_end_time'
  | 'allowed_or_excluded_date_rule'
  | 'constraint_source'
  | 'identify_relation_endpoints'
  | 'distinct_relation_endpoints';

export type WeeklyPlanningStableV5DialogueResolutionChoice =
  | 'plan_target_amount'
  | 'remaining_total_amount'
  | 'allowed_date'
  | 'excluded_date'
  | 'timetable'
  | 'existing_plans'
  | 'calendar';

export interface WeeklyPlanningStableV5DialogueResolutionQuestionIntent {
  kind: 'resolution_question';
  resolutionKind: WeeklyPlanningStableV5DialogueResolutionKind;
  targetFactId: string | null;
  requestedInformation: readonly WeeklyPlanningStableV5DialogueRequestedInformation[];
  allowedChoices: readonly WeeklyPlanningStableV5DialogueResolutionChoice[];
  knownAmount: number | null;
  knownUnitLabel: string | null;
  ambiguityField: string | null;
  ambiguityReason: string | null;
}

export interface WeeklyPlanningStableV5DialogueSpacedPracticeProposalIntent {
  kind: 'learning_strategy_proposal';
  proposalKind: 'spaced_memory_practice';
  targetFactId: string;
  suggestedSessionDurationMinutes: {
    min: number;
    max: number;
  };
  spacingInterval: 'not_yet_selected';
  rationale: 'distributed_retrieval_supports_retention';
  decisionRequested: 'accept_or_reject';
}

export interface WeeklyPlanningStableV5DialoguePaceCalibrationProposalIntent {
  kind: 'learning_strategy_proposal';
  proposalKind: 'calibrate_memory_pace';
  targetFactId: string;
  suggestedSessionDurationMinutes: {
    min: number;
    max: number;
  };
  selectedSessionDurationMinutes: number;
  sessionDurationMinutes: number;
  measurementPlan: {
    observation: 'progress_during_single_session';
    objective: 'measure_personal_pace';
    futureUse: 'personalize_future_session_planning';
  };
  decisionRequested: 'accept_or_reject';
}

export interface WeeklyPlanningStableV5DialogueMixedAcquisitionReviewProposalIntent {
  kind: 'learning_strategy_proposal';
  proposalKind: 'mixed_acquisition_review';
  targetFactId: string;
  capacityReason: 'insufficient_capacity';
  acquisitionMode: 'longer_sessions';
  reviewMode: 'short_distributed_sessions';
  reviewSessionDurationMinutes: {
    min: number;
    max: number;
  };
  decisionRequested: 'accept_or_reject';
}

export type WeeklyPlanningStableV5DialogueLearningStrategyProposalIntent =
  | WeeklyPlanningStableV5DialogueSpacedPracticeProposalIntent
  | WeeklyPlanningStableV5DialoguePaceCalibrationProposalIntent
  | WeeklyPlanningStableV5DialogueMixedAcquisitionReviewProposalIntent;

export type WeeklyPlanningStableV5DialogueQuestionIntent =
  | WeeklyPlanningStableV5DialogueEffortQuestionIntent
  | WeeklyPlanningStableV5DialogueSchedulableWorkQuestionIntent
  | WeeklyPlanningStableV5DialogueResolutionQuestionIntent
  | WeeklyPlanningStableV5DialogueLearningStrategyProposalIntent;

export interface WeeklyPlanningStableV5DialogueGroundingFact {
  factId: string;
  kind:
    | 'planning_window'
    | 'task'
    | 'component'
    | 'workload'
    | 'effort_estimate'
    | 'temporal_constraint'
    | 'task_date_rule'
    | 'recurrence'
    | 'relation'
    | 'availability_declaration'
    | 'constraint_source_request';
  sourceText: string;
  data: Record<string, unknown>;
}

export interface WeeklyPlanningStableV5DialogueCurrentTurnGrounding {
  mode: 'none' | 'recommended' | 'required_before_resume';
  acceptedFacts: WeeklyPlanningStableV5DialogueGroundingFact[];
}

/** Read-only evidence from this turn's selected, successfully compiled schedule. */
export interface WeeklyPlanningExistingScheduleGrounding {
  graphRevision: number;
  sourceId: string;
  requestFactId: string;
  occupiedEventIds: string[];
}

export interface WeeklyPlanningStableV5DialogueRenderInput {
  /** Read-only, owner-scoped examples; never a new user request or accepted Fact. */
  referenceContext?: import('./weeklyPlanningDialogueReferenceContext').WeeklyPlanningDialogueReferenceContext;
  /** Application-selected conversation goal, not a second interpretation of raw text. */
  communication?: {
    goal: 'ask_question' | 'explain_question' | 'acknowledge_aside' | 'resume_question' | 'present_preview' | 'acknowledge';
    askQuestion: boolean;
    /** Optional typed values this turn changed from an earlier accepted value (VNext only). */
    corrections?: readonly unknown[];
    /** Works in the shown preview that are only placed with a provisional timebox, not an estimate (VNext only). */
    provisionalWork?: readonly { taskId: string; label: string; minutes: number }[];
  } & Partial<WeeklyPlanningFixedEventCommunicationFacts>;
  actionId: string;
  currentUserMessage: string;
  recentConversation: WeeklyPlanningStableV5DialogueConversationTurn[];
  planningInformation: Record<string, unknown> | null;
  currentTurnGrounding?: WeeklyPlanningStableV5DialogueCurrentTurnGrounding | null;
  existingScheduleGrounding?: WeeklyPlanningExistingScheduleGrounding;
  previewConstraintSatisfaction?: WeeklyPlanningPreviewConstraintSatisfaction[];
  actionKind: WeeklyPlanningStableV5DialogueActionKind;
  questionCode: string | null;
  questionTarget?: WeeklyPlanningStableV5DialogueQuestionTarget | null;
  questionIntent?: WeeklyPlanningStableV5DialogueQuestionIntent | null;
  previewPromotionControlLabel?: string | null;
  requiredLabels: string[];
  fallbackText: string;
  previewCount: number;
  /** A failed semantic turn accepted no new facts. Never inferred from rendered text. */
  recovery?: {
    planningDetailsNotApplied: true;
    acceptedStateUnchanged: true;
    retainedPreviewUnchanged: boolean;
  };
  /** Complete bounded identity/scope evidence, shared by recovery generation and verification. */
  recoveryQuestionEvidence?: {
    facts: WeeklyPlanningStableV5DialogueQuestionTarget[];
    labels: string[];
  };
}

export type WeeklyPlanningStableV5DialogueFallbackReason =
  | 'provider_error'
  | 'invalid_json'
  | 'invalid_shape'
  | 'action_mismatch'
  | 'action_contract_mismatch'
  | 'grounding_contract_mismatch'
  | 'unsafe_text'
  | 'ungrounded_text'
  | 'repeated_question_text'
  | 'recovery_verification_failed';

export type WeeklyPlanningStableV5DialogueRenderResult =
  | {
      status: 'rendered';
      text: string;
      rawResponse: string;
      recoveryVerified?: true;
    }
  | {
      status: 'fallback';
      reason: WeeklyPlanningStableV5DialogueFallbackReason;
      rawResponse: string | null;
      providerFailure?: AiProviderFailure;
    };

export interface WeeklyPlanningStableV5DialogueRenderer {
  /** Optional diagnostic identity of the selected provider contract, not planning authority. */
  readonly outputContract?: WeeklyPlanningDialogueOutputContract;
  render(
    input: WeeklyPlanningStableV5DialogueRenderInput,
  ): Promise<WeeklyPlanningStableV5DialogueRenderResult>;
}

type JsonSchemaObject = Record<string, unknown>;

export type WeeklyPlanningDialogueOutputContract = 'legacy_ack' | 'text_only';

function stringSchema(): JsonSchemaObject {
  return { type: 'string' };
}

const rendererIdentityProperties = {
  actionId: stringSchema(),
  actionKind: { type: 'string', enum: ['question', 'status', 'preview_ready'] },
  questionCode: { anyOf: [stringSchema(), { type: 'null' }] },
};

export const WEEKLY_PLANNING_STABLE_V5_DIALOGUE_RENDERER_RESPONSE_FORMAT: JsonSchemaResponseFormat = {
  type: 'json_schema',
  json_schema: {
    name: 'weekly_planning_stable_v5_dialogue_response',
    strict: true,
    schema: {
      type: 'object',
      additionalProperties: false,
      required: [
        'actionId',
        'actionKind',
        'questionCode',
        'groundingAcknowledgement',
        'text',
      ],
      properties: {
        ...rendererIdentityProperties,
        groundingAcknowledgement: {
          anyOf: [
            {
              type: 'object',
              additionalProperties: false,
              required: ['factIds', 'text'],
              properties: {
                factIds: {
                  type: 'array',
                  minItems: 1,
                  items: stringSchema(),
                },
                text: {
                  type: 'string',
                  minLength: 1,
                },
              },
            },
            { type: 'null' },
          ],
        },
        text: stringSchema(),
      },
    },
  },
};

/** The user-visible text is the sole prose field. Application action identity is unchanged. */
export const WEEKLY_PLANNING_DIALOGUE_TEXT_RESPONSE_FORMAT: JsonSchemaResponseFormat = {
  type: 'json_schema',
  json_schema: {
    name: 'weekly_planning_stable_v5_dialogue_response',
    strict: true,
    schema: {
      type: 'object',
      additionalProperties: false,
      required: ['actionId', 'actionKind', 'questionCode', 'text'],
      properties: { ...rendererIdentityProperties, text: stringSchema() },
    },
  },
};
