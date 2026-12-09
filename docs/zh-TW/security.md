[English](../security.md) | 繁體中文

# 安全觀測與通知投遞

資安整合預設停用。它的觀測管線會調和已持久化的本機 Machine 觀測與既有的服務健康檢查，接受經過淨化的收集器輸入，並把 incident 持久化，另可選擇有界的 Konata 投遞。觀測與投遞不會執行任何生命週期或主機的變更。選用的[操作控制](#資安-console-與操作控制)使用另一個受限的 helper，處理經過明確確認的主機變更。選用的[主機元件](#主機元件)會安裝收集器、稽核監看、完整性檢查與那個 helper。

## 設定

在既有的 LCM 環境檔中設定這些變數（[README](README.md#設定)），然後重新啟動 LCM：

```ini
LCM_SECURITY_ENABLED=true
LCM_SECURITY_MACHINE_ID=<immutable registered Machine id>
LCM_SECURITY_KONATA_URL=http://127.0.0.1:4100/notifications/security-alerts
LCM_SECURITY_TOKEN_SECRET=konata-notify-key
```

請先註冊本機機器資源（`type: machine`）。請使用它的 `id`，而不是可變動的顯示名稱。投遞是選用的；若要啟用，請先為預定的私人 Discord 頻道設定一個 Konata 路由。token 變數裝的是 LCM secret 的**名稱**；relay 的 bearer 值仍留在既有的 secret 目錄中。目的地必須是字面的 loopback HTTP 位址，帶有一個通知路由，且不含憑證、query 或 fragment。Adapter 會拒絕重新導向。

同時省略 `LCM_SECURITY_KONATA_URL` 與 `LCM_SECURITY_TOKEN_SECRET`，就會啟用觀測與收取，但不發送訊息。這類 incident 的投遞顯示為 `disabled`；進入這個模式時，會以原子方式取消先前待處理的佇列，並把那些投遞標記為 disabled。之後再啟用投遞，不會重播那份歷史積壓。設定 `LCM_SECURITY_ENABLED=false` 會停止收取、輪詢與投遞，取消待處理的投遞，並保留既有的 incident 歷史。

## 觀測與 incident 行為

每分鐘執行一次的調和器，會讀取目前已持久化的 Machine 快照與服務檢查結果。通知投遞在另一個 worker 中執行，所以 relay 逾時不會拖慢觀測的調和。Machine 資源警報沿用 Machine 文件的連續樣本與恢復 hysteresis；已設定的服務檢查失敗門檻仍是權威。CPU 或記憶體壓力絕不會導致自動封鎖。連續兩次每分鐘輪詢中，Machine 觀測缺漏、未知或過期，會產生獨立的監控缺口 incident。比檢查間隔的兩倍（至少一分鐘）更舊的服務觀測，會被歸類為缺口而不是攻擊，同樣要在兩次每分鐘輪詢之後才認定，以避免啟動時的雜訊。原始的 monitor 失敗訊息不會被轉發。

進度 checkpoint 與 incident 條件能撐過重新啟動。調和器使用目前的狀態，而不是重播 journal／歷史或有損的 SSE bus。Machine 與它的服務保有各自獨立的身分；incident 的時間戳與不可變的 Machine id，讓它能與它們既有的監控歷史比對。

條件是 `(machineId, service, source, fingerprint)`。第一次即時觸發會開啟一個不可變的 incident id；重複的事件更新同一個 episode，恢復則更新同一則訊息。恢復之後再次觸發，會開啟新的 episode 與訊息。即使收取與投遞嘗試發生競爭，待處理的更新仍保有最新的修訂版本。

### 通知分級

每個 incident 都會被記錄並列出；它的分級在開啟時就固定，並決定它在預設的 `important` 預設組合下是否通知：

| 分級 | 何時通知 | 條件 |
|---|---|---|
| `immediate` | 開啟時 | 稽核到的帳號、ssh、sudoers 或 cron 的變更；[未歸於 LCM](#稽核變更的來源)的 deploy、systemd 與 nginx 變更；AIDE 的變更或錯誤；稽核紀錄遺失、稽核停用或規則缺少；收集器佇列遺失 |
| `sustained` | 只有在寬限期（預設 15 分鐘）之後仍在觸發時 | 收集器積壓、逾期或缺少的報告、無法讀取的輸入；Machine 資源壓力與觀測缺口；Nginx 伺服器錯誤 |
| `record` | 永不 | LCM 自己的變更（`change:<category>:lcm`）、探測、短暫的收集缺口（截斷、輪替、容量、解析、過大、部分、流量指標）、乾淨的 AIDE 檢查、服務健康（monitor 警報已經回報它） |

在 `important` 之下，進行中的 incident 只有在已公告的 episode 恢復，或嚴重度升高時，才會再次通知；在寬限期內就恢復的 sustained 條件，不會發送任何東西。`all` 預設組合保留較早的行為：每個達到或超過最低嚴重度的 incident 都會通知，更新合併為每個冷卻期（預設十五分鐘）一次，恢復與嚴重度升高則略過冷卻。這個伺服器還不認得的收集器條件，是 `sustained`。

稽核到的變更與收集器的一次性缺口，絕不會回報恢復。它們的 incident 會在一天沒有新的報告之後結束：狀態變成 `ended`，與 `resolved`（已恢復）分開顯示，之後的報告會開啟新的 incident。未確認的 `immediate` incident，在它結束之後仍留在首頁的注意事項清單上，直到有人確認它。

console 依條件把 incident 分組（`GET /api/v1/security/incident-groups`），所以一週內清除了 40 次的積壓，只是一列帶有計數。Incident 的標題與細節是 console 翻譯的訊息碼；收集器的英文摘要仍然可以取得。

### 稽核變更的來源

收集器讀取核心為每個稽核到的變更所記錄的可執行檔路徑。只有在以下全部成立時，變更才算 LCM 自己的（`origin=lcm`）：可執行檔恰好是 `/usr/local/libexec/lcm-deploy-helper`（`lcm host apply` 安裝的固定版本 deploy helper）、程序以 root 執行（uid 與 euid 都是 0），並且它的 login UID 未設定，就像由 LCM 的 systemd unit 啟動的程式那樣。其他一切都是 `origin=other`，包括可執行檔路徑缺少、不在核心編碼中，或二進位檔已被取代（`… (deleted)`）的變更。LCM 自己的變更，fingerprint 是 `change:<category>:lcm`；其他變更維持 `change:<category>`。每則摘要都會說明來源。

僅憑可執行檔，無法判斷是誰在驅動通用的工具。由 shell、`cp`/`mv`、systemd（例如 `systemctl enable` 建立的連結）或 `python3` 所做的變更，即使是 LCM 啟動的，仍是 `other`。這包括 self-install 取代 `/usr/local/bin/lcm`，所以 self-deploy 仍會通知，也包括資安 helper 自己的變更。營運者以 `sudo` 執行的指令會保留營運者的 login UID，並刻意維持 `other`。路徑是在程序自己的 mount namespace 中解析的，所以在另一個 namespace（例如容器）中、能寫入受監看的主機路徑的 root，可能呈現相同的路徑：這項歸屬只能對沒有 root 的攻擊者有幫助。AIDE 仍會檢查 helper 的二進位檔與所有受監看的路徑，完整的紀錄也仍在本機稽核日誌中。

當服務資源被解除納管時，調和會讓它對已設定的 Machine 既有的 episode 退役，取消待處理的投遞，並釋出作用中條件的容量。歷史會明確標示 `retired`，這並不代表服務已恢復。外部收取仍然不能引用未知的服務。任何已在進行中的 HTTP 請求可能會完成，但它延遲的結果無法恢復已取消的佇列，也無法覆蓋退役的狀態。

## 收集器契約

`POST /api/v1/hooks/security` 接受 session 與 admin 或 `ingest` token。`ingest` token 不能讀取 incident 或其他管理員資源。本文大小上限為 16 KiB，未知的屬性會被拒絕：

```json
{
  "eventId": "collector-stable-event-id",
  "machineId": "registered-immutable-machine-id",
  "service": "optional-existing-service-name",
  "source": "nginx",
  "fingerprint": "auth-abuse",
  "status": "firing",
  "severity": "warning",
  "summary": "Sanitized route-category traffic summary",
  "observedAt": "2026-11-01T00:00:00Z",
  "historical": false
}
```

來源是 `nginx`、`auditd`、`aide` 或 `collector`；`machine` 與 `service` 保留給原生觀測使用。Status 是 `firing` 或 `resolved`；severity 是 `info`、`warning` 或 `critical`。Summary 必須包含 1 到 500 個可列印字元。請不要送出原始日誌、query string、本文、cookie、token 或指令輸出。`eventId` 與 `fingerprint` 使用 1 到 100 個取自 `[A-Za-z0-9._:-]` 的字元，並以英數字元開頭。事件 id 在所有收集器之間是全域唯一的。完全相同的重試會回傳原本的收據；對既有 id 送出不同的本文會回傳 409。冪等性受事件保留／容量限制。

伺服器會驗證納管中的不可變 Machine id 與任何選用的服務。時間戳容許未來五分鐘的偏差與三十天的歷史。比十分鐘更舊的事件、明確標示為歷史的事件，以及比該條件最新觀測更舊的事件，會被儲存，但不會修改即時的 incident。被接受的事件回傳 202，帶有 `accepted`、`duplicate`、`incidentId`（對歷史事件，或沒有作用中 incident 的恢復，可能是空的）與 `historical`。

## 型別化流量觀測

`POST /api/v1/hooks/security/traffic` 接受相同的憑證與 16 KiB 的上限，但使用另一套量測模型：

```json
{
  "machineId": "registered-immutable-machine-id",
  "service": "web",
  "windowStart": "2026-11-01T00:00:00Z",
  "windowEnd": "2026-11-01T00:01:00Z",
  "category": "auth",
  "requests": 12,
  "status429": 0,
  "status5xx": 0,
  "requestTimeSumMs": 120,
  "requestTimeMaxMs": 20,
  "responseBytes": 2400,
  "requestBytes": 900,
  "dryRunHits": 0
}
```

分類為 `auth`、`api`、`upload`、`socket`、`static` 與 `other`。視窗的長度必須為正，最多一小時，並遵守相同的歷史與未來偏差界線。計數器是非負整數；時間值是有限的毫秒。子計數器不可超過 requests，最大時間不可超過總和。一般的流量量測**絕不會開啟或恢復 incident**。收集器在送出之前會先讓視窗定案。相同 Machine／服務／分類的視窗重試是冪等的；內容改變則回傳 409。這份歷史有它自己的 100,000 列與三十天上限，足以涵蓋六個每分鐘分類超過七天的資料。請以總和／計數來儲存平均值，而不是對先前的平均值再取平均；`requestBytes` 是 Nginx 的 `request_length`，包含協定／標頭的額外負擔，而 `responseBytes` 是 `bytes_sent`，不只是回應本文。

## 投遞、上限與檢視

SQLite outbox 最多保存 1,000 個待處理的 incident。到期的批次每分鐘最多送出 20 則訊息。失敗的嘗試依序在 1、2、4、8、16、32，然後 64 分鐘之後重試；待處理的投遞在七天後過期。每個 PUT 都以已持久化的 incident id 作為鍵，跨重試與重新啟動皆然。因此成功的 PUT 之後發生當機，重試時會更新同一則 Konata 訊息。

事件儲存區最多保留 10,000 個封包與三十天的歷史；incident／條件鍵上限為 2,000。沒有待處理投遞、已結束的 incident 會優先騰出空間。容量完全被作用中的項目占滿時，會以 503 拒絕新的條件，而不是悄悄刪除進行中的 episode。已恢復的歷史在三十天後過期。已結束的通知測試 episode，即使資安停用時，也依 `LCM_OPERATION_RETENTION`（[設定](README.md#設定)）清理，已結束的主機操作也一樣。佇列溢位與過期會被計數並記錄在 incident 上；它們不會被當作成功的通知。收集器需要自己的、有界的重試佇列來應付 LCM 的中斷，並且應該對外提供被拒絕的收取數量。

管理員端點：

- `GET /api/v1/security/status`：啟用／投遞設定、待處理與失敗的計數、累計的溢位／過期、最新的處理錯誤與最後一次輪詢時間。
- `GET /api/v1/security/traffic?limit=50&cursor=...`：型別化的分類計數器、延遲總和／最大值，以及供 Machine／服務歷史比對的視窗時間。
- `GET /api/v1/security/incidents?limit=50&cursor=...`：穩定、最新在前的分頁、來源身分、嚴重度、觸發中／已恢復的狀態，以及投遞失敗的細節。

[OpenAPI 文件](../../internal/api/openapi.yaml)定義了回應的 schema。操作性的狀態變更都會被稽核，且不含 secret 值或原始摘要。

console 以一行狀態列開頭（監控狀態、通知模式、最後一次檢查；投遞失敗、資料過期或通知關閉時，它會變成紅色或琥珀色並指出問題），並把這個模組分成四個分頁：*事件*（需要注意的未確認 incident，然後是過去七天中每個反覆出現的條件各一列，帶有它的分級、計數與 incident）、*流量*、*主機防護*（auditd、AIDE 與 Nginx ingress 的結論卡片、有問題的收集來源，以及每項設定都收合成一個摘要列，點開就是它的表單；未設定 helper 時則是設定指南）與*通知*（預設組合、寬限期，以及在進階之下的冷卻期、最低等級與測試通知）。先前的 `/security/overview`、`/security/rules` 與 `/security/checks` 位址會重新導向到事件與主機分頁。

同一台工作站上的 Konata relay（及它的資料庫）與 LCM 共用故障域。主機或網路中斷時，這個系統無法發送。Discord 的摘要不是完整的主機外鑑識日誌，而且編輯訊息並不保證會有新的手機推播。

即時的就緒狀態需要一個成功的輪詢時間戳，而不只是健康的 Machine API 回應。

## 資安 console 與操作控制

經過驗證的**資安**頁面提供概況、incident、量測到的流量、通知規則與完整性檢查。每個資安的讀取或管理路由，都需要管理員 session／token；ingest token 仍然只能用來送出。

瀏覽器的變更操作使用既有的同源保護。OpenAPI 仍是 API 契約；前端使用它產生的型別。

Incident 的詳細資料與過濾會保留偵測器的狀態。營運者的確認、註記與靜音是另外儲存的，連同行為者、原因、版本與有界的歷史。處理／設定的更新需要顯示的強 `If-Match` 版本（一開始包括 `"0"`）；過期的編輯會回傳 409。靜音最長 24 小時，保留收取與歷史，並把最新的待處理通知延後到靜音結束。確認絕不代表已恢復。每個 incident 保留 100 筆處理項目；通知設定以原子方式，連同它們的原因，保留 100 個有效版本。

已持久化的通知偏好提供啟用與否、預設組合（`important`，即預設值，或 `all`；見[通知分級](#通知分級)）、sustained 條件的寬限期（60 到 86400 秒），以及在 `all` 預設組合下的 60 到 86400 秒冷卻期與最低嚴重度。省略預設組合或寬限期的更新，會保留已儲存的值。不可變的 root 啟用設定與 relay 設定優先。停用投遞會取消佇列；啟用它不會重播那段已取消的歷史。即使低於最低觸發嚴重度，已送達過的 incident 仍可收到恢復更新。測試端點為每個穩定的請求 ID 建立一個有標示、由伺服器信任的 episode；只有在觸發的投遞成功之後，它才會把恢復排入佇列，所以只有兩個修訂版本都出現在同一則訊息上時，才接受這次測試。測試限制為每五分鐘一次，不能擠入已滿的佇列，而終止性的失敗會釋出作用中的容量。收集器提供的 fingerprint 無法繞過嚴重度過濾。目的地與憑證無法透過這個 console 編輯或讀取。

流量的過濾條件包括 Machine、服務（`__unassigned__` 代表選取沒有服務的）、分類與時間。序列需要完整包含的觀測，最多七天與 1000 個 UTC 區間。計數器歸屬於它的觀測起點所在的區間；延遲平均值使用總和／請求數，最大值使用來源的最大值。觀測到的 RPS 使用實際觀測區間的聯集，對外以 `observedSeconds` 提供。跨區間的觀測不會依比例分割。缺少的區間不存在；量測到為零的視窗則保持區別。HTTP 位元組不是網卡頻寬，也不推論百分位數或來源 IP 排名。

主機變更透過 `internal/securityhost` 送到固定的、不帶引數、屬於 root 的 JSON helper。它們需要綁定摘要的預覽、原因、明確的確認與穩定的操作 ID。回應遺失之後，請查詢原本的操作；結果不確定的操作絕不會被盲目重播。沒有 `LCM_SECURITY_MACHINE_ID` 時，`GET /security/host` 回應 200 並帶有 `configured: false`，而每項功能都停用；console 會顯示設定指南並停止輪詢。缺少或不相容的 helper 維持唯讀，量測值為 unknown。必要的稽核涵蓋範圍無法停用，選用的範本需要本機 root 核准，而且 helper 沒有任何啟用它們的操作。基準的申請與 AIDE 範本的選擇，需要本機 sudo 的審閱；網頁應用程式無法取代或接受完整性基準。完整的原始報告留在本機；UI 收到的是有界的狀態、已設定的目標與計數。儲存在 helper 受保護的日誌中的 `actor`，是由它的呼叫者宣告的，helper 並不驗證：任何能以 `lcm` 帳號執行 helper 的 sudo 入口的東西（包括資源文件中的指令，它們以 `lcm` 執行），都可以指名任何行為者。請只把它當作參考；LCM 的稽核紀錄（`security.host.preview`、`security.host.apply.start`、`security.host.apply`）才是誰要求變更的權威紀錄。[主機 helper 契約](../../deploy/security/README.md)負責 helper 的特權路徑、上限、受保護的收據與復原流程；[主機元件](#主機元件)會安裝它。

## 主機元件

[`lcm host apply`](operations.md#安裝) 的選用 `security` 元件會安裝主機端：核心稽核監看、精選的 AIDE 完整性檢查、餵給[收集器契約](#收集器契約)的淨化收集器、Nginx 流量觀測，以及[操作控制](#資安-console-與操作控制)的受限 helper。它的原始碼是 [`deploy/security/`](../../deploy/security/)（Python 3 標準函式庫），內嵌在 `lcm` 中。

### 設定

```json
"components": {"security": {"machineId": "<immutable Machine ID>", "watch": {"deploy": ["/opt/extra"]}}}
```

`machineId` 是收集器所回報的、已註冊的 Machine。受監看的路徑是固定的分類，加上 `watch`（每個分類最多 32 個絕對路徑）。不存在的路徑會被略過並回報。稽核監看記錄寫入與屬性變更；AIDE 檢查相同的路徑，再加上 `sudo`、`sshd`、`nginx`、Python 二進位檔與元件的程式。

| 分類 | 路徑 |
|---|---|
| `accounts` | `/etc/passwd`、`/etc/group`、`/etc/shadow`、`/etc/gshadow` |
| `ssh` | `/etc/ssh`、root 與 `/home` 之下各帳號的 `~/.ssh` |
| `sudoers` | `/etc/sudoers`、`/etc/sudoers.d` |
| `cron` | `/etc/crontab`、`/etc/cron.*`、`/var/spool/cron/crontabs` |
| `systemd` | `/etc/systemd/system`、`/etc/systemd/user`、`~/.config/systemd/user` |
| `deploy` | `/usr/local/libexec/lcm*`、`/usr/local/bin/lcm`、`/etc/lcm`，以及 [`services`](operations.md#服務授權)中每個授權（`external` 的除外）的 `/opt/<service>`、`/etc/<service>` |
| `nginx` | `/etc/nginx` |
| `probe` | `/var/lib/workstation-security/audit-probe`（僅供驗收探測；不可擴充） |

收集器每分鐘為每個分類、login UID、effective UID 與結果轉送一則稽核摘要，並附上紀錄筆數，所以寫入數千個受監看檔案的部署，不會把它的佇列填滿。摘要從紀錄自己的 `key=` 欄位取得規則 key，從 `comm=` 之前的欄位取得身分，所以程式名稱無法冒稱另一個分類或帳號。AIDE 會略過 `/opt/<service>`：每次部署都會改變它，它的 release 屬於 root，而且 LCM 會記錄每次部署（`/opt/<service>` 的稽核監看仍然保留）；它會檢查 `/etc/<service>` 與系統分類。完整性範圍本身的變更（新的授權、新的 `watch` 路徑），會讓下一次 AIDE 檢查回報差異，直到基準在本機被審閱並接受為止。

收集器把 Nginx 觀測日誌的每一行都視為不可信，因為網頁伺服器的帳號可以寫入它：不是格式正確的 JSON 物件的行，會被丟棄並計數，每個視窗最多計算 64 個不同的服務（其餘計為未指派），而來自該日誌的項目最多只能占 1,000 個佇列位置中的 600 個，並且最先被丟棄，所以它們絕不會擠掉稽核、AIDE 或健康事件，這些事件也是優先投遞的。每個輸入的批次都連同它的游標一起做 checkpoint。

### 安裝的檔案

元件會保留它所接管的安裝的路徑；沒有任何一個帶有日期。

| 路徑 | 內容 |
|---|---|
| `/usr/local/lib/workstation-security/{runtime.py,install.py}` | 收集器與報告程式；供本機營運者動作使用的安裝程式副本 |
| `/usr/local/libexec/lcm/security-host/helper.py` | 受限的 helper（在僅限 root 的目錄中） |
| `/etc/sudoers.d/lcm-security-host` | 讓 `lcm` 只能以 helper 執行 `python3 -I` |
| `/etc/lcm/security-host/policy.json` | Helper 的 policy：元件轉譯的檔案的摘要、AIDE 排程、範本、Nginx 門檻 |
| `/var/lib/lcm-security-host/` | Helper 的日誌與本機核准收據 |
| `/etc/workstation-security/` | `collector.json`、`aide.conf`、`ingest-token`（root 0600） |
| `/var/lib/workstation-security/` | AIDE 基準 `aide/aide.db`、報告、收集器狀態、日誌輪替狀態、`backups/transactions/` |
| `/etc/audit/rules.d/50-workstation-security.rules` | 受管理的監看，key 為 `wssec_<category>`；已核准的選用範本放在 `60-lcm-security-optional.rules` |
| `/etc/nginx/conf.d/20-workstation-security.conf` | 觀測日誌格式與每個分類的 dry-run zone |
| `/etc/nginx/lcm/hooks/<service>/<category>-10-observation.conf` | Ingress location 所引入的 dry-run 門檻 |
| `/var/log/nginx/workstation-security.jsonl`、`/etc/logrotate-workstation-nginx-security.conf` | 觀測日誌（root:workstation-security 0640）與它的輪替設定 |
| Unit `workstation-security-collector.service`、`-audit-status.timer`、`-aide.timer`、`workstation-nginx-security-logrotate.timer` | 收集器、每分鐘的稽核健康檢查、每日的 AIDE 檢查、日誌輪替 |
| `/etc/lcm/workstation-security.env`、`lcm.service.d/60-workstation-security.conf` | LCM 讀取的[設定](#設定)；只在缺少時寫入，之後只檢查 `LCM_SECURITY_ENABLED=true` 與所設定的 Machine |

### Nginx 觀測

[Ingress 元件](operations.md)會在它轉譯的每個 location 中設定 `$lcm_service` 與 `$lcm_category`（`api`、`auth`、`upload`、`socket`、`health`、`static`）。觀測設定讓兩者的預設值都是空的，所以 ingress location 之外的請求既不被記錄也不被計數，`health` 也不被記錄。收集器依服務與分類送出流量（未知的分類計為 `other`）。`auth`、`api`、`upload` 與 `socket` 的門檻保存在 helper 的 policy 中，並轉譯成每個被授權的服務與分類各一個 hook 檔案；它們保持在 dry-run 模式。Helper 的 `nginx.configure` 會在 `/run/lcm-ingress.lock` 之下重新轉譯它們，這個鎖也是 ingress 元件變更 Nginx 時使用的鎖；`apply`、移除與還原，從它們第一次變更 Nginx 到任何回復結束為止，都持有同一個鎖。最多觀測 64 個服務。Helper 只固定元件所轉譯的檔案，所以 ingress 的變更絕不會算作 drift。沒有安裝 Nginx 時，流量觀測是關閉的。

### 安裝、接管與升級

`sudo bin/lcm host apply` 會把它那份建置結果的 `install.py`、`runtime.py` 與 `helper.py` 放進僅限 root 的暫存目錄，執行 `python3 -I install.py plan`，然後以 stdin 上想要的狀態執行 `apply`，最後才安裝 sudoers 規則。`--check` 只執行 `plan`，它不改變任何東西。升級也是如此：從經過審查的 checkout 執行 `make build && sudo bin/lcm host apply`。之後請透過 LCM 帳號的 `GET /api/v1/security/host` 驗證該元件，而不是用僅限 root 的狀態探測。`apply` 在元件自己的檔案之外會變更的內容：

- 在缺少時以 `apt-get` 安裝 `auditd` 與 `aide`，以及系統帳號 `workstation-security`（沒有登入 shell）；
- 設定 `/etc/audit/auditd.conf` 中的 `max_log_file`、`num_logs`、輪替與 `SYSLOG` 動作以及 `log_group`，並設定 `/etc/default/aide` 中的 `CRON_DAILY_RUN=no`，保留其他每一行；
- 記錄並停用廠商的 AIDE timer（`vendor-timers.json`）；
- 記錄並設定 `/var/log/audit` 為 root:workstation-security 0750，其日誌為 0640，保留 auditd 為已輪替日誌所設的唯讀 0440（`audit-dir.json`）；
- 只載入受管理的監看：絕不清除其他 runtime 規則，並且不使用 `augenrules --load` 來產生開機規則；
- 驗證（`nginx -t`）並 reload Nginx，並檢查 helper 會回應狀態請求。

當稽核設定是不可變的（`-e 2`）、`auditd.conf` 指名另一個日誌檔案、收集器帳號有登入 shell 或其他群組、輸出路徑含有 symbolic link 或非 root 的上層目錄，或既有的 policy 或收集器設定指名另一個 Machine 時，`apply` 會拒絕，且不改變任何東西。

**接管。** 在有較早、手工安裝版本的主機上，第一次 `apply` 會保留 AIDE 基準、報告、收集器狀態、token 值、helper 日誌與核准、AIDE 排程與已核准的範本。它會把 `policy.json` 轉成版本 2，門檻取自被取代的 Nginx 檔案，取代觀測設定，移除 `/etc/nginx/workstation-security/`（那裡有任何不是安裝程式所建立的檔案時，它會拒絕），把日誌輪替狀態從它帶日期的目錄複製出來，並把 token 限制為僅限 root。這段期間它持有先前 helper 的鎖（`/var/lib/lcm-security-host/control.lock`）。監看會重新計算：在專案仍以它們自己的 root 工具部署的主機上（直到它們的服務改由 LCM 部署為止），請把那些目錄列在 `watch.deploy` 中，否則它們就不再受監看。Ingress 尚未提供服務的 location 不會被觀測。

**交易。** 每次 `apply` 與移除，都會把每項變更記錄在 `/var/lib/workstation-security/backups/transactions/<id>/` 中，連同它所取代的每個檔案的副本，並記錄它啟用、啟動、停用或停止的 unit；失敗的執行會復原它自己的交易，包括 unit 與核心的稽核監看，並在檔案已還原時重新啟動收集器。`sudo bin/lcm host security revert --check|--apply [--transaction <id>]` 會在它所變更的檔案此後都沒有被改過時，復原最近的一筆（否則它會指出該檔案，且不改變任何東西）。Helper 在安裝之後會刻意重寫某些檔案：它的 policy，以及 policy 所固定內容的檔案（Nginx 的 zone 與 hook、AIDE 排程、選用的稽核規則）。這些不會阻擋還原；手動編輯則不符合固定的內容，仍然會阻擋。當還原一次安裝而移除該元件時，它也會移除 helper 在那之後寫的選用檔案（並卸載它們的稽核監看），然後是主機設定在它周圍安裝的東西：sudoers 規則、`lcm.service` 的 drop-in 與該 drop-in 載入的設定檔，接著重新啟動 `lcm.service`。與主機設定所寫內容不同的 drop-in 會連同它的設定檔一起保留；帶有其他設定（例如 Konata 投遞）的設定檔也會保留，只是在 drop-in 消失之後不再被讀取。此後寫入的資料（報告、輪替狀態、記錄的權限）、已安裝的套件與帳號都會保留；請在 LCM 中撤銷 ingest token。最新的 10 筆交易會保留；較舊的連同它們的檔案副本（其中可能包含 ingest token）會被刪除。

**鎖。** 安裝程式持有 `/run/lcm-security.lock`，最多等待它一分鐘。在它等待與工作期間，`/run/lcm-security.pending` 會讓 helper 拒絕新的請求，所以 `lcm` 帳號無法透過一再呼叫 helper，來讓 root 拿不到鎖；超過一小時、由被中斷的執行留下的檔案會被忽略。

### Ingest token

當 `/etc/workstation-security/ingest-token` 缺少時，`apply` 會建立一個名為 `security-collector` 的 ingest scope API token（`lcm token create --scope ingest`，以 `lcm` 執行），透過 stdin 交給安裝程式，並以僅限 root（0600）的方式儲存；當安裝程式之後失敗時，`apply` 會再次撤銷該 token。收集器 unit 以 systemd credential（`LoadCredential=`）讀取它。要輪替它：撤銷舊的 token（console，或 `sudo -u lcm lcm token list` 與帶有 `--data-dir /var/lib/lcm` 的 `token revoke <id>`），刪除該檔案，再執行 `sudo bin/lcm host apply`。

### AIDE 基準

`apply` 絕不建立或接受基準。檢視主機之後（`sudo python3 -I /usr/local/lib/workstation-security/install.py review` 會寫出僅限 root 的報告：套件驗證，以及 LCM 自己的 root 工具、`/usr/local/bin/lcm`、`/usr/local/libexec/lcm*` 與元件的程式的摘要，讀取時不跟隨連結），請在本機以 `sudo python3 -I /usr/local/lib/workstation-security/install.py baseline --reviewed-source` 接受它（`--replace-reviewed` 取代既有的基準；先前的會保留為 `aide.db.previous`），然後記錄 [helper 契約](../../deploy/security/README.md#recovery-and-local-approval)所描述的收據。

### 移除與清理

當 `components.security` 設為 `null` 時，`apply` 會把已安裝的元件回報為需要人工動作。`sudo bin/lcm host apply --remove` 會先移除 sudoers 規則，然後是 unit、程式、設定、受管理的稽核規則、Nginx 檔案與 token，並還原它記錄過的廠商 timer 與 `/var/log/audit` 的權限。它會保留 `/var/lib/workstation-security` 中的基準、報告、收集器狀態與交易（連同 policy 的副本）、helper 日誌、套件、帳號與 `auditd` 設定。之後請在 LCM 中撤銷 token。

`sudo bin/lcm host security cleanup --check|--apply` 會移除被該元件取代的安裝程式所留下的已知殘留（`--check` 會列出它將移除的內容）。仍被 unit、logrotate 或 cron 檔案指名的目錄會被拒絕（請先執行 `apply`）。其他 `/var/lib/workstation-security-*` 與 `/var/lib/lcm-security-*` 目錄只會被回報。
