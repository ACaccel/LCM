[English](../policies.md) | 繁體中文

# Policy

Policy 是一份 `lcm/v2` 的 `Policy` 文件：由一個 trigger 啟動的節點圖。Trigger 監看 signal（任何[資源](resources.md)的檢查、健康、生命週期、警報與 config sync 變更）、git 分支、cron 排程與 webhook；其他節點可以分支、等待、呼叫 HTTP 與 CI API、發送通知、保存狀態與鎖，並透過與 console 按鈕相同的 manager 執行服務生命週期動作。節點型別與它們的 props 來自伺服器（`GET /api/v1/node-types`，也就是編輯器的元件面板）；執行規則在 [`internal/engine/doc.go`](../../internal/engine/doc.go)，並摘要於 [architecture.md](architecture.md#引擎語意)。

Policy 在 console 的圖形編輯器或以 YAML 編輯，由伺服器驗證，並在部署後生效。編輯器把節點位置保存在 annotation `lcm.dev/layout` 中，引擎會忽略它。儲存已部署的 policy 就會部署它，所以編輯器會先顯示與執行中版本的差異；在沒有其他變更的情況下，Ctrl+Z 可以還原最近刪除的節點或邊。每次 run 都逐節點記錄，並可以即時觀看；`lcm run <policy> --dry-run`（或編輯器的 dry run）會為寫入節點規劃而不實際動作。舊的 policy 與 module 版本由[保留設定](README.md#設定)清理。

服務的*紀錄*分頁會列出作用於它、或監聽它的已部署 policy（它的概況會以一行說明自動部署與備份的 policy）。當 `lifecycle.*` 節點的 `resource` prop 是字面值，或只使用 `params`（範本的 `{{ params.resource }}`，包括靜態的 module 參數）時，伺服器會解析它；目標取決於 trigger 事件的節點，則顯示為在執行時才決定。

## Policy 中的資源

- `trigger.signal` 依 `kinds`、`resources`（名稱）、`types`（`service`、`machine`、`router`）、`labels`、`severities` 與 `statuses` 過濾。機器與路由器的健康狀態變化，與服務的一樣是 `health.changed` signal。資源的 config sync 問題是 `resource.config.conflict` / `resource.config.invalid` signal，不是 `alert`。
- `lifecycle.*` 節點以 prop `resource`（一個服務）指名目標。它們的輸出與動作結果帶有 `resource`。`lifecycle.start`、`stop` 與 `restart` 也接受 `instance`：managed 服務的一個[實例](services.md#實例)（留空則作用於整個服務）；以這種方式停止的實例，會維持停止，直到以名稱啟動。Prop `acknowledgeImpact: true` 允許對其他納管資源所依賴、或經由它控制的服務，執行會造成中斷的動作；沒有它，節點會永久失敗，dry run 也一樣（[影響範圍](resources.md#關係)）。
- 運算式變數 `resource` 以名稱存放每個已納管與已退役的資源（[欄位](architecture.md#引擎語意)），例如 `resource[params.resource].health`。它的 `checks` 會略過已暫停的檢查（營運者停掉的實例所屬的檢查），所以涵蓋所有關鍵檢查的條件（例如 `auto-deploy` 的）仍然能通過。
- 機器與路由器的電源操作沒有節點：policy 除了服務之外，不能讓任何東西重新開機或關機。

## 範本

內建五個範本（[`examples/templates/`](../../examples/templates)，內嵌在二進位檔中），涵蓋常見的迴圈。從服務的*紀錄*分頁的*套用範本*，或 policy 列表的*從範本建立*選擇一個，或使用 API。目標服務是參數 `resource`。

| 範本 | 它做什麼 |
|---|---|
| `auto-deploy` | 分支上有新 commit -> 選用的 GitHub CI 檢查（`ci.status`，可選擇以 workflow 檔指定）-> 部署視窗 -> 選用的 `lifecycle.backup`（`backupBeforeDeploy`）-> `lifecycle.deploy` -> 等待服務變成健康 -> 否則 `lifecycle.rollback`（以 `deploy.needsUpgrade` 失敗的部署之後不會回復，見[服務](services.md#來源)；而是改為發出通知）；選用：每次部署一則訊息，在 Discord 或 konata relay 上，各階段完成時即時顯示 |
| `scheduled-backup` | Cron（預設 `Asia/Taipei`，停機後補跑一次）-> 帶重試與退避的 `lifecycle.backup` -> 選用的等待 heartbeat 檢查 -> 失敗時通知 |
| `post-deploy-verify` | 服務的任何部署之後，等待健康，逾時就回復 |
| `cert-expiry` | 資源的 `tls` 檢查變成 `down`（憑證即將到期、驗證失敗或無法連線）-> 通知；設定 `notifySecret` 之前不會發出通知，並由檢查的 `minValidity` 決定提前量 |
| `restart-on-down` | 健康變成 `down` -> 重新啟動 -> 等待恢復 -> 通知。它沒有速率限制：持續失敗的服務每次都會被重新啟動 |

```sh
curl -H "Authorization: Bearer $LCM_TOKEN" localhost:7800/api/v1/templates          # parameters of each template
curl -H "Authorization: Bearer $LCM_TOKEN" -X POST localhost:7800/api/v1/templates/restart-on-down/instantiate \
     -d '{"name":"web-restart","params":{"resource":"web","notifySecret":"discord-ops"},"dryRun":true}'
```

- 結果是一般的 policy。它的參數放在 `spec.params`，節點讀取 `params.*`，所以之後要改其中一個，就要編輯文件。Trigger 的 props 不能是運算式，所以 trigger 使用的內容（儲存庫、分支、排程、監看的服務）會直接寫進 trigger。
- 目標服務至少需要一個關鍵的健康檢查：只有在服務是 `healthy`，且檢查結果比部署或重新啟動更新時，才算已恢復。
- `notifySecret` 是存放 Discord webhook URL 的 secret 名稱；留空就不發送任何東西。
- `auto-deploy` 可以選擇回報給 konata 通知 relay（例如 BotFleet 中的那個），而不是 Discord：設定 `notifyTarget: konata`，`notifyUrl` 設為路由（`http://127.0.0.1:<NOTIFY_API_PORT>/notifications/<route>`，即 konata 的 `notificationRoutes` 中定義的路由），並讓 `notifyTokenSecret` 指向存放 konata 的 `NOTIFY_API_KEY` 的 secret。每次 run 有自己的訊息；konata 會顯示各階段（CI、部署視窗、建置與安裝、健康檢查、回復），並依結果上色。
- `auto-deploy` 的 `windows` 是一份 `{days, start, end}` 的清單（days 為 `mon`..`sun`，省略時為每一天；`HH:MM`，end 最多到 `24:00`，end 早於 start 則延續到隔天），並在範本被實例化時檢查；`notifyTarget` 只接受 `discord` 或 `konata`。console 以資料列編輯 windows，在你自己編輯之前，會依所選服務的 [`source.url`](services.md#來源) 與 `source.branch` 填入 `repo` 與 `branch`，並且只顯示所選 `notifyTarget` 的通知欄位（隱藏的欄位保留預設值）。
- `trigger.git` 會拒絕位於 LCM 建置目錄（`<data dir>/work/`）內的 `repo`：這些 checkout 只會移到 LCM 所部署的 commit，所以監看其中之一的 trigger 永遠不會觸發。請監看新版本的來源儲存庫，也就是服務的 [`source.url`](services.md#來源)。
- `auto-deploy` 的 `backupBeforeDeploy`（預設 `false`）會在每次部署前執行服務的備份，所以服務需要有 [`backup` 區段](services.md#managed-服務的備份與還原)。備份失敗時，該 commit 不會部署，也不會回復任何東西；訊息會連同備份的錯誤一起說明。
- 回復需要 LCM 記錄過先前一次成功的部署：在依賴 `auto-deploy` 之前，先部署一次已知良好的版本（`lcm resource action <service> deploy --version <sha>`）。
- `restart-on-down` 需要能重新啟動服務的 runtime（[服務](services.md#runtime)）；對 `external` 服務，重新啟動會被拒絕。

## Policy-as-code

console 與 API 是設定 LCM 的預設方式，並且立即生效。Git 管理是每份文件各自選擇加入的：資源、policy 與 module 也可以放在 LCM 拉取並套用的儲存庫中，以 YAML 的形式存在。文件只描述資源；指令允許清單、`systemctl` 權限前綴與 LCM 可以動的 unit，仍留在主機設定中。

把儲存庫註冊為 **config source**（`lcm source add`、admin API，或 console 的 *設定 > 設定來源*）：

```sh
lcm source add --name infra --repo git@host:me/infra.git --branch main --path lcm --interval 1m
lcm source sync infra --wait   # sync now; `source delete <name>` removes it
```

**同步。**

- LCM 把分支 fetch 到資料目錄 `<data dir>/sources` 下自己的 clone，讀取 `path` 之下的每個 `*.yaml` 與 `*.yml`（遞迴；每個檔案可有多份文件；略過 `*.test.yaml`），驗證，並依序套用 module、資源，再來是 policy。
- 它每隔 `interval` 同步一次（預設 1m，10s 到 24h）、在執行 `lcm source sync` 時（`POST /config/sources/{name}/sync`；立即回 202；讀取 `lastSyncAt`、`lastCommit`、`lastError` 與 `syncing`；同時發出的請求會合併到正在執行的同步），以及在 GitHub push webhook（`/hooks/github`）指名該儲存庫與分支時。
- 驗證失敗的文件，其資源保持不變；錯誤會出現在 source 上（`lastError`）、資源的 timeline 上（`config.invalid`），並以來源 `configsync` 發布：Resource 是 `resource.config.invalid` signal，Policy 或 Module 則是警告等級的 `alert` signal。含有任何 `lcm/v1` 文件的 source 完全不會同步：什麼都不套用，`lastError` 會指出檔案與 `lcm convert`；請轉換它們（見下）。仍帶有 `source.repo` 或 `source.remote` 的服務文件驗證會失敗：問題會指出欄位；請改用 [`source.url`](services.md#來源)。
- 儲存庫的 URL（source 或 `trigger.git` 節點的）不可以內嵌憑證：`https://token@host/...` 會像 `user:password@` 一樣被拒絕，帶有 scheme 的 URL 只能帶 ssh 使用者 `git`（`ssh://git@host/...`）；scp 形式的 `git@host:path` 可以接受。在這條規則之前儲存的 source 會不顯示它們的 userinfo；帶有這種 URL 的 policy 在部署時會被拒絕，啟動時也不會還原；請改用不含憑證的 URL。請使用無密碼的 SSH 金鑰（git 以 `BatchMode` 執行，子程序只拿到簡短的環境變數允許清單，所以無法使用 `SSH_AUTH_SOCK`）或 credential helper。

**擁有權。** 從 source 套用的文件由它擁有（資源與 policy 的檢視中的 `managedBy`、`GET /config/ownership`，種類為 `resource`、`policy`、`module`）。一個資源只屬於一個 source；第二個宣告會被拒絕。Source 絕不會覆蓋沒有擁有者的資源（在 console 或 API 建立的）：如果文件與資源相同，source 就接管它，資源就是這樣移到 git 之下（`lcm export`、commit、註冊）；如果不同，就不會寫入任何東西，而該宣告就是一個衝突。

**Drift 與衝突。** 在 console 或 API 編輯已被擁有的資源會立即生效，並使它進入 **drifted** 狀態（它的內容與儲存庫最後所記載的不同）。絕不會悄悄覆蓋任何東西：

- 當新的 commit 變更了 drifted 資源的文件，或為沒有擁有者的資源定義了不同的文件時，同步會略過它、標記為 **conflict** 並發出通知（資源是 `config.conflict` 的 timeline 項目與 `resource.config.conflict` signal；policy 與 module 則是警告等級的 `alert` signal）。儲存庫中沒有變更的文件絕不會衝突。
- 帶有 `{"use":"git"}` 的 `POST /config/ownership/{kind}/{name}/resolve` 會寫入儲存庫的文件並丟棄本機的編輯；`{"use":"current"}` 則保留目前的內容、擁有它並關閉衝突（它仍是 drifted，但已確認）。儲存庫與資源一致之後，drift 會自行解除。
- 同步或套用只有在文件仍是同步讀取時的版本時才會寫入：如果 console 或 API 在這期間變更了它，該次寫入會以版本衝突失敗（source 的 `lastError` 與套用結果），而下一次同步會把那個編輯視為 drift。
- 從儲存庫消失的文件會讓它們的資源標記為 **orphaned**；資源會保留，絕不刪除。`lcm source release <resource|policy|module> <name>`（`DELETE /config/ownership/{kind}/{name}`）會把文件釋出給 console；刪除 source 則會釋出它擁有的一切。

**手動套用與匯出。** `lcm apply -f` 適用於沒有擁有者的資源。對已被擁有的資源，除非文件與目前的內容相同或加上 `--force`，否則會拒絕（`skipped`，結束狀態 3）；強制套用會讓資源仍被擁有且 drifted，所以儲存庫仍是事實的來源。`--dry-run` 只驗證並比較差異。`lcm export` 會依套用順序、依名稱排序，印出標準格式的 YAML，可直接 commit；把匯出的內容再套用回去，不會改變任何東西。在 console 取消部署的 policy，除非它的文件有變更，否則同步不會重新部署它。

**轉換 `lcm/v1` 文件。** `lcm convert -f <file|dir>` 會離線把 `Service`、`Machine`、`Policy` 與 `Module` 文件改寫成 `lcm/v2` 並印出；`lcm/v2` 的輸入會原樣通過。它把 runtime 的 `type` 對應到 `adapter`，把 runtime、`backup` 與 `jobs`（或機器的 `monitoring`）移進 `config`，把 `dependsOn` 轉成關係，並丟棄 `host`。v1 的 `source`（`repo`、`remote`）會被拒絕：它的替代品 [`source.url`](services.md#來源) 在 checkout 的 git 設定中，離線轉換讀不到。請從 v1 檔案移除 `source`，轉換它，然後把 `source.url`（`git -C <repo> remote get-url <remote>`）與其他 source 欄位加到結果中。在 policy 與 module 中，它會改名 `lifecycle.*` 的 prop `service` 與 `trigger.signal` 的 prop `services`，並改寫運算式變數 `service`、signal 欄位 `trigger.service`（也包括 `trigger?.service` 與 `trigger["service"]`）以及 lifecycle 節點的 `nodes.<id>.service`；`params.service` 與字串字面值則保持不動。它會對沒有設定 `acknowledgeImpact: true` 的 `lifecycle.stop`、`restart`、`deploy`、`rollback` 與 `run-job` 節點加上它，因為 v1 沒有影響範圍守衛，並且每份文件警告一次；若該影響範圍應該擋下節點，請把它移除。帶有字面前綴 `service:` 的 `lock`/`unlock` 名稱會變成 `resource:`，也就是 lock 生命週期動作現在持有的名稱。它無法改寫的引用（由字串組成的名稱、帶有 `service:` 的計算式 lock 名稱、任何其他的 `service` 成員）會以警告印出，需要人工檢視；結束狀態 3 代表有些文件沒有轉換。請以一個 commit 轉換整個 source，例如對每個檔案執行 `lcm convert -f lcm/web.yaml > web.yaml.new && mv web.yaml.new lcm/web.yaml`；轉換後的文件與升級後儲存的相同，所以不會出現 drift（[舊版本](operations.md#從舊版升級)）。

從 console 開 pull request 的功能並未實作；匯出是回到 git 的方式。
