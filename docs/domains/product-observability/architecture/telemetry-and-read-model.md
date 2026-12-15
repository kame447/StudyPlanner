# Product Observability Telemetry and Read Model Architecture

Status: canonical architecture contract
Updated: 2026-10-03
Owning Issues: #213, #308
Parent requirement: `../spec/console-requirements.md`

## 1. Problem statement

現在の管理者向けデータ取得は、通常のplanner collectionをbrowserから広く読み、表示時に集計する経路を含む。この方式は少人数では単純だが、ユーザー数、保存record数、分析指標が増えるほどadmin pageを開くたびにread量と転送量が増える。

一方、週間計画traceは詳細な障害調査には有用だが、prompt、response、state diff等の高感度・高容量情報を持ち得る。長期の利用分析をtraceの全件scanで成立させる設計にはしない。

AI requestについても、clientにはevaluation向けmetrics計測が存在するが、process memory / consoleを中心とするため、production analyticsのdurable sourceにはできない。

このarchitectureは、product behaviorのauthorityを変更せず、観測だけを独立して成立させる。

## 2. Architectural invariants

次の不変条件は実装方式より上位とする。

- telemetry failureはplan、actual、weekly planning、approval、save等のproduct resultを失敗させない
- telemetryはauthorization、scheduler decision、Fact Graph、saved planner dataのauthorityにならない
- raw contentと長期analytics metricを同じretention / access contractで保存しない
- admin UI componentはcollection scan、aggregation、pricing calculation、metric semanticsを所有しない
- request/eventのretryで同一行動を二重計上しない
- raw UID、email、prompt本文、assistant本文をlightweight metricの標準fieldにしない
- API key、Authorization token、Firebase token、provider secretをどのobservability payloadにも保存しない
- WAU / MAU等のdistinct actor metricをdaily countの単純加算で算出しない
- latency percentileをdaily p95の平均で算出しない
- existing weekly-planning traceからplanning truthを再推論しない
- observability read modelが遅延または欠損してもproduct runtimeを継続できる
- 登録ユーザー数をactivity telemetryのfirst activityから推測しない
- profile registration indexが不完全な期間内新規登録数を0へ補完しない

## 3. Considered architectures

### Candidate A: browser-side full scanを拡張する

現在のadmin user summaryと同様に、profiles、plans、actuals、todos、trace等をbrowserで取得し、その場で全指標を計算する。

支持する証拠は、既存実装を最小変更で再利用でき、初期ユーザー数が少ない間は理解しやすいことである。

この案が妥当になる条件は、データ量が長期的に小さく、admin利用頻度も低く、AI request等の新規metricsを既存collectionから十分再構成できる場合である。

しかし、ユーザー増加に比例してFirestore readと転送量が増え、period trendを表示するためにさらに広いscanが必要になる。AI requestのtoken / latency / failure等はplanner dataから再構成できない。個人情報をbrowserへ過剰に転送しやすい。

blast radiusはUIとdata serviceへ集計責務が集中し、後からserver-side read modelへ移す際に大きい。

よって最終architectureとして採用しない。

### Candidate B: raw event journalだけを作り、毎回queryする

すべてのproduct actionとAI requestをappend-only eventとして保存し、管理画面が期間filterでeventをqueryしてその場で集計する。

支持する証拠は、event historyが残るため柔軟な後追い分析ができ、planner collectionの全件scanを避けられることである。

この案が妥当になる条件は、event volumeが十分小さく、query costとlatencyが許容され、保持期間も短い場合である。

しかし、Overviewを開くたびに大量eventを読み直す問題が残る。distinct actor、rolling window、latency distribution等の集計がbrowserへ漏れやすい。長期分析のためevent retentionを延ばすほどprivacyとstorage costが増える。

blast radiusはevent schemaが事実上BI schemaになり、後から集計層を入れる際にconsumer依存が増える。

よってraw event journal単独は採用しない。

### Candidate C: lightweight telemetry + aggregated read model + detailed trace

軽量eventを短中期の観測journalとして保存し、それをserver-side aggregationが管理画面向けread modelへ投影する。高感度な詳細traceは別のrestricted / short-lived diagnostic layerとして維持する。

この案は、現在のplanner dataとweekly-planning traceの責務を崩さず、管理画面の日常的なread量をboundedにできる。AI/API metricsも本文を保存せず長期傾向を保持でき、必要な障害だけtraceへdrill downできる。

この案が誤りになる主な条件は、実際の運用で集計read modelが不要なほどevent volumeが恒常的に小さい、またはaggregation運用コストがraw queryより大きいことが計測で示された場合である。その場合でもUI contractをread model interfaceに限定していれば、内部implementationを簡略化できる。

blast radiusは新規ingestion / aggregation責務が増える点にあるが、既存product runtimeとUIから分離でき、段階導入可能である。

このためCandidate Cを採用する。

## 4. Logical layers

### Layer 1: Lightweight telemetry

長期傾向を作るための小さいstructured eventである。

本文を持たず、allowlistされたdimensionと数値だけを保存する。

初期taxonomyは概念レベルで次の4系統とする。

- product activity
- AI/API request metric
- weekly-planning outcome projection
- observability/system health event

event catalogはdiscriminated unionで管理し、任意`metadata: Record<string, unknown>`をproduction contractにしない。unknown fieldはingestion境界で拒否し、将来のPII混入を防ぐ。

### Layer 2: Aggregated read model

Overviewや各analytics pageが通常読むprojectionである。

少なくとも次のread modelを独立責務として提供する。

- service overview
- user activity / user summary
- AI usage
- planning quality
- system / pipeline freshness

UIはこれらのtyped query serviceだけを使用し、元eventやplanner collectionから同じ指標を再計算しない。

### Layer 3: Detailed diagnostic trace

個別障害調査だけに使用する高詳細データである。

