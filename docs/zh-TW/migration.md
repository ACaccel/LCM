[English](../migration.md) | 繁體中文

# 新機器與遷移

兩套以 [operations.md](operations.md) 所記載的指令組成的流程：在全新的機器上安裝 LCM 與主機平台元件，以及把現有的 LCM 主機連同它的 managed 服務搬到另一台機器。範例都是通用的：`example.com` 是網域，`<svc>` 是 managed 服務，`alice` 是營運者。

## 新機器

**前置需求**

| 需要 | 用途 |
|---|---|
| 有 systemd 的 Linux、`sudo`、`git`、`curl`、`make`、`jq`；一個營運者帳號（不是 root） | [安裝](operations.md#安裝) |
| Go 1.26+ 與 Node.js 24 工具鏈，預設在 `~alice/.local/{go,node}` | 建置 LCM，以及複製到 `/opt/lcm/toolchain` 後供 self-deploy 使用 |
| 已登入 Tailscale，並啟用 HTTPS 憑證 | 位於 `https://<node>:9443` 的 console；沒有它 `host apply` 會拒絕（其他部署方式：[沒有 `deploy/` 的主機](operations.md#沒有-deploy-的主機)） |
| `nginx`、`certbot`、指向這台主機的網域 DNS、可連到 80 與 443 連接埠 | [Ingress](operations.md#ingress) |
| `python3`、`apt` 存取權限 | [資安元件](security.md#主機元件)（會安裝 `auditd` 與 `aide`） |
| `pg_dump`/`pg_restore`、`mongodump`/`mongorestore`/`bsondump` | `postgres` 與 `mongodb` 來源的[類型化備份](operations.md#managed-服務備份)；`sqlite` 與 `files` 不需要任何工具 |
| Runtime 目錄（例如一份 Node.js 目錄樹） | managed 服務的 [`runtimes`](operations.md#runtime) |

**流程**

1. 以營運者身分，從經過審查的來源 clone LCM 並執行 `make build`。root 只執行這份建置結果。
2. `sudo bin/lcm host init --operator alice` 會寫入 `/etc/lcm/host.json`（[旗標](operations.md#主機設定)）。依這台主機的需要加上 `--deploy`、`--backup-dir /var/backups/lcm-services`（專屬的目錄）、`--backup-tool NAME=PATH`、`--runtime NAME=DIR`，以及 `--ingress-domain`/`--ingress-email`。其他 ingress 設定（監聽位址、HSTS、網域層級的檔案、要接管的站台）沒有旗標：事後再編輯該檔案（`sudoedit /etc/lcm/host.json`，擁有者為 root，群組不可寫）。先讓 `components.security` 維持 `null`。
3. `sudo bin/lcm host apply --check`，檢視後再執行 `sudo bin/lcm host apply`（或用 `sudo deploy/bootstrap.sh`，兩個步驟一起做）。被詢問時設定 console 的 admin 密碼（沒有終端機時 `apply` 會略過：`sudo -u lcm /usr/local/bin/lcm admin set-password --data-dir /var/lib/lcm`）；`~alice/.config/lcm/token` 會收到第一個 admin token（[apply 做了什麼](operations.md#流程)）。
4. 以營運者身分執行 `deploy/seed.sh`，註冊 self-deploy 的服務與 policy。
5. 把這台主機註冊為[機器](machines.md#註冊與設定)（`lcm apply -f workstation.yaml`），並記下它的不可變 ID（`lcm get resources workstation -o json`，欄位 `id`）。
6. 對每個 managed 服務，以 root 身分：
   1. `sudo bin/lcm host allow <svc> --port 3200 --runtime node24 --route /<svc>/ --check`，之後再不加 `--check` 執行一次（[授權](operations.md#服務授權)、[路由](operations.md#路由)）。
   2. 把它的 secret 放進 `/etc/<svc>/env`（root:`<svc>` 0640，由 `allow` 建立為空檔），實例則放進 `/etc/<svc>/<instance>.env`。Secret 絕不放進文件或備份集。
   3. 為 `postgres` 與 `mongodb` 來源建立空的資料庫與其使用者。
7. 套用 Resource 與 Policy 文件，兩種方式擇一：
   - 在 checkout 中執行 `lcm apply -f <dir>`，或
   - 註冊一個 [config source](policies.md#policy-as-code)（`lcm source add --name <name> --repo <url> --branch main --path lcm`，或 console 的 *設定 > 設定來源*；`lcm source sync <name> --wait` 會立即同步）。LCM 以 `lcm` 帳號 clone，所以私有儲存庫需要該帳號可用的無密碼 SSH 金鑰或 credential helper。
8. 對每個服務執行 `lcm resource action <svc> deploy --wait`；加上 `--version <commit>` 可部署指定的 commit，而不是分支的最新版。第一次部署會寫入 unit、建置並啟動它。
9. Ingress：`sudo bin/lcm host apply --check` 會顯示轉譯後的站台；網域解析到這台主機後，`sudo bin/lcm host cert issue` 會取得第一張憑證（[憑證](operations.md#憑證)）。若要取代手工的 nginx 站台，請依照[切換](operations.md#切換與退回)。
10. 資安元件：把 `components.security.machineId` 設為步驟 5 的 ID，執行 `sudo bin/lcm host apply --check`，再執行 `sudo bin/lcm host apply`。接著檢視主機，並在本機接受 AIDE 基準；`apply` 絕不會代為接受（[基準](security.md#aide-基準)）。其他專案仍在使用的 root 部署工具，請列在 `watch.deploy`（[接管](security.md#安裝接管與升級)）。
11. 驗證：`sudo bin/lcm host status`（元件為 `up to date`；以一般使用者執行時，僅限 root 的檔案會顯示 `unknown`）、`lcm get resources`（服務為 `healthy`）、`curl http://127.0.0.1:7800/api/v1/health`，以及每個 HTTPS 路由。

## 遷移到新機器

### 內容放在哪裡

| 項目 | 位置 | 如何搬移 |
|---|---|---|
| LCM 狀態、secret、calendar | `/var/lib/lcm/{lcm.db,secrets,calendars}` | 從已停止的控制器複製（[備份](operations.md#備份)）；`/var/lib/lcm/backups` 中每日的自身備份是後備 |
| 主機設定 | `/etc/lcm/host.json` | 複製後檢視：營運者、工具鏈路徑、連接埠與 `ingress.listen` 位址都與主機有關 |
| 伺服器設定、連線檔 | `/etc/lcm/lcm.env`、`LCM_CONNECTIONS_FILE` 所指的檔案 | 複製你手動改過的設定；連線檔仍必須屬於 root，且位於屬於 root 的目錄中（[連線](resources.md#連線)） |
| 服務的 secret | `/etc/<svc>/env`、`<instance>.env`、`backup.env` | 以 root 身分手動複製（root:`<svc>` 0640，`backup.env` 為 root:root 0600）。不在任何備份集中 |
| 服務資料 | `/var/lib/<svc>` | 文件所宣告來源的類型化備份集；未宣告的都會遺失 |
| 備份集 | `<backup.dir>/<svc>/<id>/` | 以 root 身分原樣複製（[佈局](operations.md#managed-服務備份)） |
| 憑證 | `/etc/letsencrypt` | 保留擁有者與連結複製（`tar --numeric-owner`），或重新簽發 |
| 不複製 | `/var/lib/lcm/{sources,work,cache,backups}` | config source 的 clone 與建置 checkout 會重新取得，快取會重新填入；自身備份留在舊主機上 |
| 無法移植 | `/var/lib/lcm-deploy`、`/var/lib/lcm-machine-power`、`/var/lib/workstation-security`、`/var/lib/lcm-ingress`、`/opt/<svc>` | helper 的帳本、收據與資安基準屬於單一主機，絕不複製。Release 來自 deploy，route 選項來自 `apply-route` |

### 步驟

選擇一段安靜的時段，並事先調低網域的 DNS TTL。

**舊主機：凍結並備份**

1. 暫停每個已部署的 policy，讓這段期間沒有任何部署或重新啟動：`lcm policy pause <policy>`（進行中的 run 會繼續，所以要等它們結束）。
2. 記下每個服務正在執行的 commit（console 的部署紀錄，或 `lcm get resources <svc> -o json`，欄位 `service.deployedVersion`），以及 `lcm version` 與 `lcm storage-schema`。
3. 對每個服務：`lcm resource action <svc> stop --wait --acknowledge-impact`，然後 `lcm resource action <svc> backup --wait`。服務停止後，各來源的備份集才會一致。用 `lcm get backups <svc>` 檢查新的備份集（`restorable` 為 `true`）。
4. 透過你信任的管道，把 `/etc/<svc>/*.env`、`host.json`、`lcm.env` 與連線檔複製到新主機上僅限 root 的暫存目錄（例如 `/root/move`），並以 root 身分複製備份集，例如：

   ```sh
   sudo tar -C /var/backups/lcm-services --numeric-owner -cf - <svc>/<id> | ssh new-host 'sudo install -d -m 0700 /var/backups/lcm-services /var/backups/lcm-services/<svc> && sudo tar -C /var/backups/lcm-services -xpf - --numeric-owner'
   ```

   新主機還沒有備份目錄，而 `tar` 會以 0755 的權限建立缺少的 `<svc>` 目錄，helper 會拒絕這種權限（`must be accessible by root only`）；`install -d` 會把兩者都建為 root 0700，這是 `host apply` 對既有 `backup.dir` 的要求。之後，備份集目錄必須是 root 0700，檔案是 root 0600，且 `manifest.json` 未被更動。
5. 停止 LCM（`sudo systemctl stop lcm.service`），並把 `lcm.db`（連同任何 `-wal`/`-shm`；正常停止後不會有）、`secrets/` 與 `calendars/` 用 `tar --numeric-owner` 或 `rsync` 複製到新主機上僅限 root（0700）的暫存目錄。不要重新啟動它：這是回復點（見下方）。

**新主機：安裝**

6. 執行[新機器](#新機器)流程的步驟 1 到 3，但不要執行 `host init`，而是建立 `/etc/lcm`（root:root 0755），並以 root:root 0644 把複製過來的 `host.json` 裝在那裡，然後檢視它（`host init` 絕不取代既有檔案）；它的 `services` 授權由 `host apply` 套用。從舊主機執行的那個 commit 建置，讓 storage schema 相同，並先讓 `components.security` 維持 `null`。`host apply` 只在 `/etc/lcm/lcm.env` 不存在時才寫入它：加入你手動改過的設定（與複製過來的檔案比對），並在其中設定 `LCM_AUTOMATION=off`，然後 `sudo systemctl restart lcm.service`，讓步驟 12 之前不會執行任何 policy、trigger 或 config sync（API 與 CLI 動作仍可使用）。`apply` 期間詢問的 admin 密碼會被還原的內容取代。服務與 config source 的儲存庫，必須能以相同的 URL 讓新主機的 `lcm` 帳號存取（本機的開發用儲存庫會被複製並由 `lcm` 擁有，[來源](services.md#來源)）。
7. 還原 LCM 的狀態：停止 `lcm.service`，用暫存目錄中的內容取代 `lcm.db`（移除過時的 `-wal`/`-shm`）、`secrets/` 與 `calendars/`，把擁有者設為新主機的 `lcm` 帳號（`chown -R lcm:lcm`；各主機的使用者 ID 不同，所以不要用 `--same-owner` 解開），檔案權限 0600、目錄權限 0700，然後啟動 LCM。舊的 admin 帳號與 token 現在可用；步驟 3 的 `~alice/.config/lcm/token` 則不適用，所以請建立新的：`(umask 077; sudo -u lcm /usr/local/bin/lcm token create --name cli --data-dir /var/lib/lcm > ~/.config/lcm/token)`。
8. 接受新的裝置身分。還原的機器資源保留舊主機的裝置身分，它會顯示為 `changed`，並阻擋已驗證的控制（[身分](machines.md#裝置身分變更)）。新主機的第一次觀測完成後（`lcm resource observe <name>`；`machine.status.identity` 顯示 `changed`），執行 `lcm resource rebind-identity <name> --reason "host moved" --confirm <name>`（它會顯示計畫並詢問；沒有終端機時加上 `--yes`）。資源保留它的 ID、歷史與 Git 擁有權，所以 `components.security.machineId` 與 helper 的 `controllerID` 仍然有效。舊主機留下、仍未完成的操作，在不可能再動作時會以未驗證的狀態關閉；若有任何一個仍可能動作，該指令會被拒絕。
9. 逐一還原服務：
   1. 把服務的 secret 複製到位，並建立空的資料庫與使用者。
   2. 以步驟 2 記下的 commit 執行 `lcm resource action <svc> deploy --version <commit> --wait`，建立帳號、unit 與 release。
   3. `lcm resource action <svc> restore --backup-id <id> --wait`（省略時使用最新的備份集）；`lcm get backups <svc>` 會列出複製過來的備份集，helper 會對照 manifest 驗證每個 artifact。MongoDB 使用者只有在加上 `--restore-users --confirm <svc>` 時才會還原（[規則](operations.md#managed-服務備份)）。
   4. `lcm resource action <svc> apply-route` 把 route 選項送到 ingress。
10. Ingress 與憑證：在第一次執行含有 `components.ingress` 的 `host apply` 之前先複製 `/etc/letsencrypt`（它之後會重複使用該憑證），或先切換 DNS 再執行 `sudo bin/lcm host cert issue`。把 `ingress.listen` 設為這台主機的位址。切換之前先檢查站台：`curl --resolve example.com:443:203.0.113.10 https://example.com/<svc>/`。
11. 資安元件與電源 helper：把 `components.security.machineId` 設為複製過來的 `host.json` 的機器 ID（步驟 8 並未改變它），並執行 `sudo bin/lcm host apply`；檢視並接受新的基準（[資安](security.md#aide-基準)）。若要使用機器電源，請在這台主機上手動重新佈建帳本與 `machine-power.json`，並以相同的 ID 作為 `controllerID`（[helper](operations.md#本機-machine-電源-helper)）；舊主機的收據不會跟著搬移。

**切換與驗證**

12. 把 DNS 切換到新主機。驗證：`sudo bin/lcm host status`、`lcm get resources`（健康狀態、部署）、HTTPS 路由、每個服務的新備份（`lcm resource action <svc> backup --wait`）、admin 登入。保留清理只會保留每個 UTC 日期最新的備份集，所以這次備份會移除同一天複製過來的備份集：舊主機在步驟 13 之前保留它的副本。接著移除 `LCM_AUTOMATION=off`，重新啟動 LCM，恢復 policy（`lcm policy resume <policy>`），並確認 config sync 沒有衝突地執行。
13. 讓舊主機維持停止幾天。之後再把它除役，就 LCM 而言：先趁 `/etc/lcm/host.json` 與 LCM 還在時，移除需要它們的東西：`sudo bin/lcm host ingress revert`，並在 `components.security` 為 `null` 時執行 `sudo bin/lcm host apply --remove`（這是一次 `apply`，所以也會讓主機收斂）。然後 `sudo deploy/uninstall.sh --purge` 會移除 LCM、它的資料、`/etc/lcm` 與帳號，但不會移除 managed 服務的 unit、帳號、`/opt/<svc>`、`/var/lib/<svc>`、helper 檔案與帳本（`/usr/local/libexec/lcm-deploy*`、`/etc/sudoers.d/lcm-deploy`、`/var/lib/lcm-deploy`、`/var/{lib,cache}/lcm-build`、備份目錄），也不會移除 ingress 站台；這些請手動移除。把舊節點從 tailnet 移除。舊 LCM 的 token（包括營運者的 seed token）已隨資料庫複製過去：請在新主機上撤銷不該再有效的那些（`lcm token list`、`lcm token revoke <id>`）。

### 回復

- **DNS 切換之前**：舊主機除了服務已停止、policy 已暫停之外，沒有任何改變。啟動 `lcm.service`，啟動服務（`lcm resource action <svc> start`），恢復 policy，並停止新主機的 LCM。不會遺失任何東西。
- **DNS 切換之後**：新主機持有較新的資料。在新主機上為每個服務做一次備份，把備份集複製回去，並在舊主機上 `restore`（這時它的 LCM 狀態比新主機的舊）。完成之後才把 DNS 切回去。
- 絕不要讓兩個控制器同時開著自動化，對同一批服務、儲存庫或網域運作。

## 已知限制

- 路由器連線需要新主機能連到路由器，且連線檔在 LCM 啟動之前就已就位（[路由器連線](operations.md#路由器連線)）。
- LCM 不會自動化搬遷本身；上面的每個步驟都是明確的指令。
- MongoDB：`MONGODB_URI` 的使用者必須在還原使用者之前，就以相同的密碼存在於新的 `mongod` 中，並且必須在備份集裡，因為還原使用者會取代每一個帳號。線上備份無法跨資料庫達到同一時間點，這就是步驟 3 要先停止服務的原因。
