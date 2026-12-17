[English](../architecture.md) | 繁體中文

# 架構

LCM 是一個 Go 程序（`lcm serve`）加上一個 SQLite 資料庫。HTTP API、網頁主控台、policy 引擎、資源 registry、服務 catalog、健康 monitor、機器與路由器 manager、資安模組，以及 trigger watcher，全都在這個程序內執行。

本頁寫給維護者：元件如何組合、store 與引擎的規則、安全模型，以及事後代價高昂的決策。資源行為見 [resources.md](resources.md)、[services.md](services.md)、[machines.md](machines.md) 與 [routers.md](routers.md)；如何執行 LCM 見 [operations.md](operations.md)。

## 元件與資料流

```mermaid
flowchart LR
    UI[Web console / CLI / scripts] -->|REST, SSE| API[internal/api]
    Ext[Alertmanager, GitHub, heartbeats] -->|webhooks| API
    Col[security collector] -->|ingest| API
    Agt[agent on a remote machine] -->|reports, relayed collector input| API
    API --> Res[resource store]
    API --> Cat[catalog + Manager]
    API --> Eng[engine]
    API --> CS[docapply]
    API --> Mach[machine manager]
    API --> Rtr[router manager]
    API --> Sec[security]
    CS --> Res
    CS --> Eng
    Res -->|type hooks| Cat & Mach & Rtr
    Res -.->|change subscriptions| Hub & Mach & Rtr & Mon
    Mach & Rtr -->|native health| Mon
    Mon[monitor] -->|check, health, alert signals| Bus((signal bus))
    Cat -->|lifecycle signals| Bus
    Bus --> Trg[trigger manager]
    Git2[(git remotes)] -->|poll| Trg
    Trg -->|start runs| Eng
    Eng -->|lifecycle.* nodes| Cat
    Eng -->|notify, http, ci.status| Out[Discord, ntfy, webhooks, GitHub]
    Cat -->|execx| Host[systemd, docker, shell commands]
    Cat -->|fixed requests| DH[deploy helper, root]
    Sec -->|typed requests| SH[security host helper, root]
    Sec -->|durable outbox| Chan[Konata relay, webhook]
    Mon -->|probes| Svc[checks]
    Mach -->|native snapshots, bounded journal reads| OS[local Linux]
    Mach -->|explicit admin power handoff| Helper[restricted root helper + receipts]
    Conn[connections file] --> Rtr
    Rtr -->|allowlisted HTTP API| Router[Xiaomi router]
    Res & Mach & Rtr -->|resource changes, observations| Hub
    Bus --> Hub[event hub] -->|SSE| UI
    Res & Cat & Eng & Mon & CS & Mach & Rtr & Sec --> DB[(SQLite)]
```

典型的迴圈：健康檢查失敗，`monitor` 發出 `health.changed` signal，`trigger.signal` 啟動一個已部署 policy 的 run，其 `lifecycle.restart` 節點向 `Manager` 要求該動作，manager 取得資源鎖、推進生命週期狀態、透過 `execx` 執行 runtime 指令，並寫入時間軸與稽核條目。每一步都能在事件串流中看到。

### 元件

下列套件名稱都是 `internal/` 的目錄。所有程式碼都在那裡，只有 `cmd/`、`examples/examples.go` 與 `deploy/deploy.go` 例外；沒有公開的 Go API。

**程序與儲存**

