# Weekly Planning real-API evaluation policy

Status: supporting quality policy
Updated: 2026-12-03

Parent test policy: [test-philosophy.md](test-philosophy.md)

This document defines the default evaluation cadence for Stable V5 weekly-planning semantic/dialogue changes.

## Principle

Real `gpt-6-luna` evaluation is a required correctness tool, not a substitute for deterministic tests. Use the cheapest deterministic layer that can reject a defect, then use real-model runs where nondeterminism, semantic interpretation, natural-language realization, or model/application contract adherence must be observed.

Historical evaluation artifacts and preregistered comparisons retain their original model and pricing contracts. A model migration does not relabel that evidence or re-register a frozen evaluation.

Do not treat one successful model response as proof of correctness. Real-model results must be repeated and, for merge gates, transcripts and Fact Graph state must be manually reviewed.

## Tier 1 — every push

Run deterministic checks only:

- TypeScript / static checks
- unit tests
- integration tests
- Fact Graph lifecycle/canonicalization tests
- scheduler/application state tests
- renderer contract/validator tests with deterministic fixtures
- production build
- browser regression where applicable

A normal push must not automatically trigger the full real-API matrix.

## Tier 2 — semantic/dialogue checkpoint

Run a focused real-Luna checkpoint when a coherent change to any of the following is ready for evaluation:

- semantic prompt/schema/policy
- dialogue prompt/contract/validator
- question intent projection
- grounding/acknowledgement behavior
- contextual answer binding
- Fact Graph meaning normalization whose correctness depends on model output

Default repetition: 3–5 generations per affected stochastic surface.

Run only scenarios affected by the checkpoint plus a small invariant smoke set. If the real-model run exposes a defect, reproduce it deterministically where possible before the next checkpoint run.

## Assistant-triggered execution

The repository supports repeated real-Luna execution from an AI-assisted GitHub workflow without requiring a person to open the Actions UI.

The canonical command-file trigger is `.github/weekly-planning-real-api-command.json` on a pull request targeting `main`. The workflow checks that the command file changed in the triggering commit; a branch name alone does not trigger an audit. Change `profile` and `request_id` for each requested run so the trigger commit is explicit and auditable. `reason` records why the run was requested. `workflow_dispatch` can also run a reviewed branch with an explicit profile; it does not require a command-file edit.

This command-file trigger is the preferred route when ChatGPT is actively auditing a PR. `workflow_dispatch` remains available for manual use. A normal source push still does not run the full real-API matrix unless the command file itself is updated.

The adversarial security suites established under Issue #152 use a separate, dispatch-only workflow: `.github/workflows/weekly-planning-issue152-adversarial.yml`. It has no push or pull_request trigger. The dispatcher passes suite keys, a `request_id` and a full 40-hex `ref`. Branch names and short SHAs are rejected. Anyone who can dispatch it can run the code at `ref` with the OpenAI credential, so `ref` must be a commit the dispatcher has reviewed. The credential is scoped to the provider smoke and Real suite steps only. A requested suite whose file does not exist at `ref` fails the run before any credentialed step.

After each run, inspect the workflow conclusion and uploaded observation artifact. A green workflow is not sufficient by itself for a merge gate; visible transcripts and resulting machine state still require review.

## Renderer history comparison — Issue #294

The `renderer-history` profile is an isolated comparison of the renderer input representation. It keeps the production default unchanged. Run one workflow repetition: the observation itself performs three paired repetitions of ten fixed synthetic study conversations (60 initial generations, at most 120 renderer requests including existing bounded repair). The first comparison request also checks provider availability; this profile skips the separate smoke request. Do not multiply these internal repetitions using the workflow matrix.

Both arms receive the same prior public utterances, current utterance, accepted state, application decision, system instructions, response schema, model and output budgets. The candidate moves only the prior `recentConversation` entries out of the last user JSON into native `user` / `assistant` messages, preserving their order. It does not invent turns, extend history, retrieve new memories, alter the current utterance or change question selection. This compares serialization, not long-term-memory retention or full-application success.

Artifacts retain the synthetic inputs, actual requests and raw responses, final renderer result and fallback reason, request metrics, and a blinded transcript packet. Judge the first response as well as the final result after repair, so a repair cannot hide a new failure. Compare grounded meaning, correction/negation, the requested question, repeated or unnecessary questions, acknowledgement, naturalness, and unsupported save/approval claims. Record measured tokens/cache/latency and missing cost data separately; bytes are not tokens and a small-sample percentile is not a population guarantee.

Use independent transcript review against the fixed obligations, not a model-judge score alone. Synthetic fixtures are not human-reviewed gold. A new authority/meaning regression rejects the candidate; absent or ambiguous quality improvement leaves it unadopted. An API-access failure is missing evidence, not a pass or evidence of equal quality. A green observation run means that comparison evidence was collected, not that the candidate was adopted. Any later production-default change still needs the applicable final application-path and real-model gates below.

