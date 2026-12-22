# HorizonBot (Mindcraft-CE for Horizon 26.3+)

**[English](README.md)** · **[Русский](README.ru.md)** · **[简体中文](README.zh-CN.md)**

Autonomous survival, combat, mining, and co-op AI companion for **Minecraft / Horizon (Rust 26.3+)** with natural Russian/English chat understanding, persistent world memory, and a built-in Windows GUI launcher with proxy & API key management.

![HorizonBot Demo](docs/media/demo.gif)

![HorizonBot Preview](docs/media/preview.png)

## What HorizonBot Can Do
- **Full Autonomous Survival & Progression**: gathers resources, plans multi-step crafting chains (`craft_planner`), smelts/forges gear (`forge_skills`), brews potions (`brewing_skills`), trades with villagers (`trade_skills`), and progresses through the game (`progression_skills`).
- **Baritone-Style Smart Mining & Navigation**: safe staircase shafts and tunnels (`baritone_miner`), ore & tree harvesting, lava/hazard avoidance (`navigation_guard`), and stuck recovery (`movement_tracker`).
- **Combat & Ballistic Bow Sniper**: melee/shield combat engine (`combat_engine`), 3-iteration ballistic bow aiming with moving-target prediction (`bow_sniper`), and endgame boss fights (`endgame_combat`).
- **Co-op & Inventory Management**: follows and assists players, delivers requested items (`coop_skills`), manages chests (`storage_skills`), and handles shulker boxes (`shulker_skills`).
- **Natural Chat & Memory**: Russian/English NLP with fuzzy matching and morphology (`nlp/ru_morphology`, `nlp/fuzzy_ru`, `mc_ru_dict`), clarifying questions when quantities are missing, live companion dialogue (`dialogue_brain`), and persistent world/working memory (`world_memory`, `working_memory`).
- **Official Horizon Launcher Ready + GUI Launcher**:
  - Auto-detects open Horizon Launcher LAN worlds (`port: -1`).
  - Built-in dark Windows GUI launcher (`HorizonBot-Launcher.ps1`) to configure **Host**, **Port**, **Protocol Version**, **Proxy (`HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY`)**, and **API keys** (Groq, OpenRouter, OpenAI, Gemini).

## Quick Start (Windows)
1. Clone or download this repository.
2. Run **`Install-HorizonBot.bat`** — it checks Node.js 22+, runs `npm install` (applying the Horizon Mineflayer patch automatically), configures connection settings, and creates a Desktop shortcut.
3. Open your world in **Horizon Launcher** → Pause → **Open to LAN**.
4. Launch **HorizonBot** from the Desktop (or `Start-HorizonBot.bat`), optionally set your Proxy / API key, and click **Start Bot**.
5. Talk to the bot directly in game chat!

## License
MIT — see [LICENSE](LICENSE).