| 元件 | 職責 |
|---|---|
| `app` | 依相依順序建構所有元件、註冊資源型別、載入連線、復原機器與路由器的操作與閘門，執行觀測、trigger、monitor 同步、retention 與 reconciliation，並以相反順序關閉。這是唯一連接元件的地方。 |
| `config` | 環境變數與旗標設定、驗證、slog 設定。 |
| `store` | SQLite，一條寫入連線加一個讀取連線池。`migrations/` 中編號的遷移在啟動時套用，較新的 schema 會被拒絕。`storetest` 為測試開啟暫存目錄中的資料庫。 |
| `selfbackup` | LCM 自己的資料庫與 secret 檔案的備份，由伺服器本身以非特權寫入資料目錄，或營運者指定的目錄，在 `lcm.backup` 節點執行時進行；也包含它們的離線還原（[operations.md](operations.md#備份與還原)）。 |
| `retention` | 跨元件的 retention，以有上限的 SQL 批次執行：文件版本與其引用、已結束的操作、遠端機器的例行稽核條目、登入失敗的稽核條目。 |
| `clock` | 可注入的時鐘（`Real`、`Fake`）與由時鐘驅動的 context 逾時；有到期或時間窗的程式碼都使用它，所以測試絕不 sleep。 |
| `buildinfo` | 版本中繼資料。 |

**身分、secret 與稽核**

| 元件 | 職責 |
|---|---|
| `auth` | 密碼雜湊、session、API token，以及 `Actor` 與它的 context 輔助函式。 |
| `audit` | 稽核日誌的寫入與讀取。 |
| `secret` | 從檔案與環境變數解析 secret；值絕不記錄到日誌。 |
| `message` | `Message`（代號、參數、英文文字），用於由用戶端翻譯的伺服器文字。 |
| `enroll` | 遠端機器：一次性加入代號、每台機器各自的 agent 憑證（只存雜湊、可撤銷）、加入指令，以及指令中 LCM 位址的規則。 |

**資源與型別**

| 元件 | 職責 |
|---|---|
| `model` | `lcm/v2` 的 Resource、Policy 與 Module 文件：嚴格解碼、正規化、結構驗證、資源型別 registry。 |
| `resource` | 所有型別共用的資源 registry：不可變 ID、有版本的文件、階段、封存、關係、影響範圍與 guard，以及各型別套件實作的型別介面（`Type`、`TypeHooks`）。也包含每個資源有上限的觀測 retention。 |
| `resource/operation` | 機器與路由器共用的持久化操作機制：在 idempotency key 下建立、以 compare-and-swap 儲存（在同一個 transaction 中寫入變更事件與稽核條目，並略過未變的列），以及結案被放棄的操作與 resolve 檢查。每個型別保有自己的送出與證據。 |
| `catalog` | 服務型別：生命週期狀態機、部署、時間軸、群組動作。`Manager` 在持久化鎖下執行動作，並讓狀態與 runtime 一致（[services.md](services.md#生命週期狀態與動作)）。 |
| `runtime` | 控制程序的 adapter（systemd、docker、compose、command、external，以及透過 deploy helper 的 managed），以及 `CapabilitiesOf`，即某個設定所支援的動作。 |
| `machine` | 機器型別：身分、snapshot 與分鐘點、健康轉換、journal checkpoint、維護，以及持久化的電源操作。也處理遠端機器的報告。`observe` 有受限的唯讀 probe；`local` 是觀測所在機器的 observer，由伺服器與 agent 共用；`power` 有受限的特權協定與獨立的收據儲存。 |
| `router` | 路由器型別：每台路由器的觀測迴圈、原生健康，以及持久化的重新啟動操作。`xiaomi` 是路由器 web API 的 allowlist 用戶端；`xiaomitest` 是它的模擬器（[routers.md](routers.md)）。 |
| `onboard` | 規劃如何新增資源：把簡短的草稿轉成 Resource 文件，列出文件要求的管理項目，與主機已授予的內容比對，並產生一行能補足差異的 root 指令。它只讀取與產生文字（[resources.md](resources.md#加入資源)）。 |
| `connection` | 載入並驗證主機連線檔案；文件可以指名連線，但不能擴大它們。 |
| `maintenance` | 橫跨資源、服務與文件寫入的本機寫入閘門，會跨機器維護而持久保存，並由所有元件共用。 |
| `lock` | 有到期時間的持久化具名鎖。 |

**自動化**

| 元件 | 職責 |
|---|---|
| `engine` | 把 policy 編譯成 plan 並執行；每個節點都做 checkpoint，讓 run 能撐過重新啟動。`enginetest` 是測試用 harness。 |
| `expr` | 建立在 expr-lang 之上的表達式與 `{{ }}` 範本編譯器，含靜態引用擷取。 |
| `node` | 節點 SDK：`Spec[P]`（包含 `ResourceProp`，也就是指名節點所作用資源的 prop）、registry、props schema 反射與驗證，以及 `RunContext`。 |
| `nodes/core`, `flow`, `guard`, `lcm`, `lifecycle`, `network`, `notify`, `stateful` | 節點型別：內建的流程、資料與 module 節點；等待與輪詢；時間窗；建立在自身備份上的 `lcm.backup`；建立在 catalog manager 上的 `lifecycle.*`；HTTP 與 CI 請求；通知；狀態與鎖節點。`nodes/internal` 放它們共用的 HTTP 與輪詢輔助程式。 |
| `trigger` | `trigger.*` 節點，以及執行 signal、git、cron 與 webhook watcher 的 manager。 |
| `state` | 每個 policy 的 key-value 狀態，以及 `state` 表達式變數。 |
| `modules` | 有版本的 module store，也是引擎的 module resolver。 |
| `templates` | 內建 policy 範本：描述與建立在 `examples/templates/*.yaml` 上的渲染器。 |
| `docapply` | 從檔案套用 Resource、Policy 與 Module 文件並匯出（`lcm apply`、`lcm export`）。 |

**觀測與事件**

| 元件 | 職責 |
|---|---|
| `monitor` | 健康檢查、歷史、rollup、結合檢查與機器及路由器原生健康的健康彙總，以及 alert 匯入。`alert` 解析 Alertmanager 與 generic 的 payload。 |
| `signal` | 行程內 signal 匯流排（check、health、lifecycle、alert、`resource.config.*`）；signal 帶有 `resource` 與 `resourceType`；設計上允許遺失。 |
| `events` | SSE 背後的事件 hub：有上限、可篩選的訂閱，來源為匯流排、引擎與 catalog 的 hook、資源變更，以及機器與路由器的觀測。 |
| `execx` | 有限生命週期與最精簡環境變數的指令執行，附測試用的 `Fake`；也是執行 git 的唯一途徑。 |

**主機、特權與資安**

| 元件 | 職責 |
|---|---|
| `hostsetup` | `lcm host`：主機設定（`/etc/lcm/host.json`）、任何變更前的驗證、建立在 `FS` 與 `Runner` 上的收斂步驟（測試中用記憶體內的 fake）、選用元件，以及已安裝與內嵌版本的狀態比較。 |
| `deployhelper` | 受限的 root deploy helper（`lcm deploy-helper`：build、install、activate、unit 控制、ledger）、它的 sudo 用戶端與 fake。協定在 `protocol.go`。 |
| `ingress` | 路由呈現選項，以及 LCM 的 nginx 站台的確定性渲染器；只用標準函式庫，由 model、主機設定與 deploy helper 共用。 |
| `upgrademarker` | `<data dir>/host-upgrade.json` 的格式，這是 `lcm host upgrade` 留下、伺服器在啟動時讀取以把升級記錄為一次部署的無相依檔案。 |
| `security` | 有上限的資安 incident 與流量、操作者處理、通知設定，持久化的通知 outbox，以及它的管道（`security/channels`）。 |
| `securityhost` | 資安元件受限 helper 的型別化預覽、套用與查詢用戶端，以及持久化的 intent。 |
| `agent` | 遠端機器的 agent（`lcm agent run`）：以 `machine/local` 觀測，暫存並以退避重試推送報告，並用機器的憑證轉送資安 collector 的輸入，collector 經由 systemd 建立、只有 root 與 collector 能使用的 Unix socket 送來。由 `hostsetup` 安裝（`lcm host join`）。 |

**介面與交付**

| 元件 | 職責 |
|---|---|
| `api` | HTTP handler（每個資源一個檔案）、middleware 鏈、錯誤封包與 `openapi.yaml`。Handler 負責解析、呼叫元件並對應錯誤（[api.md](api.md)）。 |
| `client` | `lcm` 用戶端指令背後的 API HTTP 用戶端；只把 token 送給設定的伺服器。 |
| `webui` | 內嵌 `dist/`（建置好的主控台），並以 SPA fallback、快取與 CSP 提供它。 |
| `docscheck` | Markdown 文件的測試：連結與錨點、翻譯、語言與段落長度。 |

`internal/` 之外：`cmd/lcm`（進入點與子指令，[cli.md](cli.md)）、`web/`（React 主控台）、`deploy/`（為 `lcm host apply` 內嵌的主機安裝檔案）與 `examples/`（範例與範本文件）。

### Retention 的歸屬

每個元件修剪自己擁有的資料表（引擎 run、catalog 時間軸與部署、monitor 結果、資安 incident、資源 store 的 snapshot、點與事件），由 `internal/app` 中每隔 `LCM_PRUNE_INTERVAL` 執行的 job 觸發。引用橫跨元件的規則由 `internal/retention` 以純 SQL 負責。

每次修剪都以有上限的批次刪除，每批一個寫入 transaction，所以單一寫入連線不會被長時間占用。仍在使用或尚未解決的內容絕不刪除。上限見 [operations.md](operations.md#設定)。

### 主控台建置

主控台是 `web/` 中的 Vite 專案。它的輸出放在 `internal/webui/dist`，由執行檔內嵌；`make web` 建置它，已安裝 Node 時 `make build` 也會建置。沒有 Node 時，`make build` 與 `go build` 仍可運作，主控台會回應一個說明如何建置的頁面：已 commit 的 `internal/webui/dist/.gitkeep` 讓內嵌保持有效。

要開發主控台，先啟動 `bin/lcm serve`，再執行 `cd web && npm ci && npm run dev`（`http://127.0.0.1:5173`，代理 `/api`；伺服器在其他位址時設定 `LCM_DEV_API`）。已安裝 Node 時，`make check` 包含主控台檢查（`make web-check`）。修改 `internal/api/openapi.yaml` 後，在 `web/` 執行 `npm run gen:api`，並 commit `web/src/api/schema.d.ts`。

## 資源 store

所有資源型別共用一個 registry 與一條寫入路徑。型別專屬的工作在 store 寫入 transaction 內，於該型別的 hook 中執行，所以不會有可能覆寫第一份的第二份資源副本。`internal/app` 在建構之後連接 store 的其他協作者。

### 變更訂閱

- **變更訂閱**（`Store.Subscribe`）。commit 之後，每個訂閱者在自己的 goroutine 上依 commit 順序收到變更，絕不合併或丟棄。落後於有上限佇列的訂閱者會讓寫入者等待。訂閱者可以讀取 store，但不能寫入，`Close` 會排空佇列。
- **訂閱者。** 事件 hub（其後是機器型別分階段的控制事件）、路由器迴圈與 monitor 同步都會訂閱。
- **必須在呼叫返回前就可見的變更，** 例如階段變更時忘記 monitor 狀態，由該型別的 `ChangePhase` 完成，而不是由訂閱者。

### 觀測與單一控制器

- monitor 把檢查與機器和路由器回報的原生健康結合。
- 觀測、健康 baseline、journal 事件與 cursor 一起 commit，之後才盡力而為地以 `observation` 事件（以不可變 ID 為鍵）發佈到 SSE。
- 資料目錄的檔案鎖只允許一個 `serve` 程序。
- 啟動時先復原機器與路由器的操作與維護閘門，之後才啟用寫入與自動化。
- 共用閘門與持久化的維護列保護本機寫入。這是單一控制器的設計，不是分散式 lease 或 HA 協定。
- 機器契約 [machines.md](machines.md) 負責身分、新鮮度、retention 與完成語意。

## 引擎語意

規則（編譯檢查、dead-path elimination、join 模式、重試、暫停與繼續、復原、並行模式）寫在 [`internal/engine/doc.go`](../../internal/engine/doc.go)，它是權威來源。簡述如下：

- Policy 是由一個 trigger 節點啟動的節點圖。Props 是建立在 `trigger`、`nodes`、`params`、`run`、`state` 與 `resource` 之上的表達式。
- 節點選擇一個輸出埠。其他埠的邊是 dead，dead 路徑不執行就解決。節點等待所有存活的入邊（`joinMode: all`）或第一個（`any`）。
- 等待（`wait.until`、`flow.wait`、CI 輪詢）把節點停放在計時器上，不占用 worker。停放的 run 能撐過重新啟動。
- 寫入節點在動作前先記錄一筆執行中的列，並帶有 idempotency key，所以因當機而中斷的節點不會動作兩次。被中斷的 run 依 `onInterrupt` 繼續或中止。
- 每個 policy 的並行是 `queue`、`drop`、`replace` 或 `parallel`。

`resource` 變數把每個已納管與已退役的資源名稱對應到 `{ name, type, adapter, phase, state, health, checks.<name>.{status, message, critical, sinceMs, lastResultMs} }`，所以 policy 可以等待健康，而不需要自己探測資源（[policies.md](policies.md#policy-中的資源)）。

- 暫停的檢查（營運者停止的服務實例的檢查）不包含在內。
- 範本會比較 `lastResultMs` 與部署結束的時間，所以過期的「healthy」絕不會被誤認為已復原。

## 安全模型

LCM 會重新啟動服務並執行指令，所以它是高權限系統。設計的目標是讓這份權力保持狹窄且可見。

### 程序與監聽器

- LCM 預設監聽 `127.0.0.1`，否則會警告。它說的是純 HTTP；遠端存取經由 TLS proxy（[install.md](install.md#遠端存取)）。
- 跨來源的瀏覽器請求會被拒絕。主控台的回應帶有嚴格的 `Content-Security-Policy`：只允許同源指令碼，並為 CodeMirror 與 React Flow 允許行內樣式。
- 不要在 LCM 自己的 unit 上設定 `NoNewPrivileges=yes`；那會讓 `sudo` 失效。

### 執行權限

LCM 以非特權使用者執行。它執行的任何東西（服務的 `build`、`install`、`backup` 與 `jobs` 指令、command runtime、command 健康檢查）都以該使用者經由 `execx` 執行，並使用簡短的環境變數 allowlist：`PATH`、`HOME`、`USER`、`LOGNAME`、`LANG`、`LC_ALL`、`TZ`、`TMPDIR`、`XDG_RUNTIME_DIR`、`DBUS_SESSION_BUS_ADDRESS`、`DOCKER_HOST` 與 `DOCKER_CONFIG`。LCM 自己的變數絕不會傳到子程序。

能寫入服務 Resource 文件的人（admin session 或 token）可以讓 LCM 以該使用者執行指令。請把這些文件的寫入權限視同 LCM 使用者的 shell 存取權。

這包含該使用者持有的每一條 sudo 規則：`self-install`、systemctl 規則，以及已安裝時的機器電源與資安 host helper。文件中的指令可以直接呼叫 helper，而不經過 API 路徑所記錄的維護確認與稽核條目。

### Managed 服務

`managed` 服務的 build、install、run、backup 與 restore 絕不以 `lcm` 使用者執行。LCM 把固定的請求送給受限的 [deploy helper](host-components.md#deploy-helper)，它只在服務的 `host.json` 授權所允許的範圍內以 root 動作：連接埠、runtime、輸入、群組、unit 與 `backup.tools`。文件只能在已授權的項目中選擇。

Build 與資料操作以服務自己的帳號在沙箱中執行。LCM 自己的資料庫由伺服器以非特權備份（[備份與還原](operations.md#備份與還原)）。

### Ingress

nginx 站台只由 root 寫入：`lcm host apply` 或 deploy helper 的 `ingress.apply` 依 `host.json`（網域、前綴、連接埠、靜態目錄）與服務的路由選項，把它整份渲染出來；路由選項只挑選固定的範本，絕不帶有 nginx 語法。

站台會以 `nginx -t` 測試、重新載入、探測，任何一步失敗就放回原狀。第一次套用時會停用一個指名的手工站台，而且只有管理員的 `host apply` 會這麼做（[host-components.md](host-components.md#ingress)）。

### systemd unit 與 sudo

系統範圍的 systemd unit 用設定的前綴控制，預設是 `sudo -n`（`LCM_SYSTEMCTL_PRIVILEGE`）。sudoers 規則把它限制在 LCM 可以動的 unit 的 start、stop 與 restart；狀態查詢不需要特權。使用者範圍的 unit（`scope: user`）使用 `systemctl --user`，不需要任何東西。`/etc/sudoers.d/lcm` 範例：

```
Cmnd_Alias LCM_UNITS = \
    /usr/bin/systemctl start myapp.service, /usr/bin/systemctl stop myapp.service, /usr/bin/systemctl restart myapp.service, \
    /usr/bin/systemctl start worker.service, /usr/bin/systemctl stop worker.service, /usr/bin/systemctl restart worker.service
lcm ALL=(root) NOPASSWD: LCM_UNITS
```

- 標準安裝為 [self-deploy](install.md#self-deploy) 授予帶一個固定參數的 `self-install`。它安裝在 LCM 自己的 checkout 中建置的執行檔，並從獨立的 systemd unit 重新啟動並驗證 LCM，且只適用於 storage schema 相同的情況（[升級](operations.md#升級)）。
- 機器電源預設停用，並需要[另外授權的 helper](host-components.md#machine-power-helper)：一個固定、不帶參數的 wrapper，執行被 pin 住的 helper，並有自己的永久收據 ledger。
- 只有經過原因與機器名稱確認的管理員直接請求，才能使用機器電源。沒有任何 policy 節點可用，收據證明的是交接，而不是完成（[machines.md](machines.md#維護與電源請求)）。
- 因為 sudo 規則存在於主機上，文件無法擴大它們。Allowlist、特權前綴與可觸及的 unit 都是主機設定，絕不從文件讀取。

### 連線

經網路連到的資源（路由器）使用主機 `LCM_CONNECTIONS_FILE` 中的連線，只有主機管理員能修改它（[resources.md](resources.md#連線)）。

- 該檔案與它上方的每一層目錄都必須由 root 擁有，且群組與其他人不可寫。它不是文件，也不能透過 API 寫入。
- 文件只能指名連線。由連線決定哪些資源可以使用它（`allowResources`），以及允許哪些寫入（`allowActions`）。兩者都是 allowlist，所以空清單表示全部不允許。
- 連線密碼是在啟動時解析的 secret 名稱，絕不記錄、稽核或回傳。`GET /connections` 不回傳位址或使用者名稱。
- 路由器用戶端只呼叫固定的端點 allowlist，其中排除會回傳密碼的端點（[routers.md](routers.md#endpoint-與限制)）。
- 路由器重新啟動與機器電源一樣，只接受管理員的直接請求。

### 遠端機器 agent

[遠端機器](machines.md#遠端機器)主動推送給 LCM；LCM 從不連進這些機器，agent 也不接受指令。

- 加入指令帶有 agent 執行檔的 SHA-256，下載的檔案在執行前就會被核對。LCM 只把執行檔提供給 `LCM_AGENT_NETWORKS`（tailnet），且從不經由公開的 ingress 站台提供。
- 使用 [agent channel](operations.md#agent-channel) 時，第二個 TLS 監聽只提供 agent 路由，憑證來自 LCM 自己的 CA，加入指令以公開金鑰雜湊釘選它。那裡的用戶端位址是直接連線的對端，轉送標頭一律不信任，`LCM_AGENT_NETWORKS` 只在明確設定時才過濾。CA 金鑰放在資料目錄（0600），屬於自動備份的一部分；驗證每份報告的是機器的憑證，而不是用戶端憑證。
- 加入代號是隨機值（256 位元），只存雜湊，效期一小時且只能用一次。換到的憑證同樣只存雜湊。錯誤的代號依用戶端位址限流。
- 機器憑證只在 `/agent/*` 路由有效，API token 與 session 在這些路由一律無效，所以機器無法讀取或變更其他任何東西。每份報告與資安事件所屬的機器都取自憑證，不取自內容。
- 在機器上，憑證只有 root 能讀；systemd 把它交給以無 capability 動態使用者執行的 agent。機器授予的項目（`monitor`、`security`）由 root 加入指令寫進 root 擁有的檔案，LCM 與文件都無法擴大。
- 撤銷（或解除納管機器）後，LCM 立即拒絕該憑證。重新加入會清除機器的身分綁定。

### 驗證與 token 範圍

- Admin 帳號只能從 CLI 建立（`lcm admin set-password`）；密碼以 argon2id 雜湊。登入的使用者在 console 變更密碼：需要目前的密碼，會結束其他所有工作階段，並讓這個工作階段換用新的 cookie 繼續。Token 不能變更密碼，也不能結束工作階段，而錯誤的目前密碼會和登入失敗一樣被限流。
- 瀏覽器使用 session cookie；指令碼使用 bearer token（[api.md](api.md#驗證)）。
- Token 有範圍。`admin` 可存取整個 API，但 token 管理除外。`ingest` 只能存取 alert、heartbeat 與 webhook 端點，以及 `GET /auth/me`。
- 建立與撤銷 token 需要 session，所以外洩的 token 絕不能再產生更多 token。
- 設有 `hmacSecret` 的 webhook 監聽器，以及 GitHub 端點（設有 `LCM_GITHUB_WEBHOOK_SECRET`），接受有效的 HMAC 簽章以取代 token。
- 登入失敗會依用戶端位址限流。`X-Forwarded-For` 只有來自 `LCM_TRUSTED_PROXIES` 所列的 proxy 時才算數（[install.md](install.md#遠端存取)）。

### Secret 與稽核

- Secret 是檔案，每個 secret 一個，放在 `LCM_SECRETS_DIR`：模式 0600 的一般檔案；較寬鬆的模式、symlink 或其他檔案型別都會被拒絕。環境變數 `LCM_SECRET_<NAME>` 是備援。
- 主控台與 API 可以建立、更換與刪除 secret，但不會回傳值；被伺服器設定指名的 secret 只能在主機上變更（[operations.md](operations.md#管理-secret)）。
- 文件與 policy 以名稱引用 secret（`urlSecret`、`tokenSecret` 等）。值在節點執行時讀取，並且不出現在日誌、稽核細節、run trace 與 API 回應中。
- 每個改變狀態的動作都會寫入帶有 actor 的稽核條目：使用者、token、系統或 policy run。直接開啟資料庫的 CLI 指令記錄為 `system` 與 `cli`（[cli.md](cli.md#本機指令)）。

## 套件契約

有些介面的規格就放在它們的程式碼旁邊。這些檔案是各自子系統的權威來源：

| 契約 | 涵蓋 |
|---|---|
| [`internal/engine/doc.go`](../../internal/engine/doc.go) | Policy 編譯與 run 語意。 |
| [`internal/deployhelper/protocol.go`](../../internal/deployhelper/protocol.go) | deploy helper 協定：操作、欄位、回覆、錯誤代號、ledger。 |
| [`internal/machine/power/README.md`](../../internal/machine/power/README.md) | 受限的電源 helper：coordinator API、協定、收據。 |
| [`internal/machine/observe/README.md`](../../internal/machine/observe/README.md) | 機器觀測契約：probe 上限、涵蓋範圍、journal 輪詢與 checkpoint。 |
| [`deploy/security/README.md`](../../deploy/security/README.md) | 資安元件的 helper：特權路徑、上限、受保護的收據與復原程序。 |

## 重要決策

事後代價高昂的選擇，或維護者在不知道原因時很可能會推翻的選擇。

**不做 Git 管理的設定。**
- 決策：執行期間，主控台與 API 是修改定義的唯一方式。`lcm apply` 與 `lcm export` 在檔案與 LCM 之間搬移文件，但 LCM 絕不為此 clone、監看或同步儲存庫，也不記錄文件的來源。
- 原因：第二個寫入者迫使每個文件檢視、主控台與動作規則都要處理擁有權、drift 與衝突狀態，而單一操作者的實例並不使用這項功能。
- 否決：把 Git 同步保留為選用，這樣沒有使用者卻仍保留那一整片介面。Git 仍是匯出定義的備份，用 `lcm apply` 還原。

**完整性基準只為 root 端紀錄能解釋的變更前進。**
- 決策：每日的 AIDE 檢查只有在每一項差異都是 LCM 的 root 程式記錄過的寫入、或套件資料庫記有的內容時，才自行接受新基準；其他差異都需要操作者在本機審查（[host-components.md](host-components.md#aide-baseline)）。伺服器與主控台都碰不到基準。
- 原因：每次部署與套件更新都發出同樣的警告，於是那一項沒有人能解釋的變更看起來也像例行公事。
- 否決：在每次部署結束時接受基準，這會連同上次審查以來的其他變更一起接受，而且憑的是啟動部署的那個不具特權的帳號。

**稽核層與完整性檢查共用證據，不共用結論。**
- 決策：auditd 事件與 AIDE 差異各自用同一份只有 root 能寫的寫入紀錄來解釋：稽核變更比對路徑與時間，完整性差異比對內容（[security.md](security.md#稽核變更的來源)）。乾淨的 AIDE 檢查不會替稽核變更結案。
- 理由：AIDE 一天只比對一次狀態，所以中間新增又移除的檔案只有 auditd 看得到；讓檢查替稽核事件結案，等於關掉唯一看得到它的那一層。
- 否決的方案：下一次完整性檢查通過時結束稽核變更。

**LCM 自己的狀態只能離線還原。**
- 決策：`lcm admin restore` 在伺服器停止時，於主機上取代資料庫與機密；沒有對應的 API 或 console 操作（[operations.md](operations.md#還原)）。
- 原因：執行中的伺服器無法取代它開著的資料庫，而且任何 session 都能啟動的還原，會讓被竊取的 session 回溯稽核日誌與憑證。
- 否決的替代方案：透過 API 還原再重新啟動。Console 改為顯示備份的狀態與要執行的指令。

**遠端機器釘選 LCM 自己的 CA。**
- 決策：設定 `LCM_AGENT_LISTEN` 時，agent channel 出示的憑證來自 LCM 在資料目錄建立的 CA，加入指令帶有該 CA 公開金鑰的 SHA-256（`--ca-cert-hash`，做法與 `kubeadm join` 相同）。之後每台機器用自己的 bearer 憑證在這個 channel 上驗證身分（[operations.md](operations.md#agent-channel)）。
- 原因：遠端機器不需要 Tailscale 或公開 CA 簽發的憑證就能加入，而且第一次連線就已經過驗證，所以代號與憑證不會送到冒充者手上。
- 否決：要求每台機器都使用 Tailscale 或公開憑證，以及目前先不做的用戶端憑證：它在已經能立即撤銷的憑證旁邊，又多了簽發與撤銷憑證的負擔。

**Policy 自己回報結果。**
- 決定：policy 能涵蓋的事件（部署、備份、檢查）只由該 policy 自己的通知步驟發出通知，失敗路徑以 `flow.fail` 結束，讓該次執行記為失敗。總覽列出最近一次執行失敗的每個已部署 policy（[policies.md](policies.md)）。LCM 自己的備份也是這樣的 policy。
- 原因：所有 policy 適用同一條規則。操作者從 policy 就能看到送出什麼、送到哪裡，而已處理（已通知、已回復）的失敗仍然顯示為失敗。
- 否決：policy 沒有發通知時由系統隱含補發，以及針對單一功能（例如備份）的專屬提醒；兩者都會重複或牴觸 policy 的內容。

**通知目的地來自主機。**
- 決策：投遞會把每個到期的通知至少一次送往所有已設定的管道（Konata、webhook）。目的地與憑證來自主機的環境變數與 secret，不來自主控台或文件（[security.md](security.md#通知管道)）。
- 原因：文件與主控台不帶權限，而目的地含有憑證，會讓任何能登入的人改送資安警示。
- 否決：可在主控台編輯的目的地。主控台仍然可以關閉通知或縮小通知範圍，並會先向管道宣告（[security.md](security.md#通知設定)）。

**主控台的 secret 只寫不讀，主機設定指名的 secret 留在主機。**
- 決策：主控台與 API（只限工作階段，每次變更都再問帳號密碼）可以建立、更換與刪除 secret 檔案，但永遠不回傳值。任何被伺服器設定指名的 secret（例如資安管道）都拒絕寫入；清單由執行中的設定計算（[operations.md](operations.md#管理-secret)）。
- 原因：可讀回的 secret 儲存會讓主控台變成憑證保險庫，而可寫的管道 secret 會讓任何能登入的人改寫資安告警的去向，與目的地由主機擁有是同一個理由。
- 否決：顯示值供編輯，以及讓主控台管理所有 secret。

**遠端機器透過 agent 推送。**
- 決策：遠端 Linux 機器執行 `lcm agent`（同一個執行檔），由一行 root 指令安裝，再以自己可撤銷的憑證透過 HTTPS 把觀測與轉送的資安事件推送給 LCM（[machines.md](machines.md#遠端機器)）。
- 原因：LCM 本身權限很高，這樣它就無法在其他機器上執行任何東西，而且由各機器的管理者決定授予什麼。
- 否決：LCM 以固定 host key 與受限 helper 透過 SSH 連線，這會讓 LCM 持有一把能對每台機器取得 shell 的金鑰。

**伺服器文字是代號，不是翻譯。**
- 決策：伺服器從不送出本地化文字。它送出 `message.Message`（穩定的代號、參數，以及給 CLI、日誌與未知代號用的英文文字），由主控台用兩份字典翻譯，已發佈的代號絕不改變意義。
- 原因：UI 用語留在主控台，缺少翻譯會在建置時被發現。
- 否決：依 `Accept-Language` 在伺服器端翻譯，那會把 UI 用語放進 Go。
