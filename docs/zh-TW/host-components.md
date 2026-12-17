[English](../host-components.md) | 繁體中文

# 主機元件

LCM 主機上的選用 root 元件：machine power helper、deploy helper、nginx ingress 站台與資安元件。本頁說明各元件安裝什麼、信任什麼、拒絕什麼。`host.json` 的欄位見 [install.md](install.md#主機設定)，安裝步驟見 [install.md](install.md#安裝新主機)，服務、機器與安全觀測的行為見 [services.md](services.md)、[machines.md](machines.md) 與 [security.md](security.md)。

## 概覽

所有元件預設關閉，由 `sudo bin/lcm host apply` 從經過審查的 checkout 安裝。LCM 不會取得一般的 root 指令：每個元件都是一個受限的 helper，只放在一條固定的 `sudo` 規則後面，而每個 helper 都自行讀取只有 root 能寫入的 `/etc/lcm/host.json`。

| 元件 | `host.json` 鍵 | 安裝內容 | `lcm` 帳號可用 root 執行的指令 |
|---|---|---|---|
| 核心（一律安裝） | 無 | 執行檔、unit、`self-install` 與它的 sudoers 規則 | `/usr/local/libexec/lcm/self-install /var/lib/lcm/work/lcm/bin/lcm` |
| [Machine power helper](#machine-power-helper) | `components.machinePower`（預設 `false`） | wrapper、固定版本的 helper 執行檔、sudoers 規則 | `/usr/local/libexec/lcm-machine-power ""` |
| [Deploy helper](#deploy-helper) | `components.deploy`（預設 `false`） | wrapper、固定版本的 helper 執行檔、sudoers 規則、ledger、服務帳號與目錄 | `/usr/local/libexec/lcm-deploy ""` |
| [Ingress](#ingress) | `components.ingress`（預設 `null`） | LCM 的 nginx 站台、certbot 更新設定、reload hook，以及 deploy helper 的檔案 | 沒有自己的指令：路由變更經由 deploy helper |
| [資安元件](#security-component) | `components.security`（預設 `null`） | collector、受限 helper、audit 與 AIDE 設定、Nginx 觀測 | `/usr/bin/python3 -I /usr/local/libexec/lcm/security-host/helper.py` |

- `host apply` 在核心之後依下列順序安裝已啟用的元件：machine power、deploy helper、ingress、資安元件。
- 在 `host.json` 中關閉的元件會回報為 `installed but disabled`，不會被移除。資安元件是例外：見[移除](#removal)。
- helper 執行檔是執行 `host apply` 的那個已審查 build 的固定副本，不是自我部署的執行檔。要更新它，需從經過審查的 checkout 執行 `make build && sudo bin/lcm host apply`；`lcm host status` 會顯示檔案何時已過時（[operations.md](operations.md#元件狀態)）。

## Deploy helper

設定 `components.deploy: true` 後，`lcm host apply` 會安裝受管理服務建置、安裝與執行所需的環境。LCM 只能向一個受限的 helper 送出請求，而 helper 只做 `host.json` 的 `services` 允許清單所授予的事。協定（操作、欄位、回覆、錯誤碼、ledger）記載於 [`internal/deployhelper/protocol.go`](../../internal/deployhelper/protocol.go)；另見 [architecture.md](architecture.md#套件契約)。

LCM 呼叫 `sudo -n -- /usr/local/libexec/lcm-deploy`，並在 stdin 傳入一個 JSON 請求。helper 自行讀取 `/etc/lcm/host.json`，信任檢查與 `host apply` 相同，並拒絕所有未被授予的服務、runtime 或輸入。

### Trust boundary

- helper 是已審查 build 的固定副本。能推送到 LCM `main` 的人控制的是 `lcm` 帳號，而不是 helper。
- 文件與請求都無法擴大允許清單。連接埠、runtime、建置輸入與資料目錄只來自 `host.json`，而它只有 root 能寫入（`lcm host allow`）。
- 建置以該服務自己的建置帳號 `lcmb-<service>` 執行第三方程式碼。該帳號只擁有該服務的建置樹與快取：沒有 LCM 資料、token 或 secret，沒有任何服務的 env 檔或資料，也沒有其他服務的建置內容。
- 能推送到服務部署分支的人控制的是該服務的帳號，絕不是 root、`lcm` 帳號或其他服務。
- root 只透過限定在該目錄樹內的 descriptor，複製其他帳號的目錄樹（`lcm` 擁有的 checkout、建置帳號的產物）。它只接受屬於其擁有者的項目，項目數量與大小有上限，並拒絕指向複製範圍外的連結。release 由 root 擁有，因此服務無法修改自己的程式碼。
- helper 只使用主機設定建立的帳號（comment 為 `LCM service <name>` 或 `LCM build <name>`）。
- helper 不會取代不是它寫入的 unit：`/etc/systemd/system/<service>.service` 必須不存在，或以它的標記行開頭。
- 它拒絕 systemd 搜尋路徑中任何其他位置的同名 unit（包含產生的、暫時的與 runtime-control unit）、任何 `<service>.service.d` drop-in 目錄，以及 systemd 套用到所有名稱以某個以 `-` 結尾的前綴開頭的 unit 的 drop-in（`web-.service.d` 會改變 `web-app.service`）。
- 對有 instance 的服務，每個 `<service>@<instance>.service` 也適用同樣規則。搜尋路徑中任何位置的範本 `<service>@.service` 或其 `<service>@.service.d` 同樣會被拒絕。
- 最上層的 `service.d` 會改變主機上的每個 unit，`apply` 只會提示它的存在。

### Deploy helper files

| 路徑 | 擁有者與權限 | 內容 |
|---|---|---|
| `/usr/local/libexec/lcm-deploy` | root 0755 | wrapper `deploy/lcm-deploy`：不接受引數、清空環境變數，只執行固定版本 helper 的 `deploy-helper` 指令 |
| `/usr/local/libexec/lcm-deploy-helper` | root 0755 | 固定版本的 helper，是執行 `host apply` 的已審查 build 的副本（狀態 `pinned`） |
| `/etc/sudoers.d/lcm-deploy` | root 0440 | `deploy/lcm-deploy-sudoers`：`lcm ALL=(root) NOPASSWD: /usr/local/libexec/lcm-deploy ""`。最後安裝，並以 `visudo` 檢查（先檢查暫存檔，再檢查整份設定）；檢查失敗時會還原先前的規則，或移除新規則 |
| `/var/lib/lcm-deploy/` | root 0700 | helper 的操作 ledger 與鎖。`apply` 會建立它；沒有它時 helper 拒絕執行 |
| `/var/lib/lcm-build/`、`/var/cache/lcm-build/` | root 0755 | 建置與快取的根目錄，每個服務授權一個目錄 |
| `/opt/lcm/runtimes/<name>/` | root | runtime 副本 |
| `<backup.dir>/` | root 0700 | 受管理服務的備份集，每個服務一個目錄。設定 `backup.dir` 時由 `apply` 建立 |

### Operations and ledger

- 每個會造成變更的請求都帶有 LCM 選定的操作 ID。helper 在執行操作前後都會記錄它，因此在回覆遺失或逾時後，LCM 會查詢 ledger 而不是猜測，重複的 ID 也絕不會執行兩次。
- 已完成操作的 ledger 記錄在 90 天後移除，超過 10,000 筆時移除最舊的已完成記錄。
- 建置持有該服務的建置鎖，其他操作持有服務鎖，因此長時間的建置不會阻擋停止或重新啟動。需要已被持有之鎖的第二個操作會以 `busy` 被拒絕。client 的逾時時間超過 helper 對每個操作自身的最壞情況。

### Sandbox requirements

有兩項 sandbox 限制取決於主機。缺少時不會被拒絕，因為 systemd 無論如何都接受這些設定。

| 限制 | 需求 | 缺少時 |
|---|---|---|
| `SocketBindAllow=` / `SocketBindDeny=`：服務只能綁定自己的連接埠 | systemd 以 libbpf 建置（`systemctl --version` 中有 `+BPF_FRAMEWORK`）。Ubuntu 24.04 的 systemd 255.4 沒有 | 沒有每個服務的連接埠限制：帳號可綁定的任何連接埠都允許 |
| `IPAddressDeny=localhost`：建置無法連到 loopback，包含 LCM API | cgroup v2 掛載在 `/sys/fs/cgroup`，且核心能附加 cgroup BPF 程式（無法附加時 journal 會記錄 `bpf-firewall ... failed`，例如沒有 `CAP_BPF` 的容器） | 建置可以連到 loopback 服務 |

- `sudo bin/lcm host apply` 會檢查 systemd 功能字串與 cgroup v2 掛載，並在 `deploy` 步驟印出 `WARNING` 提示。安裝了 deploy 元件時，`lcm host status` 會重複這個提示。兩者都無法偵測拒絕 BPF 附加的核心或容器。
- 連接埠限制重要時，請使用有 `+BPF_FRAMEWORK` 的 systemd，或把服務帳號的權限與防火牆視為唯一的屏障。

### Runtimes

`host.json` 中的 `runtimes` 列出服務可使用的執行環境，因此文件寫的是 `node24` 而不是路徑。

- `host apply` 把每個 runtime 複製到 `/opt/lcm/runtimes/<name>`，做法與 toolchain 相同：讀取時不離開來源，只接受 root 或操作者擁有的項目，連結必須留在內部。
- 它以 `nobody` 檢查副本，在存在時執行 `bin/node --version`、`bin/python3 --version` 或 `bin/go version`。沒有這些檔案的副本不會被執行。
- 副本由 root 擁有，因此 LCM 與服務都無法修改它。

### Service grants

授權是 `host.json` 中的 `services.<name>` 項目。請用 `lcm host allow` 新增或變更，不要手動修改：

```sh
sudo bin/lcm host allow web --port 3200 --runtime node24 --input assets=/srv/inputs/web/assets [--check]
```

`host allow` 會新增或更新項目。它驗證整份設定，以原子方式改寫檔案並保留其他所有內容的順序與值（檔案在讀取後被改動時會拒絕），並以與 `apply` 相同的步驟建立服務的帳號與目錄。它不會複製 runtime 或安裝 deploy helper；缺少這些時，它會提示執行 `sudo bin/lcm host apply`。`--check` 不改變任何東西，有待處理的變更時以結束碼 3 結束。它會取代整個項目，因此每個旗標都要重複。

#### Fields and rules

| 旗標 | 欄位 | 規則 |
|---|---|---|
| `<name>`（引數） | 鍵 | 符合 `^[a-z][a-z0-9-]{0,26}$`（在 32 個字元的使用者名稱中，為建置帳號的 `lcmb-` 前綴留出空間），且不以 `lcm` 開頭 |
| `--port` | `port` | 1024-65535，不可重複，且不能是 7800 或 `tailscale.port`。不會與其他監聽程式比對。搭配 `--external --static` 時為選填，只發布內容的服務搭配 `--publish` 時也是選填 |
| `--runtime`（可重複） | `runtimes` | 來自 `host.json` 的 `runtimes` 的名稱 |
| `--input NAME=PATH`（可重複） | `inputs` | 位於 LCM 資料之外的絕對路徑目錄，由 root 或操作者擁有，其他人不可寫入，與 toolchain 相同 |
| `--route`、`--static`、`--publish`、`--external` | `route`、`external` | 見[路由](#routes) |
| `--instance NAME[:PORT]`（可重複） | `instances` | 取代 `--port`：服務沒有自己的連接埠，它的路由只能 `--publish`。名稱遵循文件規則（[services.md](services.md#實例)）。instance 的連接埠遵循連接埠規則，且在所有服務與 instance 之間不可重複 |
| `--instance-group NAME=GROUP`（可重複） | `instances.<name>.groups` | 該 instance 必須已用 `--instance` 列出 |
| `--group GROUP`（可重複） | `groups` | 服務每個 unit 的附加群組；見[群組](#groups) |
| `--after UNIT`、`--wants UNIT`（可重複） | `after`、`wants` | 各至多 8 個。unit 以 `.service`、`.socket`、`.mount` 結尾，或是 `network-online.target`、`nss-lookup.target`、`time-sync.target`、`remote-fs.target` 其中之一。不可是該服務的 unit、`lcm.service` 或 `lcm-*` |

- 其他 target 會被拒絕，因為啟動它們會改變整台機器的狀態（`reboot.target`、`rescue.target`、`suspend.target` 等）。`Wants=` 能以 root 啟動 unit，所以只有 `host.json` 能指定它。
- 沒有連接埠的服務只發布靜態內容：它的路由必須提供它的發布目錄（`--publish`，見[路由](#routes)），helper 也不會為它寫入 unit。
- 一個含有 instance、群組與順序的授權：

```sh
sudo bin/lcm host allow worker --runtime node24 --instance alpha:4100 --instance beta:4000 --instance gamma:4001 --instance log-archive --instance-group log-archive=worker-db --after worker-db.service --wants worker-db.service --check
```

#### Accounts and directories

`apply` 為每個服務建立系統帳號 `<name>`（comment `LCM service <name>`，home `/var/lib/<name>`）與 `lcmb-<name>`（comment `LCM build <name>`，home `/var/lib/lcm-build/<name>`），兩者都沒有登入 shell。

| 目錄 | 擁有者與權限 | 用途 |
|---|---|---|
| `/opt/<name>`、`/opt/<name>/releases` | root 0755 | release |
| `/var/lib/<name>` | `<name>:<name>` 0750 | 服務資料 |
| `/etc/<name>` | root:`<name>` 0750 | 設定 |
| `/etc/<name>/env` | root:`<name>` 0640 | 建立時為空，且絕不會被取代：把服務的 secret 放在這裡 |
| `/var/lib/lcm-build/<name>` | root:`lcmb-<name>` 0750 | 建置樹 |
| `/var/cache/lcm-build/<name>` | `lcmb-<name>` 0750 | 建置快取 |
| `/opt/<name>/www` | root 0755 | 發布目錄，只有設有路由的服務才有 |

- 既有帳號必須是主機設定建立的（它的 comment、具有該 home 且沒有登入 shell 的系統帳號），既有目錄也必須已具有上述擁有者。否則，或存在同名的其他 unit 或 drop-in 時，`apply` 會回報需要手動處理，`allow` 則拒絕。不會接管任何東西。
- 對每個 instance，`apply` 與 `allow` 會建立一個空的 `/etc/<name>/<instance>.env`（root:`<name>` 0640；instance 自己的設定與 secret）。既有的 instance env 檔絕不會被修改：root:`<name>` 0640 與更嚴格的 root:root 0600（systemd 以 root 讀取）會保留，其他情況都需要手動處理。
- 不再被授權的 instance 的 env 檔與 helper 寫入的 unit 會被回報並保留；這樣的 unit 會繼續執行，直到下一次部署或停止。沒有 instance 的服務的 `*.env` 檔，只有在 helper 為該名稱寫入過 unit 時才會被回報。

#### Groups

被授予的群組必須是專用、動態配置的系統群組（`groupadd --system`）：ID 大於 100 且小於 `/etc/login.defs` 的 `GID_MIN`（1000）。因此靜態系統群組（`disk`、`adm`、`shadow`、`sudo`、`users` 等）與個人的群組都不會被接受。

- 拒絕清單：`root`、`sudo`、`admin`、`wheel`、`adm`、`shadow`、`disk`、`kmem`、`tty`、`utmp`、`docker`、`lxd`、`incus`、`incus-admin`、`libvirt`、`libvirt-qemu`、`kvm`、`systemd-journal`、`systemd-network`、`staff`、`video`、`render`、`input`、`sgx`、`netdev`、`plugdev`、`crontab`、`_ssh`、`ssh`、`lpadmin`、`sambashare`、`ssl-cert`、`users`、`microk8s`、`plocate`、`mlocate`、`postdrop`、`sasl`、`lcm`、`workstation-security`。
- 被授予的群組也不可以是 `lcm`、資安元件的 `workstation-security`、建置帳號或另一個已授權服務帳號的主要群組。
- 檢查主要靠 ID 範圍，名稱清單則涵蓋已知具有特殊權力的動態群組。不在清單上的動態群組能做到它的檔案所允許的一切，因此授予之前請先檢查該群組能讀取什麼。
- `apply` 與 `allow` 會檢查主機上的群組（`getent group`），helper 在每次啟用時會再檢查一次。消失的群組會被回報為需要手動處理，並使該次啟用被拒絕。

#### Order of operations and removal

- 先安裝固定版本的 helper：當 `/usr/local/libexec/lcm-deploy-helper` 不是目前執行的 build 時，`host allow` 會拒絕 `instances`、`groups`、`after`、`wants` 或 `backup.tools`。較舊的固定版本 helper 會嚴格解析 `host.json`，並拒絕每個服務的每個操作。請先執行 `sudo bin/lcm host apply`。
- 從 `services` 移除的服務，當 `apply` 為它建立的帳號（或建置帳號）仍然存在（comment 為 `LCM service <name>` 或 `LCM build <name>`）時，會由 `apply` 回報。其他部署工具擁有、屬於 root 的 `/opt/<name>/releases` 不會被回報。
- 它的帳號、目錄、release 與 unit 都會保留。它儲存的路由選項（`/var/lib/lcm-ingress/routes/<name>.json`）會被移除，讓再次被授權的服務從沒有選項的狀態開始。LCM 在服務仍被授權時，也會透過 helper 移除它取消管理的服務的選項。

### Journal grants

Deploy helper 的 `output` operation 為控制台的[服務輸出](services.md#服務輸出)讀取 journal。它只讀取，不改變任何東西，也不記錄在 ledger。

- 對 managed 服務，它讀取 helper 為該服務寫入的單元（沒有指定實例時，所有實例一起讀）。服務的 `services.<name>` 項目就是授權。
- 對 LCM 沒有部署的一般 systemd 單元，`host.json` 的 `components.journal` 列出可以讀取的 system 單元，最多 32 個，每個是 `app.service`、`app.socket`、`app.timer` 或 `app.target` 這類單元名稱。`lcm.service` 與以 `lcm-` 開頭的單元會被拒絕。這份清單需要 `components.deploy`。
- 新增或移除單元請用 `lcm host journal`，不要手動編輯：

```sh
sudo bin/lcm host journal app.service [--check]
sudo bin/lcm host journal --remove app.service [--check]
```

  它會驗證整份設定，以原子方式重寫 `host.json` 並保留其他內容；已安裝的 helper 比此 build 舊時會拒絕執行（先執行 `sudo bin/lcm host apply`）。`--check` 不改變任何東西，仍有待處理的變更時以 3 結束。
- `lcm host status`（在 `deploy` 之下）、`GET /api/v1/host/components` 與主控台的主機元件卡片會列出 `components.journal` 的單元（[operations.md](operations.md#元件狀態)）。
- Helper 從 `/` 以固定環境與 30 秒執行 `journalctl -u <unit> -n N -o short-iso --no-pager`，請求中只有單元與行數會進入指令。它會移除控制字元、截斷過長的行與總量，也不會把文字寫入自己的日誌。`lcm` 沒有一般性的 journal 規則。

### Build

`build` 複製 checkout 時不含 `.git` 目錄。建置會以 `LCM_COMMIT` 取得 commit，且不可依賴 git metadata。checkout 的 `HEAD` 必須是所要求的 commit，這是在不以 root 執行 git 的情況下，從 `.git` 讀取的。

#### Build sandbox

建置以建置帳號 `lcmb-<service>` 執行 `sh build.sh`（指令寫在 root 擁有的檔案中，因此 systemd 不會展開任何內容），使用 `systemd-run --wait --pipe --collect`，工作目錄是建置的 `src/`。

- 強化設定：`ProtectSystem=strict`（只有 `src/`、`home/` 與該服務的快取可寫）、`ProtectHome=yes`、`PrivateTmp=yes`、`PrivateDevices=yes`、`NoNewPrivileges=yes`、不授予任何 capability、`RestrictSUIDSGID=yes`，以及核心、時鐘與主機名稱的保護。
- `/var/lib/lcm-build` 與 `/var/cache/lcm-build` 會被空的唯讀檔案系統取代，只把這次建置的目錄綁定回來。`ProtectProc=invisible` 會隱藏其他行程（`/proc/cpuinfo`、`meminfo` 與 `stat` 仍可讀取）。
- `InaccessiblePaths=`：LCM 的資料、`/etc/lcm`、helper 的 ledger 與 `backup.dir`。
- 限制：`RuntimeMaxSec=` 為請求的逾時時間，`MemoryMax=4G`，`TasksMax=4096`。
- 環境變數是固定的：`PATH`（所要求 runtime 的 `bin` 在最前面）、`HOME`（建置的 `home/`）、`LANG`、`LCM_COMMIT`、`LCM_CACHE_DIR`、`XDG_CACHE_HOME`、`npm_config_cache`、`GOCACHE`、`GOMODCACHE`，有輸入時還有 `LCM_INPUTS_DIR=/run/lcm-build/inputs`。
- 每個建置輸入以唯讀方式綁定在 `/run/lcm-build/inputs/<name>`（位於唯讀 tmpfs 上）。建置帳號需要有其檔案的讀取權限。

建置的網路：`IPAddressDeny=localhost` 讓網路仍可用來取得相依套件，但會封鎖 loopback（`127.0.0.0/8` 與 `::1`）。`/etc/resolv.conf` 中位於 `127.0.0.1` 與 `::1` 以外的 loopback 位址的名稱伺服器是允許的（`IPAddressAllow=`，例如 systemd-resolved 的 stub `127.0.0.53`）。只在 `127.0.0.1` 或 `::1` 的解析器仍會被封鎖，建置因此無法解析名稱。這在 cgroup v2 與它的 BPF 防火牆可運作的環境中有效（[Sandbox requirements](#sandbox-requirements)）。

這不是與主機的隔離：機器的其他位址（LAN、tailnet）、Unix socket（包含 abstract）與位址家族都沒有限制。監聽在非 loopback 位址的服務，或建置帳號可以開啟的 Unix socket，仍可從建置中連到。

#### Build disk use

- 當 `/var/lib/lcm-build`（以及位於另一個檔案系統時的 `/var/cache/lcm-build`）的可用空間少於 2 GiB 或 100,000 個 inode 時，建置不會開始。它會先清空超過 4 GiB 的快取。
- 執行中的建置，在原始碼、home 與快取合計超過 16 GiB 或 2,000,000 個項目，或剩餘空間少於 512 MiB 或 20,000 個 inode 時會被停止。兩者每 10 秒測量一次。
- 巢狀深度超過 256 層目錄，或測量時間超過 30 秒的目錄樹，視為超過上限（快取會被清空，執行中的建置會被停止）。目錄樹透過目錄 descriptor 走訪，因此很深的鏈結不會增加每個項目的成本。
- 每個服務保留最近 3 個建置。較舊的建置在一次建置之後移除，而且只在沒有其他操作持有該服務的鎖時才移除，因此安裝不會失去它正在複製的建置。
- `install` 會移除超過 20 個之後最舊的 release，但不包含目前與前一個 release。

### Service units

`activate` 依內建範本寫入 `/etc/systemd/system/<service>.service`：

| 設定 | 值 |
|---|---|
| `User=`、`Group=` | 服務帳號 |
| `WorkingDirectory=` | `/opt/<service>/current` |
| `ExecStart=` | runtime 的 `node` 或 `python3` 加上 release 檔案，或 release 自己的執行檔，再加上啟動引數 |
| `EnvironmentFile=` | `/etc/<service>/env` |
| `Environment=` | `PORT=<port> HOST=127.0.0.1`（使用 runtime 時還有 `PATH`） |
| `Restart=` | `on-failure` |
| `ReadWritePaths=` | `/var/lib/<service>` |
| `After=`、`Wants=`、`SupplementaryGroups=` | 授權的 `after`、`wants` 與 `groups`（`after` 會擴充 `After=`） |

- 強化設定沿用 build sandbox 的，再加上 `UMask=0027` 與 `ProtectProc=invisible`（同時隱藏建置樹）、`SocketBindAllow=tcp:<port>` 搭配 `SocketBindDeny=any`、`RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX AF_NETLINK`（netlink 讓 Node 能列出網路介面）與 `PrivateIPC=yes`。
- 連接埠限制需要啟用 libbpf 的 systemd（[Sandbox requirements](#sandbox-requirements)）。沒有時，systemd 會接受這兩項設定但忽略它們。
- systemd 無法同時限制位址，因此 `HOST=127.0.0.1` 只是告知服務的值，而不是強制執行的。對外連線維持開放。
- 服務的 env 檔不可以任何形式設定 `PORT` 或 `HOST`（讀取方式與 systemd 相同，包含 `export`、引號與續行）；它們來自 `host.json`。

啟用順序：

1. 先執行選用的 migration，以服務帳號在新 release 中執行，使用相同的 sandbox 與 env 檔。失敗時不會切換任何東西。
2. `current` 與 `previous` 連結以原子方式切換。
3. 變更過的 unit 以 `systemd-analyze verify` 檢查，unit 有變更或 systemd 回報 `NeedDaemonReload` 時會 reload。任何一步失敗時，會還原先前的 unit 與連結。
4. unit 被啟用並重新啟動。
5. 超過 `keepReleases`（2-20，預設 3）的 release 會被移除，目前與前一個 release 絕不會被移除。

健康檢查與切回是 LCM 的工作：受管理服務的回復會啟用較早的 release（[services.md](services.md#managed-服務)）。

#### Instance units

有 `instances` 的授權，每個 instance 會得到一個完整呈現的 unit：`/etc/systemd/system/<service>@<instance>.service`（沒有 systemd 範本，也沒有 drop-in）。它是服務的範本，並加上：

- `EnvironmentFile=/etc/<service>/env`，接著是 `/etc/<service>/<instance>.env`；
- `Environment=LCM_SERVICE=<service> LCM_INSTANCE=<instance>`；
- 只有在被授予連接埠時，才有 instance 的 `PORT`、`HOST` 與 `SocketBindAllow=`（`SocketBindDeny=any` 則一律存在）；
- 服務與 instance 的群組，以及 instance 的 `ExecStart` 與限制。

instance 的 env 檔不可設定 `PORT`、`HOST`、`LCM_SERVICE` 或 `LCM_INSTANCE`。有 instance 的服務的共用 env 檔不可設定 `LCM_SERVICE` 或 `LCM_INSTANCE`。無論順序為何，systemd 都讓 `EnvironmentFile=` 覆蓋 `Environment=`。

對 instance，`activate` 會：

1. 執行 migration（使用共用 env 檔，沒有 `PORT`、`HOST` 或要綁定的連接埠），並發布一次。
2. 寫入有變更的 unit，一次切換連結，以一次 `systemd-analyze verify` 驗證所有變更的 unit 並 reload。失敗時全部還原。
3. 對不再被要求的 instance 的 unit，以及已轉換的服務的 `<service>.service`，執行 `systemctl disable --now`，對新 unit 執行 `systemctl enable`。
4. 對每個已啟用的 instance 執行一次 `systemctl restart`，並移除孤立的檔案。

- 啟用狀態是每個 instance 的期望狀態：以名稱停止（`disable --now`）的 instance 會保留它的新 unit，但不會啟動。最後一個已啟用的 instance 不能以名稱停止。
- 服務的 `stop` 會停止 helper 為它寫入的每個 unit。stopped 模式的 `backup` 與 `restore` 會停止所有 unit，並只重新啟動原本在執行的那些。

### Backups

設定 `backup.dir` 後，deploy helper 會備份與還原受管理服務的資料（[services.md](services.md#備份與還原)）。它的操作 `backup`、`restore`、`backups` 與 `prune` 記載於協定參考；本節講的是主機端。沒有 `backup.dir` 時，這些操作會被拒絕（[install.md](install.md#主機設定)）。

#### Prerequisites

- `sqlite` 與 `files` 來源不需要安裝任何東西。`postgres` 與 `mongodb` 來源需要分別安裝 `pg_dump`/`pg_restore` 與 `mongodump`/`mongorestore`。
- 不要把 `backup.dir` 放在 `/home`、`/root` 或 `/run/user` 底下：sandbox 會隱藏它們。

#### Layout

`<backup.dir>/<service>/<id>/`（root 0700）存放 `manifest.json` 與每個來源一個 artifact，全部為 root 0600。id 與 release 的相同（UTC 時間加八位十六進位數字），還原前所做的複本會在前面加上 `pre-restore-`。

| Artifact | 來源 |
|---|---|
| `000-files.tar` | `files` |
| `001-sqlite.db` | `sqlite` |
| `002-postgres.dump` | `postgres` |
| `003-mongodb.archive` | `mongodb`；使用 `users: true` 時還有 `003-mongodb-admin.archive`（`admin` 資料庫）與 `003-mongodb-users.bson`（它的使用者，由還原使用者前的檢查讀取） |
| `004-command.out` | `command` |

- manifest（嚴格解碼，由 root 寫入）記錄服務、id、種類、模式、建立時間、當時的目前 release、每個來源的 artifact 或 `absent`（以及 SQLite 資料庫的權限位元），還有每個 artifact 的名稱、大小與 SHA-256。
- 備份目錄中沒有任何東西是服務可以寫入的；unit 與 build sandbox 都會隱藏它。
- `.stage-*`、`.tmp-*` 與 `.del-*` 項目是未完成操作留下的殘餘，會由下一次備份、還原或 prune 移除。無法移除的目錄樹會被改名為 `.del-stuck-*`。清掃無法移除的殘餘會被略過，並在回覆的 log 中指名；兩者都不會阻擋服務的操作，下一次清掃會再嘗試。

#### Backup worker and trust

備份 worker 是固定版本 helper 的受限子指令（`lcm backup-worker`），以服務帳號透過 `systemd-run` 啟動。

- Sandbox：`ProtectSystem=strict`，只有暫存輸出與服務自己的資料目錄可寫（備份不會寫入它，但 SQLite 必須在那裡為乾淨關閉的 WAL 資料庫建立 `-shm` 檔）、`ProtectHome`、`PrivateTmp`、`PrivateDevices`、不授予 capability、`NoNewPrivileges`、`SocketBindDeny=any`、`RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX`、`UMask=0077`。LCM 的資料、`/etc/lcm`、ledger 與建置樹都無法存取。會載入 `EnvironmentFile=/etc/<service>/env`。
- 限制：`RuntimeMaxSec`、`MemoryMax=2G`、`TasksMax=512`、`LimitFSIZE`、`LimitCORE=0`。
- 備份目錄會被空的唯讀檔案系統取代，只把這次操作的暫存目錄綁定回來：`in`（root 寫入的規格，唯讀）與 `out`（worker 的輸出）。
- worker 會把自己標記為不可傾印（undumpable）。這只縮小了 descriptor 的風險，因為它啟動的程式又是可傾印的。
- `mode: stopped` 會在備份前後停止 unit，並在它原本在執行時重新啟動，備份失敗時也一樣。helper 對它寫入的 unit 一律發出 stop，因此崩潰後等待重新啟動的服務（`activating`、`auto-restart`）也會被停止。之後 unit 不是 inactive 或 failed 時，操作會被拒絕且不改變任何東西。還原以同樣方式在建立還原前複本之前停止 unit。

root 把 `out` 視為不可信：

1. 由於服務帳號在 worker 結束後仍可能持有 descriptor，root 會先接管該目錄（擁有者 root、0700，透過一個與它所檢視的目錄核對過的 descriptor），並重新測量。其中的每個目錄在讀取或移除之前，都以同樣方式透過 descriptor 並在上限內接管。
2. root 拒絕結果與預期 artifact 以外的任何項目，並透過限定在該目錄內的目錄樹開啟它。
3. 它只接受服務帳號擁有的一般檔案，並檢查備份檔案系統有足夠空間（執行中的備份必須在備份集之外保留 512 MiB 與 20,000 個 inode）。
4. 它在雜湊位元組的同時，把它們複製到新的 root 擁有的目錄，寫入 manifest，並把目錄改名到定位。

上限：一個備份集最多 32 GiB，一個檔案封存最多 2,000,000 個項目。暫存輸出與建置一樣每 10 秒測量一次，可用空間少於 2 GiB 或 100,000 個 inode 時，操作不會開始。

還原的信任：

- 還原會在把每個 artifact 複製到服務帳號可讀的暫存目錄時，驗證 manifest 與它的 SHA-256，worker 也會再檢查一次。它以服務帳號執行，因此還原寫不了任何一個被入侵的服務寫不了的東西。
- 在取代任何東西之前，helper 會檢查暫存備份集、還原前複本（依被取代的資料大小估算）與復原（undo）暫存所需的空間。
- 還原 worker 透過限定在資料目錄內的根目錄解開內容。它拒絕絕對名稱、`..`、連結、裝置、pipe、特殊 mode 位元與重複名稱，並把每個來源換入到它的目標旁邊。放在資料目錄中的連結會被取代，絕不會被跟隨。SQLite 檔案的 `-wal`、`-shm` 與 `-journal` 會先被移除。
- 還原後的 SQLite 資料庫保留它所取代檔案的權限位元，否則使用備份集中記錄的位元，再否則為 `0640`。特殊位元絕不會被設定。

資料庫工具：

- Postgres 與 MongoDB 由它們的官方工具（`pg_dump`、`pg_restore`、`mongodump`、`mongorestore`）處理，由 worker 以服務帳號執行。
- helper 以 root 取用 `backup.tools` 為某個工具指定的路徑，否則在 `/usr/bin` 或 `/usr/local/bin` 尋找。在停止任何東西之前，它會拒絕不存在，或可能被 root 以外的人取代的工具（檔案、它的連結與上方每個目錄都必須屬於 root，且群組與其他人不可寫入）。指名的工具檢查失敗時會被拒絕，沒有備用方案。
- `host apply` 會對 `backup.tools` 執行同樣的檢查（失敗時需要手動處理），並提示其他人無法執行的工具，因為 worker 是以服務帳號執行它。
- 資料庫驗證使用服務帳號所擁有的方式：peer 驗證或它的 env 檔中的 `PG*` 變數，MongoDB 則是 `MONGODB_URI`。

#### Backup credentials

選用的 `/etc/<service>/backup.env`（root:root 0600；helper 會拒絕任何其他人可讀取的檔案）只由備份與還原 worker 在服務的 env 檔之後載入，服務的 unit 絕不會載入它。其中具有 `backup` 與 `restore` 角色的 `MONGODB_URI` 會覆蓋服務自己的。

- 請手動建立 `backup.env`；`apply` 不會建立。instance 名稱 `backup` 為它保留。
- 當 `backup.env` 存在時，具有 `command` 來源的備份會被拒絕，因為該來源會執行 release 的程式，而它由服務的文件選定。
- worker 把自己標記為不可傾印，讓它自己的環境（`backup.env` 載入的地方）對該帳號封閉。`pg_dump` 與 `pg_restore` 以同樣方式從它們的環境讀取 `PG*` 變數。
- MongoDB 工具只從 worker 私有 `/tmp` 中權限 0600 的 `--config` 檔取得連線字串，不透過環境變數或引數。它們是可傾印的，因此在 `mongodump` 或 `mongorestore` 執行期間，服務帳號的任何行程都能開啟 `/proc/<tool pid>/root/tmp/lcm-mongo-*/config.yaml` 並讀取 URI。`ProtectProc=invisible`、Yama 的 `ptrace_scope` 與 `PrivateTmp` 都擋不住這點。
- 結果：監看備份或還原的被入侵服務可以取得備份憑證。`backup.env` 只能讓這些憑證不被未被入侵的服務、它的設定與其他服務取得。除了 `backup` 與 `restore` 之外，不要給該 MongoDB 使用者任何權限，並在懷疑遭到入侵後輪替它。

#### Residual risk

接管 `out` 能阻止該帳號新增項目，或建立檔案來擴大備份集。但它先前已開啟、可寫入的檔案，在 worker 結束後仍可以在備份檔案系統上繼續成長，直到 root 複製它（複製只取它所見的大小，到此為止）且暫存目錄被移除。請把 `backup.dir` 放在與 `/var/lib` 相同的檔案系統上（服務本來就能在那裡寫滿磁碟），或在備份檔案系統上設定配額。兩者不同時，`lcm host apply` 會印出提示。

#### Retention

`keep` 由 `prune` 套用。LCM 在每次備份成功後執行 `prune`。

- 最新的備份集絕不會被移除，manifest 無法讀取的備份集與不滿 7 天的 `pre-restore` 備份集也不會。
- 備份集在刪除前會先被改名，因此只刪除一半的備份集絕不會被列出。

#### Restoring

使用主控台或 `lcm resource action <service> restore [--backup-id <id>]`。還原會停止服務，因此請像部署一樣安排時間。

- 若還原或之後的檢查失敗，會放回還原前複本。若連這步也失敗，服務會被刻意留在停止狀態，資料處於半還原狀態（結果會顯示 `leftStopped`），訊息會指出要手動還原的備份集（以該 `backupId` 執行 `restore`）。還原前複本至少保留 7 天。
- LCM 不記錄被複製過來的備份集，因此它會要求 helper 列出備份集（`backups`），並記錄它要還原的那一個。manifest 無法讀取的備份集不會被提供。還原會依 manifest 驗證每個 artifact，所以受損的複本會在改變任何東西之前被拒絕。
- 在新機器上，原封不動地複製備份集目錄 `<backup.dir>/<service>/<id>/`（root 0700，檔案 root 0600；它上方的 `<service>` 目錄也必須是 root 0700，否則 helper 會拒絕還原），並在服務第一次部署之後還原。完整程序見 [migration.md](migration.md#步驟)。

#### MongoDB specifics

- 對使用 `all` 或 `users` 的來源，`MONGODB_URI` 不可有資料庫路徑：工具會把路徑當作 `--db`，只傾印該資料庫而不報錯，或拒絕 `admin` 資料庫。檢查會在停止服務之前拒絕它（stopped 模式的備份或還原），worker 也會再檢查一次。
- 以 `authSource` 指定 MongoDB 使用者所在的資料庫：`mongodb://lcm-backup:<password>@127.0.0.1:27017/?authSource=admin`。
- 還原使用者時，備份集中需要有 `MONGODB_URI` 的使用者（在它的 `authSource` 資料庫中），因為 `mongorestore` 會移除備份集所沒有的每個使用者，之後的備份與復原將無法登入。還原會先以 `bsondump` 讀取備份集的使用者，使用者不存在時會拒絕，且不停止或改變任何東西。請在它必須保留下來的第一次備份之前，先建立備份使用者。
- 使用者與角色會連同 `admin.system.version` 一起還原，MongoDB 需要它才能接受它們。
- `restoreUsers`（[services.md](services.md#備份與還原)）是還原觸及 MongoDB instance 的 `admin` 使用者與角色的唯一方式。`users: true` 是為只服務這個服務的 `mongod` 儲存它們。
- 使用 `all` 的備份集也在主封存中包含 `admin` 資料庫，連同密碼雜湊，即使沒有 `users` 也一樣；備份集只有 root 能讀取。只對專屬於該服務的 `mongod` 使用 `all`：worker 以服務的帳號寫入封存，因此被入侵的服務可以把額外的資料庫或使用者放進備份集，之後的還原（搭配 `restoreUsers` 時連帳號也）會套用它們。

## Ingress

設定 `components.ingress` 後，LCM 擁有該網域的一個 nginx 站台，並依 `host.json` 與服務的路由選項整份渲染它。它會保留 certbot 與它的 timer。`components.ingress` 為 `null` 時，不會為 ingress 安裝任何東西，關閉它也不會移除任何東西。

- `apply` 需要 nginx（`/usr/sbin/nginx`），缺少 certbot 時會回報。
- 啟用 ingress 元件時，`apply` 也會安裝 deploy helper 的檔案（wrapper、固定版本的 helper、sudoers 規則、ledger），LCM 透過它套用路由變更。`components.deploy` 為 false 時，helper 會拒絕所有部署與備份操作。
- `apply` 在 deploy helper 與 ingress 站台之後才收斂資安元件，因此一次執行就能安裝兩者。站台需要手動處理時，資安元件會等待。

### Ingress configuration

`host.json` 中的 `components.ingress`。`lcm host init` 的旗標 `--ingress-domain` 與 `--ingress-email`（必須一起使用）以及 `--ingress-webroot`，會設定 `domain`、`tls.email` 與 `acmeWebroot`；其他一切都靠編輯檔案設定。

```json
{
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
}
```

| 鍵 | 意義 |
|---|---|
| `domain` | 小寫網域名稱，即站台的 `server_name` |
| `listen` | 兩個 server 都綁定的 IP 位址（標準形式，至多 8 個）；留空則綁定所有位址（IPv4 與 IPv6） |
| `acmeWebroot` | 預設 `/var/www/lcm-acme`。不可在系統目錄樹、home 目錄或 `/var/lib` 內，也不可與靜態目錄重疊 |
| `tls.email`、`tls.keyType` | certbot 的帳號 email 與金鑰類型（`ecdsa`，預設，或 `rsa`） |
| `hsts` | 從每個 location 送出 `Strict-Transport-Security: max-age=31536000`（預設關閉） |
| `wellKnown` | 網域層級的檔案 `assetlinks.json`、`security.txt` 或 `apple-app-site-association`，每個都指向一個最大 64 KiB、由 root 擁有的檔案。內容會被複製，並以固定的媒體類型提供在 `/.well-known/<name>`；`/.well-known/` 的其他部分回應 404 |
| `adopt` | `sites-enabled` 中手工建立的站台，第一次套用時會停用它的連結（[Cutover](#cutover)） |
| `legacyLock` | `/run` 底下的鎖檔，手寫腳本在編輯 nginx 時仍會取用它。它存在時，除了 revert 之外，站台的每一次變更都會等待它（`host` 指令最多一分鐘，deploy helper 為 30 秒），之後以 busy 拒絕 |

- 在已有憑證的主機上，請把 `acmeWebroot` 設為 certbot 目前使用的 webroot（更新設定中的 `webroot_path`），讓 cutover 不改變 certbot 的任何檔案。
- 任何能讀取 `legacyLock` 檔案的人都能持有它。專案不再編輯 nginx 之後，請從 `host.json` 移除 `legacyLock`。

### Ingress files

| 路徑 | 擁有者與權限 | 內容 |
|---|---|---|
| `/etc/nginx/sites-available/lcm-ingress.conf` | root 0644 | 渲染出的站台。它的第一行是 LCM 的標記；沒有標記的檔案絕不會被取代 |
| `/etc/nginx/sites-enabled/lcm-ingress.conf` | root 連結 | 指向站台的連結 |
| `/var/lib/lcm-ingress/` | root 0700 | `routes/<service>.json`（已接受的路由選項）、`last-apply.json`、`previous.conf`（上一次變更前的站台）、`adopted.json`（cutover 停用的每個連結）、`renewal-original.json`（`apply` 第一次變更之前的更新設定）、`reverted.json` |
| `/var/www/lcm-ingress/well-known/` | root 0755 | nginx 提供的網域層級檔案的副本 |
| `<acmeWebroot>`（`/var/www/lcm-acme`） | root 0755 | certbot 的 webroot 驗證，在 80 埠提供 |
| `/etc/letsencrypt/renewal-hooks/deploy/lcm-ingress-reload` | root 0755 | `deploy/lcm-ingress-reload`：certbot 儲存更新後的憑證後，執行 `nginx -t`，再 reload |
| `/run/lcm-ingress.lock` | root 0600 | 讓站台的每一次變更依序執行 |

### Routes

路由的前綴、連接埠與靜態目錄只來自 `host.json` 中的 `services.<name>`。授權範例：

```sh
sudo bin/lcm host allow web --port 3200 --route /web/
sudo bin/lcm host allow app --port 3100 --runtime node24 --route /app/ --publish
sudo bin/lcm host allow docs --route /docs/ --publish
sudo bin/lcm host allow site --external --route / --static /var/www/site/current
```

- `route.prefix`：`/`，或以 `/` 結尾的絕對路徑，各段由字母、數字與 `._-` 組成，且沒有任何一段以 `.` 開頭（因此 `/.well-known/` 絕不會是前綴）。在各服務之間不可重複。前綴可以巢狀：最長的優先，而且一個服務的 location 不可位於另一個服務較長的前綴之內。
- 沒有路由選項時，路由會把前綴底下的所有請求代理到 `http://127.0.0.1:<port>/`（去掉前綴），或提供靜態目錄（`try_files $uri $uri/ =404`）。`/prefix`（沒有最後的 `/`）會重新導向到 `/prefix/`。
- `external: true`：LCM 不擁有該服務的行程或帳號。`apply` 與 `allow` 不會為它建立任何東西，deploy helper 會拒絕它的部署與備份操作，路由有靜態目錄時 `port` 為選填。外部服務沒有 runtime 或輸入。
- 呈現選項（代理 location、SPA fallback、404 頁面、immutable 目錄、下載、重新導向、CSP）屬於服務的文件；[services.md](services.md#路由) 說明它們、LCM 如何把它們送給 helper，以及拒絕時如何顯示在服務上。

#### Static directories

`route.static` 是其內容出現在前綴位置的目錄：無論前綴為何，`/app/x.js` 都是 `<static>/x.js`。對前綴 `/`，LCM 寫入 nginx 的 `root <static>`；對其他前綴則寫入 `alias <static>/`。對 `/app/` 而言，若檔案在 `<dir>/app/...`，請把 `route.static` 設為 `<dir>/app`；若檔案直接在 `<dir>/...`，則設為 `<dir>`。

- 它不可位於系統目錄樹、home 目錄、`/var/lib`、`/var/log`、`/var/cache`、`/opt/lcm`、`backup.dir` 或受管理服務的目錄內。通往它的每一層目錄都必須由 root 擁有，且群組與其他人不可寫入。
- 受管理服務的 `route.static` 為空，或為它的發布目錄 `/opt/<name>/www`，deploy helper 會把每個 release 的靜態內容發布到那裡（[services.md](services.md#靜態內容)）。`--publish` 會設定它；`allow` 與 `apply` 會為每個有路由的受管理服務建立它（root 0755）。
- 發布時會寫入新增與變更的檔案，`.html` 檔最後寫入，把啟用時間設為每個已發布檔案的修改時間，並移除 release 中沒有的內容，但文件的 `retain` 目錄底下、比 `retainDays` 新的檔案除外。沒有連接埠的服務只做發布。
- `route.static` 可以是符號連結，例如指向 `releases/<id>` 的 `/var/www/site/current`，條件是該連結屬於 root（位於只有 root 能寫入的目錄中）。它的目標只解析一次，名稱中不可有 `..`，且必須通過上述所有規則，路徑中也不可再有其他連結。
- 站台寫入的是連結，不是目標，因此 nginx 會在每次請求時跟隨它，切換 release 不需要新的站台。每當渲染站台時（`apply`、`ingress.apply`、`host cert issue`）都會再次檢查目標，被拒絕的目標會讓該次變更停止，並保留已安裝的站台。

### What reaches nginx

文件不含 nginx 語法。location 來自固定的範本，每個值都以嚴格的文法檢查，並由渲染器再檢查一次，渲染器會把它寫在雙引號內。文法為：由字母、數字與 `._-` 組成各段的路徑、分類、媒體類型與重新導向狀態碼的固定詞彙、最大 64m 的大小、最長 1h 的逾時，以及不含引號、反斜線、`$`、大括號、逗號或換行的 CSP 子集。

- 每個靜態 location 都會加上 `disable_symlinks if_not_owner from=<static>`（在靜態目錄底下，連結只會被跟隨到屬於該連結擁有者的檔案；目錄本身可以是連結），並對任何一段以 `.` 開頭的路徑回應 `404`。網域的 `/.well-known/` 是它自己的 location。
- 每個 location 都會重複完整的標頭集合（`X-Content-Type-Options`、`Referrer-Policy`、啟用時的 HSTS、服務的 CSP 或 CSP-Report-Only），因為 location 中的 `add_header` 會取代繼承來的標頭。它也會設定 `$lcm_service` 與 `$lcm_category`。
- 代理 location 會包含 `/etc/nginx/lcm/hooks/<service>/<category>-*.conf`（沒有符合項目的 glob 是有效的），資安元件在那裡加入它的觀測規則。

### Applying the site

`apply`、`host cert issue`、`host ingress revert` 與 deploy helper 的 `ingress.apply` 以相同方式變更站台，並持有 `/run/lcm-ingress.lock`（以及存在時的 `legacyLock`）。

1. 渲染整個站台。當某個值、靜態目錄、well-known 檔案，或 `/etc/nginx/lcm/hooks` 中的 hook 檔（它必須與它的目錄一樣屬於 root）未通過檢查時會被拒絕。站台最大為 1 MiB。
2. 複製 well-known 檔案，以原子方式寫入站台檔（先前的內容存到 `previous.conf`），啟用它並停用被採用的連結。
3. 以 `nginx -t` 測試完整設定，這正是 reload 會載入的內容。
4. reload nginx 並探測 `/.well-known/lcm-probe`，兩個 server 中的 nginx 都會自己以 `204` 回應它，探測對每個監聽位址（或 `127.0.0.1`）發出，透過 HTTP，有憑證時也透過 HTTPS，並以網域作為 `Host` 與 TLS server name。沒有任何服務的回應會決定站台是否保留。`lcm-probe` 不是 `wellKnown` 接受的名稱。
5. 任何一步失敗時，放回先前的檔案與連結，nginx 已載入變更時再 reload 一次。結果會記錄在 `last-apply.json`。

- 不再相符的服務已儲存路由選項（它的授權已變更，或檔案無法解碼）會被略過，讓該路由使用預設值。`apply` 會把它們回報為需要手動處理，`ingress.status` 與 `ingress.apply` 則回報為 `dropped`。
- `host apply --check` 在會變更檔案時，會印出渲染出的檔案以及採用的連結。
- LCM 把服務的路由選項送給 deploy helper（`ingress.apply`，見協定）。helper 把它們保存在 `/var/lib/lcm-ingress/routes/`，並在站台失敗時放回先前的選項。
- 站台從未安裝、已被 revert 或未啟用，以及被採用的站台再次啟用時，helper 的 `ingress.apply` 都會拒絕（因此 cutover 仍是管理員的步驟）。它在取得鎖之後會再檢查一次，而且它所套用的服務選項必須符合。
- `ingress.status` 回報設定所渲染出的站台的摘要、已安裝的站台與最近一次結果。以 root 執行的 `lcm host status` 也會比較它們；以其他使用者執行時，只檢查已安裝的站台是否為 LCM 的。本機上主控台的主機元件卡片與提示（[console.md](console.md#設定分頁)）與 `GET /api/v1/host/components` 會把渲染出的摘要與已安裝的摘要並列，並附上最近一次套用的結果，helper 可呼叫時透過 `ingress.status` 讀取。

### Certificates

certbot 保存憑證，並以它自己的 timer 更新。LCM 只變更更新設定，並安裝一個 reload hook。

- 站台套用之後，`apply` 會讓更新設定 `/etc/letsencrypt/renewal/<domain>.conf` 使用 webroot：它設定 `authenticator = webroot`、`webroot_path = <acmeWebroot>,` 與該網域的 `[[webroot_map]]` 項目，並保留其他每一行。該檔案在第一次變更之前的版本保存在 `renewal-original.json`，由 `host ingress revert` 放回。
- 更新設定中不是 `None` 的 `installer`（certbot 在更新時會編輯 nginx 的檔案），`apply` 會回報為需要手動處理。站台無法套用時，更新設定不會被動到。
- `apply` 會安裝 deploy hook `lcm-ingress-reload`，並回報其他 deploy hook（例如手工建立的 reload），但不會移除它們。

新機器上的第一張憑證：在憑證存在之前，`apply` 會以 ACME location 提供 80 埠。然後執行：

```sh
sudo bin/lcm host cert issue
```

它會先套用不含 TLS 的站台，執行 `certbot certonly --webroot -w <acmeWebroot> -d <domain> --email <email> --key-type <keyType> --agree-tos -n`，再套用含 443 埠 server 的完整站台。網域已有憑證時它會拒絕。另見 [install.md](install.md#安裝新主機)。

### Cutover

要接管一台站台是手工建立的主機，請在 `adopt` 指定該站台，然後：

1. 執行 `sudo bin/lcm host apply --check`。檢視渲染出的站台，以及停用被採用站台的那一行（它在 `sites-available` 中的檔案會保留）。
   - 當 `host ingress revert` 無法再次啟用該站台時，會拒絕採用：它的連結必須指向 `sites-available` 中只有 root 能寫入的檔案。
   - 渲染出的站台提供 HTTP/1.1；使用 `http2` 的手工站台會失去它。
2. 停止仍在編輯 nginx 的腳本，或設定 `legacyLock`。避開憑證更新前後的日子。
3. 執行 `sudo bin/lcm host apply`。第一次套用會停用被採用的連結，並把它記錄在 `adopted.json`（之後的 `adopt` 會加入該記錄）。
4. 專案不再編輯 nginx 之後，從 `host.json` 移除 `legacyLock`。

專案在 LCM 之外仍在使用的 root 部署工具，必須列在 `components.security.watch.deploy`，否則它們就不再被監看（[Component configuration](#component-configuration)）。

### Revert

```sh
sudo bin/lcm host ingress revert --check
sudo bin/lcm host ingress revert
```

`--check` 會為每個步驟（連結、站台檔、更新設定）印出 `would change: <what>`，或 `unchanged: the ingress site is not installed`，有變更待處理時以結束碼 3 結束。它像真正執行一樣驗證已記錄的連結與保留的更新設定，但不取得鎖，也不測試或 reload nginx，因此只有真正執行才會發現 `nginx -t` 失敗。

真正執行時：

1. 停用 LCM 的站台，並以它記錄的連結再次啟用每個被採用的站台（沒有記錄時為 `sites-available/<adopt>`）。
2. 測試並 reload nginx，失敗時放回 LCM 的站台。
3. 移除 `lcm-ingress.conf`。能讀取時會留一份副本到 `previous.conf`；移除時只檢查標記行。
4. 放回 `apply` 變更之前的更新設定。
5. 把站台標記為已 revert（deploy helper 之後會拒絕 `ingress.apply`）。

Revert 不會等待 `legacyLock`，因此鎖被持有時仍可以退回。下一次 `apply` 會再次安裝站台；要保持 reverted 狀態，請先把 `components.ingress` 設為 `null`。

## Machine power helper

註冊 [Machine](machines.md) 會啟用觀測，但不授予電源權限。`LCM_MACHINE_POWER` / `--machine-power` 預設為 false（[operations.md](operations.md#設定)）。標準安裝（`components.machinePower` 預設為 false）與註冊都不能確立 helper 已就緒，已安裝的檔案也不能證明主機已通過驗證。每次安裝都需要自行做這些檢查：協定與假指令測試無法確立下列主機部署特性。

[helper 原始碼契約](../../internal/machine/power/README.md#deployment-contract-for-parent-integration)是固定路徑、檔案擁有者與權限、協定、ledger 初始化與作業系統檢查的依據。

### Files and sudo rule

設定 `components.machinePower: true` 後，`lcm host apply` 會安裝：

| 路徑 | 內容 |
|---|---|
| `/usr/local/libexec/lcm-machine-power` | root 擁有的 wrapper `deploy/machine-power`。它不接受引數、清空環境變數，只呼叫固定版本執行檔的 `machine-helper` 指令 |
| `/usr/local/libexec/lcm-machine-helper` | 固定版本的執行檔，是執行 `apply` 的已審查執行檔的副本。該執行檔不同時，`apply` 會取代這個固定版本，這需要重新驗證 |
| `/etc/sudoers.d/lcm-machine-power` | `deploy/machine-power-sudoers`：`lcm ALL=(root) NOPASSWD: /usr/local/libexec/lcm-machine-power ""`。在 wrapper 與固定版本之後安裝，並以 `visudo` 驗證（先檢查暫存檔，再檢查整份設定；失敗時會再次移除） |

- sudoers 規則最後的空引數字串是必要的。不要為機器電源授予任意的 `lcm`、shell 或 `systemctl` 執行權限。
- helper 把 stdin 與處理時間限制在 30 秒，client 的呼叫限制在 35 秒。
- helper 的上層目錄必須是受信任的。絕不要把服務帳號可寫入的自我部署執行檔當作特權 helper。

### Configuration and ledger

只有 root 能讀寫的設定與收據 ledger 需要手動佈建一次。`lcm host apply` 會把它們回報為尚未佈建，但絕不會建立它們，因為遺失後再次初始化的 ledger 會隱藏收據。

- `/etc/lcm/machine-power.json` 只有 root 能存取。它的 `controllerID` 等於已註冊 Machine 不可變的 ID，而不是它的名稱。
- 請在 `machine-power.json` 固定在本機驗證過的 systemd 主版本。
- 請讓 `recoveryReady` 維持 false，直到驗證過啟動復原會在每個寫入路徑與自動化之前，先還原未完成的操作與維護閘門。
- 變更註冊或 helper 版本需要重新驗證；複製已啟用的範例不算就緒檢查。
- 獨立、由 root 擁有的 `/var/lib/lcm-machine-power` 收據 ledger 與鎖，依契約規定持久佈建。請讓它們在重新開機、controller 備份與還原，以及執行檔回復之後都保留下來。
- 絕不要刪除或重設 ledger、重複使用操作 ID，或取代使用中的鎖。收據遺失或還原後已過期時，需要停用控制並做外部對帳。
- ledger 永久保留 ID，達到 10,000 筆時拒絕新的收據，單次寫入超過 16 MiB 時以 fail closed 處理。它沒有自動清理，因此請在達到這些上限之前，安排經過審查的容量或遷移程序。

### Before enabling control

- 獨立驗證 Linux、systemd 與 logind 的相容性、已啟用的 `lcm.service` 自動啟動、啟動閘門與手動復原。
- 停用新的電源提交時，仍必須允許為了復原而查詢收據。`recoveryReady=false` 會封鎖控制，同時對有效的既有設定與儲存保留查詢。controller 的查詢在 `LCM_MACHINE_POWER=false` 時也仍可使用。
- helper 會拒絕有登入 session 與 inhibitor 的情況。電源請求會自行進入維護，並以原因與機器名稱確認（[machines.md](machines.md#維護與電源請求)）。
- journal 權限是另一個獨立的部署選擇。限制 journal 存取時，基本快照仍可使用。不要以 root 執行 LCM，也不要自動加入廣泛的日誌讀取權限。

## Security component

選用的 `security` 元件安裝安全觀測的主機端：核心 audit watch、精選的 AIDE 完整性檢查、經過清理的 collector、Nginx 流量觀測，以及主控台主機控制所使用的受限 helper。原始碼在 `deploy/security/`（Python 3 標準函式庫，以 `python3 -I` 執行），內嵌於 `lcm`。本節負責安裝；行為、incident 與主控台見 [security.md](security.md) 與 [console.md](console.md#資安)。helper 契約（特權路徑、限制、收據、復原）見 [`deploy/security/README.md`](../../deploy/security/README.md)；另見 [architecture.md](architecture.md#套件契約)。

主控台的主機控制（incident 處理、通知設定、主機檢查）需要這個元件；它們的作用與驗證方式見 [security.md](security.md#操作者控制)。

### Component configuration

`host.json` 中的 `components.security`：

```json
{"components": {"security": {"machineId": "<immutable Machine ID>", "watch": {"deploy": ["/opt/extra"]}, "acceptExplained": true}}}
```

- `machineId` 是 collector 回報對象的已註冊 Machine。`lcm host init` 以 `--security-machine-id` 設定它。
- 監看的路徑是固定的分類加上 `watch`（每個分類最多 32 個絕對路徑）。不存在的路徑會被略過並回報。專案仍以自己的 root 工具部署的主機，必須把那些目錄列在 `watch.deploy`，否則它們就不再被監看。
- audit watch 記錄寫入與屬性變更。AIDE 檢查相同的路徑（`code` 分類除外），再加上 `sudo`、`sshd`、`nginx`、Python 執行檔、元件的程式，以及 `/etc/ld.so.preload`（即使它還不存在）。
- 完整性範圍本身有變更（新的授權、新的 `watch` 路徑）時，會多出沒有來源可以解釋的檔案，所以下一次 AIDE 檢查會回報它們，直到在本機審查並接受基準為止。
- `acceptExplained`（預設 `true`）讓檢查在每一項差異都可解釋時自行接受新基準；見 [AIDE baseline](#aide-baseline)。

| 分類 | 路徑 |
|---|---|
| `accounts` | `/etc/passwd`、`/etc/group`、`/etc/shadow`、`/etc/gshadow` |
| `ssh` | `/etc/ssh`、root 與 `/home` 底下帳號的 `~/.ssh` |
| `sudoers` | `/etc/sudoers`、`/etc/sudoers.d` |
| `cron` | `/etc/crontab`、`/etc/cron.*`、`/var/spool/cron/crontabs` |
| `systemd` | `/etc/systemd/system`、`/etc/systemd/user`、`~/.config/systemd/user` |
| `deploy` | `/usr/local/libexec/lcm*`、`/usr/local/bin/lcm`、`/etc/lcm`，以及 `services` 中每個授權的 `/etc/<service>`（[Service grants](#service-grants)），`external` 的除外 |
| `nginx` | `/etc/nginx` |
| `auth` | `/etc/pam.d`、`/etc/security`、`/etc/ld.so.preload`、`/etc/ld.so.conf`、`/etc/ld.so.conf.d` |
| `packages` | `/etc/apt/sources.list`、`/etc/apt/sources.list.d`、`/etc/apt/trusted.gpg`、`/etc/apt/trusted.gpg.d`、`/etc/apt/keyrings`、`/etc/apt/apt.conf.d` |
| `login` | `/etc/profile`、`/etc/profile.d`、`/etc/environment`、`/etc/bash.bashrc`，以及 root 與 `/home` 底下帳號的 `.bashrc`、`.profile`、`.bash_profile`、`.bash_login` |
| `firewall` | `/etc/ufw/applications.d` 與直接位於 `/etc/ufw` 的每個檔案，`user.rules` 與 `user6.rules` 除外：ufw 每次新增或移除規則都會重寫它們（封鎖工具一天會做很多次） |
| `code` | `services` 中每個授權的 `/opt/<service>`，`external` 的除外：只稽核，不納入 AIDE 基準，因為每次部署都會重寫它 |
| `probe` | `/var/lib/workstation-security/audit-probe`：只用於驗收探測，不可擴充 |

- collector 每分鐘為每個分類、登入 UID、有效 UID 與結果轉送一筆 audit 摘要，並附上記錄筆數，因此一次部署寫入數千個受監看的檔案也不會塞滿它的佇列。
- 摘要的規則鍵取自記錄本身的 `key=` 欄位，身分取自 `comm=` 之前的欄位，因此程式名稱無法冒稱其他分類或帳號。
- AIDE 會略過 `/opt/<service>`（每次部署都會改變它，release 由 root 擁有，且 LCM 會記錄每次部署）；`/opt/<service>` 上的 audit watch 仍然保留。它會檢查 `/etc/<service>` 與系統分類。

### Installed files

| 路徑 | 內容 |
|---|---|
| `/usr/local/lib/workstation-security/{runtime.py,install.py}` | collector 與報告程式；供本機操作者動作使用的安裝程式副本 |
| `/usr/local/libexec/lcm/security-host/helper.py` | 受限 helper（位於只有 root 能存取的目錄） |
| `/etc/sudoers.d/lcm-security-host` | 讓 `lcm` 只能以 helper 執行 `python3 -I` |
| `/etc/lcm/security-host/policy.json` | helper 政策：元件所渲染檔案的摘要、AIDE 排程、profile、Nginx 閾值 |
| `/var/lib/lcm-security-host/` | helper 的 journal 與本機核准收據 |
| `/etc/workstation-security/` | `collector.json`、`aide.conf`、`integrity.json`（監看範圍與 `acceptExplained`）、`ingest-token`（root 0600） |
| `/var/lib/workstation-security/` | AIDE 基準 `aide/aide.db`、報告、collector 狀態、日誌輪替狀態、`backups/transactions/`、`expected/`（LCM 的 root 程式寫了什麼，collector 的群組可讀）與 `acceptances/`（檢查自行接受的基準） |
| `/etc/audit/rules.d/50-workstation-security.rules` | 受管理的 watch，鍵為 `wssec_<category>`。已核准的選用 profile 放在 `60-lcm-security-optional.rules` |
| `/etc/nginx/conf.d/20-workstation-security.conf` | 觀測日誌格式，以及每個分類的 dry-run zone |
| `/etc/nginx/lcm/hooks/<service>/<category>-10-observation.conf` | ingress location 會包含的 dry-run 閾值 |
| `/var/log/nginx/workstation-security.jsonl`（root:workstation-security 0640）、`/etc/logrotate-workstation-nginx-security.conf` | 觀測日誌與它的輪替 |
| `/etc/lcm/workstation-security.env`、`lcm.service.d/60-workstation-security.conf` | LCM 讀取的設定。只在缺少時寫入，之後只檢查是否有 `LCM_SECURITY_ENABLED=true` 與已設定的 Machine |

已安裝的 unit：

| Unit | 角色 |
|---|---|
| `workstation-security-collector.service` | collector |
| `workstation-security-audit-status.timer` | audit 健康狀態，每分鐘一次 |
| `workstation-security-aide.timer` | 每日 AIDE 檢查 |
| `workstation-nginx-security-logrotate.timer` | 觀測日誌輪替 |

### Nginx observation

[ingress](#ingress) 元件會在它渲染的每個 location 設定 `$lcm_service` 與 `$lcm_category`（`api`、`auth`、`upload`、`socket`、`health`、`static`）。沒有安裝 Nginx 時，流量觀測是關閉的。

- 觀測設定讓兩個變數都有空的預設值，因此 ingress location 之外的請求既不記錄也不計數，`health` 也不記錄。
- collector 依服務與分類送出流量（未知的分類計為 `other`）。每個時間窗最多觀測 64 個服務，其餘計為未指派。
- `auth`、`api`、`upload` 與 `socket` 的閾值保存在 helper 政策中，並為每個已授權的服務與分類渲染成一個 hook 檔。它們維持在 dry-run 模式。
- helper 的 `nginx.configure` 在 `/run/lcm-ingress.lock` 之下重新渲染閾值，那是 ingress 元件用來變更 Nginx 的鎖。`apply`、移除與 revert 從第一次變更 Nginx 起到任何回復結束為止，都持有同一把鎖。
- helper 只固定元件所渲染的檔案，因此 ingress 的變更絕不會被算作 drift。
- collector 把 Nginx 觀測日誌（web 伺服器的帳號可寫入）的每一行都視為不可信：不是格式正確的 JSON 物件的行會被丟棄並計數。
- 來自 Nginx 觀測日誌的項目，在 1,000 個佇列位置中最多佔 600 個，並且最先被丟棄，因此它們絕不會擠掉同樣優先送出的 audit、AIDE 或健康事件。每個輸入的批次都會連同它的游標一起設置檢查點。

### Install and upgrade

`sudo bin/lcm host apply` 會把它的 build 的 `install.py`、`runtime.py` 與 `helper.py` 暫存在只有 root 能存取的暫存目錄。它執行 `python3 -I install.py plan`，再以 stdin 傳入想要的狀態執行 `apply`，最後安裝 sudoers 規則。`--check` 只執行不改變任何東西的 `plan`。升級元件的方式相同：從經過審查的 checkout 執行 `make build && sudo bin/lcm host apply`。

之後請透過 `lcm` 帳號的 `GET /api/v1/security/host` 驗證元件，而不要使用只有 root 能用的狀態探測。

`apply` 還會：

- 在缺少時以 `apt-get` 安裝 `auditd` 與 `aide`，並建立系統帳號 `workstation-security`（沒有登入 shell）；
- 在 `/etc/audit/auditd.conf` 設定 `max_log_file = 64` 與 `num_logs = 32`（audit log 共 2 GiB，因為 deploy 監看會記錄部署寫入的每個檔案）、輪替與 `SYSLOG` 動作以及 `log_group`，並在 `/etc/default/aide` 設定 `CRON_DAILY_RUN=no`，保留其他每一行；
- 記錄後停用供應商的 AIDE timer（`vendor-timers.json`）；
- 記錄後把 `/var/log/audit` 設為 root:workstation-security 0750、它的日誌設為 0640，並保留 auditd 給已輪替日誌的唯讀 0440（`audit-dir.json`）；
- 只載入受管理的 audit watch：它絕不會清除其他 runtime 規則，產生開機規則時也不使用 `augenrules --load`；
- 驗證（`nginx -t`）並在 Nginx 執行中時 reload（停止中的 Nginx 會在啟動時載入這些檔案），並檢查 helper 會回應狀態請求。

在下列情況下，`apply` 會拒絕且不改變任何東西：

- audit 設定是 immutable（`-e 2`）；
- `auditd.conf` 指定了另一個日誌檔；
- collector 帳號有登入 shell 或其他群組；
- 輸出路徑含有符號連結或非 root 的上層目錄；
- 既有的政策或 collector 設定指定了另一個 Machine。

### Transactions and revert

每次 `apply` 與移除都會把每項變更記錄在 `/var/lib/workstation-security/backups/transactions/<id>/`，並附上它所取代的每個檔案的副本，同時記錄它啟用、啟動、停用或停止的 unit。失敗的執行會復原它自己的 transaction，包含 unit 與核心的 audit watch，並在還原了 collector 的檔案時重新啟動 collector。

```sh
sudo bin/lcm host security revert --check
sudo bin/lcm host security revert --apply [--transaction <id>]
```

- 當它變更過的檔案之後都沒有被改動時，revert 會復原最後一個 transaction；否則它會指出該檔案且不改變任何東西。`--check` 與 `--apply` 必須恰好使用其中一個。
- helper 在安裝後刻意改寫的檔案（它的政策，以及政策固定其目前內容的檔案：Nginx zone 與 hook、AIDE 排程、選用的 audit 規則）不會阻擋 revert。手動編輯與固定值不符，仍會阻擋。
- 復原安裝的 revert 移除元件時，也會移除 helper 之後寫入的選用檔案（並卸載它們的 audit watch）。接著它會移除主機設定安裝在周圍的東西：sudoers 規則、`lcm.service` drop-in 與該 drop-in 載入的設定檔，最後重新啟動 `lcm.service`。
- 與主機設定寫入的內容不同的 drop-in 會連同它的設定檔一起保留。含有其他設定（例如通知管道）的設定檔也會保留，drop-in 消失後不會再被讀取。
- revert 之後，之後寫入的資料（報告、輪替狀態、已記錄的權限）、已安裝的套件與帳號都會保留。請在 LCM 中撤銷 ingest token。
- 最新的 10 個 transaction 會被保留；較舊的連同它們的檔案副本（其中可能包含 ingest token）會被刪除。

### Locking

安裝程式持有 `/run/lcm-security.lock`，最多等待它一分鐘。在等待與工作期間，`/run/lcm-security.pending` 會讓 helper 拒絕新的請求，因此 `lcm` 帳號無法透過重複呼叫 helper 來讓 root 拿不到鎖。被中斷的執行所遺留、超過一小時的 pending 檔會被忽略。

### Ingest token

collector 以 ingest scope 的 API token 向 LCM 驗證。

- 當 `/etc/workstation-security/ingest-token` 不存在時，`apply` 會建立名為 `security-collector` 的 ingest scope API token（以 `lcm` 身分執行 `lcm token create --scope ingest`），以 stdin 交給安裝程式，並以只有 root 能存取的權限（0600）儲存。之後安裝程式失敗時，`apply` 會再次撤銷該 token。
- collector 的 unit 以 systemd credential（`LoadCredential=`）讀取 token。
- 要輪替它：撤銷舊 token（主控台，或搭配 `--data-dir /var/lib/lcm` 執行 `sudo -u lcm lcm token list` 與 `token revoke <id>`），刪除該檔案，執行 `sudo bin/lcm host apply`。

### AIDE baseline

每日檢查把受監看的檔案和基準比對，回報之前先逐項解釋每一項差異：

| 解釋 | 條件 |
|---|---|
| 內容未變的重寫 | 類型、擁有者、權限、連結目標與內容都和基準相同，只有時間或 inode 不同。 |
| LCM | 該路徑的現況，和 LCM 的某個 root 程式上次寫入時留下的紀錄完全一致：`lcm host` 各指令、deploy helper、自我部署的安裝程式、本元件的安裝程式與 helper。 |
| 套件 | 檔案屬於套件管理程式，它的資料庫記有這份內容的摘要，而且擁有者與權限和基準相同。新增的檔案必須由 root 擁有，且其他人不可寫入。 |

- 每一項差異都可解釋時，檢查把它掃描到的狀態設為新基準，先前的基準保留為 `aide.db.previous`。它把每個被接受的項目和解釋寫到 `acceptances/`，LCM 把這次執行列為只記錄的 incident，不通知。
- 只要有一項差異無法解釋，整份基準就維持原狀。incident 會列出最多十個無法解釋的路徑；完整報告留在只有 root 能存取的目錄。
- 常見的無法解釋項目：手動編輯的設定檔、套件的指令稿新增的帳號、`systemctl enable` 建立的連結、新監看路徑裡的檔案。
- 設定 `"acceptExplained": false` 時，基準絕不自動更新。可解釋的差異只會被記錄，仍然是差異。
- 這些紀錄和套件資料庫都只有 root 能寫入，和基準一樣，所以解釋的防護範圍和基準完全相同。`lcm` 帳號透過自我部署安裝程式裝上的執行檔，算是 LCM 自己的寫入。

`apply` 絕不建立或接受基準，主控台和 API 也不行。仍然無法解釋的差異由 root 在本機接受：

1. 審查主機：`sudo python3 -I /usr/local/lib/workstation-security/install.py review`。它會寫出只有 root 能存取的報告，包含套件驗證與 LCM 自己的 root 工具（`/usr/local/bin/lcm`、`/usr/local/libexec/lcm*`、元件的程式）的摘要，讀取時不跟隨連結。
2. 接受基準：`sudo python3 -I /usr/local/lib/workstation-security/install.py baseline --reviewed-source`。`--replace-reviewed` 會取代既有的基準；先前的基準會保留為 `aide.db.previous`。
3. 記錄 helper 契約所描述的收據（[`deploy/security/README.md`](../../deploy/security/README.md#recovery-and-local-approval)）。

### Removal

`components.security` 設為 `null` 時，`apply` 會把已安裝的元件回報為需要手動處理。以下列指令移除：

```sh
sudo bin/lcm host apply --remove
```

它會先移除 sudoers 規則，再移除 unit、程式、設定、受管理的 audit 規則、Nginx 檔案與 token，並還原它所記錄的供應商 timer 與 `/var/log/audit` 權限。

移除會保留 `/var/lib/workstation-security` 中的基準、報告、collector 狀態與 transaction（連同政策的副本）、helper 的 journal、套件、帳號與 `auditd` 設定。之後請在 LCM 中撤銷 token。
