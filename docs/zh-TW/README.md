[English](../../README.md) | 繁體中文

# LCM

LCM 把自行架設的軟體服務、執行控制器的 Linux 工作站，以及網路路由器，都視為同一種物件來管理：`lcm/v2` 的[資源](resources.md)（Resource）。它檢查資源，並從 console、CLI 或 policy 執行部署、回復、重新啟動、備份與 job。本機機器另外提供作業系統觀測、有界的事件歷史、維護與持久化的手動電源請求；路由器則提供觀測與受控的重新開機。資源之間的關係，驅動影響範圍預覽、對會造成中斷的動作的確認，以及有順序的群組動作。LCM 以單一 Go 二進位檔搭配 SQLite 發行；Kubernetes 不在它的範圍內。

**狀態。** 服務與本機機器已完成並通過驗收（營運者於 2026-11-03 確認）。統一的資源模型與 Xiaomi 路由器已於 2026-11-05 交付並通過自動化檢查；路由器在真實硬體上的驗收，尚待營運者確認。主機平台（`lcm host`：主機設定與升級、帶有 `managed` 服務與靜態發布的受限 deploy helper、類型化備份、nginx ingress 與選用的資安元件）已交付，並自 2026-11-11 起執行營運者的服務；搬遷仍保有自己 helper 的服務，列在[路線圖](../roadmap.md)中。電源預設停用，需要另外安裝的受限 helper。SSH 機器、雲端 VM 與其他資源型別仍在[路線圖](../roadmap.md)中。

## 文件

| 文件 | 內容 |
|---|---|
| [docs/roadmap.md](../roadmap.md) | 規劃中的功能、優先順序、相依關係與完成條件 |
| [resources.md](resources.md) | 共用的資源模型：文件、型別、階段、狀態與健康、動作、關係、影響範圍、群組動作、連線、路由器 |
| [services.md](services.md) | 服務資源：runtime adapter 與它們允許的動作、部署、健康檢查、生命週期狀態、調和、timeline |
| [machines.md](machines.md) | 本機機器資源：原生監控、事件涵蓋範圍、維護、電源證據與封存 |
| [security.md](security.md) | 資安 console、incident、流量、通知與受限的主機控制 |
| [policies.md](policies.md) | Policy、內建範本、policy-as-code（git config source、擁有權、drift） |
| [architecture.md](architecture.md) | 元件、資料流、引擎語意、安全模型（驗證、token、權限、secret） |
| [operations.md](operations.md) | 以 `deploy/` 在主機上安裝（包括 self-deploy）、路由器連線、備份、升級（包括給舊版本的說明）、遠端存取 |
| [migration.md](migration.md) | 在全新機器上安裝主機平台元件，以及把主機連同它的 managed 服務搬到另一台機器 |
| [`internal/api/openapi.yaml`](../../internal/api/openapi.yaml) | API v1 的參考文件，也由 `GET /api/v1/openapi.yaml` 提供 |

## 快速開始

需要 Go 1.26 或更新版本（不需要 cgo）；建置 console 需要 Node.js 24。

```sh
make build                       # bin/lcm, with the console embedded when Node is installed
bin/lcm admin set-password       # create the admin account (min 8 characters)
bin/lcm serve                    # http://127.0.0.1:7800, data in ./data
```

登入 console，在 *資源 > 建立* 中新增一個服務（見[服務](services.md)），然後在它的 *紀錄* 分頁，從範本附上一個 policy。對於 CLI 與腳本，請在 *設定 > API token* 建立 token（或用 `bin/lcm token create --name cli > token && chmod 600 token`）。

