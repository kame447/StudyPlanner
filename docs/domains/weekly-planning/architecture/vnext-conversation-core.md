# VNext conversation core: ownership, extension and scale

Status: production conversation core contract (adopted via Issue #926).

VNext is the default conversation core on every host. Stable V5 is selectable only with `VITE_WEEKLY_PLANNING_CORE=stable_v5` on a local development host; ordinary builds exclude its application hook. The [V5 contract](current-contract-v5.md) remains the reference for reused pure responsibilities and local comparison. [Issue #926](https://github.com/kame447/StudyPlanner/issues/926) records the completed production migration and its verification evidence. Outstanding V5-to-VNext regression transfer belongs to [Issue #978](https://github.com/kame447/StudyPlanner/issues/978). This document owns the VNext design intent, not a copy of changing progress reports.

## Why this core exists

V5の機能を全面的に再実装するためではない。意味の再解釈、派生値の保存、複数の更新経路、症状別の救済処理が同じ状態の責任を分担していたことを解消する。正常に動く期間解決・繰り返し展開・予定配置・文章生成・承認と保存は再利用し、V5の会話更新全体へ迂回しない。

一般化とは、個々の発話に専用条件を足さず、意味が確定した同じ操作には同じ規則を適用すること。すべての処理を一つの巨大な関数にまとめることでも、将来の仮想要件を先取りした汎用フレームワークを作ることでもない。

## One source of truth and one writer

利用者が述べた事実と明示した決定が正本である。残量や見積もりの計算結果は投影（読み取り用の計算）であり、利用者の明示値と同じ事実として保存しない。明示された残量と計算結果が矛盾する場合も、等式に合わせて明示値を勝手に変更しない。

明示したsame関係で今週のtargetが別のprogress workを表す場合、科目と内訳などのowner境界を跨いでも、質問・見積もりより先に配置対象を一度だけ選ぶ。全体の進捗をtargetへ重ねて配置しない。量や親子関係だけでは同一性を推定せず、distinctや関係未指定の独立work、複数targetに関する既存の確認は維持する。元の数量・関係・出典はFact Graphに保持する。

数量が未指定でも作業全体の総時間が分かる場合は、その時間を配置用の分量として投影する。科目直下の総時間だけでなく、数量のない科目の内訳に述べた総時間も対象とし、内訳ごとの時間と出典を保つ。回数当たりの時間は総時間の代わりにせず、同じ対象の矛盾する総時間は確認する。計算したworkloadをFact Graphへ保存しない。

総量を含意しない完了量だけの進捗報告は未来の作業量ではなく、別に述べた科目全体の時間予算を抑止しない。過去量を保持したまま既存の総時間投影を一度だけ使う。完了量を対象にした観測時間からは未来の仕事を作らず、明示された未来の数量や割合から導く総量がある場合は既存の数量計算を維持する。

利用者が確認した保存済みの記憶（`user_planning_contexts` の `origin=user_confirmed`、同一owner、有効）は、独立したtyped channel `confirmedUserContext` として generic interpreter にだけ読取り専用の背景で渡す。gatewayがturnごとに一度選び、local/durable共通のexecution payloadへ固定する。選択はV5のselector（global 10 / scope 10）を使い、scopeはcheckpointの有効なtask名とUI選択のtargetだけから取り、無関係なrecent補充はしない。JSON全体は4096 UTF-8 bytes・20件以下で、収まらないrecordは丸ごと除く。出典ID・日付は保ち、原発話 `sourceText` は複製しない。記憶は現在の発話のfactの根拠、承認、保存のauthorityにならず、読取りができない場合は記憶なしで続ける。payloadは既存の24時間保持・完了時消去に従い、新しいFirestore field/collection/Rulesは作らない。長期traceにはprovider requestの記憶本文を残さず、件数とbytesだけを残す。

処理の方向は「AIの意味解釈 → 型付きの差分 → 一回の原子的更新 → 一つの投影 → 既存の配置・表示・承認・保存」。rendererとJevは状態や保存の権限を持たない。副作用を伴うprovider・clock・calendar・checkpoint・plan repositoryはsessionの境界から注入し、domainの変換と投影は同じ入力に同じ結果を返す。

表示済みの未承認案は、承認operationが未開始と確認でき、native `create_plan`が認可されて質問も残らない明示再生成turnに限り、同じFact Graph revisionでも現在のカレンダーで置き換えられる。開始済みoperation（部分保存を含む）の案と通常の非生成turnは保持する。IDが同じでも承認時は現在表示中の日付・開始/終了時刻を照合し、再生成前に選択した旧配置を保存しない。Workerへは既存operation一覧を所有するPagesが確認したoptional booleanだけを渡し、未指定なら旧案を維持する。checkpointとsaved-dataの形式は変えず、配信は新しいWorker readerを先、Pages producerを後に行う。

transaction内の作業用cloneを変更することは許容するが、呼出元のstateを変更してはいけない。拒否時は元のstate、同じturn keyの再適用は重複として扱う。純粋性を保つためだけに使い回さない小関数を大量に作る必要はない。

## Meaning belongs to the interpreter, mechanics to the application

対象、数量の役割、実績と将来の所要時間、単位変更、複数の独立した指示の解釈はAIの責務。コードの責務はIDと版の整合性、数学、操作の権限、原子的な適用、確定済みの意味に従う日付解決である。自然文を正規表現や数値の偶然の一致で再解釈しない。

値だけの訂正では他の欄を再生成しない。patchのnullは「変更しない」であり、消去とは異なる。参照先の同一性を変える場合は契約に沿って取消と新規追加を使い、単なる名前変更を新しい作業として扱わない。

同じ回答をanswerとdeltaで二重に適用しない。独立した別の指示を捨てて重複を隠すこともしない。意味的に同じだからという理由だけで任意の文書を混ぜる救済処理を追加しない。

質問への回答と独立した計画・previewの依頼を同じ発話で受けた場合、native providerは既存の`create_plan`に`planningRequestEvidence`を添える。根拠は現在の`userText`からの依頼節の引用と、実際に提示した質問の`questionKey`である。アプリは引用の完全一致、参照の解決、現在の提示質問との一致、回答の適用を検証する。依頼・否定・撤回・引用中の発言の意味はAIが判断し、コードが日本語から再判定しない。回答が受理され、readinessがreadyで必須質問が残らない場合だけ、同じturnで既存の計画生成認可を評価する。回答だけ・根拠なしの旧reading・未解決の必須質問は従来のguardを保つ。根拠はturn内と既存の診断traceに限り、checkpointへ新しい欄を保存しない。承認と保存の境界、モデル呼出経路・修復上限は変えない。

focused の回答 schema は `hasAdditionalRequest` を必須とし、回答とは独立して、現在発話に有効な追加依頼があるかを AI が判定する。回答のみ・依頼の否定・同じ発話内の撤回・引用だけなら false とする。true、欠落、不正値は発話全体を既存の native 経路へ渡し、false の有効な回答だけを focused で適用する。Worker の Jev が既存の AI gate で受理した単独の数量回答にも false を添え、field 欠落による追加呼出を避ける。この信号自体は計画・保存の認可ではなく、checkpoint に保存しない。実際の request/response は既存の trace/outbox/Worker 境界で保持する。

## Where AI output becomes application state (#345)

AI の出力は、形の検査と意味の検査を別の層で受けてから、はじめてアプリの状態になる。モデルの出力が事実・予定・保存を直接所有することはない。provider や model を足す、または Jev に置き換えるときは、下の同じ入口を通す。受入の規則を provider ごとに複製しない。

| 入口 | 形の検査 | 意味・領域の検査 | 失敗したとき |
| --- | --- | --- | --- |
| 計画の解釈（VNext provider） | `decodeVNextProviderOutput`（`semantic/weeklyPlanningVNextProviderSchema.ts`）。未知の key・型違い・非有限の数値を拒否する。provider へ送る schema と同じものを使う | 参照の解決 `decodeReading`（`...ProviderReferences.ts`）、`validateReading`（`...Provider.ts`）。回答は `bindWeeklyPlanningVNextAnswer`（`application/...AnswerBinding.ts`）で、数量の回答が有限かつ正でなければ束縛しない。回答と独立した変更は `resolveWeeklyPlanningVNextTurnDelta`（`application/...AnswerBinding.ts`）で同じ turn に束縛し、provider の事前検証と session の適用は同じ `applyWeeklyPlanningVNextTurn`（`semantic/...Transaction.ts`）を通る。最終の graph を `validateWeeklyPlanningFactGraphValueV5` で検査する。保存 graph の読み取りも同じ検査を共有する（#400〜#417） | 修復の要求（小さな書込み範囲）、または失敗として扱う。束縛で追加された操作のエラーは元の回答へ、独立した操作のエラーは元の読み取り位置へ戻す。部分的に適用しない |
| 学習相談の助言（#246） | `validateConsultationSessionState`（`consultation/persistence.ts`）が、checkpoint の consultation を exact key・lineage・サイズ・重複で検査し、不正なら読み込まない | 状態遷移は `consultation/state.ts`（`commitAdviceProposal`・`applyReviewDecision`）だけが行い、採用は利用者の操作で 1 回に限る | fail closed。助言は fact・preview・保存を作らない |
| 長期記憶の整理結果 | `parseUserPlanningContextNaturalLanguageResultV2`（`userPlanningContext/...NaturalLanguageV2Contract.ts`）が enum・型・保存先ごとの null の組合せを検査する | 長さの上限と owner は record を作る側と読み出し側（`userPlanningContextSpace.ts`）が検査する | 保存せず、利用者に整理できなかったことを伝える |
| MCP の入力（ChatGPT など） | 各 tool の入力 schema と、reader・committer の入力検査（`src/features/mcp/`） | owner の照合、行ごとの `userId` の再検査、既存の schedule authority。保存は preview の後の明示操作だけ | 部分的に返さず、typed error にする |

この表は現在のコードの記述であり、新しい契約ではない。入口を足したら、この表に行を足す。形の検査が通っても、領域の検査（範囲・参照・所有者）を通らない値は、preview にも保存にも届かない。

## A transaction is ordered by dependencies, not by a convenient array loop

期間の追加・訂正・取消をすべて反映して有効な期間を先に確定し、その同じ最終期間で同ターンの日付を固定する。取消だけで期間がなくなる場合には、変更前の期間と既定の選択週を混同しない。将来の依存事実も、途中状態ではなく依存先の確定状態を読む。

その後に全ての明示的な変更を終え、新しい見積もりを最終の作業量・単位基準へ結び付ける。最後に全体の参照と値を検証して一回だけcommitする。「一つの関数に入っている」だけでは原子性や順序非依存の保証にならない。

S02の対照試験は、期間のpatchと取消＋新規指定が、同じ最終期間と締切を作ることを確認する。すべての操作が交換可能という主張ではない。取消後の再追加は別の系譜であることを保ちながら、等価な業務結果だけを比較する。

## Stable identity and the current read view

明示的な固定予定の登録依頼は、対象の時刻が既知でも、別作業の質問を挟んで失わない。正式に結び付けた対象IDを既存の`pendingEventRegistrationTargetIds`に保持し、実際の登録previewが同じcheckpointに入った時点で消費する。時刻未定の質問と既存のpreview・承認・保存の境界は維持する。対象省略の依頼は当該turnの固定予定と登録詳細を待つ予定だけを選び、独立した可動作業や過去の固定busyを登録対象へ広げない。登録依頼のない固定予定は引き続き占有時間だけとして使う。

作業の系譜は名前や値ではなく、既存の置換履歴に由来する。取消後に同じ値を再追加しても別の系譜になる。見積もりは対象の系譜・量・数量基準に結び付き、対象が実質的に変わった後は無断で流用しない。

現在版への参照変換は `withCurrentVNextReferences` の一つの純粋な変換に集約する。配置とrendererの双方が同じ変換を使う。新しい参照欄を追加するときはここを更新し、両consumerで参照が届くことを試験する。表示専用の文章と配置専用の計算まで同じ関数に押し込まない。

### Workload amount provenance (#1148)

The material range identifies the work independently of the amount and the quantity role. The semantic provider declares `amountBasis`: `range_derived` when the numbered endpoints define the quantity, or `stated` for an independent amount. Only the former authorizes deterministic inclusive range counting. A range-only correction preserves an independent quantity; an explicit amount or increment replaces range-derived provenance. Unknown provenance in historical readings or checkpoints is not permission to infer a count. Persist the optional field on the workload fact so subsequent turns can distinguish the two without guessing from numeric equality. It is not part of work identity or scheduling authorization.

Durable acceptance pins the server-selected workload amount contract separately from the renderer contract. Jobs accepted before this extension retain the prior provider schema, prompt and range arithmetic when replayed; they do not acquire amount provenance. New jobs and browser turns use explicit provenance. A duplicate POST cannot upgrade an already accepted job. This is pending-request compatibility, not permission to infer provenance from historical checkpoints. The dispatch journal still requires byte-identical requests and reuses completed responses without sending them again.

## Accepted dates are evidence, not a fresh guess each day

今日・明日・来週などの単発の意味は、受理日の暦・週の始まり・最終的な計画期間を使って固定する。繰り返しの曜日フィルタは記号のまま期間内に展開する。単発の金曜締切と毎週金曜の規則を同じ再計算規則で扱わない。

V5移行では、既に受理した期間の根拠を保存されたgroundingから引き継ぐ。旧データの基準が不明な場合に現在の日付から推測してよいと一般化しない。移行・旧版への復帰で元のV5のbytesを書き換えない。

### Planning-window year evidence

Native planning windows and corrections require `yearBasis` for both endpoints: semantic origin (`explicit`, `context`, `inferred`), evidence source (`user_text`, `current_date`, `planning_horizon`) and its reference. A current-utterance reference must occur verbatim in that utterance; calendar references must match the supplied typed context and endpoint year. This checks evidence references, not the meaning of Japanese text. The provider never supplies verification authority. An ordinary December-to-January range may have context-grounded endpoint years; no fixed day-count threshold defines that meaning.

The transaction freezes dates and binds the verified evidence to those years. A planning horizon borrowed from an existing window is evidence only if that window's endpoint years were verified; an unconfirmed candidate cannot validate itself on the next turn. The derived projection requires the existing global `semantic_uncertainty` question for any year crossing with missing, unverified or inferred evidence, even if the provider omitted an uncertainty fact. That question cannot be deferred into readiness. Explicit long ranges and validated ordinary year-boundary context remain eligible without another confirmation. A later date correction carries fresh evidence; an old proof cannot authorize a changed year.

Bound evidence is the optional `graph.planningWindows[].yearBasis` fact extension. Old checkpoints without it remain readable, but absence does not prove a cross-year interval. The shared fact reader used by older VNext checkpoint readers permits optional per-fact fields; no state-level key, state version or capability changes. The new reader validates the extension when present. Approval rechecks the global period question so an old shown preview cannot bypass the gate after reload. Deploy the new Pages reader/approval boundary before the new durable Worker producer, and deploy both revisions before treating the fix as live.

AI can still misclassify an inferred year as explicit or contextual while citing real text. Typed evidence removes reliance on an optional uncertainty signal; it does not make semantic classification infallible. Deterministic evidence/readiness/lifecycle controls and the parent-authorized real-provider controls are separate verification obligations.

## The shown question is a presentation record

domainに未解決の質問があることと、利用者に質問を表示したことは違う。次の回答の結び付けは、実際の表示結果から一度だけ確定した質問・表示文・状態の版の組を使う。エラー通知を新しい質問の表示文として保存してはいけない（S01）。

自然な文章では選択肢の順序が変わることがある。「前者」の解釈は実際に表示した文へ結び付け、別のformatterから再構成した順序を使わない。表示が失敗した場合、未解決の質問はdomainに残っても「新しく表示済み」とはしない。古い提示への返事、別タブの更新、provider/renderer失敗を対照する。

## Repairs must have a small, explicit write set

形式修復は型検証が指した欄だけを取り込み、関係ない数量・対象・独立節を変更させない。意味の読み直しは別の操作として評価する。初回のAI出力全体が正解とは仮定しないが、確定した過去のstateを未検証の再生成で書き換えない。

同じ語彙・必須欄はschema、promptとvalidatorの共通定義から渡す。正常な意味を表せる表記の違いを不合格にするテストと、実際の誤更新を拒否するテストを区別する。修復・再試行は既存の有限回数契約を守り、失敗ごとに増やさない。

### Label spelling evidence (#951)

The native provider preserves the source spelling of task names and custom workload/effort units. Before acceptance, code checks literal evidence in the current user text, bounded user conversation, supplied attachment/reference data, or active accepted labels. These checks establish spelling support, not whether a source is relevant or a new fact/action is authorized; those semantic and application boundaries remain separate. Renderer prose is not evidence and the UI does not translate or repair accepted labels.

The first provider schema and prompt remain unchanged. If a title or custom unit lacks literal support, the existing single semantic repair uses an extended response schema with turn-only `labelEvidence` quotations. A paraphrased task title must contain a nonempty naming fragment quoted from the supplied evidence; custom units retain the literal unit word, while percentages keep their existing canonical `%` unit. This preserves generated activity wording without requiring the entire title verbatim. A legitimate paraphrase can therefore consume the one repair call; no third call is added. Invalid repaired labels fail before graph acceptance, preview or save.

Quotation metadata is validated and removed before the interpretation enters the session; it adds no checkpoint or saved-payload key. Actual provider requests and responses, including repair quotations, pass through the existing bounded trace/outbox/Worker path. Literal quotation alone cannot prove the model chose the right naming fragment or preserved all surrounding meaning; that remains part of semantic evaluation.

## Adding a fact family without adding another pipeline

まずV5の型、validator、calendar、scheduler、既存試験に対応する意味があるか確認する。必要な事実種類をtyped deltaとschemaへ足し、同じtransactionを通す。新しい権限・更新エンジン・別の正本は作らない。

拡張時には、追加・訂正・取消・同一ターン内参照、系譜と依存、checkpoint往復、providerの語彙、現在参照view、投影、予定配置、rendererの必要情報、traceで失われないことを確認する。全consumerに無関係なswitchを足す前に、共有の責任へ置けないかを判断する。型で閉じた対応表は網羅性を検査し、未知の欄を無言で無視しない。

既存の日付規則や学習ペースの意味がVNextの型で表現できない場合は、移植済みと呼ばない。機能の欠けとテストの未到達はIssueに残し、合格分母から黙って除外しない。

## Scale is several independent dimensions

予定とactive factsの数、同じ事実の訂正履歴の深さ、一つの作業内の候補数、期間内の繰り返し回数、provider入力量、checkpoint/trace容量、I/Oと同時更新を分けて測る。一つの小さな実APIコーパスの全成功は、これら全てのスケーラビリティの保証ではない。

索引を作る場合は一回の処理・同じrevisionの中に閉じる。古い計算を返すグローバルcache、履歴の無断削除、任意の利用上限、別サーバーや汎用frameworkの追加は初期解ではない。測定で重複走査が示された箇所だけ、同じ意味を保つ単純な索引や一回走査を検討する。

providerにはactive factsと投影の文脈が渡る。過去の全履歴を送らなくても、active factsが増えれば入力は増える。出力token上限は入力文脈の予算ではない。将来の文脈選択では対象、独立節、必要な依存を失わない対照試験が必要で、先頭N件への切捨てで成功率を作らない。

checkpointの既存2 MiB上限を超える可能性は、モデルの文脈上限とは別である。上限試験では既存の保存状態が壊れないことと利用者への回復経路を確認する。上限に未到達の小さな測定から容量を保証しない。ブラウザ・Firestore・複数端末の負荷/競合は、その実際の境界で別途確認する。

時間の測定は同じ版・条件で複数回行い、中央値と入力規模を記録する。CIの偶然の負荷を製品不良としないため、適切な場合は処理回数も測る。1000版などのstressを、実際の週間利用に必須の機能要件と偽らない。測定結果と根拠はIssue #926に置く。

## Comments and regression tests are a pair

コメントは「なぜこの順序か」「何を変える権限がないか」「どの不変条件を守るか」「どの試験がそれを守るか」を境界の近くで短く説明する。逐語的な処理説明や過去のケース名だけを増やさない。実装を変えるときは対応コメントと試験も同じ変更で照合する。

重要な性質は、入力順の変更、無関係な事実の追加、ID/表示名の変更、同等な更新表現、再送、取消と再追加、日跨ぎ、失敗後の復帰、保存・再読込でも維持されるかを試す。意図的に旧挙動へ戻したときに試験が失敗することも、有効な回帰の確認になる。実際に到達する経路と独立oracleを持たない反例を合格必須にしない。

主な実装入口は `weeklyPlanningVNextTypes.ts`、`semantic/weeklyPlanningVNextTransaction.ts`、`weeklyPlanningVNextWorkIdentity.ts`、`projection/weeklyPlanningVNextProjection.ts`、`application/weeklyPlanningVNextExperimentalSession.ts`。S01/S02/S03の履歴・probeと最新の閉鎖結果はIssueの監査記録を参照する。

## Adoption is a separate decision

この文書があること、ローカルの性質試験が通ること、モデルの合成コーパスで全問正解になることは、本番接続の許可ではない。最新の同一版に対する必要な型・単体・統合・実API・ブラウザ・保存/復元・trace・独立監査を確認する。Jevは解釈用の閉集合選択であり、採否と検証は独立の証拠に従う。本文を将来の未実装機能や無制限の規模の保証として読まない。
