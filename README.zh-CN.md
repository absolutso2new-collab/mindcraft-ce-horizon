# HorizonBot (适用于 Horizon 26.3+ 的 Mindcraft-CE)

**[English](README.md)** · **[Русский](README.ru.md)** · **[简体中文](README.zh-CN.md)**

面向 **Minecraft / Horizon (Rust 26.3+)** 的全自动生存、挖矿、战斗与联机 AI 伙伴，支持自然语言聊天、持久世界记忆，并自带支持代理与 API 密钥管理的 Windows 图形启动器。

![HorizonBot Demo](docs/media/demo.gif)

![HorizonBot Preview](docs/media/preview.png)

## 核心功能
- **全自动生存与发展**：自动采集资源、多步骤合成规划（`craft_planner`）、熔炼与锻造装备（`forge_skills`）、酿造药水（`brewing_skills`）、村民交易（`trade_skills`）与完整生存进度（`progression_skills`）。
- **智能挖矿与导航**：安全阶梯矿道与隧道挖掘（`baritone_miner`）、自动寻矿与伐木、岩浆/危险规避（`navigation_guard`）与卡死脱离（`movement_tracker`）。
- **战斗与弹道弓箭**：近战与盾牌战斗引擎（`combat_engine`）、带运动目标提前量预测的 3 次迭代弹道射箭（`bow_sniper`）及终局 Boss 战（`endgame_combat`）。
- **联机协作与存储管理**：跟随并协助玩家、按需运送物品（`coop_skills`）、箱子整理与检索（`storage_skills`）以及潜影盒管理（`shulker_skills`）。
- **自然语言与记忆系统**：支持模糊匹配与自然对话（`dialogue_brain`）、缺少数量时自动追问，并具备持久世界记忆（`world_memory`、`working_memory`）。
- **适配官方 Horizon Launcher + 图形启动器**：
  - 自动扫描 Horizon Launcher 打开的局域网世界（`port: -1`）。
  - 内置深色 Windows 图形启动器（`HorizonBot-Launcher.ps1`），可视化配置 **主机/端口/协议版本**、**代理（`HTTP_PROXY`/`HTTPS_PROXY`/`ALL_PROXY`）** 以及 **API 密钥**（Groq、OpenRouter、OpenAI、Gemini）。

## 快速开始（Windows）
1. 下载本仓库。
2. 运行 **`Install-HorizonBot.bat`** — 自动检测 Node.js 22+、执行 `npm install`（自动应用 Horizon Mineflayer 补丁）并创建桌面快捷方式。
3. 在 **Horizon Launcher** 中打开世界 → 暂停 → **对局域网开放（LAN）**。
4. 从桌面打开 **HorizonBot**（或运行 `Start-HorizonBot.bat`），按需填写代理与 API 密钥后点击 **Start Bot** 即可在游戏聊天中指挥机器人。

## 许可证
MIT — 详见 [LICENSE](LICENSE)。
