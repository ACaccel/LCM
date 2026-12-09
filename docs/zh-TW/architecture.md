[English](../architecture.md) | 繁體中文

# 架構

LCM 是單一 Go 程序（`lcm serve`），搭配一個 SQLite 資料庫。HTTP API、網頁 console、policy 引擎、資源登錄表、服務目錄、健康監控、機器與路由器管理器，以及 trigger 監看器，全都在這個程序內執行。安裝與設定請見 [README](README.md)，共用的資源模型見 [resources.md](resources.md)，各型別的行為見 [services.md](services.md) 與 [machines.md](machines.md)，policy 見 [policies.md](policies.md)，在主機上執行則見 [operations.md](operations.md)。

## 元件與資料流

```mermaid
flowchart LR
    UI[Web console / CLI / scripts] -->|REST, SSE| API[internal/api]
    Ext[Alertmanager, Uptime Kuma, GitHub, heartbeats] -->|webhooks| API
    API --> Res[resource store]
    API --> Cat[catalog + Manager]
    API --> Eng[engine]
    API --> CS[configsync]
    API --> Mach[machine manager]
    API --> Rtr[router manager]
    Git[(git repos)] --> CS
    CS --> Res
    CS --> Eng
    Res -->|type hooks| Cat & Mach & Rtr
    Res -.->|change subscriptions| Hub & Mach & Rtr & Mon
    CS -.->|phase guard| Res
    Mach & Rtr -->|native health| Mon
    Mon[monitor] -->|check, health, alert signals| Bus((signal bus))
    Cat -->|lifecycle signals| Bus
    Bus --> Trg[trigger manager]
    Git2[(git remotes)] -->|poll| Trg
    Trg -->|start runs| Eng
    Eng -->|lifecycle.* nodes| Cat
    Eng -->|notify, http, ci.status| Out[Discord, ntfy, webhooks, GitHub]
    Cat -->|execx| Host[systemd, docker, shell commands]
    Mon -->|probes| Svc[checks]
    Mach -->|native snapshots, bounded journal reads| OS[local Linux]
    Mach -->|explicit admin power handoff| Helper[restricted root helper + receipts]
    Conn[connections file] --> Rtr
    Rtr -->|allowlisted HTTP API| Router[Xiaomi router]
    Res & Mach & Rtr -->|resource changes, observations| Hub
    Bus --> Hub[event hub] -->|SSE| UI
    Res & Cat & Eng & Mon & CS & Mach & Rtr --> DB[(SQLite)]
```

一個典型的流程：健康檢查失敗，`monitor` 發出 `health.changed` signal，`trigger.signal` 啟動已部署 policy 的一次 run，policy 的 `lifecycle.restart` 節點向 `Manager` 要求執行該動作，manager 取得資源鎖、推進生命週期狀態、透過 `execx` 執行 runtime 指令，並寫入 timeline 與稽核紀錄。每一步都看得到事件串流。

