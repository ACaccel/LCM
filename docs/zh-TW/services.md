[English](../services.md) | 繁體中文

# 服務

服務是 `type: service` 的 Resource：它說明 LCM 如何控制該程序、原始碼在哪裡、如何備份，以及如何檢查。服務一定執行在 LCM 主機上。LCM 不在服務內安裝任何東西；它從外部透過系統指令（`systemctl`、`docker`、`git`、操作者的 shell 指令）動作，而且一律經由存活時間有界、環境最小化的 executor。身分、階段、關聯、影響確認與群組動作由每種類型共用，說明在 [resources.md](resources.md)。主控台的操作見 [console.md](console.md#資源詳情)。

結構規則由伺服器強制執行（`POST /api/v1/validate`、`lcm validate`）；本頁說明各欄位與動作。

## 文件

```yaml
apiVersion: lcm/v2
kind: Resource
metadata:
  name: web
  labels: { tier: frontend }       # matched by trigger.signal label filters and group actions
  annotations:
    lcm.dev/dashboard-url: https://grafana.example/d/web   # link in the console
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
    backup: { command: ./backup.sh }   # optional: enables the backup action (managed services use typed sources)
    jobs:                          # optional: named commands for run-job
      reindex: { command: ./reindex.sh, timeout: 10m }
    route:                         # optional: how the host's nginx site presents the service
      proxy: [{ path: api/, upstream: /api/ }]
  checks:
    - { name: http, type: http, props: { url: http://127.0.0.1:8080/health } }
  relations:
    - { type: dependsOn, target: db }
```

共用欄位（`metadata`、`spec.checks`、`spec.relations`）見 [resources.md](resources.md#文件)。Annotation `lcm.dev/dashboard-url` 連到外部儀表板：一般的 `http` 或 `https` 位址，任何資源類型都可以用。主控台把它顯示為資源概況上的 *外部儀表板*（[主控台](console.md#概況分頁)）。`relations` 供影響預覽與群組動作的順序使用（[resources.md](resources.md#關聯與影響)）。

`spec.adapter` 是 `systemd`、`docker`、`compose`、`command`、`external` 或 `managed` 之一。`spec.config` 的欄位：

| 欄位 | 型別 | 說明 |
|---|---|---|
| Runtime 欄位 | | 直接放在 `config` 中；只接受所選 adapter 的欄位（[Runtime](#runtime)、[Managed 服務](#managed-服務)）。 |
| `source` | map | 新版本的來源與建置方式；啟用 `deploy` 與 `rollback`（[來源](#來源)）。 |
| `backup` | map | 備份指令，或 managed 服務使用的 typed 來源（[備份與還原](#備份與還原)）。 |
| `jobs` | map | 給 `run-job` 使用的具名指令。 |
| `route` | map | 主機的 nginx site 如何呈現這個服務；每種 adapter 都適用（[路由](#路由)）。 |

Job：

- 最多 50 個 job。名稱由小寫字母、數字、`-` 與 `_` 組成，以字母開頭，最多 63 個字元。
- 每個 job 有 `command`（必填，最多 16 KiB，以 `sh -c` 執行）與 `timeout`（預設 `30m`）。

## Runtime

Adapter 決定有哪些程序動作可用。runtime 無法執行的動作會被伺服器及其 dry run 拒絕，主控台按鈕也會停用；LCM 絕不記錄它沒做過的狀態變化。

| Adapter | 欄位 | 狀態 | Start、stop、restart |
|---|---|---|---|
| `systemd` | `unit`（必填，例如 `web.service`）、`scope`（預設 `system`，或 `user`） | `systemctl is-active` | `systemctl start`、`stop`、`restart` |
| `docker` | `container`（必填） | `docker inspect` | `docker start`、`stop`、`restart` |
| `compose` | `project`、`file`（乾淨的絕對路徑），兩者皆必填 | `docker compose ps` | `docker compose up -d`、`stop`、`restart` |
| `command` | `status`、`start`、`stop`、`restart`，各自是選用的 shell 指令（最多 16 KiB） | `status` 的結束碼：0 為 active，其他為 inactive；沒有 `status` 或 shell 無法執行它（126、127）時為 unknown | 對應的指令（`sh -c`）。`restart` 會退回為先 stop 再 start。缺少指令時，該動作不受支援。 |
| `external` | 無 | 永遠是 unknown | 無：LCM 只監控這個服務。 |
| `managed` | `artifact`、`start`、`startArgs`、`runtime`、`migrate`、`keepReleases`、`publish`、`limits`、`instances`（[Managed 服務](#managed-服務)） | deploy helper 對 `<name>.service` 的 `status` | deploy helper 的 `start`、`stop`、`restart` |

- `system` scope 的 `systemd` 服務會在 `LCM_SYSTEMCTL_PRIVILEGE`（`sudo -n`）之後執行 `systemctl`，並受 sudoers 規則限制（[architecture.md](architecture.md#安全模型)）。
- LCM 自己的服務使用只有 `status` 的 `command` runtime，因為它不能停止或重新啟動自己（[install.md](install.md#self-deploy)）。
- `managed` 的狀態是 `active`、`inactive`（第一次啟用前也是）、`failed` 或 unknown。沒有 deploy helper 時，以及純靜態服務，狀態為 unknown。有實例時，狀態由已啟用的實例合併而來：全部 active 為 active，有一個 failed 為 failed，全部 inactive 或沒有啟用的實例為 inactive，其他情況為 unknown。

## Managed 服務

Managed 服務的儲存庫不需要任何部署程式碼。受限制的 deploy helper 以建置帳號 `lcmb-<name>` 建置它，把 artifact 安裝成 `/opt/<name>/releases` 之下由 root 擁有的 release，並以服務自己的帳號，從內建範本產生的 unit 執行它（[host-components.md](host-components.md#deploy-helper)）。

主機管理員必須先授權該服務（`sudo bin/lcm host allow <name> --port N`；見 [host-components.md](host-components.md#deploy-helper)）。服務的連接埠、runtime、建置輸入與目錄只來自 `/etc/lcm/host.json`，絕不來自文件。Helper 會再次檢查每個請求，並拒絕主機沒有授權的內容；它的訊息會顯示為該動作的錯誤。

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
    publish:                       # optional: static content, see Static content
      dir: client/dist             # a directory of the release; "." is the whole release
      retain: [assets/]            # optional, at most 16 directories below dir, each ending with "/"
      retainDays: 14               # 1-90, default 14; only with retain
    limits:                        # optional: tighten the unit
      memoryHigh: 768M             # K, M or G (powers of 1024), 1M-16G
      memoryMax: 1G                # memoryHigh <= memoryMax
      stopTimeout: 60s             # whole seconds, 1s-10m
```

| 欄位 | 預設 | 規則 |
|---|---|---|
| `source` | 必填 | 需要 `build`，由 helper 而不是 LCM 執行。`install` 會被拒絕，因為由 helper 安裝。`timeout` 是建置的時間上限，最多 2h。 |
| `artifact` | 必填 | 建置目錄樹中要安裝成 release 的目錄；`.` 表示整棵樹。 |
| `start` | 無 | 相對於 release 的檔案，以 runtime 的 `node` 或 `python3` 執行，或直接執行它本身。除非設定了 `publish`，否則必填。 |
| `startArgs` | 無 | 最多 32 個引數。 |
| `runtime` | 無 | Runtime 名稱（小寫字母與數字，以字母開頭，最多 16 個字元）。Helper 在部署時檢查 `host.json` 是否已將它授權給該服務。 |
| `migrate` | 無 | 在切換之前，於新 release 中以服務帳號執行的指令。它以相對於 release 的可執行檔或 runtime 的程式開頭。它必須是冪等的：同一個 commit 再次部署時會再執行一次，回復之後再部署時也會。 |
| `keepReleases` | `3` | 2 到 20。 |
| `publish` | 無 | release 的靜態內容（[靜態內容](#靜態內容)）。 |
| `limits` | 無 | `memoryHigh` 與 `memoryMax`（K、M 或 G，1024 的次方，1M 到 16G，`memoryHigh` 不超過 `memoryMax`）以及 `stopTimeout`（整數秒，1s 到 10m）。它們成為 unit 的 `MemoryHigh=`、`MemoryMax=` 與 `TimeoutStopSec=`，而且只會收緊：沒有它們時，unit 沒有記憶體上限，並使用 systemd 預設的停止逾時。 |
| `instances` | 無 | 同一個 release 的多個程序（[實例](#實例)）。 |

- `artifact` 與 `start` 是乾淨的相對路徑，只含字母、數字與 `._-/`，不得有 `..`。`startArgs` 與 `migrate` 的引數使用字母、數字與 `._/=:,@+-`。
- 資源名稱最多 27 個字元且不以 `lcm` 開頭，因為它會成為帳號、unit 與目錄的名稱。
- 沒有 `start`（也沒有 instances）的服務需要 `publish`；此時 `startArgs`、`migrate` 與 `limits` 會被拒絕。這是純靜態服務（[靜態內容](#靜態內容)）。
- 其他 runtime 欄位（`unit`、`stop`、`restart`、`status` 等）對 managed 會被拒絕，而 managed 的欄位對其他每種 adapter 也會被拒絕。

### 沒有 helper 時

當未安裝 deploy 元件（`/usr/local/libexec/lcm-deploy` 不存在或不是由 root 擁有），或 LCM 的資料目錄不是 `/var/lib/lcm` 時，managed 服務的這些動作會因原因 `helperUnavailable` 而無法使用：`start`、`stop`、`restart`、`deploy`、`rollback`、`backup` 與 `restore`。它們在記錄任何東西之前就被拒絕；job 不受影響。訊息會指出原因（wrapper 不存在、wrapper 不是只有 root 能寫入的 root 擁有檔案，或使用了其他資料目錄），主控台也會顯示它。Wrapper 在每次使用時都會檢查，所以啟用該元件不需要重新啟動 LCM。

## 實例

`instances` 以各自的 unit `<name>@<instance>.service` 執行同一個 release 的多個程序，例如同一個儲存庫的多個 bot。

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

- 實例有 1 到 16 個。名稱由小寫字母與數字組成，群組之間以單一 `-` 連接，以字母開頭，最多 24 個字元，且不能是 `backup`。
- `start` 以實例自己的為準，否則用服務的；兩者必須有一個。
- 實例上有 `startArgs`（即使是 `[]`）時，會整個取代服務的。
- `limits` 逐欄位合併在服務的之上；合併後的結果必須滿足 `memoryHigh` 不超過 `memoryMax`。
- `artifact`、`runtime`、`migrate`（每次啟用一次，使用共用的 env 檔案，且沒有 `PORT` 或 `HOST`）、`publish`、`keepReleases`、`backup` 與 `route` 只能設在服務層級。
- 有實例時，`route` 只能是靜態或已發布的路由：有實例的授權沒有可供代理的服務連接埠。
- 純靜態服務不能有實例。
- 授權必須列出每個實例（`host allow --instance NAME[:PORT]`）。連接埠、群組與之後要啟動的 unit 只來自 `host.json`（[host-components.md](host-components.md#deploy-helper)）。

### 停止單一實例

每個實例的期望狀態，就是它的 unit 在主機上是否啟用。

- `lcm resource action <name> stop --instance alpha`（API 為 `{"instance": "alpha"}`）會停止並停用該實例。在 `start` 或 `restart` 再次指名它之前，它會在部署、整個服務的 `start` 與 `restart` 以及重新開機之後都維持停止。
- 最後一個已啟用的實例不能以這種方式停止（`lastInstance`）；請改為停止整個服務。
- 管理員對實例 unit 執行 `systemctl enable` 或 `disable` 會改變同一個狀態。LCM 每分鐘讀取一次。
- 服務只有一個生命週期狀態。實例動作在服務為 `running` 或 `failed` 時允許，會取得服務的鎖，並連同實例記入稽核與時間軸（`restart alpha succeeded`）。
- 實例動作之後，狀態依已啟用的實例而定：active 使狀態為 `running`（重新啟動 failed 的實例可讓 `failed` 的服務恢復），failed 使狀態為 `failed`。
- 一次啟用會寫入每個實例的 unit、只切換一次 release，並在一次呼叫中重新啟動所有已啟用的實例，因此它們都執行同一個 release（[Managed 部署](#managed-部署)）。

### 實例的檢查

- 檢查上的 `instance` 會把它綁定到某個實例。操作者已停止的實例，其檢查會被暫停：不執行、不計入健康、讀取為 `unknown` 並設有 `paused`，而且不會出現在 policy 變數 `resource` 中，所以 `auto-deploy` 仍能通過。
- 實例的檢查預設為 critical：一個 bot 掛掉會讓服務變成 `down`。設為 `critical: false` 則改為 `degraded`。
- `GET /api/v1/resources/{name}` 會列出 `service.instances`，包含每個實例的連接埠、狀態、啟用與否、由它自己的檢查得出的健康，以及可用的動作。主控台在概覽中顯示它們（[console.md](console.md#資源詳情)）。

## 靜態內容

有 `publish` 時，每次啟用都會把 release 的 `publish.dir` 複製到發布目錄 `/opt/<name>/www`。主機授權後（`sudo bin/lcm host allow <name> --route PREFIX --publish`），服務的路由會提供這些內容。文件無法選擇其他發布位置，而且當 `host.json` 中的 `route.static` 不是該目錄時，helper 會拒絕 `publish`。

- **順序。** 先寫入新增與變更的檔案，每個都經過暫存檔與 rename，`.html` 檔案除外。`.html` 檔案隨後逐一寫入，所以切換期間載入的頁面不會引用尚不存在的資產。未變動的檔案不動。
- **保留。** 每個發布的檔案，修改時間都設為這次啟用的時間。發布目錄中 release 不含的檔案會被移除，`retain` 目錄之下的除外。`retain` 目錄之下的檔案會保留到它們已有 `retainDays` 天（從最後一個含有它們的 release 起算 `retainDays` 天），所以部署之前已載入的頁面仍找得到它們的資產。
- **發布的內容。** 只有由 root 擁有的目錄與一般檔案。`publish.dir` 中或通往它的路徑上有 symbolic link，會讓啟用失敗。名稱以 `.` 開頭的項目會被略過。適用安裝的上限（200,000 個項目、4 GiB）。
- **失敗。** 寫入時失敗，會在任何東西被切換或重新啟動之前讓啟用失敗；已寫入的檔案會留下但未被引用，尚未被取代的 `.html` 檔案仍是舊的。移除舊檔案失敗時，只會記在部署紀錄中。
- **回復。** 回復會啟用較早的 release，因此會再次發布該 release 的內容。保留目錄中較新的檔案會留到它們的 `retainDays` 期滿。
- **紀錄。** 部署紀錄會記下每次啟用發布了什麼（`published <dir> to /opt/<name>/www: N written, N replaced, ...`）。

沒有 `start` 的 managed 服務是純靜態：它不執行任何程序，它的授權沒有連接埠，helper 也不寫 unit。啟用時會發布內容並切換 `current` link。`start`、`stop` 與 `restart` 為 `unsupported`，狀態與 external 服務一樣是 unknown，而 deploy、rollback 與 backup 的運作與任何 managed 服務相同。

## 來源

`source` 說明新版本從哪裡來，以及如何建置與安裝。

| 欄位 | 預設 | 說明 |
|---|---|---|
| `url` | 必填 | 遠端（`https://`、`ssh://`、`git@host:path`）或本機開發儲存庫的絕對路徑。不得帶有憑證（只允許 ssh 使用者 `git`），也不得指向 LCM 的建置目錄內。 |
| `branch` | 必填 | 未帶 `--version` 的部署所取用的 branch 頂端。 |
| `build`、`install` | 無 | 選用的 `sh -c` 指令，在建置 checkout 中執行，各最多 16 KiB。 |
| `timeout` | `15m` | 每個步驟的時間上限。 |

建置或安裝指令以狀態 75 結束，表示需要操作者處理，並保證它沒有改動任何東西。部署會被記為失敗，代號為 `deploy.needsUpgrade`，並附上輸出的最後一行。仍在執行的服務維持 `running`。Policy 可以測試這個代號，`auto-deploy` 此時不會回復（[policies.md](policies.md#範本)）。LCM 自己的 self-deploy 以狀態 75 表示儲存結構描述變更（[install.md](install.md#self-deploy)）。

### 建置 checkout

LCM 為每個服務在 `<data dir>/work/<name>` 擁有一份 checkout（以 `deploy/` 安裝的主機上為 `/var/lib/lcm/work/<name>`）。文件無法指定它。

- 第一次部署會把 `url` clone 到那裡。已存在的空目錄視為不存在；沒有 `.git` 的非空目錄會被拒絕。
- 之後每次部署都會先把 checkout 的 `origin` 設為 `url`，所以修改 `url` 會在下次部署時切換來源，然後才 fetch。
- 當 checkout 中被追蹤的檔案有未 commit 的變更時，部署或回復會拒絕開始。未被追蹤的檔案（例如建置輸出）不算。
- 有 source 的服務，其 `backup` 與 job 都在建置 checkout 中執行。在第一次部署 clone 它之前，它們會被拒絕。
- 位於 `<data dir>/work/` 內的 `url` 會在文件儲存或驗證時被拒絕：那些 checkout 只會移到 LCM 部署的 commit。`trigger.git` 基於同樣的理由也會拒絕它們（[policies.md](policies.md#範本)）。

### 本機儲存庫

當 `url` 是路徑時，LCM 會像對待遠端一樣 clone 與 fetch 它。它 branch 上的 commit 不必 push 就會被部署，它的工作目錄也絕不會被動到。

- LCM 以它自己的帳號 `lcm` 執行 Git，環境固定，文件無法放寬（沒有 `safe.directory`）。本機儲存庫必須由 `lcm` 擁有：Git 會以 `detected dubious ownership` 拒絕由其他帳號（包含 root）擁有的儲存庫。
- 請為 LCM 使用專用的儲存庫，例如 `sudo -u lcm git init --bare /srv/lcm-repos/<name>.git`（或 `sudo chown -R lcm: <repo>`），並以 `lcm` 身分 commit 或 push 到它（`sudo -u lcm git ...`）。
- `lcm` 必須能到達該儲存庫：每個上層目錄都要讓 `lcm` 可搜尋，檔案可讀取。位於模式為 `0750` 的家目錄之下的儲存庫無法到達（`fatal: repository ... does not exist`）；請放在共用位置，例如 `/srv`。另見 [operations.md](operations.md#疑難排解)。
- clone 或 fetch 失敗時，部署錯誤中會回報 Git 輸出的最後一行（`deployment failed at clone: exit status 128: fatal: ...`）。完整輸出在部署紀錄中。

## 備份與還原

`backup` 有兩種形式。除了 `managed` 以外的每種 adapter 都使用指令形式 `backup: { command, timeout }`；`sources` 對它們會被拒絕。Managed 服務只接受 typed 的 `sources`，所以它的儲存庫不需要任何備份程式碼。

指令形式以 `sh -c` 執行 `command`；服務有 source 時，在建置 checkout 中執行；`timeout` 預設為 `30m`。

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

| 欄位 | 預設 | 說明 |
|---|---|---|
| `sources` | 必填 | 最多 16 個 source；typed 形式。 |
| `mode` | `online` | `stopped` 會在備份期間停止 unit，之後再啟動。 |
| `timeout` | `30m` | 產生備份的程序的時間上限，最多 `2h`。 |
| `keep.daily`、`keep.weekly` | `7`、`4` | 保留（0 到 366 天、0 到 260 週）；見下。 |

Source 路徑是 `/var/lib/<name>` 之下乾淨的相對路徑（不得有 `..`、不得是絕對路徑、不得是 `.`），而且不得重疊。

### 備份如何執行

Deploy helper 以服務自己的帳號，在與其 unit 類似的 sandbox 中啟動一個無特權的 worker。Root 只負責把完成的檔案移到只有 root 能進入的 `<backup.dir>/<name>/<id>/`，寫入記有每個檔案大小與 SHA-256 的 `manifest.json`，並讓整組檔案對服務維持唯讀。LCM 會儲存 manifest 的 checksum。Helper 端的說明見 [host-components.md](host-components.md#deploy-helper)。

| Source | 保存的內容 |
|---|---|
| `files` | 一個內含一般檔案與目錄的 tar。Link、裝置、socket 與 pipe 會被略過並計數（`skipped`）；group 與 other 的寫入位元和特殊模式位元會被移除；不儲存擁有者。 |
| `sqlite` | 一份以 `VACUUM INTO` 產生並以 `quick_check` 檢查的副本；不需要 `sqlite3` 執行檔。`-wal`、`-shm` 與 `-journal` 檔案不屬於副本。 |
| `postgres` | `pg_dump -Fc`。`pg_dump` 必須已安裝且由 root 擁有（`/usr/bin` 或 `/usr/local/bin`），否則備份會被拒絕並附上該訊息。 |
| `mongodb` | `database` 的 `mongodump --gzip` 封存檔，或在 `all: true` 時為除 `local` 以外的每個資料庫（包含 `admin`），並在 `users: true` 時加上 `admin` 的使用者與角色。 |
| `command` | 程式的標準輸出。它會被保存，但 LCM 絕不還原它（沒有還原指令）。 |

MongoDB 的細節：

- 服務 env 檔案或只有 root 能讀的 `/etc/<name>/backup.env` 中的 `MONGODB_URI`，會透過私有的 `--config` 檔案傳給工具，絕不放在它們的引數中。
- `users: true` 會傾印整個實例的 `admin` 資料庫（使用者、角色與 `admin.system.version`），所以只有在該 `mongod` 只服務這個服務時才使用。
- 帶 `all` 的 source 必須是唯一的 `mongodb` source。`all` 與 `users` 需要沒有資料庫路徑的 `MONGODB_URI`。只在 `mongod` 專屬於該服務時才使用 `all`（[host-components.md](host-components.md#deploy-helper)）。
- Online 模式不是跨資料庫的時間點快照。`mode: stopped` 會停止每個實例。

### 保留

每次備份成功後，LCM 會要求 helper 套用 `keep`：最近 `daily` 天與 `weekly` 週（UTC）中，每一天、每一週最新的一組會保留，最新的一組一定保留，其餘移除。無法讀取的組絕不會被移除。備份紀錄（`GET /api/v1/resources/{name}/backups`、主控台分頁 *紀錄*）在它們的組被移除之後，還會保留 `LCM_TIMELINE_RETENTION`（[console.md](console.md#資源詳情)）。

### 還原

`restore` 會把一組備份放回去：`lcm resource action <name> restore [--backup-id <id>]`，省略 `--backup-id` 時使用最新的一組。主控台在備份區段的每一組上都提供它。

1. Helper 依 manifest 驗證每個 artifact，LCM 會送出它記錄的 checksum。
2. 如果 unit 是 active，helper 會停止它。
3. 它把還原將取代的內容複製到一個 `pre-restore-...` 組。
4. 它取代各個 source，並再次啟動 unit。

細節：

- 檔案與 SQLite 資料庫會先解開到目標旁邊，再整個換入。資料庫以 `pg_restore --clean` 或 `mongorestore --drop` 還原，因此資料庫必須已存在。
- `all` 組會還原它所含的每個資料庫，但 `admin`、`config` 與 `local` 除外（`--nsExclude`）：組中的 collection 會被取代，而之後新建的資料庫與 collection 會保留。
- 取代失敗時，會從 pre-restore 副本復原。若這也失敗，unit 會刻意維持停止（`leftStopped`）；請先從 pre-restore 組修復後再啟動它（[host-components.md](host-components.md#deploy-helper)）。
- 否則 LCM 會等 15 秒（針對原本在執行的服務），並檢查 unit 是否 active。若不是，LCM 會還原 pre-restore 組（`ErrRestoreUndone`）。
- 之後若要復原一次成功的還原，請還原結果中指出的 pre-restore 組。
- 還原不會改變服務的生命週期狀態；原本停止的服務仍維持停止。
- LCM 無法判定的結果（回應遺失、helper 仍在執行、被中斷）會記為 `interrupted` 並附上可供查詢的 operation ID。它絕不會被假定為成功。
- 還原是 `disruptive`（與 stop 一樣需要 `acknowledgeImpact`），絕不在群組中執行，也沒有 policy 節點：它會取代資料，是需要人來決定的事。

#### MongoDB 使用者與角色

除非以 `restoreUsers` 要求，否則還原不會動到該實例的 MongoDB 使用者與角色。

- CLI：`--restore-users --confirm <name>`，會印出計畫並詢問，除非帶 `--yes`。API：`{"restoreUsers": true, "confirm": "<name>"}`。在主控台中，它是還原對話框的一個選項，只有含使用者的組才會提供，並需輸入服務名稱確認。
- 它會還原以 `users: true` 儲存之組中的使用者與角色，這會取代該 `mongod` 的每個帳號。URI 的使用者需要 `restore` 角色。
- 該組是由服務自己的帳號寫入的，所以只從服務仍值得信任時製作的組還原使用者；計畫中會註明這一點。
- 此時 pre-restore 副本會含有目前的帳號，LCM 在還原失敗後自己的復原也會一併還原它們。

## 路由

`config` 中選用的 `route` 區段（每種 adapter 都適用）描述主機的 nginx site 如何呈現這個服務（[host-components.md](host-components.md#ingress)）。它不帶任何權限：路由的網域、前綴、連接埠與靜態目錄只來自 `/etc/lcm/host.json` 的 `services.<name>`，而且 root helper 會再次驗證該區段。所有路由路徑都相對於路由的前綴。該區段以嚴格模式解碼：未知欄位是錯誤，並回報在 `spec.config.route` 之下。

沒有 `route` 區段時，路由會把前綴之下的一切代理到服務的連接埠，或提供它的靜態目錄。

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

在 `example.org` 上使用前綴 `/web/` 時，`path: api/` 會提供 `https://example.org/web/api/`，並把它送到 `http://127.0.0.1:<port>/api/`。

### 路由選項

| 欄位 | 預設 | 說明 |
|---|---|---|
| `proxy[].path` | 必填 | 前綴之下的位置；除非 `exact`，否則以 `/` 結尾。最多 32 個項目；各組成部分由字母、數字與 `._-` 組成，且不以 `.` 開頭。 |
| `proxy[].exact` | `false` | 只比對這個路徑本身，而不是它之下的一切。 |
| `proxy[].upstream` | 必填 | 服務上的絕對路徑；除非 `exact`，否則與 `path` 一樣以 `/` 結尾。 |
| `proxy[].bodyLimit` | nginx 預設 | 最大的請求 body（`512k`、`3m`），最多 `64m`。 |
| `proxy[].cookiePath` | `false` | 把回應中的 cookie 路徑 `/` 改寫為前綴。 |
| `proxy[].websocket` | `false` | 讓連線升級直接通過，不做緩衝。 |
| `proxy[].timeout` | nginx 預設 | 讀取與傳送的逾時（`75s`、`5m`），最多 `1h`。 |
| `proxy[].category` | `api` | `api`、`auth`、`upload`、`socket`、`health` 或 `static`。為 security 元件的 hook 命名該位置（[security.md](security.md#概觀)）。 |
| `static.spa` | `false` | 未知路徑回應 `index.html`，而不是 404。 |
| `static.notFound` | 無 | 以 404 提供的頁面，相對於靜態目錄。 |
| `static.immutable` | 無 | 快取一年的目錄（`assets/`）；它們絕不退回到 `index.html`。最多 16 個。 |
| `static.downloads` | 無 | 以附件形式提供的檔案，使用一份短允許清單中的固定 `type`（`application/vnd.android.package-archive`、`application/zip`、`application/pdf`、`application/gzip`、`application/json`、`application/octet-stream`、`application/x-tar`、`text/csv`、`text/plain`）。最多 16 個。 |
| `redirects[]` | 無 | `from`（前綴之下）到 `to`（從前綴的根起算；`/` 就是前綴）與 `code`：預設 `301`，也可用 `302`、`307`、`308`。最多 32 個。 |
| `headers.csp` | 無 | 使用 CSP 語法的嚴格子集的 Content-Security-Policy：可列印 ASCII 的 directive，關鍵字加引號或使用純來源；不得有 `"`、`\`、`$`、大括號或換行；最多 4096 個字元與 64 個 directive。 |
| `headers.cspReportOnly` | `false` | 以 `Content-Security-Policy-Report-Only` 送出。 |

`proxy` 的位置優先於靜態目錄。`static` 需要授權中有靜態目錄，`proxy` 項目需要授權中有連接埠，而且位置不得與其他路由衝突。

### 套用路由

當文件被儲存、還原或從 Git 同步，且它的 `route` 與上次記錄的結果不同時，LCM 會在背景把該區段送給 deploy helper（`ingress.apply`）。移除該區段時會送出「無選項」，讓主機丟棄它們。LCM 也會在每次啟動時，對上次結果不是 `applied` 的路由送出一次。Helper 會渲染整個 site、以 nginx 測試並重新載入，否則把先前的 site 放回去（[host-components.md](host-components.md#ingress)）。

- 每次送出前，都會先把它的 operation ID 記在時間軸上，所以遺失的回應可以由 helper 的 ledger 判定。無法確認的結果維持 `unknown`，絕不當作成功。
- 當 helper 回應 `busy`（另一個 nginx site 變更持有它的鎖；helper 已經等了 30 秒），LCM 會在 5、15 與 30 秒之後再問，每次使用新的 operation ID。busy 的回應沒有改變任何東西。只有第四次嘗試也是 busy 時，結果才是 `failed`。
- 每次路由送出都會寫一筆稽核項目（`service.apply-route`）。
- 由主機決定：拒絕（`host.json` 中沒有授權路由、site 從未安裝、位置衝突）或套用失敗，都絕不會讓文件的寫入被拒絕。

結果會出現在資源詳細資料的 `service.route`，以及服務概覽的 *路由* 面板，並附上 helper 的訊息，以及它是否與目前的區段有關（[console.md](console.md#資源詳情)）。

| 狀態 | 說明 |
|---|---|
| `applied` | Helper 已套用 site。`changes` 為空表示它本來就是最新的。 |
| `refused` | 主機沒有授權路由所需的東西，或拒絕了這項變更。 |
| `failed` | nginx 拒絕了 site，或探測失敗；先前的 site 已被放回。 |
| `unknown` | 回應遺失，ledger 也無法確認結果。 |
| `skipped` | 沒有送出任何東西：未安裝 deploy helper，或 `components.ingress` 關閉。 |
| `pending` | 請求正在傳送中，或 LCM 在記錄結果之前停止。 |

`dropped` 列出已儲存、但已不符合 `host.json` 的其他服務的選項（例如某個授權失去了它的連接埠）。Site 會略過它們，這些路由在選項再次送出之前使用預設值。主機元件檢視會顯示同一份清單。

在主機上修好原因之後（例如 `sudo bin/lcm host allow web --route /web/`），執行 `apply-route` 動作：`lcm resource action web apply-route`，或主控台按鈕 *重新套用路由*。它會再次送出該區段，只有在服務有 `route` 區段且 helper 可呼叫時才提供，而且路由沒有被套用時會失敗。重新啟動 LCM 也會重試。

## 生命週期狀態與動作

生命週期狀態是 LCM 對服務做了什麼；健康是檢查觀測到什麼。主控台會並排顯示兩者。

| 狀態 | 說明 |
|---|---|
| `registered` | 已知，但從未對它動作。 |
| `deploying`、`updating`、`rolling_back` | 有動作正在執行：第一次部署、覆蓋在執行中服務上的部署、回復。 |
| `running`、`stopped` | 上一個動作的結果，由對帳保持正確。 |
| `failed` | 動作失敗而且程序沒有在執行，或部署失敗。維持到有動作或操作者改變它為止。 |

| 動作 | 允許的起始狀態 | 需要 | 作用 |
|---|---|---|---|
| `start` | registered、stopped、failed | runtime 的 start | 啟動程序。 |
| `stop` | registered、running、failed | runtime 的 stop | 停止它。 |
| `restart` | running、stopped、failed | runtime 的 restart | 重新啟動，或在 inactive 時啟動。 |
| `deploy` | registered、running、stopped、failed | `source` | 建置並安裝一個版本（[部署步驟](#部署步驟)）。 |
| `rollback` | running、stopped、failed | `source` 與先前一次成功的部署 | 與 deploy 相同，但目標是前一個成功的 commit，且不 fetch（缺少的 checkout 會被 clone）。Managed 服務會先嘗試切換回已安裝的 release（[Managed 部署](#managed-部署)）。 |
| `backup` | registered、running、stopped、failed | `backup` | 執行指令（服務有 source 時在建置 checkout 中執行）；managed 服務執行 typed 備份與它的保留。 |
| `restore` | registered、running、stopped、failed | 含可還原 source 的 typed `backup` | 還原一組備份（`--backup-id`，省略時用最新的）。 |
| `run-job` | registered、running、stopped、failed | `jobs` | 執行指名的 job。 |
| `apply-route` | registered、running、stopped、failed | `route` 與可呼叫的 deploy helper | 再次把路由送給 helper；狀態不變。 |

以 `lcm resource action <service> <action> [--version <commit>] [--job <job>] [--backup-id <id>] [--instance <name>] [--restore-users --confirm <name>] [--dry-run] [--wait]` 或 `POST /api/v1/resources/{resource}/actions/{action}` 執行動作，後者回應 202，並附上 id 供 `GET /api/v1/actions/{id}` 查詢。

- 每個動作都會取得鎖 `resource:<name>`，所以同一個服務上的動作絕不重疊，並寫入一筆稽核項目與一筆時間軸項目。
- 動作在執行期間，每隔 `LCM_LOCK_TTL` 的三分之一續約一次它的鎖，所以 TTL 只限制當掉的程序留下的鎖，而不限制動作的長度。
- Runtime 完成工作後，即使請求被取消，新的狀態仍會被記錄。
- Managed 服務的 `start`、`stop` 或 `restart`，若 helper 在改變任何東西之前就拒絕（`refused`、`not_found`、`busy`；例如第一次部署之前，沒有 unit 存在時：「先部署這個服務」），狀態不會改變。
- `?dryRun=true`（主控台在開啟動作對話框時執行）會回傳步驟與影響，不加鎖也不改變任何東西。
- 對於被其他資源依賴、或需經由它來控制的服務，`stop`、`restart`、`deploy`、`rollback`、`restore` 與 `run-job` 需要 `acknowledgeImpact`（[resources.md](resources.md#關聯與影響)）。
- 建置、安裝、備份與 job 指令以 `sh -c` 執行。步驟逾時預設為 15 分鐘（`source.timeout`）與 30 分鐘（備份與 job 的 `timeout`）。

資源詳細資料會列出每個動作是否可用，並附上原因：

| 原因 | 說明 |
|---|---|
| `notConfigured` | 服務沒有對應的 `source`、`backup`、`jobs` 或 `route`；主控台會隱藏按鈕。 |
| `unsupported` | Runtime 無法執行它。 |
| `helperUnavailable` | 沒有 deploy helper 的 managed 服務（[沒有 helper 時](#沒有-helper-時)）。 |
| `invalidState` | 目前的狀態不允許。 |
| `notManaged` | 服務已 retired。 |
| `busy` | 另一個動作持有鎖；主控台會停用按鈕並顯示原因。 |

標示為可用的回復仍可能找不到目標；以 dry run 為準。

### 部署步驟

1. 當建置 checkout 不存在時，把 `url` clone 進去。否則，若被追蹤的檔案有變更就拒絕，把 `origin` 設為 `url`，並執行 `git fetch --prune`。
2. 解析版本：`--version`，或 branch 的頂端。
3. `git checkout --detach`。
4. 執行 `build`，然後 `install`。
5. 重新啟動。runtime 無法重新啟動時會略過這一步，所以 `install` 必須讓新版本生效。

Managed 服務在 checkout 之後執行 helper 的步驟（[Managed 部署](#managed-部署)）。

### 階段

Retire 是管理階段，不是生命週期狀態（[resources.md](resources.md#身分與階段)）。

- 在暫態期間，`retire` 會被拒絕。
- 當 runtime 能停止時，`running` 或 `failed` 的服務會先被停止；停止失敗會中止 retire。當 runtime 無法停止它時，服務在狀態不變（例如 `running`）的情況下被 retire，因為 LCM 絕不記錄它沒做過的變化。
- 當其他資源依賴該服務時，retire 需要 `acknowledgeImpact`。
- Retired 的服務保留它最後的狀態、不接受任何動作，而且它的檢查會停止。`resume` 會讓它回到 managed，並依 runtime 重新計算狀態。
- `unmanage` 需要服務已 retired、狀態為 `registered`、`stopped` 或 `failed`，且沒有動作在執行。以 `running` 狀態被 retire 的服務，必須先 resume、停止（以動作停止，或在 LCM 之外停止，讓對帳記錄為 `failed`）、再 retire，然後才能 unmanage。

### 對帳

啟動時以及每分鐘，LCM 都會把每個狀態與 runtime 回報的比對，並修正已不可能為真的部分。它也會記錄每個實例的狀態，並據此暫停已停止實例的檢查。

- Runtime 為 inactive 或 failed 的 `running` 會變成 `failed`。
- `registered` 或 `stopped` 在 runtime 為 active 時變成 `running`，在回報 failed 時變成 `failed`。
- 沒有動作在執行的暫態（程序在動作途中死掉）會變成 `running` 或 `failed`。
- `failed` 不動，未知的 runtime 狀態（external 服務）不會改變任何東西，retired 的服務會被略過。
- 修正會以 `reconcile` 出現在時間軸上。
- 對 managed 服務來說，對帳是透過 `sudo` 對 deploy helper 的一次 `status` 呼叫，因此主機的 auth log 中，每個 managed 服務每分鐘有一筆記錄。

## 部署

每次 `deploy` 與 `rollback` 都會寫入一筆附有紀錄的部署記錄（`GET /api/v1/resources/{resource}/deployments`）。部署以資源名稱為鍵，所以會跨 incarnation 延續（[resources.md](resources.md#身分與階段)）。

### Managed 部署

LCM 以 `lcm` 身分 fetch 並 detach 它自己的 checkout 之後（不變），其餘由 deploy helper 完成。LCM 自己既不執行 `build`，也不重新啟動。

1. `build`：helper 複製 checkout，確認它的 `HEAD` 就是該 commit，並以建置帳號 `lcmb-<name>` 在它的 sandbox 中執行 `source.build`，`PATH` 中有 `runtime`（dry run 的步驟 `step.helperBuild`）。
2. `install`：該次建置的 `artifact` 成為新的 release（`step.helperInstall`）。
3. `activate`：`migrate` 以服務帳號在新 release 中執行，發布[靜態內容](#靜態內容)，然後切換 `current`、寫入 unit 並重新啟動服務。超出 `keepReleases` 的 release 會被移除（`step.helperActivate`，純靜態服務則為 `step.helperPublish`）。部署紀錄以 `installed release <id>` 結尾。

有[實例](#實例)時，啟用會送出每個實例解析後的 `start` 與 `limits`。

- Helper 寫入每個實例的 unit，並只切換一次 `current`。有 unit 驗證或載入失敗時，會放回所有 unit 與 link。
- 然後它在任何東西啟動之前，停止並停用已不在文件中的實例的 unit，以及已轉為實例的服務原本單一的 `<name>.service`。它會啟用新的實例、在一次呼叫中重新啟動每個已啟用的實例，並移除孤立的 unit 檔案。
- 操作者已停止的實例會得到它新的 unit，但維持停止。
- 部署紀錄中每個實例有一行（`instance alpha restarted`、`instance log-archive kept stopped (stopped with --instance)`、`removed unit bots.service`）。
- 重新啟動失敗時，release 仍是目前的：服務為 `failed`，而 `auto-deploy` 之類的 policy 會把所有實例一起回復。

#### Durable intent 與遺失的回應

- 每次 helper 呼叫都有全新的 operation ID，在請求送出之前，就已寫入執行中部署的紀錄（`deploy helper <op> operation <id>`）。Helper 自己的輸出接在後面，以 `  | ` 縮排。
- 逾時或回應遺失後，LCM 會用該 ID 查詢 helper 的 ledger。記錄為成功的會讓部署繼續，記錄為失敗的會讓部署失敗。仍在執行、被中斷或查詢不到的 operation，會讓部署以 `outcome unknown, query <id>` 失敗。它絕不會被假定為成功。Ledger 不認得的 ID 表示它沒有被執行。

#### 失敗

- 被拒絕（`refused`、`busy`、`not_found`）或失敗的 operation 會以 helper 的訊息讓部署失敗。
- 當 helper 可能已改變服務時，服務會被留在 `failed`：結果不明，或 `activate` 在切換 release 之後、後續步驟失敗。紀錄會註明這一點。沒有自動切換回去；回復或 policy 才會這麼做。
- 當 helper 確定沒有改變任何東西時（checkout、`build` 或 `install` 失敗，或 `activate` 在切換之前就被拒絕或失敗，例如在 `migrate` 中），狀態依 runtime 的狀態而定：服務在執行時為 `running`，否則為 `failed`。
- Dry run 或動作請求的預先檢查收到 helper 錯誤時，`refused`、`not_found` 與 `disabled`（主機設定沒有啟用該元件，例如路由需要的 `components.ingress`）回應 409 `precondition_failed`，`busy` 回應 409 `conflict`，失敗或結果不明的 operation 回應 502 `bad_gateway`，並附上 helper 的訊息。
- Managed 的 `deploy` dry run 會向 helper 問一個唯讀的問題（`releases`），所以管理員尚未授權的服務，在 dry run 中就會像實際動作一樣被拒絕。

#### 回復

不重新建置的回復，會在 helper 仍保留該 release、而且它的 manifest 具有目前的 `artifact` 與 `runtime` 時，啟用目標部署所記錄的 release（否則是由目標 commit 建置的最新已安裝 release）（`step.helperActivatePrevious`）。否則它會重新建置該 commit。

- 舊 release 以文件目前的 `start`、`startArgs`、`runtime`、`publish` 與 `limits` 啟動，而不是它當初部署時的設定，而且它的靜態內容會再次發布。
- 回復絕不執行 `migrate`。較新的 release 已遷移的資料維持原樣，所以 migration 必須保持與前一個 release 相容，否則就要從備份還原。

#### LCM 的重新啟動

LCM 停止時正在執行的部署會被結束為 `interrupted`。它的錯誤會指出 ledger 對最後一次 helper operation 的記錄，例如 `deploy helper build operation <id> succeeded`、`was not carried out: the helper has no record of it` 或 `outcome unknown, query <id>`。

當 ledger 證明最後一個 operation 是該部署成功的 `activate` 時，部署會以 `succeeded` 結束。它的紀錄會註明結果是由 ledger 確認的，並以 `installed release <id>` 結尾，這是回復與下一次部署會讀取的內容。之後對帳會從 helper 的狀態取得狀態。

## 健康檢查

檢查對每種資源類型都適用相同的規則。LCM 自己以各自的間隔輪詢每個檢查；只有 heartbeat 與告警是從外部推送進來的。

| 欄位 | 預設 | 說明 |
|---|---|---|
| `name` | 必填 | 在資源上唯一；小寫字母、數字與 `-`。 |
| `type` | 必填 | 下列類型之一。 |
| `interval` | `30s` | 兩次執行的間隔；至少 `1s`。 |
| `timeout` | `5s` | 單次執行的時間上限；必須短於間隔。 |
| `threshold` | `1` | 改變狀態（上升或下降）所需的連續結果數（1 到 100）。設為 2 或 3 可抑制偶發的瞬間波動。 |
| `critical` | `true` | 失敗的 critical 檢查會讓資源 `down`；非 critical 的檢查則讓它 `degraded`。 |
| `instance` | 無 | 有實例的 managed 服務：該檢查所屬的實例；當操作者讓它維持停止時會暫停。 |
| `props` | | 該檢查類型的 props。 |

| 類型 | Props | 通過條件 |
|---|---|---|
| `http` | `url`、`method`（預設 `GET`）、`expectStatus`（狀態碼清單，預設 200 到 399）、`bodyContains`、`headers`、`insecureSkipVerify` | 狀態被接受且 body 含有該文字。不跟隨重新導向。 |
| `tcp` | `address` | 連線可以開啟。 |
| `tls` | `host`、`port`（443）、`serverName`（預設 `host`）、`minValidity`（Go duration，預設 `504h` = 21 天，至少 `1h`） | 提供的憑證鏈到系統根憑證、符合 `serverName`，且至少還有 `minValidity` 的有效期。訊息會說明剩餘天數與 `notAfter` 日期，或驗證錯誤。 |
| `systemd` | `unit`、`scope` | Unit 為 active。 |
| `docker` | `container` | 容器在執行，且在定義了 healthcheck 時為 healthy。 |
| `command` | `command`（argv，不經 shell）、`expectExit`（預設 0） | 結束碼相符。 |
| `heartbeat` | `grace` | `POST /api/v1/heartbeats/{resource}/{check}` 在間隔加 grace 之內到達。 |
| `prometheus` | `url`、`query`、`op`（`>`、`>=`、`<`、`<=`、`==`、`!=`）、`threshold` | 即時查詢滿足比較條件。 |

- 檢查的健康：有 critical 檢查 down 則為 `down`，否則有非 critical 檢查 down 則為 `degraded`，否則在每個 critical 檢查都有第一筆結果之前為 `unknown`，其餘為 `healthy`。暫停的檢查不計入。
- 對機器與路由器，檢查的健康會與原生健康合併（[resources.md](resources.md#狀態與健康)）。
- 重新啟動後，比間隔的兩倍還舊的狀態會讀為 unknown，直到新的結果到達。
- 每次執行都會儲存一則簡短訊息（`status 200`、`unit is inactive`、`exit code 0` 或錯誤）。成為 `check.changed` 與 `health.changed` signal 與時間軸項目的是狀態變化，而不是每一次執行。
- 原始結果保留 7 天，一分鐘彙總保留 90 天（`LCM_MONITOR_RAW_RETENTION`、`LCM_MONITOR_ROLLUP_RETENTION`）。主控台的延遲圖表與可用率數字就讀取它們（[operations.md](operations.md#設定)）。

### 來自其他 monitor 的告警

`POST /api/v1/hooks/alerts/{source}` 接受 Alertmanager 與一種通用的 JSON 格式（payload 由 `internal/monitor/alert` 解析）。這些傳送端請使用 `ingest` token。

- 告警的資源來自 `LCM_ALERT_RESOURCE_LABELS`（預設 `lcm_resource`、`resource`、`lcm_service`、`service`）所列的第一個告警 label。任何資源類型都可以接收告警。
- 正在觸發的告警會顯示在資源上，並成為 policy 可以反應的 `alert` signal。

## 服務輸出

控制台可以顯示本機服務自己印出的最後幾行，用來查出檢查為什麼失敗。內容只在按下按鈕時讀取，不會持續追蹤，LCM 也只處理這段文字，不保存任何東西。

| Runtime | 來源 | 讀取方式 |
|---|---|---|
| `systemd`、`user` scope | `journal` | 以 `lcm` 帳號執行 `journalctl --user -u <unit> -n N -o short-iso --no-pager` |
| `systemd`、`system` scope | `journal` | 經由 deploy helper，單元必須列在 `components.journal` |
| `docker` | `docker` | `docker logs --tail N --timestamps <container>` |
| `compose` | `compose` | `docker compose -p <project> -f <file> logs --no-color --tail N --timestamps` |
| 有行程的 `managed` | `journal` | 經由 deploy helper，讀取該服務的單元（沒有指定實例時，所有實例一起讀） |
| `command`、`external`、靜態內容 | 無 | 拒絕：LCM 沒有可讀取的輸出 |

- `GET /api/v1/resources/{resource}/output?lines=N[&instance=NAME]`（[api.md](api.md#資源與操作)）需要 admin token。`lines` 為 1 到 500（預設 200）。回應包含 `source`、`lines` 與 `truncated`；來源有寫時間戳記的行會保留它。
- 回應有上限：單行最多 2000 位元組，所有行合計最多 96 KiB（先捨棄最舊的行），一次讀取最多執行 30 秒。控制字元與跳脫序列會被移除。`truncated` 表示有內容被截斷或省略。沒有追蹤模式，也不能依時間範圍搜尋。
- 這段文字是服務自己的內容，會原樣顯示，可能含有機密。LCM 不儲存它，也不會寫入自己的日誌、錯誤或稽核項目。稽核日誌記錄 `service.output`：誰讀取了哪個資源、要求與回傳的行數，以及來源。
- 傳給指令的名稱只來自已驗證的 runtime 設定，文件無法加入參數。
- Docker 與 user scope 的 journal 不需要資源原有授權以外的授權：`lcm` 帳號在 `docker` 群組，或使用者自己的單元（[resources.md](resources.md#管理項目)，項目 `output`）。
- LCM 沒有部署的 system scope 單元需要 root 授權，因為 `lcm` 不能直接讀 journal。`sudo bin/lcm host journal <unit>` 會把該單元列入 `components.journal`（[host-components.md](host-components.md#journal-grants)）。沒有授權時，讀取回應 409 並附上這個指令，資源的「設定」分頁也會以同一個指令顯示「讀取服務輸出」項目為 waiting。
- Managed 服務只需要它的 `run` 授權。

控制台在服務的「紀錄」分頁顯示這個區塊，並從概覽中失敗的檢查連到它（[console.md](console.md#紀錄分頁)）。檢查失敗時先讀輸出，再參考 [operations.md](operations.md#疑難排解)。

## 時間軸

每個資源名稱都有一條時間軸，由做出該變更的元件寫入。對服務來說，它包含：

- `config.changed`：文件版本與階段變更。
- `lifecycle.changed`、`deployment`、`action`、`backup`、`job`。
- `check.changed`、`health.changed`、`alert`。

時間軸以名稱為鍵，所以會跨 incarnation 延續（[resources.md](resources.md#身分與階段)）。它是給人看的紀錄，保留 `LCM_TIMELINE_RETENTION`；稽核紀錄才是誰做了什麼的紀錄。主控台在哪裡顯示它：[console.md](console.md#紀錄)。
