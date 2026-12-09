[English](../machines.md) | 繁體中文

# 本機機器

機器是 `type: machine`、`adapter: local` 的[資源](resources.md)：也就是執行 LCM 的那台 Linux 主機。它額外提供作業系統觀測、有界的歷史紀錄、維護，以及受限的電源請求。身分、階段、封存、檢查、關係與影響範圍確認，是所有型別共用的，說明在 [resources.md](resources.md)；本頁只談機器特有的部分。只允許一台作用中的本機機器；已退役的仍然占用那個名額。

基本監控使用 Linux 的 `/proc`、`/sys` 與檔案系統呼叫，並以有界的 `systemctl` 查詢取得所選 unit 的狀態。不需要額外安裝監控套件。Journal 收集使用主機的 `journalctl`；完整的電源控制需要 Linux/systemd，以及另外安裝的 helper。註冊機器不會安裝或啟用 helper。

## 註冊與設定

從 console 的*資源*頁面建立，或套用一份文件：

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

```sh
lcm validate -f workstation.yaml
lcm apply -f workstation.yaml --dry-run
lcm apply -f workstation.yaml
lcm get resources --type machine
lcm get resources workstation -o json
lcm export resource/workstation
```

輪詢間隔預設為 `30s`，`staleAfter` 是間隔的三倍（預設為 `90s`）。間隔必須在 `5s` 到 `1h` 之間；新鮮度必須容得下至少兩個間隔，且最多 `24h`。時間長度請明確寫出單位。

檔案系統預設為 `/`；明確給空清單則停用檔案系統收集。`interfaces` 與 `units` 預設為空，`journal` 預設為 false。這些清單選的是字面上的來源，不做探索也不支援 glob；請使用乾淨的絕對路徑（限本機檔案系統）、字面的網路介面名稱與精確的 systemd unit 名稱。Journal 收集需要一份明確且非空的 unit 允許清單。文件不授予任何 journal 或電源權限。探測的上限與涵蓋範圍細節定義在[觀測契約](../../internal/machine/observe/README.md)。

門檻預設值就是上面範例所示的值。CPU、記憶體與檔案系統／inode 使用率都是百分比；門檻必須大於零且最多 100。`consecutive` 是 1 到 120 個新鮮樣本。`hysteresis` 必須為正，且小於每一個門檻；已觸發的門檻在數值降到門檻減去 hysteresis 時解除。缺漏或過期的區間不計入連續不健康的樣本。所選的 unit 會參與健康判定：active 為健康；其他觀測到的狀態，在達到設定的連續次數後可能觸發。請選擇預期會持續 active 的 unit，而不是已執行完畢的 oneshot unit。

