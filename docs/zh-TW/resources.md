[English](../resources.md) | 繁體中文

# 資源

LCM 管理的一切都是 `Resource`：軟體服務、本機機器或網路路由器。身分、labels、版本化文件、管理階段、檢查、健康狀態、關聯、Git 擁有權、稽核與歷史對每種類型的運作方式都相同，本頁說明這套共用模型。各類型專屬的欄位與行為見 [services.md](services.md)、[machines.md](machines.md) 與 [routers.md](routers.md)。主控台的操作見 [console.md](console.md#資源) 與 [console.md](console.md#資源詳情)。

## 文件

資源是 kind 為 `Resource` 的 `lcm/v2` 文件。伺服器嚴格驗證：未知欄位會被拒絕，每個問題都會附上路徑回報（`lcm validate`、`POST /api/v1/validate`）。

```yaml
apiVersion: lcm/v2
kind: Resource
metadata:
  name: web                      # lowercase letters, digits and '-'
  labels: { tier: frontend }     # matched by trigger.signal and group selectors
spec:
  type: service                  # service | machine | router
  adapter: systemd               # allowed values depend on type (table below)
  config: { unit: web.service }  # strict, typed by type and adapter; unknown fields are refused
  checks:                        # any type: http, tcp, tls, systemd, docker, command, heartbeat, prometheus
    - { name: http, type: http, props: { url: http://127.0.0.1:8080/health } }
  relations:
    - { type: dependsOn, target: db }
    - { type: runsOn, target: workstation }
```

| 欄位 | 型別 | 預設 | 說明 |
|---|---|---|---|
| `apiVersion` | string | 必填 | 一律為 `lcm/v2`。`lcm/v1` 文件會被拒絕，並提示改用 `lcm convert`（[policies.md](policies.md#轉換-lcmv1-文件)）。 |
| `kind` | string | 必填 | `Resource`。Policy 與 Module 也是 `lcm/v2`（[policies.md](policies.md#概觀)）。 |
| `metadata.name` | string | 必填 | 1 到 63 個小寫字母、數字或 `-`，以字母開頭，不以 `-` 結尾。在未處於 unmanaged 的資源之間必須唯一。 |
| `metadata.labels` | map | 無 | Key：字母、數字、`.`、`_`、`/`、`-`，最多 63 個字元。Value：最多 255 個字元。供 `trigger.signal` 與群組選擇器比對。 |
| `metadata.annotations` | map | 無 | 給 LCM 周邊工具使用的資料，引擎會忽略。Key 最多 253 個字元，所有 key 與 value 合計最多 64 KiB。主控台會讀取 `lcm.dev/dashboard-url`（見 [services.md](services.md#文件)）。 |
| `spec.type` | string | 必填 | `service`、`machine` 或 `router`。不可變更：請 unmanage 該資源後另建新的。 |
| `spec.adapter` | string | 必填 | 允許的值依類型而定（見下）。不可變更。 |
| `spec.connection` | string | 無 | 主機設定中的連線名稱。需要連線的類型必填，其他類型不可使用（[連線](#連線)）。 |
| `spec.config` | map | 必填 | 依類型與 adapter 定型，嚴格驗證。欄位見各類型頁面。 |
| `spec.checks` | list | 無 | 健康檢查；任何類型都可以有（[services.md](services.md#健康檢查)）。 |
| `spec.relations` | list | 無 | 與其他資源的關聯，最多 100 筆（[關聯與影響](#關聯與影響)）。 |

| 類型 | Adapter | `connection` | `config` |
|---|---|---|---|
| `service` | `systemd`、`docker`、`compose`、`command`、`external`、`managed` | 不允許 | Adapter 的 runtime 欄位、`source`、`backup`、`jobs`、`route`，`managed` 另有建置與發行欄位（[services.md](services.md#文件)）。 |
| `machine` | `local` | 不允許 | `interval`、`staleAfter`、`filesystems`、`interfaces`、`units`、`journal`、`thresholds`（[machines.md](machines.md#註冊與設定)）。 |
| `router` | `xiaomi` | 必填 | `interval`、`staleAfter`、`thresholds`（[routers.md](routers.md#文件)）。 |

`GET /api/v1/resource-types` 會列出各類型、其 adapter、`needsConnection` 與每個類型的動作。主控台的表單由它產生，驗證則一律以伺服器為準。

## 加入資源

主控台精靈（[console.md](console.md#加入資源)）與 `lcm add`（[cli.md](cli.md#lcm-add)）共用同一份計畫。一份簡短的草稿會變成 Resource 文件，LCM 列出文件需要主機提供哪些管理項目，以及補齊缺少授權的那一行指令。整個流程本身不授予任何權限：計畫只讀取，指令只是給管理者以 root 執行的文字。

| 種類 | 文件 | 要填的內容 |
|---|---|---|
| `managed` | 由 deploy helper 建置並執行的[受管服務](services.md#managed-服務) | 名稱、repository、建置指令、啟動檔（或要發布的目錄）、連接埠；可選分支、artifact 目錄、runtime、健康檢查網址、對外路由、備份路徑。 |
| `existing` | 已在 `systemd` 或 `docker` 下執行的服務 | 名稱、unit（與 scope）或 container；可選健康檢查網址、連接埠與對外路由。 |
| `external` | LCM 只監看的服務 | 名稱，以及要檢查的 HTTP 網址或 `host:port`；可選連接埠與對外路由。 |
| `machine` | 本機[機器](machines.md)，或加上 `remote` 時的另一台 Linux 機器（[遠端機器](machines.md#遠端機器)） | 名稱；可選要監看的 unit、journal 收集。 |
| `router` | [路由器](routers.md) | 名稱與連線（預設為同名）。 |

`POST /api/v1/onboarding/plan`（CLI：`lcm add --dry-run`）接收草稿，回傳文件內容、儲存時會執行的檢查、每個項目的狀態與指令。建立資源仍是一般的 `POST /api/v1/resources`，和其他建立動作一樣會稽核。文件以兩個 annotation 記下當初的要求：`lcm.dev/management-items`（選了哪些可選項目）與 `lcm.dev/host-grant`（要求的連接埠、runtime 與路由），之後可以重新計算計畫。它們只是要求，不是權限。

### 管理項目

| 項目 | 種類 | 讓 LCM 能做什麼 | 主機上需要什麼 |
|---|---|---|---|
| `monitor` | 全部 | 執行檢查與觀測 | 不需要；路由器需要它的連線列出該資源。 |
| `run` | managed | 啟動、停止、重新啟動 | `host.json` 中有帶連接埠的 `services.<name>`，以及 `components.deploy`。 |
| `deploy` | managed | 從原始碼建置與發行 | 同一個項目，且包含文件指定的 runtime；`components.deploy`。 |
| `backup` | 有 `backup` 的 managed | 備份與還原資料 | 同一個項目；`components.deploy` 與 `backup.dir`。 |
| `route` | 服務 | 發布到主機 nginx 站台的某個路徑 | 項目中的 `route`（LCM 不負責執行的服務：`external` 與它的連接埠），以及 `components.ingress`。 |
| `control` | existing | 啟動、停止、重新啟動 | systemd system scope：sudoers 規則。Docker：`lcm` 帳號在 `docker` 群組。LCM 兩者都讀不到。 |
| `security`、`power` | machine | 資安監控；重新開機與關機 | `components.security`；`components.machinePower` 與 `LCM_MACHINE_POWER`。遠端機器只提供 `security`，由它的加入指令授予。 |
| `maintenance` | machine | 維護模式 | 不需要。 |
| `reboot` | router | 透過路由器重新開機 | 連線的 `allowActions` 列出 `reboot`。 |

項目處於下列其中一種狀態：

| 狀態 | 意義 |
|---|---|
| `notRequired` | 不需要主機提供任何東西。 |
| `granted` | 主機已開放。 |
| `waiting` | 需要，但主機尚未開放。計畫會顯示做法。 |
| `off` | 不需要，也沒有開放。 |
| `unused` | 主機有開放，但資源沒有使用。請檢視：授權可以縮小。 |
| `manual` | LCM 讀不到的主機設定（sudoers 規則、docker 群組）。計畫只說明，不產生指令。 |
| `unknown` | 讀不到主機設定。 |

### 主機授權

LCM 以自己的非特權帳號執行，並以 root helper 使用的檢查讀取 `/etc/lcm/host.json`（由 root 擁有、其他人不可寫入、不是 symlink）；路徑由 `LCM_HOST_CONFIG` 決定（[operations.md](operations.md#檔案機密與程式)）。當 `services.<name>` 的項目包含該項目所需，且它依賴的元件已啟用時，該項目為 `granted`。helper 仍是最終依據，會再次檢查每個請求。讀不到檔案時，項目為 `unknown`，計畫仍會顯示指令。

- 指令是在已審查的建置上執行的 `sudo bin/lcm host allow <name> ...`（[host-components.md](host-components.md#service-grants)）。`host allow` 會取代整個項目，所以指令會重複現有項目的所有內容再加上缺少的部分；`changes` 清單說明新增了什麼。指令已做 shell 引號處理，解析回來正好是它描述的授權。
- 其他服務已佔用的連接埠、未知的 runtime，或 `host.json` 的其他規則，會在執行指令前就列為計畫的問題。
- 縮小授權就是同一個指令少掉該項目的旗標；資源的授權檢視會為 `route` 與 `deploy` 顯示它。要收回 `run` 或 `backup`，需要從 `host.json` 移除 `services.<name>` 並執行 `sudo bin/lcm host apply`。
- 元件（`deploy`、`ingress`、`backup.dir`、`security`、`machinePower`）在 `host.json` 啟用並以 `host apply` 安裝，不是用 `host allow`。需要的項目若其元件未啟用，會維持 `waiting` 並指出元件。
- 遠端機器的項目（`monitor`、`security`）來自它的 agent，與 `host.json` 無關：在 agent 帶著該項目加入並回報之前都是 `waiting`，計畫也沒有指令。加入指令來自機器建立後建立的登記（[machines.md](machines.md#加入流程)）。
- 路由器需要先有連線（[連線](#連線)）。計畫會顯示要加入或修改連線檔案的 YAML、儲存密碼 secret 的指令（密碼由管理者自己輸入，不會經過 LCM 的 API 或記錄），以及讓 LCM 重新讀取檔案的重新啟動指令。連線允許該路由器之前，儲存會被拒絕。

`GET /api/v1/resources/{resource}/grants` 對已儲存的資源回傳同樣的項目，依它的文件與 annotation 推導。主控台會在資源頁顯示（[console.md](console.md#資源詳情)），並在項目為 `waiting` 時定期更新。

## 版本

文件有版本。`PUT` 需要帶有目前版本的 `If-Match`，不符時回應 409。還原舊版本會建立新版本。

- 舊版本依 incarnation 以 `LCM_VERSION_RETENTION_KEEP` 清理（[operations.md](operations.md#設定)）。目前版本與設定同步最後套用的版本不會被清理。
- 已被清理的版本無法再讀取或還原。
- 套用、驗證、匯出與 Git 擁有權依照 [policy-as-code](policies.md#policy-as-code)。

## 身分與階段

資源有不可變的 ID 與名稱。名稱指向目前有效的資源；ID 指向它的某一個 incarnation，包含已封存的。

| 階段 | 說明 | 下一步 |
|---|---|---|
| `managed` | 受觀測與控制。 | `retired` |
| `retired` | 停止觀測、檢查與控制；紀錄保留。 | `managed`（恢復）或 `unmanaged` |
| `unmanaged` | 已封存且唯讀。名稱可再使用。 | 無 |

- 以 `POST /api/v1/resources/{resource}/phase`（`{phase, version, reason}`）或 `lcm resource retire|resume|unmanage <name>` 變更階段。
- Unmanage 需要資源已 retired，且沒有設定來源擁有它。各類型另有條件：有未結束的 operation 會擋下，執行中的服務也會（[services.md](services.md#階段)）。
- 封存的資源以 `GET /api/v1/resource-archives?type=` 列出。

### Incarnation

- 任何 incarnation（包含封存的）都能在讀取資源名稱的地方以 `@<id>` 指定，例如 `lcm get resources @<id>`。`@<id>` 以名稱為鍵的歷史（時間軸、部署）就是該名稱的歷史。
- 寫入（儲存、還原、階段、動作、observe、維護、operation）需要目前有效的 incarnation。對封存的資源操作會回應 409 `precondition_failed`。
- 再次建立同名資源會開始新的 incarnation：新的 ID、版本 1，以及另一份以 ID 為鍵的歷史。
- 時間軸、部署、檢查結果與告警以名稱為鍵，跨 incarnation 隨名稱延續。機器與路由器的快照、分鐘資料點、事件與 operation 以不可變的 ID 為鍵。

## 狀態與健康

每個資源回報四個維度：`phase`、`state`、`health` 與 `operation`。

| 維度 | 值 |
|---|---|
| `phase` | `managed`、`retired`、`unmanaged` |
| 服務的 `state` | `registered`、`deploying`、`running`、`updating`、`rolling_back`、`stopped`、`failed`（[services.md](services.md#生命週期狀態與動作)） |
| 機器或路由器的 `state` | `online`、`offline`、`unknown`，依觀測資料的新鮮度判定。只有路由器會回報 `offline`，而且需要有新鮮的無法連線證據。 |
| `health` | `healthy`、`degraded`、`down`、`unknown`，並附 `reasons` |
| `operation` | 結果仍未結束的 durable operation（若有）（[Operation](#operation)）。 |

Monitor 會把資源的檢查與該類型的原生健康（機器門檻、路由器門檻與可連線性）合併，取最差的一個：`down` > `degraded` > `unknown` > `healthy`。

- 既沒有檢查也沒有原生輸入的資源是 `unknown`。
- Retire 或 unmanage 資源會立刻移除它的檢查、原生輸入與健康狀態，不發出 signal。
- 每次合併後的變化都是一個 `health.changed` signal，因此 policy 不只能對服務反應，也能對機器與路由器反應。
- 檢查規則與告警接收適用於每種類型，見 [services.md](services.md#健康檢查)。

## 動作

每個資源都會列出它的 `actions`。每一筆含有這些欄位：

| 欄位 | 說明 |
|---|---|
| `name` | 動作名稱，例如 `deploy`、`restart`、`observe`、`reboot`、`retire`。 |
| `available`、`reason` | 現在能否執行；不能時，`reason` 說明原因。 |
| `risk` | `read`、`reversible`、`disruptive` 或 `destructive`。 |
| `policy` | Policy 是否可以執行它。只有服務的生命週期動作是 `policy: true`。 |
| `kind` | 動作的送出方式（見下）。 |

| Kind | 路由 | 範例 |
|---|---|---|
| `action` | 服務用 `POST /resources/{r}/actions/{action}`；機器與路由器的 observe 與維護有各自的路由 | `deploy`、`restart`、`observe` |
| `operation` | `POST /resources/{r}/operations` | `reboot`、`graceful-shutdown` |
| `phase` | `POST /resources/{r}/phase` | `retire`、`resume`、`unmanage` |

- 資源的類型不支援的路由會回應 409 `unsupported`。
- 無法使用的動作會說明原因。當設定來源擁有該資源時，所有類型的 `unmanage` 都無法使用，原因為 `release Git ownership first`（代號 `action.releaseOwnershipFirst`）。
- 服務動作在背景執行，並回傳冪等的結果（[services.md](services.md#生命週期狀態與動作)）。

## Operation

機器與路由器的電源請求是 durable operation：先儲存意圖才送出任何東西，接著只送出一次，並持續觀測到結果成為 `succeeded`、`failed` 或 `indeterminate`。

- 請求帶有 `reason`、`confirm`（資源的完整名稱）、由用戶端產生的冪等 key 與 `If-Match`。主控台與 CLI 會自動填入 key 與目前版本。
- 相同的 key、動作與版本會回傳已儲存的 operation，不會再次送出。
- 被中斷的 operation 只有在確定從未送出時才會結束為 `failed`。可能已到達裝置或 helper 的會變成 `indeterminate`，絕不會是 `failed`。兩者都不會被重送。
- 結果不明的 operation 會一直保持開啟，直到管理員處理。
- 只有管理員的直接請求可以提交或處理 operation。Policy 會被拒絕。

各類型的細節見 [machines.md](machines.md#維護與電源請求) 與 [routers.md](routers.md#重新開機)。

## 關聯與影響

資源在 `spec.relations` 宣告它與其他資源的關係。每一筆是 `{type, target}`，target 為資源名稱。

| 關聯 | 說明 | 循環 |
|---|---|---|
| `dependsOn` | 可用性取決於 target。 | 拒絕（422） |
| `runsOn` | Target 承載這個資源。 | 拒絕（422） |
| `controlPath` | LCM 或其操作者經由 target 連到這個資源。 | 允許 |

```yaml
# in the workstation Machine resource
relations:
  - { type: controlPath, target: home-router }
```

- 關聯的 target 可以尚未存在。它會被儲存，並列在資源詳細資料的 `unresolvedRelations`（建立、儲存與還原的回應中也有）以及影響結果的 `unresolved`。
- 自我參照與重複的 `(type, target)` 組合無效；最多 100 筆關聯。
- 只有 managed 的資源會計入。Retired 的資源既不被觀測也不被控制，它們的關聯會被忽略。
- 資源清單（`GET /api/v1/resources` 與封存清單）的每個項目都帶有文件的 `relations`，因此主控台只需一次請求就能畫出拓樸（[console.md](console.md#資源)）。

### 影響

`GET /api/v1/resources/{resource}/impact[?action=]`（CLI：`lcm resource impact <name>`）回答某個動作會波及哪些資源：

| 欄位 | 內容 |
|---|---|
| `dependents` | 透過 `dependsOn` 或 `runsOn` 直接或間接依賴它的 managed 資源，由近到遠排列，每筆帶有 `relation`、`via` 與 `depth`。 |
| `controlDependents` | `controlPath` 指向它或其 dependents 之一的 managed 資源。 |
| `unresolved` | 它自己的關聯 target 中不存在的。 |
| `acknowledgementRequired` | 只在帶 `action` 時出現。 |

以上面的範例來說，重新開機 `home-router` 會把 `workstation` 列為 control dependent，並需要確認。

### 確認

- 受防護的動作是具破壞性（disruptive 與 destructive）的動作與 operation，加上 retire 服務：服務的 `stop`、`restart`、`deploy`、`rollback`、`restore`、`run-job` 與 `retire`；機器的 `reboot` 與 `graceful-shutdown`；路由器的 `reboot`。進入機器維護不會停止任何東西，不需要確認。
- 對影響不為空的資源執行受防護的動作時，除非請求設定 `acknowledgeImpact: true`，否則會被 409 `impact_unacknowledged` 拒絕（details 帶有影響內容）。
- Dry run 會回傳影響，而不是拒絕。
- Policy 與 API 用戶端一律要明確設定 `acknowledgeImpact`。在 policy 中，`lifecycle.*` 節點以 prop 接收它；沒有它的節點會永久失敗，dry run 也一樣（[policies.md](policies.md#policy-中的資源)）。
- CLI 會印出影響，在終端機中回答 `y` 即表示確認。`--acknowledge-impact` 不詢問直接確認。`--yes` 會略過提問，因此絕不代表確認：腳本與使用 `--yes` 的執行仍需要 `--acknowledge-impact`。
- 已確認的 dependents 會以 `acknowledgedImpact` 記錄在稽核項目中。

## 群組動作

群組動作會對每個符合選擇器的 managed 服務執行同一個服務生命週期動作：`POST /api/v1/resource-groups/actions`，或 `lcm resource group-action --label k=v [--label ...] <action>`。

- 選擇器至少需要一個 label。只支援 `service` 類型；機器與路由器的 operation 會被拒絕。
- API 的選擇器也可以帶 `names`（主控台的批次動作會送出勾選的服務）。Names 會縮小 labels 比對到的範圍；沒有 labels 時則單靠名稱選取。名稱若不是符合選擇器的 managed 服務，整個請求會被拒絕，而不是默默略過。CLI 只用 label 選取。
- 順序：先處理依賴的對象；`stop` 先處理 dependents。
- 除非每個步驟都規劃成功且已給出所需的確認，否則什麼都不會執行。`dryRun` 會回傳排好順序的計畫與每個步驟的影響。
- 主控台（資源清單中的批次動作）與在終端機中的 CLI 會先做 dry run、顯示計畫，並在使用者確認時送出確認（[console.md](console.md#資源)）。
- 步驟依序執行。第一個失敗會停止整個群組，其餘步驟為 `notRun`。
- 每個步驟在執行前會再次檢查它的影響，所以若某步驟現在需要請求中沒有給的確認（期間新增了關聯），整個群組會失敗。
- 執行回應 202。以 `GET /api/v1/resource-groups/actions/{id}` 輪詢，或在 CLI 使用 `--wait`。
- 群組紀錄只存在記憶體中：保留最後 100 筆，重新啟動後消失。
- 每個步驟同時也是 `/actions/{id}` 下的一般動作，有自己的稽核項目，另外整個群組有一筆 `service.group-action` 項目。

## 事件與 signal

Signal 帶有 `resource` 與 `resourceType`，因此 policy 可以用這兩者過濾（[policies.md](policies.md#policy-中的資源)）。種類如下：

| 種類 | 來源 |
|---|---|
| `check.changed` | 某個檢查的狀態改變。 |
| `health.changed` | 資源的合併健康狀態改變。 |
| `lifecycle.changed` | 服務的生命週期狀態改變。 |
| `alert` | 來自其他 monitor 的告警（[services.md](services.md#來自其他-monitor-的告警)）。 |
| `resource.config.conflict`、`resource.config.invalid` | 設定同步發現衝突或無效的文件（[policies.md](policies.md#policy-as-code)）。 |

## 連線

透過網路連到的資源，在 `spec.connection` 指定連線名稱。連線是主機設定，不是文件。

- 連線寫在由 `LCM_CONNECTIONS_FILE`（`--connections-file`；空值表示沒有）指定的 YAML 檔案中。該檔案不會從 Git 同步，也無法透過 API 變更。
- 檔案只在啟動時讀取並驗證一次。任何錯誤都會讓伺服器停止；修改後需重新啟動 LCM。
- 文件可以指定連線名稱，但無法擴大它的權限。當連線未設定、類型與 adapter 不同，或未在 `allowResources` 列出該資源時，儲存資源會被拒絕（422，位於 `spec.connection`）。
- 不在 `allowActions` 中的寫入會被拒絕。
- `GET /api/v1/connections`（`lcm get connections`）回傳名稱、類型、`allowActions`、`allowResources` 與使用它的資源。URL、使用者名稱與密碼絕不會回傳。

```yaml
connections:
  - name: home-router
    type: xiaomi                      # the only type
    url: http://192.168.31.1          # http or https host; no credentials, path, query or fragment
    passwordSecret: home-router-password
    username: admin                   # optional, default admin
    deviceId: "02:4c:43:4d:00:02"     # optional MAC-like login ID, see routers.md
    insecureSkipVerify: false         # optional, for https with a self-signed certificate
    allowActions: [reboot]            # writes allowed through this connection; default none
    allowResources: [home-router]     # resources allowed to use it; empty or missing allows none
```

| 規則 | 細節 |
|---|---|
| `name` | 1 到 63 個小寫字母、數字或 `-`；必須唯一。 |
| `allowResources`、`allowActions` | 允許清單：空的或缺少的清單表示不允許任何資源或任何寫入。`allowResources` 的項目是不重複的資源名稱。 |
| `passwordSecret` | 指向 `LCM_SECRETS_DIR`（或 `LCM_SECRET_<NAME>`）中的 secret。啟動時必須解析成非空的值，來源是模式為 0600 的一般檔案（不可是 symlink）。該值絕不會被記錄、稽核或回傳。 |
| 檔案 | 由 root 擁有的一般檔案，不是 symlink，群組與其他人不可寫入（例如 `root:lcm 0640`）。它上層的每個目錄都由 root 擁有，不是 symlink，群組與其他人不可寫入（例如 `/etc/lcm`）。最大 1 MiB，單一 YAML 文件，未知欄位會被拒絕。 |

逐步設定路由器連線的方式見 [routers.md](routers.md#連線設定)。
