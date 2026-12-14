[English](../routers.md) | 繁體中文

# 路由器

路由器資源透過本機 web API 觀測使用原廠韌體的小米路由器，並依管理員的直接請求將它重新開機。本頁涵蓋連線設定、文件、LCM 觀測的內容，以及如何驗證重新開機。共用模型（階段、健康、operation、影響）見 [resources.md](resources.md)；連線檔案的格式見 [resources.md](resources.md#連線)。

## 概觀

`type: router`、`adapter: xiaomi`。路由器一定要指定一個連線（`spec.connection`）：它的位址與憑證是主機設定，絕不屬於文件的一部分。

- LCM 讀取路由器的狀態，並以與本機機器相同的形式回報原生健康、事件與歷史（[machines.md](machines.md#事件缺口與歷史)）。
- 唯一的寫入是受控的重新開機。不支援設定變更、Wi-Fi 或用戶端管理，以及開機。
- 重新開機路由器可能切斷操作者或 LCM 自己的網路路徑。請在依賴該路由器的資源上，以指向它的 `controlPath` 關聯宣告這件事（[resources.md](resources.md#關聯與影響)）。

## 連線設定

在路由器文件能儲存之前，主機需要有 secret 與連線。

1. 將路由器的 web 密碼存成 secret 檔案，由 `lcm` 擁有、模式 0600，放在 `LCM_SECRETS_DIR`（預設 `<data dir>/secrets`）。主控台在「設定 > API 與整合 > Secret」寫入的是同一個檔案（[operations.md](operations.md#管理-secret)）；在 shell 中：

   ```sh
   sudo -u lcm sh -c 'umask 077; cat > /var/lib/lcm/secrets/home-router-password'
   ```

   輸入密碼，按 Enter，再按 Ctrl-D。結尾的換行會被移除。
2. 撰寫連線檔案，例如 `/etc/lcm/connections.yaml`，模式為 `root:lcm 0640`，由 root 擁有並放在 root 擁有的目錄中，並把路由器列入 `allowResources`、把 `reboot` 列入 `allowActions`。格式與檔案規則見 [resources.md](resources.md#連線)。
3. 在 `/etc/lcm/lcm.env` 設定 `LCM_CONNECTIONS_FILE=/etc/lcm/connections.yaml`，然後重新啟動 LCM。
4. 套用路由器文件（[文件](#文件)）。

主控台在路由器的「設定」分頁顯示它使用的連線，以及連線允許的動作與資源（[主控台](console.md#設定分頁)）。

錯誤的連線檔案或無法解析的 secret 會讓啟動中止，因此 LCM 沒有恢復時請檢查 `journalctl -u lcm`。兩個指令可以找出常見原因：

- `namei -l /etc/lcm/connections.yaml` 顯示檔案以及它上層每個目錄的擁有者與模式。
- `sudo find /var/lib/lcm/secrets -mindepth 1 \( ! -type f -o -perm /077 \) -ls` 列出不是模式 0600 一般檔案的 secret 檔案。

另見 [operations.md](operations.md#疑難排解)。

## 文件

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

| 欄位 | 型別 | 預設 | 說明 |
|---|---|---|---|
| `spec.connection` | string | 必填 | 類型為 `xiaomi` 且在 `allowResources` 列出此資源的連線名稱。 |
| `config.interval` | duration | `60s` | 兩次觀測的間隔，從 `15s` 到 `1h`。下限比機器高，因為路由器回應慢，而且管理介面會限制請求頻率。 |
| `config.staleAfter` | duration | 3 x `interval` | 最新一次觀測超過這個時間就不再視為新鮮。至少 2 x `interval`，最多 `24h`。 |
| `config.thresholds.cpuPercent` | number | `90` | 健康狀態可能轉為 `degraded` 的 CPU 百分比；大於 0 且不超過 100。 |
| `config.thresholds.memoryPercent` | number | `90` | 記憶體的同一項設定。 |
| `config.thresholds.consecutive` | integer | `3` | 門檻生效前需要連續幾次新鮮的取樣；1 到 120。 |
| `config.thresholds.hysteresis` | number | `5` | 數值必須低於門檻多少個百分點才算恢復；大於 0 且小於兩個門檻。 |

檢查與關聯的運作方式與每個資源相同（[resources.md](resources.md#文件)）。

## 觀測

每個 managed 路由器各有一個以 `interval` 運作的迴圈；在重新開機等待證據時，至少每 30 秒一次。同時最多執行四個路由器請求，因此當機的路由器不會拖慢其他路由器。`lcm resource observe <name>`（或 `POST .../observe`）會立刻取一次樣。

每次嘗試都會連同 `outcome` 儲存：

| Outcome | 說明 |
|---|---|
| `ok` | 路由器回應了狀態。 |
| `unreachable` | 沒有 HTTP 回應：被拒絕、被丟棄或逾時。 |
| `auth-failed` | 憑證被拒絕。 |
| `unavailable` | 有回應，但沒有可用的狀態。 |
| `not-configured` | 這台主機上沒有可用的連線或 secret。 |

被拒絕的登入在同一次呼叫中絕不重試，所以密碼錯誤時每次取樣只消耗一次嘗試。驗證失敗後，下一次嘗試會重新從 secret 讀取密碼，因此更換過的 secret 不需重新啟動即可生效。

### 量測

CPU 百分比與核心數、記憶體百分比、uptime、溫度、用戶端數量、WAN 連線、狀態、uptime 與類型、流量速率與總量、型號與韌體，每項都附帶各來源的涵蓋範圍。WAN 位址、DNS 伺服器、MAC 位址與序號絕不會被讀取。

### 狀態與健康

- 最新一次嘗試新鮮且為 `ok` 時，`state` 為 `online`；新鮮且為 `unreachable` 時為 `offline`；其他情況為 `unknown`。
- 新鮮的 `unreachable` 嘗試使原生健康為 `down`。
- CPU 或記憶體連續 `consecutive` 次新鮮取樣達到或超過門檻時，健康狀態為 `degraded`，直到數值降到門檻減去 `hysteresis`。
- 缺少 CPU 或記憶體的值、任何其他失敗的 outcome 以及過期的資料都是 `unknown`。

原生健康會與資源的檢查合併，方式見 [resources.md](resources.md#狀態與健康)。

### 事件與歷史

- 事件（`lcm resource events`、SSE `observation`）：`router.reachability.changed`、`router.boot.changed`、`router.health.changed`、`router.threshold.firing` 與 `router.threshold.recovered`、`router.collector.changed`。
- 歷史：`lcm resource history` 或 `GET .../history[?resolution=minute&from=&to=&step=]`。項目的量測放在 `data` 之下；形式、範圍與排序見 [machines.md](machines.md#事件缺口與歷史)。
- 快照、分鐘資料點與事件與機器共用同一組保留設定與資料列上限（[machines.md](machines.md#保留)）。

## 重新開機

```sh
lcm resource reboot home-router --reason 'Clear stuck WAN' --confirm home-router
lcm resource operation home-router <operation-id>
```

CLI 會印出影響、版本與產生的冪等 key，並在送出前詢問。當 stdin 不是終端機時要加 `--yes`；路由器有 dependents 時還要加 `--acknowledge-impact`（[resources.md](resources.md#關聯與影響)）。

重新開機是 durable operation（[resources.md](resources.md#operation)）。只有在下列條件全部成立時才允許；`lcm resource capabilities <name>` 會顯示它們：

- 路由器是 managed，它的連線已設定、與 adapter 相符、允許這個資源，並在 `allowActions` 列出 `reboot`。
- 最新一次觀測新鮮且為 `ok`，並有回報 uptime。
- 該路由器沒有其他未結束的 operation，且本機機器沒有在維護中。
- 請求是管理員的直接請求，帶有 reason、在 `confirm` 填入路由器的完整名稱、目前版本、冪等 key，而且當路由器有 dependents 或 control dependents 時還要帶 `acknowledgeImpact`。

請求會被儲存、只送出一次，且絕不重送，重新啟動後也一樣。提交後，路由器的迴圈會立刻觀測。結果為下列其中之一：

| Outcome | 時機 |
|---|---|
| `succeeded` | 提交後 10 分鐘內有一次新鮮的 `ok` 觀測，顯示開機時間在提交之後（觀測時間減去 uptime，容許 1 分鐘誤差），且在請求前所見的開機時間之後。 |
| `failed` | 路由器拒絕了請求，或請求從未送達：驗證被拒絕，或 LCM 無法記錄請求，或在送出前被停止。 |
| `indeterminate` | 請求已被接受或其回應遺失，且 10 分鐘內沒有任何證據；或 LCM 在送出後、記錄結果前停止。 |

以相同冪等 key 重試會回傳已儲存的 operation；若它的提交已被放棄，會先將其結束。

檢查路由器後，若要結束 `indeterminate` 的 operation，請執行 `lcm resource resolve <name> <id>`。它需要 reason 與目前版本，且只能在 10 分鐘期限之後執行。它絕不會把 operation 改成成功，並會在稽核中記為未驗證。

有未結束 operation 的路由器無法 retire 或 unmanage。

## Endpoint 與限制

用戶端只呼叫這些 endpoint：`xqsystem/init_info`、`xqsystem/login`、`misystem/status`、`xqnetwork/wan_info`、`xqsystem/reboot` 與 `web/logout`。它支援路由器宣告的 SHA-1 與 SHA-256 登入模式。

- 會回傳 WAN 或 Wi-Fi 密碼的 endpoint（例如 `pppoe_status`、`misystem/newstatus`、`wifi_detail_all`）絕不會被呼叫。不會跟隨重新導向。
- 共用同一個連線的路由器共用同一個 session 與登入流程。
- 路由器只接受比同一個裝置 ID 上一次更新的登入 nonce，因此每個裝置 ID 每秒最多成功登入一次。
- 對同一台路由器的每個連線，請給它各自的 `deviceId`，使用本機管理的 MAC，例如 `02:...`。預設為 `02:4c:43:4d:00:01`。
- 不支援：設定變更、Wi-Fi 或用戶端管理、開機。
