<div align="center">
  <img src="build/appicon.png" alt="ProxyDeck" width="96" height="96" />
  <h1>ProxyDeck</h1>
  <p><strong>自定义程度更高的 Clash 桌面客户端 / A More Customizable Clash Desktop Client</strong></p>
  <p>兼容 Clash 订阅，提供可视化代理编排、按进程精准分流与网络控制、Fake-IP / DoH 双模式 DNS 与实时流量监控。基于 <strong>Wails v3</strong> · <strong>Go</strong> · <strong>sing-tun + gVisor</strong> · <strong>React 19</strong> 构建。</p>
  <p>
    <a href="#中文说明">中文说明</a> · <a href="#english">English</a>
  </p>
</div>

---

<a id="中文说明"></a>

## 中文说明

ProxyDeck 是一款面向 macOS 与 Windows 的跨平台透明代理桌面客户端，**兼容 Clash 订阅**，可以看作是**自定义程度更高的 Clash**：你可以直接导入现有的 Clash YAML 订阅（节点、策略组与分流规则），再通过可视化的代理编排画布和精细的规则引擎，**按进程精准控制网络行为**（直连、拦截或走指定节点/链式代理），并灵活组合多跳链式代理与负载均衡池。

底层通过特权守护进程（Helper Daemon）接管系统 TUN 流量，内置基于 `gVisor` 的用户态网络协议栈，兼顾开箱即用与极高自由度。

### 核心特性

- **代理池与 Clash 订阅管理**
  - 支持导入 Clash YAML 订阅与 Base64 URI 列表，解析节点、流量/到期信息与订阅内策略组、分流规则。
  - 支持手动添加节点（SOCKS5 / HTTP / HTTPS / SSH / Trojan / VMess / VLESS / SS / Hysteria2 / AnyTLS / TUIC 等），支持 SSH 持久连接池与私钥认证。
  - 支持单节点、分组与全局一键并发测速，自定义测速 URL 与超时时间。
- **可视化代理编排（ProxyGraph）**
  - 基于画布自由编排 **负载均衡（Load Balance）** 与 **链式代理（Chain）** 拓扑。
  - 支持嵌套子画布、自动排版、一键顺连、链路连通性检测与运行时状态展示。
  - 订阅中的 `url-test` / `load-balance` / `relay` 策略组可自动映射为代理编排。
- **按进程分流与规则引擎**
  - 按优先级从上到下匹配：**进程名**（支持通配符 `*`，精准控制指定应用的网络行为）+ **访问目标**（域名、IP、CIDR、`geosite:`、`geoip:`），拖拽调整顺序。
  - 内置规则命中测试器，并支持直接复用 Clash 订阅规则与规则补丁。
- **双模式 DNS 引擎**
  - **DNS via Proxy（Fake-IP）**：本地返回保留网段假 IP（`198.18.0.0/16`），在 TUN 层还原域名交由远端解析，防止 DNS 泄露。
  - **本地 DoH + 智能缓存**：通过指定代理节点发起加密 DoH 查询，支持 TTL 缓存查看与清理。
  - 支持固定 DNS 解析规则、排除域名列表以及实时 DNS 查询日志。
- **连接监控与流量统计**
  - 实时展示活跃连接、进程 PID、命中规则、出口代理与解析路径（含代理编排/策略组链路）。
  - 支持 1 分钟 / 5 分钟 / 15 分钟 / 1 小时吞吐趋势曲线、断开单条/全部连接以及聚合连接日志查询。
- **桌面端体验**
  - **特权守护进程（Helper Daemon）**：安装一次后，主程序以普通权限运行，开机自启与开关 TUN 免密操作。
  - macOS 原生标题栏与菜单栏实时网速显示；Windows 无边框标题栏与任务栏实时网速悬浮组件。
  - 支持浅色 / 深色 / 跟随系统主题、主题强调色切换、多种国旗 Emoji 字体（解决 Windows 缺失国旗字形问题）与单实例锁。

### 界面预览

> 以下命令与截图均使用脱敏后的开发模式示例数据（`1280 × 860`）。

| Clash 订阅源 | 代理节点 |
| :---: | :---: |
| ![Clash 订阅源](docs/screenshots/subscriptions.png?v=2) | ![代理节点](docs/screenshots/proxies.png?v=2) |

| 代理编排编辑器（CHAIN-1） | 分流规则引擎 |
| :---: | :---: |
| ![代理编排编辑器](docs/screenshots/proxy-graph.png?v=2) | ![分流规则引擎](docs/screenshots/rules.png?v=2) |

| 连接监控与吞吐趋势 | DNS 引擎 |
| :---: | :---: |
| ![连接监控](docs/screenshots/connections.png?v=2) | ![DNS 引擎](docs/screenshots/dns.png?v=2) |

