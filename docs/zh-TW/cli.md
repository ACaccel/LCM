[English](../cli.md) | 繁體中文

# CLI

`lcm` 既是伺服器，也是它的命令列用戶端。本頁列出每個指令與旗標；用 `lcm <command> -h` 查看單一指令的旗標，用 `lcm help` 查看總覽。

伺服器設定是環境變數，列在 [operations.md](operations.md#設定)。文件格式見 [resources.md](resources.md#文件) 與 [policies.md](policies.md)。用戶端指令背後的 HTTP API 見 [api.md](api.md)。

## 連線與驗證

用戶端指令 `add`、`apply`、`export`、`validate`、`get`、`resource`、`policy` 與 `run` 透過 API 與執行中的伺服器溝通。其他指令都在本機檔案或資料目錄上運作（[本機指令](#本機指令)）。

旗標可以放在位置參數之前或之後，例如 `lcm run web-deploy --wait`。

| 設定 | 旗標 | 環境變數 | 預設 |
|---|---|---|---|
| 伺服器 URL | `--server` | `LCM_SERVER` | `http://127.0.0.1:7800` |
| Token 檔案 | `--token-file` | `LCM_TOKEN_FILE` | 檔案存在時為 `~/.config/lcm/token` |
| Token 值 | 無 | `LCM_TOKEN` | 無 |

Token 不能當作旗標值，因此不會出現在程序列表與 shell 歷史中。LCM 依下列順序尋找 token，先找到的來源優先：

1. `--token-file` 指定的檔案。
2. `LCM_TOKEN`。
3. `LCM_TOKEN_FILE` 指定的檔案。
4. `~/.config/lcm/token`，條件是 `HOME` 為絕對路徑且檔案存在。`lcm host apply` 會把營運者的 token 寫在這裡（[install.md](install.md#首次登入)）。

Token 檔案的第一個非空行是 token。它必須是一般檔案，且其他使用者不得存取：只要「其他人」有任何權限位元，就會被拒絕，並提示執行 `chmod 600`。

在主控台（*設定 > API 與整合*）或本機建立 token：

```sh
bin/lcm token create --name cli > token && chmod 600 token
```

伺服器錯誤以單行輸出。驗證失敗（422）時，每個問題會以 `path: message` 列在下方。

## 伺服器與管理指令

| 指令 | 用途 |
|---|---|
| `lcm serve [flags]` | 執行 HTTP 伺服器。[operations.md](operations.md#設定) 的每個設定都有意義相同的旗標（`--agent-listen` 啟動 [agent channel](operations.md#agent-channel)）；`lcm serve -h` 會列出。旗標優先於對應的環境變數。 |
| `lcm admin set-password [--username admin] [--data-dir dir]` | 建立 admin 使用者或變更其密碼。在終端機上會提示輸入兩次且不回顯（至少 8 個字元）；stdin 是管線時讀取一行。 |
| `lcm admin backups [--data-dir dir] [--secrets-dir dir] [--self-backup-dir dir]` | 列出備份目錄（`--self-backup-dir`、`LCM_SELF_BACKUP_DIR`，否則是 `<data dir>/backups`；明確給了 `--data-dir` 時會忽略環境中的值）中 LCM 自己的備份：ID、時間（UTC）、大小，以及 `verified`；檔案不再與 manifest 相符時則是 `DAMAGED` 與原因。它只讀取檔案。 |
| `lcm admin restore <backup-id\|path> [--data-dir dir] [--secrets-dir dir] [--self-backup-dir dir]` | 在 LCM 停止時，用備份的資料庫與機密取代現有的；以 root 或 `lcm` 帳號執行。伺服器執行中時會拒絕，會驗證 manifest，把目前的資料移到 `<data dir>/pre-restore-<時間>`，並印出如何復原（[operations.md](operations.md#還原)）。 |
| `lcm token create --name <name> [--scope admin\|ingest] [--data-dir dir]` | 建立 API token，並只在標準輸出印出一次。預設範圍是 `admin`；`ingest` token 只能呼叫 alert、heartbeat、webhook 與 security-event 端點（[api.md](api.md#驗證)）。 |
| `lcm token list [--data-dir dir]` | 列出 token：ID、名稱、範圍、建立時間、最後使用時間、狀態（`active` 或 `revoked`）。 |
| `lcm token revoke <id> [--data-dir dir]` | 撤銷 token。 |
| `lcm version` | 印出版本資訊（也可用 `lcm --version`）。 |
| `lcm storage-schema [--data-dir dir]` | 印出此執行檔支援的儲存 schema 版本。加上 `--data-dir` 時，印出該目錄資料庫目前的版本；這種用法只讀取，不會建立或遷移資料庫。[`lcm host upgrade`](#host-upgrade) 用它比較 build。 |

`lcm serve` 收到 SIGINT 或 SIGTERM 後停止。它最多等待 10 秒讓執行中的 policy 節點結束；被中斷的 run 會在下次啟動時繼續。

## 主機指令

`lcm host` 安裝並維護主機元件（[install.md](install.md)、[host-components.md](host-components.md)）。除 `host status` 外，全部都必須以 root 執行，且來自本儲存庫經過審查的 build。會改變機器的指令（`apply`、`upgrade`、`cert`、`ingress`、`join`）也會處理 `SIGHUP` 並忽略終端機關閉，所以 SSH 連線中斷不會讓變更停在一半。

帶 `--check` 的指令不會改變任何東西，只回報會變更的內容，並在仍有待處理事項時以狀態 3 結束（[結束狀態與輸出](#結束狀態與輸出)）。除 `host status`、`host security` 與 `host join` 外，每個指令都可用 `--config path` 指定主機設定檔（預設 `/etc/lcm/host.json`）。

### host init

寫入主機設定（[install.md](install.md#主機設定)）。它不會取代既有的檔案。

```sh
sudo bin/lcm host init --operator alice --deploy --backup-dir /var/backups/lcm
```

| 旗標 | 預設 | 意義 |
|---|---|---|
| `--operator <user>` | 執行 `sudo` 的使用者 | 擁有工具鏈並取得第一個 API token 的管理員帳號。未設定 `SUDO_USER` 時必填。 |
| `--repository <url>` | LCM 儲存庫 | LCM 自我部署所用的儲存庫（https，不含認證資訊）。 |
| `--go-root <dir>`, `--node-root <dir>` | `~OPERATOR/.local/go`, `~OPERATOR/.local/node` | 要複製的 Go 與 Node.js 工具鏈。 |
| `--ts-port <port>` | `9443` | `tailscale serve` 的 HTTPS 連接埠。 |
| `--no-tailscale` | 關閉 | 不寫入 `tailscale` 項目：LCM 維持在 `127.0.0.1:7800`，`host apply` 既不需要 Tailscale 也不安裝 proxy。不能和 `--ts-port` 一起用。 |
| `--machine-power` | 關閉 | 安裝機器電源 helper（[host-components.md](host-components.md#machine-power-helper)）。 |
| `--security-machine-id <id>` | 無 | 為具有此不可變 ID 的 Machine 安裝資安元件（[host-components.md](host-components.md#security-component)）。 |
| `--deploy` | 關閉 | 安裝 deploy helper，以及 `managed` 服務需要的 build 帳號（[host-components.md](host-components.md#deploy-helper)）。 |
| `--backup-dir <dir>` | 無 | 存放服務備份的目錄。需要 `--deploy`。 |
| `--backup-tool NAME=PATH` | 無 | 備份 worker 可執行的資料庫工具，例如 `pg_dump=/usr/bin/pg_dump`。可重複；需要 `--backup-dir`。 |
| `--runtime NAME=DIR` | 無 | managed 服務可使用的 runtime，例如 `node24=/home/alice/.local/node`。可重複。 |
| `--ingress-domain <domain>`, `--ingress-email <email>` | 無 | 啟用 ingress 元件（[host-components.md](host-components.md#ingress)）。兩者必須一起給。 |
| `--ingress-webroot <dir>` | `/var/www/lcm-acme` | ACME webroot。需要 `--ingress-domain`。 |
| `--config <path>` | `/etc/lcm/host.json` | 要寫入的檔案。 |

### host apply

```sh
sudo bin/lcm host apply [--check] [--config path] [--replace-binary] [--remove]
```

安裝 LCM 的主機元件，或讓它們與此執行檔內嵌的檔案一致（[install.md](install.md#重新執行與檢查)）。在全新資料庫上，若 stdin 是終端機，會詢問主控台的 admin 密碼；否則印出之後要執行的 `admin set-password` 指令。

| 旗標 | 意義 |
|---|---|
| `--check` | 回報會變更的內容；仍有待處理的變更或手動動作時以 3 結束。 |
| `--replace-binary` | 即使 `/usr/local/bin/lcm` 已安裝，仍用此執行檔取代它。 |
| `--remove` | 設定中的 `components.security` 為 `null` 時，移除資安元件。它的 baseline、報告與 journal 會保留。 |

### host upgrade

```sh
sudo bin/lcm host upgrade [--check] [--config path] [--allow-older]
```

跨儲存 schema 變更升級，流程包含備份組、關閉自動化的遷移檢查，以及自動回復（[operations.md](operations.md#升級)）。`--check` 不改變任何東西，會執行升級時以 3 結束。`--allow-older` 即使此 build 的 commit 比已安裝的執行檔舊，仍會安裝它。

### host allow

```sh
sudo bin/lcm host allow <service> --port N [--runtime R]... [--input NAME=PATH]... \
    [--route PREFIX [--static DIR | --publish] [--external]] \
    [--instance NAME[:PORT]]... [--instance-group NAME=GROUP]... \
    [--group G]... [--after UNIT]... [--wants UNIT]... [--check] [--config path]
```

在 `host.json` 的 deploy allowlist 中新增或更新服務，並建立它的帳號與目錄（[host-components.md](host-components.md#deploy-helper)）。條目是整筆取代，所以仍需要的旗標都要重新給一次。

| 旗標 | 意義 |
|---|---|
| `--port N` | 服務在 `127.0.0.1` 上監聽的連接埠（1024-65535）。搭配 `--external --static` 時可省略；只發佈靜態內容的服務搭配 `--publish` 時也可省略。與 `--instance` 互斥。 |
| `--runtime R` | 服務可使用的主機設定 runtime。可重複。 |
| `--input NAME=PATH` | 唯讀的 build 輸入。可重複。 |
| `--route PREFIX` | 在此路徑前綴透過 ingress 發佈服務（`/`，或以 `/` 結尾）。 |
| `--static DIR` | 路由所提供的、由 root 擁有的目錄。需要 `--route`。 |
| `--publish` | 路由提供服務的發佈目錄 `/opt/<service>/www`，deploy helper 會把靜態內容發佈到那裡（[services.md](services.md#靜態內容)）。需要 `--route`；不能與 `--external` 並用；是 managed 服務唯一可用的 `--static`。 |
| `--external` | LCM 不擁有服務的程序或帳號；只授予路由。需要 `--route`。 |
| `--instance NAME[:PORT]` | 服務以 `<service>@NAME.service` 執行的實例（[services.md](services.md#實例)）。可重複；取代 `--port`；不能與 `--external` 並用。 |
| `--instance-group NAME=GROUP` | 單一實例 unit 的附加群組。該實例必須同時用 `--instance` 指定。 |
| `--group G` | 服務每個 unit 的附加群組（專用的系統群組）。可重複。 |
| `--after UNIT`, `--wants UNIT` | 服務的 unit 要在其之後啟動，或要一併拉起的系統 unit，例如 `db.service`。可重複。 |
| `--check` | 回報會變更的內容；仍有待處理的變更時以 3 結束。 |

`--port`、`--instance`、`--publish`，或 `--external` 搭配 `--static`，必須擇一給定。

### host journal

```sh
sudo bin/lcm host journal [--remove] <unit> [--check] [--config path]
```

把一個 system 單元列入 `host.json` 的 `components.journal`，讓控制台可以把它的 journal 當作[服務輸出](services.md#服務輸出)讀取；`--remove` 會移除。它會驗證整份設定、以原子方式重寫檔案，已安裝的 deploy helper 比此 build 舊時會拒絕執行（[host-components.md](host-components.md#journal-grants)）。`--check` 不改變任何東西，仍有待處理的變更時以 3 結束。

### host status

`lcm host status` 比較已安裝的主機檔案與此 build（[operations.md](operations.md#元件狀態)）。任何使用者都能執行，且只讀取；渲染 ingress 站台需要 root。它也會在 `deploy` 元件下列出 `components.journal` 的 unit，也就是主控台可以顯示為服務輸出的 unit。

### host cert 與 host ingress

| 指令 | 用途 |
|---|---|
| `lcm host cert issue` | 以 root 執行：用 certbot 的 webroot 驗證器取得 ingress 網域的第一張憑證，然後提供 HTTPS（[host-components.md](host-components.md#ingress)）。 |
| `lcm host ingress revert [--check]` | 以 root 執行：移除 LCM 的 nginx 站台，並重新啟用被接手的手工站台。`--check` 不改變任何東西，仍有待處理的變更時以 3 結束。 |

### host security

`lcm host security revert (--check|--apply) [--transaction id]` 以 root 執行。它會復原資安安裝程式最後一筆記錄的 transaction（`--transaction` 可指定另一筆），包含它所移除的安裝周邊的 sudoers 規則與設定（[host-components.md](host-components.md#security-component)）。`--check` 與 `--apply` 必須恰好給一個。

### host join

`lcm host join --server URL [--ca-cert-hash sha256:<hash>] [--security]` 讓這台機器以[遠端機器](machines.md#遠端機器)的身分加入 LCM。它以 root 執行，執行檔來自加入指令下載並核對過的檔案；`lcm resource enroll` 會印出完整的指令。一次性代號從標準輸入讀取（在終端機上輸入時不顯示），絕不經由參數傳入。它會安裝並啟動 `lcm-agent` 服務，等待第一份報告（[host join 做了什麼](install.md#host-join-做了什麼)）。`--security` 會一併安裝資安元件，以及 agent 給 collector 用的 relay socket。

`--ca-cert-hash` 是 LCM 的 [agent channel](operations.md#agent-channel) CA 的釘選值，由 LCM 寫入指令：此時 `--server` 必須是 `https`，指令只信任公開金鑰雜湊相符的 CA，把它存到 `/etc/lcm-agent/ca.pem`，並在 `agent.json` 設定 `caFile`。

## lcm add

`lcm add [kind] [name] [flags]` 在一個流程中加入資源：建立文件、列出文件需要這台主機提供哪些管理項目，並印出補齊缺少授權的那一行 root 指令（[resources.md](resources.md#加入資源)）。

```sh
lcm add managed web --repo https://github.com/acme/web.git --build 'npm ci && npm run build' \
  --start server/main.mjs --artifact dist/ --runtime node24 --port 3200 --route /web/
lcm add existing site --adapter systemd --unit site.service --check-url http://127.0.0.1:8080/
lcm add external api --check-address 127.0.0.1:9000
lcm add machine workstation --watch-unit lcm.service --journal --with security
lcm add machine nas --remote --watch-unit smbd.service --with security
lcm add router gateway --connection home --address http://192.168.31.1 --with reboot
```

| 旗標 | 種類 | 意義 |
|---|---|---|
| `--repo`、`--branch`、`--build` | managed | 原始碼網址、分支（預設 `main`）與 deploy helper 執行的建置指令。 |
| `--artifact`、`--start`、`--publish-dir` | managed | 要安裝的發行目錄（預設 `.`）、啟動服務的檔案；只發布靜態內容的服務則是要發布的目錄。 |
| `--runtime`、`--backup-path` | managed | 主機設定中的 runtime 名稱；`/var/lib/<name>` 底下要備份的目錄（可重複）。 |
| `--adapter`、`--unit`、`--scope`、`--container` | existing | `systemd` 或 `docker`，以及要控制的對象。 |
| `--port`、`--check-url`、`--check-address`、`--route` | 服務 | 服務監聽的連接埠、要檢查的對象（預設檢查是 `http://127.0.0.1:<port>/`）與對外路徑。 |
| `--watch-unit`、`--journal` | machine | 要監看的 unit（可重複）與 journal 收集，需要有 unit。 |
| `--remote`、`--server-url` | machine | 透過 agent 回報的另一台 Linux 機器（[machines.md](machines.md#遠端機器)）。建立後，指令會建立加入代號並印出要在那台機器上執行的 root 指令；加上 `--wait` 會等待它的 agent。`--server-url` 指定指令中的 LCM 位址。 |
| `--connection`、`--address` | router | 主機連線的名稱（預設與資源同名），以及只用來產生連線檔案範例的位址。 |
| `--with ITEM` | machine、router | 要開放的可選項目：`security` 與 `power`（machine；遠端機器只接受 `security`）、`reboot`（router）。可重複。 |
| `--dry-run` | 全部 | 印出計畫後停止。計畫有問題時以 3 結束。 |
| `--yes` | 全部 | 不詢問直接建立。沒有終端機時必須使用。 |
| `--wait`、`--wait-timeout D` | 全部 | 建立後持續檢查，直到主機開放所有項目（預設逾時 `10m`）。 |

- 在終端機中，沒有給的種類、名稱與該種類的欄位會逐一詢問，並附預設值。沒有終端機時則是錯誤，所以只用旗標在腳本中一定能執行。
- 計畫會印出文件、每個項目與其狀態，以及 root 指令。回答 `y` 或給了 `--yes` 之前不會建立任何東西。之後資源經由 API 建立（與 `apply` 相同），並寫入稽核。
- 路由器密碼絕不是旗標或提示：計畫印出儲存它的指令，由管理者在那裡輸入。

## 文件指令

`-f` 接受檔案或目錄，可重複；`-` 讀取標準輸入。目錄會遞迴搜尋 `*.yaml` 與 `*.yml` 檔案，依名稱排序，並略過 `*.test.yaml` 與 `*.test.yml`。一個檔案可以包含多份以 `---` 分隔的文件。

| 指令 | 用途 |
|---|---|
| `lcm apply -f <file\|dir> [-f ...] [--dry-run]` | 套用 Resource、Policy 與 Module 文件。印出結果與每份文件的 diff，最後是摘要。`--dry-run` 驗證並顯示變更，但不套用。詳見 [policies.md](policies.md#policy-as-code)。 |
| `lcm validate -f <file\|dir> [-f ...]` | 在伺服器上檢查文件，但不套用。 |
| `lcm export [kind[/name]]` | 以 YAML 印出文件。`kind` 是 `resource`、`policy` 或 `module`；不給參數則印出全部。 |

`apply` 對每份文件回報一個動作：`create`、`update`、`unchanged`、`skipped` 或 `failed`。有任何文件被略過或失敗時，`apply` 以 3 結束；有任何文件無效時，`validate` 以 3 結束。

### 讀取狀態

`lcm get <kind> [name]` 列出或顯示物件。

| Kind | 欄位 | 備註 |
|---|---|---|
| `resources` | name, type, adapter, phase, state, health, version | `--type service\|machine\|router` 可篩選。`@<id>` 可選取任何 incarnation，包含已封存的。 |
| `policies` | name, version, deployed, paused, triggers, last run | |
| `runs` | id, policy, version, status, mode, created, error | |
| `locks` | name, owner, acquired, expires | 只能列出。 |
| `connections` | name, type, allowed actions, allowed resources, used by | 唯讀；見 [resources.md](resources.md#連線)。 |
| `backups <resource>` | backup ID, kind, started, outcome, restorable, size | 服務的備份組。ID 就是 `restore` 的 `--backup-id`。 |

| 旗標 | 預設 | 意義 |
|---|---|---|
| `-o table\|json\|yaml` | `table` | 輸出格式。`json` 與 `yaml` 沿用 API 的欄位名稱。 |
| `--limit n` | 100（`runs` 為 50） | 項目數上限。還有更多項目時，指令會在標準錯誤說明。 |
| `--type t` | 無 | 資源型別篩選；只適用於 `resources`。 |

## 資源指令

`lcm resource <command> <name> [flags]` 對單一資源動作。預設輸出 JSON；`-o yaml` 可切換。

| 指令 | 適用於 | 用途 |
|---|---|---|
| `action <name> <action>` | 服務 | 執行生命週期動作：`deploy`、`rollback`、`start`、`stop`、`restart`、`backup`、`restore`、`run-job`、`apply-route`。見 [services.md](services.md#生命週期狀態與動作)。 |
| `group-action <action> --label k=v ...` | 服務 | 依相依順序對每個符合的服務執行同一個動作（[resources.md](resources.md#群組動作)）。 |
| `observe <name>` | 機器、路由器 | 收集唯讀的觀測。 |
| `history <name>` | 機器、路由器 | 讀取已儲存的觀測。 |
| `events <name>` | 機器、路由器 | 讀取已儲存的事件。 |
| `capabilities <name>` | 機器、路由器 | 顯示持久化操作及其前置條件。 |
| `maintenance <name> [preview\|enter\|exit]` | 機器 | 不給子指令時讀取目前的維護；`preview` 顯示進入維護會影響什麼；`enter` 與 `exit` 是寫入。 |
| `reboot <name>` | 機器、路由器 | 送出重新啟動請求。受理不等於完成（[routers.md](routers.md#重新開機)）。 |
| `shutdown <name>` | 機器 | 送出正常關機請求。受理不等於完成。 |
| `operations <name>`, `operation <name> <id>` | 機器、路由器 | 列出持久化操作，或讀取其中一筆。 |
| `resolve <name> <id>` | 機器、路由器 | 結案結果未經驗證的操作。它不會離開維護。 |
| `retire`, `resume`, `unmanage <name>` | 全部 | 變更管理階段（[resources.md](resources.md#身分與階段)）。退役執行中的服務時，若其 runtime 能停止，會先停止它。 |
| `rebind-identity <name>` | 機器 | 在機器的資料庫被還原到其他硬體後，接受機器目前回報的裝置身分作為預期身分。只有身分顯示為已變更時可用（[machines.md](machines.md#設備身分變更)）。 |
| `impact <name>` | 全部 | 顯示相依於此資源，或經由它控制的資源。 |
| `enroll <name>` | 遠端機器 | 建立一次性加入代號，並印出要在機器上執行的 root 指令（[machines.md](machines.md#加入流程)）。`--security` 一併安裝資安元件；`--server-url` 指定指令中的 LCM 位址。`-o yaml` 印出完整回應。 |
| `agent <name>` | 遠端機器 | 顯示 agent：登記狀態、憑證、最後一次回報、版本、平台與已授予的項目。 |
| `revoke-agent <name>` | 遠端機器 | 撤銷機器的憑證並取消尚未使用的代號。需要 `--reason`（最多 200 個字元）與 `--confirm <name>`。 |

### 旗標

| 旗標 | 預設 | 意義 |
|---|---|---|
| `--version v` | 目前 | 用於寫入：要套用的文件版本（`If-Match`），省略時從伺服器讀取。用於 `action deploy`：要部署的 commit。 |
| `--reason r` | 無 | 階段、維護、電源或 resolve 寫入的原因。必填，最多 1000 bytes，不可含 NUL 或 CR。 |
| `--confirm <name>` | 無 | 目標資源的確切名稱。寫入時必填。 |
| `--yes` | 關閉 | 指令印出影響範圍後，不再詢問直接繼續。永遠不會接受 impact。 |
| `--acknowledge-impact` | 關閉 | 接受破壞性動作對 dependents 與 control dependents 的影響。 |
| `--idempotency-key k` | 自動產生 | 電源請求的 key。 |
| `-o json\|yaml` | `json` | 輸出格式。 |
| `--limit n`, `--cursor c` | 100、無 | 頁面大小（1-199）與上一頁的不透明 cursor，用於 `history`、`events` 與 `operations`。 |
| `--from t`, `--to t`, `--step d` | 無 | 只用於 `history`；見[歷史範圍](#歷史範圍)。 |
| `--job j` | 無 | 要執行的 job（`action run-job`；`group-action` 也適用）。 |
| `--backup-id id` | 最新 | 要還原的備份組（`action restore`）。 |
| `--instance name` | 無 | 啟動、停止或重新啟動單一實例（[services.md](services.md#實例)）。 |
| `--restore-users` | 關閉 | `action restore` 同時還原 MongoDB 的使用者與角色，並取代 mongod 實例的所有帳號。需要 `--confirm <name>`；會印出計畫並詢問，除非給 `--yes`。 |
| `--dry-run` | 關閉 | 印出動作的計畫與影響範圍，但不執行。 |
| `--wait` | 關閉 | 等待動作結束；失敗時以 1 結束。 |
| `--security`、`--server-url u` | 關閉、伺服器的設定 | 只用於 `enroll`：隨 agent 安裝資安元件；加入指令中的 LCM 位址，格式 `https://host[:port]`。 |
| `--label k=v`, `--type service` | 無 | `group-action` 的選擇器。`--label` 必填且可重複；它只會執行 service 型別。 |

### 確認與影響範圍

寫入指令包含 `maintenance enter`、`maintenance exit`、`reboot`、`shutdown`、`resolve`、`retire`、`resume`、`unmanage` 與 `rebind-identity`。它們需要 `--reason` 與 `--confirm <name>`；除非給 `--version`，CLI 會讀取目前的文件版本。確認與復原規則見 [machines.md](machines.md#維護與電源請求)。

`reboot`、`shutdown`、`maintenance enter`、`retire`、`unmanage` 與 `rebind-identity` 會在標準錯誤印出它們影響的內容（影響範圍、已知的工作負載、目前的維護，或身分變更），並詢問 `Proceed? [y/N]`。stdin 不是終端機時，除非給 `--yes`，否則它們會拒絕執行。

對被其他資源依賴、或被用來控制其他資源的資源，執行破壞性動作（stop、restart、deploy、rollback、restore、run-job、退役服務、reboot、shutdown）時，會先印出該影響範圍。接著：

- 在終端機上，回答 `y` 即同時接受該影響。
- 在指令碼中，或使用 `--yes` 時，除非給 `--acknowledge-impact`，否則指令會被拒絕。請先用 `impact` 或 `--dry-run` 檢視影響範圍。

### 電源請求

電源請求在送出前，會先印出它的 idempotency key 與文件版本。CLI 會產生 key（`cli-` 加 32 個十六進位數字）；自行指定的 key 必須是 1-128 個字元，以字母或數字開頭，其餘只能含字母、數字、`_`、`.`、`:` 或 `-`。

回應不明確時，檢視 `operations`，並且只用相同的 `--idempotency-key` 與 `--version` 重試：新的 key 可能會要求第二個操作。作業系統或路由器一旦受理電源請求，就沒有指令能取消它。操作以 `failed` 或 `cancelled` 結束時，指令以 1 結束。

### 歷史範圍

`lcm resource history <name> [--from t] [--to t] [--step d] [--limit n] [--cursor c]` 讀取已儲存的觀測。

- `--from`（含）與 `--to`（不含）是 RFC 3339 時間，例如 `2026-11-05T00:00:00Z`；`--from` 必須早於 `--to`。
- `--step` 保留每個區間中最新的 snapshot；它是至少 `1s` 的時間長度，例如 `5m`。
- 給了這三者任一個，結果由新到舊，`nextCursor` 往回延續。不給時，結果由舊到新。

## Policy 與 run 指令

| 指令 | 用途 |
|---|---|
| `lcm run <policy> [--trigger id] [--event json] [--dry-run] [--wait]` | 啟動 policy run。`--trigger` 指定 trigger 節點（預設：policy 中唯一的 `trigger.manual` 節點）；`--event` 是交給它的 JSON 事件；`--dry-run` 不產生任何作用，所以會動作的節點只回報它們會做什麼；`--wait` 會跟隨該 run、印出每個節點的狀態，且除非成功否則以 1 結束。 |
| `lcm policy pause <name>` | 讓 policy 的 trigger 不再啟動 run。進行中的 run 會繼續。 |
| `lcm policy resume <name>` | 讓 trigger 再次啟動 run。 |

## 本機指令

這些指令不使用 API：

| 指令 | 作用對象 |
|---|---|
| `admin set-password`, `token create\|list\|revoke` | 資料目錄中的資料庫。 |
| `admin backups`, `admin restore` | 備份目錄與資料目錄的檔案；絕不經過 API，也絕不碰執行中的伺服器（[operations.md](operations.md#還原)）。 |
| `storage-schema` | 執行檔，或加上 `--data-dir` 時為資料庫（唯讀）。 |
| `host ...` | 主機檔案與 `host.json`（[主機指令](#主機指令)）。 |
| `agent run\|enroll\|status` | 遠端機器上 agent 的檔案（[Agent 指令](#agent-指令)）。 |

`admin set-password` 與 `token` 直接開啟資料庫，所以對資料目錄的本機檔案系統存取，就等於管理員存取。`admin restore` 會取代它，`admin backups` 只讀取檔案；下面關於結構的說明適用於前一組。它們讀取與 `serve` 相同的 `LCM_*` 設定，遇到無效的值就會失敗。請以擁有資料目錄的帳號執行；資料目錄不是預設的 `./data` 時，加上 `--data-dir`：

```sh
sudo -u lcm /usr/local/bin/lcm admin set-password --data-dir /var/lib/lcm
```

- 它們以 actor `system`、來源 `cli` 記錄在稽核日誌。
- 它們絕不遷移既有資料庫。資料庫的 schema 與執行檔不同時（用 `lcm storage-schema` 比較），它們會拒絕並且不變更任何東西。請先啟動伺服器，它會在啟動時遷移；或改用執行中伺服器的執行檔。
- 全新安裝時，資料目錄中沒有任何資料表，`admin set-password` 會建立並遷移資料庫。

### Agent 指令

這些指令在[遠端機器](machines.md#遠端機器)上執行，不是在 LCM 的主機上。

| 指令 | 用途 |
|---|---|
| `lcm agent run` | 執行 agent。`lcm-agent` 服務以 `--config /etc/lcm-agent/agent.json` 執行它；憑證與 relay token 來自 systemd（`$CREDENTIALS_DIRECTORY`），relay socket 來自 `lcm-agent.socket`，狀態目錄來自 `$STATE_DIRECTORY`，沒有時用 `/var/lib/lcm-agent`。`--credential-file`、`--relay-token-file` 與 `--state-dir` 可以覆寫。systemd 沒有交出 socket 時，agent 自己建立 relay socket，但只會建在自己帳號擁有、群組與其他人無法存取的目錄。relay 無法啟動不會讓 agent 停止。 |
| `lcm agent status [--state-dir D]` | 印出投遞狀態：最後一次回報、最後的錯誤、暫存與丟棄的報告數、下一次嘗試時間，以及 relay 的狀態（`listening`，或 `unavailable` 加上 `relayError`）。 |
| `lcm agent enroll --server URL --config F --credential-file F --state-dir D [--security --relay-token-file F [--relay SOCKET]]` | 不需要 root、也不安裝任何東西，用從標準輸入讀取的代號換取憑證，供測試機器或預覽環境使用。它以 0600 權限建立檔案，絕不覆寫既有檔案，最後印出使用這些檔案的 `lcm agent run` 指令。relay socket 預設為狀態目錄中的 `relay.sock`。 |

另有三個進入點供主機元件使用，不是給互動使用：`lcm machine-helper` 與 `lcm deploy-helper` 從 root 擁有的 wrapper 讀取標準輸入上的單一請求（[host-components.md](host-components.md)），`lcm backup-worker <input> <output>` 是 deploy helper 為備份啟動的非特權程序。它們不接受其他參數。

## 結束狀態與輸出

| 狀態 | 意義 |
|---|---|
| `0` | 成功。 |
| `1` | 伺服器或 runtime 錯誤，包含搭配 `--wait` 時失敗的 run 或動作，以及 `host apply` 發現需要手動處理的差異。 |
| `2` | 用法錯誤。訊息後面接著用法說明。 |
| `3` | 指令已執行，但文件無效或套用失敗（`apply`、`validate`），或 `--check` 指令發現仍有變更待處理（`host apply`、`host upgrade`、`host allow`、`host ingress revert`、`host security`）。 |

表格是沒有顏色的純對齊欄位，時間以本地時間顯示。錯誤以 `lcm: <message>` 輸出到標準錯誤。
