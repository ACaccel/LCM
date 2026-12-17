[English](../security.md) | 繁體中文

# 資安

本頁說明 LCM 如何把資安觀測轉成 incident 與通知：設定、incident 行為、通知層級、collector 契約與操作者控制。畫面操作請見[主控台](console.md#資安)；主機端（collector、audit watch、完整性檢查、helper）的安裝請見[主機元件](host-components.md#security-component)。

## 概觀

資安整合預設停用。啟用後，觀測管線做三件事：

- 對帳本機機器已保存的觀測。
- 接收已清理過的 collector 輸入，來源包括本機機器，以及透過 agent 回報的[遠端機器](#遠端機器上的-collector)。
- 保存 incident，並可選擇以有上限的方式投遞到[通知管道](#通知管道)。

觀測與投遞不會改變 lifecycle 或主機。主機變更只能透過明確確認的操作者控制，並使用另一個受限的 helper（[操作者控制](#操作者控制)）。

`lcm host apply` 的選用 `security` 元件負責安裝主機端：kernel audit watch、經過挑選的 AIDE 完整性檢查、為 [collector 契約](#collector-契約)提供資料的已清理 collector、Nginx 流量觀測，以及那個受限的 helper。其原始碼位於 `deploy/security/`（Python 3 標準函式庫），並內嵌在 `lcm` 中。

## 設定

在現有的 LCM 環境檔案中設定這些變數，然後重新啟動 LCM（所有變數列在[設定](operations.md#設定)）：

```sh
LCM_SECURITY_ENABLED=true
LCM_SECURITY_MACHINE_ID=<immutable id of the registered machine>
LCM_SECURITY_KONATA_URL=http://127.0.0.1:4100/notifications/security-alerts
LCM_SECURITY_TOKEN_SECRET=konata-key
# 選用的第二個管道：LCM secret 的名稱
LCM_SECURITY_WEBHOOK_URL_SECRET=security-webhook-url
LCM_SECURITY_WEBHOOK_TOKEN_SECRET=security-webhook-token
```

| 變數 | 意義 |
|---|---|
| `LCM_SECURITY_ENABLED` | `true` 會開啟 incident 接收。需要 `LCM_SECURITY_MACHINE_ID`。 |
| `LCM_SECURITY_MACHINE_ID` | 已註冊本機機器的 `id`（不是可變更的顯示名稱）。`/hooks/security` 底下的 collector 端點只接受這台機器的事件。 |
| `LCM_SECURITY_KONATA_URL` | 選用。Konata 轉發服務的路由（[Konata](#konata)）。 |
| `LCM_SECURITY_TOKEN_SECRET` | 選用。存放轉發服務 bearer 值的 LCM secret 名稱。實際的值留在現有的 secrets 目錄。 |
| `LCM_SECURITY_WEBHOOK_URL_SECRET` | 選用。存放 webhook URL 的 LCM secret 名稱（[Webhook](#webhook)）。 |
| `LCM_SECURITY_WEBHOOK_TOKEN_SECRET` | 選用。存放 webhook bearer 值的 LCM secret 名稱。需要搭配 URL secret。 |

1. 先註冊本機機器（[機器](machines.md#註冊與設定)），並記下它的 `id`。
2. 需要的話，設定[通知管道](#通知管道)。
3. 重新啟動 LCM。設定不一致時，啟動會失敗。

- `LCM_SECURITY_ENABLED=false` 會停止接收、輪詢與投遞，取消待送的投遞，並保留現有的 incident 歷史。

### 通知管道

送出資安通知是選用功能。沒有任何管道時，LCM 仍會記錄每個 incident 並顯示在主控台，只是 incident 的投遞狀態顯示為 `disabled`。LCM 不依賴任何特定的目的地。

使用 notify 節點 `system` 目標的 policy 訊息（[系統通知](operations.md#系統通知)）也經由這些管道，資安模組關閉時同樣如此。

管道是一種通知目的地。目前有兩種：[Konata](#konata) 與 [Webhook](#webhook)，可以設定其中一種或兩種都設。目的地與憑證都放在主機的環境檔與 secret，不放在主控台或文件裡，所以能登入主控台的人無法把通知改送到別處（[架構](architecture.md#重要決策)）。

**投遞。**

- 到期的通知會同時送往每一個已設定的管道。只有每個管道都接受了，才算送達。
- 任何一個管道失敗時，通知會留在佇列中，下次嘗試會再送往所有管道，排程見[投遞與上限](#投遞與上限)。因此每個管道的投遞是至少一次：已經接受過某個修訂的管道，可能再收到一次。
- 接收端依 incident id 與修訂去重：webhook 的 `Idempotency-Key` 標頭與 `eventId`，或 Konata 的訊息 key。
- 佇列狀態會列出失敗的管道種類（`Delivery failed on webhook; retry scheduled`）。URL、金鑰與遠端回應絕不會被記錄。
- [通知測試](#通知測試)走的是同一批管道。

#### Konata

Konata 是公開儲存庫 <https://github.com/ACaccel/pleiades-fleet> 中的 Discord bot。它的 `src/plugins/notification-relay` 外掛接收下列請求，並把每則訊息貼到設定好的 Discord 頻道；路由是該 bot 的 `config.json` 中 `notificationRoutes` 的項目。LCM 不需要 Konata，任何實作這份規格的本機服務都可以取代它。

**請求規格。** 每個 incident，LCM 會送出：

- `PUT <LCM_SECURITY_KONATA_URL>/<incident id>`，帶 `Authorization: Bearer <secret 的值>` 與 JSON 內容：`source`（`LCM`）、`title`、`description`、`tone`、`fields`（`{label, value}` 的清單）、`occurredAt`（RFC 3339），以及後續通知才有的 `replyTo`。relay 的規格不指名任何呼叫端：它只接收卡片的文字與顏色，因此顯示的每個字都由 LCM 提供。
- 這些文字是寫給人看的。`description`（最多 3000 個字元）先寫機器（沒有 resource 使用該 id 時為 id）與服務，再說明觀察到什麼：稽核到的變更會寫出監看的對象、紀錄筆數、變更來自登入工作階段或背景程序、以哪個使用者身分執行，以及是否由系統套件管理程式完成。欄位 `Action`（最多 500 個字元）說明該做什麼，適用時附上 `ausearch` 指令或套件管理程式的日誌。解除的通知其 description 以 `Recovered:` 開頭，結束的 incident 以 `Ended:` 開頭。
- [通知等級](#通知等級)以欄位 `Level`（`Act now`、`Check when you can`、`For your information` 或 `Resolved`）與 `tone` 的卡片顏色呈現：`urgent` 為 `danger`，`attention` 為 `warning`，`info` 為 `info`，`resolved` 為 `success`。
- [系統通知](operations.md#系統通知)使用同樣的請求，標題為 `LCM: <標題>`，`description` 為它的摘要，欄位只有 `Level`；固定的 id 就是訊息的 key。
- incident id 就是訊息的 key。之後用同一個 key 送出的 PUT 必須更新同一則訊息，而不是發新訊息，這樣重試與狀態變化才安全。
- 更新訊息不會通知任何人，因此等級高於上一次送達的通知會改用新的 key：`<incident id>.e1`，接著是 `.e2`，並把 `replyTo` 設為前一個 key。relay 會把它當成新訊息發出，在 Konata 是回覆先前那一則；之後的更新與解除都編輯最新的這一則。
- 任何 2xx 回應都算送達。轉址會被拒絕，每次嘗試十秒逾時。

**需求。**

- URL 必須是以 HTTP 連線的明確 loopback 位址（`127.0.0.1` 或 `::1`），路徑為單一的 `/notifications/<route>`，且不含憑證、query 或 fragment。因此轉發服務要和 LCM 在同一台主機上。
- 兩個變數要不都設，要不都不設。只設其中一個時，LCM 會拒絕啟動。

**設定。**

1. 在轉發服務中，為要接收訊息的私人頻道定義一個路由（Konata 是在 `notificationRoutes` 加一筆），並記下它的 API key。
2. 在 shell 把 key 存成 LCM secret（[管理 secret](operations.md#管理-secret)）。主控台無法寫入它：這些設定指名的 secret 由主機管理。
3. 把 `LCM_SECURITY_KONATA_URL` 設為路由的 URL，`LCM_SECURITY_TOKEN_SECRET` 設為 secret 的名稱，然後重新啟動 LCM。
4. 從主控台送出[通知測試](#通知測試)。

**移除。** 刪除這兩個變數並重新啟動 LCM，再刪除 secret。若還有另一個管道，它會繼續運作。移除最後一個管道時會進入不投遞模式：以原子方式取消待送的佇列，並把那些投遞標為停用；incident 歷史會保留。之後再啟用管道，不會重播那些積壓。

#### Webhook

Webhook 管道會把每個 incident 修訂以一筆 JSON 事件 POST 到你指定的 URL，例如聊天橋接、自動化工具或你自己的服務。

**請求規格。** 每個 incident 修訂，LCM 會送出：

- `POST <URL>`，帶 `Content-Type: application/json`、`Idempotency-Key: <incident id>:<revision>`，以及（設定了 token secret 時）`Authorization: Bearer <secret 的值>`。
- 一份 JSON 內容，跨版本保持穩定（只會新增欄位）：

```json
{
  "source": "lcm",
  "type": "security.incident",
  "eventId": "<incident id>:<revision>",
  "incident": {
    "id": "<incident id>",
    "revision": 2,
    "machineId": "<machine id>",
    "service": "",
    "source": "auditd",
    "fingerprint": "change:accounts",
    "state": "firing",
    "severity": "warning",
    "tier": "immediate",
    "level": "urgent",
    "title": "Sensitive files changed: accounts",
    "summary": "<sanitized collector summary>",
    "description": "<what was observed and what to check>",
    "openedAt": "2026-11-01T01:00:00Z",
    "observedAt": "2026-11-01T01:05:00Z",
    "endedAt": null,
    "occurrences": 3
  }
}
```

- `state` 是 `firing`、`resolved` 或 `ended`；只有 `ended` 的 `endedAt` 才有時間。時間為 UTC 的 RFC 3339，機器層級的 incident 其 `service` 為空字串。
- `level` 是[通知等級](#通知等級)。`description` 是 Konata 訊息的白話文字合成的一段字串，先寫觀察到什麼、再寫該做什麼，不含機器與服務。它只由摘要推導而來，系統通知沒有這個欄位。
- [通知測試](#通知測試)會在最上層加上 `"test": true`，且摘要以 `[TEST]` 開頭。其他情況沒有這個欄位。
- 任何 2xx 回應都算送達。轉址會被拒絕，所以 token 不會被送到別的位址，每次嘗試十秒逾時。
- 重試會以相同的 `Idempotency-Key` 與 `eventId` 重送同一個修訂。每個修訂只能處理一次的接收端，應丟棄重複的事件；同一個 incident 的較新修訂，`incident.id` 相同而 `revision` 較大。

**需求。**

- `LCM_SECURITY_WEBHOOK_URL_SECRET` 指定一個 LCM secret，其值就是 URL，因為這類 URL 通常內含 token。值必須是絕對的 `https` URL；只有 loopback 位址（`127.0.0.1`、`::1` 或 `localhost`）可用純 `http`。
- `LCM_SECURITY_WEBHOOK_TOKEN_SECRET` 為選用，指定其值要當作 bearer token 送出的 secret。它需要搭配 URL secret。
- LCM 在啟動時讀取並檢查這些 secret，缺少或 URL 不可接受時會拒絕啟動。每次送出前還會再讀一次 URL，所以更換 secret 的值就能輪替目的地，不必重新啟動。
- incident 摘要會經由這個管道離開主機。它們是已過濾的 collector 文字，不是原始日誌。
- [系統通知](operations.md#系統通知)也經由同一個管道，`"type": "system.notice"`；`incident.source` 為 `lcm`，`incident.fingerprint` 為 `system:policy`。

**設定。**

1. 建立接收端，記下它的 URL，以及（若它會檢查）bearer token。
2. 在 shell 把 URL 與 token（如果有）存成 LCM secret（[管理 secret](operations.md#管理-secret)）。主控台無法寫入它們。
3. 把 `LCM_SECURITY_WEBHOOK_URL_SECRET`（與 `LCM_SECURITY_WEBHOOK_TOKEN_SECRET`）設為 secret 的名稱，然後重新啟動 LCM。
4. 從主控台送出[通知測試](#通知測試)。

**移除。** 刪除這些變數並重新啟動 LCM，再刪除 secret。其餘比照 [Konata](#konata)：另一個管道會繼續運作，移除最後一個管道會取消佇列，且不會重播。

## Incident

每分鐘執行一次的對帳器，會讀取目前已保存的機器快照。通知投遞在另一個 worker 中執行，所以管道逾時不會拖慢觀測。

- 機器資源告警沿用機器文件的連續樣本與恢復 hysteresis。
- CPU 或記憶體壓力絕不會自動導致封鎖。
- 連續兩次每分鐘輪詢時，機器觀測缺少、未知或已過期，會產生另一個監控缺口 incident。
- 服務的健康不是資安事件。服務的健康變化與缺少檢查由健康監控回報，顯示在資源頁與紀錄動態中，不會開啟或通知資安事件。
- 不會轉送監控器原始的失敗訊息。
- 進度檢查點與 incident 條件在重新啟動後仍然保留。對帳器依據目前的狀態運作，不重播歷史，也不依賴會遺失訊息的事件匯流排。
- 機器與它的服務各自保有獨立的身分。incident 時間戳記與不可變的機器 id，讓你可以拿 incident 和它們的監控歷史比對。

### 條件與 episode

一個條件是 `(machineId, service, source, fingerprint)`。第一次即時觸發會開啟一個擁有不可變 id 的 incident。重複的事件會更新該 episode；恢復會更新同一則通知訊息。恢復之後再次觸發，會開啟新的 episode 與新的訊息。

待送的更新即使在接收與投遞嘗試競爭時，也會保留最新的修訂。

### Incident 狀態

| 狀態 | 意義 |
|---|---|
| `firing` | 條件正在作用中。 |
| `resolved` | 偵測器回報已恢復。 |
| `ended` | 一次性條件靜默了一天（見[通知層級](#通知層級)）。與 `resolved` 分開顯示。 |
| `retired` | 服務註冊已被移除。不代表已恢復。 |

### 已移除的服務

服務資源被解除納管時，對帳會替所設定的機器退役它現有的 episode、取消待送的投遞，並釋放作用中條件的容量。已退役 episode 的歷史顯示 `retired`，並不表示該服務已恢復。

外部接收仍然無法引用未知的服務。退役時已在傳送中的 HTTP 請求可能會完成，但它遲來的結果無法復原已取消的佇列，也無法覆寫退役狀態。

## 通知層級

每個 incident 都會被記錄並列出。它的層級在開啟時就固定，決定它在預設的 `important` 預設組合下是否通知。

| 層級 | 何時通知 | 條件 |
|---|---|---|
| `immediate` | 開啟時。 | LCM 的 deploy helper 與寫入紀錄都無法說明的稽核變更，以及 deploy helper 在 deploy、systemd、nginx 與 code 檔案以外所做的變更。無法解釋的 AIDE 變更，以及 AIDE 錯誤。稽核紀錄遺失、稽核停用或規則缺少。collector 佇列遺失。 |
| `sustained` | 寬限期（預設 15 分鐘）過後仍在觸發時。 | collector 積壓、逾時或缺少的回報、無法讀取的輸入。機器資源壓力與觀測缺口。Nginx 伺服器錯誤。此伺服器尚不認識的 collector 條件。 |
| `record` | 從不。 | deploy helper 自己對 deploy、systemd、nginx 與 code 檔案的變更（`change:<category>:lcm`）。LCM 的 root 程式留有寫入紀錄的變更（`change:<category>:recorded`）。探測。短暫的收集缺口（截斷、輪替、容量、解析、過大、不完整、流量指標）。Nginx dry-run 觀測。乾淨的 AIDE 檢查，以及差異全部[可解釋](host-components.md#aide-baseline)的檢查（`accepted`，或基準維持手動時的 `explained`）。 |

- 在 `important` 下，進行中的 incident 只有在已通知 episode 恢復、嚴重度上升，或[通知等級](#通知等級)上升時才會再次通知。在寬限期內就恢復的 sustained 條件，不會送出任何通知。
- `all` 預設組合會為每個達到最低嚴重度的 incident 通知。更新會合併為每個冷卻期一次（預設 15 分鐘）；恢復與嚴重度上升不受冷卻期限制。
- 一個稽核變更 incident 只涵蓋一波變更。同一批檔案安靜 30 分鐘之後，或進行中的 incident 已被確認之後，再出現的變更會開啟新的 incident，並依自己的層級通知。安靜時間是設定 `changeBurstSeconds`（300 到 86400 秒），在控制台的通知設定裡變更。已靜音的 incident 不會被拆開。
- 稽核變更與 collector 的一次性缺口從不回報恢復。它們的 incident 在一天沒有新回報後結束：狀態變成 `ended`，之後再有回報會開啟新的 incident。缺口發生後，collector 自己的狀態會把它列為問題，直到連續 10 分鐘沒有再發生為止。
- 未確認的 `immediate` incident 在結束後，仍留在首頁的需要處理清單，直到有人確認（[主控台](console.md#首頁)）。
- 主控台依條件把 incident 分組（`GET /api/v1/security/incident-groups`，可用 `machineId` 限定一台機器、用 `service` 限定一個服務），所以一週內在同一台機器上恢復了 40 次的積壓只顯示為一列，附上次數。
- incident 的標題與細節是由主控台翻譯的訊息代號。collector 的英文摘要仍然可用。

## 通知等級

每則通知都帶有一個等級，說明它要讀者做什麼。層級決定 incident 是否通知；等級說明已送出的通知有多緊急。等級由偵測端回報的內容決定，無法設定；回報的嚴重度為 `critical` 時一律是 `urgent`。

| 等級 | 意思 | 條件 |
|---|---|---|
| `urgent` | 立即處理。 | 帳號、ssh、sudo 規則、排程工作、登入規則或函式庫載入設定的變更，且套件管理程式完全沒有參與，也沒有寫入紀錄。稽核被停用或規則遺失、稽核紀錄遺失。AIDE 檢查失敗。 |
| `attention` | 有空時確認。 | 套件管理程式只完成一部分的變更，或在登入工作階段中完成的變更。不屬於 LCM 的 deploy、systemd、nginx、code、套件來源、登入腳本與防火牆變更。AIDE 發現無法解釋的變更或缺少 baseline。稽核積壓、collector 佇列遺失、持續的 collector 狀況。機器壓力與觀測中斷、Nginx 伺服器錯誤。 |
| `info` | 不需動作。 | 套件管理程式在沒有登入工作階段下獨自完成的變更。LCM 自己的變更、probe、短暫的收集缺口、Nginx 限流觀察、AIDE 檢查無變更或差異全部可解釋、通知測試。 |
| `resolved` | 狀況已結束。 | 所有解除與結束的 incident。 |

這個伺服器沒有對應文字的狀況，以及[系統通知](operations.md#系統通知)，依嚴重度決定等級：`critical` 為 `urgent`，`warning` 為 `attention`，`info` 為 `info`。

## 稽核變更的來源

collector 會讀取 kernel 為每個稽核變更記錄的執行檔路徑。只有三個條件全部成立時，變更才算是 LCM 自己的（`origin=lcm`）：

1. 執行檔剛好是 `/usr/local/libexec/lcm-deploy-helper`，也就是 `lcm host apply` 安裝的固定 deploy helper。
2. 行程以 root 執行（uid 與 euid 皆為 0）。
3. 它的 login UID 未設定，就像由 LCM 的 systemd unit 啟動的程式一樣。

執行檔剛好是 `/usr/bin/dpkg` 且行程以 root 執行時，不論由誰啟動，變更算是套件管理程式的（`origin=package`）。套件管理程式的變更與其他變更共用同一份摘要：該分鐘的變更全部由套件管理程式完成時，摘要寫 `origin=package`；否則寫 `origin=other`，並以 `packageManager=<筆數>` 標出它的部分。套件執行的 script 不算套件管理程式。

其他一律是 `origin=other`，包括執行檔路徑缺少、不是 kernel 的編碼，或已被替換的執行檔（`... (deleted)`）。

執行檔無法歸因的變更，在 LCM 的 root 程式留有[寫入紀錄](host-components.md#aide-baseline)時算作有紀錄（`origin=recorded`）。該分類在那一分鐘內的每一筆變更都必須符合以下全部條件：

1. 變更成功，且由 root 所做。
2. 它提到的每個路徑都是有紀錄的路徑、其上層目錄，或記錄程式在旁邊寫入時使用的暫存名稱。
3. 該路徑的紀錄與變更的時間相差不超過兩分鐘。

對已開啟檔案的變更不帶路徑名稱，只有和同一分鐘內有名稱的變更一起時才算有紀錄。

deploy helper 的變更使用 fingerprint `change:<category>:lcm`，有紀錄的變更使用 `change:<category>:recorded`，其他變更維持 `change:<category>`。每份摘要都會寫明來源。

- `origin=package` 不會降低層級，因為 root 也能執行套件管理程式。它只讓通知能說明變更來自套件的安裝或更新。
- `origin=lcm` 只會降低 `deploy`、`systemd`、`nginx` 與 `code` 類別的層級：deploy helper 不該碰其他類別。
- `origin=recorded` 會降低每個類別的層級。紀錄只有 root 能寫，而且只存在於主機指令、self-deploy 安裝程式與資安元件的安裝程式和 helper 所安裝的路徑。
- 稽核層只比對路徑與時間。內容是否與紀錄相符，由每日的 AIDE 檢查判斷；AIDE 是獨立的一層，不會替稽核變更結案。
- 建立後又移除的檔案不會留下紀錄，所以即使下一次 AIDE 檢查找不到差異，它仍會通知。
- 光看執行檔，無法判斷是誰在驅動一個通用工具。由 shell、`cp` 或 `mv`、systemd 與 `python3` 做的變更維持 `other`，除非有寫入紀錄。LCM 的 root 程式啟用或停用自己的 unit 時，會為 systemd 建立或移除的連結留下紀錄。
- 操作者用 `sudo` 執行的指令會保留操作者的 login UID。除非該指令是 LCM 的主機指令並留下寫入紀錄，否則維持 `other`。

每個 incident 都會標明回報它的監控層。通知卡片有 `Detected by`，變更類的事件還有 `Explained by`：deploy helper 的程序、寫入紀錄、套件管理程式，或沒有。控制台在 incident 清單的每一列標上來源標籤，事件檢視則顯示這兩項資訊。
- 路徑是在行程自己的 mount namespace 中解析的。另一個 namespace（例如容器）中的 root 若能寫入被監看的主機路徑，就可能呈現相同的路徑，所以歸因只能防範沒有 root 的攻擊者。
- AIDE 仍會檢查 helper 執行檔與所有被監看的路徑，完整的紀錄也仍留在本機稽核日誌。

## Collector 契約

`POST /api/v1/hooks/security` 接受 session，以及 admin 或 `ingest` token。`ingest` token 無法讀取 incident 或任何其他管理員資源（[API](api.md#入站端點)）。內容上限為 16 KiB，未知的屬性會被拒絕。

```json
{
  "eventId": "nginx-2026-12-01T10:00Z-auth",
  "machineId": "<immutable machine id>",
  "service": "web",
  "source": "nginx",
  "fingerprint": "auth-abuse",
  "status": "firing",
  "severity": "warning",
  "summary": "Repeated failed logins on the auth route",
  "observedAt": "2026-12-01T10:00:00Z",
  "historical": false
}
```

| 欄位 | 規則 |
|---|---|
| `eventId`、`fingerprint` | 1 到 100 個字元，取自 `[A-Za-z0-9._:-]`，並以字母或數字開頭。 |
| `machineId` | 納管中、不可變的機器 id。由伺服器驗證。 |
| `service` | 選填。已註冊的服務名稱；未知的服務會被拒絕。 |
| `source` | `nginx`、`auditd`、`aide` 或 `collector`。`machine` 與 `service` 保留給原生觀測，送入的事件使用它們會被拒絕。 |
| `status` | `firing` 或 `resolved`。 |
| `severity` | `info`、`warning` 或 `critical`。 |
| `summary` | 1 到 500 個可列印字元。 |
| `observedAt` | 允許未來五分鐘的時間偏差，以及三十天的歷史。 |
| `historical` | `true` 表示回補的事件。 |

請勿送出原始日誌、query string、內容、cookie、token 或指令輸出。

- 事件 id 以機器為範圍唯一，兩台機器可以使用相同的 id。完全相同的重試會回傳原本的收據；已存在的 id 若內容改變，則回傳 409。冪等性受事件保留期限與容量限制。
- 超過十分鐘的事件、明確標為歷史的事件，以及比該條件最新觀測更舊的事件，會被儲存，但不會修改即時的 incident。
- 被接受的事件回傳 202，內容有 `accepted`、`duplicate`、`incidentId`（歷史事件，或沒有作用中 incident 的恢復時為空）與 `historical`。

## 流量觀測

`POST /api/v1/hooks/security/traffic` 接受相同的憑證與相同的 16 KiB 上限，但使用另一套量測模型。一般的流量量測絕不會開啟或恢復 incident。

```json
{
  "machineId": "<immutable machine id>",
  "service": "web",
  "windowStart": "2026-12-01T10:00:00Z",
  "windowEnd": "2026-12-01T10:01:00Z",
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

- 分類為 `auth`、`api`、`upload`、`socket`、`static` 與 `other`。
- 一個視窗的長度為正數且最多一小時，並遵守相同的範圍（未來五分鐘的偏差、三十天的歷史）。
- 計數器是不超過 10^12 的非負整數。計時是有限的毫秒值。`status429` 加 `status5xx`，以及 `dryRunHits`，都不能超過 `requests`。最大時間不能超過總和，空的視窗計時為零。
- collector 會先結算視窗再送出。機器、服務與分類都相同的視窗，重試是冪等的；內容改變則回傳 409。
- 流量歷史有自己的上限：100,000 列與三十天，足以容納六個分類、每分鐘解析度、超過七天的資料。
- 平均值儲存為總和除以次數，絕不要對先前的平均值再取平均。
- `requestTimeSumMs` 與 `requestTimeMaxMs` 量的是服務回應所花的時間：Nginx 的 `$upstream_header_time`（重試多個 upstream 時加總），Nginx 自己回應的請求則用 `$request_time`。WebSocket 或事件串流只計算建立連線的握手，不計算連線持續的時間。
- `requestBytes` 是 Nginx 的 `request_length`，包含協定與標頭的額外開銷。`responseBytes` 是 `bytes_sent`，不只是回應內容。

### 流量查詢

`GET /api/v1/security/traffic/series` 把觀測分組為 60、300、900 或 3600 秒的區間，可用的篩選是機器、服務（`__unassigned__` 選取沒有服務的）、分類與時間；`GET /api/v1/security/traffic/services` 則在最長七天的範圍內依服務加總。

- 序列需要完整且被包含的觀測，最多涵蓋七天與 1000 個 UTC 區間。
- 計數器屬於其觀測開始的那個區間。延遲平均使用總和除以請求數；最大值使用來源的最大值。
- 每秒觀測請求數使用實際觀測區間的聯集，並以 `observedSeconds` 提供。跨越區間邊界的觀測不會按比例分割。
- 缺少的區間不會出現；量測到的零值視窗與它們是分開的。
- HTTP 位元組不等於網路卡頻寬。不會推論百分位數或來源 IP 排名。

## 遠端機器上的 collector

以 `--security` 加入的[遠端機器](machines.md#遠端機器)會執行同一套資安元件。它的 collector 用 relay token 送到 agent 的 relay，agent 再用這台機器的憑證把每一筆轉送到 `POST /api/v1/agent/security/events` 或 `/api/v1/agent/security/traffic`（[API](api.md#遠端機器-agent)）。

- relay 是 Unix socket `/run/lcm-agent/relay.sock`。systemd 開機時就建立它（`lcm-agent.socket`），放在 root 擁有的目錄，擁有者是 root 與 collector 的群組，權限 0660，再交給 agent。其他帳號無法連線，也無法搶先建立。
- collector 送出 token 前，會確認 socket 屬於 root，而且監聽中的 socket 是 root 建立的（核心提供的 peer credentials）。其他帳號的 socket 拿不到任何東西，項目留在佇列。
- relay 無法啟動時（systemd 沒有交出 socket、沒有 token），agent 仍會繼續觀測與回報。在那台機器上執行 `lcm agent status` 會顯示 `"relay": "unavailable"` 與原因，collector 保留項目直到 relay 恢復。

- 機器一律取自憑證。內容指定其他機器的請求會以 403 拒絕並記入稽核。
- 一個憑證可以一次送出 120 筆，之後每秒兩筆。超過時路由回應 429 並附 `Retry-After`；relay 把它轉成 503，所以 collector 會把項目留在持久佇列，並以自己的退避時間重試。
- 接收的稽核刻意從簡：已儲存項目的重送不記稽核；同一台機器的其他項目，每個動作與結果每十分鐘最多寫一筆，並在 `suppressed` 記下它代表的筆數。個別項目以已儲存的 envelope 與流量資料列為準。
- relay 會把 LCM 的永久拒絕（400、409、413、422）原樣傳回，collector 便丟棄這些項目。其他失敗一律變成 503，collector 會把項目留在自己的持久佇列。
- LCM 必須設定 `LCM_SECURITY_ENABLED=true` 才會接收。關閉時 agent 路由回應 503，collector 保留佇列。
- 流量觀測需要那台機器上有載入元件 hook 的 nginx 站台。
- 由原生機器觀測產生的 incident 只針對本機機器。
- 元件的 helper 會安裝，但沒有 sudo 規則，所以[操作者控制](#操作者控制)無法作用在遠端機器上。

## 投遞與上限

投遞是 SQLite 中的持久 outbox。

- 最多 1,000 個 incident 處於待送。到期的一批每分鐘最多送出 20 則訊息。
- 失敗的嘗試會在 1、2、4、8、16、32，然後 64 分鐘後重試。待送的投遞在七天後過期。
- 每次送出在重試與重新啟動之間，都以已保存的 incident id（與修訂）作為 key。送出成功後若當機，重試時會再送一次，接收端可以靠這個 key 丟棄或合併（[通知管道](#通知管道)）。
- 任何一個管道失敗時，通知會再送往所有管道；每個管道的重試排程相同。
- 佇列溢位與過期會被計數並記錄在 incident 上。它們絕不會被當作成功的通知。
- collector 需要自己有上限的重試佇列，以應付 LCM 停擺，並且應該顯示被拒絕的接收。

### 儲存上限

- 事件儲存最多保留 10,000 個 envelope 與三十天的歷史。incident 與條件 key 上限為 2,000。
- 已結束且沒有待送投遞的 incident 會優先騰出空間。容量全是作用中的項目時，新的條件會以 503 拒絕，而不是默默刪除進行中的 episode。
- 遠端機器在每個儲存（條件與 incident、事件 envelope、流量資料列、待送通知）中最多佔五分之一，所有遠端機器合計最多佔四分之三；最後四分之一保留給本機機器，本機機器只受整個儲存的上限限制。超過份額的遠端機器，新的條件會以 503 拒絕；它較新的事件與流量資料列只會取代它自己最舊的，不會取代其他機器的。
- 已解決的歷史在三十天後過期。
- 已結束的通知測試 episode（即使資安已停用）與已結束的主機操作，會依 `LCM_OPERATION_RETENTION` 清除（[設定](operations.md#設定)）。

### 檢視端點

全部都需要管理員（[API](api.md#參考) 與 `internal/api/openapi.yaml` 定義 schema）。

| 端點 | 回傳 |
|---|---|
| `GET /api/v1/security/status` | 投遞設定、待送與失敗的數量、累計的溢位與過期、最近的處理錯誤，以及最近一次輪詢的時間。 |
| `GET /api/v1/security/incidents?limit=50&cursor=...` | 穩定、最新的在前的分頁，含來源身分、嚴重度、觸發中或已恢復的狀態，以及投遞失敗的細節。 |
| `GET /api/v1/security/traffic/series`、`GET /api/v1/security/traffic/services` | 每個區間或每個服務的有型別分類計數器與延遲。 |

營運狀態的變更都會稽核，且不含 secret 值或原始摘要。

## 操作者控制

每個資安的讀取或管理路由都需要管理員 session 或 token。ingest token 只能送出資料。瀏覽器的變更沿用既有的同源保護。

### Incident 處理

處理狀態與偵測分開儲存：確認、備註與靜音會保留操作者、理由、版本，以及有上限的歷史（每個 incident 100 筆）。偵測與篩選絕不會因處理而改變。

- `PUT /api/v1/security/incidents/{id}/handling` 接受畫面上顯示的強 `If-Match` 版本（起始為 `"0"`）。版本過舊會回傳 409。
- 動作為 `acknowledge`、`note`、`silence` 與 `unsilence`，每個都需要 1 到 500 個可列印字元的理由。
- 靜音最長 24 小時。它保留接收與歷史，並把最新的待送通知延後到靜音結束。
- 確認從不代表已恢復。

### 通知設定

`PUT /api/v1/security/settings` 以相同的 `If-Match` 規則與理由儲存偏好設定。最近 100 個有效版本會連同理由一併保留。

| 設定 | 值 |
|---|---|
| 啟用 | 開或關。 |
| 預設組合 | `important`（預設）或 `all`。 |
| 寬限期 | 60 到 86400 秒，用於 sustained 條件。預設 900。 |
| 冷卻期 | 60 到 86400 秒。適用於 `all`。 |
| 最低嚴重度 | `info`、`warning` 或 `critical`。適用於 `all`。 |

- 更新時省略預設組合或寬限期，會保留已儲存的值。
- 不可變的 root 啟用設定與管道設定，優先於已保存的偏好設定。
- 停用投遞會取消佇列；啟用時不會重播已取消的歷史。
- 讓 LCM 通知變少的變更，會直接向管道宣告一次，不經過佇列：關閉通知、從 `all` 改成 `important`，或在同一個預設組合內提高最低嚴重度、拉長冷卻期或寬限期，或拉長稽核變更兩波之間的安靜時間。這則訊息是來源為 `lcm`、fingerprint 為 `notification-settings` 的事件，寫明操作者與理由；它不會存成 incident。收通知的人因此會知道通知被關掉了。稽核項目 `security.settings.notice` 記錄是否每個管道都收下；送出失敗不會重試，也不會還原這次變更。
- 對已經投遞過的 incident，恢復更新仍然符合資格，即使低於最低的觸發嚴重度。
- collector 提供的 fingerprint 無法繞過嚴重度篩選。
- 目的地與憑證無法透過主控台編輯或讀取。

### 通知測試

`POST /api/v1/security/test-notification` 針對每個穩定的請求 id，建立一個有標示、由伺服器信任的測試 episode。它只在觸發的投遞成功後才排入恢復，所以要等兩個修訂都送達每個已設定的管道（在 Konata 上是同一則訊息），才算接受這次測試。`GET /api/v1/security/tests/{id}` 查詢先前的請求。

- 測試每五分鐘最多一次，且不會擠掉已滿的佇列。
- 終結性的失敗會釋放作用中的容量。

### 主機變更

主機變更經由 `internal/securityhost`，送到固定、不帶參數、由 root 擁有的 JSON helper。每一項都需要綁定摘要的預覽、理由、明確確認，以及穩定的 operation id。

| 動作 | 效果 |
|---|---|
| `aide.check` | 啟動一次 AIDE 比對。 |
| `aide.schedule` | 變更每日檢查時間。 |
| `nginx.configure` | 變更已核准路由分類的觀察模式門檻。 |
| `audit.profile`、`aide.profile` | 選擇本機已核准的選用範本。 |
| `baseline.request` | 記錄一筆更新基準的要求。它不會接受任何東西。 |

1. `POST /api/v1/security/host/preview` 回傳變更與一個會過期的預覽雜湊。
2. `POST /api/v1/security/host/apply` 確認這些變更。如果生效版本已變更或預覽已過期，請重新預覽。
3. 回應遺失之後，用 `GET /api/v1/security/host/operations/{id}` 查詢原本的 operation。結果不確定時，絕不盲目重送。

- 沒有 `LCM_SECURITY_MACHINE_ID` 時，`GET /api/v1/security/host` 回應 200，並帶 `configured: false`，所有能力皆停用。
- helper 缺少或不相容時，維持唯讀，量測值為未知。
- 必要的稽核涵蓋範圍無法停用。選用範本需要本機 root 核准，helper 沒有啟用它們的操作。
- 基準更新要求與 AIDE 範本選擇，需要本機 sudo 審閱。網頁應用程式無法取代或接受完整性基準；只有主機自己的檢查可以，而且只針對它能[解釋](host-components.md#aide-baseline)的差異。
- 完整的原始報告留在本機。主控台收到的是有上限的狀態、已設定的目標與數量。
- helper 受保護日誌中的 `actor` 是由呼叫者宣告的，沒有經過驗證。任何能以 `lcm` 帳號執行 helper 的 sudo 進入點的東西，包括資源文件中的指令，都能指定任何 actor。請只當作參考。
- LCM 的稽核日誌（`security.host.preview`、`security.host.apply.start`、`security.host.apply`）才是誰要求主機變更的權威紀錄。
- helper 契約（`deploy/security/README.md`）負責特權路徑、上限、受保護的收據與復原程序（[架構](architecture.md#套件契約)）。

## 限制

- 位於同一台工作站上的管道目的地（例如 Konata relay 與它的資料庫），和 LCM 共用同一個失效範圍。主機或網路中斷時，什麼都送不出去。
- Discord 摘要不是完整的主機外鑑識日誌，編輯訊息也不保證會有新的手機推播。
- 即時就緒需要成功輪詢的時間戳記，不能只靠機器 API 回應健康。