文件與所有資源文件一樣有版本，包括 Git 擁有權、drift 與孤兒處理（[policy-as-code](policies.md#policy-as-code)）。從 Git 移除文件，絕不會關閉、退役或解除納管這台機器。與任何資源一樣，可以使用 `checks` 與 `relations`。

## 觀測與健康狀態

```sh
lcm resource observe workstation
lcm resource history workstation --limit 100
lcm resource events workstation --limit 100
lcm resource capabilities workstation
```

`observe` 會收集一份唯讀的作業系統快照並持久化；它不操作電源。維護期間，背景輪詢仍會繼續。快照包含作業系統／init、boot ID、uptime、CPU／load、記憶體／swap、所選檔案系統的容量／inode、網路介面狀態、可取得的 PSI，以及所選 unit 的狀態。不會收集程序的環境變數或指令列清單。下面的原生健康狀態會與[資源的檢查合併](resources.md#狀態健康與操作)；最新觀測新鮮且成功時，`state` 為 `online`，否則為 `unknown`（絕不是 `offline`：與 LCM 同一台主機的情況下，無法觀測到主機已關機）。

請分開看這幾個面向：

- **新鮮度：** `status.fresh` 表示最新的觀測是否在 `staleAfter` 之內。缺漏、時間在未來或已過期的觀測，健康狀態都是 `unknown`。文件有變更時，在以該設定重新觀測之前，也同樣顯示為 unknown。
- **涵蓋範圍：** 每個來源各有自己的狀態與原因。可用代表可讀取且已解析，不代表健康。選用的 PSI 或 journal 存取缺漏，只會降低該來源的涵蓋範圍，本身不會把機器判為不健康。必要的觀測失敗則會使健康狀態變成 unknown。
- **健康：** 原生健康狀態是 `healthy`、`degraded` 或 `unknown`，並附上原因。門檻的轉換使用持久化的連續樣本基準線與 hysteresis。合併後的健康狀態變化會成為 `health.changed` signal，policy 可以對它作出反應；降級或 unknown 的機器不是已關機的證據，而且沒有任何 policy 節點能讓它重新開機。
- **身分：** 觀測時會綁定一個由本機 machine-id 衍生的雜湊；原始的 machine-id 不會對外公開。身分缺漏或改變，會阻擋已驗證的控制，直到管理員[接受新的身分](#裝置身分變更)。這個機制無法區分被複製的 machine-id。Boot ID 識別的是某一次開機，與裝置身分分開。

CPU 使用率需要來自同一次開機的兩個有效計數器樣本。第一個樣本、計數器重設、開機變更或過期的區間，都會讓 `cpuPercent` 維持 unknown；不可以用零代替。因此必要的 CPU 健康狀態可能維持 unknown，直到下一個有效樣本。Load average 保留原始值，並附上 CPU 數量供參考。

### 裝置身分變更

當某個樣本的 machine-id 雜湊與先前綁定的不同時，身分會顯示為 `changed`；典型的情況是資料庫被還原到新硬體上（[遷移](migration.md#遷移到新機器)），或作業系統被重新安裝。健康狀態顯示 `unknown`，電源控制維持封鎖；觀測與歷史照常繼續。不會有任何東西自動接受新的身分，因為意外的變化可能代表回應的是錯誤的主機。

```sh
lcm resource rebind-identity workstation --reason 'Host moved' --confirm workstation
```

`POST /api/v1/resources/{resource}/identity/rebind`（`If-Match`、`{reason, confirm}`）與機器*維護*分頁上的 console 動作做的是同一件事。這是管理員的直接請求（policy 會被拒絕），而且除非機器處於納管中、在新鮮的觀測中身分顯示為 `changed`、且 `confirm` 是確切的機器名稱，否則會被拒絕。接著它會取一份新的樣本，並在儲存該樣本的同一個交易中，把該樣本的裝置雜湊設為預期值。不完整的樣本（探測失敗、缺少身分或 boot ID），或又與舊身分相符的樣本，會被拒絕且不儲存。

保留與記錄的內容：

- **保留：** 資源 ID、文件、版本、歷史、事件、維護與 Git 擁有權。這個 ID 同時也是 helper 的 `controllerID` 與資安元件的 `machineId`，所以兩者都不會改變。
- **記錄：** 稽核項目 `machine.identity.rebind` 帶有原因、先前與接受的身分雜湊（machine-id 的 SHA-256，絕不是 machine-id 本身），以及它所關閉的操作 ID；控制事件 `machine.identity.rebind` 會送到資源的 timeline 與觀測串流。健康狀態由同一個樣本評估，所以健康狀態變化會以一般的 `health.changed` signal 送到 policy；機器沒有生命週期 signal。
- **操作：** 重新綁定之後，不可以留下仍可能動作的操作。待處理或送出中的請求會先關閉（與復原時一樣，要先查詢 helper 收據）。其他每一個未解決的操作，只要已經不可能再動作，就會在不驗證的情況下被解決（稽核為帶有 `identityRebind` 的 `machine.operation.resolve`）：它的請求綁定的是不同於目前的開機（helper 會拒絕這種請求），或在同一次開機上，它的有效期限已過，且 helper 顯示沒有向作業系統要求過任何東西（缺少收據不算）。否則重新綁定會被拒絕，該操作會留著，等身分再次顯示為已驗證後[人工處理](#維護與電源請求)。LCM 絕不重新送出操作。
- **電源 helper：** 它的收據帳本與 `machine-power.json` 既不讀取也不更動，重新綁定也不授予任何電源權限。新硬體上的 helper 從空的帳本開始，必須像新安裝一樣針對這台機器的 ID 進行佈建（[helper](operations.md#本機-machine-電源-helper)）；在那之前，電源請求都會在 preflight 失敗。舊主機的收據留在舊主機上，無法確認新主機上的請求。
- **維護：** 作用中的維護會保留，並照常退出。退出需要一份比各項解決更新的健康觀測；如果重新綁定本身的樣本不符合，請再觀測一次。

### 事件、缺口與歷史

輪詢會持久化開機、健康、門檻與收集器的轉換。它只看得到樣本之間的差異，無法捕捉每一個短暫的變化。Journal 事件涵蓋預設 namespace 中、可存取的系統 journal 裡所選的 unit。它們是通用的結構化 unit 紀錄，不是完整的作業系統稽核，也不是推論出的 OOM／當機診斷。

只保留允許清單內的結構化中繼資料：來源、不透明的游標／去重身分、boot ID、來源與寫入時間、unit、嚴重度、分類與歷史狀態。`MESSAGE`、指令列、環境變數、stack trace、主機名稱與程序／使用者識別碼，都不會存進事件。原始日誌仍留在 journald。確切的歸屬與欄位規則請見[解析器與 checkpoint 契約](../../internal/machine/observe/README.md#journal-polling)。

快照、轉換基準線、正規化後的事件、去重與掃描游標，會在發布之前以原子方式一起 commit。資料庫寫入失敗時，不會推進持久化的游標，也不會發布已 commit 的事件。被過濾掉的已掃描資料列可以推進 checkpoint，而不保留無關的中繼資料。游標是不透明的，不可以當成時間戳排序。

回補（backfill）有時間、資料列、指令時間與輸出的上限。輪替／vacuum、游標無法使用、權限變更、輸出格式錯誤或超出回溯範圍，都可能產生有紀錄的缺口與較低的涵蓋範圍；未知的遺失數量維持未知。無效的游標會先被記錄，再重新開始有界的掃描。批次上限代表還有待處理的工作，不一定代表事件遺失。復原的紀錄會標記為歷史，不可以當成即時警報重播。LCM 不提供可靠的 Machine 警報投遞，也沒有電源 policy 節點。

儲存的事件會以 `observation` 型別送到 SSE，可依 `resourceId` 過濾。SSE 是盡力而為：重新連線或溢位之後，請再次查詢持久化的觀測、事件與操作 API。歷史事件可能透過 SSE 讓 console 更新；它們不是即時通知。

保留期限由[共用的保留設定](README.md#設定)決定。分鐘時間點依分鐘與開機分組，保留最後的量測值，並對有效的 CPU 樣本取平均；它們不是每個指標的平均值。保留清理以有界的批次刪除，保留最新的快照基準線，並讓持久化操作中的收據／完成證據不受事件保留期限影響。每個資源最多保留 200,000 筆原始快照（另加目前的原始基準線）、200,000 個分鐘時間點與 200,000 個事件，先刪最舊的；事件寫入時會立即強制事件上限，其餘由每小時的保留工作處理。上限是每個資源各自計算，所以日誌暴增只會縮短這台機器的事件視窗，絕不影響路由器；資料表與上限與[路由器](resources.md#路由器)共用。已完成的操作（不含未解決的）連同其收據與完成證據，依 `LCM_OPERATION_RETENTION` 清理；未解決的操作保留到解決為止。這些是資料列數預算，不是磁碟配額：SQLite 可能保留已釋放的 page 供重複使用，最新的原始基準線也可能比一般視窗存活得更久。

以 `GET /api/v1/resources/{resource}/history` 查詢原始歷史；加上 `?resolution=minute` 則取得分鐘時間點。每個項目是 `{id, resourceId, type, observedAt, data}`，其中 `type` 是資源型別，`data` 是該型別的量測值（機器或路由器的快照）。console 以下面的範圍形式繪製 CPU／記憶體（每個 24 小時／7 天／30 天的選擇各發一次請求，而不是在已載入的樣本上過濾），且不填補缺口；CLI 的 history 指令目前讀取的是原始樣本。歷史／事件使用 `limit` 與不透明的 `cursor` 分頁；`lcm resource` 的頁面接受 1 到 199 筆，輸出為 JSON 或 `-o yaml`。

**歷史範圍。** `from`（含）與 `to`（不含），為 RFC 3339 格式，限定觀測時間（分鐘時間點則是該分鐘；`from` 必須早於 `to`）。`step`（至少 `1s` 的時間長度，例如 `5m`）只保留對齊 Unix epoch 的每個區間中最新的快照，所以 30 天的範圍只需幾頁，代價是捨棄中間的樣本。順序依快照 ID，ID 會隨觀測時間增加：

| 查詢 | 順序 | `cursor` 接續 |
|---|---|---|
| 沒有 `from`、`to`、`step`（不變） | 最舊的在前 | 最後一個 ID 之後 |
| 有 `from`、`to`、`step` 其中任一個 | 最新的在前 | 最後一個 ID 之前 |

最新的在前，代表提早停止的用戶端拿到的是範圍的近端，這正是趨勢圖需要的；繪圖時再把頁面反轉。游標屬於回傳它的那個查詢。範圍查詢使用既有的 `(resource, time, id)` 索引。

**事件順序。** `GET /api/v1/resources/{resource}/events` 預設依寫入順序（ID）由舊到新。`order=desc` 則依事件發生的時間由新到舊，時間相同再依 ID，所以缺口之後才補回的事件會出現在它實際發生的位置；它的游標是不透明的，接續在最後一個事件之前。`from` 與 `to` 限定發生時間。console 在資源歷史中顯示這些事件（[詳細頁面](resources.md#資源列表與詳細頁面)）；沒有獨立的事件分頁。

## 維護與電源請求

電源預設停用（`LCM_MACHINE_POWER=false`、`lcm serve --machine-power=false`）。啟用該旗標並不會安裝 helper，也不代表已就緒。請見[另外授權的安裝](operations.md#本機-machine-電源-helper)；底層路徑、協定與作業系統檢查屬於 [helper 契約](../../internal/machine/power/README.md)。

只有來自 console、CLI 或 API 的、經過驗證的管理員直接請求，才能進入／退出維護、送出電源請求或解決結果。沒有任何 Machine 電源節點開放給 policy 或 trigger，內部的 policy 行為者會被拒絕。管理員 token 仍是程式化的憑證；這個版本不證明操作者本人在場，也沒有通用的核准服務。

`reboot` 或 `graceful-shutdown` 是一個請求（`POST .../operations`），帶有原因與 `confirm`（機器的確切名稱），加上 `If-Match` 與冪等鍵。在任何東西改變之前，伺服器會依序檢查：

- 納管中的 Linux/systemd 主機，具備新鮮、已驗證且健康的觀測，以及必要的作業系統證據；
- helper 的設定可信、已驗證控制器會自動啟動，且 systemd/logind 檢查成功（helper preflight）；
- 沒有未解決的操作，且文件版本是最新的。

接著，在寫入閘門之下的同一個交易中，除非維護已經在作用中，否則它會進入維護，記錄原因、電源動作與工作負載清單，並儲存該操作及其稽核項目。作用中的維護會原封不動地沿用。被拒絕的請求不會留下維護。Helper 會拒絕每個登入 session 與 inhibitor，並在送出時重複它的檢查；沒有強制覆寫的方式。Capability 的輸出會說明停用的前置條件，但不保留也不保證之後能送出。

維護會把共用的本機寫入閘門持久化，並在重新啟動後仍然有效。它會阻擋服務動作、部署／回復、備份／jobs、資源文件與階段寫入、路由器重新開機、config-sync 套用、Policy／Module 變更、新的或恢復的 policy run，以及 self-deploy。觀測與讀取存取照常。進入維護時，若有衝突且進行中的寫入，會拒絕（409），而不是中斷它們。啟動時，會先還原／調和 Machine 的操作與閘門，才開放自動化與手動寫入。

若只想暫停本機寫入而不送電源請求，可單獨進入維護（`POST .../maintenance` 並帶原因）。`GET .../maintenance/preview` 會列出已知的本機服務（名稱、版本、狀態）；進入時若帶上預覽的 `previewHash`，而它們在那之後有變動，請求會被拒絕。進入維護時會儲存該清單。Supervisor 是否自動啟動，在操作者確認之前明確標示為 unknown。

工作負載的檢視只是局部的：已註冊的服務並不涵蓋每個程序、容器或相依項目。維護不會自動停止或編排工作負載；請在送出電源請求之前自行準備。經過確認的請求，代表你已知悉控制器會停機、有未知的工作負載，以及需要手動復原。作業系統／systemd／Docker 的自動啟動可能在 LCM 的動作之外啟動工作負載；維護不會改變那些設定，也不保證它們維持停止。

console 只問一次，在同一個對話框內：顯示後果、進入時會記錄的工作負載（或它所沿用的作用中維護）、任何[影響範圍](resources.md#關係)，並要求填寫原因與輸入名稱。CLI 的做法相同：

```sh
lcm resource reboot workstation --reason 'Kernel update' --confirm workstation
lcm resource operations workstation
lcm resource operation workstation <operation-id>
```

- `lcm resource` 中的寫入指令（maintenance enter/exit、reboot、shutdown、resolve、retire、resume、unmanage）需要 `--reason` 與 `--confirm <exact-name>`。CLI 會讀取目前的文件版本；`--version` 可以覆寫。
- `reboot`、`shutdown`、`maintenance enter`、`retire` 與 `unmanage` 會在 stderr 印出它們影響的內容（影響範圍、工作負載或作用中的維護），並詢問 `Proceed? [y/N]`。當 stdin 不是終端機時，除非給 `--yes`，否則會拒絕。
- 優雅關機請求使用 `shutdown`。當其他納管資源依賴這台機器，或經由這台機器控制時，`reboot` 與 `shutdown` 會把它們印出來，回答 `y` 也代表接受該影響範圍；使用 `--yes` 或沒有終端機時，則需要 `--acknowledge-impact`（[確認](resources.md#關係)）。
- CLI 會產生冪等鍵，並在送出之前連同版本一起印出。如果回應不明確，請檢視操作，並且只用相同的 `--idempotency-key` 與 `--version` 重試；新的鍵可能會要求第二次操作。鍵為 1 到 128 個字元，以字母或數字開頭，其餘可包含字母、數字、`_`、`.`、`:` 或 `-`。沒有任何指令能取消已被接受的作業系統請求。

原因會記錄在操作（`requestReason`）、稽核項目與自動進入的維護中。

控制器會在 helper 準備／送出之前先儲存意圖。重新啟動或交接結果不確定之後，會查詢 helper 獨立且持久化的收據；復原絕不會盲目重新送出。狀態包括 `pending`、`submitting`、`observing`、`succeeded`、`failed` 與 `indeterminate`。被接受與 CLI 成功結束，都不是完成的證據：

- **中斷的請求：** 控制器在要求 helper 送出之前，先儲存 `submitting`。調和（啟動時與每分鐘）、以相同的鍵重試，以及 resolve，都會在查詢 helper 之後，關閉停在 `pending` 或 `submitting` 的操作。只有在仍是 `pending`，且 helper 沒有收據、或收據顯示沒有向作業系統要求過任何東西（prepared 或 failed）時，才會是 `failed`。其他情況（包括 helper 無法查詢）都是 `indeterminate`，除非已驗證的重新開機已證明成功。
- **收據查詢：** 儲存的收據已是接受的操作，只憑觀測來判定。其他未解決的 reboot，只有在期限之前的新鮮觀測顯示出現新的開機時，才會查詢 helper；結果沒有改變的操作不會被重寫。

- **Reboot：** 成功需要相符且已接受的 helper 收據、相同且已驗證的裝置、新的 boot ID，以及請求之後新鮮且必要的健康觀測。只重新啟動 LCM 程序不算。
- **Shutdown：** 與 LCM 同一台主機的情況下，無法證明已關機。連線中斷、逾時或之後的 boot ID 變化，都不能確立關機已完成；該操作維持未驗證。不支援開機，需要人工介入。
- **未知的結果：** 管理員可以憑新鮮且已驗證的觀測，解決 `indeterminate` 的操作，並記錄行為者與原因。在原本的那次開機上，解決另外要求 helper 的綁定已過期，並且有一次查詢證明只有 prepared 或 failed 的收據；已接受、缺少或不確定的收據，不能只靠等待來解決。解決會保留未驗證的狀態，也不會退出維護。即使重新開機已驗證成功，維護也維持作用中，直到明確退出。

Helper 綁定的 `validUntil` 最多是請求建立後五分鐘，且不晚於授權它的健康觀測變得過期的時間。準備與送出時會重新檢查前置條件；控制器在它的送出屏障之前，會重新驗證持久化的觀測。這個授權視窗與十分鐘的重新開機觀測 `deadline` 是分開的。逾期絕不會撤銷已被接受的作業系統請求。缺少 uptime 或其他必要證據，無法確立重新開機成功。

維護（包括由電源請求進入的）會一直維持到明確退出。退出需要原因、沒有未解決的操作，以及比進入維護、和之後任何人工解決都更新的已驗證健康觀測。在這些步驟之後請收集或等待新的快照；仍然新鮮的、維護前或解決前的結果不夠。

```sh
lcm resource resolve workstation <operation-id> --reason 'Reviewed unverified outcome' --confirm workstation
lcm resource maintenance workstation exit --reason 'Recovery verified' --confirm workstation
```

## 退役與封存

`lcm resource retire <name>`、`resume <name>` 與 `unmanage <name>` 使用上面相同的寫入確認旗標，成功時印出一行（用 `lcm get` 讀取文件），並遵循[共用的階段規則](resources.md#身分階段與封存)。退役會停止觀測與控制，同時保留註冊與歷史；resume 則回到納管中。Unmanage 需要已退役的機器，它會封存該機器並釋出作用中的名額。以上都不會改變作業系統的電源，也不會損毀硬體。未解決的操作會阻擋階段變更；解除納管之前請先釋出 Git 擁有權。退役再解除納管，並不是接受[變更後的裝置身分](#裝置身分變更)的方式：重新註冊會讓機器取得新的 ID。

`GET /api/v1/resource-archives?type=machine` 可找到已封存的機器；console 以不可變 ID 開啟它們的唯讀詳細資料。`@<immutable-id>` 可在每個資源的讀取、版本、歷史、事件與操作端點中選取封存，例如 `lcm get resources @<immutable-id> -o json` 或 `lcm resource events @<immutable-id>`。封存的讀取仍受保留期限限制。重複使用名稱會建立新的另一個化身（incarnation），並取得新的 ID；單純的名稱選取的是作用中的機器，絕不會把它的歷史與較舊的合併。

## 選用工具與無法使用的功能

SSH 機器、雲端 VM、遠端服務執行、獨立的開關機證據、硬體收集器與完整的監控整合，仍是[路線圖項目](../roadmap.md)。安裝外部工具（lm-sensors、smartmontools、Netdata、node_exporter）不會為 LCM 增加任何連接器或收集器；LCM 的 Prometheus 檢查查詢的是 Prometheus API，不是 exporter 的 `/metrics`。

LCM 在自己的主機關機時，無法監控也無法通知。獨立的外部監控與可靠的警報投遞，需要另外的基礎設施。註冊機器不會安裝任何相依項目、授予 journal 權限、安裝 helper，或執行真正的電源操作。
