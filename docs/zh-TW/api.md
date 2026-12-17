[English](../api.md) | 繁體中文

# API

本頁說明所有端點共用的慣例：錯誤格式、分頁、有版本的文件、驗證、即時事件，以及從外部送入 LCM 的端點。端點清單與每個 schema 都在 OpenAPI 文件中；建立在此 API 上的 CLI 見 [cli.md](cli.md)。

## 參考

API 由手寫的 OpenAPI 3.1 文件 [`internal/api/openapi.yaml`](../../internal/api/openapi.yaml) 描述。執行中的伺服器在 `GET /api/v1/openapi.yaml` 提供它，不需驗證。

- 文件與已註冊的路由有任何一方不一致時，測試都會失敗。
- 整合測試會依 schema 檢查每個回應。
- 主控台的 TypeScript 型別由該文件產生。修改後，在 `web/` 執行 `npm run gen:api`，並 commit 重新產生的 `web/src/api/schema.d.ts`。

以下所有路徑都相對於基底路徑 `/api/v1`。

## 慣例

- JSON 欄位名稱用 camelCase；時間是 UTC 的 RFC 3339。
- 每個回應都帶有 `X-Request-Id` 標頭。呼叫端可以自己送一個（字母、數字、`-`、`_`、`.`，最多 64 個字元）；否則由伺服器產生。它會出現在存取日誌中。
- 資源型別不提供的路由（觀測服務、部署機器）回應 409 `unsupported`。
- 路徑不支援的方法回應 405 並帶 `Allow` 標頭；未知的路徑回應 404。

| 本文 | 上限 |
|---|---|
| JSON 請求本文 | 1 MiB |
| 單一 Resource、Policy 或 Module 文件 | 4 MiB |
| `POST /apply` | 16 MiB |
| Alert、heartbeat 與其他 ingest 本文 | 1 MiB |
| 一般 webhook 本文（`/hooks/{name}`） | 128 KiB |

超過上限的本文回應 413。

### 錯誤

每個錯誤都使用同一個封包：

```json
{"error": {"code": "version_conflict", "message": "...", "details": {}}}
```

| 狀態 | 意義 |
|---|---|
| 400 | 請求格式錯誤、未知欄位或參數不正確。 |
| 401 | 未驗證。 |
| 403 | 不允許，包含 token 範圍不允許該端點，以及跨來源的瀏覽器請求。 |
| 404 | 未知的資源或路徑。 |
| 409 | 衝突：版本不符（`version_conflict`）、鎖被持有（`lock_held`）、狀態無效（`invalid_state`）、影響範圍未確認（`impact_unacknowledged`）、路由不支援（`unsupported`）。 |
| 413 | 本文過大。 |
| 422 | 驗證失敗。`details.issues` 列出 `{path, message}` 條目。 |
| 429 | 被限流，並帶 `Retry-After`。 |
| 500 | 內部錯誤。 |
| 503 | 正在關閉、正在啟動，或相依項目無法使用。 |

`code` 是穩定的；`message` 給人閱讀。

### 分頁

