# User Context

Status: canonical domain index
Updated: 2026-12-02
Owner Issue: #294

このdomainは、アプリ全体で使うdurable user context、semantic/episodic memory、検索、lifecycle/forget、検索した記憶を会話へ出してよいかの判断を所有する。StudyPlannerを開発するエージェントのskills/orchestrationは#212の別scopeであり、ここへ統合しない。

予定、時間割、本棚/StudyMaterial、Actual、週間計画の正式状態など、現在値を管理するdomainを置き換えない。記憶は現在値の第二の正本ではなく、意味理解や会話継続に必要な補助情報である。

## Read order

責務とデータフローは [Memory and conversation architecture](architecture/memory-and-conversation.md)、継続して守るauthority/lifecycle/forget/surfacingは [policy](policies/memory-lifecycle-and-surfacing.md)、品質要件は [Regression scenarios](quality/regression-scenarios.md) を読む。これらのcanonical pathと責任は維持する。

実装インターフェースは [read/writeサービスの詳細設計](architecture/context-service-contract.md) が補足する。これはsupporting target architectureであり、canonical contractの上書きや実装済みの宣言ではない。実行順は [Current roadmap](roadmap/current.md)、ファイル単位の変更・依存・受入条件・rollbackは [段階実装work](work/20260912-context-harness-delivery.md)、最新のactive branch/PRとexact HEADは [Issue #294](https://github.com/kame447/StudyPlanner/issues/294) とそのactive PRを参照する。

Agents APIの用途は、複数情報源を調べる学習相談の助言候補生成だけに限定する。利用範囲・有効化前の評価は [external-integrationsのwork](../external-integrations/work/20260912-managed-agent-runtime-evaluation.md)、相談の正仕様は [weekly-planningの学習相談](../weekly-planning/spec/learning-consultation-and-advice.md) を参照する。このdomainは [相談agentへの読取境界](architecture/managed-execution-boundary.md) を提供するだけで、記憶抽出・統合・定期要約・検索engineや通常planningをAPIへ委譲しない。利用方針の合意と実装・実API試験・本番有効化は区別する。

## Core boundary

current structured stateは担当domainの現在の正本、semantic/profile memoryは別の現在値ownerがない再利用可能なユーザー固有の意味、episodic evidenceは時期と出典を持つ過去の根拠、working stateは現在のinteraction/sessionである。回復のため保存した会話状態を、そのまま恒常的なユーザーの好みと解釈しない。

検索に出ることと、現在正しいことと、口に出してよいことは別である。古い記憶で現在値を上書きせず、取得しただけで毎回callbackしない。AIは意味候補を出し、owner、ID、revision、正式な変更、承認、保存はアプリが決める。

retrievalは「保存形式」と「検索方法」を同一視しない。正本のmemory itemはidentity/provenance/authority/lifecycle/timeを保持し、lexical/entityやembeddingは候補発見、必要ならJev等のbounded semantic rerankerはその候補が現在の依頼に役立つかの絞り込みを担当する。Jevが高い関連度を返しても、revoked、wrong-scope、superseded、別domainが所有するcurrent truthを復活させない。

Jevをmemory retrievalへ使う場合の機能ownerは#294のまま維持する。#305からprovider/typed validation/gate/evaluationの仕組みを再利用してよいが、保存先owner routingや他のJev用途のthreshold/corpusをそのまま流用しない。詳細は [Memory and conversation architecture](architecture/memory-and-conversation.md)、[read/writeサービスの詳細設計](architecture/context-service-contract.md)、[Current roadmap](roadmap/current.md) を参照する。

## Current state

#232 / PR #235のfoundationが `src/features/userPlanningContext/` にある。自然言語の追加/編集、origin/authority、source-of-truth routing、revoked tombstone、Firestore transaction/revision、sourceを書き換えない読取りと件数制限付きprompt selectionを利用する。これらをゼロから再実装しない。

本番の会話coreは [VNext](../weekly-planning/architecture/vnext-conversation-core.md) である。gatewayが同一ownerの有効な確認済み記憶を選び、globalまたは既存task名・UI選択対象とのscope一致を使って、件数とbytesを制限した読取り専用の背景をturnへ固定する。この背景は通常の意味解釈に加え、学習相談の助言入力にも投影される。過去の記憶を今回のfactや承認の根拠にはしない。入力上限とtraceの扱いはVNext contractと実装を参照する。

V5には会話からのuser-context候補のstagingと、現在のFact Graphから過去の根拠を回収するepisodic projectionがあるが、その存在をVNextの自動記憶抽出や会話横断episode検索の実装済み証拠にしない。VNextの復元用checkpoint、画面に表示する会話履歴、AIへ渡す直近会話、確認済み長期記憶は別の経路である。会話を保存・同期できることだけでは、別の会話から過去の経緯を検索して利用できることを意味しない。

PR #302でcanonical文書の導入は完了した。旧documentation branchは削除済みであり、現在の作業queueではない。Phase 0の実コードcharacterization・実測は、設計文書のmergeだけでは完了していない。

共通read/write境界、会話横断の長期episode、包括的な失効伝播、Surface Planner、縦断評価と本番rolloutは、対応コードと検証結果が揃うまでは未完了として扱う。2026-09-12〜13の詳細設計・work整備は文書変更のみである。基準コード、確認できた挙動、未再現の懸念は実装workに分けて記載する。

## Responsibility map

`architecture/` はcanonicalな全体境界とそのsupporting interface設計を持つ。`policies/` はauthority、write、supersession、forget、privacy、surfacingの規則を持つ。`quality/` は縦断・敵対的・会話横断の品質契約を持つ。`roadmap/` は実行順の正本、`work/` は未完了の実装単位と検証計画を持つ。Jev 段階置換（Issue #305）のうち、「AIが覚えていること」の保存先 owner の判定の記録は [`work/20260927-issue305-jev-first-user-context-routing.md`](work/20260927-issue305-jev-first-user-context-routing.md) にある。完了したworkは不変条件をcurrent ownerへ移した上でarchiveする。

## Related owners

#47は共有conversation/Fact Graph session、outcome観測・集計・個別最適化を所有し、このdomainの共通contextをconsumeする。#164はlocal/shared authority、操作ID/revision、offline再送、複数端末、migration/rollbackを所有する。両Issueを#294へ丸ごと統合closeしない。

#152で確立されたstored/indirect injection、durable poisoning、provenance、renderer securityのbaselineを維持する。#152 / PR #174は完了済みの履歴であり、新しいrelease unitはcurrent roadmapと該当する回帰gate（Jev変更なら#335）を使う。#246は学習相談の提案・review・adoption・promotionを所有し、助言や今回限りの採用をdurable memoryへ無断昇格しない。#213は本文を含まない品質・費用・latencyの観測を担当する。

#187と本棚domainからは現在の教材情報を読む。学習相談向けAgents APIの接続・利用条件は#187、相談処理そのものは#246で扱い、provider sessionを#294や#47の正本にしない。scheduling domainはcompleted #278のScheduleEvent/Occurrence baselineを所有する。#190の明示設定、#51の承認一意性、#45/#89のtrace運用、#128の保存済みpreview互換もそれぞれのownerを維持する。