## Current-turn renderer history comparison — Issue #294

The `renderer-current-turn-history` profile is an owner-only manual dispatch with one workflow repetition, five existing VNext-builder fixtures and two paired internal repetitions (20 primary generations, at most 40 renderer requests). It uses the production `text_only` output contract in both arms. The candidate keeps the application decision/state JSON at its existing user-message authority before the original prior public utterances and the original current user message. It neither promotes raw utterances to system instructions nor invents turns. The baseline is the current single JSON message. Both use identical information, model, schema, parser, application decision and retry limit. This tests the overall input arrangement, including the position of the current utterance, not role markers alone.

Use the existing captured request/response and blinded review artifacts. The five cases cover short answers, side contributions, correction and an unchanged fact state; they are synthetic fixed inputs, not real human dialogue, nor a full session or a test of semantic interpretation. Judge actual continuation and meaning, not a required acknowledgement phrase. Decline/reopening and subsequent state continuity require a separate longitudinal evaluation if the initial evidence is promising. Inconclusive or regressive results leave production unchanged.

## Renderer output comparison — Issue #294

The `renderer-output` profile reuses the paired observation runner with five synthetic cases and three internal repetitions (30 primary generations, at most 60 renderer requests). Run one workflow repetition. The fixtures use typed synthetic readings, the VNext transaction for changes, projection and the actual renderer input builder. The fact-noop case retains the current state without a transaction. They are not full application-session evidence or human gold.

Both arms retain identical input data, history, decision, live parser and model budgets. The test-only candidate removes auxiliary acknowledgement prose from the output schema and changes only the associated instructions to direct visible meaning into `text`. The existing correction instructions still require the current values. The capture adapter records the actual schema/messages after adaptation. Compare accepted-fact acknowledgement in the visible text, appropriate continuation without redundant restatement, correction and no-op behavior, and usage, latency and failures using the same review rules as the history comparison. Do not change production defaults based only on this isolated experiment.

The next bounded comparison, `renderer-conversation`, is an owner-only manual dispatch with one matrix repetition, four existing multi-turn synthetic cases and two internally paired repetitions (40 turns, at most 180 provider requests). Both arms use the same VNext session runner, typed oracle, semantic interpreter, clock, in-memory checkpoint and plan ports. Only the renderer output contract varies; subsequent model inputs may naturally diverge because each arm receives its own preceding visible reply. Capture actual requests after adaptation, usage and failure metrics, per-turn typed results, and balanced blinded visible transcripts. Compare whole trajectories rather than treating divergent intermediate states as fixed-input renderer pairs. Provider errors, incomplete evidence, new safety regressions or lack of stable benefit preclude production adoption.

The session experiment does not execute approval, simulate device reloads or use the real Worker/Firestore; zero writes before approval is checked on the in-memory port. Those lifecycle and final product-head gates remain separate. The workflow result records evidence collection, not an automatic winner; human-reviewed quality and costs are not inferred from synthetic inputs or missing provider prices.

## Tier 3 — merge gate

Before merging a PR that materially changes weekly-planning AI behavior, run the full real-API audit on the final product head.

Default repetition: at least 10 generations/variants for high-risk renderer/semantic contracts, unless the matrix itself already provides equivalent repeated coverage.

The merge gate must include, as applicable:

- full application-path conversations
- semantic + renderer paths, not renderer-only mocks
- all runtime question codes / typed intents
- side-contribution acknowledgement before resuming a pending question
- clarification completeness
- correction/revision lifecycle
- percentage/open-ended progress
- fixed-total progress
- percentage → exact-quantity transitions
- completed-work behavior and reopening after correction
- relation repair and quantity-role stress
- preview/execution boundary safety
- validator fail-closed behavior

Review both:

1. the visible transcript, and
2. the resulting Fact Graph / application machine state.

A formally green test with an unnatural transcript or inconsistent Fact Graph is a failed merge gate.

## Cost discipline

Do not reduce real-API coverage merely to save a small amount of API cost when the run has meaningful defect-detection value.

Do avoid duplicate low-value calls:

- do not run a 50–100+ call full matrix after every one-line push;
- do not use Luna to test invariants already fully determined by application code;
- after a real-model failure, add deterministic regression coverage when possible so the same defect is rejected before the next expensive run;
- keep the heavy matrix for checkpoints and the final merge gate.

The objective is high defect detection per API call, not minimum API usage.

## Acceptance rule

A weekly-planning AI change is not considered fully validated solely because deterministic CI is green. If the change affects semantic interpretation or dialogue realization, the appropriate Tier 2 or Tier 3 real-Luna evidence is required.

Conversely, a real-Luna green run does not override deterministic failures. Both layers must pass.
