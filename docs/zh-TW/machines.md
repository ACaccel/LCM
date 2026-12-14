[English](../machines.md) | 繁體中文

# 機器

機器是由 LCM 觀測的 Linux 主機：可以是 LCM 所在的主機（LCM 也能控制它），也可以是透過 LCM agent 回報的另一台 Linux 機器（[遠端機器](#遠端機器)）。本頁說明機器特有的部分：設定、觀測、歷史、維護，以及受限的電源請求。身分、階段、封存、檢查、關係與影響確認是所有資源型別共用的，請見[資源](resources.md)；畫面操作請見[主控台](console.md#資源詳情)。

## 概觀

機器是 `type: machine` 的 Resource，`adapter: local` 代表 LCM 所在的主機，`adapter: agent` 代表遠端機器。它在共用的資源模型上加入 OS 觀測、有上限的歷史、維護與受限的電源請求（見[資源](resources.md#文件)）。

- 只允許一台啟用中的本機機器。已退役的機器在解除納管之前仍然占用這個名額。遠端機器則不限數量。
- 基本監控不需要額外套件：讀取 Linux 的 `/proc`、`/sys` 與檔案系統呼叫，再加上針對你所選 unit 的有限 `systemctl` 查詢。
- 日誌收集使用主機上的 `journalctl`。
- 完整的電源控制需要使用 systemd 的 Linux，以及另外安裝的 helper。註冊機器不會安裝或啟用 helper（見[維護與電源請求](#維護與電源請求)）。

## 註冊與設定

在主控台用 *資源* 的 *＋ 新增資源* 建立機器（[主控台](console.md#資源)），或套用文件。下面的範例是文件中除了 `units` 與 `journal` 以外，其餘欄位都使用預設值的版本：

```yaml
apiVersion: lcm/v2
kind: Resource
metadata:
  name: workstation
spec:
  type: machine
  adapter: local
  config:
    interval: 30s
    staleAfter: 90s
    filesystems: [/]
    units: [lcm.service]
    journal: true
    thresholds:
      cpuPercent: 90
      memoryPercent: 90
      diskPercent: 90
      consecutive: 3
      hysteresis: 5
```

用文件指令驗證、套用並讀回（[CLI](cli.md#文件指令)）：

```sh
lcm validate -f workstation.yaml
lcm apply -f workstation.yaml --dry-run
lcm apply -f workstation.yaml
lcm get resources --type machine
lcm get resources workstation -o json
lcm export resource/workstation
```

- 機器文件和所有資源文件一樣有版本，也能像其他文件一樣套用與匯出（[Policy](policies.md#policy-as-code)）。
- 機器和任何資源一樣可以使用 `checks` 與 `relations`。

### 設定欄位

| 欄位 | 預設值 | 規則 |
|---|---|---|
| `interval` | `30s` | 輪詢間隔，`5s` 到 `1h`。 |
| `staleAfter` | 間隔的三倍（預設為 `90s`） | 新鮮度上限。至少兩個間隔，最多 `24h`。 |
| `filesystems` | `[/]` | 要量測的掛載點。明確設為空清單會停用檔案系統收集。 |
| `interfaces` | 空 | 要回報的網路介面名稱。 |
| `units` | 空 | 要回報並納入健康判斷的 systemd unit 名稱。 |
| `journal` | `false` | 是否收集日誌事件。需要非空的 `units` 清單。 |
| `thresholds` | 見下方 | 告警門檻。 |

- 時間長度請寫明單位（`30s`、`5m`）。
- 清單選的是明確的來源，不做探索，也不支援 glob：請使用本機檔案系統上乾淨的絕對路徑、明確的介面名稱與完整的 systemd unit 名稱。
- 每份清單最多 32 項，重複的項目會被拒絕。介面名稱最多 15 個字元。
- 日誌收集必須明確列出非空的 unit 允許清單。
- 文件不授予日誌或電源權限。
- 探測上限與涵蓋範圍的細節定義在觀測契約中（[架構](architecture.md#套件契約)）。

### 門檻

| 欄位 | 預設值 | 規則 |
|---|---|---|
| `cpuPercent`、`memoryPercent`、`diskPercent` | 各為 `90` | CPU、記憶體與檔案系統／inode 使用率。大於 0 且不超過 100。 |
| `consecutive` | `3` | 狀態改變前，必須一致的新鮮樣本數。1 到 120。 |
| `hysteresis` | `5` | 已觸發的門檻在數值降到門檻減去這個值時解除。必須為正數，且小於每個門檻。 |

- 缺漏或過期的區間不算連續的異常樣本。
- 所選的 unit 會參與健康判斷：`active` 為健康；其他觀測到的狀態在達到設定的連續次數後可能觸發。
- 請選擇預期會持續保持 `active` 的 unit，不要選已執行完畢的 oneshot unit。

## 觀測與健康

`observe` 收集唯讀的 OS 快照並保存下來。它不會操作電源。維護期間背景輪詢仍會繼續。

```sh
lcm resource observe workstation
lcm resource history workstation --limit 100
lcm resource events workstation --limit 100
lcm resource capabilities workstation
```

一份快照包含 OS 與 init 系統、boot ID、開機時間、CPU 與 load、記憶體與 swap、所選檔案系統的容量與 inode、介面狀態、可用的 PSI，以及所選 unit 的狀態。不會收集行程環境變數或指令列清單。

### 狀態與健康

- 最新的觀測新鮮且成功時，狀態為 `online`，否則為 `unknown`。狀態永遠不會是 `offline`：與機器同一台主機上的 LCM 無法觀測到這台主機已關機。
- `status.fresh` 表示最新的觀測是否在 `staleAfter` 內。缺少、時間在未來或已過期的觀測，健康讀為 `unknown`。文件變更後，在以新設定觀測之前也讀為 `unknown`。
- 原生健康是 `healthy`、`degraded` 或 `unknown`，並附上原因。門檻轉換使用持久化的連續樣本基準與 hysteresis。它會與資源的 checks 合併，方式見[資源](resources.md#狀態與健康)。
- 合併後的健康變化是 policy 可以回應的 `health.changed` signal。degraded 或 unknown 的機器不代表已斷電，也沒有任何 policy 節點可以讓它重新開機。

### 涵蓋範圍

每個資料來源各有自己的狀態與原因。`available` 表示可讀取並已解析，不代表健康。缺少選用的來源（PSI、日誌存取）只會降低該來源的涵蓋範圍，不會因此判定機器不健康。必要觀測失敗時，健康為 `unknown`。

### CPU 樣本

CPU 使用率需要來自同一次開機的兩個有效計數器樣本。第一個樣本、計數器重置、開機變更或過期的區間，都會讓 `cpuPercent` 維持 unknown；不會用 0 取代。

必要的 CPU 健康可能維持 unknown，直到下一個有效樣本。load average 保留原始值，並附上 CPU 數量作為參考。

### 設備身分

LCM 第一次觀測到這台機器時，會綁定一個由本機 machine-id 衍生的雜湊。原始的 machine-id 不會對外公開。這個機制無法區分被複製的 machine-id。boot ID 用來識別一次開機，與設備身分無關。

身分缺少或改變時，已驗證的控制會被擋下，直到管理員接受新的身分（[設備身分變更](#設備身分變更)）。

## 設備身分變更

某個樣本的 machine-id 雜湊與已綁定的不同時，身分讀為 `changed`。常見原因：資料庫還原到新硬體（[搬移主機](migration.md)），或重新安裝了 OS。

- 健康讀為 `unknown`，電源控制維持封鎖。觀測與歷史照常運作。
- 不會自動接受新的身分，因為意料之外的變更可能表示回應的是另一台主機。

要接受機器目前回報的身分，管理員要重新綁定：

```sh
lcm resource rebind-identity workstation --reason 'Host moved' --confirm workstation
```

主控台在 *身分變更* 橫幅的 *接受目前身分…* 提供同樣的操作（見[主控台](console.md#資源詳情)）；API 呼叫是 `POST /api/v1/resources/{resource}/identity/rebind`，帶 `If-Match` 與內容 `{reason, confirm}`。

### 重新綁定規則

- 重新綁定是管理員的直接請求。policy 會被拒絕。
- 除非機器在納管中、身分在新鮮的觀測中讀為 `changed`，且 `confirm` 是完全相同的機器名稱，否則會被拒絕。
- 它會取一個新樣本，並在儲存該樣本的同一個交易中，把該樣本的設備雜湊設為預期值。不完整的樣本（探測失敗、缺少身分或 boot ID），或再次符合舊身分的樣本，會被拒絕且不儲存。
- 它保留資源 ID、文件、版本、歷史、事件與維護。這個 ID 也是 helper 的 `controllerID` 與資安元件的 `machineId`，所以兩者都不會改變。
- 健康由重新綁定的樣本評估，因此健康變化會以一般的 `health.changed` signal 傳給 policy。機器沒有 lifecycle signal。

### 稽核與事件

- 稽核項目 `machine.identity.rebind` 記錄理由、先前與已接受的身分雜湊（machine-id 的 SHA-256，絕不是 machine-id 本身），以及它所結案的 operation ID。
- 控制事件 `machine.identity.rebind` 會進入資源時間軸與觀測串流。

### 未結案的 operation

重新綁定之後，不會留下任何仍可能執行的 operation。處於 pending 或 submitting 的請求會先結案，結案前會像還原時一樣查詢 helper 收據。

其他每個尚未解決的 operation，在確定無法再執行時會以未驗證方式解決（稽核為 `machine.operation.resolve`，帶 `identityRebind`）：它的請求綁定在與目前不同的開機上（helper 會拒絕），或是在同一次開機上有效期已結束，且 helper 顯示從未向 OS 提出請求。沒有收據不算數。

否則重新綁定會被拒絕。這個 operation 會保留，等身分再次讀為已驗證後手動解決。LCM 絕不重新送出 operation。

### 電源 helper 與維護

- 重新綁定不會讀取或變更電源 helper 的收據帳本與 `machine-power.json`，也不授予任何電源權限。
- 新硬體上的 helper 從空的帳本開始，必須像全新安裝一樣，為這台機器的 ID 完成佈建（[機器電源 helper](host-components.md#machine-power-helper)）。在那之前，電源請求會在預檢時失敗。舊主機的收據留在舊主機，無法確認新主機上的請求。
- 已啟用的維護會保留，並照常退出。退出需要比這些結案更新的健康觀測；如果重新綁定本身的樣本不夠新，請再觀測一次。

## 事件、缺口與歷史

輪詢會保存開機、健康、門檻與收集器的轉換。它只看得到樣本之間的差異，無法捕捉每一個短暫的變化。

### 日誌事件

日誌事件涵蓋預設命名空間中可存取的系統日誌裡，所選 unit 的紀錄。它們是通用的結構化 unit 紀錄，不是完整的 OS 稽核，也不是推論出來的 OOM 或當機診斷。

- 只儲存允許清單中的結構化中繼資料：來源、不透明的游標與去重身分、boot ID、來源與收錄時間、unit、嚴重度、分類與歷史狀態。
- 絕不儲存 `MESSAGE`、指令列、環境變數、堆疊追蹤、主機名稱，以及行程或使用者識別碼。原始日誌留在 journald。
- 確切的歸屬與欄位規則在解析器與檢查點契約中（[架構](architecture.md#套件契約)）。
- 快照、轉換基準、正規化後的事件、去重與掃描游標，會在發布之前以原子方式提交。資料庫寫入失敗時，不會推進持久的游標，也不會發布已提交的事件。
- 被過濾掉的已掃描資料列仍可推進檢查點，但不會留下不相關的中繼資料。游標是不透明的，不可當作時間戳記排序。

### 缺口與回補

- 回補有時間、資料列、指令時間與輸出的上限。
- 日誌輪替或清理、游標無法使用、權限變更、輸出格式錯誤或超過回溯範圍，都可能產生有紀錄的缺口並降低涵蓋範圍。未知的遺失數量維持未知。
- 游標無效時，會先記錄下來，再重新開始有上限的掃描。達到批次上限表示還有待處理的工作，不一定代表事件遺失。
- 還原時的紀錄會標為歷史，不可當作即時告警重播。
- LCM 不提供可靠的機器告警投遞，也沒有電源 policy 節點。

### 事件串流

已儲存的事件會以 `observation` 型別進入 server-sent event 串流，可用 `resourceId` 篩選（[API](api.md#事件)）。

串流是盡力而為：重新連線或溢位之後，請重新查詢持久的觀測、事件與 operation 端點。歷史事件可以更新主控台，但不是即時通知。

### 讀取歷史

`GET /api/v1/resources/{resource}/history` 回傳原始快照。加上 `?resolution=minute` 則回傳每分鐘的資料點。每個項目是 `{id, resourceId, type, observedAt, data}`：`type` 是資源型別，`data` 是該型別的量測值（機器或路由器快照）。

清單使用 `limit` 與不透明的 `cursor`。CLI 每頁接受 1 到 199 筆，輸出為 JSON 或 `-o yaml`；`lcm resource history` 讀取原始樣本，並接受 `--from`、`--to` 與 `--step`（[CLI](cli.md#資源指令)）。

- `from`（含）與 `to`（不含）都是 RFC 3339，用來限定觀測時間（分鐘資料點則為該分鐘）。`from` 必須早於 `to`。
- `step` 是至少 `1s` 的時間長度，例如 `5m`。它在每個區間只保留最新的快照，區間對齊 Unix epoch，所以 30 天的範圍只需要幾頁，代價是中間的樣本不會出現。
- 游標屬於回傳它的那次查詢。

歷史的順序依快照 ID，ID 隨觀測時間遞增：

| 查詢 | 順序 | `cursor` 接續 |
|---|---|---|
| 沒有 `from`、`to`、`step` | 最舊的在前 | 最後一個 ID 之後 |
| 有任何 `from`、`to`、`step` | 最新的在前 | 最後一個 ID 之前 |

最新的在前表示，提早停止的用戶端拿到的是範圍的近端，這正是趨勢圖需要的。繪圖時再把各頁反轉即可。

### 讀取事件

`GET /api/v1/resources/{resource}/events` 依收錄順序（ID）由舊到新回傳事件。加上 `order=desc` 則依事件發生的時間由新到舊回傳，時間相同再依 ID，所以缺口之後補回的事件會落在它們實際發生的位置。它的游標是不透明的，接續在最後一個事件之前；此時 `from` 與 `to` 限定的是發生時間。

## 保留

保留期限由共用的保留設定決定（[設定](operations.md#設定)）。

- 每分鐘資料點依分鐘與開機分組。它們保留最後的量測值，並對有效的 CPU 樣本取平均；不是每個指標的平均。
- 保留機制以有上限的批次刪除，並保留最新的快照基準。持久 operation 中的收據與完成證據，與事件保留期限各自獨立保留。
- 每個資源最多保留 200,000 筆原始快照（外加目前的原始基準）、200,000 個每分鐘資料點與 200,000 個事件，最舊的先移除。事件收錄時會立即套用事件上限；其餘由每小時的保留工作套用。
- 上限是以資源為單位，所以日誌暴增只會縮短這台機器的事件時間範圍，不會影響路由器。資料表與上限與路由器共用（[路由器](routers.md#觀測)）。
- 已結束的 operation（不含未解決的）會連同收據與完成證據，依 `LCM_OPERATION_RETENTION` 清除。未解決的 operation 會保留到解決為止。
- 上限是資料列預算，不是磁碟配額。SQLite 可能保留已釋放的頁面供重複使用，最新的原始基準也可能比一般的時間範圍存活更久。

## 維護與電源請求

電源控制預設停用（`LCM_MACHINE_POWER=false`、`lcm serve --machine-power=false`）。開啟旗標不會安裝 helper，也不代表已就緒；helper 是另外授權的安裝（[機器電源 helper](host-components.md#machine-power-helper)）。底層的路徑、協定與 OS 檢查屬於 helper 契約（[架構](architecture.md#套件契約)）。

- 只有從主控台、CLI 或 API 直接送出、且已驗證的管理員請求，才能進入或退出維護、送出電源請求或解決結果。
- 沒有供 policy 或 trigger 使用的機器電源節點，內部的 policy 操作者會被拒絕。
- 管理員 token 仍是程式用的憑證。LCM 不證明人在現場，也不提供通用的核准服務。
- 沒有可以取消已被接受的 OS 請求的指令。

### 電源請求

`reboot` 或 `graceful-shutdown` 是一個請求（`POST /api/v1/resources/{resource}/operations`），帶理由與 `confirm`（機器的完整名稱），外加 `If-Match` 與 idempotency key。理由會記錄在 operation（`requestReason`）、稽核項目，以及自動進入的維護中。

```sh
lcm resource reboot workstation --reason 'Kernel update' --confirm workstation
lcm resource operations workstation
lcm resource operation workstation <operation-id>
```

確認提示、`--yes`、`--acknowledge-impact` 與 idempotency key 旗標見 [CLI](cli.md#資源指令)。要求關機請用 `lcm resource shutdown`。

在任何變更之前，伺服器依序檢查：

1. 納管中的 Linux／systemd 主機，具備新鮮、已驗證且健康的觀測，以及必要的 OS 證據。
2. 受信任的 helper 設定、已驗證的 controller autostart，以及成功的 systemd／logind 檢查（helper 預檢）。
3. 沒有未解決的 operation，且文件版本是目前的版本。

接著在寫入閘門下的單一交易中，伺服器進入維護（若維護已啟用則略過），記錄理由、電源動作與工作負載清單，並儲存 operation 與其稽核項目。已啟用的維護會原封不動地沿用。被拒絕的電源請求不會留下維護。

- helper 會拒絕所有登入 session 與 inhibitor，並在送出時重複檢查。沒有強制覆寫的方式。
- 能力輸出會說明停用的前置條件，並指出 helper 預檢失敗的原因：電源控制未開啟（`LCM_MACHINE_POWER`）、helper 尚未設定、主機上的 helper 缺少或不受信任、尚未驗證 controller autostart，或正在驗證 LCM 自我更新。它不會保留，也不保證之後一定能送出。

### 維護

維護把共用的本機寫入閘門持久化，重新啟動後仍然有效。啟用期間，它會擋下服務動作、deploy 與回復、備份與作業、資源文件與階段的寫入、路由器重新開機、文件套用、policy 與模組變更、新的或恢復的 policy run，以及 self-deploy。觀測與讀取存取照常運作。

- 進入維護時，會以 409 拒絕有衝突且進行中的寫入，而不是中斷它們。
- 啟動時會先還原並對帳機器 operation 與閘門，之後自動化與手動寫入才開放。
- 若只想暫停本機寫入而不送電源請求，可單獨進入維護：`POST /api/v1/resources/{resource}/maintenance`，帶理由。
- `GET .../maintenance/preview` 列出已知的本機服務（名稱、版本、狀態）。帶預覽 `previewHash` 的進入請求，若這些內容之後有變，就會被拒絕；進入時會儲存該清單。

工作負載檢視並不完整：已註冊的服務不涵蓋所有行程、容器或相依項目。supervisor 的 autostart 明確標為未知，要由操作者自行確認。

- 維護不會停止或編排工作負載。請在送出電源請求之前自行準備好。
- OS、systemd 或 Docker 的 autostart 可能在 LCM 的動作之外啟動工作負載。維護不會變更這些設定，也不保證工作負載會保持停止。
- 確認後的請求，代表你知悉 controller 會停機、有未知的工作負載，以及需要手動復原。

維護，包含由電源請求進入的，會一直保持到明確退出。退出需要理由、沒有未解決的 operation，以及比維護進入時間與之後任何手動解決都新的、已驗證且健康的觀測。進入或解決之後，請先收集或等待新的快照再退出；仍然新鮮的先前結果不夠。

```sh
lcm resource resolve workstation <operation-id> --reason 'Checked by hand' --confirm workstation
lcm resource maintenance workstation exit --reason 'Update done' --confirm workstation
```

### Operation 狀態

controller 在 helper 準備或送出之前，就先儲存自己的意圖。重新啟動或交接結果不確定之後，會查詢 helper 獨立保存的持久收據。還原時絕不盲目重送。

operation 的狀態為 `pending`、`submitting`、`observing`、`succeeded`、`failed` 與 `indeterminate`。被接受與 CLI 成功結束，都不能證明已完成。

- **中斷的請求。** controller 在請求 helper 送出之前，先儲存 `submitting`。對帳（啟動時與每分鐘）、以同一個 key 重試，以及 resolve，會在查詢 helper 之後，讓停在 `pending` 或 `submitting` 的 operation 結案。
- **失敗或不確定。** 中斷的 operation 只有在仍為 `pending`，且 helper 沒有收據、或收據顯示從未向 OS 提出請求（prepared 或 failed）時，才是 `failed`。否則（包括無法查詢 helper 時）為 `indeterminate`，除非已驗證的重新開機已證明成功。
- **收據查詢。** 已儲存的收據是「已接受」的 operation，只靠觀測決定。其他未解決的 reboot，只有在期限之前的新鮮觀測顯示有新的開機時，才會查詢 helper。結果沒有變的 operation 不會被改寫。

#### 重新開機與關機的結果

- reboot 成功需要：相符且已接受的 helper 收據、同一個已驗證的設備、新的 boot ID，以及請求之後新鮮、必要且健康的觀測。只重新啟動 LCM 行程不算。
- 與機器同一台主機上的 LCM 無法證明已斷電。斷線、逾時或之後的 boot ID 變化，都無法確定關機已完成，所以這個 operation 維持未驗證。不支援開機，需要手動處理。

#### 授權視窗

helper 綁定的 `validUntil` 最多在請求建立後五分鐘，且不晚於授權的健康觀測變成過期的時間點。準備與送出時會重新檢查前置條件，controller 在送出柵欄之前會重新驗證持久化的觀測。

授權視窗與十分鐘的 reboot 觀測 `deadline` 是分開的。到期不會撤銷已被接受的 OS 請求。缺少 uptime 或其他必要證據，無法確定 reboot 成功。

#### 解決未知的結果

管理員可以在有新鮮且已驗證觀測的情況下，解決 `indeterminate` 的 operation，並記錄操作者與理由。

- 在原本的開機上，解決還需要 helper 綁定已過期，並且有一次查詢證明收據只有 prepared 或 failed。已接受、缺少或不確定的收據，不能靠等待來解決。
- 解決會保持未驗證的狀態，也不會退出維護。即使 reboot 已驗證成功，維護仍會保持啟用，直到明確退出。

## 退役與封存

```sh
lcm resource retire workstation --reason 'Decommissioned' --confirm workstation
lcm resource resume workstation --reason 'Back in service' --confirm workstation
lcm resource unmanage workstation --reason 'Archived' --confirm workstation
```

這些指令使用與其他機器寫入相同的寫入確認旗標（[CLI](cli.md#資源指令)），成功時印出一行（用 `lcm get` 讀取文件），並遵循共用的階段規則（[資源](resources.md#身分與階段)）。

- 退役會停止觀測與控制，但保留註冊與歷史。恢復納管會讓機器回到納管狀態。
- 解除納管需要機器已退役，它會封存機器並釋放啟用中的名額。
- 退役與解除納管都不會改變 OS 電源，也不會摧毀硬體。
- 未解決的 operation 會擋下階段變更。
- 退役再解除納管，不是接受設備身分變更的方法：重新註冊會讓機器得到新的 ID。

### 讀取封存

`GET /api/v1/resource-archives?type=machine` 列出已封存的機器；主控台用不可變的 ID 開啟它們的唯讀詳情（[主控台](console.md#資源)）。

`@<immutable-id>` 可在每個資源的讀取、版本、歷史、事件與 operation 端點中選取封存：

```sh
lcm get resources @<immutable-id> -o json
lcm resource events @<immutable-id>
```

- 封存的讀取仍受保留期限限制。
- 重複使用同一個名稱，會建立另一個擁有新 ID 的實體。單純的名稱選取的是啟用中的機器，絕不會把它的歷史與較舊的合併。

## 遠端機器

遠端機器是另一台使用 systemd 的 Linux 機器，透過 agent 回報給 LCM。agent 就是同一個執行檔的 `lcm agent` 子指令，由那台機器上的一行 root 指令安裝（[加入另一台機器](install.md#加入另一台機器)）。遠端機器只做觀測：LCM 不會在上面執行任何東西，agent 也不接受指令。

### 遠端機器文件

遠端機器就是 `adapter: agent` 的機器文件。每個設定欄位的效果都和本機機器相同（[設定欄位](#設定欄位)）。LCM 每次回應都會附上設定，agent 從下一次觀測起就採用變更後的文件。

```yaml
apiVersion: lcm/v2
kind: Resource
metadata:
  name: nas
spec:
  type: machine
  adapter: agent
  config:
    units: [smbd.service]
    journal: true
```

### 加入流程

1. 先建立文件，再建立加入代號：`lcm resource enroll nas`（加上 `--security` 會一併安裝資安元件）。指令會印出要在那台機器上執行的 root 指令。`lcm add machine nas --remote [--with security]` 一次完成這兩步（[CLI](cli.md#lcm-add)）。
2. 代號只能用一次，效期一小時。建立新代號會取消前一個尚未使用的代號。機器還有有效憑證時不會發出代號，必須先撤銷。
3. 在那台機器上以 root 執行該指令。它會從 LCM 下載 agent 執行檔，執行前先核對 SHA-256，用代號換取這台機器自己的憑證，再啟動 `lcm-agent` 服務。代號經由管線交給 agent，不會成為程序參數（[加入另一台機器](install.md#加入另一台機器)）。
4. `lcm resource agent nas` 顯示狀態（`notEnrolled`、`pending`、`active` 或 `revoked`）、憑證最後一次回報的時間，以及 agent 的版本、平台與已授予的項目。`versionMatches` 表示 agent 是否執行 LCM 自己的建置；不一致只是警告，不影響健康狀態，重新加入就會安裝目前的建置。

主控台在機器的「設定」分頁顯示同樣的狀態、加入指令與「撤銷…」（[主控台](console.md#設定分頁)）。

指令中的位址是那台機器連到 LCM 用的位址：`--server-url`、`LCM_AGENT_URL`，未設定時用建立代號那個請求所連到的位址（[設定](operations.md#元件)）。loopback 位址絕不取自請求，因為在那台機器上它指的是機器本身：透過 SSH 通道連到 LCM 的管理者要明確傳入位址。

使用 [agent channel](operations.md#agent-channel)（`LCM_AGENT_LISTEN`）時，位址一律是 `LCM_AGENT_URL`，`--server-url` 只能重複同一個值，而且指令還會帶有 LCM 自己 CA 的釘選值，所以遠端機器既不需要 Tailscale，也不需要公開憑證。此時 agent 只信任那個 CA。

### Agent

- agent 使用和本機機器相同的有上限探測來觀測，每個間隔透過 HTTPS 推送一份報告給 LCM（LCM 使用 agent channel 時，依加入時儲存的 CA 驗證）：快照、設備身分雜湊，以及所選 unit 的日誌事件。
- 它以動態的無特權使用者執行，可以讀取日誌。憑證只有 root 能讀，由 systemd 交給服務。
- LCM 無法連線時，它會繼續觀測並暫存最多 120 份報告，以 5 秒到 5 分鐘的退避時間重試。暫存滿了會丟掉最舊的報告並計數。日誌事件會從上次被接受的位置重新讀取，所以只要事件還在日誌裡，丟掉報告也不會遺失日誌事件。
- 憑證被拒（已撤銷，或機器已解除納管）時，agent 每 5 分鐘重試一次。
- 在那台機器上執行 `sudo /usr/local/lib/lcm-agent/lcm agent status` 會印出投遞狀態：最後一次回報、最後的錯誤、暫存與丟棄的報告數，以及資安 relay 是否在監聽（[遠端機器上的 collector](security.md#遠端機器上的-collector)）。

### 遠端健康與身分

- 健康判斷規則和本機機器相同。agent 停止回報後觀測會過期，健康狀態變成 `unknown`，不會變成 `offline`。
- 一個憑證只能替自己的機器回報。報告、歷史、事件與保留規則都和本機機器共用同一套儲存，但有下列限制。
- LCM 把報告視為不受信任機器的輸入。只接受固定來源，以及所選檔案系統、網路介面與 unit 的涵蓋狀態；每份報告最多 16 KiB 的編碼後快照與 1,000 個日誌事件。
- 觀測時間與已儲存的觀測相距小於回報間隔（間隔的一半，至少 5 秒）的報告會以 409 拒絕，agent 會丟棄。報告可以一次湧入 120 份（agent 的暫存，離線後一併送出），之後每個回報間隔一份；超過時 LCM 回應 429，agent 保留報告並退避。boot ID 一分鐘內最多接受變更一次（否則 429），因為每個新的開機都會增加一個每分鐘資料點與事件。這些計數存在記憶體中，所以 LCM 重新啟動後每台機器會重新得到一次完整的湧入額度。
- 遠端機器最多保留 50,000 筆原始快照、150,000 個每分鐘資料點與 50,000 個事件，少於本機機器的 200,000。
- 加入後的第一份報告會綁定設備身分（[設備身分](#設備身分)）。每次加入都會清除綁定，所以撤銷後重新加入就能接受重灌或更換過的硬體，取代 `rebind-identity` 的角色。
- 遠端機器不提供 `observe`、維護、電源請求與 `rebind-identity`（原因 `remoteObservationOnly`）。

### 撤銷 agent

`lcm resource revoke-agent nas --reason R --confirm nas` 會撤銷憑證並取消尚未使用的代號，LCM 會拒絕 agent 的下一個請求。解除納管機器也會撤銷。要讓機器重新加入，先撤銷，再建立新代號並執行新的指令。從機器上移除 agent 的步驟見[移除已加入的機器](install.md#移除已加入的機器)。

## 選用工具

安裝外部工具（lm-sensors、smartmontools、Netdata、node_exporter）不會新增 LCM 的連接器或收集器。LCM 的 Prometheus 檢查查詢的是 Prometheus API，不是 exporter 的 `/metrics`。

- 註冊機器不會做相依檢查、日誌權限檢查、helper 安裝，也不會執行真正的電源操作。
- 主機本身關機時，LCM 無法監控或通知。獨立的外部監控與可靠的告警投遞，需要另外的基礎設施。
- 遠端機器的控制（維護、電源）、遠端服務執行、獨立的開機與關機證據、硬體收集器與完整的監控整合，都屬於 roadmap 項目（[Roadmap](roadmap.md)）。
