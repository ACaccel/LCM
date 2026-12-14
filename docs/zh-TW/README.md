[English](../../README.md) | 繁體中文

# LCM

[![CI](https://github.com/ACaccel/LCM/actions/workflows/ci.yml/badge.svg)](https://github.com/ACaccel/LCM/actions/workflows/ci.yml) ![Go version](https://img.shields.io/github/go-mod/go-version/ACaccel/LCM) [![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](../../LICENSE)

LCM 適合一個人或小團隊在自己的 Linux 主機上執行少量服務。它在同一個網頁主控台（以及 CLI）中提供部署、回復、健康檢查、備份與自動化，不需要 Kubernetes。

技術上，LCM 是自架的生命週期控制平面。它把軟體服務、執行控制器的 Linux 工作站，以及網路路由器，當成同一種物件來管理，也就是 `lcm/v2` [Resource](resources.md)。它檢查資源，並從網頁主控台、CLI 或 policy 執行部署、回復、重新啟動、備份與作業。資源之間的關係會用於影響預覽、破壞性動作的確認，以及依序執行的群組動作。LCM 以單一 Go 執行檔搭配 SQLite 提供；Kubernetes 不在範圍內。

![主控台的總覽頁：待處理事項、資源狀態與今日活動](../images/console-overview.png)

![主控台的資源頁，列出服務、機器與路由器及其健康狀態](../images/console-resources.png)

## 狀態

目前可用：

- **服務。** 支援 systemd、Docker、Compose、指令與外部程序的 runtime adapter，以及透過受限 root helper 建置與執行的 `managed` 服務；另有部署、回復、健康檢查、分型別的備份、靜態發佈與時間軸。
- **機器。** 本機機器有原生作業系統觀測、有上限的事件歷史、維護，以及持久化的手動電源請求；其他 Linux 機器透過一行 root 指令安裝的 agent 回報（只做觀測）。
- **路由器。** 小米路由器的觀測與受控重新啟動。
- **Policy。** 節點圖自動化、內建範本，以及以檔案套用與匯出文件。
- **主機平台。** `lcm host` 安裝並升級主機元件：deploy helper、附憑證的 nginx ingress，以及選用的資安元件。

已知限制：

- 只有一個控制器程序；沒有 HA，也沒有多使用者授權。
- 遠端機器只觀測、不控制。遠端機器的控制與其他資源型別列在[路線圖](roadmap.md)，自帶 root helper 的服務也是。
- 機器電源預設關閉，需要另外安裝受限 helper。

## 快速開始

需要 Go 1.26 或更新版本（不使用 cgo），以及建置主控台用的 Node.js 24。兩者都請用官方 tarball 安裝；主機安裝預設在 `~/.local/go` 與 `~/.local/node` 尋找它們（[install.md](install.md#前置需求)）。

```sh
make build                       # bin/lcm, with the console embedded when Node is installed
bin/lcm admin set-password       # create the admin account (minimum 8 characters)
bin/lcm serve                    # http://127.0.0.1:7800, data in ./data
```

1. 開啟 `http://127.0.0.1:7800`，以 `admin` 登入。主控台一開始是空的：新增資源之前不會顯示任何內容。
2. 先新增第一個服務：用 *資源* 的 *＋ 新增資源* 新增服務（[services.md](services.md)），再用該服務概況的 *套用範本* 附加 policy（[policies.md](policies.md#範本)）。
3. CLI 與指令碼需要 token：在 *設定 > API 與整合* 建立，或執行 `bin/lcm token create --name cli > token && chmod 600 token`（[cli.md](cli.md#連線與驗證)）。

要在真實主機上執行 LCM，請依照 [docs/install.md](install.md) 操作，從其中的[最小安裝](install.md#最小安裝)開始。預設以 Tailscale 發布主控台，也可以不使用。

## 開發

```sh
make check   # format, vet, lint, tests and the console checks: run before finishing a change
make web     # build the console into internal/webui/dist
LCM_IT_E2E=1 go test ./internal/app -run TestRealScenarios -v -count=1   # opt-in end-to-end scenarios, about 90 s
```

目錄對照與儲存庫規則見 [AGENTS.md](../../AGENTS.md)。

## 文件

| 文件 | 內容 |
|---|---|
| [docs/install.md](install.md) | 安裝主機：`host.json`、`lcm host apply`、首次登入、self-deploy、遠端存取、解除安裝 |
| [docs/operations.md](operations.md) | 設定變數、元件狀態、資料目錄、備份、升級、疑難排解 |
| [docs/host-components.md](host-components.md) | 選用的 root 元件：deploy helper、ingress、機器電源 helper、資安元件 |
| [docs/migration.md](migration.md) | 把主機與其管理的服務搬到另一台機器 |
| [docs/console.md](console.md) | 主控台各頁顯示的內容，以及如何在其中操作 |
| [docs/resources.md](resources.md) | 共用的 Resource 模型：文件、階段、狀態與健康、動作、關係、群組動作、連線 |
| [docs/services.md](services.md) | 服務資源：runtime、managed 服務、部署、健康檢查、生命週期、時間軸 |
| [docs/machines.md](machines.md) | 機器資源：觀測、事件、維護、電源請求、封存、遠端機器與其 agent |
| [docs/routers.md](routers.md) | 路由器資源：連線、觀測、重新啟動 |
| [docs/policies.md](policies.md) | Policy、範本、套用與匯出 |
| [docs/security.md](security.md) | 資安 incident、流量、通知、collector 契約 |
| [docs/cli.md](cli.md) | 每個 `lcm` 指令與旗標 |
| [docs/api.md](api.md) | API 慣例、驗證、事件、入站端點 |
| [`internal/api/openapi.yaml`](../../internal/api/openapi.yaml) | API v1 參考文件，也由 `GET /api/v1/openapi.yaml` 提供 |
| [docs/architecture.md](architecture.md) | 元件、資料流、引擎語意、安全模型、重要決策 |
| [docs/roadmap.md](roadmap.md) | 規劃中的能力、優先順序與完成條件 |

## 授權

LCM 以 [MIT License](../../LICENSE) 釋出。