週間計画trace等の既存feature-owned diagnostic storeを含む。

product-observabilityはtraceのruntime schema ownerにならない。restricted adapterを通じて必要なprojectionだけをLog Explorer / Debug Bundleへ提供する。

## 5. Telemetry source boundaries

### Client product activity

予定操作、学習実績、教材操作、app active等、clientでしか直接観測できない行動は`ProductTelemetryPort`相当のbest-effort boundaryから送信する。

product operation成功をtelemetry write成功に依存させない。

clientはraw Firebase UIDをevent payloadへ埋め込まない。authenticated ingestion側がactor identityを付与する。

### AI proxy

productionのAI request metricは可能な限りAI proxy側をcanonical observation pointとする。

proxyは実際に使用したprovider/model、purpose、usage、latency、HTTP/provider outcomeを知るため、client推測より信頼できる。

provider responseをユーザーへ返すことをmetric persistence成功に依存させない。metric write failureはbest-effortで記録し、AI response自体は返す。

quotaでprovider call前にrejectした場合も、`quota_rejected`としてrequest attemptを観測できるようにする。

local developmentでdirect providerを使用する経路はproduction aggregateのcanonical sourceにしない。必要なら`environment=development`として分離する。

### Weekly planning

週間計画analyticsはtrace本文を読み解いて状態を推測しない。

weekly-planning application layerが既に決定したtyped lifecycle/outcomeを、observability adapterへprojectionする。

例としてsession start、preview generated、approval completed、save completed、failed、fallback、repair、stale、unscheduled等を扱う。

planning eventの意味と発火条件はweekly-planning ownerが定義し、product-observabilityは集計方法だけを所有する。

### Account registration

登録ユーザー総数と期間内新規登録者はproduct activity telemetryから導出しない。登録済みだがまだ観測対象actionを行っていないユーザーを欠落させるためである。

current Firebase implementationでは`profiles`を登録済みaccountのproject-local authorityとして維持する。新規profile作成時にFirestore server timestamp `registeredAt`を記録し、Security Rulesで`registeredAt == request.time`を要求する。作成後のowner updateでは`registeredAt`を変更可能fieldに含めない。

legacy profileはservice-account boundaryのbounded backfillで既存`createdAt`をcanonical Firestore timestampへ移行する。解釈不能値を現在時刻やfirst activityで補完しない。

Overviewの日常readではprofiles本文をbrowserへ全件転送せず、server-side COUNT aggregationを使用する。profile総数とcanonical `registeredAt`を持つprofile数が一致しない間、総登録数は返してよいが期間内新規登録数は`unknown`として扱う。

登録数はFirebase project全体のaccount registrationであり、production / preview等のobservability event environmentとは別scopeである。read modelは`scope = firebase_project`を明示し、UIがenvironment別登録数と誤解しないようにする。

## 6. Common event envelope

すべてのlightweight telemetryは共通envelopeを持つ。

最低限次を含む。

```text
schemaVersion
eventId
eventType
occurredAt
observedAt
actorSubjectId
environment
appVersion
source
correlation
payload
```

`occurredAt`は発生時刻、`observedAt`はserver ingestion時刻とする。serverは`observedAt`をclient入力から信用しない。

`source`はfeature / component family等の低cardinalityなoriginをtyped enumで持つ。

`correlation`は存在する場合だけ次を持つ。

```text
appSessionId
featureSessionId
requestId
traceSessionId
stateRevision
```

任意のURL、email、free-form user textをcorrelationへ入れない。

## 7. Identity contract

analytics eventの基本join keyは`actorSubjectId`とする。

`actorSubjectId`はraw Firebase UIDとは別のopaque identifierであり、server-side `ActorIdentityResolver`が認証済みUIDから解決する。

実装はserver-managed random ID + restricted directoryを第一候補とする。telemetry storeにはraw UIDを複製しない。

restricted actor directoryだけが次のmappingを知る。

```text
firebaseUid <-> actorSubjectId
```

通常のanalytics queryはdirectoryを必要としない。

管理者が既知ユーザーからログへdrill downする場合、admin-authorized resolverがUIDをactorSubjectIdへ変換する。逆方向にuser profileを表示する場合もrestricted resolverを経由する。

管理者のemail完全一致検索はFirebase Authのserver-managed user recordを正本とし、`emailVerified == true`の現在emailだけを照合する。利用者が編集できる`profiles.email`は検索条件にも検索結果のemailにも使わない。Auth上のUIDを先に確定し、profileは表示名・登録日時の付加情報としてだけ読むため、profileが未作成・旧emailのままでも確認済みemailから調査できる。UID・ユーザー名の完全一致検索は従来のprofile検索と最大5件の境界を維持し、選択済みUIDを1回のAuth batch lookupへ渡して結果emailを取得する。Authに存在しない、またはメール未確認のUIDもUID/表示名の調査対象として保持するが、確認済みemailは空欄とし、UIは「確認済みメールなし」と表示する。ユーザー名は自己申告の表示名であり、本人確認済み識別情報として扱わない。