<p align="center">
  <img src="docs/screenshots/settings.png?v=2" alt="应用设置" width="85%" />
  <br />
  <sub>应用设置：外观主题、特权守护进程管理、自启动与菜单栏网速</sub>
</p>

### 技术栈

- **桌面框架**：[Wails v3](https://v3.wails.io/)
- **后端核心**：Go 1.27、`sing-tun`（gVisor Netstack）、`mihomo`、`miekg/dns`、`SQLite`（`modernc.org/sqlite`）
- **前端界面**：React 19、TypeScript、Vite 6、Tailwind CSS v4、Bun、Radix UI、`@xyflow/react`、`Recharts`、`@tanstack/react-table` / `react-virtual`

### 项目结构

```text
ProxyDeck/
├── main.go                    # Wails v3 应用入口、窗口与托盘初始化
├── Taskfile.yml               # 构建与开发任务定义
├── cmd/proxydeck-helper/      # 特权后台守护进程（负责 TUN 与路由/DNS 接管）
├── internal/
│   ├── config/                # 配置存储、DoH/测速默认值与规则补丁
│   ├── daemon/                # Helper IPC 协议、客户端/服务端与系统安装
│   ├── dns/                   # Fake-IP、DoH 客户端与 TTL 缓存引擎
│   ├── model/                 # 核心数据模型与代理编排拓扑校验
│   ├── proxy/                 # 节点注册表、SSH 连接池、代理编排与测速
│   ├── router/                # 分流规则引擎、Clash 订阅策略与 GeoDB
│   ├── service/               # 暴露给 Wails 前端的服务层
│   ├── storage/               # SQLite 持久化与 Schema 迁移
│   ├── subscription/          # Clash YAML / URI 订阅解析与自动同步
│   ├── sys/                   # 跨平台自启动、macOS 菜单栏 / Windows 任务栏网速
│   ├── tracker/               # 活跃连接与流量吞吐统计
│   └── tun/                   # TUN + gVisor 协议栈、系统路由与 DNS 接管
└── frontend/                  # React 19 + TypeScript + Tailwind CSS 前端
```

### 环境要求

- **Go**：1.27+
- **Bun**：用于前端依赖管理与构建
- **Wails v3 CLI**：`wails3`
- **系统**：macOS 或 Windows（开发时需开启 CGO；Windows 构建脚本已配置 `CGO_ENABLED=0`）

### 开发与构建

```bash
# 1. 安装前端依赖
cd frontend && bun install && cd ..

# 2. 启动 Wails v3 热重载开发模式
wails3 dev

# 3. 生产构建（生成 Wails 绑定、构建前端并编译 GUI + proxydeck-helper）
wails3 task build
```

构建产物默认输出至 `bin/ProxyDeck` 与 `bin/proxydeck-helper`（Windows 为 `.exe`）。

---

<a id="english"></a>

## English

ProxyDeck is a cross-platform transparent proxy desktop client for macOS and Windows — **compatible with Clash subscriptions** and built as a **more customizable Clash** alternative. Import your existing Clash YAML profiles (nodes, proxy groups, and rules), then go further with a visual proxy orchestration canvas and a fine-grained routing engine that lets you **control network behavior per process** (direct, block, or route through specific nodes and multi-hop chains).

Built with **Wails v3**, **Go**, **sing-tun (gVisor)**, and **React 19**, it combines a privileged helper daemon, dual-mode DNS (Fake-IP & DoH), and real-time traffic monitoring.

### Key Features

- **Proxy Pool & Clash Subscriptions**
  - Import Clash YAML profiles and Base64 URI lists, automatically parsing nodes, usage/expiry metadata, proxy groups, and rules.
  - Add manual proxies (SOCKS5, HTTP, HTTPS, SSH, Trojan, VMess, VLESS, SS, Hysteria2, AnyTLS, TUIC, etc.) with persistent SSH connection pooling and private-key authentication.
  - Concurrent latency testing for individual nodes, source groups, or all nodes with configurable probe URLs and timeouts.
- **Visual ProxyGraph Workspace**
  - Compose **Load Balance** pools and multi-hop **Chain** topologies on an interactive canvas.
  - Supports nested sub-graphs, auto layout, one-click chaining, end-to-end probe checks, and live runtime state indicators.
  - Automatically maps `url-test`, `load-balance`, and `relay` subscription proxy groups into editable graphs.
- **Per-Process Routing & Rule Engine**
  - Top-down priority matching by **process name** (with `*` wildcards for precise per-app network control) and **destination** (domain, IP, CIDR, `geosite:`, `geoip:`), with drag-and-drop reordering.
  - Built-in rule match tester plus native support for Clash subscription policies and rule patches.
- **Dual-Mode DNS Engine**
  - **DNS via Proxy (Fake-IP)**: Returns synthetic IPs (`198.18.0.0/16`) locally and restores real domains inside the TUN layer for remote resolution without DNS leaks.
  - **Local DoH + Smart Cache**: Performs encrypted DNS-over-HTTPS lookups through a selected proxy with inspectable/clearable TTL caching.
  - Includes static DNS records, excluded domain patterns, and live DNS query logs.
- **Connection & Traffic Monitoring**
  - Inspect active connections with process PID, matched rule, outbound target, and full resolution path (including graph/group hops).
  - Live throughput chart (1m / 5m / 15m / 1h), disconnect single or all connections, and aggregated connection log history.
- **Desktop Experience**
  - **Privileged Helper Daemon**: Install once so the GUI runs unprivileged while toggling TUN and autostart without repeated password prompts.
  - Native macOS title bar with menu bar speed indicator; frameless Windows title bar with taskbar speed widget.
  - Light / Dark / System theme modes, customizable accent colors, bundled flag emoji fonts (ideal for Windows), tray integration, and single-instance enforcement.

### Screenshots

> All screenshots are captured at `1280 × 860` using sanitized development mock data.

| Clash Subscriptions | Proxy Nodes |
| :---: | :---: |
| ![Clash Subscriptions](docs/screenshots/subscriptions.png?v=2) | ![Proxy Nodes](docs/screenshots/proxies.png?v=2) |

| ProxyGraph Editor (CHAIN-1) | Routing Rules Engine |
| :---: | :---: |
| ![ProxyGraph Editor](docs/screenshots/proxy-graph.png?v=2) | ![Routing Rules Engine](docs/screenshots/rules.png?v=2) |

| Connection Monitor & Throughput | DNS Engine |
| :---: | :---: |
| ![Connection Monitor](docs/screenshots/connections.png?v=2) | ![DNS Engine](docs/screenshots/dns.png?v=2) |

<p align="center">
  <img src="docs/screenshots/settings.png?v=2" alt="Application Settings" width="85%" />
  <br />
  <sub>Application Settings: theme, helper daemon management, autostart, and speed indicator</sub>
</p>

### Tech Stack

- **Desktop Shell**: [Wails v3](https://v3.wails.io/)
- **Backend**: Go 1.27, `sing-tun` (gVisor Netstack), `mihomo`, `miekg/dns`, `SQLite` (`modernc.org/sqlite`)
- **Frontend**: React 19, TypeScript, Vite 6, Tailwind CSS v4, Bun, Radix UI, `@xyflow/react`, `Recharts`, `@tanstack/react-table` / `react-virtual`

### Project Structure

```text
ProxyDeck/
├── main.go                    # Wails v3 entry point, window, and system tray setup
├── Taskfile.yml               # Build and development task definitions
├── cmd/proxydeck-helper/      # Privileged daemon (TUN, route, and DNS takeover)
├── internal/
│   ├── config/                # Config store, DoH/latency defaults, and rule patches
│   ├── daemon/                # Helper IPC protocol, client/server, and installers
│   ├── dns/                   # Fake-IP, DoH client, and TTL cache engine
│   ├── model/                 # Core models and ProxyGraph topology validation
│   ├── proxy/                 # Outbound registry, SSH pool, ProxyGraph, and latency prober
│   ├── router/                # Routing rule engine, Clash subscription policies, and GeoDB
│   ├── service/               # Service layer bound to Wails frontend
│   ├── storage/               # SQLite persistence and schema migrations
│   ├── subscription/          # Clash YAML / URI parser and auto-sync manager
│   ├── sys/                   # Autostart, macOS menu bar / Windows taskbar speed widget
│   ├── tracker/               # Active connection and throughput tracking
│   └── tun/                   # TUN + gVisor stack, OS routes, and system DNS
└── frontend/                  # React 19 + TypeScript + Tailwind CSS UI
```

### Prerequisites

- **Go**: 1.27+
- **Bun**: Frontend package manager and build runner
- **Wails v3 CLI**: `wails3`
- **OS**: macOS or Windows (`CGO_ENABLED=1` on macOS, `CGO_ENABLED=0` configured for Windows in `Taskfile.yml`)

### Development & Build

```bash
# 1. Install frontend dependencies
cd frontend && bun install && cd ..

# 2. Start Wails v3 hot-reload dev mode
wails3 dev

# 3. Production build (generates bindings, builds frontend, compiles GUI + proxydeck-helper)
wails3 task build
```

Built binaries are placed in `bin/ProxyDeck` and `bin/proxydeck-helper` (`.exe` on Windows).