清單接受 `limit`（預設 50，最大 500）與不透明的 `cursor`，並回應 `{items, nextCursor}`。最後一頁的 `nextCursor` 是 `null`。簡短的列舉（`/resource-types`、`/node-types`）只回應 `{items}`。`GET /audit` 改用 `before` 與 `nextBefore` 分頁（[稽核與 alert](#稽核與-alert)）。

### 文件與版本

Resource、Policy 與 Module 文件（`lcm/v2`）以 YAML（`application/yaml`）或 JSON 送出，並以 JSON 回傳。它們的格式見 [resources.md](resources.md#文件) 與 [policies.md](policies.md)。Policy 與 module 回應 `{document, version, updatedAt, updatedBy}` 加上各自的欄位；資源回應資源詳情。`ETag` 回應標頭帶有版本。

- `PUT` 需要 `If-Match: <version>`，加不加引號皆可。版本過期時回應 409 `version_conflict`，並在 `details.currentVersion` 帶有目前版本。
- Policy 與 module 以不帶 `If-Match`（或帶 `*`）的 `PUT` 建立。資源以 `POST /resources` 建立。
- Policy 與 module 保留舊版本：`GET /policies/{p}/versions` 與 `GET /modules/{m}/versions` 列出版本，`/versions/{v}` 讀取其中一版。
- `GET /resource-types` 描述各型別、它們的 adapter 與動作；主控台用它建構表單。
- `POST /validate` 檢查文件但不儲存。`POST /apply` 與 `GET /export` 是 `lcm apply` 與 `lcm export` 背後的 policy-as-code 端點（[policies.md](policies.md#policy-as-code)）。

## 驗證

瀏覽器用 session cookie `lcm_session` 驗證，它由 `POST /auth/login` 設定。指令碼送出 `Authorization: Bearer <token>`。`GET /auth/me` 回傳呼叫者。

- Session 或 `admin` token 可使用整個 API，但 token 管理與下面的帳號端點除外。
- `ingest` token 只能呼叫 alert、heartbeat、webhook 與 security-event 端點（[入站端點](#入站端點)），以及 `GET /auth/me`。其他端點一律回應 403，並在 `details` 帶有該 token 的範圍。
- 建立、列出與撤銷 token（`/tokens`）需要 session，所以外洩的 token 無法再產生更多 token。帳號端點（[帳號](#帳號)）與 secret（[Secret](#secret)）也是，原因相同。
- 來自其他 origin 的瀏覽器寫入會被拒絕，回應 403 `cross_origin`。送出 bearer token 且沒有 `Origin` 標頭的用戶端不受影響。
- 登入失敗會依用戶端位址限流：回應 429 並帶 `Retry-After`。在反向代理之後，請設定 `LCM_TRUSTED_PROXIES`，讓用戶端位址從 `X-Forwarded-For` 讀取（[install.md](install.md#遠端存取)）。
- `GET /health` 與 `GET /openapi.yaml` 是公開的。
- 遠端機器的 agent 在專用路由上使用自己的憑證（[遠端機器 agent](#遠端機器-agent)）。

誰可以做什麼，以及 token 與 secret 如何受到保護，見 [architecture.md](architecture.md#安全模型)。

## 資源與操作

所有型別的資源都在 `/resources` 之下。路徑中的 `{resource}` 是資源名稱，或用 `@<id>`，以不可變 ID 指向任何 incarnation；已封存的資源是唯讀的。

| 路徑 | 內容 |
|---|---|
| `/resources`, `/resources/{resource}` | 列出、建立、讀取與取代文件（清單的每一列帶 `firingAlerts`，即該資源正在觸發的外部告警數）；`/versions` 列出並讀取較早的版本，`/restore` 還原其中一個。 |
| `/resource-archives` | 已封存的 incarnation。 |
| `/resources/{resource}/phase` | 退役、恢復或解除納管（[resources.md](resources.md#身分與階段)）。 |
| `/resources/{resource}/impact` | 動作的 dependents 與 control dependents（[resources.md](resources.md#關聯與影響)）。 |
| `/resources/{resource}/checks/{check}/series`, `/summary`, `/timeline`, `/deployments`, `/backups` | 服務的健康檢查結果序列、使用摘要、時間軸、部署與備份組。目前的檢查是資源本身的一部分。 |
| `/resources/{resource}/output` | `GET` 本機服務自己輸出的最後 `lines` 行（1-500，預設 200），可指定一個 `instance`：`{source, lines, truncated}`。只接受 admin token，不快取，稽核為 `service.output`；沒有輸出的服務與主機未授權讀取時會被拒絕（[services.md](services.md#服務輸出)）。 |
| `/timeline` | 跨資源的時間軸。兩種時間軸都接受 `kinds` 與 `excludeKinds`（可重複或以逗號分隔）、`from` 與 `to`。 |
| `/connections` | 主機連線，唯讀；絕不回傳位址或使用者名稱（[resources.md](resources.md#連線)）。 |
| `/overview` | 一個回應就含主控台首頁所顯示的內容：各型別與健康的計數、需要注意的資源（最緊急的在前）、每個資源一天的每小時可用率與最新一筆時間軸紀錄、進行中的 run、自 `since`（預設 24 小時）以來的部署，以及正在觸發的 alert。 |
| `/attention` | 跨元件、需要營運者處理事項的單一清單（[console.md](console.md#首頁)）。類型有 `security`、`run`（最近一次執行失敗的已部署 policy，包括 LCM 自身備份失敗）、`alert` 與 `backupStale`（備份已開啟，但超過 48 小時沒有成功的備份，備份 policy 被暫停或刪除時就會如此）。 |
| `/self-backups` | LCM 自己的備份，最新的在前，包含失敗的：`enabled`（`LCM_SELF_BACKUP_KEEP` 為 0 時是 false）、`dir`（存放它們的目錄：`LCM_SELF_BACKUP_DIR`，否則是 `<data dir>/backups`）、`dataDir`、`policies`（已部署且含 `lcm.backup` 節點的 policy，各有 `paused`；空表示沒有任何東西在備份）與 `items`，也就是備份紀錄；失敗的紀錄在 `error` 說明原因。還原是指令 `lcm admin restore`（[operations.md](operations.md#還原)），不是 API 操作。 |
| `/host/components` | 與執行中執行檔比較的主機元件檔案，以及 `deploy` 的 `components.journal` unit（`journal`）；唯讀（[operations.md](operations.md#元件狀態)）。 |
| `/onboarding/plan` | `POST` 草稿，取得文件、驗證結果、每個管理項目的狀態，以及補齊其餘授權的 root 指令；不儲存任何東西（[resources.md](resources.md#加入資源)）。 |
| `/resources/{resource}/grants` | 資源的管理項目與主機已開放的授權；唯讀（[resources.md](resources.md#主機授權)）。 |

### 操作

機器與路由器的工作以持久化的操作記錄存放在 `/resources/{resource}/operations` 之下；`POST` 送出一筆，`/operations/{id}` 與 `/operations/{id}/resolve` 讀取與結案一筆。觀測（`/observe`）、`/history`、`/events`、`/capabilities`、`/maintenance`（含 `/preview` 與 `/exit`）與 `/identity/rebind` 屬於同一組。

受理不代表完成：回應顯示目前所知的內容，證據則保留在記錄中。電源請求帶有 idempotency key。規則見 [machines.md](machines.md#維護與電源請求) 與 [routers.md](routers.md#重新開機)。

## 帳號

這些端點需要 session；任何範圍的 token 都會得到 403，而 token 嘗試變更密碼或結束工作階段時，會以 denied 寫入稽核。密碼與工作階段屬於那一個管理員帳號。

| 端點 | 內容 |
|---|---|
| `POST /auth/password` | Body 是 `{currentPassword, newPassword}`（新密碼至少 8 個位元組，與 `lcm admin set-password` 的規則相同）。回應 204，並為發出請求的工作階段設定新的 `lcm_session` cookie，到期時間不變；這個帳號的其他工作階段全部結束。目前密碼錯誤是 422 `validation_failed`，`details.field` 為 `currentPassword`，以 denied 寫入稽核，並依用戶端位址與帳號計次：10 分鐘內 10 次，之後回應 429 並帶 `Retry-After`。密碼絕不會寫入稽核。 |
| `GET /auth/sessions` | 這個帳號尚未到期的工作階段，最新的在前：`id`、`createdAt`、`expiresAt` 與 `current`。工作階段沒有儲存其他任何資訊。 |
| `DELETE /auth/sessions/{id}` | 結束另一個工作階段（204）。發出請求的工作階段是 409 `conflict`；請改用登出。 |
| `POST /auth/revoke-other-sessions` | 結束其他所有工作階段，回應 `{revoked}`。 |

## 動作

服務動作在背景執行。`POST /resources/{resource}/actions/{action}` 回應 202 並帶 `actionId`；`GET /actions/{id}` 回報進度與結果，結果也會出現在時間軸與事件串流中。

- `?dryRun=true` 回傳計畫與影響範圍，不啟動任何東西。
- 對被其他資源依賴的資源執行破壞性動作時，本文需要 `"acknowledgeImpact": true`；否則回應 409 `impact_unacknowledged`，並在 `details` 帶有影響範圍。
- 群組動作使用 `POST /resource-groups/actions`（帶 `dryRun` 時為計畫，否則啟動）與 `GET /resource-groups/actions/{id}`（[resources.md](resources.md#群組動作)）。
- Policy run 以 `POST /policies/{p}/runs` 啟動，並在 `/runs` 下讀取。

## 事件

`GET /events` 串流 server-sent events：signal、run 與節點進度、時間軸條目、動作進度、資源變更，以及機器與路由器的觀測。每個事件是一個 JSON 封包 `{id, type, time, resource, resourceId, policy, run, data}`。

| 型別 | 內容 |
|---|---|
| `signal` | 行程內匯流排上的 signal：檢查、健康、生命週期、alert。 |
| `run`, `node` | Policy run 與節點的進度。 |
| `timeline` | 時間軸條目。 |
| `action` | 動作進度。 |
| `resource` | 文件或階段的變更。 |
| `observation` | 已儲存的機器與路由器事件。 |
| `catalog` | Policy 已部署或已取消部署。 |

用查詢參數 `resource`、`resourceId`、`policy`、`run` 與 `types`（以逗號分隔或重複給定）篩選；未知的型別回應 400。

- 串流是盡力而為。落後 256 個事件的用戶端會收到 `overflow` 事件並被中斷連線。任何中斷或 overflow 之後，請從 API 重新載入目前狀態與歷史。
- 每 15 秒送出一行註解 `: heartbeat`。每次 heartbeat 都會重新檢查憑證：token 被撤銷、使用者登出或 session 過期時，串流就會結束；session 串流也會在 session 到期時結束。
- 主控台使用 REST API 與這一條串流。

## 稽核與 alert

`GET /audit` 由新到舊列出稽核條目，預設每頁 100 筆（`limit`，最多 1000）。回應帶有 `nextBefore`；把它當作 `before` 送出即可取得下一頁。最後一頁為 `null`。篩選條件：

| 參數 | 符合 |
|---|---|
| `from`, `to` | 時間範圍（`from` 必須早於 `to`）。 |
| `actor` | Actor 名稱。 |
| `actorKind` | 只列出這些種類的操作者（`user`、`ai`、`token`、`system`），可重複或以逗號分隔。policy 的 run 以 `system` 身分行動。 |
| `action` | 確切的動作，或以點分隔的前綴，例如 `service`。 |
| `target` | 確切的目標，例如資源名稱。 |
| `routine` | `false` 會略過資安元件的例行條目（`security.ingest`、`security.observe`、`security.traffic`、`security.prune`）；預設 `true`。 |
| `excludeAction` | 略過這些動作的條目（完全比對），可重複或以逗號分隔；`動作:結果`（例如 `auth.login:ok`）只略過該結果。 |

`GET /alerts` 列出外部 alert，`state=firing`（預設）、`resolved` 或 `all`。

## Secret

Secret 是只寫的：沒有任何端點回傳值。三條路由都需要主控台 session；任何權限範圍的 API token 都會被拒絕，回應 403。

| 路徑 | 內容 |
|---|---|
| `GET /secrets` | 名稱，附 `state`（`set`、`missing`、`unusable`）、`source`（`file`、`environment`、`none`）、`modified`、`usedBy`（指名該 secret 的流程、模組、連線與資源），以及 `protected` 與 `protectedBy` 中的設定。文件提到但沒有任何東西提供的名稱列為 `missing`。 |
| `PUT /secrets/{name}` | 本文 `{value, password}`：建立（201）或更換（200）secret。`password` 是已登入帳號的密碼。 |
| `DELETE /secrets/{name}` | 本文 `{password, force, reason}`。只要仍有東西指名該 secret，就回應 409 `secret_in_use`，`details` 帶 `usedBy`，除非 `force` 為 true。 |

密碼錯誤回應 403 `reauthentication_failed`；失敗依帳號計數，與登入失敗相同，次數過多回應 429。受保護的 secret 回應 403 `secret_protected`，只由伺服器環境提供的回應 409 `secret_environment`。規則、上限與稽核項目見 [operations.md](operations.md#管理-secret)。
## 系統通知

`GET /system-notifications` 回傳管道種類、`configured`、policy 以 notify 節點 `system` 目標送出之訊息的佇列（`lastSentAt`、`pending`、`expired`、`dropped`、`lastError`），以及對外 `heartbeat` 的狀態。回應絕不含目的地或憑證，且需要 `admin` token。LCM 沒有自己的通知可以開關，所以這個路由是唯讀的；佇列如何運作見 [operations.md](operations.md#系統通知)。

## 入站端點

這些端點從外部送入資料給 LCM。`ingest` token 可以呼叫它們；本文上限同[慣例](#慣例)。

| 端點 | 用途 |
|---|---|
| `POST /hooks/alerts/{source}` | Alert。`{source}` 是 `alertmanager` 或 `generic`。回應 202 並帶 signal 的數量；格式錯誤的 payload 回應 400。指出受影響資源的 alert label 由 `LCM_ALERT_RESOURCE_LABELS` 設定（[operations.md](operations.md#設定)）。 |
| `POST` 或 `GET /heartbeats/{resource}/{check}` | heartbeat 檢查的 heartbeat（[services.md](services.md#健康檢查)）。檢查是其他種類時回應 409。 |
| `POST /hooks/{name}` | 一般 webhook，供監聽 `{name}` 的 `trigger.webhook` 節點使用。有 token 時可以啟動任何監聽器；沒有 token 時，只有驗證 HMAC 簽章（`hmacSecret`）的監聽器會啟動。回應 202 並帶 run ID。 |
| `POST /hooks/github` | 供 `trigger.git` 使用的 GitHub push 事件。設定了 `LCM_GITHUB_WEBHOOK_SECRET` 時，有效的 `X-Hub-Signature-256` 可取代 token；未設定時此端點需要 token。 |
| `POST /hooks/security`, `POST /hooks/security/traffic` | 資安元件 collector 的提交（[security.md](security.md#collector-契約)）。 |

在啟動復原完成之前，webhook 回應 503 並帶 `Retry-After: 10`，所以它們絕不會搶在復原之前啟動 run 或 watcher。

## 遠端機器 agent

[遠端機器](machines.md#遠端機器)由管理者登記，之後透過 agent 回報。

| 端點 | 用途 |
|---|---|
| `POST /resources/{resource}/enrollments` | 為 `adapter: agent` 的納管機器建立一次性加入代號。選用的內容 `{"serverUrl": "https://...", "security": true}`。回應 201，包含 `code`（只在這裡回傳）、`enrollment`（`expiresAt`，一小時後）、`serverUrl`、`binary`（`platform`、`sha256`、`size`）與 `command`，也就是要在機器上執行的 root 指令。機器有有效憑證時回應 409。會記入稽核。 |
| `GET /resources/{resource}/agent` | `state`（`notEnrolled`、`pending`、`active`、`revoked`）、最新的 `credential`（`createdAt`、`lastSeenAt`、`revokedAt`、`revokeReason`，以及 `agent`：`version`、`commit`、`platform`、`grants`、`dropped`）、尚未使用的 `enrollment`、LCM 自己的建置 `server`（`version`、`commit`），以及 `versionMatches`：agent 是否執行同一個建置（兩邊都有 commit 時比對 commit，否則比對版本），沒有憑證時為 `null`。 |
| `POST /resources/{resource}/agent/revoke` | 內容 `{"reason": "..."}`，最多 200 個字元。撤銷憑證並取消尚未使用的代號；回應 `credentialId` 與 `cancelled`。會記入稽核。 |

以下 agent 路由只接受機器憑證（`Authorization: Bearer lcm_agent_...`）。這些路由拒絕 session 與 API token，其他路由也一律拒絕機器憑證。

| 端點 | 用途 |
|---|---|
| `POST /agent/join` | 不需要憑證。內容 `{"code": "...", "agent": {...}}`。用代號換取這台機器的憑證：回應 201，包含 `credential`、`machineId`、`machine`、`documentVersion` 與 `config`。未知、已使用或過期的代號回應 401；失敗次數和登入一樣依用戶端位址限流。 |
| `POST /agent/report` | 憑證所屬機器的一份觀測報告。回應目前的 `documentVersion` 與 `config`。409 `version_conflict` 代表文件已變更，`details` 帶有新的設定。409 `conflict` 拒絕不比已儲存報告更新的報告，或與它相距小於機器間隔一半（至少 5 秒）的報告，agent 會丟棄。429 `rate_limited`（附 `Retry-After`）拒絕超過該速率（突發 120 份之後）的報告，以及一分鐘內變更兩次的 boot ID；agent 保留報告並重試。422 拒絕未選取項目的涵蓋狀態與超過 16 KiB 的快照（[遠端機器的健康與身分](machines.md#遠端健康與身分)）。 |
| `POST /agent/security/events`、`POST /agent/security/traffic` | [Collector 契約](security.md#collector-契約)，只限憑證所屬的機器（[遠端機器上的 collector](security.md#遠端機器上的-collector)）。一個憑證可以一次送出 120 筆，之後每秒兩筆；超過時回應 429 `rate_limited` 並附 `Retry-After`。 |
| `GET /agent/binary/{platform}` | 不需要憑證。執行中伺服器自己平台（`linux-amd64`）的執行檔；其他平台回應 404。只提供給 `LCM_AGENT_NETWORKS` 內的用戶端（否則 403，[operations.md](operations.md#元件)）；在 [agent channel](operations.md#agent-channel) 上，只有明確設定時才套用這個過濾；加入指令會核對 SHA-256。 |
