[English](../migration.md) | 繁體中文

# 搬移主機

說明如何把既有的 LCM 主機連同它被管理的服務搬到另一台機器。這個流程由已有文件的指令組成；LCM 不會自動化搬移。要安裝全新的機器而不搬移任何東西，請見 [install.md](install.md)；單一主機的備份與升級見 [operations.md](operations.md)。

範例以 `example.org` 作為網域、`<svc>` 作為被管理的服務、`alice` 作為 operator。

## 什麼放在哪裡

| 項目 | 位置 | 如何搬移 |
|---|---|---|
| LCM 狀態、機密、行事曆、agent CA | `/var/lib/lcm/{lcm.db,secrets,calendars}`，以及啟用 [agent channel](operations.md#agent-channel) 時的 `agent-ca` | 從已停止的 controller 複製。`/var/lib/lcm/backups` 中每天的自動備份是備援 |
| 主機設定 | `/etc/lcm/host.json` | 複製後檢查：operator、工具鏈路徑、埠與 `ingress.listen` 位址都與主機相關 |
| 伺服器設定、連線檔案 | `/etc/lcm/lcm.env`、`LCM_CONNECTIONS_FILE` 所指的檔案 | 複製你手動修改過的設定。連線檔案維持由 root 擁有，並位於 root 擁有的目錄中（[resources.md](resources.md#連線)） |
| 服務機密 | `/etc/<svc>/env`、`<instance>.env`、`backup.env` | 以 root 手動複製（root:`<svc>` 0640；`backup.env` 為 root:root 0600）。它們不在任何備份集中 |
| 服務資料 | `/var/lib/<svc>` | 透過文件所宣告來源的 typed backup 備份集搬移。沒有宣告的內容會遺失 |
| 備份集 | `<backup.dir>/<svc>/<id>/` | 以 root 原封不動複製（目錄結構） |
| 憑證 | `/etc/letsencrypt` | 保留擁有者與連結複製（`tar --numeric-owner`），或重新簽發 |

不複製的內容：

- `/var/lib/lcm/{work,cache,backups}`：建置 checkout 會重新 fetch，快取會重新填滿。自動備份留在舊主機上。
- `/var/lib/lcm-deploy`、`/var/lib/lcm-machine-power`、`/var/lib/workstation-security`、`/var/lib/lcm-ingress` 與 `/opt/<svc>` 不可搬移。Helper 的 ledger、收據與安全基準屬於單一主機，絕不複製。Release 來自部署，路由選項來自 `apply-route`。

## 開始之前

- 從舊主機執行的同一個 commit 安裝新主機，讓儲存結構相同（[operations.md](operations.md#升級)）。
- 選擇一個安靜的時段，並事先調低網域的 DNS TTL。
- 服務的儲存庫，必須能由新主機的 `lcm` 帳號以相同的 URL 存取。本機的開發儲存庫會被複製，並由 `lcm` 擁有（[services.md](services.md#來源)）。
- 在新主機上規劃一個只有 root 能用的暫存目錄，例如 `/root/move`，以及一個可信任的複製管道。
- 絕不要讓兩個開啟自動化的 controller 同時對同一批服務、儲存庫或網域運作。

## 步驟

編號在下面各組之間是連續的；「步驟 5」永遠指同一個步驟。

### 舊主機：凍結並備份

1. 暫停每個已部署的 policy，讓這段期間不會有任何部署或重新啟動：`lcm policy pause <policy>`。進行中的 run 會繼續執行，所以請等它們完成。
2. 記下每個服務正在執行的 commit（console 的部署頁面，或 `lcm get resources <svc> -o json`，欄位 `service.deployedVersion`），並記下 `lcm version` 以及 `lcm storage-schema`。
3. 對每個服務，先停止再備份：

   ```sh
   lcm resource action <svc> stop --wait --acknowledge-impact
   lcm resource action <svc> backup --wait
   lcm get backups <svc>
   ```

   先停止服務，可讓各來源的備份集彼此一致。在新備份集的列表中，`restorable` 必須是 `true`。
4. 透過可信任的管道，把 `/etc/<svc>/*.env`、`host.json`、`lcm.env` 與連線檔案複製到新主機的暫存目錄。以 root 複製備份集：

   ```sh
   sudo tar -C /var/backups/lcm-services --numeric-owner -cf - <svc>/<id> \
     | ssh new-host 'sudo install -d -m 0700 /var/backups/lcm-services /var/backups/lcm-services/<svc> \
       && sudo tar -C /var/backups/lcm-services -xpf - --numeric-owner'
   ```

   新主機還沒有備份目錄，而 `tar` 會以權限 0755 建立缺少的 `<svc>` 目錄，helper 會拒絕這種目錄（`must be accessible by root only`）。`install -d` 會把兩者都建立為 root 0700，這也是 `host apply` 對既有 `backup.dir` 所要求的權限。之後備份集目錄必須是 root 0700，檔案為 root 0600，且 `manifest.json` 不變。
5. 用 `sudo systemctl stop lcm.service` 停止 LCM。用 `tar --numeric-owner` 或 `rsync`，把 `lcm.db` 連同任何 `-wal` 與 `-shm` 檔案（正常停止後不會有），以及 `secrets/`、`calendars/` 與 `agent-ca/`（存在時），複製到新主機上只有 root 能用的（0700）暫存目錄。不要重新啟動舊的 LCM：這是回復點。

### 新主機：安裝

6. 執行[安裝新主機](install.md#安裝新主機)的步驟 1 到 3，但有這些差異：
   - 不用 `host init`，而是建立 `/etc/lcm`（root:root 0755），並以 root:root 0644 把複製來的 `host.json` 安裝到那裡，然後檢查它。`host init` 絕不會取代既有的檔案。它的 `services` 授權由 `host apply` 套用。
   - 從舊主機執行的 commit 建置。暫時讓 `components.security` 保持 `null`。
   - 如果檔案啟用了 `components.ingress`，請在這次 `apply` 之前複製 `/etc/letsencrypt`（步驟 10），讓它重複使用該憑證。
   - `host apply` 只在 `/etc/lcm/lcm.env` 不存在時才寫入它。加入你手動修改過的設定（與複製來的檔案比對），並在那裡設定 `LCM_AUTOMATION=off`，然後執行 `sudo systemctl restart lcm.service`。在步驟 12 之前不會執行任何 policy 或 trigger；API 與 CLI 動作仍可運作。
   - `apply` 期間詢問的管理員密碼，會被步驟 7 的還原取代。

### 新主機：還原狀態

7. 還原 LCM 的狀態：
   1. 停止 `lcm.service`。
   2. 用暫存目錄中的內容取代 `lcm.db`（並移除過時的 `-wal` 與 `-shm` 檔案）、`secrets/`、`calendars/` 與 `agent-ca/`。
   3. 用 `chown -R lcm:lcm` 把擁有者設為新主機的 `lcm` 帳號。各主機的使用者 ID 不同，所以不要用 `--same-owner` 解壓。檔案使用權限 0600，目錄使用 0700。
   4. 啟動 LCM。

   還原之後，舊的管理員帳號與 token 會生效。步驟 6 建立的 token 檔案 `~alice/.config/lcm/token` 則不會，所以請建立新的：

   ```sh
   (umask 077; sudo -u lcm /usr/local/bin/lcm token create --name cli --data-dir /var/lib/lcm > ~/.config/lcm/token)
   ```

### 新主機：接受裝置身分

8. 還原後的機器資源保留舊主機的裝置身分，它會顯示為 `changed`，並阻擋已驗證的控制（[machines.md](machines.md#設備身分變更)）。
   1. 等待新主機的第一次觀測：`lcm resource observe <name>`。`machine.status.identity` 顯示 `changed`。
   2. 接受新的身分：

      ```sh
      lcm resource rebind-identity <name> --reason "host moved" --confirm <name>
      ```

      這個指令會顯示計畫並詢問；沒有終端機時請加上 `--yes`。

   重新綁定後的資源保留它的 ID 與歷史，所以 `components.security.machineId` 與 helper 的 `controllerID` 仍然有效。從舊主機留下、仍未結束的操作，在它們無法再執行動作時，會以未驗證的狀態關閉；如果其中還有可以執行動作的操作，rebind 指令會被拒絕。

### 新主機：還原服務

9. 一次還原一個服務：
   1. 把服務機密複製到位，並建立空的資料庫與使用者。
   2. 部署步驟 2 記下的 commit，這會建立帳號、unit 與 release：`lcm resource action <svc> deploy --version <commit> --wait`。
   3. 還原資料：`lcm resource action <svc> restore --backup-id <id> --wait`。省略 `--backup-id` 時使用最新的備份集。`lcm get backups <svc>` 會列出複製過來的備份集，而 helper 會依 manifest 驗證每個產出物。MongoDB 使用者只有在使用 `--restore-users --confirm <svc>` 時才會還原（[host-components.md](host-components.md#deploy-helper)）。
   4. 把路由選項送到 ingress：`lcm resource action <svc> apply-route`。

### 新主機：Ingress 與憑證

10. 如果啟用了 ingress：
    - 在第一次含有 `components.ingress` 的 `host apply` 之前，先複製 `/etc/letsencrypt`；它之後會重複使用該憑證。否則請先切換 DNS，再執行 `sudo bin/lcm host cert issue`。
    - 把 `ingress.listen` 設為這台主機的位址。
    - 切換之前先檢查站台：`curl --resolve example.org:443:203.0.113.10 https://example.org/<svc>/`。

### 新主機：資安元件與電源 helper

11. 若使用資安元件，把 `components.security.machineId` 設為複製來的 `host.json` 中的機器 ID（步驟 8 不會變更它），並執行 `sudo bin/lcm host apply`。檢視並接受新的基準（[host-components.md](host-components.md#security-component)）。

    至於機器電源，請在這台主機上手動重新設定 ledger 與 `machine-power.json`，並使用相同的 ID 作為 `controllerID`。舊主機的收據不會搬移（[host-components.md](host-components.md#machine-power-helper)）。

### 切換與驗證

12. 把 DNS 切換到新主機並驗證：
    - `sudo bin/lcm host status`。
    - `lcm get resources`（健康、部署）。
    - 透過 HTTPS 的路由。
    - 每個服務的新備份：`lcm resource action <svc> backup --wait`。保留設定只保留每個 UTC 日期最新的一份備份集，所以新的備份會移除同一天複製過來的備份集；舊主機會保留它的副本，直到步驟 13。
    - 管理員登入。

    然後從 `lcm.env` 移除 `LCM_AUTOMATION=off`，重新啟動 LCM，恢復 policy（`lcm policy resume <policy>`），並確認 policy 的執行與先前一致。

### 除役舊主機

13. 讓舊主機維持停止幾天，然後在 LCM 能處理的範圍內讓它除役：
    1. 當 LCM 與 `host.json` 仍存在時，先移除需要它們的東西：`sudo bin/lcm host ingress revert`，並在 `components.security` 為 `null` 時執行 `sudo bin/lcm host apply --remove`。這是一次 `apply`，所以它同時也會讓主機收斂。
    2. 執行 `sudo deploy/uninstall.sh --purge`。它會移除 LCM、它的資料、`/etc/lcm` 與帳號。它不會移除被管理服務的 unit、帳號、`/opt/<svc>` 與 `/var/lib/<svc>`、helper 檔案與 ledger（`/usr/local/libexec/lcm-deploy*`、`/etc/sudoers.d/lcm-deploy`、`/var/lib/lcm-deploy`、`/var/{lib,cache}/lcm-build`、備份目錄），也不會移除 ingress 站台；這些請手動移除。
    3. 把舊節點從 tailnet 移除。
    4. 舊 LCM 的 token（包括 operator 的 seed token）已隨資料庫一起複製。在新主機上撤銷不該再有效的那些：先 `lcm token list`，再 `lcm token revoke <id>`。

## 回復

- **DNS 切換之前。**舊主機除了服務已停止、policy 已暫停之外，沒有任何變動。啟動 `lcm.service`，啟動服務（`lcm resource action <svc> start`），恢復 policy，並停止新主機的 LCM。不會遺失任何東西。
- **DNS 切換之後。**新主機持有較新的資料。在那裡為每個服務做一次備份，把備份集複製回去，並在舊主機上 `restore`（它的 LCM 狀態因此比新主機的更舊）。完成之後才把 DNS 切換回去。

絕不要讓兩個開啟自動化的 controller 同時對同一批服務、儲存庫或網域運作。

## 已知限制

- LCM 不會自動化搬移本身；每個步驟都是明確的指令。
- 路由器連線需要新主機能連到路由器，並且在 LCM 啟動之前就備妥連線檔案（[routers.md](routers.md#連線設定)）。
- 線上備份不是跨資料庫的時間點一致，這就是步驟 3 要先停止服務的原因。
- MongoDB：`MONGODB_URI` 的使用者必須存在於新的 `mongod` 中，並使用相同的密碼，才能還原使用者，而且必須包含在備份集中，因為使用者還原會取代每一個帳號。
