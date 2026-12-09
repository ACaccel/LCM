[English](../services.md) | 繁體中文

# 服務

服務是 `type: service` 的[資源](resources.md)：描述 LCM 如何控制這個程序、來源在哪裡、如何備份，以及如何檢查它。LCM 不在服務內部安裝任何東西；它從外部透過系統指令（`systemctl`、`docker`、`git`、營運者的 shell 指令）動作，而且一律經過 `execx`，帶有逾時與最精簡的環境變數。結構規則由伺服器強制執行（`POST /api/v1/validate`、`lcm validate`）；本頁說明服務的欄位與動作。身分、階段、關係、影響範圍確認與群組動作，是所有型別共用的，說明在 [resources.md](resources.md)。

```yaml
apiVersion: lcm/v2
kind: Resource
metadata:
  name: web                        # lowercase letters, digits and '-'
  labels: { tier: frontend }       # matched by trigger.signal label filters and group actions
  annotations:
    lcm.dev/dashboard-url: https://grafana.example/d/web   # link in the console header
spec:
  type: service
  adapter: systemd
  config:
    unit: web.service
    source:                        # optional: enables deploy and rollback
      url: https://github.com/acme/web.git   # where new versions come from
      branch: main
      build: make build
      install: ./install.sh
    backup: { command: ./backup.sh }   # optional: enables the backup action (managed services: typed sources, see below)
    jobs:                          # optional: named commands for run-job
      reindex: { command: ./reindex.sh, timeout: 10m }
    route:                         # optional: how the host's nginx site presents the service (see Route)
      proxy: [{ path: api/, upstream: /api/ }]
  checks:
    - { name: http, type: http, props: { url: http://127.0.0.1:8080/health } }
  relations:
    - { type: dependsOn, target: db }
```