console 有英文（預設）與繁體中文，依每個瀏覽器在 *設定 > 帳號與語言* 中選擇，並有淺色與深色佈景主題。它的區段包括：首頁（一行說明目前的狀況；各元件中需要注意的事項：未確認的資安 incident、最近一次 run 失敗的 policy、觸發中的外部警報、設定衝突與失敗的 config source，可確認，也可依瀏覽器各自關閉提示；一覽的資源，不健康的排在前面；今天的事件，依每個部署系列、備份回合或健康狀態事件折成一行）、各型別的資源（有問題的優先、一個狀態欄、快速篩選、拓撲檢視，以及批次模式下對服務的批次動作）、每個型別各有四個分頁的詳細頁面（含用量與趨勢的概況、含維護與操作證據的交付、含包括機器與路由器事件的 timeline 的紀錄、關係與影響範圍，以及文件；見[資源列表與詳細頁面](resources.md#資源列表與詳細頁面)）、自動化（policy 與即時 run）、資安（incident、流量、主機控制、通知）、紀錄（timeline、稽核紀錄與警報）以及設定。已搬到其他區段的頁面位址（`/policies`、`/runs`、`/timeline`、`/audit`、`/alerts`、`/topology`）會重新導向到它們新的位置。它使用 REST API 與一條 server-sent-event 串流。

## CLI

| 指令 | 用途 |
|---|---|
| `lcm serve` | 執行 HTTP 伺服器 |
| `lcm admin set-password [--username admin]` | 建立 admin 使用者或變更它的密碼；從終端機讀取且不回顯，或在使用 pipe 時從 stdin 讀取 |
| `lcm token create --name <name> [--scope admin\|ingest]` | 建立 API token 並只印出一次；預設 scope 是 `admin` |
| `lcm token list` / `lcm token revoke <id>` | 列出或撤銷 API token |
| `lcm version` | 印出版本資訊 |
| `lcm storage-schema [--data-dir dir]` | 在不啟動控制器的情況下，回報二進位檔所支援的 storage schema；帶有 `--data-dir` 時，回報該目錄中資料庫目前達到的 schema（唯讀）。供升級相容性檢查使用 |
| `lcm host init --operator <user> [--deploy] [--backup-dir DIR] [--backup-tool NAME=PATH]... [--runtime NAME=DIR]... [--ingress-domain D --ingress-email E [--ingress-webroot DIR]] [flags]` | 以 root 身分：寫入[主機設定](operations.md#主機設定) `/etc/lcm/host.json`；絕不取代既有的檔案 |
| `lcm host apply [--check] [--config path] [--replace-binary] [--remove]` | 以 root 身分，從經過審查的建置結果：安裝 LCM 的主機元件，或讓它們與內嵌在這個二進位檔中的檔案收斂；`--check` 不改變任何東西，並在仍有待處理的變更時以 3 結束；`--remove` 會移除設定已關閉的[資安元件](security.md#主機元件)（[安裝](operations.md#安裝)） |
| `lcm host upgrade [--check] [--config path] [--allow-older]` | 以 root 身分，從經過審查的建置結果：跨 storage schema 變更的升級，帶有備份集、在自動化關閉下的 migration 檢查與自動回復；`--check` 不改變任何東西，並在會執行升級時以 3 結束（[升級](operations.md#升級)） |
| `lcm host allow <service> --port N [--runtime R]... [--input NAME=PATH]... [--route PREFIX [--static DIR \| --publish] [--external]] [--instance NAME[:PORT]]... [--instance-group NAME=GROUP]... [--group G]... [--after UNIT]... [--wants UNIT]... [--check] [--config path]` | 以 root 身分，從經過審查的建置結果：在 `host.json` 的 [deploy 允許清單](operations.md#服務授權)中新增或更新一個服務，並建立它的帳號與目錄；`--route` 透過 [ingress](operations.md#路由) 發布它，`--publish` 提供 managed 服務[發布的靜態內容](services.md#靜態內容)（`--port` 為選用：沒有它時，服務只發布），`--external` 只授權路由（沒有帳號；搭配 `--static` 時 `--port` 為選用）；`--instance` 授權[實例](services.md#實例)而不是 `--port`，`--group`/`--instance-group` 是補充群組，`--after`/`--wants` 是系統 unit。該項目會整個被取代，所以請重複每個旗標 |
| `lcm host status` | 以任何使用者身分，把已安裝的主機檔案與這份建置結果比較（轉譯後的 ingress 站台需要 root） |
| `lcm host cert issue [--config path]` | 以 root 身分：以 certbot 的 webroot authenticator 取得 ingress 網域的第一張憑證，然後提供 HTTPS（[憑證](operations.md#憑證)） |
| `lcm host ingress revert [--check] [--config path]` | 以 root 身分：移除 LCM 的 nginx 站台，並再次啟用被接管的手工站台；`--check` 不改變任何東西，並在仍有待處理的變更時以 3 結束（[切換與退回](operations.md#切換與退回)） |
| `lcm host security cleanup\|revert --check\|--apply [--transaction id]` | 以 root 身分，從經過審查的建置結果：移除資安元件所取代的安裝程式的已知殘留，或復原資安安裝程式最後一筆記錄的交易，包括它所移除的安裝周圍的 sudoers 規則與設定（[資安元件](security.md#主機元件)） |
| `lcm convert -f <file\|dir> [-f ...]` | 離線印出已轉換為 `lcm/v2` 的 `lcm/v1` 文件；[規則](policies.md#policy-as-code) |
| `lcm apply -f <file\|dir> [-f ...] [--dry-run] [--force]` | 套用 Resource、Policy 與 Module 文件；對每份文件印出結果與差異 |
| `lcm export [kind[/name]]` | 以 YAML 印出文件（`resource`、`policy`、`module`，或全部） |
| `lcm validate -f <file\|dir>` | 在伺服器上檢查文件，而不套用 |
| `lcm get resources\|policies\|runs\|locks\|sources\|connections [name] [--type t] [-o table\|json\|yaml] [--limit n]` | 列出或顯示物件；`--type service\|machine\|router` 過濾資源；`@<id>` 選取已封存的資源 |
| `lcm get backups <resource> [-o table\|json\|yaml] [--limit n]` | 列出服務的備份集：備份集 ID（`restore` 的 `--backup-id`）、種類、開始時間、結果、`restorable`、大小 |
| `lcm resource action <service> <action> [--version v] [--job j] [--backup-id id] [--instance name] [--restore-users --confirm <service>] [--dry-run] [--wait] [--acknowledge-impact]` | 執行服務的生命週期動作（`restore` 帶入要還原的備份集，省略時為最新的）；`--instance` 啟動、停止或重新啟動單一[實例](services.md#實例)；`--restore-users` 也會還原 MongoDB 使用者與角色（印出計畫並詢問，除非加 `--yes`）；`--dry-run` 印出計畫與影響範圍；在終端機上回答 `y` 即接受受守衛的影響範圍，腳本則傳入 `--acknowledge-impact` |
| `lcm resource <command> <name> [flags]` | `observe`、`history`、`events`、`capabilities`、`maintenance`、`reboot`、`shutdown`、`operations`、`operation`、`resolve`、`retire`、`resume`、`unmanage`、`rebind-identity`、`impact` |
| `lcm resource history <name> [--from t] [--to t] [--step d] [--limit n] [--cursor c]` | 讀取已儲存的觀測。`--from`（含）與 `--to`（不含）是 RFC 3339 時間；`--step` 在每個區間中保留最新的快照（至少 `1s` 的時間長度，例如 `5m`）。三者任一個都會讓結果由新到舊，並以 `nextCursor` 往回繼續；沒有它們時，順序是由舊到新 |
| `lcm resource reboot\|shutdown\|resolve\|retire\|resume\|unmanage\|maintenance\|rebind-identity <name> ... --reason r --confirm <name> [--yes] [--acknowledge-impact]` | 寫入：CLI 會讀取目前的版本（`--version` 可覆寫），並為電源請求產生冪等鍵（`--idempotency-key` 用來重試）；有預覽的指令會在送出前詢問（回答 `y` 也同時接受所顯示的影響範圍），stdin 不是終端機時用 `--yes`（它絕不會接受影響範圍；請加上 `--acknowledge-impact`）；[確認與復原規則](machines.md#維護與電源請求)；`rebind-identity` 接受已還原機器的[變更後的裝置身分](machines.md#裝置身分變更) |
| `lcm resource group-action --label k=v [...] <action> [--dry-run] [--wait] [--acknowledge-impact]` | 依相依順序，對符合的服務執行同一個服務動作；[規則](resources.md#群組動作) |
| `lcm run <policy> [--trigger id] [--event json] [--dry-run] [--wait]` | 啟動一次 policy run |
| `lcm policy pause\|resume <name>` | 停止或允許 policy 的 trigger 啟動 run；進行中的 run 會繼續 |
| `lcm source add --name <n> --repo <url> [--branch b] [--path p] [--interval d] [--enabled=false]` | 註冊一個 [config source](policies.md#policy-as-code)；未設定的旗標使用伺服器預設值 |
| `lcm source delete <name>` / `lcm source sync <name> [--wait]` / `lcm source release <resource\|policy\|module> <name>` | 移除一個 source（它所擁有的文件會被釋出）；立即同步（`--wait` 會跟著它，失敗時以 1 結束）；結束某一份文件的 Git 擁有權 |

Admin 與 token 指令會直接開啟資料庫，所以本機檔案系統存取就等同管理員存取。它們會以行為者 `system` / `cli` 記錄在稽核紀錄中。它們絕不遷移既有的資料庫：當資料庫的 schema 與二進位檔的不同（`lcm storage-schema`）時，它們會拒絕並不改變任何東西；請先升級並啟動伺服器，它會在啟動時遷移，或使用執行中伺服器的二進位檔。在全新安裝、資料目錄還沒有資料庫時，`lcm admin set-password` 會建立並遷移它。

其他指令透過 API 與執行中的伺服器溝通：

- 伺服器是 `LCM_SERVER`（預設 `http://127.0.0.1:7800`）或 `--server`。
- token 絕不是旗標的值。它來自 `LCM_TOKEN`，或來自 `--token-file` 或 `LCM_TOKEN_FILE` 所指名的檔案（第一行非空白的內容）；都沒有設定時，若 `~/.config/lcm/token` 存在就讀取它，也就是 `lcm host apply` 寫入營運者 token 的位置。其他使用者可讀取的 token 檔案會被拒絕（`chmod 600`）。請在 console 或以 `lcm token create --name cli > token` 建立。
- `-f` 接受檔案或目錄（遞迴搜尋 `*.yaml` 與 `*.yml`，略過 `*.test.yaml`），以及代表標準輸入的 `-`；檔案可以包含以 `---` 分隔的多份文件。
- 結束狀態：`0` 成功，`1` 伺服器或 runtime 錯誤（包括使用 `--wait` 時失敗的 run 或動作），`2` 用法錯誤，`3` 指令已執行，但文件無效或未被套用。
- 表格是單純對齊的欄位，沒有顏色。

## 設定

環境變數用來設定伺服器；每一個都可以被所列出的 `serve` 旗標覆寫。無效的值會讓啟動以錯誤停止。Secret 絕不在這裡設定：admin 密碼只透過 CLI 設定。

| 變數 | 旗標 | 預設 | 說明 |
|---|---|---|---|
| `LCM_LISTEN` | `--listen` | `127.0.0.1:7800` | 監聽位址；不是 loopback 時會記錄警告 |
| `LCM_DATA_DIR` | `--data-dir` | `./data` | 資料目錄（權限 0700）；資料庫是其中的 `lcm.db` |
| `LCM_LOG_FORMAT` | `--log-format` | `text` | `text` 或 `json` |
| `LCM_LOG_LEVEL` | `--log-level` | `info` | `debug`、`info`、`warn` 或 `error` |
| `LCM_COOKIE_SECURE` | `--cookie-secure` | `false` | 在 session cookie 上設定 `Secure` 屬性；在 HTTPS 之後請啟用 |
| `LCM_SESSION_TTL` | `--session-ttl` | `168h` | 登入 session 的存活時間 |
| `LCM_TRUSTED_PROXIES` | `--trusted-proxies` | 空 | 以逗號分隔的 reverse proxy 的 CIDR 前綴（或單一位址）。只有在連線對象是它們之一時，登入失敗才依最右邊、不是受信任 proxy 的 `X-Forwarded-For` 位址計算；空值則使用連線對象的位址。無效的項目會讓啟動停止 |
| `LCM_ENGINE_WORKERS` | `--engine-workers` | `0` | Policy 引擎 worker pool 的大小；`0` 代表選用 `max(GOMAXPROCS*2, 4)` |
| `LCM_SECRETS_DIR` | `--secrets-dir` | `<data dir>/secrets` | Secret 檔案的目錄（每個 secret 一個一般檔案，權限 0600；較寬鬆的權限或 symlink 會被拒絕）；以權限 0700 建立。環境變數 `LCM_SECRET_<NAME>` 是後備 |
| `LCM_CALENDAR_DIR` | `--calendar-dir` | `<data dir>/calendars` | `trigger.cron` 的 calendar 檔案所限制的目錄 |
| `LCM_SYSTEMCTL` / `LCM_DOCKER` / `LCM_GIT` | `--systemctl` / `--docker` / `--git` | `systemctl` / `docker` / `git` | 程式路徑；缺少的程式只會在啟動時記錄警告 |
| `LCM_JOURNALCTL` | `--journalctl` | `journalctl` | 用於有界的本機 Machine journal 讀取的程式；無法存取時會顯示為來源涵蓋範圍 |
| `LCM_MACHINE_POWER` | `--machine-power` | `false` | 只有在另外安裝的 helper 與復原的前置條件通過之後，才允許新的 Machine 電源送出；停用時仍可查詢收據 |
| `LCM_SECURITY_ENABLED`、`LCM_SECURITY_MACHINE_ID`、`LCM_SECURITY_KONATA_URL`、`LCM_SECURITY_TOKEN_SECRET` | 僅限環境變數 | `false`、空、空、空 | 選用的[資安模組](security.md#設定)：`LCM_SECURITY_ENABLED=true` 搭配已註冊機器的不可變 ID，會開啟 incident 收取；Konata relay 的 URL 與存放它的 bearer key 的 secret 的名稱（不是值）一起設定，會開啟投遞，兩者都省略則是只觀測而不發送訊息 |
| `LCM_SYSTEMCTL_PRIVILEGE` | `--systemctl-privilege` | `sudo -n` | 系統層級 `systemctl` 的 start、stop 與 restart 的前綴；`none`（或空的旗標值）會直接執行它 |
| `LCM_RUNTIME_STATUS_TIMEOUT` | `--runtime-status-timeout` | `15s` | Runtime 狀態查詢的逾時 |
| `LCM_RUNTIME_ACTION_TIMEOUT` | `--runtime-action-timeout` | `5m` | Runtime 的 start、stop 與 restart 的逾時 |
| `LCM_LOCK_TTL` | `--lock-ttl` | `1h` | 持有者當機的資源鎖的到期時間；執行中的動作會更新它們的鎖，所以它可以比動作更短（最大 `168h`） |
| `LCM_MONITOR_CONCURRENCY` | `--monitor-concurrency` | `8` | 同時執行的健康探測數 |
| `LCM_MONITOR_RAW_RETENTION` | `--monitor-raw-retention` | `168h` | 原始的檢查結果與機器／路由器快照保留多久 |
| `LCM_MONITOR_ROLLUP_RETENTION` | `--monitor-rollup-retention` | `2160h` | 檢查彙總與機器／路由器的分鐘時間點保留多久；不可短於原始資料的保留期限 |
| `LCM_ALERT_RESOURCE_LABELS` | `--alert-resource-labels` | `lcm_resource,resource,lcm_service,service` | 以逗號分隔、指名受影響資源的警報標籤；第一個存在的優先；先前的 `LCM_ALERT_SERVICE_LABELS` 會讓啟動以指名這個變數的錯誤停止 |
| `LCM_CONNECTIONS_FILE` | `--connections-file` | 空 | 供經由網路連到的資源（例如路由器）使用的主機[連線檔](resources.md#連線)；在啟動時讀取一次；它必須屬於 root 且位於屬於 root 的目錄中，無效的檔案或無法解析的密碼 secret 會讓啟動停止；空值代表沒有連線 |
| `LCM_TIMELINE_RETENTION` | `--timeline-retention` | `2160h` | Timeline 項目與機器／路由器事件保留多久；未解決的證據有保留的例外 |
| `LCM_RUN_RETENTION_KEEP` | `--run-retention-keep` | `200` | 每個 policy 不論時間，保留的已完成 run 數量 |
| `LCM_RUN_RETENTION_AGE` | `--run-retention-age` | `720h` | 比這個更新的已完成 run 會保留；較舊的、超出最新 N 個的會被刪除 |
| `LCM_DEPLOYMENT_RETENTION_KEEP` | `--deployment-retention-keep` | `100` | 每個服務保留的部署紀錄數量；已完成動作的冪等紀錄依 run 的保留時間 |
| `LCM_SELF_BACKUP_KEEP` | `--self-backup-keep` | `7` | 在 `<data dir>/backups` 中保留的、LCM 自己的資料庫與 secret 的備份天數，每天一份；`0` 代表關閉（[備份](operations.md#備份)） |
| `LCM_VERSION_RETENTION_KEEP` | `--version-retention-keep` | `50` | 每份 Resource、Policy 與 Module 文件保留的版本數；較舊的版本會被刪除，除非仍在使用（目前的或已部署的版本、已儲存的 run 所使用的版本、config sync 最後套用的版本） |
| `LCM_OPERATION_RETENTION` | `--operation-retention` | `2160h` | 已完成的機器／路由器操作、資安主機操作與通知測試 episode，在它們最後一次更新之後保留多久；未解決的、執行中的與不確定的會保留到它們結束為止 |
| `LCM_FAILED_LOGIN_RETENTION_KEEP` | `--failed-login-retention-keep` | `10000` | 保留的登入失敗稽核項目數，先刪最舊的；其他每個稽核項目都永久保留 |
| `LCM_MEMORY_LIMIT` | `--memory-limit` | `40MiB` | Go runtime 的軟性記憶體上限（大小，例如 `40MiB` 或 `64M`；`0` 或 `off` 會停用它）。除非明確設定這個值，否則環境中的 `GOMEMLIMIT` 會被採用 |
| `LCM_PPROF_LISTEN` | `--pprof-listen` | 空 | 在這個 loopback 位址上提供 `net/http/pprof` 以供診斷；空值時關閉 |
| `LCM_AUTOMATION` | `--automation` | `on` | `off` 會讓控制器在不恢復被中斷的 policy run、也沒有 policy trigger 或 config sync 的情況下啟動（所以也沒有 self-deploy）；API、觀測與保留清理仍會執行。`lcm host upgrade` 在它的驗證啟動時會設定它，並拒絕設定了它的 `lcm.env` |
| `LCM_PRUNE_INTERVAL` | `--prune-interval` | `1h` | 保留清理工作多久執行一次 |
| `LCM_GITHUB_WEBHOOK_SECRET` | `--github-webhook-secret` | 空 | 驗證 `POST /api/v1/hooks/github` 上 GitHub push webhook 的 secret 的名稱（不是值）；為空時，該端點需要 API token |

## API

API 由手寫的 OpenAPI 3.1 文件 [`internal/api/openapi.yaml`](../../internal/api/openapi.yaml) 描述；當它與已註冊的路由不一致時，測試會失敗，整合測試也會對照它檢查每個回應。

- JSON 使用 camelCase；錯誤是 `{"error":{"code","message","details"}}`，而 422 會把 `details.issues` 列為 `{path, message}`。
- Resource、Policy 與 Module 文件（`lcm/v2`）接受 YAML 或 JSON；更新需要 `If-Match: <version>`，過期的版本會回應 409。`GET /api/v1/resource-types` 描述型別、adapter 與動作。
- 列表接受 `limit` 與不透明的 `cursor`，並回應 `{items, nextCursor}`。
- 資源位於 `/api/v1/resources` 之下（`@<id>` 讀取任何化身），封存在 `/resource-archives`，主機連線在 `/connections`（唯讀）。`GET /api/v1/overview` 以一個回應，彙總 console 的概況所顯示的一切：每個型別與健康狀態的計數、需要注意的資源（最緊急的在前）、每個資源一天的每小時可用性、進行中的 run、自 `since`（預設 24 小時）以來的部署，以及觸發中的警報。
- `GET /api/v1/audit` 由新到舊分頁（`before`），並依 `from`、`to`、`actor`、`action`（完全相符，或點分隔的前綴，例如 `service`）與 `target` 過濾；`GET /api/v1/alerts` 列出 `state=firing`（預設）、`resolved` 或 `all`。
- 服務動作在背景執行（`POST /api/v1/resources/{resource}/actions/{action}`，回 202 與一個 id，供 `GET /api/v1/actions/{id}` 使用）；`?dryRun=true` 改為回傳計畫與影響範圍。對其他資源所依賴的資源執行會造成中斷的動作，需要 `acknowledgeImpact`（否則回 409 `impact_unacknowledged`）；群組動作使用 `/resource-groups/actions`。
- 機器與路由器的操作是持久化的 `/api/v1/resources/{resource}/operations` 紀錄；被接受不代表已完成。請見[機器](machines.md#維護與電源請求)與[路由器](resources.md#重新開機)的完成規則。
- `GET /api/v1/events` 以 server-sent event 串流 signal、run 與節點進度、timeline 項目、動作進度、資源變更與機器／路由器觀測，可依 `resource`、`resourceId`、`policy`、`run` 與 `types` 過濾。SSE 是盡力而為；用戶端在斷線或溢位之後，要從 API 恢復目前的狀態與歷史。串流在每次 heartbeat（15 秒）都會重新檢查它的 token 或 session，並在它被撤銷、已登出或已過期時結束；session 串流也會在 session 到期時結束。
- 警報（`/hooks/alerts/{source}`）、heartbeat（`/heartbeats/{resource}/{check}`）與 webhook（`/hooks/{name}`、`/hooks/github`）從外部餵給 LCM。在啟動復原完成之前，webhook 會回應 503 並帶有 `Retry-After`，所以它們絕不會領先它而啟動 run 或監看器。

瀏覽器以 session cookie 驗證，腳本以 `Authorization: Bearer <token>` 驗證；token 的 scope 與各自可以呼叫的內容，見[安全模型](architecture.md#安全模型)。

## 開發

```sh
make check       # format check, vet, golangci-lint, go test -race, and the web checks when Node is available
make web         # npm ci (when needed) and build the console into internal/webui/dist
make web-check   # typecheck, lint, Vitest, generated API types up to date
```

console 是 `web/` 中的 Vite 專案；它的輸出放在 `internal/webui/dist`，由二進位檔內嵌。沒有 Node 時，`make build` 與 `go build` 仍然可以運作，console 會回應一個說明如何建置它的頁面（已 commit 的 `internal/webui/dist/.gitkeep` 讓 embed 保持有效）。若要開發它，請執行 `bin/lcm serve`，然後 `cd web && npm ci && npm run dev`（在 http://127.0.0.1:5173 提供，並 proxy `/api`；伺服器監聽在其他位置時請設定 `LCM_DEV_API`）。變更 `internal/api/openapi.yaml` 之後，請在 `web/` 中執行 `npm run gen:api`，並 commit `web/src/api/schema.d.ts`。
