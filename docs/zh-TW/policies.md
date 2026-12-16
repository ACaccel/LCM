[English](../policies.md) | 繁體中文

# Policy

Policy 是對資源發生的事自動做出反應的自動化。本頁涵蓋 policy 文件、policy 如何指涉資源、內建範本，以及以程式碼套用與匯出文件。編輯器與執行紀錄的畫面見 [console.md](console.md#自動化)；引擎如何執行 policy 見 [architecture.md](architecture.md#引擎語意)。

## 概觀

Policy 是 `lcm/v2` 的 `Policy` 文件：由一個 trigger 啟動的節點圖。

- Trigger 監看 signal（任何資源的檢查、健康、生命週期與告警變化）、Git branch、cron 排程與 webhook。
- 其他節點負責分支、等待、呼叫 HTTP 與 CI API、通知、保存狀態與鎖，並透過與主控台按鈕相同的 manager 執行服務生命週期動作。
- 節點類型與它們的 props 來自伺服器（`GET /api/v1/node-types`）；編輯器的元件面板由此建立。
- Policy 可在主控台的圖形編輯器或以 YAML 編輯，由伺服器驗證，部署後生效。每次執行都會逐節點記錄，並可即時觀看（[console.md](console.md#自動化)）。
- `lcm run <policy> --dry-run`（或編輯器的 dry run）會規劃寫入類節點，而不實際執行。
- 舊的 policy 與 module 版本依 `LCM_VERSION_RETENTION_KEEP` 清理（[operations.md](operations.md#設定)）。

```yaml
apiVersion: lcm/v2
kind: Policy
metadata:
  name: web-restart
spec:
  concurrency: { mode: queue }
  nodes:
    - id: down
      type: trigger.signal
      props: { kinds: [health.changed], resources: [web], statuses: [down] }
      next: { out: [restart] }
    - id: restart
      type: lifecycle.restart
      props: { resource: web }
```

### Policy 文件

| 欄位 | 型別 | 預設 | 說明 |
|---|---|---|---|
| `metadata.name` | string | 必填 | 與資源相同（[resources.md](resources.md#文件)）。 |
| `metadata.labels`、`metadata.annotations` | map | 無 | 編輯器把節點位置存在 annotation `lcm.dev/layout`，引擎會忽略它。 |
| `spec.concurrency.mode` | string | `queue` | 當 policy 仍有執行中的 run 時又來了事件，如何處理：`queue`（只有一個執行中的 run，後來的事件依序等待）、`drop`、`replace` 或 `parallel`。 |
| `spec.concurrency.limit` | integer | 無 | `parallel` 模式下同時執行的 run 數；該模式必填，其他模式會被拒絕。 |
| `spec.timeout` | duration | 無 | 單次 run 的時間上限，從開始起算。 |
| `spec.onInterrupt` | string | `resume` | LCM 停止時仍在執行的 run，啟動復原時如何處理：`resume` 或 `abort`。 |
| `spec.params` | map | 無 | 節點以 `params.*` 讀取的參數。 |
| `spec.nodes` | list | 必填 | 1 到 2000 個節點。 |

每個節點有這些欄位：

| 欄位 | 說明 |
|---|---|
| `id` | 必填；小寫字母、數字與 `_`，以字母開頭；必須唯一。 |
| `type` | 必填；`/node-types` 中的節點類型。 |
| `props` | 該類型的 props。除 trigger 的 props 外，值可以是 `{{ }}` 運算式。 |
| `next` | 依 port 區分的連線：`{ out: [node ids], error: [...] }`。節點不能連到自己。 |
| `timeout` | 單次嘗試的時間上限。 |
| `retry` | `max`（0 到 100）、`backoff`、`maxBackoff`。運算式與 prop 的錯誤絕不重試。 |
| `joinMode` | `all`（預設）或 `any`：有多條輸入連線的節點在何時就緒。 |

Module（`kind: Module`）是可重複使用的子圖，具有 `spec.params`（沒有 `default` 的參數為必填），並且剛好有一個 `module.input` 節點與至少一個 `module.output` 節點。Policy 以節點的形式引用它。

### 失敗的執行與 `flow.fail`

節點失敗且有 `error` 連線時，這個失敗就算已處理：執行會繼續，處理了所有失敗的執行最後是 `succeeded`。流程已經通知的失敗（`error` 路徑上有 notify 步驟），對營運者來說仍然是失敗，所以處理失敗的路徑要接上 `flow.fail` 節點。處理過失敗的執行走到 `flow.fail` 時仍會以 `failed` 結束；[首頁](console.md#待處理事項)會列出每個已部署、最近一次執行失敗的流程，所有流程因此遵守同一條規則，不必為某一種失敗另外處理。

- `flow.fail` 只有一個 prop：`message`，必填的範本字串。它會被整理成最多 500 個字元的一行，記為執行的錯誤（`node <id> failed: <message>`），首頁以它作為該項目的詳細說明。
- 它會立刻結束執行：仍在執行的節點會被取消，和任何未處理的失敗相同。它不會重試，也沒有輸出連接埠。請不要連它的 `error` 連線；錯誤一旦被處理，執行又會以 `succeeded` 結束。dry run 同樣以 `failed` 結束。
- 把它放在回報失敗的步驟之後，讓 notify 步驟先執行。不算失敗的路徑（被時間窗擋下、CI 沒有通過的 commit、沒有事可做）不接它。

### 伺服器在哪裡解析資源

當 `lifecycle.*` 節點的 `resource` prop 是字面值，或只用到 `params`（例如範本的 `{{ params.resource }}`，包含靜態的 module 參數）時，伺服器會解析它。目標取決於 trigger 事件的節點，會顯示為執行時才決定（[console.md](console.md#資源詳情)）。

### Policy 列表回報的內容

除了 trigger、目標與最近一次 run，`GET /policies` 還回報兩項摘要，讓主控台不必逐一開啟 policy：

- `notifications` 列出已部署版本中能發送的 `notify` 步驟。每一項有節點 id、目標（`discord`、`konata`、`webhook`、`ntfy`、`system`）與存放目的地的密鑰名稱。位址本身不會回報。標示 `optional` 且位址為空（範本參數留白）的步驟不會發送，因此不列入。`GET /policies/{p}` 也帶有同一份清單。
- `recentRuns` 計算最近七天每天已結束的 run（成功、失敗或中斷），今天在最後。日期依 `tz` 查詢參數（IANA 名稱，例如 `Asia/Taipei`）切分，未提供時用 UTC。

## Policy 中的資源

- `trigger.signal` 可依 `kinds`、`resources`（名稱）、`types`（`service`、`machine`、`router`）、`labels`、`severities` 與 `statuses` 過濾。
- 機器與路由器的健康變化是與服務相同的 `health.changed` signal。
- `lifecycle.*` 節點（`start`、`stop`、`restart`、`deploy`、`rollback`、`backup`、`run-job`）以 prop `resource` 指定目標，必須是服務。它們的輸出與動作結果都帶有 `resource`。
- `lifecycle.start`、`stop` 與 `restart` 也接受 `instance`：managed 服務的某一個實例。留空則對整個服務動作。以這種方式停止的實例會一直停止，直到以名稱啟動（[services.md](services.md#實例)）。
- Prop `acknowledgeImpact: true` 允許對其他 managed 資源所依賴、或需經由它來控制的服務執行具破壞性的動作。沒有它，節點會永久失敗，dry run 也一樣（[resources.md](resources.md#關聯與影響)）。
- 運算式變數 `resource` 以名稱保存每個 managed 與 retired 的資源（欄位見 [architecture.md](architecture.md#引擎語意)），例如 `resource[params.resource].health`。它的 `checks` 會省略已暫停的檢查（操作者停止的實例所擁有的檢查），因此涵蓋所有 critical 檢查的條件（例如 `auto-deploy` 的）仍能通過。
- 機器與路由器的電源 operation 沒有對應節點：policy 只能重新開機或關閉服務，不能動其他任何東西。

## 範本

五個內建範本（`examples/templates/`，內嵌於執行檔）涵蓋常見的迴圈。可從服務概況中 *自動化* 面板的 *套用範本*，或 policy 清單上的 *從範本建立* 選用（[console.md](console.md#自動化)、[console.md](console.md#資源詳情)），也可以使用 API：

```sh
curl -H "Authorization: Bearer $LCM_TOKEN" localhost:7800/api/v1/templates          # parameters of each template
curl -H "Authorization: Bearer $LCM_TOKEN" -X POST localhost:7800/api/v1/templates/restart-on-down/instantiate \
     -d '{"name":"web-restart","params":{"resource":"web","notifyTarget":"discord","notifySecret":"discord-ops"},"dryRun":true}'
```

目標服務是參數 `resource`。結果是一般的 policy：它的參數放在 `spec.params`，節點讀取 `params.*`，因此之後要改參數就得編輯文件。Trigger 的 props 不能是運算式，所以 trigger 使用的內容（儲存庫、branch、排程、監看的服務）會在範本實例化時直接寫入 trigger。

| 範本 | 流程 |
|---|---|
| `auto-deploy` | Branch 上有新 commit、選用的 GitHub CI 檢查（`ci.status`，可選擇依 workflow 檔案）、部署時段、選用的 `lifecycle.backup`、`lifecycle.deploy`，等待服務轉為 healthy，否則 `lifecycle.rollback`。 |
| `scheduled-backup` | Cron（停機後會補執行一次）、帶重試與 backoff 的 `lifecycle.backup`、選用地等待 heartbeat 檢查，失敗時通知。 |
| `post-deploy-verify` | 服務的任何一次部署之後，等待健康狀態，逾時則回復。不適用於同時使用 `auto-deploy` 的服務，因為 `auto-deploy` 自己會做這件事。 |
| `cert-expiry` | 資源的 `tls` 檢查轉為 `down`（憑證即將到期、驗證失敗或無法連線），然後通知。 |
| `restart-on-down` | 健康狀態轉為 `down`，若冷卻時間內沒有重啟過就重新啟動，等待恢復，通知。冷卻時間內會通知流程已放棄。 |

回報失敗的路徑都接上 `flow.fail`，所以執行在 notify 步驟之後以 `failed` 結束（[失敗的執行與 `flow.fail`](#失敗的執行與-flowfail)）：

| 範本 | 以 `failed` 結束 | 以 `succeeded` 結束 |
|---|---|---|
| `auto-deploy` | 部署失敗或服務不健康而已回復、回復失敗、部署前備份失敗、部署需要營運者處理、無法檢查 CI、其他任何步驟失敗 | 部署成功且服務健康、CI 沒有通過或在 `ciWait` 後仍在等待的 commit、部署時段之外的 commit |
| `restart-on-down` | 重新啟動後服務仍是 down、重新啟動失敗、因冷卻時間而沒有重新啟動、其他任何步驟失敗 | 服務已恢復 |
| `scheduled-backup` | 備份失敗、heartbeat 沒有送達、其他任何步驟失敗 | 備份成功且已確認 |
| `post-deploy-verify` | 服務已回復、回復失敗、其他任何步驟失敗 | 服務轉為 healthy |
| `cert-expiry` | 某個步驟意外失敗 | 對失敗 `tls` 檢查的通知，資源的健康狀態本來就會顯示它 |

需求與限制：

- 目標服務至少需要一個 critical 健康檢查：服務只有在 `healthy` 且檢查結果比部署或重新啟動更新時，才算已恢復。
- 回復需要 LCM 記錄過的先前一次成功部署。在依賴 `auto-deploy` 之前，先部署一次已知良好的版本（`lcm resource action <service> deploy --version <sha>`）。
- `restart-on-down` 需要能重新啟動服務的 runtime（[services.md](services.md#runtime)）；對 `external` 服務，重新啟動會被拒絕。上次重啟的時間記在流程的 state 中，因此每個服務請用各自的流程。在上次重啟後的 `cooldown` 內再次失敗時不會重啟：流程會送出放棄通知，並等待下一次健康狀態變化。
- `cert-expiry` 需要資源上有 `tls` 檢查；檢查的 `minValidity` 決定提前多久通知。
- `trigger.git` 會拒絕位於 LCM 建置目錄（`<data dir>/work/`）內的 `repo`：那些 checkout 只會移到 LCM 部署的 commit，所以監看它們的 trigger 永遠不會觸發。請監看新版本的來源儲存庫，也就是服務的 `source.url`（[services.md](services.md#來源)）。

### 參數

每個範本都以明確的參數 `notifyTarget` 詢問訊息送到哪裡：`system`（預設）是伺服器設定中的通知管道，`discord` 是 secret `notifySecret` 所指的 webhook，或 `none`。產生的 policy 在它的 notify 步驟中寫明這個選擇，沒有其他東西會改變它：`notifySecret` 留空時不送出任何訊息，`none` 也不送出。secret 可在主控台或主機上建立（[operations.md](operations.md#管理-secret)）；範本對話框會建議現有的名稱。

| 參數 | 預設 | 說明 |
|---|---|---|
| `resource` | 必填 | Policy 作用的服務（`cert-expiry`：具有 `tls` 檢查的資源）。 |
| `healthTimeout` | `5m` | 等待服務變為 healthy 的時間（`auto-deploy`、`post-deploy-verify`、`restart-on-down`）。 |
| `cooldown` | `15m` | `restart-on-down`：兩次重啟之間的最短間隔。 |
| `notifyTarget` | `system` | `system`、`discord` 或 `none`（`auto-deploy` 另接受 `konata`）；不接受其他值。 |
| `notifySecret` | 空 | 給 `discord` 使用：內含 webhook URL 的 secret。留空時不送出任何訊息。 |
| `schedule` | `0 3 * * *` | `scheduled-backup`：五欄位的 cron 運算式。 |
| `timezone` | `Asia/Taipei` | `auto-deploy` 與 `scheduled-backup`：時段或排程使用的 IANA 時區。這是範本的預設，不是通用的預設。 |
| `heartbeatCheck` | 空 | `scheduled-backup`：備份指令回報的 heartbeat 檢查名稱。留空則略過確認；managed 服務的 typed 備份不需要它。 |
| `heartbeatTimeout` | `30m` | `scheduled-backup`：備份開始後等待 heartbeat 的時間。 |

`auto-deploy` 的參數：

| 參數 | 預設 | 說明 |
|---|---|---|
| `repo` | 必填 | 輪詢新 commit 的 Git 儲存庫 URL 或本機路徑；通常是服務的 `source.url`。 |
| `branch` | `main` | 要監看的 branch。 |
| `requireCI` | `true` | 只部署 GitHub Actions 檢查已通過的 commit。 |
| `ciRepo` | 無 | `owner/name` 形式的 GitHub 儲存庫；`requireCI` 為 true 時必填。 |
| `ciWorkflows` | `[]` | 必須已成功的 workflow 檔案，例如 `ci.yml`。留空則檢查該 commit 的每一個 check run。 |
| `ciTokenSecret` | 空 | 內含 GitHub token 的 secret；私有儲存庫需要。 |
| `ciWait` | `30m` | 放棄之前等待未完成檢查的時間。 |
| `windows` | 任何時間 | `{days, start, end}` 的清單：days 為 `mon` 到 `sun`（省略時為每天）、`HH:MM`，end 最多到 `24:00`。end 早於 start 時，時段會延續到隔天。在範本實例化時檢查。 |
| `backupBeforeDeploy` | `false` | 每次部署前先執行服務的備份。服務需要有 `backup` 區段（[services.md](services.md#備份與還原)）。備份失敗時，該 commit 不會部署，也不會回復任何東西；訊息會連同備份的錯誤說明這一點。 |
| `notifyUrl`、`notifyTokenSecret` | 空 | 給 `konata` 使用：路由 URL，以及內含 relay 的 bearer key 的 secret。`notifyUrl` 留空時不送出任何訊息。 |

關於失敗、回復、被擋下的部署或被拒絕的備份的訊息會送到所選的目的地。只有 `discord` 與 `konata` 還會收到部署的進度訊息；選 `system` 或 `none` 時不送出進度訊息。

`auto-deploy` 在部署因 `deploy.needsUpgrade` 失敗後不會回復（[services.md](services.md#來源)），而是發出公告。開啟通知後，每次部署會發送一則訊息，並隨各階段完成而更新。

konata 通知 relay 可以取代 Discord：設定 `notifyTarget: konata`，把 `notifyUrl` 設為路由（`http://127.0.0.1:<NOTIFY_API_PORT>/notifications/<route>`，該路由定義在 relay 的 `notificationRoutes`），並把 `notifyTokenSecret` 設為內含 relay 的 `NOTIFY_API_KEY` 的 secret。使用 konata 時，每次 run 都有自己的訊息；訊息顯示訊息文字、各階段（CI、部署時段、建置與安裝、健康檢查、回復）與一行 `Status`，並依結果上色。

### 流程發出的通知

Policy 回報發生在自己身上的事，而且只透過自己的 notify 步驟。伺服器不會代為送出：只有 notify 步驟執行了而且有目的地，才會有訊息。每個範本都把每一條失敗路徑（包括其他每個節點的錯誤輸出）接到 notify 步驟，並送到 policy 文件所寫的目的地（[參數](#參數)）。

因此下列情況不會產生任何訊息，只能在主控台看到（執行紀錄、流程頁面與活動紀錄）。失敗路徑沒有接 `flow.fail` 的流程，也不會列在首頁（[失敗的執行與 `flow.fail`](#失敗的執行與-flowfail)）：

- 失敗路徑上沒有 notify 步驟的 policy 失敗時。
- 在到達 notify 步驟之前就中斷的 run，例如因重新啟動而中斷。
- 沒有健康 policy 的新服務：沒有任何東西監看它的健康，服務變成 down 只會在主控台看到。
- 沒有目的地的 notify 步驟（沒有 `url` 或 `urlSecret`，或 secret 為空）：步驟成功並回報 `sent: false`，沒有其他東西代替它。

唯一不需要位址的目的地是 notify 節點的 `system` 目標。它把標題與訊息送到伺服器設定中的通知管道，也就是[資安通知](security.md#通知管道)使用的同一組；伺服器如何排入佇列與投遞這些訊息，見 [operations.md](operations.md#系統通知)。

policy 以 `target: system` 明確選用它。步驟本身沒有位址：部署 policy 時會拒絕 `url`、`urlSecret` 與 `payload`，`stateKey`、`stages`、`link` 與 `tokenSecret` 則被忽略。它的 key 是 run 加步驟，所以重試不會送兩次。文字會縮成一行已過濾的內容，位址換成 `[address]`。沒有任何管道時，步驟成功並回報 `sent: false`。

## LCM 自身的備份

`lcm.backup` 節點把 LCM 自己的資料庫與 secret 檔案備份一次，寫入自身備份目錄並套用保留規則（`LCM_SELF_BACKUP_KEEP`）。它沒有 props：備份放哪裡、保留多久是伺服器設定（[operations.md](operations.md#自動備份)）。dry run 不會備份。

- 輸出：`backupId`、`size`（位元組）、`directory`（該備份的目錄）與 `pruned`（保留規則移除了幾份舊備份）。
- 備份失敗時節點失敗，原因在 `error` 連接埠，例如以 `LCM_SELF_BACKUP_DIR` 指定的備份目錄不存在；`nodes.<id>.message` 含有原因。已有備份在進行時再執行會失敗，retry policy 會再試一次。
- `LCM_SELF_BACKUP_KEEP=0` 時，節點會永久失敗，訊息指出該設定。
- 每次備份都稽核為 `lcm.backup`，操作者是 policy run 的身分。

預設的 `lcm-backup` policy（cron、`lcm.backup`，失敗時接 notify 步驟，再接 `flow.fail`）由伺服器部署一次，見 [operations.md](operations.md#自動備份)。它不是範本，因為範本指名一個服務資源，而這個 policy 不作用於任何資源。

## Policy-as-code

資源、policy 與 module 都是文件，`lcm apply` 與 `lcm export` 在 LCM 與檔案之間搬移它們。把匯出的檔案放進你自己的 Git 儲存庫，就能審閱或備份定義；LCM 本身絕不讀取那個儲存庫。文件只描述資源。指令允許清單、`systemctl` 的權限前綴，以及 LCM 可以動到的 unit，仍留在主機設定中。

### 套用與匯出

- `lcm apply -f`（`POST /apply`）驗證文件後，依序套用 module、資源、policy，與它們在檔案中的順序無關。它不是交易式的：每份文件各有自己的結果（`create`、`update`、`unchanged` 或 `failed`），失敗的文件不會讓其他文件停下來。結束狀態 3 表示至少一份文件失敗。
- 與目前內容相同的文件不會改變任何東西，所以把匯出的內容再套用回去是 no-op。
- `--dry-run` 只驗證並比對差異。
- 文件只有在仍是 apply 讀取時的版本時才會寫入。期間若主控台或 API 改動了它，該次寫入會因版本衝突而失敗。
- 在主控台中取消部署的 policy，除非它的文件有變更，否則不會被 apply 重新部署。
- `lcm export` 以套用順序印出標準化的 YAML，依名稱排序，可直接 commit。把匯出的內容再套用回去不會改變任何東西。

### 儲存庫存取

- `trigger.git` 節點的儲存庫 URL 不得內嵌憑證：`https://token@host/...` 與 `user:password@` 一樣會被拒絕。帶 scheme 的 URL 只能使用 ssh 使用者 `git`（`ssh://git@host/...`）。scp 形式的 `git@host:path` 可以使用。
- 請使用無密碼短語的 SSH key 或 credential helper。Git 以 `BatchMode` 執行，子程序只拿到一份簡短的環境變數允許清單，因此無法使用 `SSH_AUTH_SOCK`。
- Git 只透過有界的 executor 以固定的環境執行。