服務一律執行在 LCM 所在的主機上。`relations` 會餵給[影響範圍預覽與群組排序](resources.md#關係)。

## Runtime

Adapter 決定有哪些程序動作可用；它的欄位直接放在 `config` 中，而且只接受所選 adapter 的欄位。Runtime 無法執行的動作，會被伺服器與它的 dry-run 拒絕，console 的按鈕也會停用；LCM 絕不記錄一個它沒有做過的狀態變更。

| `adapter` | 欄位 | 狀態來源 | 啟動、停止、重啟 |
|---|---|---|---|
| `systemd` | `unit`、`scope`（預設 `system`，或 `user`） | `systemctl is-active` | `systemctl start/stop/restart`；system scope 透過 `LCM_SYSTEMCTL_PRIVILEGE`（`sudo -n`）執行，並受 sudoers 規則限制（[安全模型](architecture.md#安全模型)） |
| `docker` | `container` | `docker inspect` | `docker start/stop/restart` |
| `compose` | `project`、`file` | `docker compose ps` | `docker compose up -d / stop / restart` |
| `command` | `status`、`start`、`stop`、`restart`（皆為選用） | 以 `status` 的結束碼判定：0 為 active，其他為 inactive；沒有 `status`，或 shell 無法執行它（126、127）時為 unknown | 對應的指令（`sh -c`）；restart 會退而先 stop 再 start。缺少指令會使該動作不受支援 |
| `external` | 無 | unknown | 無：LCM 只監控它 |
| `managed` | `artifact`、`start`、`startArgs`、`runtime`、`migrate`、`keepReleases`、`publish`、`limits`、`instances`（[見下](#managed-服務)） | [deploy helper](operations.md#deploy-helper) 對 `<name>.service` 的 `status`：active、inactive（第一次啟用之前也是）、failed，其餘為 unknown；沒有 helper 時為 unknown，[僅靜態](#靜態內容)的服務也是。有[實例](#實例)時：所有已啟用的實例合起來判斷（全部 active：active；有一個 failed：failed；全部 inactive，或沒有任何已啟用：inactive；其餘為 unknown） | helper 的 `start/stop/restart`；僅靜態的服務沒有。有實例時，也可以針對單一實例 |

LCM 自己的服務使用只有 `status` 的 `command` runtime，因為它不能停止或重啟自己（[self-deploy](operations.md#self-deploy)）。

### Managed 服務

Managed 服務不需要在儲存庫中放任何部署程式碼：受限的 [deploy helper](operations.md#deploy-helper) 以它的建置帳號 `lcmb-<name>` 建置，把 artifact 安裝為 `/opt/<name>/releases` 下屬於 root 的 release，並以服務自己的帳號，從內建範本產生的 unit 執行它。主機管理員要先授權該服務（`sudo bin/lcm host allow <name> --port N`，[服務授權](operations.md#服務授權)）；它的連接埠、runtime、建置輸入與目錄，只來自 `/etc/lcm/host.json`，絕不來自文件。

```yaml
metadata: { name: web }           # at most 27 characters, not starting with "lcm": the account, unit and directories
spec:
  type: service
  adapter: managed
  config:
    source: { url: https://github.com/acme/web.git, branch: main, build: npm ci && npm run build, timeout: 20m }
    artifact: dist/                # the directory of the build tree installed as a release; "." is the whole tree
    runtime: node24                # optional: a runtime of host.json granted to the service
    start: server/main.mjs         # release-relative file, run with the runtime's node or python3, or executed itself
    startArgs: [--quiet]           # optional, at most 32
    migrate: [node, scripts/migrate.mjs]   # optional: run as the service account before the switch
    keepReleases: 3                # 2-20, default 3
    publish:                       # optional: static content, see below
      dir: client/dist             # a directory of the release; "." is the whole release
      retain: [assets/]            # optional, at most 16 directories below dir, each ending with "/"
      retainDays: 14               # 1-90, default 14; only with retain
    limits:                        # optional: tighten the unit
      memoryHigh: 768M             # K, M or G (powers of 1024), 1M-16G
      memoryMax: 1G                # memoryHigh <= memoryMax
      stopTimeout: 60s             # whole seconds, 1s-10m
```

| 欄位 | 規則 |
|---|---|
| `source` | 必填，並帶有 `build`（由 helper 執行，不是 LCM）；`install` 會被拒絕，因為由 helper 負責安裝；`timeout` 是建置的上限，最多 2h |
| `artifact`、`start` | 必填，為乾淨的相對路徑，由字母、數字與 `._-/` 組成，不含 `..` |
| `startArgs`、`migrate` 的參數 | 字母、數字與 `._/=:,@+-`；`migrate` 以相對於 release 的可執行檔或 runtime 的程式開頭。`migrate` 必須具冪等性：同一個 commit 再次部署時，以及回復之後的部署，都會再執行一次 |
| `runtime` | Runtime 名稱；`host.json` 是否授權它，由 helper 在部署服務時檢查 |
| `publish` | `dir` 是像 `artifact` 一樣的 release 路徑（`.` 代表整個 release）；`retain` 的項目是以 `/` 結尾的這類路徑，且沒有以 `.` 開頭的元件 |
| `limits` | 會成為 unit 的 `MemoryHigh=`、`MemoryMax=` 與 `TimeoutStopSec=`。它們只會收緊：沒有它們時，unit 沒有記憶體上限，使用 systemd 預設的停止逾時 |
| 沒有 `start` | 需要 `publish`；`startArgs`、`migrate` 與 `limits` 會被拒絕（[靜態內容](#靜態內容)） |

其他 runtime 欄位（`unit`、`stop`、`restart`、`status` 等）會被拒絕，而 managed 欄位對其他每個 adapter 也會被拒絕。Helper 會重新檢查每個請求，並拒絕主機沒有授權的內容；它的訊息會顯示為該動作的錯誤。

### 實例

`instances` 以同一個 release 執行多個程序，每個都是自己的 unit `<name>@<instance>.service`，例如同一個儲存庫的多個機器人：

```yaml
config:
  start: dist/bot/main.js             # default of every instance
  limits: { memoryHigh: 384M, memoryMax: 512M }
  instances:
    alpha:       { start: dist/bot/alpha/index.js }
    log-archive: { start: dist/bot/log-archive/index.js, startArgs: [], limits: { memoryMax: 1G } }
checks:
  - { name: alpha-relay, instance: alpha, type: tcp, props: { address: 127.0.0.1:4100 } }
```

| 規則 | |
|---|---|
| 名稱 | 1 到 16 個實例；名稱由小寫字母與數字組成，以單一 `-` 連接分組，以字母開頭，最多 24 個字元，不可為 `backup` |
| 解析 | `start` 取實例自己的，否則取服務的（兩者之一為必填）。實例上有 `startArgs`（即使是 `[]`）時，會整個取代服務的。`limits` 逐欄位疊加在服務的之上；合併後的結果必須符合 `memoryHigh <= memoryMax` |
| 僅限服務層級 | `artifact`、`runtime`、`migrate`（每次啟用執行一次，使用共用的 env 檔，沒有 `PORT` 或 `HOST`）、`publish`、`keepReleases`、`backup`、`route`（僅限靜態或發布的路由：帶有實例的授權沒有可供 proxy 的服務連接埠） |
| 主機 | 授權必須列出每個實例（`host allow --instance NAME[:PORT]`，[服務授權](operations.md#服務授權)）：連接埠、群組與要在其後啟動的 unit，只來自 `host.json`。僅靜態的服務不能有實例 |

- **期望狀態。** 每個實例的期望狀態，就是它的 unit 在主機上是否啟用（enable）。帶實例的 `stop`（`lcm resource action <name> stop --instance alpha`，API 為 `{"instance": "alpha"}`）會停止並停用它，之後不論部署、整個服務的 `start`/`restart` 或重新開機，它都維持停止，直到再次以名稱 `start` 或 `restart` 它。最後一個已啟用的實例不能用這種方式停止（`lastInstance`；請停止整個服務）。管理員對實例 unit 執行 `systemctl enable`/`disable`，改變的是同一個狀態；LCM 每分鐘讀取一次。
- **生命週期。** 服務只有一個狀態。服務處於 `running` 或 `failed` 時，才允許實例動作，它們會取得服務的鎖，並連同實例一起寫入稽核與 timeline（`restart alpha succeeded`）。之後狀態跟隨已啟用的實例：active 會變成 `running`（所以重啟失敗的實例，可以讓 `failed` 的服務恢復），failed 則變成 `failed`。
- **部署。** 一次啟用會寫入每個實例的 unit、只切換一次 release，並在一次呼叫中重新啟動所有已啟用的實例，讓它們全都執行同一個 release；[細節](#managed-部署)。
- **檢查。** `instance` 把檢查綁到某個實例。營運者停掉的實例的檢查會暫停：它不執行、不計入健康狀態、顯示為 `unknown` 並設有 `paused`，而且不出現在 policy 變數 `resource` 中（[policy](policies.md)），所以 `auto-deploy` 仍能通過。實例的檢查預設是關鍵的：一個機器人倒了，服務就是 `down`；`critical: false` 則讓它變成 `degraded`。
- **詳細資料。** `GET /api/v1/resources/{name}` 會列出 `service.instances`，包含每個實例的連接埠、狀態、啟用與否、依它自己的檢查得到的健康狀態，以及可用的動作；console 在概況中顯示它們。

### 靜態內容

有 `publish` 時，每次啟用都會把 release 的 `publish.dir` 複製到服務的發布目錄 `/opt/<name>/www`；主機授權時，服務的路由就會提供這個目錄的內容（`sudo bin/lcm host allow <name> --route PREFIX --publish`，[路由](operations.md#路由)）；文件不能選擇其他位置，而且在 `host.json` 的 `route.static` 不是該目錄時，helper 會拒絕 `publish`。

- **順序。** 先寫入新增與變更的檔案，每個都經過暫存檔與 rename，除了 `.html` 檔案之外都是如此；`.html` 檔案隨後逐一處理。瀏覽器在切換期間載入的頁面，絕不會指向尚未存在的資產。沒有變更的檔案不動。
- **保留。** 每個發布的檔案，修改時間都是這次啟用的時間。發布目錄中 release 沒有的檔案會被移除，但 `retain` 目錄之下的除外：它們會保留到滿 `retainDays` 天為止，也就是最後一個含有它們的 release 之後的 `retainDays` 天，讓部署之前載入的頁面仍能找到它們的資產。
- **發布的內容。** 只發布屬於 root 的目錄與一般檔案（每個 release 都是）：`publish.dir` 中、或通往它的路徑上的 symbolic link 會讓啟用失敗，名稱以 `.` 開頭的項目會被略過。安裝的上限同樣適用（200,000 個項目、4 GiB）。
- **失敗。** 寫入期間失敗，會在任何東西被切換或重新啟動之前就讓啟用失敗：已寫入的檔案會留下，沒有被引用，尚未被取代的 `.html` 檔案仍是舊的。移除舊檔案失敗，只會記在部署日誌中。
- **回復。** 回復會啟用較早的 release，所以會再次發布該 release 的內容；保留目錄中較新的檔案則保留 `retainDays` 天。
- **僅靜態的服務。** 沒有 `start` 的 managed 服務不執行任何程序。它的授權沒有連接埠，helper 也不寫 unit：啟用會發布並切換 `current` 連結，`start`、`stop` 與 `restart` 為 `unsupported`，狀態與 external 服務一樣是 `unknown`。部署、回復與備份的運作與任何 managed 服務相同。

部署日誌會記錄每次啟用發布了什麼（`published <dir> to /opt/<name>/www: N written, N replaced, ...`）。

**沒有 helper 時。** 當 deploy 元件未安裝（`/usr/local/libexec/lcm-deploy` 不存在或不屬於 root），或 LCM 的資料目錄不是 `/var/lib/lcm` 時，managed 服務的 `start`、`stop`、`restart`、`deploy`、`rollback`、`backup` 與 `restore` 會以 `helperUnavailable` 為原因而無法使用，並在記錄任何東西之前就被拒絕；jobs 不受影響。原因訊息會指出成因（缺少包裝程式、包裝程式不是只有 root 能寫入的 root 檔案，或另一個資料目錄），console 也會顯示它。包裝程式在每次使用時都會檢查，所以啟用該元件不需要重新啟動 LCM。

## 來源

`source` 說明新版本從哪裡來，以及如何建置與安裝它們。

| 欄位 | 意義 |
|---|---|
| `url` | 必填。遠端（`https://`、`ssh://`、`git@host:path`）或本機開發用儲存庫的絕對路徑。不可帶有憑證（只允許 ssh 使用者 `git`），也不可指向 LCM 的建置目錄之內 |
| `branch` | 必填。不帶 `--version` 的部署所取最新版的分支 |
| `build`、`install` | 選用的 `sh -c` 指令，在建置 checkout 中執行。以狀態 75 結束的指令，是在請求營運者介入，並承諾它沒有改變任何東西：部署會被記為失敗，代號為 `deploy.needsUpgrade`，並附上輸出的最後一行；仍在執行的服務保持 `running`，policy 可以測試該代號（`auto-deploy` 這時就不會回復）。LCM 自己的 [self-deploy](operations.md#self-deploy) 在 storage schema 變更時就使用它 |
| `timeout` | 每個步驟的上限，預設 15m |

- **建置 checkout。** LCM 為每個服務在 `<data dir>/work/<name>` 擁有一份 checkout（有 `deploy/` 時為 `/var/lib/lcm/work/<name>`）；文件不能指定它。第一次部署會把 `url` clone 到那裡（既有的空目錄視為不存在；沒有 `.git` 的非空目錄會被拒絕）。之後每次部署都會先把 checkout 的 `origin` 設為 `url`，所以編輯 `url` 會在下一次部署時切換來源，然後再 fetch。
- **未 commit 的變更。** checkout 中受追蹤的檔案有未 commit 的變更時，部署或回復會拒絕開始；未追蹤的檔案（建置輸出）不算。
- **本機開發用儲存庫。** 以路徑作為 `url` 時，LCM 會像遠端一樣 clone 與 fetch 它：分支上的 commit 不必 push 就會被部署，它的工作樹也絕不會被動到。LCM 以自己的帳號 `lcm` 執行 Git，使用文件無法放寬的固定環境（沒有 `safe.directory`），所以儲存庫必須滿足兩個條件：
  - 它屬於 `lcm`。Git 會拒絕屬於其他帳號（包括 root）的儲存庫，並顯示 `detected dubious ownership`。請為 LCM 保留專用的儲存庫，例如 `sudo -u lcm git init --bare /srv/lcm-repos/<name>.git`（或 `sudo chown -R lcm: <repo>`），並以 `lcm` 的身分 commit 或 push 到它（`sudo -u lcm git ...`）。
  - `lcm` 能到達它：每一層上層目錄都必須讓 `lcm` 可搜尋，檔案也必須可讀。位於權限為 `0750` 的家目錄之下的儲存庫就不行（`fatal: repository ... does not exist`）。請把它放在共用的位置，例如 `/srv`。

  clone 或 fetch 失敗時，部署錯誤會回報 Git 的最後一行輸出（`deployment failed at clone: exit status 128: fatal: ...`）；完整的輸出在部署日誌中。
- **其他指令。** 有 source 的服務的 `backup` 與 jobs，在建置 checkout 中執行；在第一次部署 clone 它之前，它們會被拒絕。
- **被拒絕的 URL。** 位於 `<data dir>/work/` 內的 `url`，在儲存或驗證文件時就會被拒絕：那些 checkout 只會移到 LCM 所部署的 commit。`trigger.git` 也基於同樣的理由拒絕它們（[policy](policies.md#範本)）。

仍使用 `source.repo` 或 `source.remote` 的文件會被拒絕，並附上指出該欄位的問題；請改用 `source.url`。

### Managed 服務的備份與還原

Managed 服務宣告要保留的資料，而不是指令；服務的儲存庫不需要任何備份程式碼：

```yaml
config:
  backup:
    sources:
      - { type: files,    path: media/ }        # a file or directory below /var/lib/<name>
      - { type: sqlite,   path: app.sqlite }    # a consistent copy, also while the service runs
      - { type: postgres, database: app }       # pg_dump -Fc as the service account (peer authentication, PG* variables)
      - { type: mongodb,  database: app, users: true }   # mongodump; users also saves the admin users and roles
      - { type: command,  argv: [bin/dump, --all] }      # a program of the current release; its standard output is the dump
    mode: online                                # or stopped: the unit is stopped for the backup and started again
    timeout: 30m                                # of the producing process, at most 2h
    keep: { daily: 7, weekly: 4 }               # the default
```

指令形式 `backup: {command, timeout}` 仍適用於其他每個 adapter，而 `sources` 對它們會被拒絕；managed 服務只接受 `sources`。路徑是乾淨的相對路徑（沒有 `..`，不是絕對路徑，不是 `.`），且不可重疊；最多 16 個來源。

**備份如何執行。** [deploy helper](operations.md#managed-服務備份) 以服務自己的帳號，在類似它的 unit 的沙箱中啟動一個無特權的 worker；root 只負責把完成的檔案移進只有 root 能進入的 `<backup.dir>/<name>/<id>/`，寫入一份帶有每個檔案大小與 SHA-256 的 `manifest.json`，並讓這組備份對服務保持唯讀。LCM 會儲存 manifest 的 checksum。各來源與它們各自產生的內容：

| 來源 | Artifact | 備註 |
|---|---|---|
| `files` | 一個包含一般檔案與目錄的 tar | 連結、裝置、socket 與 pipe 會被略過並計數（`skipped`）；群組／其他人的寫入權限與特殊模式位元會被丟棄；不儲存擁有者 |
| `sqlite` | `VACUUM INTO` 的副本，以 `quick_check` 檢查 | 不需要 `sqlite3` 執行檔。`-wal`、`-shm` 與 `-journal` 檔案不屬於副本的一部分 |
| `postgres` | `pg_dump -Fc` | `pg_dump` 必須已安裝且屬於 root（`/usr/bin` 或 `/usr/local/bin`）；否則備份會被拒絕並附上該訊息 |
| `mongodb` | `mongodump --gzip` 封存（`database` 的，或帶有 `all: true` 時為除了 `local` 之外的每個資料庫，包括 `admin`），以及帶有 `users: true` 時 `admin` 的使用者與角色 | 服務的 env 檔中、或只有 root 能讀的 `/etc/<name>/backup.env` 中的 `MONGODB_URI`，會透過私有的 `--config` 檔案傳給工具，絕不放在它們的引數中。`users: true` 會 dump 整個實例的 `admin` 資料庫（使用者、角色與 `admin.system.version`），所以請在 `mongod` 只服務這個服務時才使用。帶有 `all` 的來源必須是唯一的 `mongodb` 來源；`all` 與 `users` 需要不含資料庫路徑的 `MONGODB_URI`，而 `all` 只能用在專供該服務使用的 `mongod`（[連線字串與注意事項](operations.md#managed-服務備份)）。線上模式不是跨資料庫的同一時間點快照（`mode: stopped` 會停止每個實例） |
| `command` | 程式的標準輸出 | 會保留，但 LCM 絕不還原它：它沒有還原指令 |

每次備份成功之後，LCM 都會要求 helper 套用 `keep`：最近 `daily` 天與 `weekly` 週（UTC）中，每一天、每一週最新的一組備份會保留，最新的一組一律保留，其餘會移除；無法讀取的備份集絕不移除。紀錄（`GET /api/v1/resources/{name}/backups`、console 的 *部署與備份* 分頁）在它的備份集被移除之後，仍保留 `LCM_TIMELINE_RETENTION` 的時間。

**還原。** `restore`（console：*部署與備份* 分頁的備份區段中，各備份集上的按鈕，或最新那組的*還原*）會把一組備份放回去：helper 對照 manifest 驗證每個 artifact（LCM 也會送出它記錄的 checksum），在 unit 為 active 時停止它，把還原將取代的內容複製到 `pre-restore-…` 備份集，取代各來源，然後再次啟動 unit。檔案與 SQLite 資料庫會解開到目標旁邊再換入；資料庫以 `pg_restore --clean` / `mongorestore --drop` 還原（資料庫必須已存在）。`all` 備份集會還原它包含的每個資料庫，除了 `admin`、`config` 與 `local`（`--nsExclude`）：備份集中的 collection 會被取代，之後新建的資料庫與 collection 則保留。還原不會動該實例的 MongoDB 使用者與角色，除非明確要求：`restoreUsers`（CLI 為 `--restore-users --confirm <name>`，它會印出計畫並詢問，除非加 `--yes`；API 為 `{"restoreUsers": true, "confirm": "<name>"}`；console：還原對話框中的一個選項，只有備份集含有使用者時才提供，並要求輸入服務名稱確認）也會還原以 `users: true` 儲存的備份集中的使用者與角色，這會取代該 `mongod` 的每個帳號（URI 使用者需要 `restore` 角色）。備份集是由服務自己的帳號寫出的，所以只有在服務仍值得信任時所做的備份集，才還原其中的使用者；計畫中會這麼提醒。還原前的副本此時保留目前的帳號，LCM 自己在還原失敗後的復原動作也會把它們還原。取代失敗時，會從還原前的副本復原；若它也失敗，unit 會刻意保持停止（`leftStopped`，[還原](operations.md#managed-服務備份)）。否則 LCM 會等待 `15s`（針對原本在執行的服務），並檢查 unit 是否為 active；如果不是，它會還原還原前的備份集（`ErrRestoreUndone`）。若之後要復原一次成功的還原，請還原結果中指名的還原前備份集。還原不會改變服務的生命週期狀態；原本停止的服務仍然停止。還原是 `disruptive`（與停止一樣需要 `acknowledgeImpact`），絕不在群組中執行，也沒有 policy 節點：它會取代資料，是需要由人決定的事。

LCM 無法判定的結果（回應遺失、helper 仍在執行、被中斷），會記為 `interrupted`，並附上可查詢的操作 ID；絕不假設它已成功。

## 路由

`config` 中選用的 `route` 區段（對每個 adapter 都有效）描述主機的 [nginx 站台](operations.md#ingress)如何呈現這個服務。它不帶有任何權限：路由的網域、前綴、連接埠與靜態目錄，只來自 `/etc/lcm/host.json` 的 `services.<name>`（[路由](operations.md#路由)），root helper 也會重新驗證這個區段。所有路徑都相對於路由的前綴。這個區段以嚴格方式解碼：未知的欄位是錯誤，問題會回報在 `spec.config.route` 之下。

```yaml
config:
  route:
    proxy:                          # extra locations to the approved port
      - { path: api/, upstream: /api/, bodyLimit: 3m, cookiePath: true, category: api }
      - { path: socket.io/, upstream: /socket.io/, websocket: true, timeout: 75s, category: socket }
      - { path: health, exact: true, upstream: /health, category: health }
    static:                         # needs route.static in host.json
      spa: true
      notFound: 404.html
      immutable: [assets/, _astro/]
      downloads: [{ path: download/app.apk, type: application/vnd.android.package-archive }]
    redirects: [{ from: en/, to: /, code: 301 }]
    headers:
      csp: "default-src 'self'; img-src 'self' data:"
      cspReportOnly: false
```

在 `example.org` 上前綴為 `/web/` 時，`path: api/` 會提供 `https://example.org/web/api/`，並把它送到 `http://127.0.0.1:<port>/api/`。

| 欄位 | 意義 | 預設與限制 |
|---|---|---|
| `proxy[].path` | 前綴之下的 location；除非 `exact`，否則以 `/` 結尾 | 最多 32 個項目；元件由字母、數字與 `._-` 組成，且不以 `.` 開頭 |
| `proxy[].exact` | 只比對該路徑本身，而不是它之下的一切 | `false` |
| `proxy[].upstream` | 服務上的絕對路徑；與 `path` 一樣，除非 `exact`，否則以 `/` 結尾 | 必填 |
| `proxy[].bodyLimit` | 最大的請求本文（`512k`、`3m`） | nginx 預設；最多 `64m` |
| `proxy[].cookiePath` | 把回應中的 cookie 路徑 `/` 改寫成前綴 | `false` |
| `proxy[].websocket` | 讓連線升級直接通過，不做緩衝 | `false` |
| `proxy[].timeout` | 讀取與送出的逾時（`75s`、`5m`） | nginx 預設；最多 `1h` |
| `proxy[].category` | `api`、`auth`、`upload`、`socket`、`health` 或 `static`：替該 location 命名，供[資安元件的](security.md) hook 使用 | `api` |
| `static.spa` | 未知的路徑回應 `index.html`，而不是 404 | `false` |
| `static.notFound` | 以 404 提供的頁面，相對於靜態目錄 | 無 |
| `static.immutable` | 快取一年的目錄（`assets/`）；絕不退回到 `index.html` | 最多 16 個 |
| `static.downloads` | 以固定的 `type` 當作附件提供的檔案（有一份簡短的允許清單：`application/vnd.android.package-archive`、`application/zip`、`application/pdf` 等） | 最多 16 個 |
| `redirects[]` | `from`（前綴之下）到 `to`（從前綴的根開始寫，`/` 就是前綴）與 `code` | `301`；`302`、`307`、`308`；最多 32 個 |
| `headers.csp` | Content-Security-Policy，使用 CSP 語法的嚴格子集：可列印的 ASCII 指令，帶有加引號的關鍵字或單純的來源；沒有 `"`、`\`、`$`、大括號或換行 | 最多 4096 個字元、64 個指令 |
| `headers.cspReportOnly` | 以 `Content-Security-Policy-Report-Only` 送出 | `false` |

沒有 `route` 區段時，路由會把前綴之下的一切 proxy 到服務的連接埠，或提供它的靜態目錄；`proxy` 的 location 優先於靜態目錄，而 `static` 需要授權中有靜態目錄。`proxy` 項目需要授權中有連接埠。Location 不可以與另一個路由衝突。

**套用。** 在文件儲存、還原或從 Git 同步之後，當它的 `route` 與最後記錄的結果不同時（移除該區段會送出「沒有選項」，讓主機丟棄它們），以及在每次啟動時對最後結果不是 `applied` 的路由，LCM 會在背景把這個區段送給 [deploy helper](operations.md#deploy-helper)（`ingress.apply`）。Helper 會轉譯整個站台、以 nginx 測試並 reload，或把先前的站台放回去。每次送出都會在呼叫之前，先把它的操作 ID 記在 timeline 上，所以遺失的回應可以由 helper 的帳本判定；無法確認的結果會維持 `unknown`，絕不當成成功。當 helper 回答 `busy`（nginx 站台的另一項變更持有它的鎖；helper 已經等了 30 秒），LCM 會在 5 秒、15 秒與 30 秒之後再問，每次都用新的操作 ID（busy 的回答沒有改變任何東西），並且只有在第四次嘗試也是 busy 時才記為 `failed`。每次送出都會寫一筆稽核項目（`service.apply-route`）。

**由主機決定。** 被拒絕（`host.json` 沒有授權路由、站台從未安裝、location 衝突）或套用失敗，絕不會讓文件的寫入被拒絕。結果是資源詳細資料的 `service.route`，以及服務概況的*路由*面板，其中有 helper 的訊息，以及它是否與目前的區段有關：

| 狀態 | 意義 |
|---|---|
| `applied` | Helper 已套用該站台（`changes` 為空：已是最新） |
| `refused` | 主機沒有授權路由所需的內容，或拒絕了這項變更 |
| `failed` | nginx 拒絕了站台，或探測失敗；先前的站台已被放回去 |
| `unknown` | 回應遺失，帳本也無法確認結果 |
| `skipped` | 沒有送出任何東西：未安裝 deploy helper，或 `components.ingress` 為關閉 |
| `pending` | 有請求正在進行中，或 LCM 在記錄它的結果之前就停止了 |

`dropped` 列出其他服務已儲存、但不再符合 `host.json` 的選項（例如某個授權失去了它的連接埠）；站台會略過它們，那些路由會使用預設值，直到它們的選項再次送出。主機元件檢視顯示相同的清單。

在主機上修好原因之後（例如 `sudo bin/lcm host allow web --route /web/`），請執行 `apply-route` 動作（`lcm resource action web apply-route`，console 按鈕*重新套用路由*）。它會再次送出該區段，只提供給有 `route` 區段且 helper 可呼叫的服務，並在路由未被套用時失敗。重新啟動 LCM 也會重試。

## 生命週期狀態與動作

生命週期狀態是 LCM 對服務做過的事；健康狀態（見下）則是檢查所觀測到的。console 把兩者並排顯示。

| 狀態 | 意義 |
|---|---|
| `registered` | 已知，但從未對它動作 |
| `deploying`、`updating`、`rolling_back` | 有動作正在執行（第一次部署、對執行中的服務部署、回復） |
| `running`、`stopped` | 最後一個動作的結果，並由調和維持為真 |
| `failed` | 動作失敗而程序沒有在執行，或部署失敗；維持到有動作或營運者改變它 |

| 動作 | 允許的起始狀態 | 需要 | 步驟 |
|---|---|---|---|
| `start` | registered、stopped、failed | runtime 的 start | start |
| `stop` | registered、running、failed | runtime 的 stop | stop |
| `restart` | running、stopped、failed | runtime 的 restart | restart，非 active 時則為 start |
| `deploy` | registered、running、stopped、failed | `source` | 若[建置 checkout](#來源)不存在，就把 `url` clone 進去；否則在受追蹤的檔案有變更時拒絕，把 `origin` 設為 `url`，並執行 `git fetch --prune`；解析版本（預設：分支的最新版）；`git checkout --detach`；`build`；`install`；restart（runtime 無法重啟時略過，所以 `install` 必須讓新版本生效）。Managed 服務：checkout 之後是 [helper 的步驟](#managed-部署) |
| `rollback` | running、stopped、failed | `source` 與先前一次成功的部署 | 與 deploy 相同，目標是前一個成功的 commit，不做 fetch（缺少的 checkout 會被 clone）。Managed 服務會先嘗試[切換回已安裝的 release](#managed-部署) |
| `backup` | registered、running、stopped、failed | `backup` | 執行指令（服務有 source 時在建置 checkout 中）；managed 服務：[類型化備份](#managed-服務的備份與還原)與它的保留 |
| `restore` | registered、running、stopped、failed | 帶有可還原來源的類型化 `backup` | [還原](#managed-服務的備份與還原)一組備份（`--backup-id`，省略時為最新的） |
| `run-job` | registered、running、stopped、failed | `jobs` | 執行指名的 job |
| `apply-route` | registered、running、stopped、failed | `route` 與可呼叫的 deploy helper | 再次把[路由](#路由)送給 helper；狀態不變 |

以 `lcm resource action <service> <action> [--version <commit>] [--job <job>] [--backup-id <id>] [--instance <name>] [--restore-users --confirm <name>] [--dry-run] [--wait]` 或 `POST /api/v1/resources/{resource}/actions/{action}`（回 202 與一個 id，供 `GET /api/v1/actions/{id}` 使用）執行動作。每個動作都會取得鎖 `resource:<name>`，所以同一個服務的動作絕不重疊，並寫入一筆稽核項目與一筆 timeline 項目。動作在執行期間，每隔 `LCM_LOCK_TTL` 的三分之一就會更新它的鎖，所以 TTL 只限制當機的程序留下的鎖，不限制動作的長度。Runtime 完成工作之後，即使請求被取消，新的狀態也會被記錄。對 managed 服務的 `start`、`stop` 或 `restart`，如果 deploy helper 在改變任何東西之前就拒絕（`refused`、`not_found`、`busy`；例如在第一次部署之前，還沒有 unit 的時候：「請先部署服務」），狀態就保持不變。`?dryRun=true`（console：*預覽*）會回傳步驟與[影響範圍](resources.md#關係)，而不加鎖或改變任何東西；對其他資源所依賴、或經由它控制的服務執行 `stop`、`restart`、`deploy`、`rollback`、`restore` 與 `run-job`，需要 `acknowledgeImpact`。建置、安裝、備份與 job 指令以 `sh -c` 執行；步驟逾時預設為 15 分鐘（`source.timeout`）與 30 分鐘（備份與 jobs 的 `timeout`）。

資源詳細資料（`GET /api/v1/resources/{name}`）會列出每個動作的可用性與原因：`notConfigured`（console 會隱藏按鈕）、`unsupported`、`helperUnavailable`（沒有 deploy helper 的 [managed 服務](#managed-服務)）、`invalidState`、`notManaged`（已退役）或 `busy`（按鈕停用並說明原因）。標示為可用的回復，仍可能找不到目標；以 dry-run 為準。

### Managed 部署

在 LCM 以 `lcm` 的身分 fetch 並 detach 自己的 checkout（沒有變）之後，其餘由 helper 負責；LCM 自己既不執行 `build`，也不重新啟動：

1. `build`：helper 複製 checkout，檢查它的 `HEAD` 就是該 commit，並以建置帳號 `lcmb-<name>` 在它的沙箱中執行 `source.build`，`PATH` 中帶有該 `runtime`（dry-run 步驟 `step.helperBuild`）。
2. `install`：該次建置的 `artifact` 成為新的 release（`step.helperInstall`）。
3. `activate`：`migrate` 以服務帳號在新的 release 中執行，發布[靜態內容](#靜態內容)，接著切換 `current`、寫入 unit 並重新啟動服務；超過 `keepReleases` 的 release 會被移除（`step.helperActivate`；僅靜態的服務為 `step.helperPublish`）。部署日誌以 `installed release <id>` 結尾。

有[實例](#實例)時，啟用會送出每個實例解析後的 `start` 與 `limits`。Helper 寫入每個實例的 unit，並只切換一次 `current`；有 unit 無法驗證或載入時，會把所有 unit 與連結放回去。接著，它在任何東西啟動之前，先停止並停用已不在文件中的實例的 unit，以及轉為實例的服務原本單一的 `<name>.service`；啟用新的實例；在一次呼叫中重新啟動每個已啟用的實例；並移除孤立的 unit 檔案。營運者停掉的實例會得到它的新 unit，但保持停止。部署日誌中每個實例有一行（`instance alpha restarted`、`instance log-archive kept stopped (stopped with --instance)`、`removed unit bots.service`）。重新啟動失敗時，release 仍是目前的：服務為 `failed`，而 `auto-deploy` 之類的 policy 會把所有實例一起回復。

- **持久化的意圖。** 每次 helper 呼叫都有全新的操作 ID，在請求送出之前，就寫進執行中部署的日誌（`deploy helper <op> operation <id>`）；helper 自己的輸出以縮排跟在後面（`  | `）。
- **遺失的回應。** 逾時或回應遺失之後，LCM 以該 ID 查詢 helper 的帳本：記錄為成功的就繼續部署，記錄為失敗的就讓部署失敗，仍在執行、被中斷或查不到的操作，則以 `outcome unknown, query <id>` 讓部署失敗。絕不假設它已成功。帳本不認得的 ID，代表沒有被執行。
- **失敗。** 被拒絕（`refused`、`busy`、`not_found`）或失敗的操作，會以 helper 的訊息讓部署失敗。當 helper 可能改變了服務時，服務會留在 `failed`：結果未知，或是在後續步驟失敗之前，`activate` 已經切換了 release（日誌會這麼說；沒有自動切換回去，要由回復或 policy 處理）。當 helper 確定沒有改變任何東西（checkout、`build` 或 `install` 失敗，或 `activate` 在切換之前就被拒絕或失敗，例如在 `migrate` 中），狀態改為跟隨 runtime 的狀態：服務在執行時為 `running`，否則為 `failed`。
- **回復。** 不重新建置時，回復會啟用目標部署所記錄的 release（否則是從目標 commit 建置的、最新已安裝的 release），條件是 helper 仍保留它，而且它的 manifest 具有目前的 `artifact` 與 `runtime`（`step.helperActivatePrevious`）；否則它會以上述步驟重新建置該 commit。舊的 release 以文件目前的 `start`、`startArgs`、`runtime`、`publish` 與 `limits` 啟動，而不是它部署時所用的，並且會再次發布它的靜態內容。回復絕不執行 `migrate`：較新的 release 已遷移的資料維持原樣，所以 migration 必須與前一個 release 相容，否則就要從備份還原。
- **LCM 重新啟動。** LCM 停止時仍在執行的部署，會以 `interrupted` 結案，它的錯誤會指出帳本對最後一次 helper 操作的記載（例如 `deploy helper build operation <id> succeeded`、`was not carried out: the helper has no record of it` 或 `outcome unknown, query <id>`）。當帳本證明最後一次操作是該部署成功的 `activate` 時，那項變更就是 LCM 做的，所以部署會改以 `succeeded` 完成：它的日誌會註明結果是從帳本確認的，並以 `installed release <id>` 結尾，回復與下一次部署都會讀取它。之後調和會從 helper 的狀態取得狀態。
- **API 中的 helper 錯誤。** Dry-run 或動作請求的預先檢查若得到 helper 錯誤，對 `refused`、`not_found` 與 `disabled`（主機設定沒有啟用該元件，例如路由需要的 `components.ingress`）回覆 409 `precondition_failed`，對 `busy` 回覆 409 `conflict`，並附上 helper 的訊息，對失敗或未知的操作則回覆 502 `bad_gateway`。Managed 的 `deploy` dry run 會對 helper 提出一個唯讀的問題（`releases`），所以管理員尚未授權的服務，在 dry run 中就會像實際動作一樣被拒絕。

**調和。** 在啟動時與每分鐘，LCM 會把每個狀態與 runtime 回報的比較，並更正已不可能為真的部分（它也會記錄每個實例的狀態，讓已停止的實例的檢查暫停）（對 managed 服務，這是透過 `sudo` 對 deploy helper 的一次 `status` 呼叫，所以主機的 auth log 中，每個 managed 服務每分鐘有一筆紀錄）：`running` 但 runtime 為 inactive 或 failed，會變成 `failed`；`registered` 或 `stopped` 在 runtime 為 active 時變成 `running`，在它回報 failed 時變成 `failed`；沒有動作在執行的暫態狀態（程序在動作中途死亡），會變成 `running` 或 `failed`。`failed` 不動，而 `unknown` 的 runtime 狀態（external 服務）不會改變任何東西。已退役的服務會被略過。更正會在 timeline 上顯示為 `reconcile`。

**階段。** 退役是[納管階段](resources.md#身分階段與封存)，不是生命週期狀態：

- `retire` 在暫態期間會被拒絕。`running` 或 `failed` 的服務，若它的 runtime 能停止它，會先被停止；停止失敗就會中止退役。Runtime 無法停止它時，服務會在狀態不變的情況下退役（例如 `running`），因為 LCM 絕不記錄它沒有做過的變更。其他資源依賴該服務時，退役需要 `acknowledgeImpact`。
- 已退役的服務保留它最後的狀態，不接受任何動作，它的檢查也停止。`resume` 讓它回到納管中，並從 runtime 重新計算狀態。
- `unmanage` 需要已退役、處於 `registered`、`stopped` 或 `failed`，且沒有動作在執行的服務。停在 `running` 的已退役服務，必須先 resume、停止（以動作，或在 LCM 之外停止，讓調和記錄為 `failed`）、退役，然後才能解除納管。

## 健康檢查

檢查適用於每種資源型別；下面的規則對機器與路由器都相同。LCM 自己以各檢查自己的間隔輪詢每個檢查；只有 heartbeat 與警報是從外部推送進來的。

| 欄位 | 預設 | 意義 |
|---|---|---|
| `interval` | 30s（最小 1s） | 兩次執行之間的時間 |
| `timeout` | 5s | 單次執行的上限；必須短於間隔 |
| `threshold` | 1 | 改變狀態（up 或 down）所需的連續結果數；2 或 3 可以抑制偶發的瞬間波動 |
| `critical` | true | 失敗的關鍵檢查會讓資源 `down`，非關鍵的則讓它 `degraded` |
| `instance` | 無 | 有[實例](#實例)的 managed 服務：檢查所屬的實例；營運者讓它保持停止時會暫停 |

| `type` | Props | 通過的條件 |
|---|---|---|
| `http` | `url`、`method`、`expectStatus`（預設 200-399）、`bodyContains`、`headers`、`insecureSkipVerify` | 狀態被接受，且本文包含該文字 |
| `tcp` | `address` | 連線能開啟 |
| `tls` | `host`、`port`（443）、`serverName`（預設 `host`）、`minValidity`（Go duration，預設 `504h` = 21 天，至少 `1h`） | 所提供的憑證能鏈到系統根憑證、符合 `serverName`，並且至少在 `minValidity` 之內仍有效；訊息會說明剩餘天數與 `notAfter` 日期，或驗證錯誤 |
| `systemd` | `unit`、`scope` | unit 為 active |
| `docker` | `container` | 容器在執行，且定義了 healthcheck 時為 healthy |
| `command` | `command`（argv，不經 shell）、`expectExit`（預設 0） | 結束碼相符 |
| `heartbeat` | `grace` | `POST /api/v1/heartbeats/{resource}/{check}` 在間隔加上 grace 之內送達 |
| `prometheus` | `url`、`query`、`op`、`threshold` | instant query 滿足該比較 |

檢查的健康狀態：關鍵檢查為 down 時是 `down`，否則非關鍵檢查為 down 時是 `degraded`，否則在每個關鍵檢查都有第一個結果之前是 `unknown`，否則是 `healthy`；已暫停的檢查不計入。對機器與路由器，它會[與原生健康狀態合併](resources.md#狀態健康與操作)。重新啟動之後，比間隔的兩倍更舊的狀態，在新的結果送達之前都顯示為 unknown。每次執行都會儲存一段簡短的訊息（`status 200`、`unit is inactive`、`exit code 0` 或錯誤）；成為 `check.changed` 與 `health.changed` signal 與 timeline 項目的是狀態的變化，而不是個別的執行。原始結果保留 7 天，一分鐘彙總保留 90 天（`LCM_MONITOR_*_RETENTION`）；console 的延遲圖表與可用率數字讀取的就是它們。

**來自其他 monitor 的警報。** `POST /api/v1/hooks/alerts/{source}` 接受 Alertmanager、Uptime Kuma、Gatus 與通用的 JSON 格式（payload：[`internal/monitor/alert`](../../internal/monitor/alert/alert.go)）。資源取自 `LCM_ALERT_RESOURCE_LABELS` 所列的第一個警報標籤（預設 `lcm_resource`、`resource`、`lcm_service`、`service`）；任何資源型別都可以接收警報。觸發中的警報會顯示在資源上，並成為 policy 可以作出反應的 `alert` signal。這些發送端請使用 `ingest` token。

## Timeline

每個資源名稱都有一份 timeline；對服務，它包含 `config.changed`（文件版本與階段變更）、`lifecycle.changed`、`deployment`、`action`、`backup`、`job`、`check.changed`、`health.changed`、`alert`，以及 config sync 的 `config.conflict` / `config.invalid` 項目，由做出該變更的元件寫入。Timeline 與部署以名稱為鍵，所以它們會跨化身延續（[歷史的鍵](resources.md#身分階段與封存)）。它是給人看的紀錄，保留 `LCM_TIMELINE_RETENTION` 的時間；稽核紀錄才是誰做了什麼的記錄。
