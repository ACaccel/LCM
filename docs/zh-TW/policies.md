[English](../policies.md) | 繁體中文

# Policy

Policy 是對資源發生的事自動做出反應的自動化。本頁涵蓋 policy 文件、policy 如何指涉資源、內建範本，以及在 Git 儲存庫中以程式碼管理文件。編輯器與執行紀錄的畫面見 [console.md](console.md#自動化)；引擎如何執行 policy 見 [architecture.md](architecture.md#引擎語意)。

## 概觀

Policy 是 `lcm/v2` 的 `Policy` 文件：由一個 trigger 啟動的節點圖。

- Trigger 監看 signal（任何資源的檢查、健康、生命週期、告警與設定同步變化）、Git branch、cron 排程與 webhook。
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

### 伺服器在哪裡解析資源

當 `lifecycle.*` 節點的 `resource` prop 是字面值，或只用到 `params`（例如範本的 `{{ params.resource }}`，包含靜態的 module 參數）時，伺服器會解析它。目標取決於 trigger 事件的節點，會顯示為執行時才決定（[console.md](console.md#資源詳情)）。

## Policy 中的資源

- `trigger.signal` 可依 `kinds`、`resources`（名稱）、`types`（`service`、`machine`、`router`）、`labels`、`severities` 與 `statuses` 過濾。
- 機器與路由器的健康變化是與服務相同的 `health.changed` signal。
- 資源的設定同步問題是 `resource.config.conflict` 與 `resource.config.invalid` signal，不是 `alert`。Signal 過濾器只有在 `kinds` 明列它們時才會收到。
- `lifecycle.*` 節點（`start`、`stop`、`restart`、`deploy`、`rollback`、`backup`、`run-job`）以 prop `resource` 指定目標，必須是服務。它們的輸出與動作結果都帶有 `resource`。
- `lifecycle.start`、`stop` 與 `restart` 也接受 `instance`：managed 服務的某一個實例。留空則對整個服務動作。以這種方式停止的實例會一直停止，直到以名稱啟動（[services.md](services.md#實例)）。
- Prop `acknowledgeImpact: true` 允許對其他 managed 資源所依賴、或需經由它來控制的服務執行具破壞性的動作。沒有它，節點會永久失敗，dry run 也一樣（[resources.md](resources.md#關聯與影響)）。
- 運算式變數 `resource` 以名稱保存每個 managed 與 retired 的資源（欄位見 [architecture.md](architecture.md#引擎語意)），例如 `resource[params.resource].health`。它的 `checks` 會省略已暫停的檢查（操作者停止的實例所擁有的檢查），因此涵蓋所有 critical 檢查的條件（例如 `auto-deploy` 的）仍能通過。
- 機器與路由器的電源 operation 沒有對應節點：policy 只能重新開機或關閉服務，不能動其他任何東西。

## 範本

五個內建範本（`examples/templates/`，內嵌於執行檔）涵蓋常見的迴圈。可從服務的 *自動化* 分頁上的 *套用範本*，或 policy 清單上的 *從範本建立* 選用（[console.md](console.md#自動化)、[console.md](console.md#資源詳情)），也可以使用 API：

```sh
curl -H "Authorization: Bearer $LCM_TOKEN" localhost:7800/api/v1/templates          # parameters of each template
curl -H "Authorization: Bearer $LCM_TOKEN" -X POST localhost:7800/api/v1/templates/restart-on-down/instantiate \
     -d '{"name":"web-restart","params":{"resource":"web","notifySecret":"discord-ops"},"dryRun":true}'
```

目標服務是參數 `resource`。結果是一般的 policy：它的參數放在 `spec.params`，節點讀取 `params.*`，因此之後要改參數就得編輯文件。Trigger 的 props 不能是運算式，所以 trigger 使用的內容（儲存庫、branch、排程、監看的服務）會在範本實例化時直接寫入 trigger。

| 範本 | 流程 |
|---|---|
| `auto-deploy` | Branch 上有新 commit、選用的 GitHub CI 檢查（`ci.status`，可選擇依 workflow 檔案）、部署時段、選用的 `lifecycle.backup`、`lifecycle.deploy`，等待服務轉為 healthy，否則 `lifecycle.rollback`。 |
| `scheduled-backup` | Cron（停機後會補執行一次）、帶重試與 backoff 的 `lifecycle.backup`、選用地等待 heartbeat 檢查，失敗時通知。 |
| `post-deploy-verify` | 服務的任何一次部署之後，等待健康狀態，逾時則回復。不適用於同時使用 `auto-deploy` 的服務，因為 `auto-deploy` 自己會做這件事。 |
| `cert-expiry` | 資源的 `tls` 檢查轉為 `down`（憑證即將到期、驗證失敗或無法連線），然後通知。 |
| `restart-on-down` | 健康狀態轉為 `down`，重新啟動，等待恢復，通知。 |

需求與限制：

- 目標服務至少需要一個 critical 健康檢查：服務只有在 `healthy` 且檢查結果比部署或重新啟動更新時，才算已恢復。
- 回復需要 LCM 記錄過的先前一次成功部署。在依賴 `auto-deploy` 之前，先部署一次已知良好的版本（`lcm resource action <service> deploy --version <sha>`）。
- `restart-on-down` 需要能重新啟動服務的 runtime（[services.md](services.md#runtime)）；對 `external` 服務，重新啟動會被拒絕。它沒有頻率限制：持續失敗的服務每次都會被重新啟動。
- `cert-expiry` 需要資源上有 `tls` 檢查；檢查的 `minValidity` 決定提前多久通知。
- `trigger.git` 會拒絕位於 LCM 建置目錄（`<data dir>/work/`）內的 `repo`：那些 checkout 只會移到 LCM 部署的 commit，所以監看它們的 trigger 永遠不會觸發。請監看新版本的來源儲存庫，也就是服務的 `source.url`（[services.md](services.md#來源)）。

### 參數

`notifySecret` 指向一個內含 Discord webhook URL 的 secret；留空則不發送任何通知。

| 參數 | 預設 | 說明 |
|---|---|---|
| `resource` | 必填 | Policy 作用的服務（`cert-expiry`：具有 `tls` 檢查的資源）。 |
| `healthTimeout` | `5m` | 等待服務變為 healthy 的時間（`auto-deploy`、`post-deploy-verify`、`restart-on-down`）。 |
| `notifySecret` | 空 | 內含 Discord webhook URL 的 secret。 |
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
| `notifyTarget` | `discord` | `discord` 或 `konata`；不接受其他值。 |
| `notifyUrl`、`notifyTokenSecret` | 空 | 給 `konata` 使用：路由 URL，以及內含 relay 的 bearer key 的 secret。 |

`auto-deploy` 在部署因 `deploy.needsUpgrade` 失敗後不會回復（[services.md](services.md#來源)），而是發出公告。開啟通知後，每次部署會發送一則訊息，並隨各階段完成而更新。

konata 通知 relay 可以取代 Discord：設定 `notifyTarget: konata`，把 `notifyUrl` 設為路由（`http://127.0.0.1:<NOTIFY_API_PORT>/notifications/<route>`，該路由定義在 relay 的 `notificationRoutes`），並把 `notifyTokenSecret` 設為內含 relay 的 `NOTIFY_API_KEY` 的 secret。使用 konata 時，每次 run 都有自己的訊息；訊息顯示各階段（CI、部署時段、建置與安裝、健康檢查、回復），並依結果上色。

`cert-expiry` 在設定 `notifySecret` 之前不會發送通知。

## Policy-as-code

主控台與 API 是設定 LCM 的預設方式，並且立即生效。Git 管理是逐份文件選用的：資源、policy 與 module 可以用 YAML 放在 LCM 拉取並套用的儲存庫中。文件只描述資源。指令允許清單、`systemctl` 的權限前綴，以及 LCM 可以動到的 unit，仍留在主機設定中。

以 `lcm source add`、管理員 API，或主控台的 *設定 > 設定來源* 將儲存庫登記為設定來源（[console.md](console.md#設定)）：

```sh
lcm source add --name infra --repo git@host:me/infra.git --branch main --path lcm --interval 1m
lcm source sync infra --wait   # sync now; `source delete <name>` removes it
```

| 欄位 | 預設 | 說明 |
|---|---|---|
| `name` | 必填 | 1 到 63 個 `a-z`、`0-9`、`.`、`_` 或 `-` 字元，以字母或數字開頭。 |
| `repo` | 必填 | 儲存庫 URL（見下）。 |
| `branch` | `main` | 要追蹤的 branch。 |
| `path` | `.` | 儲存庫中存放文件的目錄或檔案。 |
| `interval` | `1m` | 同步間隔，10 秒到 24 小時。 |
| `enabled` | `true` | 來源是否定期同步。 |

### 儲存庫存取

- 儲存庫 URL（來源或 `trigger.git` 節點的）不得內嵌憑證：`https://token@host/...` 與 `user:password@` 一樣會被拒絕。帶 scheme 的 URL 只能使用 ssh 使用者 `git`（`ssh://git@host/...`）。scp 形式的 `git@host:path` 可以接受。
- 請使用無密碼短語的 SSH key 或 credential helper。Git 以 `BatchMode` 執行，子程序只拿到一份簡短的環境變數允許清單，因此無法使用 `SSH_AUTH_SOCK`。
- Git 只透過有界的 executor 以固定的環境執行，且 LCM 在它自己的目錄 `<data dir>/sources` 中 clone。

### 同步

LCM 把 branch fetch 到自己的 clone，讀取 `path` 之下的每個 `*.yaml` 與 `*.yml`（遞迴；一個檔案可含多份文件；略過 `*.test.yaml`），驗證後依序套用 module、資源、policy。

- 同步在每個 `interval`、執行 `lcm source sync` 時（`POST /config/sources/{name}/sync` 立即回應 202；請讀取 `lastSyncAt`、`lastCommit`、`lastError` 與 `syncing`；同時進來的請求會併入正在執行的同步），以及 GitHub push webhook（`/hooks/github`）指名該儲存庫與 branch 時執行。
- 驗證失敗的文件不會改動它的資源。錯誤會出現在來源上（`lastError`）、資源時間軸上（`config.invalid`），並以來源 `configsync` 發布：Resource 為 `resource.config.invalid` signal，Policy 或 Module 為警告等級的 `alert` signal。
- 含有任何 `lcm/v1` 文件的來源完全不會同步：不套用任何東西，`lastError` 會指出檔案與 `lcm convert`。請先轉換它們（[轉換 lcm/v1 文件](#轉換-lcmv1-文件)）。
- 在主控台中取消部署的 policy，除非它的文件有變更，否則不會被同步重新部署。
- 尚未提供從主控台開 pull request；回到 Git 的方式是 `lcm export`（[roadmap.md](roadmap.md)）。

### 擁有權、drift 與衝突

- 從來源套用的文件由該來源擁有：資源與 policy 的檢視中有 `managedBy`，`GET /config/ownership` 的 kind 為 `resource`、`policy` 與 `module`。一個資源只屬於一個來源；第二個宣告會被拒絕。
- 來源絕不覆寫沒有擁有者的資源（在主控台或 API 建立的）。如果文件與資源相同，來源會接管它，資源就是這樣移到 Git 之下：`lcm export`、commit、登記。如果不同，什麼都不寫入，這個宣告就是衝突。
- 在主控台或 API 編輯已擁有的資源會立即生效，並使它成為 drifted：它的內容與儲存庫上次的內容不同。不會有任何東西被默默覆寫。
- 當新的 commit 改動了 drifted 資源的文件，或為沒有擁有者的資源定義了不同的文件時，同步會略過它、標記衝突並通知：資源是 `config.conflict` 時間軸項目與 `resource.config.conflict` signal，policy 與 module 是警告等級的 `alert` signal。儲存庫中沒有變動的文件絕不會衝突。
- 帶 `{"use":"git"}` 的 `POST /config/ownership/{kind}/{name}/resolve` 會寫入儲存庫的文件並捨棄本機編輯。`{"use":"current"}` 保留目前的內容、擁有它並結束衝突；它仍是 drifted，但已被確認。一旦儲存庫與之相符，drift 會自動消除。
- 同步或套用只有在文件仍是同步讀取時的版本時才會寫入。期間若主控台或 API 改動了它，該次寫入會因版本衝突而失敗（來源的 `lastError` 與套用結果），下一次同步會把該編輯視為 drift。
- 從儲存庫消失的文件會讓它的資源被標記為 orphaned。資源會保留，絕不刪除。
- `lcm source release <resource|policy|module> <name>`（`DELETE /config/ownership/{kind}/{name}`）把文件釋放給主控台。刪除來源會釋放它擁有的一切。

### 套用與匯出

- `lcm apply -f` 適用於沒有擁有者的資源。對已擁有的資源，除非文件與目前內容相同或帶 `--force`，否則會拒絕（`skipped`，結束狀態 3）。強制套用後，資源仍是已擁有且 drifted，所以儲存庫仍是事實來源。
- `--dry-run` 只驗證並比對差異。
- `lcm export` 以套用順序印出標準化的 YAML，依名稱排序，可直接 commit。把匯出的內容再套用回去不會改變任何東西。

## 轉換 lcm/v1 文件

`lcm convert -f <file|dir>` 離線將 `lcm/v1` 的 `Service`、`Machine`、`Policy` 與 `Module` 文件改寫為 `lcm/v2` 並印出。`lcm/v2` 的輸入原樣通過。LCM 在其他任何地方都會拒絕 `lcm/v1` 文件，並提示這個指令。

資源的對應：

- Runtime 的 `type` 變成 `adapter`；runtime、`backup` 與 `jobs`（或機器的 `monitoring`）移入 `config`。
- `dependsOn` 變成 relations。`local` 以外的 `host` 會被拒絕。
- 帶有 `repo` 或 `remote` 的 v1 `source` 會被拒絕：它的替代品 `source.url` 在 checkout 的 Git 設定中，離線轉換讀不到。請從 v1 檔案移除 `source`，轉換後再把 `source.url`（`git -C <repo> remote get-url <remote>`）與其他 source 欄位加到結果中。

Policy 與 module 的對應：

- 被改名的有：`lifecycle.*` 的 prop `service`、`trigger.signal` 的 prop `services`、運算式變數 `service`、signal 欄位 `trigger.service`（也包含 `trigger?.service` 與 `trigger["service"]`），以及 lifecycle 節點的 `nodes.<id>.service`。`params.service` 與字串字面值保持不變。
- 因為 v1 沒有影響防護，凡是沒設定 `acknowledgeImpact: true` 的 `lifecycle.stop`、`restart`、`deploy`、`rollback` 與 `run-job` 節點，都會被加上它。每份文件只警告一次。若希望影響能擋下該節點，請移除這個 prop。
- 帶有字面前綴 `service:` 的 `lock` 或 `unlock` 名稱會變成 `resource:`，也就是 lock lifecycle 動作現在持有的鎖。
- convert 無法改寫的引用（用字串組合出來的名稱、帶 `service:` 的運算出來的鎖名稱、任何其他的 `service` 成員）會以警告印出，需要人工檢查。結束狀態 3 表示有些文件沒有轉換。

請在同一個 commit 中轉換整個來源，例如逐檔：`lcm convert -f lcm/web.yaml > web.yaml.new && mv web.yaml.new lcm/web.yaml`。