| 元件 | 職責 |
|---|---|
| `internal/app` | 依相依順序建立所有元件、註冊資源型別、載入連線、復原機器與路由器的操作和閘門，執行觀測、trigger、monitor／config sync、保留清理與調和，並以相反順序關閉。這是唯一把元件接在一起的地方。 |
| `internal/api` | HTTP handler、middleware、錯誤封包與 OpenAPI 文件；handler 只負責解析、呼叫元件並對應錯誤。 |
| `internal/store` | SQLite，一條寫入連線加一個讀取連線池；啟動時套用編號的 migration（0014 以 Go 與 SQL 把 Service／Machine 資料轉成資源），並拒絕較新的 schema。 |
| `internal/engine` | 把 policy 編譯成計畫並執行；每個節點都寫 checkpoint，讓 run 能撐過重新啟動。 |
| `internal/resource` | 所有型別共用的資源登錄表：不可變 ID、有版本的 `lcm/v2` 文件、階段、封存、關係、影響範圍，以及其他元件實作的型別介面（`Type`、`TypeHooks`）（[資源](resources.md)）。 |
| `internal/resource/operation` | 機器與路由器共用的持久化操作機制：以冪等鍵建立、以 compare-and-swap 儲存（變更事件與稽核紀錄在同一個交易內寫入，內容未變的資料列則略過）、關閉被遺棄的操作，以及 resolve 檢查。各型別保留自己的送出流程與證據。 |
| `internal/catalog` | 服務型別：生命週期狀態機、部署、timeline、群組動作；`Manager` 在持久化鎖之下執行動作，並與 runtime 調和狀態（[服務](services.md#生命週期狀態與動作)）。 |
| `internal/runtime` | 控制程序的 adapter（systemd、docker、compose、command、external），並宣告每種設定支援哪些動作。 |
| `internal/monitor` | 健康檢查、歷史、彙總、健康狀態聚合與警報收取。 |
| `internal/machine` | 機器型別：快照、原生健康狀態、journal checkpoint、歷史、維護與持久化的電源操作；`observe/` 提供有界的唯讀探測，`power/` 則是受限 root helper 的協定與獨立的收據儲存。 |
| `internal/router` | 路由器型別：每台路由器各自的觀測迴圈、原生健康狀態與持久化的重新開機操作；`xiaomi/` 是路由器 web API 的允許清單客戶端（[路由器](resources.md#路由器)）。 |
| `internal/connection` | 載入並驗證主機的連線檔；文件可以指名連線，但不能放寬它。 |
| `internal/trigger` | `trigger.*` 節點與其背後的監看器（signal、git 輪詢、cron、webhook）。 |
| `internal/configsync` | Policy-as-code：從檔案或 git 套用文件，追蹤擁有權、drift 與衝突。 |
| `internal/events` | SSE 串流背後的事件中心：由 signal bus、引擎 observer、資源變更與機器／路由器觀測餵入的有界、可過濾訂閱。 |

**保留清理的歸屬。** 各元件各自清理自己擁有的資料表（引擎的 run、catalog 的 timeline 與部署、monitor 的結果、資安 incident、資源儲存區的快照、時間點與事件），由 `internal/app` 的每小時工作觸發。引用關係跨元件的規則則由 `internal/retention` 以純 SQL 負責。每次清理都以有界的批次刪除，每批一個寫入交易，所以唯一的寫入連線不會被長時間占用；仍在使用或尚未解決的資料絕不會被刪除。上限請見[設定](README.md#設定)。

所有型別共用同一個登錄表與寫入路徑；型別專屬的工作在型別的 hooks 中，於儲存區的寫入交易內執行，所以不會有第二份資源副本去覆蓋第一份。`internal/app` 在建構之後再接上儲存區的其餘協作者：

- **變更訂閱**（`Store.Subscribe`）：commit 之後，每個訂閱者在自己的 goroutine 上依 commit 順序收到變更，不合併也不丟棄；訂閱者若落後到超過有界佇列，寫入端就會等待。訂閱者可以讀取儲存區，但不能寫入；`Close` 會把佇列清空。事件中心（接著是機器型別分段送出的控制事件）、路由器迴圈與 monitor 同步都訂閱它。必須在呼叫回傳前就生效的階段變更（例如清除 monitor 狀態），由型別的 `ChangePhase` 處理，而不是訂閱者。
- **階段守衛**（`resource.PhaseGuard`）：在每個階段變更的交易內檢查；config sync 的守衛會拒絕解除納管一個被它擁有的資源。

monitor 會把檢查結果與機器和路由器回報的原生健康狀態合併。觀測資料、健康基準線、journal 事件與游標一起 commit，之後才以盡力而為的方式透過 SSE 以 `observation` 事件發布，事件以不可變 ID 為鍵。資料目錄的檔案鎖只允許一個 `serve` 程序；啟動時會先復原機器與路由器的操作和維護閘門，才開放寫入與自動化。共用的 Gate 與持久化的維護資料列保護本機寫入；這是單一控制器的設計，不是分散式租約或 HA 協定。身分、新鮮度、保留與完成語意由 [Machine 契約](machines.md)負責。

## 引擎語意

規則（編譯檢查、死路徑消除、join 模式、重試、暫停與恢復、復原、並行模式）寫在 [`internal/engine/doc.go`](../../internal/engine/doc.go)，以它為準。簡述如下：

- Policy 是一張由單一 trigger 節點啟動的節點圖。Props 是以 `trigger`、`nodes`、`params`、`run`、`state` 與 `resource` 為變數的運算式。
- 節點選擇一個輸出埠；其他埠的邊是死的，死路徑不執行就直接解析完成。節點會等所有存活的輸入邊（`joinMode: all`），或等第一個（`any`）。
- 等待（`wait.until`、`flow.wait`、CI 輪詢）會把節點停放在計時器上，不占用 worker；停放中的 run 能撐過重新啟動。
- 寫入節點在動作之前先記錄一筆 running 資料列，並帶有冪等鍵，所以因當機而中斷的節點不會重複執行；中斷的 run 依 `onInterrupt` 恢復或中止。
- 每個 policy 的並行方式是 `queue`、`drop`、`replace` 或 `parallel`。

`resource` 變數會把每個已納管與已退役的資源名稱對應到 `{ name, type, adapter, phase, state, health, checks.<name>.{status, message, critical, sinceMs, lastResultMs} }`，因此 policy 不必自己探測資源，就能等它恢復健康。已暫停的檢查（營運者停掉的服務實例所屬的檢查）不會出現在其中。範本會拿 `lastResultMs` 與部署結束時間比較，所以過期的「健康」絕不會被誤認為已恢復。

## 安全模型

LCM 會重新啟動服務並執行指令，所以它是高權限的系統。設計的目標是讓這份權力保持狹窄且可見。

**程序與監聽。** 預設只監聽 `127.0.0.1`，否則會警告。它只講純 HTTP；遠端存取要經過 TLS proxy（[遠端存取](operations.md#遠端存取)）。跨來源的瀏覽器請求會被拒絕，console 的回應帶有嚴格的 `Content-Security-Policy`（只允許同源 script；CodeMirror 與 React Flow 需要，所以允許 inline style）。

**執行權限。** LCM 以非特權使用者執行。它執行的一切（服務的 `build`、`install`、`backup` 與 `jobs` 指令、command runtime、command 健康檢查）都透過 `execx` 以該使用者執行，環境變數只有一份很短的允許清單（`PATH`、`HOME`、`XDG_RUNTIME_DIR` 等少數幾個），所以 LCM 自己的變數不會傳給子程序。因此，任何能寫入服務 Resource 文件的人（admin session 或 token，或 config-sync 的儲存庫），都能讓 LCM 以該使用者的身分執行指令：請把這些文件的寫入權限視同 LCM 使用者的 shell 存取權。這包含該使用者持有的每一條 sudo 規則（`self-install`、systemctl 規則，以及已安裝時的機器電源與資安主機 helper）：文件中的指令可以直接呼叫 helper，繞過 API 路徑會記錄的維護確認與稽核紀錄。

**Managed 服務。** `managed` 服務的 build、install、run、backup 與 restore 從不以 `lcm` 使用者執行：LCM 把固定格式的請求送給受限的 [deploy helper](operations.md#deploy-helper)，由它以 root 身分，只對該服務的 `host.json` 授權允許的項目動作（連接埠、runtime、輸入、群組、unit、`backup.tools`）；文件只能在已授權的範圍內選擇。Build 與資料操作以服務自己的帳號在沙箱中執行，LCM 自己的資料庫則由伺服器以無特權的方式備份（[備份](operations.md#managed-服務備份)）。

**Ingress。** nginx 站台只由 root 寫入：`lcm host apply` 或 deploy helper 的 `ingress.apply` 會依 `host.json`（網域、前綴、連接埠、靜態目錄）與各服務的 route 選項整份轉譯；route 選項只會選用固定的範本，從不帶有 nginx 語法。站台會以 `nginx -t` 測試、reload、探測，任何一步失敗就還原；第一次套用會停用一個指名的手工站台，而且只有管理員的 `host apply` 會這麼做（[ingress](operations.md#ingress)）。

系統層級的 systemd unit 透過設定的前綴控制，預設是 `sudo -n`（`LCM_SYSTEMCTL_PRIVILEGE`）。一條 sudoers 規則把它限制在 LCM 可以動的 unit 的 start、stop 與 restart；查詢狀態不需要權限。使用者層級的 unit（`scope: user`）使用 `systemctl --user`，什麼都不需要。`/etc/sudoers.d/lcm` 範例：

```
Cmnd_Alias LCM_UNITS = \
    /usr/bin/systemctl start myapp.service, /usr/bin/systemctl stop myapp.service, /usr/bin/systemctl restart myapp.service, \
    /usr/bin/systemctl start worker.service, /usr/bin/systemctl stop worker.service, /usr/bin/systemctl restart worker.service
lcm ALL=(root) NOPASSWD: LCM_UNITS
```

標準安裝會為 [self-deploy](operations.md#self-deploy) 授予帶一個固定參數的 `self-install`：它安裝在 LCM 自己的 checkout 中建置的二進位檔，並從另一個獨立的 systemd unit 重新啟動並驗證 LCM，且僅限 storage schema 相同的情況（[升級](operations.md#升級)）。

機器電源預設停用，並需要[另外授權的 helper](operations.md#本機-machine-電源-helper)：一個不帶參數的固定包裝程式，執行固定版本的 helper，並有自己的永久收據帳本。只有帶著原因與機器名稱確認的管理員直接請求才能使用，沒有任何 policy 節點，而收據只證明交接，不證明完成（[機器](machines.md#維護與電源請求)、[helper 契約](../../internal/machine/power/README.md)）。

規則存在於主機上，所以文件無法放寬它：允許清單、權限前綴與可到達的 unit 都是主機設定，絕不從文件讀取。

**連線。** 經由網路連到的資源（路由器）使用主機的 `LCM_CONNECTIONS_FILE` 所定義的連線，只有主機管理員能改它：這個檔案與它上面的每一層目錄都必須屬於 root，且群組與其他人不可寫入；它不是文件，不從 Git 同步，也不能透過 API 寫入。文件只能指名一個連線；由連線決定哪些資源可以使用它（`allowResources`）以及允許哪些寫入（`allowActions`）；兩者都是允許清單，所以空清單代表什麼都不允許。密碼是在啟動時解析的 secret 名稱，絕不記入日誌、稽核或回傳；`GET /connections` 不回傳位址或使用者名稱。路由器客戶端只呼叫固定的端點允許清單，其中排除會回傳密碼的端點（[路由器](resources.md#路由器)）。與機器電源一樣，路由器重新開機只接受管理員的直接請求。不要在 LCM 自己的 unit 上設定 `NoNewPrivileges=yes`；那會讓 `sudo` 失效。

**驗證與 token scope。** admin 帳號只能從 CLI 建立（`lcm admin set-password`，密碼以 argon2id 雜湊）。瀏覽器使用 session cookie；腳本使用 bearer token。Token 有 scope：`admin` 可以存取除 token 管理之外的整個 API，`ingest` 只能存取警報、heartbeat 與 webhook 端點，以及 `GET /auth/me`。建立與撤銷 token 需要 session，所以外洩的 token 永遠無法再產生更多 token。設有 `hmacSecret` 的 webhook 監聽器，以及 GitHub 端點（搭配 `LCM_GITHUB_WEBHOOK_SECRET`），接受有效的 HMAC 簽章來取代 token。登入失敗依客戶端位址限速；`X-Forwarded-For` 只有在來自 `LCM_TRUSTED_PROXIES` 所列的 proxy 時才採計（[遠端存取](operations.md#遠端存取)）。

**Secret。** Secret 是檔案，一個 secret 一個檔案，放在 `LCM_SECRETS_DIR`（權限為 0600 的一般檔案；較寬鬆的權限、symlink 或其他檔案類型都會被拒絕），並以環境變數 `LCM_SECRET_<NAME>` 作為後備。文件與 policy 以名稱引用 secret（`urlSecret`、`tokenSecret` 等）；值在節點執行時才讀取，並且不會出現在日誌、稽核細節、run 追蹤與 API 回應中。

**稽核。** 每個改變狀態的動作都會寫一筆稽核紀錄，並附上行為者（使用者、token、系統或 policy run）。直接開啟資料庫的 CLI 指令記為 `system` / `cli`。

**設定的擁有權。** 從 git config source 套用的文件屬於該 source。在網頁 console 的編輯會立即生效，並把該資源標記為 drifted；新的 commit 絕不會覆蓋已 drift 的資源，也絕不會刪除任何東西（衝突與孤兒會被回報）。Git 只透過 `execx` 以固定的環境，在資料目錄下 LCM 自己的 clone 中執行。

## 關鍵決策

**資安通知分級。** 每個 incident 在儲存時，依來源與 fingerprint 分類為 `immediate`、`sustained` 或 `record`。預設的 `important` 預設組合會立即通知 `immediate` 的 incident，`sustained` 的只在寬限期之後通知，`record` 的則永不通知（[通知分級](security.md#通知分級)）。只看嚴重度，會讓每一次例行的收集器延遲都發出通知。被否決的替代方案是依規則個別覆寫嚴重度，那會把調校的工作丟給營運者。分級會跟 incident 一起儲存，所以分類規則一改，也必須重新分類已儲存的 incident（`classifyStored`）。

**翻譯文字：字典與訊息碼。** console 把所有 UI 文字放在兩份有型別的字典（英文與繁體中文）中，兩者必須逐 key 對應。伺服器從不送出在地化文字：它送出的是 `message.Message`（穩定的代號、參數，以及給 CLI、日誌與未知代號用的英文文字），而且已發布的代號絕不改變意義。`dictionaries.test.ts` 與 `server-codes.test.ts` 負責檢查完整性。被否決的替代方案是依 `Accept-Language` 在伺服器端翻譯，那會把 UI 用語放進 Go 程式碼。
