import { DurableObject } from 'cloudflare:workers';
import { DurableTurnJob, DurableTurnConflict, type DurableTurnInput, type DurableTurnIdentity } from './durableTurnJob';
import { createDurableTurnStorage } from './durableTurnStorage';
import { serializeWeeklyPlanningTurnResult } from './weeklyPlanningTurnResult';
import { executeIsolatedWeeklyPlanningTurn, type IsolatedWeeklyPlanningTurnInput } from '../../../../src/features/weeklyPlanning/application/weeklyPlanningIsolatedTurn';
import { executeDurableVNextJob } from './durableVNextTurn';
import type { WeeklyPlanningVNextDurableTurnInput } from '../../../../src/features/weeklyPlanning/vnext/application/weeklyPlanningVNextDurableTurn';
import { createDurableTurnProvider, createDurableReplyReferenceChoicePort } from './durableTurnProvider';
import { readReplyReferenceCalibrationV5 } from '../../../../src/features/weeklyPlanning/semantic/weeklyPlanningReplyReferenceChoiceV5';
import type { AiProxyWorkerEnv } from '../worker';

/** No external route calls these RPCs before Firebase authentication and owner-bound naming. */
export class WeeklyPlanningTurnDurableObject extends DurableObject<AiProxyWorkerEnv> {
  private readonly job = new DurableTurnJob(createDurableTurnStorage(this.ctx.storage));
  async accept(input: DurableTurnInput) {
    try { return { accepted: true as const, value: await this.job.accept(input, 'text_only', 'explicit_basis') }; }
    catch (error) {
      if (error instanceof DurableTurnConflict) return { accepted: false as const, error: error.code };
      throw error;
    }
  }
  cancel(identity: DurableTurnIdentity) { return this.job.cancel(identity); }
  status(scope: Pick<DurableTurnIdentity, 'ownerId' | 'conversationId' | 'requestId'>) { return this.job.status(scope); }
  async alarm(): Promise<void> {
    await this.job.run(async (payload, dispatch, sourceIp, deadlineAt, rendererOutputContract, workloadAmountContract) => {
      const envelope = JSON.parse(payload) as IsolatedWeeklyPlanningTurnInput | WeeklyPlanningVNextDurableTurnInput;
      if ('core' in envelope && envelope.core === 'vnext') {
        return executeDurableVNextJob(this.env, envelope, dispatch, sourceIp, deadlineAt, rendererOutputContract ?? 'legacy_ack', workloadAmountContract ?? 'range_compat');
      }
      const parsed = envelope as IsolatedWeeklyPlanningTurnInput;
      const referenceCalibration = readReplyReferenceCalibrationV5();
      const referencePort = referenceCalibration
        ? createDurableReplyReferenceChoicePort(
          this.env, parsed.input.userId, dispatch, referenceCalibration.semanticPolicy, sourceIp, deadlineAt)
        : undefined;
      const result = await executeIsolatedWeeklyPlanningTurn(parsed,
        createDurableTurnProvider(this.env, parsed.input.userId, dispatch, sourceIp, deadlineAt),
        referencePort);
      return serializeWeeklyPlanningTurnResult(result);
    });
  }
}
