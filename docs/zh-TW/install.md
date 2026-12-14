[English](../install.md) | 繁體中文

# 安裝

說明如何在主機上安裝 LCM、用 `lcm host apply` 讓主機保持在最新狀態、讓其他機器加入，以及如何移除。已安裝主機的日常維運見 [operations.md](operations.md)，選用的 root 元件見 [host-components.md](host-components.md)，把既有主機搬到另一台機器見 [migration.md](migration.md)。若想在自己的機器上試用 LCM、不做主機安裝，請看[快速開始](../../README.md#quick-start)。

範例以 `alice` 作為 operator 帳號、`example.org` 作為網域、`<svc>` 作為被管理的服務。

## 概觀

Tailscale 是選用的。標準安裝透過 `tailscale serve` 把 console 發布在 tailnet 上。加上 `--no-tailscale` 的安裝不會裝任何 proxy：console 維持在 `127.0.0.1:7800`，如何連到它（SSH tunnel、自己的 reverse proxy、[ingress 元件](host-components.md#ingress)）由你決定，見[遠端存取](#遠端存取)。Tailscale 只決定誰能連到 console：遠端機器沒有它也能透過 [agent channel](operations.md#agent-channel) 回報給 LCM。

`lcm host apply` 會在 systemd 主機上安裝 LCM；除非主機設定沒有 `tailscale` 項目，否則以 `tailscale serve` 發布 console，之後由 LCM 自己從 `main` 部署自己。它安裝內嵌在二進位檔中的主機檔案（也就是 [`deploy/`](../../deploy/) 中經過審查的檔案），依據 root 擁有的[主機設定](#主機設定)執行，並且可以隨時重新執行。

LCM 以無特權的系統帳號 `lcm` 執行。標準安裝只授予該帳號一個 root 指令：[`self-install`](#self-deploy)。

### 選用元件

有四個元件預設關閉，要在主機設定中開啟。每個元件分別在 [host-components.md](host-components.md) 或 [security.md](security.md) 說明。

| 元件 | 主機設定 | 說明文件 |
|---|---|---|
| 機器電源 helper | `components.machinePower` | [host-components.md](host-components.md#machine-power-helper) |
| 資安元件 | `components.security` | [host-components.md](host-components.md#security-component)，行為見 [security.md](security.md) |
| Deploy helper（被管理的服務、服務備份） | `components.deploy`、`runtimes`、`backup`、`services` | [host-components.md](host-components.md#deploy-helper) |
| nginx ingress | `components.ingress` | [host-components.md](host-components.md#ingress) |

### 前置需求

- 使用 systemd 的 Linux，以及 `sudo`、`git`、`curl`、`make` 和 `jq`（`seed.sh` 與 `--ts-host` 會用到）。選用元件假設主機屬於 Debian 或 Ubuntu 系列：ingress 站台沿用 Debian 的 nginx 配置（`sites-available` 與 `sites-enabled`），資安元件則用 `apt-get` 安裝套件。
- 一個非 root 的 operator 帳號。
- Go 1.26+ 與 Node.js 24 工具鏈，預設放在 operator 的 `~/.local/{go,node}`。它們用來建置 LCM，並複製到 `/opt/lcm/toolchain` 供 self-deploy 使用。
- Tailscale，已登入並啟用 HTTPS 憑證（使用 `--no-tailscale` 安裝時不需要）：console 透過 `tailscale serve` 發布，主機設定有 `tailscale` 項目時，沒有 `tailscale` 指令的話 `host apply` 會拒絕執行。沒有 Tailscale 就沒有 proxy，也沒有 tailnet 名稱。
- 一個公開的儲存庫作為部署來源（`repository` 鍵，見 [Self-deploy](#self-deploy)）：clone 與 CI 檢查都不使用憑證。

只有選用元件才需要：

| 元件 | 需求 |
|---|---|
| Ingress | `nginx`、`certbot`、指向這台主機的網域 DNS，以及可連線的 80 與 443 埠 |
| 資安元件 | `python3` 與 `apt` 存取權（它會安裝 `auditd` 和 `aide`） |
| Deploy helper、typed backup | `postgres` 與 `mongodb` 來源需要 `pg_dump`/`pg_restore` 與 `mongodump`/`mongorestore`/`bsondump`（`sqlite` 與 `files` 不需要任何工具）；被管理服務的 `runtimes` 需要 runtime 目錄（例如 Node.js 目錄樹） |

## 最小安裝

這是到達可執行的 console 的最短路徑：有 self-deploy，沒有任何選用元件。需要[前置需求](#前置需求)，但不需要其中標明只有選用元件才需要的項目。

1. 以 operator 身分建置。從經過審查的來源 clone LCM，並執行 `make build`。
2. 以 root 安裝：

   ```sh
   sudo deploy/bootstrap.sh
   ```

   第一次執行時，它會以預設值寫入[主機設定](#主機設定)（`lcm host init`，operator 取自 `$SUDO_USER`），再安裝所有內容（`lcm host apply`）。加上 `--no-tailscale` 可以不用 Tailscale 安裝。先加 `--check` 可以看會有哪些變更。`host apply` 會在變更任何東西之前先驗證全部內容；驗證出錯時不會變更任何東西。`apply` 做了哪些事，列在[host apply 做了什麼](#host-apply-做了什麼)。
3. 在 `apply` 詢問時設定 console 的管理員密碼，並記下第一個 API token 的位置（見[首次登入](#首次登入)）。
4. 以 operator 身分建立 self-deploy 服務與 policy 的初始資料：

   ```sh
   deploy/seed.sh
   ```

   它從主機設定讀取 `repository`，套用 self-deploy 服務與 policy，並記錄第一次部署；細節見[安裝新主機](#安裝新主機)的步驟 5。
5. 開啟 `https://<host>:9443`（`<host>` 是這個節點的 tailnet 名稱），以 `admin` 登入。沒有 Tailscale 時，console 是主機本身的 `http://127.0.0.1:7800`，例如透過 `ssh -L 7800:127.0.0.1:7800 <host>`。
6. 驗證：`sudo bin/lcm host status` 中每個元件都顯示 `up to date`，`curl http://127.0.0.1:7800/api/v1/health` 回傳 `{"status":"ok",...}`。

此時 console 只列出 LCM 自己。接著依[安裝新主機](#安裝新主機)加入這台機器、被管理的服務與選用元件。

## 安裝新主機

從全新的機器到可運作的 console 的完整流程，包含 self-deploy 服務、選用元件與被管理的服務。步驟 1 到 5 就是[最小安裝](#最小安裝)，只是 `host init` 另外執行，以便帶入旗標；步驟 6 到 11 會註冊機器、部署服務並安裝選用元件，用不到的請略過。每個步驟都註明該用哪個帳號執行；root 只執行經過審查的 checkout 所建置的版本（見[重新執行與檢查](#重新執行與檢查)）。

1. 以 operator 身分建置。從經過審查的來源 clone LCM，並執行 `make build`。
2. 以 root 寫入主機設定：

   ```sh
   sudo bin/lcm host init --operator alice
   ```

   依主機需求加上 `--deploy`、`--backup-dir /var/backups/lcm-services`、`--backup-tool NAME=PATH`、`--runtime NAME=DIR` 與 `--ingress-domain`/`--ingress-email`（見 [Key](#key)）；每個旗標只用於它所指的選用元件。其他 ingress 設定之後用 `sudoedit /etc/lcm/host.json` 編輯。在步驟 10 之前，`components.security` 保持 `null`。檢查這份檔案。

3. 先檢查會有哪些變更，再安裝：

   ```sh
   sudo bin/lcm host apply --check
   sudo bin/lcm host apply
   ```

   `sudo deploy/bootstrap.sh` 會一次完成步驟 2 與 3，但只接受預設值或它列出的旗標（`--help`）。`host apply` 會在變更任何東西之前先驗證全部內容；驗證出錯時不會變更任何東西，請修正 `host.json` 後重新執行。`apply` 做了哪些事，列在[host apply 做了什麼](#host-apply-做了什麼)。

4. 在 `apply` 詢問時設定 console 的管理員密碼，並記下第一個 API token 的位置（見[首次登入](#首次登入)）。
5. 以 operator 身分建立 self-deploy 服務與 policy 的初始資料：

   ```sh
   deploy/seed.sh
   ```

   它會從主機設定（`LCM_HOST_CONFIG`，預設 `/etc/lcm/host.json`）讀取 `repository`，缺少或無效時會在變更任何東西之前停止。它會套用本機清單中選用的[僅監控服務](#僅監控服務)，套用 self-deploy 服務 [`deploy/lcm-self.service.yaml`](../../deploy/lcm-self.service.yaml)，在還沒有部署紀錄時記錄該儲存庫目前 `main` 的第一次部署（回復需要這筆紀錄），並套用 policy [`deploy/lcm-auto-deploy.yaml`](../../deploy/lcm-auto-deploy.yaml)。

   兩份文件都以代入儲存庫後的渲染副本套用；追蹤中的檔案不會變動。除非你設定通知，否則這個 policy 不會傳送任何通知（見 [self-deploy 通知](#self-deploy-通知)）。`seed.sh` 可以重複執行；沒有變動的文件會維持不變。LCM 自己資料庫的備份不需要 seed 步驟：伺服器在第一次啟動時自行部署 policy `lcm-backup`（[operations.md](operations.md#自動備份)）。

步驟 6 到 11 會加入機器、服務與選用元件。

6. 用 `lcm apply -f workstation.yaml` 把這台主機註冊為機器（見 [machines.md](machines.md#註冊與設定)），並記下它的 immutable ID：`lcm get resources workstation -o json`，欄位 `id`。
7. 對每個被管理的服務（需要 deploy helper），以 root 授權並放好它的機密：
   1. `sudo bin/lcm host allow <svc> --port 3200 --runtime node24 --route /<svc>/ --check`，接著執行不帶 `--check` 的同一個指令（授權與路由；見 [host-components.md](host-components.md#deploy-helper)）。
   2. 把服務的機密放進 `/etc/<svc>/env`（root:`<svc>` 0640，由 `allow` 建立為空檔），實例的機密放進 `/etc/<svc>/<instance>.env`。機密絕不放進文件或備份集。
   3. 為 `postgres` 與 `mongodb` 來源建立空的資料庫與其使用者。

8. 套用 Resource 與 Policy 文件。從 checkout 執行 `lcm apply -f <dir>`。
9. 部署每個服務：`lcm resource action <svc> deploy --wait`。加上 `--version <commit>` 可以部署指定的 commit，而不是 branch 的最新版。第一次部署會寫入 unit、建置並啟動它。
10. 選用元件：
    - Ingress：用 `sudo bin/lcm host apply --check` 檢查產生的站台。網域解析到這台主機之後，用 `sudo bin/lcm host cert issue` 取得第一張憑證。要取代手工建立的 nginx 站台，請依 [host-components.md](host-components.md#ingress) 的切換流程處理。
    - 資安元件：把 `components.security.machineId` 設為步驟 6 的 ID，然後執行 `sudo bin/lcm host apply --check` 與 `sudo bin/lcm host apply`。之後檢視主機，並在本機接受 AIDE 基準；`apply` 絕不會代為接受（見 [host-components.md](host-components.md#security-component)）。若這台主機上的其他專案在 LCM 之外保有 root 部署工具，請把它們的路徑列在 `components.security.watch.deploy`。
11. 驗證：
    - `sudo bin/lcm host status`：元件顯示 `up to date`（以一般使用者執行時，只有 root 能讀的檔案會顯示 `unknown`）。
    - `lcm get resources`：服務為 `healthy`。
    - `curl http://127.0.0.1:7800/api/v1/health` 回傳 `{"status":"ok",...}`。
    - 每條路由都能以 HTTPS 回應。

### host apply 做了什麼

`host apply` 依序執行下列步驟，並為每個結果印出一行（見[重新執行與檢查](#重新執行與檢查)）：

1. 建立 `lcm` 帳號與目錄，並在 `lcm.env` 不存在時寫入它。
2. 複製工具鏈。離開工具鏈範圍的連結，以及不是 root 或 operator 擁有的項目都會被拒絕；複製的結果會先以 `lcm` 身分檢查，通過後才取代舊的。
3. 只在尚未安裝時安裝二進位檔（`--replace-binary` 可強制安裝），接著安裝 `self-install`。
4. 安裝 sudoers 規則，用 `visudo -c` 驗證，驗證失敗時會再移除。
5. 安裝 unit，用 `systemd-analyze verify` 驗證；驗證失敗時會還原先前的 unit。
6. 以 `lcm` 身分透過 HTTPS clone `work/lcm`，啟用並啟動服務（unit 有變動時會重新啟動），並等待最多 60 秒讓它回報健康。
7. 安裝已啟用的選用元件：機器電源、deploy helper、ingress，最後是資安元件。
8. 當 operator 的 `~/.config/lcm/token` 不存在時，建立一個管理員 API token，並由 operator 自己的行程把它寫到該處（權限 0600）。
9. 最後加入 `tailscale serve` 的 handler，除非主機設定沒有 `tailscale` 項目。如果埠已被其他東西使用，就會拒絕。

### 安裝的檔案

| 路徑 | 擁有者、權限 | 內容 |
|---|---|---|
| `/var/lib/lcm/` | `lcm` 0750 | 資料目錄（`lcm.db`、`secrets/`、存放 LCM 自己每日備份的 `backups/`，備份可以放在另一顆磁碟：[備份位置](operations.md#備份位置)）、`work/`（建置用的 checkout；`work/lcm` 是 LCM 自己的，供 self-deploy 使用）、`cache/`（建置用的 Go 與 npm 快取） |
| `/etc/lcm/host.json` | root 0644 | `lcm host apply` 的[主機設定](#主機設定) |
| `/etc/lcm/lcm.env` | root:`lcm` 0640 | 伺服器設定（[`deploy/lcm.env`](../../deploy/lcm.env)，見 [operations.md](operations.md#設定)）；只在不存在時才寫入 |
| `/opt/lcm/toolchain/{go,node}` | root | self-deploy 用來建置的 Go 與 Node.js 工具鏈副本 |
| `/usr/local/bin/lcm`、`lcm.prev`、`lcm.failed` | root 0755 | 已安裝的二進位檔、被它取代的上一版，以及最近一次被驗證拒絕的版本 |
| `/usr/local/libexec/lcm/self-install` | root 0755 | [`deploy/self-install`](../../deploy/self-install) |
| `/etc/sudoers.d/lcm` | root 0440 | [`deploy/sudoers`](../../deploy/sudoers)：只讓 `lcm` 執行 `self-install /var/lib/lcm/work/lcm/bin/lcm` |
| `/etc/systemd/system/lcm.service` | root 0644 | [`deploy/lcm.service`](../../deploy/lcm.service) |
| `https://<host>:9443` | `tailscale serve` | 僅限 tailnet 的 HTTPS proxy，指向 `http://127.0.0.1:7800`；沒有 Tailscale 時不存在 |

### 僅監控服務

`seed.sh` 也可以註冊 LCM 只負責監看的服務。它讀取 `${LCM_SEED_INVENTORY:-$HOME/.config/lcm/seed-inventory}`；沒有這個檔案時不註冊任何服務。

1. 把 [`deploy/seed-inventory.example`](../../deploy/seed-inventory.example) 複製到該路徑。
2. 編輯它：每行一個項目，systemd unit 用 `service NAME UNIT_REGEX [HTTP_URL]`，docker 容器用 `container NAME CONTAINER [HTTP_URL]`。`#` 開頭為註解。
3. 執行 `deploy/seed.sh`。它會在變更任何東西之前先驗證每個項目：名稱須符合 `^[a-z0-9-]{1,63}$` 且不是 `lcm`，不可重複，URL 須為不含憑證的 `http(s)://`。

每個項目會成為一個 adapter 為 `external`、沒有 policy 的 service 資源。LCM 只監控它，所以 start、stop 與 restart 都停用（見 [services.md](services.md#runtime)）。

- 符合 regex 的長時間執行 unit 會取得 critical 的 `systemd` 檢查；oneshot unit 則以其 timer 作為非 critical 的檢查。
- 只有在 seed 當下該 URL 有回應時，才會加入 `http` 檢查。
- 只有在 `lcm` 屬於 `docker` 群組時，才會加入 docker 檢查。Bootstrap 不會加入它，因為該群組等同 root。

## 主機設定

`/etc/lcm/host.json` 決定 `lcm host apply` 要安裝什麼。它不含機密，也不含主機名稱；tailnet 名稱來自 `tailscale status`。`tailscale` 可以是 `null` 或不存在：此時 `host apply` 既不需要 `tailscale` 指令，也不會安裝 proxy，`host status` 也不會報告它。

- 它必須是 root 擁有的一般檔案，群組與其他人不可寫入，且位於 root 擁有、不是符號連結、群組與其他人不可寫入的目錄中。
- 解碼採嚴格模式：未知、重複或大小寫不同的 key，以及結尾多出的資料都會被拒絕。
- `lcm host init` 會寫出第一份檔案。它不會取代既有的檔案，並且在寫入任何內容之前，先以與 `host apply` 相同的方式驗證結果。
- `services` 的項目用 `lcm host allow` 加入（見 [Deploy helper](host-components.md#deploy-helper)）。
- `deploy/bootstrap.sh` 只會把自己列出的旗標（`--help`）傳給 `host init`；下方其他旗標請直接執行 `host init`。

最小的檔案：

```json
{
  "operator": "alice",
  "repository": "https://github.com/ACaccel/LCM.git",
  "toolchains": {"go": "/home/alice/.local/go", "node": "/home/alice/.local/node"},
  "tailscale": {"port": 9443},
  "components": {"machinePower": false, "security": null}
}
```

含 deploy helper、typed backup、一個 runtime 與一個 ingress 站台的主機：

```sh
sudo bin/lcm host init --operator alice --deploy \
  --backup-dir /var/backups/lcm-services --backup-tool pg_dump=/usr/bin/pg_dump \
  --runtime node24=/home/alice/.local/node \
  --ingress-domain example.org --ingress-email ops@example.org
```

### Key

| Key | `host init` 旗標（預設值） | 意義 |
|---|---|---|
| `operator` | `--operator`（`$SUDO_USER`） | 非 root 的管理員帳號：擁有要複製的工具鏈，並取得第一個 API token |
| `repository` | `--repository`（`https://github.com/ACaccel/LCM.git`） | 不含憑證的 https URL，self-deploy 會 clone 到 `work/lcm` 並從它部署，分支為 `main`（見 [Self-deploy](#self-deploy)） |
| `toolchains.go`、`toolchains.node` | `--go-root`、`--node-root`（`~OPERATOR/.local/{go,node}`） | 工具鏈的絕對路徑目錄。它們與其上層目錄不可是符號連結，必須由 root 或 operator 擁有，且其他人不可寫入。會複製到 `/opt/lcm/toolchain` |
| `tailscale` | `--no-tailscale`（一個物件） | `null` 或不存在時不安裝 tailnet proxy，也不需要 Tailscale；這個旗標不能和 `--ts-port` 一起用 |
| `tailscale.port` | `--ts-port`（`9443`） | `tailscale serve` 的 HTTPS 埠；有這一項時，LCM 自己的埠是 7800 和這個埠，服務不能使用 |
| `components.machinePower` | `--machine-power`（`false`） | 安裝[機器電源 helper](host-components.md#machine-power-helper) |
| `components.security` | `--security-machine-id`（`null`） | `{"machineId": "<immutable Machine ID>", "watch": {"deploy": ["/opt/extra"]}}` 會安裝[資安元件](host-components.md#security-component)。`watch` 為選填，每個類別最多加入 32 個絕對路徑：`accounts`、`ssh`、`sudoers`、`cron`、`systemd`、`deploy`、`nginx` |
| `components.deploy` | `--deploy`（`false`） | 安裝 [deploy helper](host-components.md#deploy-helper) 與建置帳號 |
| `components.journal` | 無；用 `lcm host journal` | 控制台可為[服務輸出](services.md#服務輸出)讀取 journal 的 system 單元；需要 `components.deploy`（[Journal grants](host-components.md#journal-grants)） |
| `components.ingress` | `--ingress-domain` 與 `--ingress-email` 一起使用，另可加 `--ingress-webroot`（`null`） | [Ingress](host-components.md#ingress) 站台。這些旗標設定 `domain`、`tls.email` 與 `acmeWebroot`；監聽位址、HSTS、網域層級的檔案、要接管的站台與 certbot 金鑰類型，要直接編輯檔案來設定 |
| `runtimes` | `--runtime NAME=DIR`（可重複；預設無） | 被管理的服務可以使用的具名 runtime，例如 `{"node24": "/home/alice/.local/node"}`。名稱須符合 `^[a-z][a-z0-9]{0,15}$`；目錄的檢查方式與 `toolchains` 相同，並複製到 `/opt/lcm/runtimes/<name>` |
| `backup.dir` | `--backup-dir`（預設無；需要 `--deploy`） | 被管理服務的 typed backup 存放位置；見[備份目錄](#備份目錄) |
| `backup.tools` | `--backup-tool NAME=PATH`（可重複；預設無；需要 `--backup-dir`） | 備份 worker 執行的資料庫工具路徑；見[備份工具](#備份工具) |
| `services` | `lcm host allow` | Deploy 允許清單，例如 `{"web": {"port": 3200, "runtimes": ["node24"], "inputs": {"assets": "/srv/inputs/web/assets"}, "route": {"prefix": "/web/"}}}`。授權與路由的說明見 [host-components.md](host-components.md#deploy-helper) 與 [host-components.md](host-components.md#ingress) |

`extraPaths` 這個 key，以及實例的 key `account`、`credentials`、`runtimeDir` 與 `module` 是保留字，會被拒絕。

### 備份目錄

`backup.dir` 必須是專屬的目錄：

- 必須是絕對路徑，且不是系統目錄（`/`、`/var`、`/var/lib`、`/opt`、`/home` 等）。
- 不在 `/etc`、`/usr`、`/tmp` 之類的目錄內。
- 不是 `/var/backups/lcm`，那是 `host upgrade` 存放備份集的地方；例如請改用 `/var/backups/lcm-services`。
- 不是 `/var/lib/lcm*`、`/var/cache/lcm-build` 或 `/opt/lcm`。
- 不與服務的 `/opt/<name>`、`/var/lib/<name>` 或 `/etc/<name>`、某個 runtime 或某個 input 重疊。

`host apply` 會以 root 0700 建立它。既有的目錄必須已經是 root 擁有的 0700，因為 `apply` 不會更改既有目錄的權限。沒有 `backup.dir` 時，被管理服務的備份與還原操作會被拒絕。

### 備份工具

`backup.tools` 的 key 為 `pg_dump`、`pg_restore`、`mongodump`、`mongorestore` 與 `bsondump`（還原 MongoDB 使用者需要 `bsondump`），例如 `{"mongodump": "/opt/mongo/bin/mongodump", "mongorestore": "...", "bsondump": "..."}`。

- 每個路徑都是乾淨的絕對檔案路徑，檔名與其 key 相同，且位於 LCM、備份與服務的目錄樹之外。
- 這項設定對整台主機有效。指定的工具會取代在 `/usr/bin` 與 `/usr/local/bin` 中搜尋的行為，當它不可信任時也不會退回搜尋。

## 首次登入

Console 監聽在 `https://<host>:9443`，其中 `<host>` 是節點的 tailnet 名稱（主機設定中的 `tailscale.port`）。沒有 Tailscale 時，它只監聽 `http://127.0.0.1:7800`。

1. 當 `host apply` 建立了資料庫並且在終端機中執行時，它會詢問 console 的管理員密碼（至少 8 個字元），輸入時不回顯，並透過 pipe 傳給 `lcm admin set-password`。其他帳號的行程無法取得這個終端機。
2. 沒有終端機時，`apply` 會略過詢問。之後再設定密碼：`sudo -u lcm /usr/local/bin/lcm admin set-password --data-dir /var/lib/lcm`。同一個指令也可用來再次變更密碼，在 console 用「變更密碼…」也可以（[console.md](console.md#帳號與偏好)）。
3. 開啟 console，以 `admin` 登入。
4. 使用 CLI 時，operator 的第一個管理員 API token 位於 `~/.config/lcm/token`（見 [cli.md](cli.md#連線與驗證)）。

`lcm` CLI 中操作資料庫的指令，請以 `lcm` 身分執行（`sudo -u lcm`），不要用 root，因為 self-deploy 會取代二進位檔。

## 重新執行與檢查

升級與修復時，從經過審查的建置重新執行 `sudo bin/lcm host apply`。它只變更與設定及內嵌檔案不同的部分。若儲存結構（storage schema）有變動，請改用 [`lcm host upgrade`](operations.md#升級)。

每個步驟為每個結果印出一行：

| 輸出 | 意義 |
|---|---|
| `unchanged` | 不需處理 |
| `would change: <what>` | 僅出現在 `--check` |
| `changed: <what>` | 已變更 |
| `needs manual action: <what>` | 它不會自行修正的差異 |

`host apply` 的結束狀態：

| 狀態 | 意義 |
|---|---|
| 0 | 已收斂 |
| 1 | 發生錯誤，或仍有需要手動處理的項目 |
| 2 | 使用方式錯誤 |
| 3 | 使用 `--check` 且仍有待處理的變更或手動項目 |

`--check` 不會變更任何東西；它會把二進位檔放到暫存目錄中驗證。`bootstrap.sh` 會把 `--replace-binary` 與 `--check` 傳給 `host apply`。它的首次執行旗標在 `host.json` 已存在後會失敗，而 `--ts-host NAME` 只在節點的 tailnet 名稱不同時才拒絕執行（它與 `--no-tailscale` 互斥）。

### 它修正什麼、保留什麼

- 修正：被變更、遺失或被取代的 root 檔案（由他人擁有的檔案會被取代，不會被接管）、它們的權限、目錄的擁有者與權限、與來源不同的工具鏈副本、遺失的 checkout、token 檔案或 `tailscale serve` handler（設定了 `tailscale` 時），以及被停用、已停止或尚未重新載入的 unit。
- 保留：既有的 `lcm.env`。它與內嵌版本不同時會回報，由 root 以外的人擁有時需要手動處理。
- 保留：已安裝的 `/usr/local/bin/lcm`，因為 self-deploy 會讓它保持在最新版。`--replace-binary` 則改為安裝這次建置的版本。
- 保留：在 `host.json` 中關閉的元件。它們會回報為 `installed but disabled`，而且絕不會被移除。資安元件是例外：關閉後需要手動處理，直到 `apply --remove` 將它移除為止（見 [host-components.md](host-components.md#security-component)）。
- 警告：當已安裝的 `/usr/local/bin/lcm` 回報的 commit 時間（`lcm version`）比執行 `apply` 的建置還晚時，`apply` 與 `--check` 會先印出警告，並標示每個會被取代的檔案。它們不會停止執行。

### 誰可以執行

Root 只執行經過審查的 checkout 所建置的版本，因為能推送到 `main` 的人就控制了 self-deploy 的二進位檔。`bootstrap.sh`、`host init` 與 `host apply` 會拒絕以 root 身分從已安裝的二進位檔、它的 `.prev`/`.failed` 副本、`/var/lib/lcm` 底下的路徑，或 `lcm` 擁有的檔案執行。這只能攔下失誤，因為檢查是在它所要判斷的二進位檔內部執行的。

`lcm host status` 可由任何使用者執行，只做讀取，並把已安裝的檔案與這次建置比對；見 [operations.md](operations.md#元件狀態)。

## Self-deploy

`lcm` 服務會像其他服務一樣建置並安裝 LCM。Auto-deploy policy 會對 `main` 上每個 `ci.yml` 執行通過的新 commit 執行它。檔案來自[初始資料建立](#安裝新主機)；root 的部分是 sudoers 規則背後的 `self-install` 腳本。

1. `trigger.git` 發現新的 commit。`ci.status` 透過未經驗證的 GitHub API 等待 CI（每個 IP 每小時 60 次請求）。
2. `lifecycle.deploy` 把 `work/lcm` 的 `origin` 指向服務的 `source.url`，fetch 並讓 checkout 以 detached 狀態停在該 commit，再用複製的工具鏈執行 `make build`（console 與二進位檔）。接著執行安裝步驟，它是一段簡短的腳本，最後執行 `sudo -n /usr/local/libexec/lcm/self-install /var/lib/lcm/work/lcm/bin/lcm`。
3. 在那個指令之前，腳本會比較已安裝二進位檔（也就是執行中伺服器）與候選版本的 `lcm storage-schema`。兩者不同，或候選版本無法回報時，它會以結束狀態 75 停止，並輸出 `storage schema <old> -> <new> needs the operator: make build && sudo bin/lcm host upgrade`。見[結構變更](#結構變更)。
4. `self-install` 以 `lcm` 身分讀取二進位檔（所以被替換的連結無法洩漏只有 root 能讀的檔案），檢查 `lcm version`，並要求已安裝與候選版本的 `lcm storage-schema` 值相同。結構有變動，或舊版二進位檔沒有該指令時，會拒絕自動安裝。否則它把目前的二進位檔保留為 `lcm.prev`，把新的移到定位，並在 3 秒後於暫時 unit `lcm-self-update-<time>` 中排程執行 `self-install --verify`。
5. 驗證步驟會重新啟動 `lcm.service`，並等待最多 60 秒，讓 `/api/v1/health` 回報新版本。如果沒有，它會還原 `lcm.prev`（把被拒絕的二進位檔保留為 `lcm.failed`），再次重新啟動，以 error 等級寫入記錄，並讓暫時 unit 保持失敗狀態。
6. Policy 的 `wait.until` 會在重新啟動期間暫停，並在新的行程中繼續。只有當執行中的伺服器回報的版本，與 checkout 中建置的二進位檔版本一致時，服務的 `version` 檢查才會通過。驗證回復之後，服務維持不健康，等待在 3 分鐘後逾時，`lifecycle.rollback` 會重新建置並重新安裝上一個成功的 commit。

`self-install` 會立刻結束，所以部署在 LCM 重新啟動之前就被記錄為完成。基於同樣的原因，這個 runtime 只有 status 指令（不提供 start、stop 與 restart），部署也會略過它的 restart 步驟。

驗證只還原二進位檔，不還原資料庫。這就是為什麼要有結構相等的防護。

### 儲存庫

Self-deploy 跟隨[主機設定](#主機設定)的 `repository` 鍵，分支為 `main`。Fork 在 `host apply` 之前設定自己的 URL（`host init --repository`，或編輯 `host.json`）即可，不必修改追蹤中的檔案：`host apply` 會把該儲存庫 clone 到 `work/lcm`，`seed.sh` 則把它代入 `lcm` 服務的 `source.url` 與 policy 的 git trigger。請在第一次 apply 之前決定好：`host apply` 會拒絕 origin 不同的 checkout。主控台的文件連結也會指向同一個儲存庫（限 GitHub）。

CI 閘門使用 GitHub API，所以需要位於 `https://github.com/OWNER/REPO` 的儲存庫。這時 `seed.sh` 會把 policy 的 `ciRepo` 設為 `OWNER/REPO`。其他儲存庫則把 `ciRepo` 設為空字串、`requireCI` 設為 `false`，部署不會等待 CI。

### 結構變更

結束狀態為 75 的建置或安裝腳本，會被記錄為失敗的部署，錯誤碼為 `deploy.needsUpgrade`。它不會變更任何東西，並讓服務維持原本的狀態（執行中）。Auto-deploy policy 會辨識這個錯誤碼，並在通知開啟時發出通知。它不會回復，因為回復只會重新建置並重新安裝已經在執行的版本。

要繼續，請依[升級](operations.md#升級)的說明在主機上執行該指令。下一個結構沒有變動的 commit 會正常部署。`lcm host upgrade` 之後，伺服器會自己記錄這次升級，所以 `version` 檢查不必重新部署就會恢復正常。

手動執行 `lcm resource action lcm deploy` 時沒有 policy 可以回復。如果驗證還原了 `lcm.prev`，catalog 仍記錄新的 commit，失敗的 `version` 檢查會顯示這個不一致，直到你部署一個正常的 commit。

### 信任邊界

通過 CI 的 `main` 程式碼，會由 LCM 以 `lcm` 身分建置並執行，模式與其他自動部署的專案相同，並安裝為 root 擁有的 `/usr/local/bin/lcm`。因此，任何能推送到 `main`，或能寫入 `lcm` 服務 Resource 文件的人，就控制了 `lcm` 帳號與該二進位檔的內容。

- 絕不要以 root 執行那個二進位檔。`self-install` 只以 `lcm` 身分執行它；只有在經過審查的 checkout 所建置的版本中，才以 root 執行 `lcm host`。
- sudoers 規則只接受一組固定的 argv。其他 unit 的規則是另外經過審查的變更。
- 共用的寫入閘門會在機器維護期間封鎖 self-deploy 的路徑，而待處理的 self-install 驗證也會封鎖進入機器維護（見 [machines.md](machines.md#維護與電源請求)）。

### 暫停與檢查

要暫停 self-deploy，請在 console 中暫停 policy `lcm-auto-deploy`。要檢查或復原一次 self-update，請見[疑難排解](operations.md#疑難排解)。

### Self-deploy 通知

預設附帶的 policy 使用 `notifyTarget: system`：部署失敗、被擋下或被回復時，會經由伺服器設定中的通知管道回報（[security.md](security.md#通知管道)），且不傳送進度訊息。若想讓每次部署收到一則訊息，請依下文設定目的地（[policies.md](policies.md#範本)）。

使用 Konata relay 時：

1. 在 relay 的設定中為 LCM 定義一條路由。
2. 把 relay 的 bearer 金鑰存成 LCM 機密（[operations.md](operations.md#管理-secret)）。在 shell 中：

   ```sh
   sudo -u lcm sh -c 'umask 077 && cat > /var/lib/lcm/secrets/<secret-name>'
   ```

   貼上金鑰，然後按 Ctrl-D。主控台的「設定 > API 與整合 > Secret」寫入的是同一個檔案。
3. 帶著路由與機密名稱執行 seed：

   ```sh
   LCM_SEED_NOTIFY_URL=http://127.0.0.1:<port>/notifications/<route> \
     LCM_SEED_NOTIFY_TOKEN_SECRET=<secret-name> deploy/seed.sh
   ```

   `seed.sh` 會套用 `notifyTarget: konata` 的 policy 渲染後副本，不會變動追蹤中的檔案。每次重新執行都要設定這兩個變數：沒有它們的重新執行，會再次套用預設的 `notifyTarget: system` policy。

使用 Discord 時，把 webhook URL 存成機密（同樣兩種方式），並在 policy 的 `spec.params` 中設定 `notifyTarget: discord` 與 `notifySecret: <secret-name>`。

已設定的目的地若缺少機密，它的 notify 節點會失敗，整個 run 也會跟著失敗。

## 加入另一台機器

另一台 Linux 機器的管理者執行 LCM 印出的一行 root 指令後，這台機器就會以[遠端機器](machines.md#遠端機器)的身分回報給 LCM。機器需要 systemd、`curl`、`sha256sum`，並且有通往 LCM 的網路路徑：LCM 的 `tailscale serve` 位址，或在沒有 Tailscale 時，[agent channel](operations.md#agent-channel) 的 TCP 連接埠（`LCM_AGENT_LISTEN`，需要 `LCM_AGENT_URL`；在防火牆開放這一個連接埠）；`--security` 另外需要 Python 3 與 Debian 或 Ubuntu 系列的系統，條件和[資安元件](host-components.md#security-component)相同。

1. 在 LCM 建立 `adapter: agent` 的機器文件（[遠端機器文件](machines.md#遠端機器文件)），再建立加入代號：`lcm resource enroll <name>`，加上 `--security` 會一併安裝資安元件。代號只能用一次，效期一小時。
2. 檢查印出的指令，格式是 `echo <code> | sudo sh -c '...'`：把 `lcm` 從 LCM 下載到暫存目錄，執行前先核對指令裡寫的 SHA-256，再執行 `lcm host join`，由它從標準輸入讀取代號。`echo` 是 shell 內建指令，所以代號不會出現在任何程序的參數裡（下載期間本機每個使用者都讀得到程序參數），也不會出現在 sudo 的紀錄。和任何指令一樣，它會留在 shell 歷史紀錄中；代號用過或過期後就沒有作用。
3. 在那台機器上執行。LCM 接受 agent 的第一份報告後指令就會結束；60 秒內沒有成功則顯示 agent 最後的錯誤。

LCM 只把執行檔提供給 `LCM_AGENT_NETWORKS` 內的用戶端，預設是 tailnet（[設定](operations.md#元件)）。不要讓任何公開的 proxy 轉發 `/api/v1/agent/`。

使用 agent channel 時，指令還會帶有 `--ca-cert-hash sha256:<hash>`（LCM 自己的憑證授權單位的釘選值），並以 `curl --insecure` 下載。這是安全的，因為機器只有在指令中的 SHA-256 相符後才會執行執行檔，而且這個請求不含機密：代號只會交給 `lcm host join`，它在送出任何東西之前會先檢查釘選值。

### host join 做了什麼

`lcm host join` 會先檢查所有條件，再做任何變更；檢查通過後才用掉代號。以下情況會拒絕執行：

- 不是 root，或是在 LCM 自己的主機上（`/etc/lcm/host.json` 存在）。
- 缺少 `systemctl` 與 `systemd-analyze`，或用了 `--security` 卻沒有 `python3`。
- `/etc`、`/etc/systemd/system`、`/usr/local/lib` 或既有的 agent 檔案不是 root 擁有。
- 這台機器已經加入另一個 LCM。

代號透過 HTTPS 交換，不採用環境變數中的 proxy，也不跟隨重新導向。沒有釘選值時使用系統的憑證機構；有 `--ca-cert-hash` 時，它從 TLS 交握取得 CA，只有在 CA 公開金鑰的 SHA-256 等於釘選值、且伺服器憑證在 `--server` 指定的主機名稱上鏈結到該 CA 時才接受；此時伺服器必須是 `https`，檢查通過之前不會送出任何東西。接著寫入以下檔案，擁有者都是 root：

| 路徑 | 權限 | 內容 |
|---|---|---|
| `/etc/lcm-agent/` | 0755 | 設定目錄 |
| `/etc/lcm-agent/agent.json` | 0644 | LCM 的位址、機器的 ID 與名稱、relay socket、已授予的項目，有釘選值時還有 `ca.pem` 的路徑 |
| `/etc/lcm-agent/ca.pem` | 0644 | 有 `--ca-cert-hash` 時：LCM 的 agent CA 憑證，agent 唯一信任的憑證授權單位 |
| `/etc/lcm-agent/credential` | 0600 | 這台機器的憑證 |
| `/etc/lcm-agent/relay-token` | 0600 | 使用 `--security` 時：collector 連到 agent relay 用的 token |
| `/usr/local/lib/lcm-agent/lcm` | 0755 | 核對過的執行檔 |
| `/etc/systemd/system/lcm-agent.service` | 0644 | agent 的 unit，使用前先以 `systemd-analyze verify` 檢查 |
| `/etc/systemd/system/lcm-agent.socket` | 0644 | 使用 `--security` 時：relay socket 的 unit，以同樣方式檢查 |

- unit 以沒有 capability 的動態使用者執行 `lcm agent run`，系統唯讀，加入 `systemd-journal` 群組，憑證由 systemd 傳入（`LoadCredential=`）。狀態存放在 `/var/lib/lcm-agent`。
- 使用 `--security` 時會安裝資安元件，collector 送往 agent 的 relay socket `/run/lcm-agent/relay.sock`，這個 socket 由 systemd 建立，只有 root 與 collector 的群組能使用（[遠端機器上的 collector](security.md#遠端機器上的-collector)）。不會寫入 sudoers 規則或 LCM 環境檔。
- 最後啟用並啟動 `lcm-agent`（使用 `--security` 時還有 `lcm-agent.socket`），等待第一份報告。使用 `--security` 時，agent 的 relay 沒有在監聽也會讓加入失敗；這種情況下 agent 仍會繼續回報。

已授予的項目（`monitor`，加上 `--security` 時的 `security`）寫在 `agent.json`。LCM 與文件都無法擴大授權；要授予更多項目，必須執行新的加入指令。失敗後再執行同一行指令會沿用已安裝的憑證繼續，前提是該憑證屬於同一個 LCM。

### 移除已加入的機器

在那台機器上：

```sh
sudo systemctl disable --now lcm-agent.socket lcm-agent.service   # without --security there is no socket; disable lcm-agent alone
sudo /usr/local/lib/lcm-agent/lcm host security revert --apply   # only after a join with --security
sudo rm -rf /etc/lcm-agent /usr/local/lib/lcm-agent /etc/systemd/system/lcm-agent.service /etc/systemd/system/lcm-agent.socket /var/lib/private/lcm-agent /var/lib/lcm-agent
sudo systemctl daemon-reload
```

使用 `--security` 加入後，revert 會保留元件之後寫入的內容（`/var/lib/workstation-security` 的報告與交易記錄，以及 Nginx 的 `/var/log/nginx/workstation-security.jsonl`）、`workstation-security` 帳號與已安裝的套件（[Transactions and revert](host-components.md#transactions-and-revert)）。要讓機器完全乾淨，請手動刪除。

在 LCM 撤銷憑證（`lcm resource revoke-agent <name> --reason <text> --confirm <name>`），再將機器退役或解除納管（[撤銷 agent](machines.md#撤銷-agent)）。解除納管也會撤銷憑證。

## 遠端存取

LCM 提供純 HTTP 服務。標準安裝透過 `tailscale serve` 發布它；沒有 Tailscale 的安裝則讓它只留在 localhost。若要超出這個範圍或 localhost 之外的存取，請在前面放一個會終止 TLS 的 reverse proxy（nginx、Caddy），讓 LCM 維持在 `127.0.0.1`，並設定 `LCM_COOKIE_SECURE=true`。

- 已安裝的 `lcm.env` 設定了 `LCM_COOKIE_SECURE=true`，適用於 LCM 前面有 HTTPS 的情況。部分瀏覽器（例如 Safari）可能拒絕在純 `http://127.0.0.1` 的 tunnel 上接受 session cookie；這時請在 `/etc/lcm/lcm.env` 改成 `false` 並重新啟動 LCM。
- 登入速率限制依用戶端位址計算失敗次數。在 proxy 後面時，每個用戶端都是 proxy 的位址，所以一個用戶端可能把全部用戶端都鎖住。
- 當 proxy 設定 `X-Forwarded-For`（取代或附加在用戶端提供的值之後）時，把 `LCM_TRUSTED_PROXIES` 設為它的位址，例如本機 proxy 用 `127.0.0.1/32,::1/128`。見 [operations.md](operations.md#設定)。
- 事件串流（`/api/v1/events`）需要在 proxy 中關閉回應緩衝。
- 要監看 proxy 的憑證，可以替資源加上 `tls` 檢查（剩餘天數與 `notAfter` 會顯示在它的訊息中）。若要在到期前收到通知，請建立 `cert-expiry` 範本的實例（[policies.md](policies.md#範本)）。它以無特權的方式連線，也不會更新任何東西。

## 手動安裝

在沒有 `deploy/` 的主機上，依相同的模式手動操作：

- 一個擁有資料目錄的專用系統帳號、放在環境檔中的設定、一個類似 [`deploy/lcm.service`](../../deploy/lcm.service) 的 unit，以及一條針對 LCM 可啟動、停止與重新啟動的系統 unit 的 sudoers 規則（見 [architecture.md](architecture.md#安全模型)）。
- 該帳號對它所部署的儲存庫要有讀取權限（沒有 passphrase 的 SSH 金鑰，或 credential helper）。LCM 會自己把每個服務的 `source.url` clone 到 `<data dir>/work/<name>`（[services.md](services.md#來源)）。
- 機密檔案放在 `<data dir>/secrets/`：每個機密一個檔案，`chmod 600`，由該帳號擁有。

確認伺服器有回應：`curl -s http://127.0.0.1:7800/api/v1/health` 回傳 `{"status":"ok",...}`。

附帶的 unit 既沒有設定 `NoNewPrivileges=`（它會停用 sudo），也沒有設定 `ProtectSystem=`（它會讓 `/usr/local/bin` 變成唯讀，影響 LCM 透過 sudo 執行的指令）。如果 LCM 只需要用 sudo 執行 `systemctl`，可以使用 `ProtectSystem=full`。

## 解除安裝

```sh
sudo deploy/uninstall.sh            # keeps data
sudo deploy/uninstall.sh --purge    # removes data and the account as well
```

- 不帶 `--purge` 時，腳本會停止並停用 LCM，並移除 unit、sudoers 規則、`self-install`、二進位檔與 LCM 的 `tailscale serve` handler（未安裝 `tailscale` 或 `jq` 時略過）。資料庫、機密與 checkout 會保留，所以再次執行 `bootstrap.sh` 就能還原安裝。
- 帶 `--purge` 時，它還會移除 `/var/lib/lcm`、`/etc/lcm`、`/opt/lcm` 與 `lcm` 帳號。
- 只有在 `tailscale serve` handler 仍然指向 `http://127.0.0.1:7800` 時才會移除它。如果埠不是 9443，請傳入 `--ts-port`。
- Operator 的 token 檔案（`~/.config/lcm/token`）不會處理；請自行刪除。
- 選用元件與被管理服務的檔案不會被移除；需要手動移除的清單見 [migration.md](migration.md#步驟)。
