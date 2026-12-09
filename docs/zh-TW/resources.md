[English](../resources.md) | 繁體中文

# 資源

LCM 管理的一切都是 `Resource`：軟體服務、本機機器或網路路由器。身分、標籤、有版本的文件、納管階段、檢查、健康狀態、關係、Git 擁有權、稽核與歷史，對每種型別的運作方式都相同；型別專屬的行為見 [services.md](services.md)、[machines.md](machines.md) 與下面的[路由器](#路由器)。

## 文件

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

| `type` | `adapter` | `connection` | `config` |
|---|---|---|---|
| `service` | `systemd`、`docker`、`compose`、`command`、`external` | 不允許 | adapter 的 runtime 欄位、`source`、`backup`、`jobs`（[服務](services.md)） |
| `machine` | `local` | 不允許 | `interval`、`staleAfter`、`filesystems`、`interfaces`、`units`、`journal`、`thresholds`（[機器](machines.md#註冊與設定)） |
| `router` | `xiaomi` | 必填 | `interval`、`staleAfter`、`thresholds`（[路由器](#路由器)） |

- `GET /api/v1/resource-types` 會列出型別、adapter、`needsConnection` 與每個型別的動作；console 的表單就是依它建立的。驗證由伺服器負責（`lcm validate`、`POST /api/v1/validate`）。
- `type` 與 `adapter` 永遠不會改變。請解除納管該資源，改建一個新的。
- Policy 與 Module 也是 `lcm/v2`。`lcm/v1` 的文件會被拒絕，並提示使用 `lcm convert`。
- 文件與其他文件一樣有版本：`PUT` 需要 `If-Match`，還原會建立新版本，apply/validate/export 與 Git 擁有權遵循 [policy-as-code](policies.md#policy-as-code)。console 在儲存之前會顯示與已儲存版本的差異，並在離開未儲存的草稿之前詢問。舊版本依化身（incarnation）以 `LCM_VERSION_RETENTION_KEEP` 清理（[設定](README.md#設定)），但絕不會清理目前的版本，或 config sync 最後套用的版本；被清理的版本無法再讀取或還原。

## 身分、階段與封存

資源有不可變的 ID 與名稱。名稱在尚未解除納管的資源之間是唯一的。

| 階段 | 意義 | 下一步 |
|---|---|---|
| `managed` | 受觀測與控制 | `retired` |
| `retired` | 觀測、檢查與控制都停止；紀錄保留 | `managed`（resume）、`unmanaged` |
| `unmanaged` | 已封存且唯讀；名稱可再度使用 | 無 |

- 以 `POST /api/v1/resources/{resource}/phase`（`{phase, version, reason}`）或 `lcm resource retire|resume|unmanage <name>` 變更階段。解除納管需要已退役、且沒有任何 config source 擁有的資源；各型別會再加上條件（有未完成的操作、服務正在執行）。
- 封存：`GET /api/v1/resource-archives?type=`。任何化身（包括封存）在讀取資源名稱的地方，都可以用 `@<id>` 指定（`lcm get resources @<id>`）；`@<id>` 以名稱為鍵的歷史（timeline、部署）就是它的名稱的歷史。寫入（儲存、還原、階段、動作、觀測、維護、操作）需要作用中的化身：封存會回覆 409 `precondition_failed`。
- 再次建立同名資源會開始新的化身：新的 ID、版本 1、另外以 ID 為鍵的歷史。

**歷史的鍵。** Timeline、部署、檢查結果與警報以名稱為鍵，並跨化身跟著名稱走。機器與路由器的快照、分鐘時間點、事件與操作，則以不可變 ID 為鍵。

## 狀態、健康與操作

每個資源回報四個各自獨立的面向：

| 欄位 | 值 |
|---|---|
| `phase` | `managed`、`retired`、`unmanaged` |
| `state` | 服務：`registered`、`deploying`、`running`、`updating`、`rolling_back`、`stopped`、`failed`；機器、路由器：依觀測的新鮮度為 `online`、`offline`、`unknown`（只有路由器在有新鮮的無法連線證據時才會是 offline） |
| `health` | `healthy`、`degraded`、`down`、`unknown`，並附上 `reasons` |
| `operation` | 結果仍未結案的持久化操作（若有） |

健康狀態由 monitor 把資源的檢查與其型別的原生健康狀態（機器門檻、路由器門檻與可連線性）合併，取最差的：`down` > `degraded` > `unknown` > `healthy`。既沒有檢查也沒有原生輸入的資源是 `unknown`。退役或解除納管資源，會立即丟棄它的檢查、原生輸入與健康狀態，且不發出 signal。每一次合併後的變化都是 `health.changed` signal，所以 policy 不只能對服務，也能對機器與路由器作出反應。檢查規則與警報收取見 [services.md](services.md#健康檢查)；它們適用於每種型別。

## 動作

每個資源都會列出 `actions`：名稱、帶有 `reason` 的 `available`、`risk`（`read`、`reversible`、`disruptive`、`destructive`）、`policy`（policy 是否可以執行它）與 `kind`：

| 種類 | 路由 | 範例 |
|---|---|---|
| `action` | 服務為 `POST /resources/{r}/actions/{action}`；observe 與 maintenance 有自己的路由 | `deploy`、`restart`、`observe` |
| `operation` | `POST /resources/{r}/operations` | `reboot`、`graceful-shutdown` |
| `phase` | `POST /resources/{r}/phase` | `retire`、`resume`、`unmanage` |

- 無法使用的動作會說明原因；每種型別在 config source 擁有該資源時，對 `unmanage` 都會回報 `release Git ownership first`（代號 `action.releaseOwnershipFirst`）。
- 服務動作在背景執行，結果具冪等性（[服務](services.md#生命週期狀態與動作)）；只有它們的 `policy` 是 `true`。
- 機器與路由器的操作是持久化的：在送出任何東西之前先儲存意圖，然後只送出一次，並持續觀測到 `succeeded`、`failed` 或 `indeterminate`。請求帶有 `reason`、`confirm`（資源的確切名稱）、由用戶端選擇的冪等鍵與 `If-Match`；console 與 CLI 會自動填入鍵與目前的版本。相同的鍵、動作與版本，會回傳已儲存的操作而不是再送一次。被中斷的操作，只有在確定從未送出時才會以 `failed` 結案；可能已到達裝置或 helper 的，會變成 `indeterminate`，絕不是 `failed`；兩者都不會再次送出（[機器的細節](machines.md#維護與電源請求)）。結果未知的操作會一直保持開啟，直到管理員解決它。只有管理員的直接請求可以送出或解決它們；policy 會被拒絕。
- 資源型別不支援的路由，會回覆 409 `unsupported`。

## 關係

| `type` | 意義 | 循環 |
|---|---|---|
| `dependsOn` | 可用性取決於目標 | 拒絕（422） |
| `runsOn` | 目標承載這個資源 | 拒絕（422） |
| `controlPath` | LCM 或其營運者經由目標到達這個資源 | 允許 |

- 目標可以還不存在；它會被儲存，並列在資源詳細資料的 `unresolvedRelations`（建立、儲存與還原的回應中也有）與影響範圍的 `unresolved` 中。自我參照與重複的 `(type, target)` 組合無效；最多 100 條關係。
- 只有納管中的資源才算：已退役的既不被觀測也不被控制，它們的關係會被忽略。
- 資源列表（`GET /api/v1/resources`，以及封存列表）的每個項目都帶有文件的 `relations`，所以 console 的拓撲檢視只要一個請求就能畫出整個機隊。

**影響範圍。** `GET /api/v1/resources/{resource}/impact[?action=]`（`lcm resource impact <name>`）回傳：

- `dependents`：透過 `dependsOn`/`runsOn`（遞移地）依賴它的納管資源，由近到遠，每個都有 `relation`、`via` 與 `depth`；
- `controlDependents`：`controlPath` 指向它、或指向它的某個 dependent 的納管資源；
- `unresolved`：它自己的關係目標中不存在的那些；
- 帶有 `action` 時，還有 `acknowledgementRequired`。

**確認。** 對影響範圍不為空的資源執行受守衛的動作，除非請求設定 `acknowledgeImpact: true`（CLI 的 `--acknowledge-impact`），否則會以 409 `impact_unacknowledged` 拒絕（details 帶有影響範圍）。受守衛的是會造成中斷與破壞性的動作與操作，加上退役服務：服務的 `stop`、`restart`、`deploy`、`rollback`、`run-job` 與 `retire`；機器的 `reboot` 與 `graceful-shutdown`；路由器的 `reboot`。進入機器維護不會停止任何東西，也不需要確認。Dry run 會回傳影響範圍而不是拒絕。Policy 與 API 用戶端一律明確設定 `acknowledgeImpact`。人則在一個步驟內確認：console 在確認對話框中列出影響範圍，它的確認按鈕（電源請求則是輸入名稱再加確認）就代表確認，按鈕上會顯示受影響的資源數量；CLI 會印出影響範圍，在終端機上回答 `y` 就代表確認。`--yes` 會略過詢問，因此絕不代表確認：腳本與 `--yes` 的執行仍需要 `--acknowledge-impact`。已確認的 dependent 會記錄在稽核項目中（`acknowledgedImpact`）。在 policy 中，`lifecycle.*` 節點接受 prop `acknowledgeImpact`；沒有它，這類節點會永久失敗，dry run 也一樣。

範例：營運者經由路由器連到 console，所以機器要宣告它。

```yaml
# in the workstation Machine resource
relations:
  - { type: controlPath, target: home-router }
```

這時重新開機 `home-router`，會把 `workstation` 列為 control dependent，並需要確認。

## 群組動作

`POST /api/v1/resource-groups/actions`（`lcm resource group-action --label k=v [--label ...] <action>`）會對每個符合所有標籤的納管服務，執行同一個服務生命週期動作（至少一個標籤；只限型別 `service`；機器與路由器的操作會被拒絕）。

- API 的選擇器也可以帶有 `names`（console 的批次動作送出的是已勾選的服務）：它們會縮小標籤所符合的範圍，沒有標籤時則單獨依名稱選取。不是符合選擇器的納管服務的名稱，會讓請求被拒絕，而不是被丟掉。CLI 只能依標籤選取。
- 順序：相依項目優先；`stop` 則先停 dependent。
- 除非每個步驟都規劃成功，且已給出所需的確認，否則什麼都不會執行。`dryRun` 會回傳依序排列的計畫與每個步驟的影響範圍。console（資源列表的批次動作）與終端機上的 CLI 會先做 dry run，顯示依序排列的計畫與影響範圍，並在使用者確認時送出確認。
- 步驟一個接一個執行；第一個失敗就會停止整個群組，其餘為 `notRun`。每個步驟在執行之前會再檢查一次影響範圍，所以需要請求沒有給的確認的步驟（期間新增了關係），會讓整個群組失敗。
- 執行會回覆 202；輪詢 `GET /api/v1/resource-groups/actions/{id}`（CLI 的 `--wait`）。群組紀錄只存在記憶體：最近 100 筆，到重新啟動為止。每個步驟同時也是 `/actions/{id}` 之下的一般動作，有自己的稽核項目，另外再加一筆 `service.group-action` 項目。

## 事件與訊號

- Signal 帶有 `resource` 與 `resourceType`。種類：`check.changed`、`health.changed`、`lifecycle.changed`、`alert`，以及來自 config sync 的 `resource.config.conflict` / `resource.config.invalid`。
- SSE 串流（`GET /api/v1/events`）的型別有 `signal`、`run`、`node`、`timeline`、`action`、`resource`（文件或階段變更）、`observation`（已儲存的機器與路由器事件）與 `catalog`（policy 部署／取消部署），可依 `resource`、`resourceId`、`policy`、`run` 與 `types` 過濾。SSE 是盡力而為：重新連線或 `overflow` 之後，請從 API 重新載入。

## 資源列表與詳細頁面

**列表**（`/resources`）。每個資源一列：名稱（LCM 只觀測的服務，也就是 `external` adapter，會帶一個*僅監控*標籤；機器與路由器則帶型別標籤）、一個狀態欄、已部署的版本（短 commit），以及最近的活動（服務的最後一次部署、機器的 CPU 與記憶體）。狀態與健康共用狀態欄：兩者一致時顯示一個圓點與一個詞，不一致時兩者都顯示（執行中但降級）。有問題的資源（健康 `down` 或 `degraded`、狀態 `failed` 或 `offline`，僅限納管中）會排在最前面，直到選了某個欄位排序。每一列的選單會開啟詳細頁面，而對納管中的服務，則會深度連結到部署、重啟、停止或備份的確認（`/resources/<name>/overview?action=<action>`）。

- 一排 chip 依型別與是否有問題過濾，並各自計數；*篩選*彈出視窗包含標籤過濾（`label=key=value`）、只顯示已退役（`phase=retired`）、封存列表（`archived=1`）與批次開關。核取方塊與[群組動作](#群組動作)列只有在批次模式開啟時才會出現。搜尋框以 `/` 為快速鍵，*建立*會為所選型別開啟建立對話框（`create=<type>`；`create=1` 仍然可用）。
- 拓撲是同一個頁面的另一種檢視（`view=topology`）；`/topology` 會連同 query string 重新導向到那裡。

**詳細頁面**（`/resources/<name>/<tab>`）。頁首有名稱、一句狀態說明（狀態、有幾項檢查通過，服務還有已部署的版本、時間與部署者）、該型別的常用動作按鈕（服務：部署、重啟；機器與路由器：立即觀測），其他動作在*更多*中：服務的停止、備份、還原、回復、執行作業、啟動（停用並附上原因，例如已在執行中），接著是電源請求與階段變更，破壞性的放最後並以紅色顯示。每個確認與影響範圍對話框都維持不變。任何分頁上的 `?action=<name>` 會開啟該動作的對話框一次，然後從網址中移除；未知或無法使用的動作會被忽略。每種型別都有四個分頁：

| 分頁 | 內容 |
|---|---|
| `overview`（*概況*） | 健康（服務有 24 小時可用性色帶，一行說明有幾項檢查通過，並可展開檢查與其延遲）、實例（帶有 `config.instances` 的服務；單一實例的啟動、停止與重啟在該列的選單中）、型別的用量與圖表、相關的 policy（auto-deploy、備份與它們的 trigger）與相依項目，以及收合的技術細節（ID、設定版本、建立時間、管理者、狀態變更時間） |
| `delivery` | 服務：部署與備份；機器：維護與操作；路由器：操作（分別顯示為*部署與備份*、*維護*與*操作*） |
| `history`（*紀錄*） | policy 與關係區段（收合）與 timeline |
| `config`（*設定*） | 資源文件 |

- 機器的**概況**顯示 CPU、記憶體與磁碟用量條、可在 24 小時／7 天／30 天之間切換的 CPU／記憶體趨勢，以及一行的[來源涵蓋範圍](machines.md#事件缺口與歷史)（例如 `24/30 observation sources available`），點開後會顯示表格，無法使用的來源排在最前面。路由器則顯示它的主要狀態、圖表（CPU／記憶體、WAN 速率、用戶端數、溫度），以及相同的範圍切換與涵蓋範圍那一行。沒有逐個樣本的列表；圖表的 tooltip 會顯示數值。
- **範圍切換。** 每個範圍都是對該範圍發出的一次 `GET .../history` 請求（分鐘時間點，`from` 為現在減去該範圍，`step` 選擇讓回應剛好放進一頁：8 分、56 分、240 分），而不是在已載入的樣本上過濾。請見[歷史範圍](machines.md#事件缺口與歷史)。
- **紀錄**顯示資源的 timeline。對機器與路由器，已儲存的觀測事件（*觀測事件*）是多一種的種類過濾，並依事件發生的時間合併進列表。兩個來源各自分頁（`GET .../timeline` 與 `GET .../events?order=desc`，各有自己的游標）；console 載入的是已載入的最舊項目較新的那個串流，並保留比它更舊的項目，直到載入完成，所以載入更多絕不會重新排序已顯示的內容。只選取觀測事件這個種類時，只會讀取事件。過濾條件是網址中的 `kind=observation`。
- 舊連結仍然可用，並保留它們的 query string：`deployments`、`backups`、`maintenance` 與 `operations` 會開啟 `delivery`；`checks` 與（機器、路由器的）`monitoring` 會開啟 `overview`；`timeline`、`policies` 與 `relations` 會開啟 `history`；`events`（機器、路由器）會開啟過濾為觀測事件的 `history`。

## 連線

LCM 經由網路連到的資源，會在 `spec.connection` 中指名一個**連線**。連線是主機設定，絕不是文件：

- 它們放在 `LCM_CONNECTIONS_FILE`（`--connections-file`；空值代表沒有）所指的 YAML 檔案中。它不從 Git 同步，也無法透過 API 變更。
- 檔案在啟動時讀取並驗證一次；任何錯誤都會讓伺服器停止。變更它之後請重新啟動 LCM。
- 文件可以指名連線，但絕不能放寬它：連線未設定、型別與 adapter 不同，或沒有在 `allowResources` 中列出該資源時，儲存資源會被拒絕（`spec.connection` 處回 422）。不在 `allowActions` 內的寫入會被拒絕。
- `GET /api/v1/connections`（`lcm get connections`）回傳名稱、型別、`allowActions`、`allowResources` 與指名它的資源。URL、使用者名稱與密碼絕不會回傳。

```yaml
connections:
  - name: home-router
    type: xiaomi                      # the only type
    url: http://192.168.31.1          # http or https host; no credentials, path, query or fragment
    passwordSecret: home-router-password
    username: admin                   # optional, default admin
    deviceId: "02:4c:43:4d:00:02"     # optional MAC-like login ID; see below
    insecureSkipVerify: false         # optional, for https with a self-signed certificate
    allowActions: [reboot]            # writes allowed through this connection; default none
    allowResources: [home-router]     # resources allowed to use it; empty or missing allows none
```

| 規則 | 細節 |
|---|---|
| 檔案 | 屬於 root 的一般檔案，不是 symlink，群組與其他人不可寫入（例如 `root:lcm 0640`）；它上面的每一層目錄都屬於 root，不是 symlink，且群組與其他人不可寫入（例如 `/etc/lcm`）。最大 1 MiB，一份 YAML 文件，未知欄位會被拒絕 |
| 名稱 | `name` 為 1 到 63 個小寫字母、數字或 `-`，且唯一；`allowResources` 的項目是資源名稱，不可重複 |
| 允許清單 | `allowResources` 與 `allowActions` 是允許清單：空的或缺少的清單，代表不允許任何資源或任何寫入 |
| Secret | `passwordSecret` 指名 `LCM_SECRETS_DIR` 中的一個 secret（或 `LCM_SECRET_<NAME>`）；它必須在啟動時解析為非空的值，來源是權限 0600 的一般檔案（不是 symlink）。值絕不會被記錄、稽核或回傳 |

## 路由器

`type: router`、`adapter: xiaomi` 透過本機 web API 觀測使用原廠韌體的 Xiaomi 路由器，並在管理員的直接請求下重新開機。

```yaml
apiVersion: lcm/v2
kind: Resource
metadata:
  name: home-router
spec:
  type: router
  adapter: xiaomi
  connection: home-router
  config:
    interval: 60s          # 15s-1h; default 60s
    staleAfter: 180s       # at least 2x interval, at most 24h; default 3x interval
    thresholds: { cpuPercent: 90, memoryPercent: 90, consecutive: 3, hysteresis: 5 }   # defaults
```

**狀態。** 真實裝置的驗收（在實際硬體上的登入、觀測、重新開機與復原）尚待營運者確認。登入（SHA-1 與 SHA-256 模式）、觀測、重新開機與未知結果，目前只以針對模擬路由器的自動化測試涵蓋。

### 觀測

每個納管中的路由器各有自己的迴圈，依 `interval` 執行；重新開機在等待證據時，至少每 30 秒一次；同時最多有四個路由器請求在執行，所以斷線的路由器不會拖慢其他路由器。`lcm resource observe <name>`（或 `POST .../observe`）會立即取一份樣本。每次嘗試都會連同一個 `outcome` 一起儲存：

| 結果 | 意義 |
|---|---|
| `ok` | 路由器回應了狀態 |
| `unreachable` | 沒有 HTTP 回應（被拒絕、被丟棄、逾時） |
| `auth-failed` | 路由器拒絕了憑證 |
| `unavailable` | 有回應，但沒有可用的狀態 |
| `not-configured` | 這台主機上沒有可用的連線或 secret |

- 量測值：CPU 百分比與核心數、記憶體百分比、uptime、溫度、用戶端數量、WAN 連結／狀態／uptime／型別與流量速率及總量、型號與韌體，並附上各來源的涵蓋範圍。WAN 位址、DNS 伺服器、MAC 位址與序號絕不讀取。
- `state`：最新的嘗試新鮮且為 `ok` 時是 `online`，新鮮且為 `unreachable` 時是 `offline`，其餘為 `unknown`。
- 原生健康狀態：新鮮的 `unreachable` 是 `down`；CPU 或記憶體連續 `consecutive` 個新鮮樣本達到或超過其門檻時是 `degraded`，直到數值降到門檻減去 `hysteresis`；缺少 CPU 或記憶體的值、任何其他失敗的結果與過期的資料，都是 `unknown`。
- 事件（`lcm resource events`、SSE `observation`）：`router.reachability.changed`、`router.boot.changed`、`router.health.changed`、`router.threshold.firing` / `.recovered`、`router.collector.changed`。歷史：`lcm resource history` 或 `GET .../history[?resolution=minute&from=&to=&step=]`，各項目的量測值在 `data` 之下（[格式、範圍與順序](machines.md#事件缺口與歷史)）。
- 快照、分鐘時間點與事件，與機器共用[保留設定與資料列上限](machines.md#事件缺口與歷史)。

被拒絕的登入在同一次呼叫內絕不會重試，所以密碼錯誤時，每個樣本只花一次嘗試。驗證失敗之後，下一次嘗試會重新從 secret 讀取密碼，所以輪替過的 secret 不必重新啟動就會生效。

### 重新開機

```sh
lcm resource reboot home-router --reason 'Clear stuck WAN' --confirm home-router
lcm resource operation home-router <operation-id>
```

console 在一個對話框中詢問原因與輸入的路由器名稱；CLI 會印出影響範圍、版本與產生的冪等鍵，並在送出之前詢問（stdin 不是終端機時用 `--yes`）。前置條件（`lcm resource capabilities <name>` 也會顯示）：

- 路由器處於納管中，它的連線已設定、與 adapter 相符、允許這個資源，並在 `allowActions` 中列出 `reboot`；
- 最新的觀測新鮮且為 `ok`，並回報了 uptime；
- 路由器沒有其他未解決的操作，且本機機器的維護未啟用；
- 管理員的直接請求，帶有原因、`confirm` 中路由器的確切名稱、目前的版本、一個冪等鍵，以及在路由器有 dependent 或 control dependent 時的 `acknowledgeImpact`。

請求會被儲存、只送出一次，重新啟動之後也絕不重送；送出它會讓路由器的迴圈立即觀測。結果：

| 結果 | 時機 |
|---|---|
| `succeeded` | 送出之後 10 分鐘內，一份新鮮的 `ok` 觀測顯示出現了在送出之後的開機（觀測時間減去 uptime，容許 1 分鐘），且晚於請求之前所見的那次開機 |
| `failed` | 路由器拒絕了請求，或請求從未送達（包括驗證被拒，以及 LCM 無法記錄、或在送出之前就停止的請求） |
| `indeterminate` | 請求已被接受或它的回應遺失，且 10 分鐘內沒有任何證據出現；或 LCM 在送出之後、記錄結果之前就停止了 |

以相同冪等鍵重試，會回傳已儲存的操作，若它的送出被遺棄，則先把它關閉。`lcm resource resolve <name> <id>` 在檢視之後關閉 `indeterminate` 的操作。它需要原因與目前的版本，只有在 10 分鐘期限過後才允許，絕不會把操作變成成功，並會稽核為未驗證。退役或解除納管有未解決操作的路由器會被拒絕。

### 端點與限制

- 用戶端只呼叫 `xqsystem/init_info`、`xqsystem/login`、`misystem/status`、`xqnetwork/wan_info`、`xqsystem/reboot` 與 `web/logout`。會回傳 WAN 或 Wi-Fi 密碼的端點（例如 `pppoe_status`、`misystem/newstatus`、`wifi_detail_all`）絕不呼叫。不會跟隨重新導向。
- 共用同一個連線的路由器，共用一個 session 與登入順序。路由器只接受比同一個裝置 ID 的上一個更新的登入 nonce，所以每個裝置 ID 每秒最多成功一次登入。請讓指向同一台路由器的每個連線，各自有自己的 `deviceId`（本機管理的 MAC，例如 `02:...`）；預設是 `02:4c:43:4d:00:01`。
- 不做設定變更、不做 Wi-Fi 或用戶端管理、不支援開機。路由器重新開機可能切斷營運者或 LCM 自己的網路路徑；請以 `controlPath` 關係宣告這一點。
