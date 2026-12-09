[English](../operations.md) | 繁體中文

# 維運

如何在主機上執行 LCM。建置與一般設定的參考：[README](README.md)。資源模型、連線與路由器：[resources.md](resources.md)。本機機器的設定與控制：[machines.md](machines.md)。設計與安全說明：[architecture.md](architecture.md)。安裝全新的機器，以及連同服務搬遷主機：[migration.md](migration.md)。

## 安裝

`lcm host apply` 會在以 `tailscale serve` 發布 console 的 systemd 主機上安裝 LCM，並讓 LCM 之後從 `main` 自行部署。它依照屬於 root 的[主機設定](#主機設定)，安裝內嵌在二進位檔中的主機檔案（即 [`deploy/`](../../deploy/) 中經過審查的檔案），而且隨時可以重新執行。它以無特權的系統帳號 `lcm` 執行 LCM；標準安裝只授予 [`self-install`](#self-deploy) 這一個 root 指令。機器電源、資安元件、deploy helper 與 nginx ingress 是選用元件，預設關閉（[機器電源](#本機-machine-電源-helper)、[資安元件](security.md#主機元件)、[deploy helper](#deploy-helper)、[ingress](#ingress)）。

| 路徑 | 擁有者、權限 | 內容 |
|---|---|---|
| `/var/lib/lcm/` | lcm 0750 | 資料目錄（`lcm.db`、`secrets/`、`sources/`）、`work/`（建置 checkout；`work/lcm` 是 LCM 自己的，供 self-deploy 使用）、`cache/`（它的建置所用的 Go 與 npm 快取） |
| `/etc/lcm/host.json` | root 0644 | `lcm host apply` 的[主機設定](#主機設定) |
| `/etc/lcm/lcm.env` | root:lcm 0640 | 伺服器設定（[`deploy/lcm.env`](../../deploy/lcm.env)）；只在不存在時寫入 |
| `/opt/lcm/toolchain/{go,node}` | root | self-deploy 建置時使用的 Go 與 Node.js 工具鏈副本 |
| `/usr/local/bin/lcm`、`lcm.prev`、`lcm.failed` | root 0755 | 已安裝的二進位檔、被它取代的那個，以及最後一個被驗證拒絕的 |
| `/usr/local/libexec/lcm/self-install` | root 0755 | [`deploy/self-install`](../../deploy/self-install) |
| `/etc/sudoers.d/lcm` | root 0440 | [`deploy/sudoers`](../../deploy/sudoers)：讓 `lcm` 只能執行 `self-install /var/lib/lcm/work/lcm/bin/lcm` |
| `/etc/systemd/system/lcm.service` | root 0644 | [`deploy/lcm.service`](../../deploy/lcm.service) |
| `https://<host>:9443` | tailscale serve | 僅限 tailnet 的 HTTPS proxy，指向 `http://127.0.0.1:7800` |

**前置需求：** systemd、sudo、`git`、`curl`、`make`、`jq`（供 `seed.sh` 使用）、已登入並啟用 HTTPS 憑證的 Tailscale；Go 與 Node.js 24 工具鏈，預設在營運者的 `~/.local/{go,node}`。儲存庫是公開的，所以無論 clone 或 CI 檢查都不需要憑證。

### 主機設定

`/etc/lcm/host.json` 說明 `lcm host apply` 要安裝什麼。它必須是屬於 root、群組與其他人不可寫入的一般檔案，位於屬於 root、不是 symbolic link、且群組與其他人不可寫入的目錄中。解碼是嚴格的：未知、重複或大小寫不同的 key 與尾端的多餘資料都會被拒絕。它不含 secret，也不含主機名稱；tailnet 名稱來自 `tailscale status`。`lcm host init` 會寫入第一份（絕不取代既有的檔案），並在寫入任何東西之前，以與 `host apply` 相同的方式驗證它；`services` 以 `lcm host allow` 新增。`deploy/bootstrap.sh` 只會把它自己列出的旗標傳給 `host init`；下面的旗標請直接執行 `host init`。

範例：一台有 deploy helper、備份、一個 runtime 與一個 ingress 站台的主機：

```sh
sudo bin/lcm host init --operator alice --deploy \
  --backup-dir /var/backups/lcm-services --backup-tool pg_dump=/usr/bin/pg_dump \
  --runtime node24=/home/alice/.local/node \
  --ingress-domain example.org --ingress-email ops@example.org
```

```json
{
  "operator": "alice",
  "repository": "https://github.com/ACaccel/LCM.git",
  "toolchains": {"go": "/home/alice/.local/go", "node": "/home/alice/.local/node"},
  "tailscale": {"port": 9443},
  "components": {"machinePower": false, "security": null}
}
```

| Key | `host init` 旗標（預設） | 意義 |
|---|---|---|
| `operator` | `--operator`（`$SUDO_USER`） | 非 root 的管理員帳號：擁有要複製的工具鏈，並取得第一個 API token |
| `repository` | `--repository`（`https://github.com/ACaccel/LCM.git`） | self-deploy clone 到 `work/lcm` 的不含憑證的 https URL |
| `toolchains.go`、`toolchains.node` | `--go-root`、`--node-root`（`~OPERATOR/.local/{go,node}`） | 工具鏈的絕對目錄；它們與它們的上層目錄不可是 symbolic link，必須屬於 root 或營運者，且不可被其他人寫入；會複製到 `/opt/lcm/toolchain` |
| `tailscale.port` | `--ts-port`（`9443`） | `tailscale serve` 的 HTTPS 連接埠 |
| `components.machinePower` | `--machine-power`（`false`） | 安裝[機器電源 helper](#本機-machine-電源-helper) |
| `components.security` | `--security-machine-id`（`null`） | `{"machineId": "<immutable Machine ID>", "watch": {"deploy": ["/opt/extra"]}}` 會安裝[資安元件](security.md#主機元件)；`watch`（選用）為每個分類 `accounts`、`ssh`、`sudoers`、`cron`、`systemd`、`deploy`、`nginx` 最多加入 32 個絕對路徑。舊版本的 key `securityHost` 只接受 `null` |
| `components.deploy` | `--deploy`（`false`） | 安裝 [deploy helper](#deploy-helper) 與建置帳號 |
| `runtimes` | `--runtime NAME=DIR`（可重複；預設無） | managed 服務可以使用的具名 [runtime](#runtime)：`{"node24": "/home/alice/.local/node"}`；名稱符合 `^[a-z][a-z0-9]{0,15}$`，目錄的檢查方式與 `toolchains` 相同，並會複製到 `/opt/lcm/runtimes/<name>` |
| `backup.tools` | `--backup-tool NAME=PATH`（可重複；預設無；需要 `--backup-dir`） | [備份 worker](#managed-服務備份) 所執行的資料庫工具路徑，依工具指定：`{"mongodump": "/opt/bots-db/runtime/bin/mongodump", "mongorestore": "...", "bsondump": "..."}`；key 為 `pg_dump`、`pg_restore`、`mongodump`、`mongorestore`、`bsondump`（還原使用者時需要它），每個路徑都是乾淨的絕對檔案路徑，檔名與它的 key 相同，且位於 LCM 的、備份的與服務的目錄樹之外。對整台主機有效；有指名的工具會取代搜尋 `/usr/bin` 與 `/usr/local/bin`，而且在它不可信時不會有後備 |
| `backup.dir` | `--backup-dir`（預設無；需要 `--deploy`） | managed 服務的[類型化備份](#managed-服務備份)存放的位置；是專屬的目錄：絕對路徑，不是系統目錄（`/`、`/var`、`/var/lib`、`/opt`、`/home` 等），也不在 `/etc`、`/usr`、`/tmp` 等位置之內，不是 `/var/backups/lcm`（`host upgrade` 把它的備份集放在那裡；請改用例如 `/var/backups/lcm-services`），不是 `/var/lib/lcm*`、`/var/cache/lcm-build` 或 `/opt/lcm`，並且不與服務的 `/opt/<name>`、`/var/lib/<name>` 或 `/etc/<name>`、runtime 或輸入重疊。`apply` 會以 root 0700 建立它；既有的目錄必須已經是屬於 root 的 0700，因為 `apply` 絕不改變既有目錄的權限。沒有它，備份與還原操作會被拒絕 |
| `components.ingress` | `--ingress-domain` 與 `--ingress-email` 一起使用，選用 `--ingress-webroot`（`null`） | [ingress](#ingress) 站台；旗標會設定 `domain`、`tls.email` 與 `acmeWebroot`，其餘一切（監聽位址、HSTS、網域層級的檔案、要接管的站台、certbot 的金鑰類型）都要編輯檔案來設定。網域、監聽位址、ACME webroot、certbot 設定、HSTS、網域層級的檔案、要接管的手工站台 |
| `services` | `lcm host allow` | [deploy 允許清單](#服務授權)：`{"web": {"port": 3200, "runtimes": ["node24"], "inputs": {"assets": "/srv/inputs/web/assets"}, "route": {"prefix": "/web/"}}}`；`route` 與 `external` 說明在[路由](#路由)之下；`groups`、`after`、`wants` 與 `instances`（每個實例的 {`port`、`groups`}）在[服務授權](#服務授權)之下；`extraPaths` 與實例的 key `account`、`credentials`、`runtimeDir` 與 `module` 保留給之後的版本，目前會被拒絕 |

### 流程

1. 從經過審查的 checkout，以營運者身分建置第一個二進位檔：`make build`。
2. 以 root 身分，用那份 checkout 的建置結果安裝：

   ```sh
   sudo deploy/bootstrap.sh            # first run: writes host.json from its flags (--help), then runs host apply
   ```

   或一步一步來：

   ```sh
   sudo bin/lcm host init --operator alice   # writes /etc/lcm/host.json; review it
   sudo bin/lcm host apply --check           # what would change
   sudo bin/lcm host apply
   ```

   `bootstrap.sh` 會把 `--replace-binary` 與 `--check` 傳給 `host apply`；它第一次執行時的旗標，在 `host.json` 存在之後就會失敗，而 `--ts-host NAME` 只會在節點的 tailnet 名稱不同時拒絕執行。`host apply` 在改變任何東西之前，會先驗證所有內容（`--check` 會回報發現的問題）。接著它會建立 `lcm` 帳號與目錄，在缺少時寫入 `lcm.env`，複製工具鏈（離開它們的連結、以及不屬於 root 或營運者的項目會被拒絕；複製結果會先以 `lcm` 檢查，才取代先前的），安裝二進位檔（只在尚未安裝時；`--replace-binary` 可強制）、`self-install`、sudoers 規則（`visudo -c`；失敗時會再次移除）與 unit（`systemd-analyze verify`；失敗時會還原先前的 unit），以 `lcm` 的身分透過 HTTPS 把 `work/lcm` clone 下來，啟用並啟動服務（unit 有變更時重新啟動它），並等待最多 60 秒的健康檢查，然後安裝已啟用的選用元件（機器電源、deploy helper、ingress，最後是資安）。當它建立了資料庫、且在終端機中執行時，會在關閉回顯的情況下詢問網頁 console 的 admin 密碼（至少 8 個字元），並透過 pipe 傳給 `lcm admin set-password`；沒有任何其他帳號的程序會拿到終端機。當營運者的 `~/.config/lcm/token` 不存在時，它會建立一個 admin API token，並讓營運者自己的程序把它寫到那裡（0600）。最後，它會加入 `tailscale serve` 的 handler，並拒絕已被其他東西使用的連接埠。
3. 以營運者身分執行 seed：

   ```sh
   deploy/seed.sh
   ```

   它會套用本機清單中選用的僅監控服務（見下），套用 self-deploy 服務 [`deploy/lcm-self.service.yaml`](../../deploy/lcm-self.service.yaml)，若還沒有就為目前的 `main` 記錄第一次部署（回復需要一次部署），並套用 policy [`deploy/lcm-auto-deploy.yaml`](../../deploy/lcm-auto-deploy.yaml)，除非你[設定它們](#self-deploy)，否則它不發送任何通知。它可以重新執行；沒有變更的文件維持不變。

之後變更 admin 密碼：`sudo -u lcm /usr/local/bin/lcm admin set-password --data-dir /var/lib/lcm`。請以 `lcm`（`sudo -u lcm`）執行 `lcm` CLI 的資料庫指令，絕不以 root：二進位檔會被 self-deploy 取代。

**僅監控的服務（選用）。** `seed.sh` 會讀取 `${LCM_SEED_INVENTORY:-$HOME/.config/lcm/seed-inventory}`；沒有該檔案時，它不註冊任何服務。複製 [`deploy/seed-inventory.example`](../../deploy/seed-inventory.example) 並編輯它：每行一個項目，systemd unit 用 `service NAME UNIT_REGEX [HTTP_URL]`，docker 容器用 `container NAME CONTAINER [HTTP_URL]`，可用 `#` 註解。`seed.sh` 在改變任何東西之前，會驗證每個項目（名稱符合 `^[a-z0-9-]{1,63}$` 且不是 `lcm`、沒有重複、`http(s)://` URL 不含憑證）。每個項目成為一個 adapter 為 `external` 的服務資源（LCM 只監控它，所以它的 start、stop 與 restart 會停用；見 [runtime](services.md#runtime)），而且沒有 policy。符合 regex 的長時間執行 unit 會得到關鍵的 `systemd` 檢查；oneshot unit 則由它們的 timer 以非關鍵檢查表示。只有在 seed 當下 URL 有回應時，才會加入 `http` 檢查。只有 `lcm` 在 `docker` 群組中時，才會加入 docker 檢查，而 bootstrap 不會這麼做，因為該群組等同於 root。

### 重新執行、檢查與更新

升級與修復時，請從經過審查的建置結果重新執行 `sudo bin/lcm host apply`；它只改變與設定及內嵌檔案不同的部分。

- 每個步驟每個結果印出一行：`unchanged`、`would change: <what>`（`--check`）、`changed: <what>`，或對它自己不會修正的差異印出 `needs manual action: <what>`。結束狀態：0 表示已收斂；使用 `--check` 且仍有待處理的變更或人工動作時為 3；發生錯誤或仍有人工動作時為 1；用法錯誤為 2。`--check` 不改變任何東西；它會把二進位檔放進暫存目錄來驗證它。
- 它會修正的 drift：被更動、缺少或被取代的 root 檔案（屬於其他人的檔案會被取代，絕不接管）、它們的權限、目錄的擁有者與權限、與來源不同的工具鏈副本、缺少的 checkout、token 檔案或 `tailscale serve` handler，以及被停用、停止或尚未 reload 的 unit。
- 較舊的建置：當已安裝的 `/usr/local/bin/lcm` 回報的 commit 時間（`lcm version`）比執行 `apply` 的建置更晚時，`apply` 與 `--check` 會先印出警告，並標記它們將取代的每個檔案；它們不會停止。
- 它保留的東西：既有的 `lcm.env`（與內嵌的不同時會回報；屬於 root 以外的人時需要人工動作）、已安裝的 `/usr/local/bin/lcm`（self-deploy 會讓它保持最新），以及在 `host.json` 中關閉的元件，它們會回報為 `installed but disabled`，而且絕不移除。資安元件是例外：關閉之後，需要人工動作，直到 `apply --remove` 移除它為止（[移除](security.md#移除與清理)）。
- Root 只執行經過審查的 checkout 的建置結果，因為任何能 push 到 `main` 的人，都控制著 self-deploy 的二進位檔。`bootstrap.sh`、`host init` 與 `host apply` 會拒絕以 root 從已安裝的二進位檔、它的 `.prev`/`.failed` 副本、`/var/lib/lcm` 之下的路徑或屬於 `lcm` 的檔案執行；這只能攔住失誤，因為檢查本身就在它所判斷的二進位檔之內執行。
- `lcm host status` 可由任何使用者執行，而且只讀取。對每個元件（`core`、`machine-power`、`security`、`deploy`）與它的 root 檔案，它把已安裝的 SHA-256 與這份建置的比較：`up to date`、`outdated`（內容、擁有者或權限）、`missing`（只安裝了一部分）、`not installed`，或 `unknown`（以該使用者身分讀不到，sudoers 規則也是這樣）。固定版本的機器與 deploy helper 沒有內嵌的版本：status 只檢查它們的擁有者與權限並顯示它們的摘要，而 `host apply` 會以它所執行的、經過審查的建置結果取代它們。
- console 在機器的概況中顯示相同的比較（`GET /api/v1/host/components`，以 `lcm` 帳號讀取，快取 30 秒）。它只對 `outdated` 或 `missing` 的檔案發出警告，並指出更新指令；未安裝的元件不會提示，帳號讀不到的僅限 root 的檔案也不會（`sudo bin/lcm host status` 會比較它們）。
- Helper 更新：LCM 絕不自己改變 root 檔案。當 self-deploy 部署的 commit 變更了主機檔案時，`lcm host status` 會顯示 `outdated`；請檢視該變更，然後在更新後、經過審查的 checkout 中執行 `make build && sudo bin/lcm host apply`。資安元件的升級方式相同（[資安元件](security.md#主機元件)）。

### Self-deploy

`lcm` 服務像任何其他服務一樣建置並安裝 LCM；auto-deploy policy 會對 `main` 上每個 `ci.yml` run 通過的新 commit 執行它：

1. `trigger.git` 看到該 commit；`ci.status` 等待 CI（未驗證的 GitHub API，每個 IP 每小時 60 個請求）。
2. `lifecycle.deploy` 把 `work/lcm` 的 `origin` 指向服務的 `source.url`，fetch 並把 checkout detach 到該 commit，以複製過來的工具鏈執行 `make build`（console 與二進位檔），然後執行 install 步驟，這是一個簡短的腳本，以 `sudo -n /usr/local/libexec/lcm/self-install /var/lib/lcm/work/lcm/bin/lcm` 結尾。在那個指令之前，它會比較已安裝的二進位檔（執行中的伺服器）與候選二進位檔的 `lcm storage-schema`。兩者不同，或候選的無法回報時，它會以結束狀態 75 停止，並印出 `storage schema 16 -> 17 needs the operator: make build && sudo bin/lcm host upgrade` 這一行。以 75 結束的建置或 install 腳本，會被記為失敗的部署，代號為 `deploy.needsUpgrade`，不改變任何東西，並讓服務維持原本的狀態（running）。auto-deploy policy 認得這個代號，會公告它（[通知](#self-deploy)開啟時），而且不回復：回復只會重新建置並重新安裝已經在執行的版本。請在主機上執行該指令，如[升級](#升級)所述；下一個 schema 沒有變更的 commit 會正常部署。
3. `self-install` 以 `lcm` 的身分讀取二進位檔（所以被替換的連結無法暴露僅限 root 的檔案），檢查 `lcm version`，並要求已安裝與候選的 `lcm storage-schema` 值相符。Schema 有變更，或沒有該指令的較舊二進位檔，會拒絕自動安裝（步驟 2 背後 root 端的守衛）；請執行 [`lcm host upgrade`](#lcm-host-upgrade)。否則它會把目前的二進位檔保留為 `lcm.prev`，把新的移到位，並在 3 秒之後，於暫時性的 unit `lcm-self-update-<time>` 中排程 `self-install --verify`。它會立即結束，所以部署會在 LCM 重新啟動之前就記錄為已完成。基於同樣的理由，runtime 只有 status 指令：不提供 start、stop 與 restart，部署也會略過它的重新啟動步驟。共用的寫入閘門會在機器維護期間阻擋這條 self-deploy 路徑；待處理的 self-install 驗證也會阻擋進入 Machine 維護。
4. 驗證會重新啟動 `lcm.service`，並等待最多 60 秒，直到 `/api/v1/health` 回報新版本。如果沒有，它會還原 `lcm.prev`（把被拒絕的二進位檔保留為 `lcm.failed`），再次重新啟動，以 error 優先權記錄日誌，並讓暫時性的 unit 保持 failed。
5. Policy 的 `wait.until` 在重新啟動期間被暫停，並在新的程序中恢復。只有在執行中的伺服器回報 checkout 中所建置的二進位檔的版本時，服務的 `version` 檢查才會通過，所以驗證回復之後，服務會維持不健康，等待在 3 分鐘後逾時，而 `lifecycle.rollback` 會重新建置並重新安裝前一個成功的 commit。

**信任邊界。** 通過 CI 的 `main` 上的程式碼，由 LCM 以 `lcm` 的身分建置並執行，與這台主機上其他自動部署的專案模型相同，並安裝為屬於 root 的 `/usr/local/bin/lcm`。因此任何能 push 到 `main`、或能寫入 `lcm` 服務 Resource 文件的人，都控制著 `lcm` 帳號與那個二進位檔的內容：絕不要以 root 執行它（self-install 只以 `lcm` 執行它；只從經過審查的 checkout 的建置結果，以 root 執行 `lcm host`）。sudoers 規則只接受一個固定的 argv；其他 unit 的規則是另外的、需經審查的變更。

**檢查與復原。**

```sh
journalctl -u lcm -f                                   # the server
journalctl -u 'lcm-self-update-*' -n 50 --no-pager     # restarts and verifications
systemctl list-units --failed 'lcm-self-update-*'      # rejected updates; clear with systemctl reset-failed
```

- 只有在已驗證 schema 相同的更新時，才適合手動只回復二進位檔。Schema 有變更或相容性未知時，請依[升級](#升級)還原相符的資料庫與二進位檔。在安全的、schema 相同的回復之後，請從 console 或以 `lcm resource action lcm deploy --version <sha>` 部署相符的 commit，讓 catalog 與實際一致。
- 若要暫停 self-deploy，請在 console 中暫停 policy `lcm-auto-deploy`。
- **選用：部署通知。** 隨附的 policy 不發送任何通知（`notifyUrl` 與 `notifyTokenSecret` 為空，notify 節點會略過）。若要讓每次部署有一則訊息（[範本通知](policies.md#範本)）：
  - konata relay（例如 BotFleet 的通知 relay）：在 relay 的設定中為 LCM 定義一個路由，把 relay 的 bearer key 從你自己的 secret 儲存處存成 LCM secret，然後帶著路由與 secret 的名稱執行 seed。`seed.sh` 會套用 policy 的轉譯後副本，而不更動受版本控制的檔案；每次重新執行都要設定這兩個變數，因為沒有它們的重新執行會再次套用不發通知的 policy。

    ```sh
    sudo -u lcm sh -c 'umask 077 && cat > /var/lib/lcm/secrets/<secret-name>'    # paste the key, then Ctrl-D
    LCM_SEED_NOTIFY_URL=http://127.0.0.1:<port>/notifications/<route> \
      LCM_SEED_NOTIFY_TOKEN_SECRET=<secret-name> deploy/seed.sh
    ```

  - Discord：把 webhook URL 存成 secret，並在 policy 的 `spec.params` 中設定 `notifyTarget: discord` 與 `notifySecret: <secret-name>`。

  已設定的目的地若缺少 secret，它的 notify 節點會失敗，整個 run 也會跟著失敗。
- 在 `lcm host upgrade` 之後，伺服器會自己[記錄這次升級](#lcm-host-upgrade)，所以 `version` 檢查不必重新部署就會恢復。
- 手動執行 `lcm resource action lcm deploy` 沒有 policy 可以回復：如果驗證還原了 `lcm.prev`，catalog 仍記錄著新的 commit，而失敗的 `version` 檢查會顯示這個不一致，直到你部署一個良好的 commit。
- 驗證只還原二進位檔，不還原資料庫；因此才有 schema 相等的守衛。

### 本機 Machine 電源 helper

註冊 [Machine](machines.md) 會啟用觀測，但不授予電源權限。`LCM_MACHINE_POWER` / `--machine-power` 預設為 false。標準安裝（`components.machinePower` 預設為 false）與註冊，都不會確立 helper 已就緒，已安裝的檔案也不是主機已通過驗證的證據。

固定的路徑、檔案擁有者／權限、協定、帳本初始化與作業系統檢查，以 [helper 原始碼的契約](../../internal/machine/power/README.md#deployment-contract-for-parent-integration)為準。部署必須提供：

- 屬於 root、固定版本的 helper 二進位檔，以及位於 `/usr/local/libexec/lcm-machine-power`、屬於 root 的包裝程式。當 `components.machinePower: true` 時，`lcm host apply` 會把 [`deploy/machine-power`](../../deploy/machine-power) 安裝在那裡，並安裝固定的二進位檔 `/usr/local/libexec/lcm-machine-helper`，它是執行 `apply` 的、經過審查的可執行檔的副本；當該可執行檔不同時，它會取代這個固定的檔案，這需要重新驗證。包裝程式不接受任何引數、清空環境，並且只呼叫該二進位檔的 `machine-helper` 指令；helper 把 stdin／處理限制在 30 秒內，而用戶端的呼叫限制在 35 秒內。上層目錄必須是可信的；絕不要把服務帳號可寫入的 self-deploy 可執行檔當作特權 helper 使用。
- 一條經過審查的 [`deploy/machine-power-sudoers`](../../deploy/machine-power-sudoers) 規則，限定在不帶引數的那個確切包裝程式：`lcm ALL=(root) NOPASSWD: /usr/local/libexec/lcm-machine-power ""`。最後那個空的引數字串是必須的。不要授予任意的 `lcm`、shell 或 `systemctl` 執行權限。`lcm host apply` 會在包裝程式與固定的二進位檔之後，把它安裝為 `/etc/sudoers.d/lcm-machine-power`，並以 `visudo` 驗證（先驗證暫存檔，再驗證整份設定；失敗時會再次移除）。
- 僅限 root 的 `/etc/lcm/machine-power.json`，其中的 `controllerID` 等於已註冊 Machine 的不可變 ID，而不是它的名稱。固定在本機驗證過的 systemd 主版本。在啟動復原已驗證能於每條寫入路徑與自動化之前還原未解決的操作與維護閘門之前，請讓 `recoveryReady` 維持 false。變更註冊或 helper 版本需要重新驗證；複製一份已啟用的範例，並不是就緒檢查。
- 獨立、屬於 root 的 `/var/lib/lcm-machine-power` 收據帳本與鎖，依契約的規定持久地佈建。請讓它們在重新開機、控制器的備份／還原與二進位檔回復之後仍然保留。絕不要刪除／重設帳本、重複使用操作 ID，或取代使用中的鎖。缺少或過期的還原收據，需要停用控制並由外部調和。

最後兩項要手動佈建，只做一次：`lcm host apply` 會把它們回報為尚未佈建，但絕不建立它們，因為遺失之後重新初始化的帳本，會隱藏收據。

帳本會永久保留 ID，在 10,000 筆時拒絕新的收據，並在一次寫入超過 16 MiB 時以安全的方式失敗（fail closed）。它沒有自動清理；請在達到這些上限之前，安排經過審查的容量／遷移程序。停用新的電源送出，仍必須允許為了復原而查詢收據；`recoveryReady=false` 會阻擋控制，同時保留對有效的既有設定／儲存空間的查詢。在 `LCM_MACHINE_POWER=false` 時，控制器的查詢也仍然可用。

啟用控制之前，請獨立驗證 Linux/systemd/logind 的相容性、已啟用的 `lcm.service` 自動啟動、啟動閘門與人工復原。Helper 會拒絕登入 session 與 inhibitor；電源請求會自己進入維護，並以原因與機器名稱確認。Journal 權限是另一項部署選擇：存取 journal 受限時，基本快照仍然可用。不要以 root 執行 LCM，也不要自動加上廣泛的日誌讀取權限。每個安裝都需要自己做這些檢查：協定與 fake 指令的測試，並不能確立這些主機部署屬性。

### Deploy helper

啟用 `components.deploy: true` 後，`lcm host apply` 會安裝 managed 服務用來建置、安裝與執行的東西。LCM 永遠不會取得一般的 root 指令：它只能向一個受限的 helper 送出請求，而 helper 只會做 `host.json` 的 [`services` 允許清單](#服務授權)所授權的事。

| 路徑 | 擁有者、權限 | 內容 |
|---|---|---|
| `/usr/local/libexec/lcm-deploy` | root 0755 | 包裝程式 [`deploy/lcm-deploy`](../../deploy/lcm-deploy)：不帶引數、清空環境，只執行固定版本 helper 的 `deploy-helper` 指令 |
| `/usr/local/libexec/lcm-deploy-helper` | root 0755 | 固定版本的 helper：執行 `host apply` 的、經過審查的建置結果的副本（狀態 `pinned`），絕不是 self-deploy 的二進位檔 |
| `/etc/sudoers.d/lcm-deploy` | root 0440 | [`deploy/lcm-deploy-sudoers`](../../deploy/lcm-deploy-sudoers)：`lcm ALL=(root) NOPASSWD: /usr/local/libexec/lcm-deploy ""`；最後安裝，並以 `visudo` 檢查（先驗證暫存檔，再驗證整份設定；失敗時會還原先前的規則，或移除新的規則） |
| `/var/lib/lcm-deploy/` | root 0700 | Helper 的操作帳本與鎖；`apply` 會建立該目錄，沒有它 helper 會拒絕執行 |
| `/var/lib/lcm-build/`、`/var/cache/lcm-build/` | root 0755 | 建置與快取的根目錄，每個[服務授權](#服務授權)各有一個目錄 |
| `/opt/lcm/runtimes/<name>/` | root | [Runtime](#runtime) 的副本 |
| `<backup.dir>/` | root 0700 | managed 服務的[備份集](#managed-服務備份)，每個服務一個目錄；設定 `backup.dir` 時由 `apply` 建立 |

協定（操作、欄位、回應、錯誤碼、帳本）記載在 [`internal/deployhelper/protocol.go`](../../internal/deployhelper/protocol.go)。LCM 以 stdin 上的一個 JSON 請求呼叫 `sudo -n -- /usr/local/libexec/lcm-deploy`；helper 自己讀取 `/etc/lcm/host.json`，信任檢查與 `host apply` 相同，並拒絕它沒有授權的每個服務、runtime 或輸入。

**信任邊界。**

- Helper 是經過審查的建置結果的固定副本；更新它需要從經過審查的 checkout 執行 `sudo bin/lcm host apply`。任何能 push 到 LCM 的 `main` 的人，控制的是 `lcm` 帳號，而不是 helper。
- 文件與請求無法放寬允許清單：連接埠、runtime、建置輸入與資料目錄只來自 `host.json`，而它只有 root 能寫入（`lcm host allow`）。
- 建置會以服務自己的建置帳號 `lcmb-<service>` 執行第三方程式碼，該帳號除了該服務的建置目錄樹與快取之外，什麼都不擁有：沒有 LCM 的資料、token 或 secret，沒有任何服務的 env 檔或資料，也沒有其他服務的建置內容。任何能 push 到服務部署分支的人，控制的是該服務的帳號，絕不是 root、`lcm` 帳號或另一個服務。
- Root 只透過限制在該目錄樹之內的 descriptor，複製其他帳號的目錄樹（屬於 `lcm` 的 checkout、建置帳號的 artifact），只接受屬於它們擁有者的項目，項目數與大小有上限，並拒絕離開該副本的連結。Release 屬於 root，所以服務無法更動自己的程式碼。
- Helper 只使用主機設定所建立的帳號（它們的註解是 `LCM service <name>` 或 `LCM build <name>`），也絕不取代它不是自己寫的 unit：`/etc/systemd/system/<service>.service` 必須不存在，或以它的標記行開頭；同名的 unit 出現在 systemd 搜尋路徑的任何其他位置（包括產生的、暫時性的與 runtime 控制的 unit）、任何 `<service>.service.d` drop-in 目錄，以及 systemd 套用到每個名稱以「以 `-` 結尾的前綴」開頭的 unit 的 drop-in（`web-.service.d` 會改變 `web-app.service`），都會被拒絕。對有實例的服務，每個 `<service>@<instance>.service` 都是如此，而搜尋路徑任何位置的範本 `<service>@.service` 或它的 `<service>@.service.d`，也會被拒絕。頂層的 `service.d` 會改變主機上的每個 unit，`apply` 會提示它。
- 每個會造成變更的請求，都帶有 LCM 選擇的操作 ID。Helper 在執行操作之前與之後都會記錄它，所以回應遺失或逾時之後，LCM 查詢帳本而不是猜測，重複的 ID 也絕不會執行兩次。已完成操作的紀錄在 90 天後移除，超過 10,000 筆時移除最舊的已完成紀錄。建置持有它服務的建置鎖，其他操作持有服務鎖，所以長時間的建置絕不會擋住 stop 或 restart；需要已被持有的鎖的第二個操作，會以 `busy` 被拒絕。用戶端的逾時，超過 helper 自己對每個操作的最壞情況。

**建置沙箱。** `build` 複製 checkout，但不含它的 `.git` 目錄（建置以 `LCM_COMMIT` 取得 commit，不得依賴 git 中繼資料；checkout 的 `HEAD` 必須是請求的 commit，由 `.git` 讀取，不以 root 執行 git）。它以 `systemd-run --wait --pipe --collect`，用建置帳號 `lcmb-<service>` 在建置的 `src/` 中執行 `sh build.sh`（指令寫在屬於 root 的檔案中，所以 systemd 不會展開任何東西），並帶有：

- `ProtectSystem=strict`（只有 `src/`、`home/` 與服務的快取可寫）、`ProtectHome=yes`、`PrivateTmp=yes`、`PrivateDevices=yes`、`NoNewPrivileges=yes`、沒有 capability、`RestrictSUIDSGID=yes`，以及核心、時鐘與主機名稱的保護；
- `/var/lib/lcm-build` 與 `/var/cache/lcm-build` 被空的唯讀檔案系統取代，只把這次建置自己的目錄綁回去，並使用 `ProtectProc=invisible`（其他程序不可見；`/proc/cpuinfo`、`meminfo` 與 `stat` 仍可讀）；
- `InaccessiblePaths=` 為 LCM 的資料、`/etc/lcm`、helper 的帳本與 `backup.dir`；
- `IPAddressDeny=localhost`：供相依套件使用的網路，其中 loopback 位址（`127.0.0.0/8`、`::1`）被封鎖，除了 `/etc/resolv.conf` 中位於 `127.0.0.1` 與 `::1` 以外的其他 loopback 位址上的名稱伺服器（`IPAddressAllow=`，例如 systemd-resolved 的 stub `127.0.0.53`；只在 `127.0.0.1` 或 `::1` 上的解析器仍被封鎖，所以建置此時無法解析名稱），條件是 cgroup v2 與它的 BPF 防火牆可運作（見[沙箱需求](#沙箱需求)）。這不是與主機的隔離：機器的其他位址（LAN、tailnet）、Unix socket（包括抽象 socket）與位址家族都不受限制，所以在非 loopback 位址上、或在建置帳號可以開啟的 Unix socket 上監聽的服務，仍可從建置中到達；
- `RuntimeMaxSec=` 為請求的逾時、`MemoryMax=4G`、`TasksMax=4096`。

環境是固定的：`PATH`（先放請求的 runtime 的 `bin`）、`HOME`（建置的 `home/`）、`LANG`、`LCM_COMMIT`、`LCM_CACHE_DIR`、`XDG_CACHE_HOME`、`npm_config_cache`、`GOCACHE`、`GOMODCACHE`，有輸入時還有 `LCM_INPUTS_DIR=/run/lcm-build/inputs`：每個輸入以唯讀方式綁定在 `/run/lcm-build/inputs/<name>`（在唯讀的 tmpfs 上）；建置帳號需要它們檔案的讀取權限。

**磁碟使用量。** 當 `/var/lib/lcm-build`（以及 `/var/cache/lcm-build` 在它是另一個檔案系統時）剩餘空間少於 2 GiB 或 100,000 個 inode 時，建置不會開始；它會先清空長到超過 4 GiB 的快取，並在它的來源、home 與快取合計超過 16 GiB 或 2,000,000 個項目，或剩餘空間少於 512 MiB 或 20,000 個 inode 時停止（每 10 秒量測一次）。巢狀超過 256 層目錄的目錄樹，或花了超過 30 秒才量完的目錄樹，也視為超過上限（快取被清空，執行中的建置被停止）；目錄樹是透過目錄 descriptor 走訪的，所以很深的鏈每個項目的成本不會比扁平的更高。每個服務保留最近 3 次建置；較舊的只有在沒有其他操作持有該服務的鎖時，才在建置之後移除，所以 install 絕不會失去它正在複製的建置。`install` 會移除超過 20 個、且既不是目前也不是前一個的最舊 release。

**服務 unit。** `activate` 依內建範本寫入 `/etc/systemd/system/<service>.service`：`User=`/`Group=` 為服務帳號，`WorkingDirectory=/opt/<service>/current`，`ExecStart=` 為 runtime 的 `node` 或 `python3` 加上 release 檔案，或 release 自己的可執行檔，再加上啟動引數，`EnvironmentFile=/etc/<service>/env`，`Environment=PORT=<port> HOST=127.0.0.1`（以及帶有 runtime 的 `PATH`），`Restart=on-failure`，`ReadWritePaths=/var/lib/<service>`，建置沙箱的強化設定，加上 `UMask=0027` 與 `ProtectProc=invisible`，同時隱藏建置目錄樹，以及 `SocketBindAllow=tcp:<port>` 搭配 `SocketBindDeny=any`、`RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX AF_NETLINK`（netlink 讓 Node 能列出網路介面）與 `PrivateIPC=yes`。在以 libbpf 建置的 systemd（`systemctl --version` 中有 `+BPF_FRAMEWORK`）上，服務只能綁定它的連接埠；沒有的話（包括 Ubuntu 24.04 的 systemd 255），systemd 會接受這兩項設定並忽略它們，所以帳號可以綁定的任何連接埠都被允許（見[沙箱需求](#沙箱需求)）。即使如此，systemd 也無法同時限制位址，所以 `HOST=127.0.0.1` 只是告知它的值，而不是強制的；對外連線維持開放。env 檔不可以用任何形式設定 `PORT` 或 `HOST`（它的讀取方式與 systemd 相同，包括 `export`、引號與續行），它們來自 `host.json`。選用的 migration 先執行，以服務帳號在新的 release 中執行，沙箱與 env 檔相同；它失敗時不會切換任何東西。接著 `current` 與 `previous` 連結以原子方式切換，有變更的 unit 以 `systemd-analyze verify` 檢查，在 unit 有變更或回報 `NeedDaemonReload` 時 systemd 會 reload（任何一個失敗時，會把先前的 unit 與連結放回去），unit 被啟用並重新啟動，超過 `keepReleases`（預設 3）的 release 會被移除，但絕不會移除目前或前一個。健康檢查與切換回去是 LCM 的工作：[managed 服務](services.md#managed-部署)的回復會啟用較早的 release。授權中的 `after` 與 `wants` 會擴充 `After=` 並加入 `Wants=`，它的 `groups` 成為 `SupplementaryGroups=`；沒有它們時，unit 與早期版本寫出的完全逐位元組相同。

**實例 unit。** 帶有 `instances` 的授權，每個實例會得到一個完整轉譯的 unit，`/etc/systemd/system/<service>@<instance>.service`（沒有 systemd 範本，沒有 drop-in）：服務的範本，加上 `EnvironmentFile=/etc/<service>/env` 然後 `/etc/<service>/<instance>.env`，`Environment=LCM_SERVICE=<service> LCM_INSTANCE=<instance>`，實例的 `PORT`、`HOST` 與 `SocketBindAllow=` 只在它被授予連接埠時才有（`SocketBindDeny=any` 一律都有），服務與實例的群組，以及實例的 `ExecStart` 與限制。實例的 env 檔不可設定 `PORT`、`HOST`、`LCM_SERVICE` 或 `LCM_INSTANCE`，帶有實例的服務的共用 env 檔也不可設定 `LCM_SERVICE` 或 `LCM_INSTANCE`：不論順序如何，systemd 都讓 `EnvironmentFile=` 覆蓋 `Environment=`。`activate` 會執行 migration（使用共用的 env 檔，沒有 `PORT`、`HOST` 或要綁定的連接埠）並發布一次，寫入有變更的 unit，一次切換連結，以一次 `systemd-analyze verify` 驗證所有有變更的 unit 並 reload（失敗時一切放回原狀）；接著對不再被要求的實例的 unit，以及轉為實例的服務的 `<service>.service`，執行 `systemctl disable --now`，對新的 unit 執行 `systemctl enable`，對每個已啟用的實例一起執行一次 `systemctl restart`，並移除孤立的檔案。啟用狀態就是每個實例的期望狀態：以名稱停止的實例（`disable --now`）會得到它的新 unit，但不會被啟動；最後一個已啟用的實例不能以名稱停止。服務的 `stop` 會停止 helper 為它寫的每個 unit；停止模式的 `backup` 與 `restore` 會停止全部，並只再啟動原本在執行的那些。

#### 沙箱需求

有兩項限制取決於主機，缺少時不會被拒絕，因為無論如何 systemd 都會接受這些設定：

| 設定 | 需要 | 沒有它時 |
|---|---|---|
| `SocketBindAllow=`/`SocketBindDeny=`（服務只能綁定它的連接埠） | 以 libbpf 建置的 systemd：`systemctl --version` 中有 `+BPF_FRAMEWORK`（Ubuntu 24.04 的 systemd 255.4 沒有） | 沒有每個服務的連接埠限制 |
| `IPAddressDeny=localhost`（建置無法連到 loopback，包括 LCM 的 API） | 掛載在 `/sys/fs/cgroup` 的 cgroup v2，以及能附加 cgroup BPF 程式的核心（無法附加時，journal 會記錄 `bpf-firewall ... failed`，例如沒有 `CAP_BPF` 的容器） | 建置可以連到 loopback 上的服務 |

`sudo bin/lcm host apply` 會檢查 systemd 的功能字串與 cgroup v2 的掛載，並在它的 `deploy` 步驟中印出 `WARNING` 提示；當 deploy 元件已安裝時，`lcm host status` 會重複該提示。它偵測不到拒絕 BPF 附加的核心或容器。在連接埠限制很重要的地方，請使用有 `+BPF_FRAMEWORK` 的 systemd，或把服務帳號的權限與防火牆視為唯一的屏障。

#### Runtime

`runtimes` 為服務可以使用的執行環境命名，讓文件引用 `node24`，而不是路徑。`host apply` 會像工具鏈一樣，把每一個複製到 `/opt/lcm/runtimes/<name>`（讀取時不離開來源，只接受屬於 root 或營運者的項目，連結必須留在內部），並在存在時以 `nobody` 的身分，執行 `bin/node --version`、`bin/python3 --version` 或 `bin/go version` 來檢查副本；沒有其中任何一個的副本不會被執行。該副本屬於 root，所以 LCM 與服務都無法更動它。

#### 服務授權

```sh
sudo bin/lcm host allow web --port 3200 --runtime node24 --input assets=/srv/inputs/web/assets [--check]
```

`host allow` 會在 `host.json` 中新增或更新 `services.<name>`：它驗證整份設定，以原子方式重寫檔案，同時保留其他一切的順序與值（若檔案在讀取之後有變更就拒絕），並以與 `apply` 相同的步驟建立服務的帳號與目錄。它不複製 runtime，也不安裝 deploy helper；缺少這些時，它會指出 `sudo bin/lcm host apply`。`--check` 不改變任何東西，並在仍有待處理的變更時以 3 結束。

- 名稱符合 `^[a-z][a-z0-9-]{0,26}$`（在 32 個字元的使用者名稱中，為建置帳號的 `lcmb-` 前綴留出空間），且不以 `lcm` 開頭。連接埠為 1024-65535，必須唯一，且不是 7800 或 `tailscale.port`；不會對照其他監聽者檢查。沒有連接埠的服務只發布靜態內容：它的路由必須提供它的發布目錄（`--publish`，[路由](#路由)），而 helper 不為它寫 unit。Runtime 必須在 `runtimes` 中。輸入是 LCM 資料之外的絕對目錄，屬於 root 或營運者，且不可被其他人寫入，與工具鏈一樣。
- 對每個服務，`apply` 會建立系統帳號 `<name>`（註解 `LCM service <name>`，home 為 `/var/lib/<name>`）與 `lcmb-<name>`（註解 `LCM build <name>`，home 為 `/var/lib/lcm-build/<name>`），兩者都沒有登入 shell；以及 `/opt/<name>` 與 `/opt/<name>/releases`（root 0755）、`/var/lib/<name>`（`<name>:<name>` 0750）、`/etc/<name>`（root:`<name>` 0750）、空的 `/etc/<name>/env`（root:`<name>` 0640，絕不取代；請把服務的 secret 放在這裡）、`/var/lib/lcm-build/<name>`（root:`lcmb-<name>` 0750）、`/var/cache/lcm-build/<name>`（`lcmb-<name>` 0750），而對有路由的服務，還有它的發布目錄 `/opt/<name>/www`（root 0755）。
- 既有的帳號必須是主機設定所建立的（上述註解、帶有該 home 且沒有登入 shell 的系統帳號），既有的目錄也必須已具有上述的擁有者；否則，以及當存在同名的另一個 unit 或 drop-in 時，`apply` 會回報人工動作，而 `allow` 會拒絕。不會接管任何東西。
- **實例、群組與 unit。** 實例以自己的 unit 執行的服務，授權時使用 `--instance NAME[:PORT]`（可重複；取代 `--port`，所以服務本身沒有連接埠，它的路由只能 `--publish`）、`--instance-group NAME=GROUP`（該實例必須已列出）、`--group GROUP`（服務的每個 unit）與 `--after UNIT` / `--wants UNIT`（可重複；各最多 8 個，`.service`、`.socket`、`.mount`，或下列 target 之一：`network-online.target`、`nss-lookup.target`、`time-sync.target`、`remote-fs.target`；不可是該服務的 unit、`lcm.service` 或 `lcm-*`）。其他 target 會被拒絕，因為啟動它們會改變整台機器的狀態（`reboot.target`、`rescue.target`、`suspend.target` 等）。`Wants=` 可以用 root 啟動 unit，這就是只有 `host.json` 能指名它的原因。實例名稱遵循[文件規則](services.md#實例)；實例連接埠遵循上述連接埠規則，並在所有服務與實例之間唯一。`host allow` 會整個取代該項目，所以請重複每一個旗標：

  ```sh
  sudo bin/lcm host allow bots --runtime node24 \
    --instance alpha:4100 --instance beta:4000 --instance gamma:4001 --instance log-archive \
    --instance-group log-archive=bots-db \
    --after mongodb-bots.service --wants mongodb-bots.service --check
  ```

  對每個實例，`apply` 與 `allow` 會建立一個空的 `/etc/<name>/<instance>.env`（root:`<name>` 0640；實例自己的設定與 secret）。既有的絕不更動：root:`<name>` 0640 與更嚴格的 root:root 0600（systemd 以 root 讀取它）都會保留，其他一律是人工動作。不再被授權的實例的 env 檔與 helper 寫的 unit 會被回報並保留；這樣的 unit 會持續執行，直到下一次部署或停止。沒有實例的服務的 `*.env` 檔，只有在 helper 為該名稱寫過 unit 時才會被回報。
- **群組政策。** 被授予的群組必須是專用、動態配置的系統群組（`groupadd --system`）：它的 ID 大於 100 且小於 `/etc/login.defs` 的 `GID_MIN`（1000），所以既不是靜態的系統群組（`disk`、`adm`、`shadow`、`sudo`、`users` 等），也不是個人的群組；不是對主機有控制權、或能碰到其他帳號檔案的群組之一（`root`、`sudo`、`admin`、`wheel`、`adm`、`shadow`、`disk`、`kmem`、`tty`、`utmp`、`docker`、`lxd`、`incus`、`incus-admin`、`libvirt`、`libvirt-qemu`、`kvm`、`systemd-journal`、`systemd-network`、`staff`、`video`、`render`、`input`、`sgx`、`netdev`、`plugdev`、`crontab`、`_ssh`、`ssh`、`lpadmin`、`sambashare`、`ssl-cert`、`users`、`microk8s`、`plocate`、`mlocate`、`postdrop`、`sasl`、`lcm`、`workstation-security`）；也不是 `lcm`、資安元件的 `workstation-security`、建置帳號，或另一個被授權服務的帳號的主要群組，因為服務會碰到它們的檔案。ID 範圍承擔了大部分檢查，名稱清單則涵蓋已知有權限的動態群組；不在清單上的動態群組，會授予它的檔案所允許的一切，所以授權之前請檢視群組能讀取什麼。`apply` 與 `allow` 會檢查主機上的群組（`getent group`），而 helper 會在每次啟用時再檢查一次；已消失的群組會被回報為人工動作，並使啟用被拒絕。
- **先更新固定版本的 helper。** 舊的固定版本 helper 會嚴格解析 `host.json`，一旦出現 `instances`、`groups`、`after`、`wants` 或 `backup.tools`，它就會拒絕每個服務的每一項操作。因此，只要 `/usr/local/libexec/lcm-deploy-helper` 不是目前執行的建置結果，`host allow` 就會拒絕這些 key：請先執行 `sudo bin/lcm host apply`。
- 從 `services` 移除的服務，在 `apply` 為它建立的帳號（或建置帳號）仍然存在時（帶有註解 `LCM service <name>` 或 `LCM build <name>`），`apply` 會回報它；屬於 root 的、另一個部署工具的 `/opt/<name>/releases` 則不會回報。它的帳號、目錄、release 與 unit 都保留。它已儲存的路由選項（`/var/lib/lcm-ingress/routes/<name>.json`）會被移除，讓之後以該名稱再次被授權的服務在沒有它們的情況下開始；LCM 也會在服務仍被授權的期間，透過 helper 移除它解除納管的服務的選項。

#### Managed 服務備份

在 `host.json` 中設定 `backup.dir` 後，deploy helper 就會備份並還原 managed 服務的資料（[要宣告什麼](services.md#managed-服務的備份與還原)）。Helper 的操作 `backup`、`restore`、`backups` 與 `prune` 記載在協定參考中；本節是主機端的部分。

**佈局。** `<backup.dir>/<service>/<id>/`（root 0700，id 與 release 一樣：UTC 時間加八個十六進位字元，還原所做的副本前面加上 `pre-restore-`）存放 `manifest.json` 與每個來源一個 artifact（`000-files.tar`、`001-sqlite.db`、`002-postgres.dump`、`003-mongodb.archive`，`users: true` 時另有 `003-mongodb-admin.archive`（`admin` 資料庫）與 `003-mongodb-users.bson`（它的使用者，供還原使用者之前的檢查讀取）、`004-command.out`），全部是 root 0600。Manifest（嚴格解碼，由 root 寫入）記錄服務、id、種類、模式、建立時間、當時的 release、每個來源及其 artifact 或 `absent`（以及 SQLite 資料庫的權限位元），以及每個 artifact 的名稱、大小與 SHA-256。備份目錄中的任何東西都不可由服務寫入；unit 與建置沙箱都看不到它。`.stage-*`、`.tmp-*` 與 `.del-*` 項目是未完成的操作所留下的，會由下一次備份、還原或 prune 移除。無法移除的目錄樹（服務持續更動其中的某個目錄）會被改名為 `.del-stuck-*`，而掃除無法移除的殘留會被略過並記在回應的日誌中；兩者都不會阻擋服務的操作，下一次掃除會再試一次。

**信任。** 產生備份的程序是固定版本 helper 的受限子指令（`lcm backup-worker`），以 `systemd-run` 用服務帳號啟動：

- 沙箱與服務 unit 的相同：`ProtectSystem=strict`，只有暫存輸出與服務自己的資料目錄可寫（備份不寫入它，但 SQLite 必須在那裡為正常關閉的 WAL 資料庫建立 `-shm` 檔案）、`ProtectHome`、`PrivateTmp`、`PrivateDevices`、沒有 capability、`NoNewPrivileges`、`SocketBindDeny=any`、`RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX`、`UMask=0077`，LCM 的資料與 `/etc/lcm`、帳本與建置目錄樹都無法存取，`EnvironmentFile=/etc/<service>/env`，以及 `RuntimeMaxSec`、`MemoryMax=2G`、`TasksMax=512`、`LimitFSIZE` 與 `LimitCORE=0`。
- 備份目錄被空的唯讀檔案系統取代，只把這次操作的暫存目錄綁回去：`in`（根據規格寫入、唯讀）與 `out`（worker 的輸出）。
- Root 把 `out` 視為不可信。服務帳號在 worker 結束之後，仍可能持有它的 descriptor（透過 `/proc` 或經由 socket 傳遞的），所以 root 會先接管該目錄（擁有者 root、0700，透過與它檢視的目錄核對過的 descriptor），並重新量測；worker 也會把自己標記為不可 dump，但這只能縮小範圍，因為它啟動的程式又是可 dump 的。其中的每個目錄都以同樣的方式接管，透過 descriptor 並在上限之內，之後才讀取或移除。Root 會拒絕結果與它預期的 artifact 之外的任何項目，透過限制在其中的目錄樹開啟該目錄，只接受屬於服務帳號的一般檔案，檢查備份檔案系統有足夠空間（執行中的備份必須在備份集之外留下的 512 MiB 與 20,000 個 inode），一邊計算雜湊一邊把它們複製到屬於 root 的新目錄，寫入 manifest，並把該目錄 rename 到定位。大小有上限（一組備份最多 32 GiB，檔案封存最多 2,000,000 個項目），暫存輸出像建置一樣每 10 秒量測一次，且剩餘空間少於 2 GiB 或 100,000 個 inode 時，操作不會開始。
- 還原的 SQLite 資料庫會保留它所取代的檔案的權限位元，否則是備份集中記錄的，否則是 `0640`；絕不設定特殊位元。
- 還原會在把每個 artifact 複製到服務帳號可讀的暫存目錄時，驗證 manifest 與它的 SHA-256，worker 會再檢查一次。它以服務帳號執行，所以還原無法寫入被入侵的服務寫不到的東西。在任何東西被取代之前，helper 會檢查暫存備份集、還原前的副本（大小依將被取代的資料而定）與復原暫存的空間。Worker 透過限制在資料目錄之內的 root 解開，拒絕絕對名稱、`..`、連結、裝置、pipe、特殊模式位元與重複的名稱，並把每個來源換入它的目標旁邊；在資料目錄中被植入的連結會被取代，絕不跟隨。SQLite 檔案的 `-wal`、`-shm` 與 `-journal` 會先被移除。
- Postgres 與 MongoDB 由它們的官方工具（`pg_dump`、`pg_restore`、`mongodump`、`mongorestore`）處理，由 worker 以服務帳號執行。Helper 取用 `backup.tools` 為某個工具指定的路徑，否則以 root 在 `/usr/bin` 或 `/usr/local/bin` 中尋找，並在停止任何東西之前，拒絕缺少的、或任何 root 以外的人可能取代的工具（檔案、它的連結與上面的每層目錄都必須屬於 root，且群組或其他人不可寫入）；有指名但沒有通過檢查的工具會被拒絕，沒有後備。`host apply` 會對 `backup.tools` 執行相同的檢查（失敗是人工動作），並提示其他人無法執行的工具，因為 worker 是以服務帳號執行它。驗證方式是服務帳號擁有的任何東西：peer authentication 或它的 env 檔中的 `PG*` 變數，MongoDB 則是 `MONGODB_URI`。
- **備份憑證。** 選用的 `/etc/<service>/backup.env`（root:root 0600；helper 會拒絕任何人都能讀的）只由備份與還原的 worker 在服務的 env 檔之後載入，服務的 unit 絕不會載入它，所以其中帶有 `backup` 與 `restore` 角色的 `MONGODB_URI` 會覆蓋服務自己的。檔案存在時，帶有 `command` 來源的備份會被拒絕，因為該來源執行的是 release 的程式，而它是由服務的文件選擇的。請手動建立它；`apply` 不會。實例名稱 `backup` 是為它保留的。
- **服務帳號仍能讀到什麼。** Worker 與資料庫工具以服務的帳號執行。Worker 把自己標記為不可 dump，所以它自己的環境（`backup.env` 會落在那裡）對該帳號是封閉的。MongoDB 工具只從 worker 私有 `/tmp` 中權限 0600 的 `--config` 檔案取得連線字串，而不是從它們的環境或引數，但它們是可 dump 的：在 `mongodump` 或 `mongorestore` 執行期間（dump 或還原的長度），服務帳號的任何程序都可以開啟 `/proc/<tool pid>/root/tmp/lcm-mongo-*/config.yaml` 並讀取 URI。`ProtectProc=invisible` 不會隱藏同一個帳號的程序，Yama 的 `ptrace_scope` 並不涵蓋這些讀取，`PrivateTmp` 也擋不住它們。所以，一個監看備份或還原的、已被入侵的服務可以取得備份憑證；`backup.env` 只能讓它們不被未被入侵的服務、它的設定與其他服務取得。請不要給那個 MongoDB 使用者 `backup` 與 `restore` 以外的任何權限，並在懷疑被入侵之後輪替它。`pg_dump`/`pg_restore` 以同樣的方式從它們的環境讀取 `PG*` 變數。在另一個帳號下執行僅限 MongoDB 的 worker，是計畫中的改進。
- `mode: stopped` 會在備份前後停止 unit，並在它原本在執行時再次啟動它，備份失敗時也是如此。Helper 對它寫的 unit 一律發出 stop，所以崩潰後等待重新啟動的服務（`activating`、`auto-restart`）也會被停止；之後 unit 若不是 inactive 或 failed，操作會被拒絕，且不改變任何東西。還原以同樣的方式停止 unit，在還原前的副本之前。

**殘餘風險：被持續開啟的檔案。** 接管 `out` 能讓帳號無法新增項目，或透過建立檔案讓備份集變大，但它已經開啟準備寫入的檔案，在 worker 結束之後，仍可在備份檔案系統上持續增長，直到 root 複製它（複製只取它看到的大小並在那裡停止，所以備份集仍在上限之內）並移除暫存目錄。請讓 `backup.dir` 與 `/var/lib` 位於同一個檔案系統，服務本來就可以在那裡把磁碟填滿，或在備份檔案系統上設定配額；兩者不同時，`lcm host apply` 會印出提示。

**保留。** `keep`（[服務](services.md#managed-服務的備份與還原)）由 `prune` 套用：最新的備份集絕不會被移除，manifest 無法讀取的備份集、以及未滿 7 天的 `pre-restore` 備份集也不會。備份集在刪除之前會先被改名，所以只刪了一半的備份集絕不會被列出。LCM 在每次成功的備份之後執行 `prune`。

**還原。** 使用 console 或 `lcm resource action <service> restore [--backup-id <id>]`。還原會停止服務，所以請像部署一樣安排時間。如果還原或之後的檢查失敗，會放回還原前的副本；如果連這也失敗，服務會被刻意留在停止狀態，資料只還原了一半（結果會說 `leftStopped`），訊息會指出要手動還原的備份集（以該 `backupId` 執行 `restore`）。還原前的副本至少保留 7 天。**MongoDB 連線字串。** 對帶有 `all` 或 `users` 的來源，`MONGODB_URI` 不可以有資料庫路徑：工具會把路徑當作 `--db`，只 dump 那個資料庫而不報錯，或拒絕使用者所在的 `admin` 資料庫，所以它會被拒絕：在服務被停止之前（停止模式的備份或還原）以一項檢查拒絕，之後再由 worker 拒絕一次。請以 `authSource` 指出使用者所在的資料庫：`mongodb://lcm-backup:<password>@127.0.0.1:27017/?authSource=admin`。還原使用者需要 `MONGODB_URI` 的使用者（在它的 `authSource` 資料庫中）存在於備份集中：`mongorestore` 會移除備份集所沒有的每個使用者，之後的備份與那次還原本身的復原就無法再登入。還原會先以 `bsondump` 讀取備份集的使用者，並在使用者缺少時拒絕，且不停止或改變任何東西；請在它必須涵蓋的第一次備份之前，先建立備份使用者。使用者與角色會連同 `admin.system.version` 一起還原，MongoDB 需要它才會接受它們。

`restoreUsers`（[服務](services.md#managed-服務的備份與還原)）是還原動到 MongoDB 實例的 `admin` 使用者與角色的唯一方式；`users: true` 會為只服務這個服務的 `mongod` 儲存它們。帶有 `all` 的備份集，即使沒有 `users`，它的主要封存中也包含 `admin` 資料庫，連同密碼雜湊；備份集僅限 root 存取。請只在專供該服務使用的 `mongod` 上使用 `all`：worker 以服務的帳號寫出封存，所以被入侵的服務可以把額外的資料庫或使用者放進備份集，之後的還原（帶有 `restoreUsers` 時連它的帳號）就會套用它們。

**在新機器上**，原樣複製備份集目錄 `<backup.dir>/<service>/<id>/`（root 0700，檔案 root 0600；它上面的 `<service>` 目錄也必須是 root 0700，否則 helper 會拒絕還原），並在服務第一次部署之後還原它：完整流程在 [migration.md](migration.md#遷移到新機器)。LCM 沒有被複製過來的備份集的紀錄，所以它會要求 helper 列出備份集（`backups`），並記錄它還原的那一組；manifest 無法讀取的備份集不會被提供。還原會對照 manifest 驗證每個 artifact，所以損毀的副本會在任何東西被改變之前就被拒絕。

**前置需求。** `sqlite` 與 `files` 不需要安裝任何東西。`pg_dump`/`pg_restore` 與 `mongodump`/`mongorestore` 必須為它們的來源而安裝。請不要把 `backup.dir` 放在 `/home`、`/root` 或 `/run/user` 之下：沙箱會隱藏它們。

### Ingress

設定 `components.ingress` 後，LCM 為網域擁有一個 nginx 站台，並依 `host.json` 與服務的路由選項整份轉譯它；它保留 certbot 與它的 timer。它是 `null` 時，不會為它安裝任何東西，而把它關閉也不會移除任何東西。

| 路徑 | 擁有者、權限 | 內容 |
|---|---|---|
| `/etc/nginx/sites-available/lcm-ingress.conf` | root 0644 | 轉譯後的站台；它的第一行是 LCM 的標記，沒有它的檔案絕不會被取代 |
| `/etc/nginx/sites-enabled/lcm-ingress.conf` | root 連結 | 指向站台的連結 |
| `/var/lib/lcm-ingress/` | root 0700 | `routes/<service>.json`（已接受的路由選項）、`last-apply.json`、`previous.conf`（上一次變更之前的站台）、`adopted.json`（切換所停用的每個連結）、`renewal-original.json`（`apply` 第一次變更之前的續期設定）、`reverted.json` |
| `/var/www/lcm-ingress/well-known/` | root 0755 | nginx 所提供的網域層級檔案的副本 |
| `<acmeWebroot>`（`/var/www/lcm-acme`） | root 0755 | certbot 的 webroot challenge，在 80 連接埠上提供 |
| `/etc/letsencrypt/renewal-hooks/deploy/lcm-ingress-reload` | root 0755 | [`deploy/lcm-ingress-reload`](../../deploy/lcm-ingress-reload)：certbot 儲存續期的憑證之後，執行 `nginx -t`，然後 reload |
| `/run/lcm-ingress.lock` | root 0600 | 讓站台的每項變更序列化 |

```json
"components": {
  "ingress": {
    "domain": "example.org",
    "listen": ["192.0.2.10"],
    "acmeWebroot": "/var/www/lcm-acme",
    "tls": {"email": "ops@example.org", "keyType": "ecdsa"},
    "hsts": false,
    "wellKnown": {"assetlinks.json": "/etc/lcm/ingress/assetlinks.json"},
    "adopt": "example.org",
    "legacyLock": "/run/lock/example-nginx-deploy.lock"
  }
}
```

| Key | 意義 |
|---|---|
| `domain` | 小寫的網域名稱，站台的 `server_name` |
| `listen` | 兩個 server 都綁定的 IP 位址（標準格式，最多 8 個）；空的代表綁定所有位址（IPv4 與 IPv6） |
| `acmeWebroot` | 預設 `/var/www/lcm-acme`；不在系統目錄樹、家目錄或 `/var/lib` 之中，也不與靜態目錄重疊。在已經有憑證的主機上，請把它設為 certbot 目前使用的 webroot（續期設定中的 `webroot_path`），讓切換不改變 certbot 的任何檔案 |
| `tls.email`、`tls.keyType` | certbot 的帳號 email 與金鑰類型（預設 `ecdsa`，或 `rsa`） |
| `hsts` | 從每個 location 送出 `Strict-Transport-Security: max-age=31536000`（預設關閉） |
| `wellKnown` | 網域層級的檔案：`assetlinks.json`、`security.txt` 或 `apple-app-site-association`，各指名一個最大 64 KiB、屬於 root 的檔案；內容會被複製，並以固定的媒體型別在 `/.well-known/<name>` 提供。`/.well-known/` 的其餘部分回應 404 |
| `adopt` | `sites-enabled` 中的手工站台，第一次套用時會停用它的連結（[切換](#切換與退回)） |
| `legacyLock` | `/run` 之下的鎖檔，手工的腳本在編輯 nginx 時仍會取用它；它存在期間，站台除了還原之外的每項變更都會等待它（`host` 指令最多一分鐘，deploy helper 30 秒），之後以 busy 被拒絕。任何能讀取該檔案的人都能持有它，所以專案不再編輯 nginx 之後，請把 `legacyLock` 從 `host.json` 移除 |

`apply` 需要 nginx（`/usr/sbin/nginx`），缺少 certbot 時會回報。啟用該元件時，它也會安裝 [deploy helper](#deploy-helper) 的檔案（包裝程式、固定版本的 helper、sudoers 規則、帳本），LCM 透過它套用路由變更；`components.deploy` 為 false 時，helper 會拒絕每個部署與備份操作。

#### 路由

```sh
sudo bin/lcm host allow web --port 3200 --route /web/
sudo bin/lcm host allow app --port 3100 --runtime node24 --route /app/ --publish
sudo bin/lcm host allow docs --route /docs/ --publish
sudo bin/lcm host allow site --external --route / --static /var/www/site/current
```

路由的前綴、連接埠與靜態目錄，只來自 `host.json` 的 `services.<name>`：

- `route.prefix`：`/`，或以 `/` 結尾的絕對路徑，元件由字母、數字與 `._-` 組成，且不以 `.` 開頭（所以 `/.well-known/` 絕不會是前綴）；在各服務之間唯一。前綴可以巢狀：最長的優先，而且一個服務的 location 不可以落在另一個服務較長的前綴之內。
- `route.static`：其內容會出現在該前綴的目錄：不論前綴為何，`/app/x.js` 就是 `<static>/x.js`。LCM 對前綴 `/` 寫入 nginx 的 `root <static>`，對任何其他前綴寫入 `alias <static>/`。所以對 `/app/`，若檔案在 `<dir>/app/...`，請把 `route.static` 設為 `<dir>/app`；若檔案直接在 `<dir>/...`，請設為 `<dir>`。它不可位於系統目錄樹、家目錄、`/var/lib`、`/var/log`、`/var/cache`、`/opt/lcm`、`backup.dir` 或 managed 服務的目錄之內，而且通往它的每層目錄都必須屬於 root，且群組或其他人不可寫入。
- Managed 服務的 `route.static` 為空，或是它的發布目錄 `/opt/<name>/www`，deploy helper 會把每個 release 的[靜態內容發布](services.md#靜態內容)到那裡（`--publish` 會設定它）。`allow` 與 `apply` 會為每個有路由的 managed 服務建立它（root 0755）。發布時寫入新增與變更的檔案，`.html` 檔案放在最後，把啟用時間作為每個已發布檔案的修改時間，並移除 release 不含的內容，但文件的 `retain` 目錄之下、未滿 `retainDays` 的檔案除外。沒有連接埠的服務只發布。
- `route.static` 可以是 symbolic link，例如指向 `releases/<id>` 的 `/var/www/site/current`，條件是該連結屬於 root（位於只有 root 能寫入的目錄中，所以只有 root 能切換它）。它的目標只解析一次，並以不含 `..` 的方式命名，必須通過上面的每條規則，且路徑中沒有其他連結。站台寫的是連結，而不是目標，所以 nginx 會在每個請求時跟隨它，切換 release 不需要新的站台；每當站台被轉譯時（`apply`、`ingress.apply`、`host cert issue`），目標都會再檢查一次，被拒絕的目標會停止那項變更並保留已安裝的站台。
- `external: true`：LCM 不擁有服務的程序或帳號。`apply` 與 `allow` 不為它建立任何東西，deploy helper 會拒絕它的部署與備份操作，而在路由有靜態目錄時，`port` 為選用。External 服務沒有 runtime 或輸入。

沒有路由選項時，路由會把前綴之下的一切 proxy 到 `http://127.0.0.1:<port>/`（去掉前綴），或提供靜態目錄（`try_files $uri $uri/ =404`）。`/prefix`（沒有最後的 `/`）會重新導向到 `/prefix/`。呈現選項（proxy location、SPA 後備、404 頁面、immutable 目錄、下載、重新導向、CSP）屬於服務的文件；[`route` 區段](services.md#路由)說明它們、LCM 如何把它們送給 helper，以及被拒絕時如何顯示在服務上。

**什麼會到達 nginx。** 文件不帶有 nginx 語法：location 來自固定的範本，每個值都依嚴格的語法檢查（由字母、數字與 `._-` 元件組成的路徑、分類、媒體型別與重新導向代號的固定詞彙、最大 64m 的大小與最長 1h 的逾時、沒有引號、反斜線、`$`、大括號、逗號或換行的 CSP 子集），並由轉譯器再檢查一次，轉譯器會把它寫在雙引號內。每個靜態 location 都會加上 `disable_symlinks if_not_owner from=<static>`（在靜態目錄之下，連結只會被跟隨到屬於該連結擁有者的檔案；目錄本身可以是連結），並對帶有以 `.` 開頭元件的路徑回應 `404`（網域的 `/.well-known/` 是它自己的 location）。每個 location 都重複完整的標頭集合（`X-Content-Type-Options`、`Referrer-Policy`、啟用時的 HSTS、服務的 CSP 或 CSP-Report-Only），因為 location 中的 `add_header` 會取代繼承來的標頭，並設定 `$lcm_service` 與 `$lcm_category`。Proxy location 包含 `/etc/nginx/lcm/hooks/<service>/<category>-*.conf`（沒有符合項目的 glob 是有效的），資安元件會在那裡加入它的觀測規則。

**套用。** `apply`、`host cert issue`、`host ingress revert` 與 deploy helper 的 `ingress.apply` 以相同的方式變更站台，並持有 `/run/lcm-ingress.lock`（以及存在時的 `legacyLock`）：

1. 轉譯整個站台；當某個值、靜態目錄、well-known 檔案，或 `/etc/nginx/lcm/hooks` 中的 hook 檔案（與它的目錄一樣，必須屬於 root）沒有通過檢查時，拒絕它。服務已儲存、但已不再符合的路由選項（它的授權改變了，或檔案無法解碼）會被略過，所以該路由使用它的預設值：`apply` 會把它們回報為人工動作，`ingress.status` 與 `ingress.apply` 則回報為 `dropped`。站台最大 1 MiB。
2. 複製 well-known 檔案，以原子方式寫入站台檔案（先前的內容放到 `previous.conf`），啟用它，並停用被接管的連結。
3. 以 `nginx -t` 測試完整的設定，這正是 reload 所載入的內容。
4. Reload nginx，並探測 location `/.well-known/lcm-probe`，nginx 在兩個 server 中都會自己以 `204` 回應它，對每個監聽位址（或 `127.0.0.1`），透過 HTTP，有憑證時也透過 HTTPS，以網域作為 `Host` 與 TLS server name。沒有任何服務的回應會決定是否保留站台。`lcm-probe` 不是 `wellKnown` 接受的名稱。
5. 任何一步失敗時，把先前的檔案與連結放回去，並在 nginx 已載入該變更時再 reload 一次。結果記錄在 `last-apply.json`。

`host apply --check` 在它會變更檔案時，會連同接管一起印出轉譯後的檔案。LCM 把服務的路由選項送給 deploy helper（`ingress.apply`，見[協定](../../internal/deployhelper/protocol.go)）；helper 把它們保存在 `/var/lib/lcm-ingress/routes/`，並在站台失敗時放回先前的。站台從未安裝、已被還原或未啟用，以及被接管的站台再度啟用時，它都會拒絕，讓切換仍是管理員的步驟；它在取得鎖之後會再檢查一次。它所套用的服務的選項必須符合。`ingress.status` 回報設定所轉譯出的站台的摘要、已安裝的站台，以及最後的結果；以 root 執行的 `lcm host status` 也會比較它們（以其他使用者執行時，只檢查已安裝的站台是 LCM 的）。console 的主機元件檢視，在 helper 可呼叫時，會透過 `ingress.status` 讀取，並把轉譯後的摘要與已安裝的摘要並列，連同最後的套用結果。

#### 憑證

certbot 保管憑證，並以它自己的 timer 續期。站台套用之後（所以 ACME location 會提供 webroot），`apply` 會讓續期設定 `/etc/letsencrypt/renewal/<domain>.conf` 使用 webroot：它設定 `authenticator = webroot`、`webroot_path = <acmeWebroot>,` 與網域的 `[[webroot_map]]` 項目，保留其他每一行，並保留檔案第一次變更之前的版本（`renewal-original.json`，由 `host ingress revert` 放回去），並把不是 `None` 的 `installer`（certbot 會在續期時編輯 nginx 的檔案）回報為人工動作。站台無法套用時，續期設定不會被動到。它會安裝上面的 deploy hook，並回報其他的 deploy hook，例如手工的 reload，但不移除它們。

在新機器上，`apply` 之後（它在憑證存在之前，會以 ACME location 提供 80 連接埠）：

```sh
sudo bin/lcm host cert issue
```

它會套用不含 TLS 的站台，執行 `certbot certonly --webroot -w <acmeWebroot> -d <domain> --email <email> --key-type <keyType> --agree-tos -n`，然後套用含有 443 連接埠 server 的完整站台。網域已經有憑證時，它會拒絕。

#### 切換與退回

若要接管一台站台由手工寫成的主機，請在 `adopt` 中指名該站台，然後：

1. `sudo bin/lcm host apply --check`：檢視轉譯後的站台，以及停用被接管站台的那一行（它在 `sites-available` 中的檔案會保留）。在 `host ingress revert` 無法再次啟用該站台時，接管會被拒絕：它的連結必須指向 `sites-available` 中只有 root 能寫入的檔案。轉譯後的站台提供 HTTP/1.1；帶有 `http2` 的手工站台會失去它。
2. 停止仍在編輯 nginx 的腳本（或設定 `legacyLock`）。避開憑證續期前後的日子。
3. `sudo bin/lcm host apply`：第一次套用會停用被接管的連結，並把它記錄在 `adopted.json`（之後的 `adopt` 會加進紀錄）。
4. 專案不再編輯 nginx 之後，請把 `legacyLock` 從 `host.json` 移除。

`apply` 會在 deploy helper 與 ingress 站台之後，才讓資安元件收斂，所以一次執行就會安裝兩者；站台需要人工動作時，資安元件會等待。當同一次 `apply` 接管既有的[資安元件](security.md#安裝接管與升級)時，請把專案仍在使用的 root 部署工具列在 `components.security.watch.deploy` 中。

要退回去：

```sh
sudo bin/lcm host ingress revert --check   # what would change
sudo bin/lcm host ingress revert
```

`--check` 對每個步驟（連結、站台檔案、續期設定）印出 `would change: <what>`，或 `unchanged: the ingress site is not installed`，並在仍有待處理的變更時以 3 結束，與 `host apply --check` 相同。它會像實際執行一樣，驗證已記錄的連結與保留的續期設定，但不取得鎖，也不測試或 reload nginx，所以只有實際執行才會發現 `nginx -t` 失敗。

它會停用 LCM 的站台，以它記錄的連結再次啟用每個被接管的站台（沒有紀錄時為 `sites-available/<adopt>`），測試並 reload nginx（失敗時把 LCM 的站台放回去），然後移除 `lcm-ingress.conf`（在能讀取時，副本會放到 `previous.conf`；移除只會檢查標記行），把續期設定放回 `apply` 變更它之前的樣子，並把站台標記為已還原（deploy helper 之後會拒絕 `ingress.apply`）。它不等待 `legacyLock`，所以即使鎖被持有，仍然可以退回去。下一次 `apply` 會再次安裝站台；若要保持已還原的狀態，請先把 `components.ingress` 設為 `null`。

在同時接管了資安元件的切換之後，手工站台可能引用接管所移除的 hook 檔案，所以 `nginx -t` 會失敗，而 `revert` 會保留 LCM 的站台。請先復原資安元件的接管（`sudo bin/lcm host security revert --apply`，它會把那些檔案放回去），再退回站台。

## 解除安裝

```sh
sudo deploy/uninstall.sh            # stop and disable LCM; remove the unit, sudoers rule, self-install, binaries and its tailscale serve handler
sudo deploy/uninstall.sh --purge    # also remove /var/lib/lcm, /etc/lcm, /opt/lcm and the lcm account
```

沒有 `--purge` 時，資料庫、secret 與 checkout 都會保留，所以再次執行 `bootstrap.sh` 就能還原安裝。營運者的 token 檔案（`~/.config/lcm/token`）不會被動到；請自行刪除。`tailscale serve` 的 handler 只有在它仍然 proxy 到 `http://127.0.0.1:7800` 時才會被移除（它不是 9443 時用 `--ts-port`）。

## 沒有 deploy/ 的主機

在其他配置下，請手動依循相同的模式：一個擁有資料目錄的專用系統帳號、放在環境檔中的設定、一個像 [`deploy/lcm.service`](../../deploy/lcm.service) 的 unit，以及一條針對 LCM 可以 start、stop 與 restart 的系統 unit 的 sudoers 規則（見[安全模型](architecture.md#安全模型)）。讓該帳號對它所部署的儲存庫有讀取權限（無密碼的 SSH 金鑰或 credential helper）；LCM 會自己把每個服務的 `source.url` clone 到 `<data dir>/work/<name>`（[來源](services.md#來源)）。Secret 檔案放在 `<data dir>/secrets/`（每個 secret 一個檔案，`chmod 600`，屬於該帳號）。

```sh
curl -s http://127.0.0.1:7800/api/v1/health      # {"status":"ok",...}
```

該 unit 既不設定 `NoNewPrivileges=`（它會停用 sudo），也不設定 `ProtectSystem=`（它會讓 `/usr/local/bin` 對 LCM 透過 sudo 執行的指令變成唯讀）。在 LCM 只為 `systemctl` 需要 sudo 的地方，可以使用 `ProtectSystem=full`。

## 資料目錄

`LCM_DATA_DIR`（權限 0700）存放：

| 路徑 | 內容 |
|---|---|
| `lcm.db`（+ `-wal`、`-shm`） | 控制器狀態：資源、policy、module、run、歷史、稽核紀錄、鎖、token、維護與操作；特權 helper 的收據另外儲存 |
| `controller.lock` | 由 `serve` 持有的獨占檔案鎖；使用這個目錄的第二個控制器會被拒絕。不要為了繞過鎖而刪除／取代它。 |
| `secrets/` | Secret 檔案（除非 `LCM_SECRETS_DIR` 把它們移走） |
| `calendars/` | `trigger.cron` 的 calendar 檔案 |
| `sources/` | LCM 自己的 config-source 儲存庫 clone；可以放心刪除，它們會被重新 fetch |
| `work/<name>` | 每個有 [source](services.md#來源) 的服務的建置 checkout；刪除後，下一次部署會再次 clone 它。備份與 jobs 在其中執行，所以只有在它的建置輸出可以丟棄時才刪除 |
| `backups/` | LCM 自己的[備份](#備份)（權限 0700）：每個備份一個目錄，含有 `lcm.db`、`secrets/` 與 `manifest.json` |

## 備份

**LCM 自己的狀態。** 伺服器每天備份自己一次（最後一份已有 23 小時時，保留清理迴圈就會做一份）：`VACUUM INTO` 在 LCM 執行時寫出 `lcm.db` 的一致副本，secrets 目錄中可讀的 secret 檔案會複製到它旁邊，而 `manifest.json` 記錄 schema 與每個檔案的 SHA-256。它以 `lcm` 帳號、不帶特權執行，所以沒有 deploy 元件時也能運作。備份放在 `<data dir>/backups/<id>/`（0700），最近 `LCM_SELF_BACKUP_KEEP` 天（預設 7；0 代表關閉）中每一天最新的一份會保留，每一份都是資源 `lcm` 的一筆紀錄（`GET /api/v1/resources/lcm/backups`，種類 `self`），所以 console 會顯示最後一次是什麼時候做的。它們與資料庫位於同一個磁碟：能防止資料庫損毀或被錯誤地改動，但無法防止磁碟遺失。為此請把目錄複製到別處。還原方式：停止 LCM，用備份集中的副本取代 `lcm.db`（移除 `lcm.db-wal` 與 `lcm.db-shm`），需要時還原 `secrets/`，然後啟動相符的二進位檔。LCM 絕不自己還原自己。被輪替過的 secret，在輪替之前做的副本中仍然可讀，最長 `LCM_SELF_BACKUP_KEEP` 天：輪替之後，若舊的值不可留存，請刪除較舊的備份（或等待）。

**手動。** 資料庫以 WAL 模式執行，所以請用 SQLite 複製它，而不是 `cp`：

```sh
sudo -u lcm sqlite3 /var/lib/lcm/lcm.db ".backup '/var/backups/lcm/lcm-$(date +%F).db'"
# or, without the sqlite3 CLI, stop LCM and copy lcm.db together with its -wal file
sudo tar -C /var/lib/lcm -czf /var/backups/lcm/secrets-$(date +%F).tgz secrets calendars
```

請另外備份 `secrets/`，並比資料庫更小心地保存它。也要保存相符的二進位檔與主機設定，包括連線檔。一般同版本的還原，是停止 LCM、取代資料庫（移除過時的 `-wal` 與 `-shm` 檔案），然後啟動它。在恢復自動化之前，請先調和 Machine 的操作／維護；資料庫備份可能早於已被接受的作業系統請求。保存在 git config source 中的資源與 policy 可以重建，但 Git 無法重建 runtime 狀態或電源收據。Root helper 的帳本是獨立的：請保存它目前的狀態，絕不要隨控制器備份一起回復它。Schema 的回復依循[升級](#升級)。

## 升級

在選擇升級路徑之前，請比較已安裝與候選的 `lcm storage-schema` 輸出。該指令回報二進位檔的 schema 契約，而不啟動控制器。自動的 [self-install](#self-deploy) 只接受相同的 schema，並在 schema 不同時失敗，同時給出要執行的指令（`make build && sudo bin/lcm host upgrade`）。啟動時的 migration 只能向前，所以 migration 之後只回復二進位檔是不安全的。

### `lcm host upgrade`

```sh
make build && sudo bin/lcm host upgrade --check   # preflight and plan, changes nothing
sudo bin/lcm host upgrade
```

請以 root 身分，從經過審查的 checkout 的建置結果執行它，與 `host apply` 一樣（self-deploy 的二進位檔會被拒絕）。在 SSH 上時，請在 `tmux` 或 `systemd-run --scope` 中執行：它會在 `SIGHUP`（SSH 斷線）、`SIGINT` 與 `SIGTERM` 時回復，但在被 `SIGKILL` 殺掉時不會。若這段期間可能有 commit 到達，請先暫停 `lcm-auto-deploy`，並事先檢視未解決的 Machine 操作與維護閘門：該指令不會讀取它們。它以 `host apply` 的格式，每個步驟印出一行。

1. **預先檢查**，不做任何變更：root；有效的 `host.json`；已安裝二進位檔的 `version` 與 `storage-schema`（以 `lcm` 執行，嚴格解析）與這份建置結果的（以 `nobody` 從執行中可執行檔的暫存副本，也就是 `host apply` 安裝的那個檔案執行）；資料庫位於已安裝的 schema（由這份建置結果以 `lcm` 唯讀讀取）；`lcm.env` 中沒有設定 `LCM_AUTOMATION`；已取得 self-install 的鎖 `/run/lcm-self-install.lock`（並持有到指令結束；執行中的 self-install 會拒絕升級），且沒有仍在驗證的更新（10 分鐘）；`/var/backups/lcm` 屬於 root；備份集的可用空間（資料庫加上它的 WAL 的兩倍，再加上二進位檔、`/etc/lcm` 與 secret），以及在資料庫旁邊還原的可用空間。它會拒絕較低的 schema（migration 只能向前），以及 commit 比已安裝的二進位檔更舊的建置結果，除非使用 `--allow-older`，並印出兩個版本。Schema 相同時，以 0 結束且不做任何變更：這種情況由 self-deploy 或 `host apply --replace-binary` 安裝。
2. 停止 `lcm.service`，並等到它變成 inactive（60 秒）。
3. 備份到 `/var/backups/lcm/upgrade-<UTC stamp>/`（root，0700）：`database/lcm.db` 與任何 `-wal`/`-shm`（已停止的資料庫的單純複本；這份建置結果沒有線上備份的路徑）、`bin/lcm`（舊的二進位檔；`lcm.prev` 仍屬於 self-install）、`etc-lcm/`（整個 `/etc/lcm`）與 `secrets/`（`lcm.env` 中的 `LCM_SECRETS_DIR`，預設為 `<data dir>/secrets`）。`manifest.json` 記錄兩個版本與 schema、每個檔案的 SHA-256 與大小，以及回復所還原的檔案的原始來源、擁有者與權限。每個檔案都在它的目錄之下開啟，它的大小、權限與擁有者取自已開啟的 descriptor，而且它必須就是最初檢視的那個檔案。複製的結果會與讀到的內容比對，並且在任何檔案之前剩餘空間將少於 8 MiB，或 `/etc/lcm` 或 secret 自預先檢查量測它們以來成長超過 1 MiB 時，複製會停止並移除未完成的備份集。資料庫檔案必須屬於 `lcm`、二進位檔必須屬於 root，在預先檢查時與在已開啟的 descriptor 上都要符合；其他情況都會被拒絕，不會被複製。已存在同名的備份集（一秒內執行兩次）會被拒絕並保持不動；只有本次執行建立的備份集才會被移除。`etc-lcm/` 與 `secrets/` 保留權限但不保留擁有者（手動還原時要設定它們：`lcm` 擁有 secret）；屬於 root 與 `lcm` 以外的擁有者的項目會被拒絕。
4. 把暫存的建置結果安裝為 `/usr/local/bin/lcm`（原子取代）並驗證它。
5. 以自動化關閉的狀態啟動，並等待最多 120 秒，直到 `/api/v1/health` 回報新版本；只有在 systemd 回報 unit 為 `active`、unit 的 control group 中有一個主程序持有每個在 7800 連接埠監聽的 IPv4 socket（透過 `/proc/net/tcp` 與 `/proc/<MainPID>/fd` 找出）、且在回應當下以及一段等於 unit 的 `RestartSec` 加一秒的穩定延遲前後，程序與重新啟動次數（`NRestarts`）相同時，才算數，所以健康檢查連接埠上的另一個程序，或在回應之後立刻結束的程序，都無法通過。Runtime drop-in `/run/systemd/system/lcm.service.d/zz-lcm-upgrade.conf` 只為這次啟動設定 [`LCM_AUTOMATION=off`](README.md#設定)（所以在檢查 migration 期間，中斷的 run、policy trigger、config sync 與 self-deploy 都維持閒置），而指令在啟動之前會檢查 systemd 所載入的、有效的（最後一個）`LCM_AUTOMATION` 是 `off`。透過 API 由管理員發起的動作（手動 run、config sync、生命週期動作）在這次啟動期間仍然可用，所以這段期間沒有人應該使用 console。然後資料庫必須回報新的 storage schema。
6. 寫入升級標記 `/var/lib/lcm/host-upgrade.json`（兩份建置結果的版本、commit 與 schema、時間），屬於 `lcm`，權限 0600：該檔案在它的名稱旁邊以獨占方式建立，透過它的 descriptor 設定擁有者與權限，然後 rename 蓋過該名稱，所以 `lcm` 留在那裡的連結或檔案會被取代，絕不跟隨。它只是記帳：如果無法寫入，升級仍然成功，警告會指出手動記錄部署的指令（`lcm resource action lcm deploy --version <commit>`），而回復會移除該標記。
7. 移除 drop-in，檢查有效的設定不再是 `off`，正常重新啟動（自動化開啟），並以相同的 unit 檢查再次等待健康。這次啟動會讀取標記：當它指名的是這個伺服器正在執行的 commit 時，伺服器會加入一筆歸於系統行為者 `host-upgrade` 的、`lcm` 服務的成功部署（動作 `deploy`，日誌指出兩份建置結果，前一個版本取自 catalog），並移除標記。當最新的成功部署已經就是該 commit 時，不會加入任何東西；屬於另一份建置結果的標記，或讀不了的標記，會被保留並記錄日誌。LCM 因此只記錄 root 指令所證明、以及伺服器自己觀察到的內容，而 `version` 檢查會再次與 catalog 一致。
8. 保留最新的三組 `upgrade-*` 備份集（以及一定包含剛寫入的那一組）；該目錄的其他項目絕不會被動到。

**失敗。** 停止之後的任何錯誤，包括 `Ctrl-C` 或終止訊號，都會回復：在步驟 4 之前，只發生了停止，LCM 會再次啟動；之後，LCM 會被停止（並且必須確認已停止），備份檔案會對照 manifest 驗證，資料庫檔案會被取代（先移除過時的 `-wal` 與 `-shm`），舊的二進位檔會被放回去，然後才啟動舊的二進位檔，並且它必須回報它自己的版本是健康的。舊的二進位檔絕不會在已遷移的資料庫上執行。備份集會保留，並印出它的路徑。如果回復本身失敗（備份無法驗證、無法確認已停止、舊版本不健康），訊息會說 `ROLLBACK FAILED`，主機會保持現狀，等待下面的手動步驟。在步驟 7 之後，新的控制器已經在自動化開啟的狀態下執行過，所以此時回復也會一併丟棄它此後所做的事；恢復執行的 run 的外部效果不會被復原。回復絕不會動 root helper 的帳本（[備份](#備份)）。

結束狀態：0 表示完成或沒有需要升級的內容；1 表示錯誤，包括已完成或已失敗的回復；2 表示用法錯誤；使用 `--check` 且會執行升級時為 3。被殺掉的指令（斷電、`SIGKILL`）可能讓 LCM 保持停止，或讓 drop-in 留在 `/run`：請依手動步驟，從備份集還原（重新開機會移除 drop-in，下一次執行也會移除它）。

升級只安裝二進位檔。當建置結果也變更了內嵌的主機檔案（例如 `self-install` 腳本）時，`lcm host status` 會顯示 `core` 為 `outdated`，直到 `sudo bin/lcm host apply` 安裝它們為止。

### 手動流程

當 `lcm host upgrade` 無法執行時使用它（沒有 `host.json`、特殊的配置、回復失敗）。對會變更 schema 或版本未知的升級：

1. 準備獨立的復原路徑，並停用新舊的自動化，包括 self-deploy、已部署 policy 的 trigger 與 config sync。檢視並保存未解決的 Machine 操作／閘門；舊的二進位檔可能無法辨識它們。不要只依賴新版本的閘門來約束較舊的控制器。
2. 停止 LCM，並使用 [WAL 感知的流程](#備份)取得一份一致的 migration 前資料庫備份，並與確切的舊二進位檔、設定與 secret 配成一組。就地保存獨立的 root helper 收據；不要把較早的帳本還原當作這份備份集的一部分。
3. 手動安裝候選版本，並保留復原用的備份集。為資料目錄啟動一個 `serve` 程序，自動化停用，並在啟用自動化之前，驗證 migration、資料完整性、API 健康、觀測、操作證據與維護閘門。
4. 如果驗證失敗，停止新的控制器，並還原相符的 migration 前資料庫／二進位檔／設定備份集。在操作或閘門仍未解決時，特別是回復到無法解讀它們的版本時，請讓自動化維持停用。在恢復工作之前，先與目前的 helper 收據與獨立的觀測調和。絕不要把舊的二進位檔當作後備，對已遷移的資料庫執行。

回復無法撤銷 helper 已經接受的作業系統重新開機／關機請求。逾時、還原資料庫或較舊的二進位檔都不會取消它。請讓未知的結果維持未驗證，並依 [Machine 復原契約](machines.md#維護與電源請求)要求明確退出維護。

啟動時，LCM 會在寫入與自動化之前，先復原機器與路由器的操作／維護狀態，然後[調和服務狀態](services.md#生命週期狀態與動作)，並在閘門允許的情況下恢復中斷的 policy run。調和每分鐘持續進行；中斷的部署會被記錄下來，而不是被假設為已完成。

### 從舊版升級

一次性版本的流程在 git 歷史中。對來自舊版的主機或資料庫，仍然適用的是：

- 比二進位檔的 schema 更舊的資料庫，會在第一次啟動時遷移，且只能向前：請先備份，並依循[升級](#升級)。會變更 schema 的建置結果需要 `sudo bin/lcm host upgrade`；self-deploy 會拒絕它。
- Migration 0014 把 Service 與 Machine 轉成 `lcm/v2` [資源](resources.md)；機器保留它們的 ID，所以 helper 的 `controllerID` 與 `LCM_SECURITY_MACHINE_ID` 仍然有效。當 Service 與 Machine 同名，或在同一個名稱下兩者都由 Git 擁有時，它會停止，資料庫保持不變。轉換無法改寫的內容，在該版本仍是它的 policy 或 module 的最新版本期間，每次啟動都會以 `converted document needs review` 記錄；儲存新版本就會結束該警告，`lcm validate` 會檢查它。
- Migration 0015 把服務的 `source.repo` 與 `source.remote` 換成 `source.url`，取自每個 checkout 的 git 設定。當目前的 `source.repo` 不是 `<data dir>/work/<name>`、checkout 或 remote 無法讀取，或 URL 帶有憑證、是相對路徑或指向 `<data dir>/work/` 之下時，它會停止並讓 schema 保持不變，而 `lcm serve` 會印出每個問題與它的修正方式。
- 仍含有 `lcm/v1` 文件，或帶有 `source.repo`/`source.remote` 的服務文件的 config source，不會被同步；請以 `lcm convert` 轉換（[policy-as-code](policies.md#policy-as-code)）。
- `LCM_ALERT_SERVICE_LABELS` 在啟動時會被拒絕，並附上指出 `LCM_ALERT_RESOURCE_LABELS` 的訊息。
- 帶有 `instances`、`groups`、`after`、`wants` 或 `backup.tools` 的授權，需要目前建置結果的固定版本 helper：請先執行 `sudo bin/lcm host apply`（[先更新固定版本的 helper](#服務授權)）。

### 路由器連線

要管理[路由器](resources.md#路由器)，請把它的 web 密碼存成 secret（例如 `/var/lib/lcm/secrets/home-router-password`，屬於 `lcm`，權限 0600），寫好連線檔（例如 `/etc/lcm/connections.yaml`，`root:lcm 0640`，屬於 root 且位於屬於 root 的目錄中，並在 `allowResources` 中列出該路由器），在 `/etc/lcm/lcm.env` 中設定 `LCM_CONNECTIONS_FILE`，並重新啟動 LCM。錯誤的檔案或無法解析的 secret 會讓啟動停止；請檢查 `journalctl -u lcm`。以 `namei -l` 檢查該檔案與它上面的目錄，並以 `sudo find /var/lib/lcm/secrets -mindepth 1 \( ! -type f -o -perm /077 \) -ls` 列出不是權限 0600 的一般檔案的 secret 檔案。然後套用路由器文件。

## 資源使用量

目標是常駐記憶體低於 50 MB；`LCM_MEMORY_LIMIT` 與 `LCM_PPROF_LISTEN` 在[設定](README.md#設定)中。那裡的保留設定透過每小時的工作限制資料庫的大小，它以有界的批次清理；清理會釋出 page 供重複使用，但不會縮小 `lcm.db`。機器與路由器歷史的每個資源上限在 [machines.md](machines.md#事件缺口與歷史)；特權 helper 的帳本有它自己的容量限制（[上方](#本機-machine-電源-helper)）。

## 遠端存取

LCM 提供的是純 HTTP。若要從 localhost 之外存取，請在前面放一個終止 TLS 的 reverse proxy（nginx、Caddy），讓 LCM 保持在 `127.0.0.1`，並設定 `LCM_COOKIE_SECURE=true`。登入的速率限制以每個用戶端位址計算失敗次數；在 proxy 之後，每個用戶端都帶著 proxy 的位址，所以一個用戶端可能把全部的人鎖在外面。當 proxy 設定 `X-Forwarded-For`（取代或附加在用戶端提供的值之後）時，請把 `LCM_TRUSTED_PROXIES` 設為它的位址，例如本機 proxy 用 `127.0.0.1/32,::1/128`。事件串流（`/api/v1/events`）需要在 proxy 中關閉回應緩衝。

要監看 proxy 的憑證，請為某個資源加上 [`tls` 檢查](services.md#健康檢查)（剩餘天數與 `notAfter` 會顯示在它的訊息中），並且為了收到通知，實例化 `cert-expiry` [範本](policies.md#範本)。它以無特權的身分連線，也不會續期任何東西。

## 資安 console 主機控制

console 的主機控制（incident 處理、通知設定、主機檢查）需要選用的[資安元件](security.md#主機元件)，`lcm host apply` 會像其他元件一樣，從經過審查的建置結果安裝、接管並升級它。它們的語意，以及安裝之後如何驗證該元件，見 [security.md](security.md#資安-console-與操作控制)。
