[English](../operations.md) | 繁體中文

# 維運

說明如何執行已安裝的 LCM：伺服器設定、元件狀態、資料目錄、備份與還原、升級、資源使用量與疑難排解。安裝主機見 [install.md](install.md)，選用的 root 元件見 [host-components.md](host-components.md)，把主機搬到另一台機器見 [migration.md](migration.md)，CLI 見 [cli.md](cli.md)。

## 設定

伺服器（`lcm serve`）以環境變數設定；每個變數都可以用所列的旗標覆寫。旗標的優先順序高於環境變數。已安裝的伺服器從 `/etc/lcm/lcm.env` 讀取變數。無效的值會讓啟動失敗並顯示錯誤。

機密不在這裡設定：管理員密碼只能透過 CLI 設定（[install.md](install.md#首次登入)）。

### 伺服器與記錄

| 變數 / 旗標 | 預設值 | 意義 |
|---|---|---|
| `LCM_LISTEN` / `--listen` | `127.0.0.1:7800` | 監聽位址。不是 loopback 時會記錄警告 |
| `LCM_DATA_DIR` / `--data-dir` | `./data` | 資料目錄（權限 0700）；資料庫是其中的 `lcm.db`（[資料目錄](#資料目錄)） |
| `LCM_LOG_FORMAT` / `--log-format` | `text` | `text` 或 `json` |
| `LCM_LOG_LEVEL` / `--log-level` | `info` | `debug`、`info`、`warn` 或 `error` |
| `LCM_COOKIE_SECURE` / `--cookie-secure` | `false` | 在 session cookie 上設定 `Secure` 屬性；在 HTTPS 後方時啟用（[install.md](install.md#遠端存取)） |
| `LCM_SESSION_TTL` / `--session-ttl` | `168h` | 登入 session 的存活時間 |
| `LCM_TRUSTED_PROXIES` / `--trusted-proxies` | 空 | reverse proxy 的 CIDR 前綴（或單一位址），以逗號分隔。只有當對端是其中之一時，登入失敗才依最右邊、且不是受信任 proxy 的 `X-Forwarded-For` 位址計算；為空時使用對端位址。無效的項目會讓啟動失敗 |
| `LCM_ENGINE_WORKERS` / `--engine-workers` | `0` | Policy engine 的 worker pool 大小；`0` 代表 `max(GOMAXPROCS*2, 4)`（最多 1024） |
| `LCM_AUTOMATION` / `--automation` | `on` | `off` 會啟動 controller，但不恢復被中斷的 policy run，也不啟動 policy trigger（所以也沒有 self-deploy）；API、觀測與保留作業仍會執行。`lcm host upgrade` 在它的驗證啟動時會設定這個值，並拒絕設定了它的 `lcm.env`（[升級](#lcm-host-upgrade)） |
| `LCM_GITHUB_WEBHOOK_SECRET` / `--github-webhook-secret` | 空 | 用來驗證 `POST /api/v1/hooks/github` 上 GitHub push webhook 的機密名稱（不是值）；為空時該端點需要 API token（[api.md](api.md#入站端點)） |

### 檔案、機密與程式

| 變數 / 旗標 | 預設值 | 意義 |
|---|---|---|
| `LCM_SECRETS_DIR` / `--secrets-dir` | `<data dir>/secrets` | 機密檔案的目錄：每個機密一個一般檔案，權限 0600（較寬鬆的權限或符號連結會被拒絕）。以權限 0700 建立 |
| `LCM_SECRET_<NAME>` | 無 | 環境變數是機密的備援來源 |
| `LCM_CALENDAR_DIR` / `--calendar-dir` | `<data dir>/calendars` | `trigger.cron` 的行事曆檔案所限定的目錄 |
| `LCM_CONNECTIONS_FILE` / `--connections-file` | 空 | 供路由器等經網路連線的資源使用的主機連線檔案（[resources.md](resources.md#連線)）；啟動時讀取一次。檔案必須由 root 擁有，並位於 root 擁有的目錄中。無效的檔案或無法解析的密碼機密會讓啟動失敗；為空代表沒有連線 |
| `LCM_HOST_CONFIG` / `--host-config` | `/etc/lcm/host.json` | LCM 只讀取的主機設定，用來顯示主機給了資源哪些授權（[resources.md](resources.md#主機授權)）。若檔案不是 root 擁有、或沒有照 helper 要求的方式保護，會視為讀不到 |
| `LCM_SYSTEMCTL`、`LCM_DOCKER`、`LCM_GIT` / `--systemctl`、`--docker`、`--git` | `systemctl`、`docker`、`git` | 程式路徑。缺少程式時，啟動時只會記錄警告 |
| `LCM_JOURNALCTL` / `--journalctl` | `journalctl` | 用於有界的本機機器 journal 讀取的程式；無法存取時會顯示為來源涵蓋範圍 |
| `LCM_SYSTEMCTL_PRIVILEGE` / `--systemctl-privilege` | `sudo -n` | 系統層級 `systemctl` start、stop 與 restart 的前綴。`none`（或空的旗標值）會直接執行 |

### 管理 secret

一個 secret 就是 secrets 目錄裡的一個檔案。建立、更換或刪除它有三種方式，結果都是同一個檔案：

- 主控台：「設定 > API 與整合 > Secret」（[console.md](console.md#api-與整合)）。每次變更都會再問一次帳號密碼。
- `PUT /secrets/{name}` 與 `DELETE /secrets/{name}`（[api.md](api.md#secret)），只限主控台工作階段。
- 在 shell 以 `lcm` 帳號：`sudo -u lcm sh -c 'umask 077 && cat > <secrets dir>/<name>'`，貼上值再按 Ctrl-D。LCM 停止時也能用，而且是變更由主機管理的 secret 的唯一方式。

值是只寫的。主控台與 API 都不會回傳值，日誌、稽核項目與錯誤訊息也不含值。變更是寫入新檔案再改名覆蓋舊檔（權限 0600，由伺服器帳號擁有），所以讀取 secret 的節點看到的是舊值或新值，不會是寫到一半的內容。不需要重新啟動。

名稱是 1 到 64 個英文字母、數字、`.`、`_`、`-`，須以字母或數字開頭。值最多 16 KiB，前後的空白會被去掉。稽核日誌記錄 `secret.create`、`secret.replace` 與 `secret.delete`，只記名稱；強制刪除另外記錄「強制」與輸入的理由。

主控台與 API 會拒絕下列變更：

- 由主機管理的 secret：任何被伺服器設定指名的 secret，例如 `LCM_SECURITY_TOKEN_SECRET`、`LCM_SECURITY_WEBHOOK_URL_SECRET`、`LCM_SECURITY_WEBHOOK_TOKEN_SECRET`、`LCM_GITHUB_WEBHOOK_SECRET` 或其他任何 `LCM_*_SECRET` 設定。LCM 從執行中的設定讀出這份清單，所以新增的設定不必改程式碼就會涵蓋。它們留在主機上，讓連到主控台的人無法改寫資安告警的去向（[architecture.md](architecture.md#重要決策)）。
- 只由伺服器環境提供的 secret（沒有檔案的 `LCM_SECRET_<NAME>`）。同名的檔案優先，而且可以變更。
- 刪除仍被流程、模組、連線或資源指名的 secret，除非強制。主控台會要求輸入名稱。

### 逾時與限制

| 變數 / 旗標 | 預設值 | 意義 |
|---|---|---|
| `LCM_RUNTIME_STATUS_TIMEOUT` / `--runtime-status-timeout` | `15s` | runtime 狀態查詢的逾時 |
| `LCM_RUNTIME_ACTION_TIMEOUT` / `--runtime-action-timeout` | `5m` | runtime start、stop 與 restart 的逾時 |
| `LCM_LOCK_TTL` / `--lock-ttl` | `1h` | 持有者當掉的資源鎖的到期時間。執行中的動作會更新它的鎖，所以這個值可以比動作短。最大 `168h` |
| `LCM_MONITOR_CONCURRENCY` / `--monitor-concurrency` | `8` | 同時執行的健康探測數量（1 到 1024） |
| `LCM_ALERT_RESOURCE_LABELS` / `--alert-resource-labels` | `lcm_resource,resource,lcm_service,service` | 用來指出受影響資源的 alert label，以逗號分隔；第一個出現的優先 |
| `LCM_MEMORY_LIMIT` / `--memory-limit` | `40MiB` | Go runtime 的軟性記憶體上限：大小，例如 `40MiB` 或 `64M`；`0` 或 `off` 會停用它。除非明確設定這個值，否則環境中的 `GOMEMLIMIT` 會被採用 |
| `LCM_PPROF_LISTEN` / `--pprof-listen` | 空 | 在這個 loopback 位址提供 `net/http/pprof` 以供診斷；為空時關閉 |

### 保留

保留作業每隔 `LCM_PRUNE_INTERVAL` 執行一次（見[資源使用量](#資源使用量)）。

| 變數 / 旗標 | 預設值 | 意義 |
|---|---|---|
| `LCM_PRUNE_INTERVAL` / `--prune-interval` | `1h` | 保留作業的執行頻率 |
| `LCM_MONITOR_RAW_RETENTION` / `--monitor-raw-retention` | `168h` | 原始檢查結果與機器/路由器快照的保留時間 |
| `LCM_MONITOR_ROLLUP_RETENTION` / `--monitor-rollup-retention` | `2160h` | 檢查彙總與機器/路由器分鐘點的保留時間。不可短於原始資料的保留時間 |
| `LCM_TIMELINE_RETENTION` / `--timeline-retention` | `2160h` | 時間軸項目與機器/路由器事件的保留時間；未解決的證據有保留例外 |
| `LCM_RUN_RETENTION_KEEP` / `--run-retention-keep` | `200` | 每個 policy 不論時間都保留的已完成 run 數量 |
| `LCM_RUN_RETENTION_AGE` / `--run-retention-age` | `720h` | 比這個時間新的已完成 run 會保留；較舊的，超出最新 N 筆之外的會被刪除 |
| `LCM_DEPLOYMENT_RETENTION_KEEP` / `--deployment-retention-keep` | `100` | 每個服務保留的部署紀錄數量。已完成動作的冪等性紀錄依 run 的保留時間處理 |
| `LCM_VERSION_RETENTION_KEEP` / `--version-retention-keep` | `50` | 每份 Resource、Policy 與 Module 文件保留的版本數量。較舊的版本會被刪除，除非仍在使用中：目前版本或已部署的版本、以及已儲存的 run 所使用的版本 |
| `LCM_OPERATION_RETENTION` / `--operation-retention` | `2160h` | 已完成的機器/路由器操作、資安元件的主機操作與通知測試 episode 在最後一次更新之後的保留時間，也是稽核日誌中例行資安項目（收集、接收與清理，包括本機與遠端機器）的保留時間。未解決、執行中與無法判定的操作會保留到它們結束為止 |
| `LCM_FAILED_LOGIN_RETENTION_KEEP` / `--failed-login-retention-keep` | `10000` | 保留的登入失敗稽核項目數量，最舊的先移除。其他每一筆稽核項目都永久保留，但例行資安項目除外（見 `LCM_OPERATION_RETENTION`） |
| `LCM_SELF_BACKUP_KEEP` / `--self-backup-keep` | `7` | LCM 自己的資料庫與機密備份保留在備份目錄的天數，每天一份（0 到 366）；`0` 會關閉備份：不部署預設備份 policy，`lcm.backup` 節點也會拒絕執行（[自動備份](#自動備份)） |
| `LCM_SELF_BACKUP_DIR` / `--self-backup-dir` | `<data dir>/backups` | 存放自身備份的絕對路徑目錄，通常是掛載的外接或網路磁碟（[備份位置](#備份位置)）。設定後 LCM 絕不會建立它：備份當下它必須已存在，並且 `lcm` 帳號可以寫入，否則備份會失敗並說明原因。它不能是資料目錄或包含資料目錄，也不能在機密目錄或 `/etc`、`/usr` 等系統目錄裡。只在 `LCM_SELF_BACKUP_KEEP` 大於 0 時使用 |

### 元件

| 變數 / 旗標 | 預設值 | 意義 |
|---|---|---|
| `LCM_MACHINE_POWER` / `--machine-power` | `false` | 只有在另外安裝的 helper 與復原前置條件都通過後，才允許新的機器電源請求。停用時仍可查詢收據（[host-components.md](host-components.md#machine-power-helper)） |
| `LCM_AGENT_LISTEN` / `--agent-listen` | 空（關閉） | [agent channel](#agent-channel) 的 `host:port`：第二個 TLS 監聽，只提供 agent 路由，使用 LCM 自己的憑證授權單位（CA）。需要 `LCM_AGENT_URL`；不可與 `LCM_LISTEN`、`LCM_PPROF_LISTEN` 相同 |
| `LCM_AGENT_URL` / `--agent-url` | 空 | [遠端機器](machines.md#遠端機器)加入指令中的 LCM 位址，格式 `https://host[:port]`，填機器連到 LCM 用的位址。沒有 agent channel 時（通常是 `tailscale serve` 的位址），留空會使用建立代號那個請求所連到的位址，但絕不使用 loopback 位址（透過 SSH 通道連到 LCM 的管理者必須用 `--server-url` 傳入位址）；只有 loopback IP 可以用 `http`。LCM 監聽 loopback 位址而此設定是非 loopback 位址時，除非 `LCM_TRUSTED_PROXIES` 列出該 proxy，否則啟動失敗：不然所有機器會共用 proxy 的用戶端位址，20 次錯誤的加入代號就會讓所有加入被封鎖十分鐘。設定了 `LCM_AGENT_LISTEN` 時，這個值為必填、必須是 `https`，也是加入指令唯一會使用的位址；channel 的憑證就是為它的主機名稱簽發的，上述 proxy 規則不適用 |
| `LCM_AGENT_NETWORKS` / `--agent-networks` | `100.64.0.0/10,fd7a:115c:a1e0::/48` | 可以下載 agent 執行檔的用戶端網段，預設是 Tailscale 的位址範圍。用戶端位址依 `LCM_TRUSTED_PROXIES` 判斷：在 `tailscale serve` 後方要設成 `127.0.0.1/32,::1/128`，否則所有下載都會被拒。無效的項目會讓啟動失敗。agent channel 只在明確設定這個值時才套用它，並以直接連線的對端位址判斷；否則 channel 對所有用戶端提供執行檔，因為指令中的檢查不依賴網路 |
| `LCM_SECURITY_ENABLED`、`LCM_SECURITY_MACHINE_ID`、`LCM_SECURITY_KONATA_URL`、`LCM_SECURITY_TOKEN_SECRET`、`LCM_SECURITY_WEBHOOK_URL_SECRET`、`LCM_SECURITY_WEBHOOK_TOKEN_SECRET` | `false`、空、空、空、空、空 | 選用的安全模組。僅限環境變數（沒有旗標）；說明見 [security.md](security.md#設定)。Konata 與 webhook 變數也決定[系統通知](#系統通知)的管道，不論 `LCM_SECURITY_ENABLED` 是否開啟 |
| `LCM_HEARTBEAT_URL_SECRET`、`LCM_HEARTBEAT_INTERVAL` | 空、`5m` | 對外部監控的主動心跳。僅限環境變數（沒有旗標）；說明見[心跳](#心跳) |

### Agent channel

遠端機器不需要 Tailscale，也不需要公開 CA 簽發的憑證，就能連到 LCM。設定 `LCM_AGENT_LISTEN` 後，LCM 會多開一個使用 TLS 的監聽，只提供五個 agent 路由（`/api/v1/agent/join`、`report`、`binary/{platform}` 與兩個 `security` 路由）；其他一切，包括主控台與其餘 API，在這個監聽上都回應 404。它與主監聽走同樣的 handler 與 middleware，只有兩點不同：用戶端位址一律是直接連線的對端位址（忽略轉送標頭，所以不能信任反向代理），而 `LCM_AGENT_NETWORKS` 只在明確設定時才套用。

- **憑證授權單位。** 第一次啟動時，LCM 會在 `<data dir>/agent-ca/` 建立自己的 CA（ECDSA P-256，有效期十年），並為 `LCM_AGENT_URL` 的主機名稱簽發 channel 的憑證。憑證有效期 90 天，剩餘不到 30 天時由執行中的伺服器自動更新，不需要重新啟動。LCM 絕不會自行替換 CA。
- **信任。** `lcm resource enroll` 產生的加入指令帶有 CA 的釘選值：`--ca-cert-hash sha256:<hash>`，也就是它的公開金鑰的 SHA-256。機器用 `curl --insecure` 下載執行檔，這只在指令同時帶有執行檔的 SHA-256 且請求不含任何機密時才安全；接著 `lcm host join` 連到 LCM，只接受公開金鑰雜湊與釘選值相同的 CA，確認後才送出加入代號。它把 CA 存在 `/etc/lcm-agent/ca.pem`，之後 agent 只信任這個 CA（[host join 做了什麼](install.md#host-join-做了什麼)）。機器自己的憑證（bearer 機密）就在這個 channel 上傳送。
- **檢查釘選值。**手動檢查：`openssl x509 -in <data dir>/agent-ca/ca.pem -pubkey -noout | openssl pkey -pubin -outform der | openssl dgst -sha256`。
- **位址。** 防火牆必須讓機器連到 `LCM_AGENT_LISTEN` 的 TCP 連接埠。啟用 channel 後，加入指令只會使用 `LCM_AGENT_URL`：不同的 `--server-url` 會被拒絕（422），因為只有那個主機名稱出現在憑證中。
- **更改位址。** `LCM_AGENT_URL` 改成另一個主機名稱後請重新啟動 LCM：憑證已不相符，所以會為新的主機名稱重新簽發；已加入的機器只有在它們拿到的主機名稱不變時才能繼續運作，否則要重新加入。
- **備份。** `agent-ca/` 屬於[自動備份](#自動備份)與還原的一部分。CA 遺失表示所有已加入的機器都必須重新加入，因為它們只信任那個 CA。

## 元件狀態

`lcm host status` 可由任何使用者執行，只做讀取。對每個元件（`core`、`machine-power`、`security`、`deploy`）及其 root 檔案，它會比較已安裝檔案的 SHA-256 與這次建置的：

| 狀態 | 意義 |
|---|---|
| `up to date` | 與這次建置相符 |
| `outdated` | 內容、擁有者或權限不同 |
| `missing` | 元件只安裝了一部分 |
| `not installed` | 元件尚未安裝 |
| `unknown` | 以這個使用者無法讀取（與 sudoers 規則相同）；請用 `sudo` 執行 |

固定版本的機器 helper 與 deploy helper 沒有內嵌版本。狀態檢查只看它們的擁有者與權限並顯示摘要，而 `host apply` 會以它所屬的、經過審查的建置取代它們。

`deploy` 元件另外列出 `components.journal` 的 unit，也就是主控台可以顯示其 journal 作為服務輸出的 system unit（[host-components.md](host-components.md#journal-grants)）；清單讀自 `host.json`，該檔案不存在或不受信任時為空。

LCM 本身絕不會變更 root 檔案。當自行部署的 commit 變動了主機檔案時，`lcm host status` 會顯示 `outdated`。檢視變更後，在更新過的、經過審查的 checkout 中執行 `make build && sudo bin/lcm host apply`（[install.md](install.md#重新執行與檢查)）。資安元件的升級方式相同（[host-components.md](host-components.md#security-component)）。主控台在本機的「設定」分頁顯示同一份比對，其他分頁則顯示提示（[主控台](console.md#設定分頁)）。

升級指令只安裝二進位檔。當建置同時變動了內嵌的主機檔案（例如 `self-install` 腳本）時，`core` 會顯示 `outdated`，直到 `sudo bin/lcm host apply` 安裝它們為止。

## 系統通知

LCM 自己不主動發出任何通知。policy 涵蓋的一切（失敗的 run、健康狀態變化、部署、備份，包括 LCM 自身的備份）都由該 policy 透過 notify 步驟回報（[policies.md](policies.md#流程發出的通知)）；資安事件由資安元件回報（[security.md](security.md#通知管道)）。伺服器做的事，是承載 policy 以 notify 節點的 `system` 目標送到伺服器管道的訊息（[主控台](console.md#通知)；`GET /system-notifications` 見 [api.md](api.md#系統通知)）。

通知管道就是[資安通知](security.md#通知管道)使用的管道，沒有另外的目的地。沒有管道時不會排入任何訊息，主控台會說明這點。

- 每則訊息有固定的 key（notify 步驟的 idempotency key），所以重試的步驟或重新啟動都不會送兩次。
- 摘要是一行已過濾的文字。位址會換成 `[address]`；絕不包含錯誤訊息、輸出或 secret。
- 佇列每 30 秒投遞一次。
- 投遞沿用資安佇列的規則：每則訊息送到每個管道，失敗會在 1 分鐘後重試，間隔倍增到最多 64 分鐘，七天後仍未送達就放棄。最多 500 則等待送出，超過的只計入「丟棄」。已送達與已放棄的訊息在 30 天後移除。
- 每次投遞嘗試都記為 `system.notify` 並寫入稽核。沒有任何開關可切換：想讓 policy 安靜，就不要加 notify 步驟，或改用別的目的地。

Webhook 接收端會收到 `type: "system.notice"`，欄位同 [webhook 欄位](security.md#webhook)；`incident.source` 為 `lcm`，`incident.fingerprint` 為 `system:policy`，`incident.service` 是 policy 名稱。Konata 訊息的標題為 `LCM: ...`，帶有摘要以及依通知嚴重度決定的[通知等級](security.md#通知等級)。

### 心跳

訊息需要 LCM 正在執行。心跳處理相反的情況：LCM 定期通知外部監控，監控在通知停止時向你告警（dead-man switch）。

| 變數 | 預設值 | 意義 |
|---|---|---|
| `LCM_HEARTBEAT_URL_SECRET` | 空 | 存放監控 ping URL 的 LCM secret 名稱。留空則關閉心跳。值必須是完整的 `https` URL（`http` 只能用於 loopback 位址） |
| `LCM_HEARTBEAT_INTERVAL` | `5m` | 兩次 ping 的間隔，最短 `1m` |

LCM 送出 `GET`，逾時十秒，不跟隨轉址，2xx 回應算成功。只有 LCM 健康時才 ping：資料庫可寫入，且背景迴圈在最近五個 reconcile 週期內執行過。排程被卡住時就會停止 ping。secret 與間隔在啟動時檢查；secret 不存在、URL 無效或間隔低於下限都會讓啟動失敗。每次 ping 前會重新讀取 URL，所以更換 secret 不必重新啟動。主控台顯示間隔、上次成功與上次失敗，不含位址；這些狀態只存在記憶體，重新啟動後清空。

設定步驟：

1. 在監控服務建立 push 類檢查，複製它的 ping URL。[Healthchecks.io](https://healthchecks.io)：新增檢查，週期略長於間隔（間隔 5 分鐘時，週期 10 分鐘、寬限 5 分鐘），複製 `https://hc-ping.com/<uuid>`。[Uptime Kuma](https://github.com/louislam/uptime-kuma)：新增 *Push* 監控，heartbeat interval 略長於間隔，複製它的 push URL。
2. 把 URL 存成 LCM secret（[檔案、機密與程式](#檔案機密與程式)）。
3. 在 `/etc/lcm/lcm.env` 把 `LCM_HEARTBEAT_URL_SECRET` 設為該 secret 的名稱，然後重新啟動 LCM。
4. 開啟「設定 > 通知」的「心跳」卡片：它應在一個間隔內顯示「傳送中」。

要移除時，刪除該變數並重新啟動 LCM，再刪除 secret 與監控檢查。

## 資料目錄

`LCM_DATA_DIR` 的權限為 0700。已安裝的主機使用 `/var/lib/lcm`。

| 項目 | 內容 |
|---|---|
| `lcm.db`（+ `-wal`、`-shm`） | Controller 狀態：資源、policy、module、run、歷史、稽核記錄、鎖、token、維護與操作。特權 helper 的收據另外儲存 |
| `controller.lock` | `serve` 持有的獨占檔案鎖。同一個目錄上的第二個 controller 會被拒絕。絕不要刪除或取代它來繞過鎖 |
| `secrets/` | 機密檔案，除非 `LCM_SECRETS_DIR` 把它們移到別處 |
| `agent-ca/`（權限 0700） | `ca.pem` 與 `ca.key`（0600），[agent channel](#agent-channel) 的 CA；設定 `LCM_AGENT_LISTEN` 時建立一次。屬於自動備份的一部分 |
| `calendars/` | `trigger.cron` 的行事曆檔案 |
| `work/<name>` | 每個有來源的服務的建置 checkout。刪除後會在下一次部署時重新 clone；備份與作業會在其中執行，所以只有在建置輸出可以丟棄時才刪除 |
| `backups/`（權限 0700） | LCM 自己的備份（除非 `LCM_SELF_BACKUP_DIR` 指定了其他目錄）：每次備份一個目錄，內含 `lcm.db`、`secrets/`、agent channel 有 CA 時的 `agent-ca/`，以及 `manifest.json` |

## 備份與還原

本節涵蓋 LCM 自己的資料庫與機密。被管理服務的備份見 [services.md](services.md#備份與還原) 與 [host-components.md](host-components.md#deploy-helper)。

### 自動備份

LCM 自己的備份由 policy 執行，和其他自動化一樣：`lcm-backup` 依 `trigger.cron` 排程 `0 3 * * *`（Asia/Taipei；停機期間錯過的那次，恢復後補做一次）執行 [`lcm.backup` 節點](policies.md#lcm-自身的備份)，失敗時再接一個 `target: system` 的 notify 步驟，之後是 `flow.fail`。政策引擎之外沒有任何排程會做備份。文件是 [`deploy/lcm-backup.yaml`](../../deploy/lcm-backup.yaml)；排程、通知目標與重試都可以像其他 policy 一樣在 Console 修改。

備份開啟（`LCM_SELF_BACKUP_KEEP` 大於 0）後，伺服器在啟動時對每個資料庫只部署這個 policy 一次：新安裝不必手動步驟就有它，升級的主機在第一次啟動時開始備份。部署由系統身分 `lcm` 稽核為 `policy.deploy`。之後有一個持久的標記記錄這件事，所以你暫停或刪除的 policy 不會被重建，已存在同名 policy 時也不會被改動。

- 備份 policy 被暫停或刪除，就沒有備份。這種情況不會送出任何訊息；最近一次成功的備份（若從未成功過，則是預設 policy 的部署時間）超過 48 小時後，Console 會在「待處理事項」列出「LCM 自身資料庫已超過 48 小時沒有成功的備份」（[console.md](console.md#首頁)）。要恢復，請繼續該 policy，或在任一 policy 加入 `lcm.backup` 節點。
- `LCM_SELF_BACKUP_KEEP=0` 會關閉備份：不部署該 policy，仍含此節點的 policy 會失敗，並在訊息中指出這個設定。之後設為大於 0，會在下次啟動時部署該 policy，除非標記顯示它曾經部署過。
- 備份使用 `VACUUM INTO`，在 LCM 執行的同時寫出一份一致的 `lcm.db` 副本。機密目錄中可讀取的機密檔案，以及 [agent channel](#agent-channel) 有 CA 時它的兩個檔案 `agent-ca/ca.pem` 與 `ca.key`，會複製到它旁邊，而 `manifest.json` 記錄結構與每個檔案的 SHA-256。
- 它以 `lcm` 帳號、無特權的方式執行，所以沒有 deploy 元件時也能運作。兩個備份不會同時執行：第二次執行會失敗，並說明已有備份在進行。
- 備份位於 `<backup dir>/<id>/`（0700），備份目錄預設是 `<data dir>/backups`，除非 [`LCM_SELF_BACKUP_DIR`](#備份位置) 指定了其他目錄。最近 `LCM_SELF_BACKUP_KEEP` 天中，每天最新的一份會保留（預設 7），所以同一天多跑的備份會互相取代。
- 每份備份都是資源 `lcm` 的一筆紀錄（`GET /api/v1/resources/lcm/backups`，kind 為 `self`；`GET /api/v1/self-backups` 連同它們所在的目錄與執行備份的 policy 一起列出）。Console 在「設定 > 帳號與偏好」列出它們（[console.md](console.md#帳號與偏好)）。
- 預設它們和資料庫放在同一顆磁碟上，所以能防範資料庫損毀或被誤改，但無法防範磁碟遺失；要防範後者，請把它們移到另一顆磁碟（[備份位置](#備份位置)）。
- 失敗的備份會連同原因被記錄，稽核為 `lcm.backup`；policy 的 notify 步驟會把它回報到伺服器設定檔的管道，`flow.fail` 再讓這次執行以失敗結束，所以「待處理事項」會像任何失敗的流程一樣列出 `lcm-backup` 的那次執行與原因（[console.md](console.md#待處理事項)）。沒有設定管道時，只有 Console 會顯示。
- 已輪替的機密，在輪替之前製作的副本中仍然可讀，最長持續 `LCM_SELF_BACKUP_KEEP` 天。如果舊的值不能留存，輪替之後請刪除較舊的備份（或等待它們過期）。
- `lcm admin backups` 在主機上列出備份、大小，以及每個檔案是否仍與 manifest 相符（[cli.md](cli.md#伺服器與管理指令)）。

### 備份位置

`LCM_SELF_BACKUP_DIR`（`--self-backup-dir`）指定存放自身備份的那一個目錄。要讓備份離開資料磁碟，請掛載另一顆磁碟，並把這個設定指向它上面的目錄。

1. 讓磁碟持續掛載，例如用 `/etc/fstab` 項目或 systemd mount unit，並在上面建立一個由 `lcm` 帳號擁有的目錄：`sudo mkdir /mnt/backup/lcm && sudo chown lcm: /mnt/backup/lcm`。
2. 在 `/etc/lcm/lcm.env` 設定 `LCM_SELF_BACKUP_DIR=/mnt/backup/lcm` 並重新啟動 LCM。設定值在啟動時檢查：必須是乾淨的絕對路徑，不能是資料目錄、不能包含資料目錄，也不能在機密目錄或系統目錄裡。
3. 如果 LCM 啟動時磁碟尚未掛載，可以用 `lcm.service` 的 drop-in `RequiresMountsFor=/mnt/backup/lcm` 讓服務排在掛載之後。這是選用的：下面的檢查已經保護了系統磁碟。

明確指定的目錄有這些規則：

- LCM 絕不建立它，也不改它的權限。備份當下它不存在或無法寫入，例如磁碟沒有掛載時，備份會失敗，而不是把系統磁碟上的掛載點填滿。失敗訊息會說明目錄不存在或無法寫入；備份的紀錄帶有這個訊息，Console 在「LCM 自身備份」顯示它，「待處理事項」會列出，policy 的 notify 步驟也會回報。目錄恢復後，下一次排程的備份就會成功；漏掉的那一天不會補做。
- 備份集、檔名、權限（0700 與 0600）與保留規則都和資料目錄裡的相同。不是備份的項目不動，未完成備份的殘留會被移除。
- 設定改變時，既有的備份不會被搬動。請手動搬移目錄（備份只是一個普通目錄），或把舊的留在 `<data dir>/backups`，那裡之後不再被列出或清理。
- 備份同樣包含機密。忽略權限的磁碟（FAT、exFAT、部分網路分享）不會保留 0700 與 0600，所以請像保護資料目錄一樣保護它。
- `lcm admin backups` 與 `lcm admin restore` 從環境或 `--self-backup-dir` 讀取同一個設定，所以不論備份在哪裡，還原都找得到（[還原](#還原)）。

### 手動備份

資料庫以 WAL 模式執行，所以請用 SQLite 複製它，而不是 `cp`：

```sh
sudo -u lcm sqlite3 /var/lib/lcm/lcm.db ".backup '/var/backups/lcm/lcm-$(date +%F).db'"
sudo tar -C /var/lib/lcm -czf /var/backups/lcm/secrets-$(date +%F).tgz secrets calendars
```

沒有 `sqlite3` CLI 時，請停止 LCM，並把 `lcm.db` 連同它的 `-wal` 檔案一起複製。

請單獨備份 `secrets/`，並比資料庫更小心地保管。使用 [agent channel](#agent-channel) 時，`agent-ca/` 也要用同樣的方式複製：已加入的機器釘選的就是這個 CA。也要保留對應的二進位檔與主機設定，包括連線檔案。

### 還原

執行中的伺服器無法取代自己的資料庫，所以還原是在主機上、LCM 停止時執行的指令，絕不是 API 操作。先停止 LCM，再以 root 或 `lcm` 帳號執行：

```sh
sudo systemctl stop lcm.service
sudo -u lcm /usr/local/bin/lcm admin restore --data-dir /var/lib/lcm <backup-id|path>
sudo systemctl start lcm.service
```

`<backup-id|path>` 是 `lcm admin backups` 列出的 ID，或某個備份目錄的路徑，例如手動複製到另一顆磁碟的備份。ID 在備份目錄中尋找。設定了 `LCM_SELF_BACKUP_DIR` 時，請在指令加上 `--self-backup-dir /mnt/backup/lcm`：`sudo` 不會帶入 `lcm.env` 的環境。這個指令會：

1. 在伺服器持有資料目錄（鎖定檔 `controller.lock`）時拒絕執行。
2. 依 manifest 中的大小與 SHA-256 檢查備份的每個檔案，並拒絕儲存結構比這個執行檔所支援的更新的備份。
3. 把檔案複製到現用檔案旁邊，再檢查一次副本，並對資料庫執行 SQLite 的完整性檢查。
4. 把目前的 `lcm.db`、它的 `-wal` 與 `-shm` 檔案、`secrets/` 以及備份中有的 `agent-ca/` 移到 `<data dir>/pre-restore-<UTC 時間>/`，再把副本改名到位。中途失敗會把所有東西改名回去。
5. 印出 manifest 的檢查碼、放到位的內容、被取代的資料去了哪裡，以及能復原這次還原的 `mv` 指令。

注意：

- 以 root 執行時，還原的檔案屬於資料目錄的擁有者。
- 沒有 `secrets/` 目錄的備份會讓目前的機密維持原樣，沒有 `agent-ca/` 的備份則會讓目前的 CA 維持原樣。
- 較舊結構的備份會在伺服器啟動時遷移。執行檔能開啟還原後的資料庫時，會加上稽核項目 `lcm.restore`；否則印出的報告就是唯一的紀錄。
- `--data-dir`、`--secrets-dir` 與 `--self-backup-dir` 選擇目錄。明確給了 `--data-dir` 時，環境中的 `LCM_SECRETS_DIR` 與 `LCM_SELF_BACKUP_DIR` 會被忽略，所以還原到另一個目錄絕不會碰到現用的機密，並且在 `<data dir>/backups` 尋找備份 ID；請用 `--self-backup-dir` 指定備份目錄，或直接給備份的路徑。
- 要復原時，停止 LCM 並執行印出的 `mv` 指令。`pre-restore-<時間>` 目錄含有資料庫、機密與 CA，確認這次還原沒問題後請刪除它。

### 還原演練

在不碰現用資料的情況下，檢查備份能不能還原。第一份備份之後與每次升級之後都做一次；它在 LCM 執行時也能做，因為鎖屬於資料目錄。

1. 列出備份：`sudo -u lcm /usr/local/bin/lcm admin backups --data-dir /var/lib/lcm`（設定了 `LCM_SELF_BACKUP_DIR` 時加上 `--self-backup-dir <dir>`）。每一份都應該寫 `verified`。
2. 建立一個 `lcm` 帳號擁有的空目錄：`sudo -u lcm mkdir /tmp/lcm-drill`。
3. 把最新的備份還原到那裡，並指定備份目錄或備份的路徑：`sudo -u lcm /usr/local/bin/lcm admin restore --data-dir /tmp/lcm-drill --self-backup-dir <backup dir> <backup-id>`。演練絕不會碰到現用的機密，因為環境中的機密目錄會被忽略。
4. 檢查結果：`sudo -u lcm /usr/local/bin/lcm storage-schema --data-dir /tmp/lcm-drill` 印出儲存結構，`sudo -u lcm /usr/local/bin/lcm token list --data-dir /tmp/lcm-drill` 顯示當時的 token。
5. 刪除這個目錄，它含有機密的副本：`sudo rm -r /tmp/lcm-drill`。

### 還原之後

- 恢復自動化之前，先對帳機器操作與維護。資料庫備份可能早於一個已被接受的作業系統請求。
- 用 `lcm export` 匯出並保存在 Git 的定義可以用 `lcm apply` 重新套用，但 Git 無法重建 runtime 狀態或電源收據。
- Root helper 的 ledger 是獨立的：保留它目前的狀態，絕不要用 controller 的備份將它回復。
- 若要回復結構，請依[升級](#升級)操作。

### 手動還原

無法使用指令時，例如備份是由較新的執行檔製作的，請手動還原：

1. 停止 LCM：`sudo systemctl stop lcm.service`。
2. 用備份的副本取代 `lcm.db`，並移除 `lcm.db-wal` 與 `lcm.db-shm`。
3. 需要時還原 `secrets/`。
4. 啟動對應版本的二進位檔。

## 升級

選擇路徑之前，先比較已安裝版本與候選版本的 `lcm storage-schema` 輸出。這個指令不啟動 controller，只回報二進位檔的結構契約。

| 結構 | 路徑 |
|---|---|
| 相同 | Self-deploy，或 `sudo bin/lcm host apply --replace-binary`，會安裝這次建置 |
| 候選版本較高 | `make build && sudo bin/lcm host upgrade`（見下方）。Self-deploy 會拒絕它，並以該指令為訊息而失敗 |
| 候選版本較低 | 拒絕（migration 只能向前） |
| 未知，或 `lcm host upgrade` 無法執行 | [手動升級](#手動升級) |

比二進位檔結構舊的資料庫，會在第一次啟動時 migrate，只能向前。請先備份，並依照本節操作。啟動時的 migration 只能向前，所以 migration 之後只回復二進位檔是不安全的。

### `lcm host upgrade`

```sh
make build && sudo bin/lcm host upgrade --check    # preflight and plan, changes nothing
sudo bin/lcm host upgrade
```

與 `host apply` 一樣，以 root 從經過審查的 checkout 所建置的版本執行；自行部署的二進位檔會被拒絕。它以 `host apply` 的格式，每個步驟印出一行。

- 透過 SSH 時，請在 `tmux` 或 `systemd-run --scope` 內執行。它在收到 `SIGHUP`、`SIGINT` 與 `SIGTERM` 時會回復，但被 `SIGKILL` 終止時不會。
- 如果這段期間可能有 commit 進來，請先暫停 `lcm-auto-deploy`。
- 事先檢查未解決的機器操作與維護閘門：這個指令不會讀取它們。

旗標：`--check`（只回報）、`--allow-older`（安裝比已安裝版本更舊的建置）、`--config`（主機設定檔）。

結束狀態：0 表示完成或沒有需要升級的內容；1 表示錯誤，包含已完成或失敗的回復；2 表示使用方式錯誤；3 表示使用 `--check` 且會執行升級。

步驟：

1. **Preflight**（不做任何變更）。它要求：
   - Root，以及有效的 `host.json`。
   - 已安裝二進位檔的 `version` 與 `storage-schema`（以 `lcm` 身分執行，嚴格解析），對照這次建置的（以 `nobody` 身分，從執行中程式的暫存副本執行，也就是 `host apply` 安裝的檔案）。
   - 資料庫位於已安裝的結構版本（由這次建置以 `lcm` 身分、唯讀讀取）。
   - `lcm.env` 中沒有設定 `LCM_AUTOMATION`。
   - 已取得 self-install 的鎖 `/run/lcm-self-install.lock`（持有到指令結束；執行中的 self-install 會讓升級被拒絕），而且沒有仍在驗證中的更新（10 分鐘）。
   - `/var/backups/lcm` 由 root 擁有。
   - 有足夠的空間容納備份集（資料庫加上它的 WAL 的兩倍，再加上二進位檔、`/etc/lcm` 與機密），以及在資料庫旁邊還原所需的空間。

   它會拒絕較低的結構，以及 commit 比已安裝二進位檔更舊的建置，除非使用 `--allow-older`，並印出兩個版本。結構相同時以 0 結束，不做任何變更。
2. **停止** `lcm.service`，並等到它變成 inactive（60 秒）。
3. **備份**到 `/var/backups/lcm/upgrade-<UTC stamp>/`（root，0700）：
   - `database/lcm.db` 與任何 `-wal`/`-shm`：已停止資料庫的單純複製，因為這次建置沒有線上備份的路徑。
   - `bin/lcm`：舊的二進位檔（`lcm.prev` 仍歸 self-install 所有）。
   - `etc-lcm/`：整個 `/etc/lcm`。
   - `secrets/`：`lcm.env` 中的 `LCM_SECRETS_DIR`，預設為 `<data dir>/secrets`。
   - [agent channel](#agent-channel) 的 `agent-ca/` 不在這個備份組中：升級從不更動它，每日自動備份與[手動複製](#手動備份)會涵蓋它。
   - `manifest.json`：兩個版本與結構、每個檔案的 SHA-256 與大小，以及回復時要還原的檔案的原始來源、擁有者與權限。
4. **安裝**暫存的建置為 `/usr/local/bin/lcm`（原子性取代）並驗證它。
5. **關閉自動化後啟動**，並等待最多 120 秒，讓 `/api/v1/health` 回報新版本。然後資料庫必須回報新的儲存結構。
6. **寫入升級標記** `/var/lib/lcm/host-upgrade.json`（兩個建置的版本、commit 與結構，以及時間），由 `lcm` 擁有，權限 0600。
7. **正常重新啟動**，並開啟自動化：移除 drop-in，檢查實際生效的設定不再是 `off`，重新啟動，並以相同的 unit 檢查再次等待健康。
8. **清理**：保留最新的三個 `upgrade-*` 備份集（並且一定保留剛寫入的那個）。目錄中的其他項目絕不會被碰觸。

步驟的細節：

- 備份安全：每個備份檔案都在其目錄之下開啟，它的大小、權限與擁有者取自已開啟的 descriptor，而該 descriptor 必須就是最初檢視的那個檔案；複製的結果會與所讀取的內容比對。在 preflight 以及已開啟的 descriptor 上，資料庫檔案都必須屬於 `lcm`、二進位檔必須屬於 root；其他情況都會被拒絕，而不是複製。已存在的同名備份集（同一秒內執行兩次）會被拒絕並保持原樣；只有這次執行所建立的備份集才會被移除。
- 備份限制：在任何檔案之前，若剩餘空間會少於 8 MiB，或自 preflight 估算後 `/etc/lcm` 或機密成長超過 1 MiB，複製就會停止，並移除不完整的備份集。`etc-lcm/` 與 `secrets/` 保留權限但不保留擁有者（手動還原時要設定：`lcm` 擁有 secrets）；root 與 `lcm` 以外的擁有者的項目會被拒絕。
- 健康：只有在 systemd 回報 unit 為 `active`，且 unit 的 control group 中有一個主行程，持有所有監聽 7800 埠的 IPv4 socket（透過 `/proc/net/tcp` 與 `/proc/<MainPID>/fd` 找出），並且在回應期間以及 unit 的 `RestartSec` 加一秒的穩定等待期間，行程與重新啟動次數（`NRestarts`）都相同時，才會計為健康。健康檢查埠上的另一個行程，或回應後立刻退出的行程，都無法通過。
- 關閉自動化：runtime drop-in `/run/systemd/system/lcm.service.d/zz-lcm-upgrade.conf` 只為這次啟動設定 `LCM_AUTOMATION=off`，所以在檢查 migration 期間，被中斷的 run、policy trigger 與 self-deploy 都保持閒置。指令在啟動前會檢查 systemd 載入的實際生效（最後一個）`LCM_AUTOMATION` 是 `off`。透過 API 由管理員啟動的動作（手動 run、生命週期動作）在這次啟動期間仍可運作，所以這段時間不應有人使用 console。
- 標記：它在名稱旁邊以獨占方式建立，透過它的 descriptor 設定擁有者與權限，再 rename 蓋過名稱，所以 `lcm` 留在那裡的連結或檔案會被取代，而不會被跟隨。它只是記帳資訊：如果寫不進去，升級仍然成功，警告會指出手動記錄這次部署的指令（`lcm resource action lcm deploy --version <commit>`），而回復會移除標記。
- 記錄：步驟 7 的重新啟動會讀取標記。當它指出的 commit 就是這個伺服器正在執行的版本時，伺服器會加入一筆 `lcm` 服務的成功部署，歸屬於系統 actor `host-upgrade`（動作為 `deploy`，記錄指出兩個建置，前一個版本取自 catalog），並移除標記。如果最新的成功部署已經是那個 commit，就不會新增；屬於其他建置的標記，或無法讀取的標記，會保持原樣並寫入記錄。之後 `version` 檢查會再次與 catalog 一致。

### 失敗與回復

停止之後發生的任何錯誤，包括 `Ctrl-C` 或終止訊號，都會回復。

- 在步驟 4 之前，只發生了停止，LCM 會再次啟動。
- 步驟 4 之後：LCM 已停止（並確認已停止），備份檔案依 manifest 驗證，資料庫檔案被取代（先移除過時的 `-wal`/`-shm`），舊的二進位檔被放回去，然後才啟動舊的二進位檔，它必須回報自己的版本為健康。舊的二進位檔絕不會在已 migrate 的資料庫上執行。備份集會保留，並印出它的路徑。
- 如果回復本身失敗（無法驗證備份、無法確認停止、舊版本不健康），訊息會寫 `ROLLBACK FAILED`，主機維持原狀，等待下方的手動步驟。
- 步驟 7 之後，新的 controller 已經以開啟的自動化執行過，所以此時的回復也會丟棄它在那之後所做的事。已恢復的 run 的外部影響不會被復原。
- 回復絕不會碰 root helper 的 ledger。

被強制終止的 `host upgrade`（斷電、`SIGKILL`）可能讓 LCM 停止，或在 `/run` 留下 drop-in。請依手動步驟從備份集還原。重新開機會移除 drop-in，下一次執行也會移除它。

### 手動升級

當 `lcm host upgrade` 無法執行（沒有 `host.json`、不尋常的配置、回復失敗），以及會變動結構或版本不明的升級時使用。

1. 準備獨立的復原路徑，並停用新舊自動化，包括 self-deploy、已部署的 policy trigger。檢視並保留未解決的機器操作與閘門，因為舊的二進位檔可能無法辨識它們。不要只依賴新版本的閘門去約束較舊的 controller。
2. 停止 LCM，並用具備 WAL 意識的流程（[手動備份](#手動備份)）取得一致的 migration 前資料庫備份，與準確對應的舊二進位檔、設定與機密配成一組。獨立的 root helper 收據要留在原處，不要把較早的 ledger 當作這一組的一部分還原。
3. 手動安裝候選版本，並保留復原用的備份集。針對這個資料目錄啟動一個關閉自動化的 `serve` 行程，並在開啟自動化之前驗證 migration、資料完整性、API 健康、觀測、操作證據與維護閘門。
4. 如果驗證失敗，停止新的 controller，並還原配對好的 migration 前資料庫、二進位檔與設定。
   - 只要操作或閘門仍未解決，就讓自動化保持停用，尤其是回復到無法解讀它們的版本時。
   - 恢復之前，先與目前的 helper 收據和獨立觀測對帳。
   - 絕不要把舊的二進位檔跑在已 migrate 的資料庫上當作備援。

回復無法復原 helper 已經接受的作業系統重新開機或關機請求。逾時、還原的資料庫或較舊的二進位檔都不會取消它。未知的結果要保持未驗證，並依機器復原契約，要求明確退出維護（[machines.md](machines.md#維護與電源請求)）。

### 啟動復原

啟動時，LCM 會在寫入與自動化之前復原機器與路由器的操作和維護狀態，然後對帳服務狀態（[services.md](services.md#生命週期狀態與動作)），並在閘門允許時恢復被中斷的 policy run。對帳每分鐘持續執行。被中斷的部署會被記錄下來，而不是假設它已完成。

## 資源使用量

目標是常駐記憶體低於 50 MB。`LCM_MEMORY_LIMIT` 與 `LCM_PPROF_LISTEN` 在[設定](#設定)中。

- 保留設定透過每小時的作業限制資料庫大小，該作業以有界的批次清理。清理會釋出可重複使用的頁面，但不會縮小 `lcm.db`。
- 機器與路由器歷史的各資源上限見 [machines.md](machines.md#事件缺口與歷史)。
- 特權 helper 的 ledger 有自己的容量限制（[host-components.md](host-components.md#machine-power-helper)）。

## 疑難排解

每個項目依序是症狀、原因、解法。伺服器記錄在 `journalctl -u lcm`。

### 伺服器無法啟動

| 症狀 | 原因 | 解法 |
|---|---|---|
| 啟動時因設定錯誤而失敗 | `lcm.env` 或旗標中有無效的值（例如 `LCM_TRUSTED_PROXIES`、低於下限的保留設定） | 從 `journalctl -u lcm` 讀取錯誤，修正該值（[設定](#設定)）後重新啟動 |
| 啟動失敗，並指出連線檔案或某個機密 | `LCM_CONNECTIONS_FILE` 無效、不是 root 擁有，或密碼機密無法解析 | 修正檔案或補上機密（[resources.md](resources.md#連線)、[routers.md](routers.md#連線設定)）後重新啟動 |
| 第二個 `serve` 被拒絕 | `controller.lock` 被同一個資料目錄上的另一個 controller 持有 | 停止另一個 controller。不要刪除鎖檔案 |
| 警告缺少某個程式 | `systemctl`、`docker` 或 `git` 不在 path 上 | 安裝它，或設定 `LCM_SYSTEMCTL`、`LCM_DOCKER` 或 `LCM_GIT`。這只會記錄警告；伺服器仍會執行 |

### 安裝與 host apply

| 症狀 | 原因 | 解法 |
|---|---|---|
| `host apply` 以 1 結束並顯示 `needs manual action: <what>` | 它不會自行修正的差異，例如 `lcm.env` 由 root 以外的人擁有，或資安元件被關閉 | 修正所指出的項目；資安元件請執行 `sudo bin/lcm host apply --remove`（[install.md](install.md#重新執行與檢查)） |
| `host apply` 拒絕執行 | 它以 root 身分從已安裝的二進位檔、`.prev`/`.failed` 副本、`/var/lib/lcm` 底下的路徑，或 `lcm` 擁有的檔案執行 | 在經過審查的 checkout 中執行 `make build`，並使用該二進位檔 |
| `host apply` 拒絕 `tailscale serve` 的埠 | 其他東西使用了 `tailscale.port` | 在 `host.json` 中設定另一個 `tailscale.port` |
| `host apply` 因為沒有 tailnet 名稱而失敗 | Tailscale 尚未登入，或沒有啟用 HTTPS 憑證 | 登入並啟用 HTTPS 憑證 |
| 服務的備份與還原操作被拒絕 | `host.json` 中沒有設定 `backup.dir` | 設定 `backup.dir`（[install.md](install.md#主機設定)）並執行 `host apply` |
| 備份失敗並顯示 `must be accessible by root only` | 備份目錄或服務目錄以權限 0755 建立，例如由無特權的 `tar` 建立 | 讓這些目錄由 root 擁有、權限 0700，檔案為 root 0600 |
| `host status` 對 root 檔案顯示 `unknown` | 指令是以一般使用者執行的 | 執行 `sudo bin/lcm host status` |

### Self-deploy 與升級

| 症狀 | 原因 | 解法 |
|---|---|---|
| `lcm` 的部署以 `deploy.needsUpgrade` 失敗（結束狀態 75） | 候選版本的儲存結構與執行中的不同 | 在主機上執行 `make build && sudo bin/lcm host upgrade`（[升級](#升級)）；下一個結構沒有變動的 commit 會正常部署 |
| 一次 self-update 沒有生效 | 驗證在 60 秒內沒有看到新版本，並還原了前一個二進位檔 | 檢查記錄（見下方）。在部署正常的 commit 之前，服務會維持不健康；auto-deploy policy 在等待逾時後會回復 |
| `host upgrade` 拒絕執行 | 自行部署的二進位檔、`lcm.env` 中設定了 `LCM_AUTOMATION`、有 self-install 在執行（持有鎖）、有更新仍在驗證中、結構較低，或 commit 比已安裝的更舊 | 使用經過審查的建置、移除 `lcm.env` 中的設定、等待另一個行程，或針對 commit 的情況傳入 `--allow-older` |
| `ROLLBACK FAILED` | 回復無法驗證備份、確認停止，或讓舊版本恢復健康 | 依[手動步驟](#手動升級)從保留的備份集還原 |
| 一次被強制終止的 `host upgrade` 之後 LCM 已停止 | 指令在沒有回復的情況下結束 | 依手動步驟從備份集還原；重新開機會移除 `/run` 底下的 drop-in |
| 使用機密的 notify 節點讓 run 失敗 | 所設定的目的地缺少機密 | 建立該機密（[install.md](install.md#self-deploy)） |
| 部署長時間等待 CI | `ci.status` 使用未經驗證的 GitHub API，限制為每個 IP 每小時 60 次請求 | 等待限制重設 |

檢查並復原一次 self-update：

```sh
journalctl -u lcm -f                                   # the server
journalctl -u 'lcm-self-update-*' -n 50 --no-pager     # restarts and verifications
systemctl list-units --failed 'lcm-self-update-*'      # rejected updates; clear with systemctl reset-failed
```

只有在已驗證結構相同的更新時，手動只回復二進位檔才適當。對於結構變更或相容性不明的情況，請依[升級](#升級)操作，並還原對應的資料庫與二進位檔。在安全地回復到結構相同的版本之後，從 console 或用 `lcm resource action lcm deploy --version <sha>` 部署對應的 commit，讓 catalog 與實際狀態一致。

### 服務

| 症狀 | 原因 | 解法 |
|---|---|---|
| 對本機儲存庫的部署以 `fatal: repository ... does not exist` 失敗 | `lcm` 無法存取它：上層目錄 `lcm` 無法搜尋，或檔案無法讀取（例如位於權限為 `0750` 的家目錄底下的儲存庫） | 把儲存庫放在共用位置，例如 `/srv`（[services.md](services.md#來源)） |
| 服務的輸出無法讀取：控制台區塊指出缺少授權 | 服務是 LCM 沒有部署的 system scope 單元，且單元不在 `components.journal` | 執行區塊顯示的指令 `sudo bin/lcm host journal <unit>`（[services.md](services.md#服務輸出)） |
| 讀取回應 helper 無法使用 | 沒有安裝 deploy helper，或它比此 build 舊 | `make build && sudo bin/lcm host apply` |

### 遠端機器

| 症狀 | 原因 | 解法 |
|---|---|---|
| 加入指令在下載時以 `403` 停止 | 用戶端位址不在 `LCM_AGENT_NETWORKS` 內，常見原因是 `LCM_TRUSTED_PROXIES` 沒有列出 `tailscale serve` | 兩者都設定（[元件](#元件)） |
| `lcm resource enroll` 回應 422 `the request came to a loopback address` | 管理者是透過 loopback 位址（SSH 通道）連到 LCM，且未設定 `LCM_AGENT_URL` | 傳入 `--server-url https://host`，或設定 `LCM_AGENT_URL`（[元件](#元件)） |
| `lcm resource enroll` 回應 409 | 機器已有有效憑證 | 先撤銷（[machines.md](machines.md#撤銷-agent)） |
| 加入以 `no report reached LCM` 結束 | agent 連不到 LCM，或 LCM 拒絕它的報告 | 在那台機器上執行 `journalctl -u lcm-agent` 與 `sudo /usr/local/lib/lcm-agent/lcm agent status` |
| 加入以 `relay socket did not start` 或 `security relay is unavailable` 結束 | `lcm-agent.socket` 沒有啟動（例如 collector 的群組不存在），或讀不到 relay token；agent 仍會回報 | 在那台機器上執行 `journalctl -u lcm-agent.socket -u lcm-agent` 與 `sudo /usr/local/lib/lcm-agent/lcm agent status` |
| `host join` 以 `connect to ... and verify its CA` 與 `holds no CA certificate with the pinned key` 結束 | 指令中的雜湊不是機器連到的伺服器的 CA：位址不是通往 LCM 的 agent channel，或指令是在 CA 被替換之前產生的 | 建立新的加入代號並執行新的指令；確認 `LCM_AGENT_URL` 是 channel 的位址 |
| `host join` 連不上，或 `curl` 在 channel 的連接埠逾時 | 機器連不到 `LCM_AGENT_LISTEN` 的連接埠 | 在防火牆或安全群組開放該 TCP 連接埠；在機器上用 `curl --insecure -I <LCM_AGENT_URL>/api/v1/agent/binary/linux-amd64` 測試 |
| 已加入機器的 agent 記錄 `certificate is valid for ..., not ...` | `LCM_AGENT_URL` 改成另一個主機名稱而 LCM 沒有重新啟動，或機器用的 LCM 名稱與 `LCM_AGENT_URL` 不同 | 重新啟動 LCM 讓它重新簽發憑證，並在 `LCM_AGENT_URL` 與機器上使用同一個主機名稱（[Agent channel](#agent-channel)） |
| LCM 無法啟動，訊息為 `agent CA: ...` 並提到 `agent-ca/ca.pem` 與 `ca.key` | 兩個檔案其中之一遺失、無法讀取或無法解析，或 CA 已過期 | 從備份還原；沒有備份就移除兩個檔案、重新啟動，並讓每台機器重新加入 |
| 遠端機器的健康狀態是 `unknown` | agent 停止回報 | 在那台機器上執行同樣兩個指令；`lcm resource agent <name>` 會顯示最後一次回報 |

### 在 reverse proxy 後方

| 症狀 | 原因 | 解法 |
|---|---|---|
| 一個用戶端的登入失敗把所有人都鎖住 | 每個用戶端都是 proxy 的位址 | 把 `LCM_TRUSTED_PROXIES` 設為該 proxy（[install.md](install.md#遠端存取)） |
| Console 不再收到更新 | Proxy 緩衝了事件串流 `/api/v1/events` | 對該路徑關閉回應緩衝 |