Workerは既存service-account credential providerを再利用し、Auth専用に`https://www.googleapis.com/auth/identitytoolkit` scopeのOAuth tokenを取得・再利用する。既存Firestore callerの`datastore` scopeは変更しない。`POST https://identitytoolkit.googleapis.com/v1/projects/{projectId}/accounts:lookup`にはWorker service accountの対象projectに対するIAM permission `firebaseauth.users.get`が必要である（[公式API契約](https://docs.cloud.google.com/identity-platform/docs/reference/rest/v1/projects.accounts/lookup)）。権限・credential・API設定の不足やAuth障害、応答検証失敗はこの管理者本人検索の明示的な503とし、profile emailへfallbackしない。他の管理readや利用者のログイン・予定保存はこの追加Auth lookupを呼ばない。メール・token・provider error本文をログへ記録しない。本番IAMの現状確認・権限変更はこのコード修正の検証範囲に含まず、運用ownerが配備前に必要権限を確認する。

actor directoryはaccount deletionに追随し、deleted accountを永久に再識別できるmappingとして残さない。

## 8. Idempotency and delivery

telemetry deliveryはat-least-onceを許容し、ingestionをidempotentにする。

client-origin eventはclient-generated correlation IDをそのままFirestore document authorityにせず、authenticated actor scopeとeventIdを組み合わせたserver canonical keyでdedupeする。

weekly-planning lifecycleのようにstate revisionを持つeventは、可能な場合`featureSessionId + stateRevision + eventType`をstable dedupe materialとして利用する。

AI request metricのeventIdは、観測対象のserver invocationごとにserverが生成する。実際のprovider呼出しが再度発生するclient retryは別のusageとして記録し、同じinvocationの同じmetric writeの再送だけを既存のactor-scoped immutable keyでdedupeする。

`X-StudyPlanner-AI-Request-Id`は保存identityやquotaのauthorityではなく、8〜160文字の既存ID形式を満たす場合だけ`correlation.requestId`に保持する。Jevが実行された場合の既存parent-turn correlationを優先し、有効なclient correlationがない場合はserver event IDを相関のfallbackとする。管理read modelとtraceのjoinは引き続き相関情報を利用し、eventIdの一致を要求しない。

retryで同じeventが再送されてもaggregateを二重加算しない。

## 9. Event taxonomy

### Product activity event

本文を持たず、featureとactionだけを記録する。

初期action候補は次のようなtyped catalogとする。

```text
app_active
plan_created
plan_updated
plan_deleted
actual_recorded
actual_updated
actual_deleted
todo_created
todo_completed
todo_updated
material_created
material_updated
weekly_planning_opened
```

このcatalogは「利用ユーザー」の意味に影響するため、追加時はmetric semanticsを同時に監査する。

### AI request metric

最低限次を持つ。

```text
operationKind
purpose
phase
provider
model
status
errorCategory
promptTokens
completionTokens
totalTokens
cachedTokens (providerが返す場合)
durationMs
requestBytes
responseBytes
pricingVersion
estimatedCostMicros
```

`status`と`errorCategory`は分離する。

初期error categoryは、少なくともquota rejection、timeout、network failure、provider HTTP error、empty/invalid provider response、schema/validation failure、cancelled、unknown failureを区別できる契約とする。

provider error body全文はlightweight metricへ保存しない。

### Planning outcome event

少なくとも次のdimensionを持てるようにする。

```text
featureSessionId
outcomeType
turnIndex
stateRevision
previewCount
unscheduledCount
fallbackUsed
repairUsed
staleObserved
approvalFailureObserved
appVersion
schedulerVersion
promptVersion
model
```

実際のlifecycle event catalogはweekly-planning canonical contractとの対応を確認してから固定する。

#### Typed question and rejection dimensions (#213 / Stage B SB11)

planning turnが最後に尋ねた質問と、失敗した理由を、**閉じた列挙の件数だけ**で記録する。利用者の発話・質問文・題名・IDは含めない。

- `question_asked` outcomeは `questionCode`（`PLANNING_QUESTION_CODES`、VNextの質問codeと同じ12値）を持つ。`failed` outcomeは任意で `rejectionReason`（`PLANNING_TURN_REJECTION_REASONS`）を持つ。この2つは自分のoutcomeだけが持てる。別のeventが持つ、または値が列挙の外ならingestionが拒否し、rollupは列挙の外の値を数えずに捨てる。
- 他のeventにはこの2 keyを付けない（古いWorkerが受け付ける形を変えない）。optional invitationは「利用者が答える質問」ではないので数えない。
- read modelは `ObservabilityPlanningAggregate` の `questionCodeCounts`・`rejectionReasonCounts`（optional）に件数を持つ。**欠損は未計測で、0ではない**。期間の集計は、これを持つ日のrollupだけを合算し、その日数を `questionCountDays` に持つ。持つ日が1つもなければ未計測のまま。admin overviewは「未計測」と「計測した日数」を表示する。
- `question_asked` は計画の段階（journey）ではなくdimensionなので、利用者の `lastPlanningOutcome` にはしない。
- 目的: 質問や拒否の発話形の頻度（T）を、推測でなく実測で出す。Worker（ingestion）を先に配信してからClientを配信する。

### System health event

telemetry ingestion failure、rollup failure、stale read model等、観測基盤自身の状態を表す。

同じtelemetry pipelineが完全停止した場合に自分自身のfailure eventも保存できないため、healthはlast-success checkpointやWorker/runtime logs等の独立signalも利用する。

## 10. Storage model

canonical contractはlogical roleをownerとし、physical collection名は実装で変更可能とする。

current stackでの第一候補はFirestoreを利用する次の分離である。

```text
observability_events
observability_actor_directory
observability_actor_day
observability_user_summary
observability_daily_rollups
observability_rollup_state
```

AI request eventをvolume/index/retention上分離する必要がある場合は専用collectionへ分けてよい。ただしUI contractは物理collection名へ依存しない。

### observability_events

短中期のlightweight append-only journal。

`actorSubjectId` と `environment` で絞り `occurredAt` で並べ替えるquery shapeはcomposite indexが必須であり、定義は `firestore.indexes.json` で管理する。

### observability_actor_day

`actorSubjectId + localDate`で一意となるactivity presence marker。

同じユーザーが1日に100回操作してもactive user countでは1人として扱うためのdedupe projectionである。

### observability_user_summary

actorごとのfirst/last activity、主要feature最終利用、累積count等、Users pageでbounded readするためのprojection。

profile dataのauthorityにはしない。

### observability_daily_rollups

日次のservice / AI / planning aggregate。

count、token sum、estimated cost、status count、mergeable latency distribution等を保持する。

### observability_rollup_state

aggregationのcursor、last successful run、freshness、schema version等を保持する。

## 11. Aggregation model

aggregationはbrowserで行わない。

`RollupEngine`相当のserver-side processがlightweight journalを読み、idempotently read modelを更新する。

実装はCloudflare Worker scheduled job等を利用できるが、UI contractを特定schedulerへ結合しない。

### Processing order

rollupは`observedAt + eventId`等のstable cursorで未処理eventを進める。

late eventは`occurredAt`に対応する過去bucketを更新できるようにする。

cursorを先に進めてaggregate writeを失う状態を禁止し、checkpoint更新とprojection適用のatomicity / retry contractを実装時にtestする。

### Active users

DAUはactor-day markerのdistinct countを使用する。

rolling 7-day / 30-day distinct actorはdaily countの加算では算出しない。

current implementationはactor-day markersまたはuser summaryを用いたexact projectionを第一候補とする。将来volumeが増えた場合はcardinality sketch等へ内部実装を変更してよいが、metric semanticsと誤差表示を変えずに導入しない。

historical WAU / MAU trendは日次rollup生成時にrolling windowのdistinct actor数を保存する。

### Reporting calendar ownership

集計timezoneは `shared/productObservabilityReadModel.ts` の定数を正本とし、集計日変換・UTC暦日移動・日付列挙は `shared/productObservabilityDateRange.ts` が所有する。管理画面の既定期間、browser query fallback、Workerの集計窓はこの共通境界を利用し、実行端末のtimezoneやDSTから日付規則を再定義しない。入力妥当性、許容期間、各APIのエラー契約はそれぞれの入口が引き続き所有する。

### Registered users

登録ユーザー総数はprofile authorityのserver-side COUNTで取得する。期間内新規登録数はcanonical Firestore timestamp `registeredAt`のrange COUNTで取得し、reporting timezoneのAsia/Tokyo日付境界をUTC instantへ変換する。

`firstActivityAt`や`observability_user_summary`の件数を登録者数へ代用しない。登録はしたがまだ観測対象行動がない利用者を欠落させるためである。

legacy backfill完了可否はcheckpointだけで決めず、profile総数とcanonical registration timestampを持つprofile数のCOUNT parityをread時に確認する。不一致なら期間内新規登録数は`null`とし、UIが0人と誤表示しないようにする。

### Latency percentile

期間全体のp50 / p95をdaily percentileの平均から作らない。

AI rollupにはmerge可能なlatency histogramまたは同等のdistribution summaryを持ち、期間bucketをmergeしてpercentileを算出する。

bucket境界は実装contractでversion管理し、変更時に異なるversionを無条件mergeしない。

### Cost

推定費用はversioned pricing catalogを使用する。

pricing catalogはmodelごとのinput / output / cached等の単価とeffective periodを持つ。

request metricには利用した`pricingVersion`と推定費用を保持する。価格不明requestは0円にせず`unknownCostCount`へ分離する。

## 12. Read model interfaces

UIは少なくとも次のapplication query interfaceを通す。

```text
getOverview(range)
getUserTrend(range)
searchUsers(filter, cursor)
getUserObservabilityDetail(actorSubjectId, range)
getAiUsage(range, dimensions)
getPlanningAnalytics(range, dimensions)
searchOperationalLogs(filter, cursor)
getSystemObservabilityStatus()
getDebugBundle(selection, detailLevel)
```

実際のTypeScript interface名はimplementation時にcode conventionへ合わせる。

query resultには集計値だけでなく、`dataThrough`または`lastUpdatedAt`等のfreshness metadataを含める。

read modelが古い場合、UIは最新値のように黙って表示しない。

## 13. Diagnostic adapter and Log Explorer

Log Explorerはすべてのraw storeへ直接アクセスする巨大componentにしない。

featureごとにdiagnostic adapterを置き、共通の`OperationalLogEntry` projectionへ変換する。

週間計画ではcurrent trace repository / restricted admin APIがsourceとなる。

共通projectionは少なくとも次を持つ。

```text
timestamp
severity
feature
actorSubjectId
featureSessionId
requestId
traceSessionId
entryType
summary
detailRef
```

`summary`へ大量のraw JSONを埋め込まない。

full detailは`detailRef`からrestricted fetchする。

## 14. Debug Bundle contract

共通bundle formatは`studyplanner-debug-bundle-v1`から開始する。

概念schemaは次の構造を持つ。

```text
schema
bundleId
generatedAt
selection
correlation
versions
telemetrySummary
diagnosticEvidence
redaction
truncation
```

`selection`は対象actor/session/request/time rangeを表す。

`versions`は存在する範囲でappVersion、telemetrySchemaVersion、traceSchemaVersion、model、promptVersion、schedulerVersion等を持つ。

`diagnosticEvidence`はsource featureのrestricted adapterが許可した情報だけを入れる。

raw contentを含むbundleと含まないsummary bundleを区別できる`detailLevel`を持たせる。

truncationが発生した場合は黙って省略せず、対象field、元件数、含有件数をmetadataへ残す。

## 15. Data classification and retention

observability dataを概念上3段階へ分ける。

### Aggregate

個人を識別しない日次集計。

長期trendに必要なため、初期default retentionは約13か月を候補とする。

### Pseudonymous lightweight telemetry

actorSubjectIdやrequestIdを含むが本文を持たないevent / user summary。

初期defaultとしてraw eventは90日程度を候補とする。actor summaryはaccount lifecycleに追随する。

### Detailed diagnostic

prompt、response、user input、state diff等を含み得る高感度trace。

保持期間とconsentはfeature owner、とくにweekly-planningではIssue #45のcontractを優先する。

上記日数は初期運用defaultであり、privacy/legal reviewまたは実際の調査必要期間により短縮できる。延長は「分析に便利」という理由だけで行わない。

## 16. Access and trust boundary

clientからobservability Firestore collectionへ直接read/writeさせない構成を第一候補とする。

authenticated ingestion endpointがFirebase sessionを検証し、server-side actor identity、observedAt、environment等を付与する。

admin readも既存AdminGuardだけに依存せず、backend/rules側でadmin権限を検証する。

telemetry eventはsecurity audit logではない。client-origin eventはユーザー自身の行動観測として扱い、課金・権限・不正判定の唯一の根拠にしない。

profile registration timestampは例外的にaccount registrationのauthorityへ関与するため、client-provided時刻を信用しない。新規作成はFirestore server timestamp、legacy補完はservice-account boundaryに限定する。

## 17. Failure model

### Ingestion failure

client telemetry送信失敗はproduct action成功後に切り離して処理する。

bounded retryは許可するが、無限queueやlocalStorageへの無期限raw event蓄積は行わない。

### Telemetry admission budget (#715)

`/observability/events` authenticates Firebase UID, then consumes only `telemetry:uid:minute` and `telemetry:uid:day` through the existing `AI_QUOTA` Durable Object. The object name is `telemetry:uid:` plus the complete URI-encoded UID; there is no truncated key or shared IP bucket. Client activity, planning outcomes and optional client census share this admission budget; provider-generated AI metrics use their existing server path. No AI request budget or other endpoint is consumed or changed. Preflight, disallowed origin and unauthenticated requests consume no telemetry quota. Authenticated malformed requests still consume admission, before JSON/storage work.

The fixed policy is **1,200 requests per minute and 20,000 per Asia/Tokyo day** (same daily reset as AI quotas), with no client batching or retry amplification. The client sends one HTTP request per event (`productTelemetryRemoteSink.ts`); `observedPlannerRepository.ts` emits one activity per successful mutation, one per plan/material in bulk mutations, and one app-active marker per loaded user. Planning emits typed lifecycle/quality events (`weeklyPlanningOutcomeObservability.ts`), and optional census adds start/closure (`semanticTurnCensus.ts`). The 500-item persisted preview bound permits a large save burst, so 1,200 allows two such sets plus lifecycle/census headroom. The daily budget allows about ten outcomes for each of the existing 1,000 daily chat requests plus twenty 500-item saves; normal human telemetry is much lower. These are admission limits, not scheduling or save limits.

An exhausted budget returns JSON `429` with `retryAfterSeconds` and `Retry-After`, retaining CORS/no-store conventions. If the binding/RPC is unavailable, admission **fails closed with 503** and performs no telemetry storage work. This preserves the resource protection during quota outages: best effort means observation may be absent while product work succeeds, not that an unmetered persistence path must remain open. The client port absorbs asynchronous HTTP failures; no new queue or retries are added. Actual plan create/update and planning-save telemetry are verified against a real synthetic 429 sink. Operators should treat quota-related omission as missing telemetry, not proof of no activity.

### Counter domains and retained-event exclusions (#715)

Shared numeric observation domains are `OBSERVABILITY_COUNTER_LIMITS` in `shared/productObservabilityContract.ts`. Admission rejects values outside those domains using the existing telemetry validation errors; unknown measurements remain `null`. These are telemetry safety bounds, not new planning lifecycle limits.

| Counter | Inclusive maximum | Product evidence and headroom |
| --- | ---: | --- |
| `turnIndex` | 100,000 | `weeklyPlanningStateCodec.ts` retains 200 messages; `weeklyPlanningTracePrivacy.ts` admits at most 100,000 session entries. Trace turn indexes increment once per turn (`weeklyPlanningTraceRuntime.ts`). This permits hundreds of times a normal retained conversation. |
| payload/correlation `stateRevision`, AI decision `inputRevision` | 1,000,000 | The planning graph starts at zero and revisions advance through accepted contributions; `weeklyPlanningStableV5SessionCodec.ts` bounds persisted sessions to 2 MiB. No hard lifetime turn/revision ceiling exists, so this observation bound deliberately allows ten revisions per 100,000-turn envelope, rather than claiming the retained-message cap limits lifetime revisions. |
| `previewCount`, `unscheduledCount` | 100,000 each | `weeklyPlanningStateCodec.ts` admits 500 persisted draft/preview items, and `weeklyPlanningNumericSafetyV5.ts` bounds generated chunks at 512 per workload. 100,000 permits about 200 such sets, including multi-task unscheduled work. |
| AI token counters, including optional cache/reasoning/completion metadata | 10,000,000 each | The chat request contract currently allows 4,096 output tokens and 160,000 input content characters (`shared/aiProxyContract.ts`); the observation domain leaves substantial room for other operations and future model budgets. It does not assert a provider context limit or estimate unknown tokens. |
| AI request/response bytes | 64 MiB each | Worker attachment/transcription bodies are bounded at 5/6 MiB (`worker.ts`); allow more than ten times the larger input and ample response headroom. |
| AI duration | 24 hours | A single synchronous provider attempt is an interactive operation; allow an entire day for runtime pauses and long failure observation. Fractional milliseconds remain valid. |
| AI estimated cost | 1,000,000,000 micros ($1,000) | A single bounded MVP model/attachment request, not account lifetime spend; deliberately generous headroom over the current versioned pricing catalog (`aiUsagePricing.ts`). Decision-reported USD uses the equivalent bound. |

Product activity has no payload counter; its optional correlation revision uses the same revision domain. Server AI metric admission applies the same shared checks before identity/storage work. Semantic-turn census is a separate bounded population and is not included in these activity/API/planning rollups.

Previously stored out-of-domain counter events are excluded from **all** activity, user, daily and planning projections. A numeric addition that would overflow an aggregate has the same exclusion policy. No values are clamped, zeroed or converted to unknown. Each event's projection candidates are staged separately and become visible only after every numeric invariant passes. The rollup checkpoint and accepted projections commit atomically with the cursor: `processedEventCount` counts projected events; `rejectedEventCount` counts excluded events; `lastRejectedEvent` retains the latest journal document pointer, observed time, environment and typed reason (`counter_out_of_domain` or `aggregate_counter_overflow`). The cumulative count and latest pointer are intentionally bounded evidence, not a new unbounded journal or complete rejection history. The original event remains under its existing retention policy.

Legacy checkpoints without rejection evidence mean zero exclusions. Overview preserves the evidence in its checkpoint; System exposes the count and latest reason, marks aggregation warning when exclusions exist, and displays the evidence through its existing component detail. These checkpoint counters cover all environments, like the existing processed-event counter. An operator must not interpret freshness after exclusions as complete measurement. Only the typed numeric overflow is recoverable this way: malformed structural data, transaction conflicts, Firestore failures and unrelated projection errors retain the existing fail/retry contract.

### AI metric persistence failure

AI provider callが成功している場合、metric保存失敗を理由にprovider resultを捨てない。

### Rollup failure

raw lightweight eventを保持したままrollup checkpointを停止し、次回retryで再開できるようにする。

UIは`dataThrough`を表示し、古いrollupを最新データのように扱わない。

### Registration index migration failure

legacy profileのregistration timestamp migrationはbounded scheduled maintenanceとして実行し、失敗をlogin、plan save、weekly planning、telemetry ingestionへ伝播させない。

migration未完了または解釈不能profileが残る場合、Overviewは総登録数を返しても期間内新規登録数をunknownのまま維持する。migration failureを0人と解釈しない。

### Diagnostic source failure

trace取得に失敗しても集計dashboardは利用できる。逆にanalytics read modelが失敗してもfeature-owned trace viewerまで連鎖的に失敗させない。

## 18. Migration from current admin data path

### Step 1: architecture first

Issue #213の最初のPRではUI/runtimeを書き換えず、本contractを正仕様として追加する。

### Step 2: telemetry foundation

no-op対応可能なtyped telemetry port、server ingestion、actor identity、AI proxy metric、planning outcome bridgeを追加する。

既存admin UIはまだcurrent pathを使用する。

### Step 3: shadow read model

新read modelを構築し、既存collectionから計算した現在値と比較できる範囲だけparity auditを行う。

比較可能なのは現在のplan/actual/todo等から再構成できる指標だけである。過去のapp open、過去AI token等、観測していなかった事実を後から捏造しない。

profile registrationは元profileが明示的に保持するlegacy `createdAt`を限定的にcanonical timestampへbackfillしてよい。解釈不能な値は捏造せず、migration readinessをfalseにする。

### Step 4: cut over analytics reads

Overview / Users等を新query serviceへ切り替える。

legacy full-collection scanをfallbackとして恒久維持しない。cutover後に障害がある場合はread model defectを修正する。

### Step 5: advanced console

AI/API、Planning Analytics、Logs、System、Debug Bundleを新architecture上で実装する。

### Step 6: remove obsolete admin aggregation

新read modelのverification後、不要になったbrowser-side full scan / duplicate aggregationを削除する。

削除前にcurrent UI / tests / migration / fallback responsibilityが残っていないことを確認する。

## 19. Historical data policy

telemetry導入以前の行動履歴を、現在のplanner documentsから完全なevent historyとしてbackfillしない。

`createdAt`等、元documentが明示的に持つ事実は限定的なhistorical snapshotとして利用できるが、「その日にappを使った」「そのAI requestで何token使った」等、記録していない事実は推測しない。

consoleは`計測開始日`を保持し、期間がtelemetry開始前を含む場合はデータ不完全であることを示す。

既存weekly-planning traceから過去analyticsを一括生成することもdefault migrationにはしない。trace retention、consent、schema variationがあり、analytics truthと混同しやすいためである。

## 20. Verification requirements for implementation PRs

実装時には少なくとも次を独立に検証する。

- event schema rejects unknown / sensitive fields
- authenticated actor identity cannot be supplied by client
- duplicate delivery does not double count
- telemetry failure does not fail product operation
- AI success survives metric persistence failure
- rolling distinct user count is not daily sum
- registered user count does not substitute first activity for registration
- registration timestamp cannot be client-forged or changed after profile creation
- incomplete registration backfill exposes unknown new-user count instead of zero
- latency percentile aggregation uses mergeable distribution
- unknown pricing is not treated as zero cost
- rollup retry preserves exactly-once projection semantics at the read model level
- account deletion removes/revokes actor identity mapping according to lifecycle policy
- admin read is denied to non-admin users
- Debug Bundle excludes secrets and reports truncation/redaction
- cutover read models match legacy calculations where comparison is logically possible
- UI never recomputes canonical metrics from raw collections

## 21. What would invalidate this design

このarchitectureを固定観念として扱わない。

運用計測の結果、event volumeが極端に小さくserver rollupが不必要、Firestoreがanalytics workloadに不適切、または別のmanaged analytics storeの方が大幅に安全・安価であることが示された場合、physical storage / aggregation implementationは変更してよい。

ただし、lightweight analyticsとdetailed traceの分離、metric semanticsの単一owner、best-effort observation、stable drill-down identity、UIからstorage/aggregation責務を外すという境界は、別案がこれらをより安全に満たす証拠がない限り維持する。

## 22. Worker subrequest budget and measurement

product-observability の Worker は Workers Free の 1 invocation あたり 50 external subrequests という上限内で動作させる。Paid plan や `limits.subrequests` の引き上げを前提にしない。Cloudflare の上限と redirect hop の計数規則は [Workers limits: Subrequests](https://developers.cloudflare.com/workers/platform/limits/#subrequests) を authority とする。

アプリケーション側は次の安全余白を持つ。

- 送信を試みた external request が 40 件に達した時点で sanitized warning を 1 回記録する
- 45 件までを hard ceiling とし、46 件目は送信前に拒否する
- budget 超過を admin client へ件数付きで返さず、既存の generic 503 contract を維持する
- OAuth token exchange、Identity Toolkit lookup、Firestore REST request を同じ invocation-local tracker で数える
- Google endpoint は `redirect: manual` とし、redirect response は失敗として扱う。手動追跡して追加 hop を発生させない

tracker は module-global singleton にしない。`fetch()` または各 scheduled invocation の開始時に生成し、その invocation 内で共有する service-account token provider から全 Firestore client へ伝播させる。計測値は Cloudflare runtime の内部カウンタではなく、Worker が送信直前に数える **attempted external requests** である。

completion log は invocation kind、固定の route / maintenance phase、合計、固定カテゴリ別件数だけを持つ。URL query、Firebase UID、actor/profile ID、Authorization、token、request/response body、secret は記録しない。client response にも計測値を含めない。

admin read の現行最大形は次のとおりである。`auth 3` は cold invocation の Identity Toolkit 1 + OAuth 1 + `admins` document 1 を表す。

| Admin path | 最大入力 | 最大 external requests |
| --- | --- | ---: |
| Overview | 93日 | 7 |
| AI/API | 93日 | 5 |
| Planning | 93日 | 4 |
| Users、enrichment ready | profile 25件 + 30日trend | 8 |
| Users、migration中 | profile 9件 + 30日trend | 42 |
| User investigation | event 100件 | 6 |
| Identity resolver | match 5件 | 6 |
| Logs | session 50件 | 5 |
| Log entries | entry 20件 | 6 |
| Debug Bundle | filterなし、200 entry scan | 15 |
| Debug Bundle | request filterあり | 7 |
| System | 固定 probe | 6 |

日付範囲と連番 entry は個別 GET の fan-out にせず、exact document name の Firestore `batchGet` を最大100件ずつ使用する。Firestore の `found` / `missing` は返却順を信用せず document name で要求順へ復元する。欠損日を隣の日付へずらさず、Overview の欠損日省略、Planning の0埋め、trace sequence / cursor の既存挙動を維持する。request body は Firestore の 10 MiB 上限未満であることを送信前に検査する。

OverviewとUsers trendは、daily rollup・active-user window・rollup checkpointの共通snapshot readerを使う。Overviewの最大93日でも95文書を1回のcross-collection `batchGet`へまとめ、登録者数の最大3回のCOUNTは維持する。これはHTTP request数の集約であり、要求文書数やFirestore課金readの削減を意味しない。

読み捨てる HTTP response body は status にかかわらず明示的に cancel または完全消費する。特に Firestore GET の 404、mutation の成功 body、non-2xx body を未処理のまま残さない。

Users list のactive-day countと最新のtyped error分類は、environment別user summaryのadditive enrichmentとして保持する。rollupはactor-day markerを新規作成した時だけactive-day countをincrementし、既存のtyped AI / planning error分類だけからlatest errorを更新する。profileのemail、username、Firebase UID等のPIIをobservability collectionへ複製しない。Usersの通常readはprofile 25件を1 query、actor directoryとuser summaryを各1 `batchGet`、daily rollup・active-user window・rollup checkpointを1 cross-collection `batchGet`で取得する。Users responseが30日trendも所有するため、browserはOverviewを並列取得しない。

rollout順序はPR merge → Pages自動配信 → Worker手動配信に固定し、merge後は速やかにWorkerを配信する。この間の新UI + 旧Workerでは、client serviceがUsers responseの`trend`または`enrichmentReady`欠損を旧shapeとして検出し、従来どおり30日Overviewを1回だけ追加取得してtrendへ正規化する。このfallbackは旧Workerの成功応答shapeの差だけを吸収し、legacy N+1がsubrequest上限へ達して返すgeneric 503は吸収しない。新shapeではUsers 1 requestを維持する。旧shapeの欠損enrichmentはunknownとして表示し、`0`、`null日`、`undefined日`を捏造・露出しない。新shapeのfieldが存在するのにnested valueが破損している場合はfallbackせず画面の既存エラー状態へ遷移する。旧UI + 新Workerは配信後も開かれている古いtabに限る。Workerのtop-level追加fieldはadditiveとし、既存user fieldの意味を維持する。既存型の拡張は、証明できないactive-day countだけを`null`にする場合に限定する。

additive enrichmentのmigration readinessは専用checkpointのenvironment完了状態だけで判定する。一部documentにfieldが存在するだけではreadyとしない。migration中はserverがpageを9件へclampし、従来のdirectory / summary / actor-day COUNT / recent-error queryをbounded fallbackとして使う。actorを持つのにsummary/enrichmentが証明できない場合はactive daysとrecent errorをunknownとし、0やabsentを捏造しない。profile cursorは9件目から継続できる。ready後にsummaryが欠損または未versionedならN+1へ戻らずunknownを返す。

user enrichment backfillはprofile registrationと同じscheduled phaseの残budgetで1 invocation最大17 summaryを処理する。各unitはactor-day COUNT 1回とrecent-error page 1回までとし、100 eventで30日境界またはtyped errorへ到達しなければactor cursorをcheckpointして次回再開する。summary query時のFirestore update timeをconditional bulk commitへ渡し、rollupが同じsummaryを更新した場合はsummary群とcheckpointをまとめて409/412 conflictにし、cursorを進めない。このupdate-time watermarkによりbackfillが新しいrollup値を上書きしない。既存のactor/environment equality + occurredAt order queryを再利用し、新しいcomposite indexは要求しない。

scheduled maintenance は phase 分割、bulk write、checkpoint と一体で budget 適用する。分割前の rollup → snapshots → backfill → retention を単一 invocation のまま「bounded」とは扱わない。

production の cron trigger はアカウント全体の trigger slot を増やさないよう、1 本の `* * * * *` とする。phase は実行開始時刻や `cron` 文字列ではなく、Cloudflare が渡す `scheduledTime` の UTC minute を 5 で割った余りだけで決める。

| UTC minute mod 5 | phase |
| ---: | --- |
| 0 | rollup |
| 1 | active-user snapshot |
| 2 | profile registration + user enrichment backfill |
| 3 | retention |
| 4 | no-op |

遅延実行でも予定時刻由来の phase は変えない。各 minute は別 invocation なので token provider、transaction、budget tracker を共有しない。no-op は token を取得せず external request 0 件で完了する。1分triggerは1日1,440 invocationで、Workers Free の日次100,000 request枠より十分小さい。

cold OAuth を含む scheduled phase の実測上限contractは次のとおりである。

| Phase / shape | External requests |
| --- | ---: |
| Rollup、empty | 6 |
| Rollup、20 event × 5 batch | 31 |
| Rollup、最後のbatchで transaction conflict 2回 | 45 |
| Active-user snapshot、dirtyなしの初回30日scan | 37 |
| Active-user snapshot、dirtyなし / current snapshotあり | 3 |
| Active-user snapshot、最大35 actor-day page + publish + dirty clear | 44 |
| Active-user snapshot、最大scan後の transaction conflict | 42 |
| Combined backfill、profile empty + user migration開始 / 両方completed | 7 / 3 |
| Combined backfill、profile 100件 × 2 + user enrichment 17件 | 44 |
| Retention、expiredなし / 4 collection × 100 delete × 2 batch | 5 / 19 |
| no-op | 0 |

rollup は1 batchを最大20 eventとし、既知のcheckpoint、actor-day、daily rollup、planning session、user summaryをtransaction token付きのcross-collection `batchGet` 1回で読む。session projectionから判明するplanning cohortも2回目の `batchGet` へまとめる。cursor確認、projection、checkpoint更新は同じtransactionでcommitし、競合してもcursorを先へ進めない。45件へ達したretryはfailure checkpointを無理に追加せず次回invocationへ繰り越す。

active-user snapshot はdirty sourceが空の場合だけjobと当日snapshotの2文書を先に確認する。jobがidleで当日snapshotが既にあれば、64 accumulatorを読まずに終了する。scheduled checkpointを含む文書キー数はこの定常経路で3となる（HTTPも3だが同じ尺度ではない）。jobがscanning、当日snapshotが欠損、またはdirty sourceがある場合は、従来の66文書の開始時snapshotとcommit transaction内の再読取比較を維持する。idle probeの一部を後続の書込みsnapshotに混ぜない。dirtyありの最大形は44 HTTPのまま、dirtyなしbootstrapの最大35page形は42 HTTPで、45のbudgetを変えない。

active-user snapshot はdirty sourceの1 revision・1 target dateだけを一度に処理する。最大35 pageで止まり、job state、date cursor、64 shardのpseudonymous actor accumulatorを保存する。長いscan中はFirestore transactionを開いたままにせず、scan後の短いtransactionでjob/shardの再読取が開始時と一致する場合だけcheckpointまたはsnapshotをcommitする。canonical `observability_active_user_windows` は30日すべてのscanが終わるまで更新しない。accumulatorはactor IDをfield keyにしたmapではなく、shardごとにsort済みactor IDとwindow flagを1個のcanonical string fieldへencodeする。これによりactorごとの自動single-field index entryを生成しない。各shardはFirestoreのdocument name・field name/value・32-byte overhead式で450,000 bytes以下とし、publish transactionは削除する64 shardのdocument storageと既定の昇順/降順index entry、canonical snapshot/jobの更新前後を保守的に合算して8 MiB以下であることを事前検査する（Firestore hard limit 10 MiBに2 MiBの余白）。HTTP request bodyもtransportで別途10 MiB未満を再検査する。完成時はcanonical snapshotのpublish、次のjob state、64枠のうち実在する全shardの削除を1 transactionへまとめる。開始時とtransaction内で全枠を再照合し、どちらでも不存在だった枠の削除だけを省く。古いjobのshardや空のshardも実在すれば削除する。dirty sourceは同じrevisionだけを別transactionでclearするため、途中で新revisionが入っても古いjobが消さない。publish後にclearが失敗した場合はjobがidleなので、次回は同じsourceを再scanしてからclearし、古い完了jobが再利用されたrevisionを誤ってclearするABAを避ける。

profile registration backfill はprofileのfield-mask updateとcheckpointを同じbulk commitへまとめ、その後の残budgetでuser enrichmentを最大17件進める。cold OAuthを共有した最大形はprofile 6 Firestore request + user enrichment `checkpoint 1 + summary page 1 + 17 × 2 reads + conditional commit 1 = 37` の合計44である。retention は既存と同じ順序で各collectionの先頭1件を確認し、既存expiry判定で期限切れの場合だけ通常のfull pageを新しく取得する。deleteとhasMoreは必ずそのfull pageから決め、probeで得た行を直接削除しない。これにより期限内データだけの定常経路は各collection最大1文書となる。全期限切れ時はprobe分のreadが増えるが、最大400 deleteを1 commitにまとめ、2 batch合計800 deleteの進行は維持する。この最大形は800→808返却文書、11→19 HTTPであり、改善量から隠さない。いずれもcommit失敗時にcheckpointだけ、またはmutationの一部だけが進んだ状態を作らず、次回同じworkを再試行できる。これらのquery shapeは既存の単一field/orderを維持し、新しいcomposite indexを要求しない。
