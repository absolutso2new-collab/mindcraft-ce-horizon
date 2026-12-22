import { History } from './history.js';
import { Coder } from './coder.js';
import { Prompter } from '../models/prompter.js';
import { initModes } from './modes.js';
import { initBot } from '../utils/mcdata.js';
import { containsCommand, commandExists, executeCommand, truncCommandMessage, isAction, blacklistCommands } from './commands/index.js';
import { ActionManager } from './action_manager.js';
import { NPCContoller } from './npc/controller.js';
import { MemoryBank } from './memory_bank.js';
import { SelfPrompter } from './self_prompter.js';
import convoManager from './conversation.js';
import { handleTranslation, handleEnglishTranslation } from '../utils/translator.js';
import { serverProxy, sendOutputToServer } from './mindserver_proxy.js';
import settings from './settings.js';
import { Task } from './tasks/tasks.js';
import { speak } from './speak.js';
import { AgentSystem } from './agents/system.js';
import { DecisionService } from './decisions.js';
import { log, validateNameFormat, handleDisconnection } from './connection_handler.js';
import { pushPositionIfMoved } from './topography/service.js';
import { Feed } from './topography/feed.js';
import { executeHorizonCommand, clearHorizonStandingTask, registerPlayerDeathOffer, handleBotDeathRecovery, startAutoFollowOnJoin } from '../horizon/command_router.js';
import {
    installHorizonReflexes,
    applyHorizonPhysics263,
} from '../horizon/horizon_skills.js';
import {
    getWorldMemory,
    computeWorldFingerprint,
    attachWorldFingerprintListeners,
} from '../horizon/world_memory.js';
import { getGlobalBrain } from '../horizon/global_brain.js';
import { getWorkingMemory } from '../horizon/working_memory.js';
import { getDecisionLogger, generateSessionReport, saveCrashReportSync } from '../horizon/telemetry.js';
import { clearTriggerTimers } from '../horizon/task_triggers.js';
import { safeFileSegment } from '../horizon/skill_result.js';
import { getPlayerRole, getWorldOwner, ROLES } from '../horizon/access_control.js';

/** The chat command that applies a profile's skin, or null when the profile doesn't set one. */
export function skinCommand(profile) {
    return profile?.skin ? `/skin set URL ${profile.skin.model} ${profile.skin.path}` : null;
}

export class Agent {
    legacyStopGeneration = 0;

    async start(load_mem=false, init_message=null, count_id=0) {
        this.last_sender = null;
        this.count_id = count_id;
        this._disconnectHandled = false;
        this._stopped = false;

        // Initialize components
        this.actions = new ActionManager(this);
        this.prompter = new Prompter(this, settings.profile);
        this.name = (this.prompter.getName() || '').trim();
        console.log(`Initializing agent ${this.name}...`);
        console.log(`${this.name} action interface: ${this.prompter.use_tools ? 'native tool calling' : 'text !commands'}${this.prompter.use_brain ? ' (Brain/RP/Task agents)' : ''}`);
        
        // Validate Name Format
        // connection_handler now ensures the message has [LoginGuard] prefix
        const nameCheck = validateNameFormat(this.name);
        if (!nameCheck.success) {
            log(this.name, nameCheck.msg);
            process.exit(1);
            return;
        }
        
        this.history = new History(this);
        this.coder = new Coder(this);
        this.npc = new NPCContoller(this);
        this.memory_bank = new MemoryBank();
        this.self_prompter = new SelfPrompter(this);
        this.decisions = new DecisionService(this, this.prompter.profile.decisions ?? settings.decisions);
        convoManager.initAgent(this);
        if (this.prompter.use_tools && !settings.horizon_script_only) this.agentSystem = new AgentSystem(this);
        if (!settings.horizon_script_only) {
            const examplesReady = this.prompter.initExamples().catch((e) => {
                console.warn('[Horizon] initExamples skipped:', e?.message || e);
            });
            if (!settings.horizon_mode) {
                await examplesReady;
            }
        }

        // load mem first before doing task
        let save_data = null;
        if (load_mem) {
            save_data = this.history.load();
        }
        let taskStart = null;
        if (save_data) {
            taskStart = save_data.taskStart;
        } else {
            taskStart = Date.now();
        }
        this.task = new Task(this, settings.task, taskStart);
        this.blocked_actions = settings.blocked_actions.concat(this.task.blocked_actions || []);
        blacklistCommands(this.blocked_actions);

        console.log(this.name, 'logging into minecraft...');
        this.bot = initBot(this.name);
        this.bot._memoryBank = this.memory_bank;
        this.bot._horizonSay = (msg) => this.openChat(msg, { fromHorizon: true });
        this._horizonWorkingMemory = getWorkingMemory(this);
        const safeBotName = safeFileSegment(this.name, 'HorizonBot');
        this._horizonWorldMemory = getWorldMemory(this, {
            botName: safeBotName,
            filePath: `./bots/${safeBotName}/horizon_world_memory.json`,
            inMemoryOnly: !this.prompter,
        });
        this._horizonWorldMemory.loadSync();
        this._horizonGlobalBrain = getGlobalBrain(this, {
            botName: safeBotName,
            filePath: `./bots/${safeBotName}/global_brain.json`,
            inMemoryOnly: !this.prompter,
        });
        this._horizonGlobalBrain.loadSync();
        this._horizonDecisionLogger = getDecisionLogger(this, {
            botName: safeBotName,
            filePath: `./logs/horizon-${safeBotName}.jsonl`,
            inMemoryOnly: !this.prompter,
        });
        const syncWorldByFingerprint = () => {
            if (!this.bot || !this._horizonWorldMemory) return;
            if (!this.bot._horizonHashedSeed && !this.bot.world?.getBlock) return;
            const fp = computeWorldFingerprint(this.bot);
            const sw = this._horizonWorldMemory.bindToWorld(fp.worldId, { spawnKey: fp.spawnKey }, this.memory_bank);
            if (sw.switched) {
                this._horizonDecisionLogger?.log?.('world_switched', {
                    worldId: fp.worldId,
                    prevWorldId: sw.prevWorldId,
                    isNew: sw.isNew,
                });
            }
        };
        this._syncWorldByFingerprint = syncWorldByFingerprint;
        attachWorldFingerprintListeners(this.bot, () => syncWorldByFingerprint());
        this.bot.on('mining_progress', ({message}) => this.actions.reportProgress(message));
        // The feed owns the chunk events and the seen ledger (see topography/feed.js).
        this.feed = new Feed(this);
        this.seen = this.feed.seen;
        if (!settings.horizon_mode && !settings.horizon_script_only) {
            try { this.feed.attach(this.bot); } catch (e) { console.warn('[topography] chunk feed:', e?.message || e); }
        }
        
        let spawnTimeout = null;
        // Connection Handler
        const onDisconnect = (event, reason) => {
            if (this._disconnectHandled) return;
            this._disconnectHandled = true;
            if (spawnTimeout) clearTimeout(spawnTimeout);

            // Log and Analyze
            // handleDisconnection handles logging to console and server
            const { msg } = handleDisconnection(this.name, reason);
            if (this._horizonDecisionLogger && !this._horizonDecisionLogger.inMemoryOnly) {
                saveCrashReportSync(this, `[${event}] ${msg}`, reason instanceof Error ? reason : null);
            }
            this.cleanKill(msg, 1);
        };
        
        // Bind events
        this.bot.once('kicked', (reason) => onDisconnect('Kicked', reason));
        this.bot.once('end', (reason) => onDisconnect('Disconnected', reason));
        this.bot.on('error', (err) => {
            const msg = String(err?.message || err);
            if (/Duplicate|ECONNREFUSED|ECONNRESET|EPIPE|keepAliveError/i.test(msg)) {
                 onDisconnect('Error', err);
            } else {
                 log(this.name, `[LoginGuard] Connection Error: ${msg}`);
                 saveCrashReportSync(this, `[LoginGuard] Connection Error: ${msg}`, err);
            }
        });

        initModes(this);

        const earlyMessages = [];
        const onEarlyChat = (username, message) => {
            if (username && username !== this.name && message) {
                earlyMessages.push({ username, message });
            }
        };
        const onEarlyWhisper = (username, message) => {
            if (username && username !== this.name && message) {
                earlyMessages.push({ username, message });
            }
        };
        this.bot.on('chat', onEarlyChat);
        this.bot.on('whisper', onEarlyWhisper);

        this.bot.on('login', () => {
            console.log(this.name, 'logged in!');
            serverProxy.login();
            
            // Set skin for profile, requires Fabric Tailor. (https://modrinth.com/mod/fabrictailor)
            // With no skin configured nothing is sent: "/skin clear" is an unknown command on every
            // server without that mod, and shows up in its log at each login.
            const skin = skinCommand(this.prompter.profile);
            if (skin) this.bot.chat(skin);
        });
		const spawnTimeoutDuration = settings.spawn_timeout;
        spawnTimeout = setTimeout(() => {
            const msg = `Bot has not spawned after ${spawnTimeoutDuration} seconds. Exiting.`;
            log(this.name, msg);
            process.exit(1);
        }, spawnTimeoutDuration * 1000);
        this.bot.once('spawn', async () => {
            try {
                clearTimeout(spawnTimeout);
                this.vision_interpreter = null;
                if (!settings.horizon_mode && (settings.render_bot_view || settings.allow_vision)) {
                    if (settings.render_bot_view) {
                        const { addBrowserViewer } = await import('./vision/browser_viewer.js');
                        addBrowserViewer(this.bot, count_id);
                    }
                    if (settings.allow_vision) {
                        console.log('Initializing vision intepreter...');
                        const { VisionInterpreter } = await import('./vision/vision_interpreter.js');
                        this.vision_interpreter = new VisionInterpreter(this, settings.allow_vision);
                    }
                }

                const waitStart = Date.now();
                while (!this.bot.entity && Date.now() - waitStart < 800) {
                    await new Promise((resolve) => setTimeout(resolve, 50));
                }
                await new Promise((resolve) => setTimeout(resolve, 250));
                applyHorizonPhysics263(this.bot);
                this._syncWorldByFingerprint?.();

                this.bot.off('chat', onEarlyChat);
                this.bot.off('whisper', onEarlyWhisper);

                console.log(`${this.name} spawned.`);
                this.clearBotLogs();
              
                await this._setupEventHandlers(save_data, init_message);
                this.startEvents();

                for (const early of earlyMessages) {
                    if (typeof this.respondFunc === 'function') {
                        await this.respondFunc(early.username, early.message);
                    }
                }
              
                if (!load_mem) {
                    if (settings.task) {
                        this.task.initBotTask();
                        this.task.setAgentGoal();
                    }
                } else {
                    // set the goal without initializing the rest of the task
                    if (settings.task) {
                        this.task.setAgentGoal();
                    }
                }

                await new Promise((resolve) => setTimeout(resolve, 10000));
                this.checkAllPlayersPresent();

            } catch (error) {
                console.error('Error in spawn event:', error);
                if (this._horizonDecisionLogger && !this._horizonDecisionLogger.inMemoryOnly) {
                    saveCrashReportSync(this, `Error in spawn event: ${error?.message || error}`, error);
                }
                process.exit(1);
            }
        });
    }

    async _setupEventHandlers(save_data, init_message) {
        this.agentSystem?.onSpawn();
        const ignore_messages = [
            "Set own game mode to",
            "Set the time to",
            "Set the difficulty to",
            "Teleported ",
            "Set the weather to",
            "Gamerule "
        ];
        
        const respondFunc = async (username, message) => {
            if (message === "") return;
            if (username === this.name) return;
            if (settings.only_chat_with.length > 0 && !settings.only_chat_with.includes(username)) return;
            try {
                if (ignore_messages.some((m) => message.startsWith(m))) return;

                this.shut_up = false;

                console.log(this.name, 'received message from', username, ':', message);

                if (convoManager.isOtherAgent(username)) {
                    console.warn('received whisper from other bot??')
                }
                else {
                    const skipInTranslate = Boolean(settings.horizon_mode || settings.horizon_script_only) || /[а-яё]/i.test(message);
                    let translation = skipInTranslate ? message : await handleEnglishTranslation(message);
                    await this.handleMessage(username, translation);
                }
            } catch (error) {
                console.error('Error handling message:', error);
            }
        }

		this.respondFunc = respondFunc;

        this.bot.on('whisper', respondFunc);
        
        this.bot.on('chat', (username, message) => {
            if (serverProxy.getNumOtherAgents() > 0) return;
            // only respond to open chat messages when there are no other agents
            respondFunc(username, message);
        });

        if (settings.horizon_mode) {
            this._enableAutoFollowDefault = true;
            this.bot.autoEat?.disableAuto?.();
            installHorizonReflexes(this);
            const tryFollowOnSpawn = () => {
                if (!this._stopped) startAutoFollowOnJoin(this);
            };
            const tFollow = setTimeout(tryFollowOnSpawn, 700);
            tFollow.unref?.();
            this.bot.on?.('playerJoined', () => {
                const tj = setTimeout(tryFollowOnSpawn, 500);
                tj.unref?.();
            });
        } else {
            // Set up auto-eat
            this.bot.autoEat.setOpts({
                priority: 'foodPoints',
                minHunger: 14,
                bannedFood: ["rotten_flesh", "spider_eye", "poisonous_potato", "pufferfish", "chicken"]
            });
            this.bot.autoEat.enableAuto();
        }

        if (save_data?.self_prompt) {
            if (init_message) {
                this.history.add('system', init_message);
            }
            await this.self_prompter.handleLoad(save_data.self_prompt, save_data.self_prompting_state);
        }
        if (save_data?.last_sender) {
            this.last_sender = save_data.last_sender;
            if (convoManager.otherAgentInGame(this.last_sender)) {
                const msg_package = {
                    message: `You have restarted and this message is auto-generated. Continue the conversation with me.`,
                    start: true
                };
                convoManager.receiveFromBot(this.last_sender, msg_package);
            }
        }
        else if (settings.horizon_mode) {
            this.openChat(`Бот ${this.name} готов! Пиши команды по-русски: за мной, охраняй, добудь 10 дерева и скинь мне, возьми меч, помощь.`);
        }
        else if (init_message) {
            await this.handleMessage('system', init_message, 2);
        }
        else {
            this.openChat("Hello world! I am "+this.name);
        }
    }

    checkAllPlayersPresent() {
        if (!this.task || !this.task.agent_names) {
          return;
        }

        const missingPlayers = this.task.agent_names.filter(name => !this.bot.players[name]);
        if (missingPlayers.length > 0) {
            console.log(`Missing players/bots: ${missingPlayers.join(', ')}`);
            this.cleanKill('Not all required players/bots are present in the world. Exiting.', 4);
        }
    }

    requestInterrupt() {
        this.bot.interrupt_code = true;
        this.bot._horizonCombatBusy = false;
        this.bot._horizonAllowSneak = false;
        this.bot._horizonAuraBusy = false;
        this.bot._horizonInSosBunker = false;
        this.bot._horizonSosPending = null;
        for (const stop of [() => this.bot.deactivateItem?.(), () => this.bot.stopDigging(), () => this.bot.collectBlock.cancelTask(),
            () => this.bot.pathfinder.setGoal(null), () => this.bot.clearControlStates(),
            () => this.bot.pvp.stop(), () => this.bot.stopFishing?.(),
            () => this.bot.currentWindow ? this.bot.closeWindow(this.bot.currentWindow) : null]) {
            try { Promise.resolve(stop()).catch(error => console.warn('Action cleanup:', error.message)); }
            catch (error) { console.warn('Action cleanup:', error.message); }
        }
    }

    clearBotLogs() {
        this.bot.output = '';
        this.bot.interrupt_code = false;
    }

    shutUp() {
        this.agentSystem?.cancelTask();
        this.shut_up = true;
        if (this.self_prompter.isActive()) {
            this.self_prompter.stop(false);
        }
        convoManager.endAllConversations();
    }

    async handleMessage(source, message, max_responses=null) {
        const legacyStopGeneration = this.legacyStopGeneration;
        await this.checkTaskDone();
        if (!source || !message) {
            console.warn('Received empty message from', source);
            return false;
        }

        let used_command = false;
        if (max_responses === null) {
            max_responses = settings.max_commands === -1 ? Infinity : settings.max_commands;
        }
        if (max_responses === -1) {
            max_responses = Infinity;
        }

        const self_prompt = source === 'system' || source === this.name;
        const from_other_bot = convoManager.isOtherAgent(source);

        if (!self_prompt && !from_other_bot) { // from user, check for forced commands
            const user_command_name = containsCommand(message);
            if (user_command_name) {
                if (settings.horizon_mode || settings.horizon_script_only) {
                    const role = getPlayerRole(this, source);
                    if (role !== ROLES.OWNER) {
                        const owner = getWorldOwner(this);
                        this._horizonDecisionLogger?.log?.('acl_denied', {
                            sender: source,
                            role,
                            reason: 'raw_command_denied',
                            command: user_command_name,
                        });
                        this.routeResponse(source, `Прямые !-команды доступны только хозяину (${owner || 'owner'}).`);
                        return false;
                    }
                }
                if (!commandExists(user_command_name)) {
                    this.routeResponse(source, `Command '${user_command_name}' does not exist.`);
                    return false;
                }
                if (['!stop', '!restart', '!clearChat'].includes(user_command_name)) this.agentSystem?.cancelTask();
                if (user_command_name === '!stop' && !this.agentSystem) this.legacyStopGeneration++;
                this.routeResponse(source, `*${source} used ${user_command_name.substring(1)}*`);
                if (user_command_name === '!newAction') {
                    // all user-initiated commands are ignored by the bot except for this one
                    // add the preceding message to the history to give context for newAction
                    this.history.add(source, message);
                }
                let execute_res = await executeCommand(this, message);
                if (execute_res) 
                    this.routeResponse(source, execute_res);
                return true;
            }

            if (settings.horizon_mode || settings.horizon_script_only) {
                this._horizonLastSender = source;
                // Мгновенный RU/EN роутер команд Horizon (работает без LLM, понимает хоста и друга по LAN)
                const horizonRes = await executeHorizonCommand(this, source, message, {
                    scriptOnly: Boolean(settings.horizon_script_only),
                    horizonMode: Boolean(settings.horizon_mode),
                });
                if (horizonRes.handled) {
                    this._horizonLastAddressed = Boolean(horizonRes.addressed);
                    if (!settings.horizon_script_only && this.history && !horizonRes.isStatusSpam && horizonRes.summaryRu) {
                        await this.history.add(source, String(message).slice(0, 160));
                        await this.history.add(this.name, `[Horizon]: ${String(horizonRes.summaryRu).slice(0, 160)}`);
                        const now = Date.now();
                        if (now - (this._lastHorizonHistorySaveAt || 0) >= 30000) {
                            this._lastHorizonHistorySaveAt = now;
                            this.history.save();
                        }
                    }
                    return true;
                }
                this._horizonLastAddressed = Boolean(horizonRes.addressed);
                if (settings.horizon_script_only) {
                    if (horizonRes.addressed) {
                        this.routeResponse(source, 'Не понял команду. Напиши "помощь" для списка команд.');
                    }
                    return false;
                }
            }
        }

        if (settings.horizon_script_only || this._horizonCloudLlmBroken) {
            if (settings.horizon_mode && !self_prompt && !from_other_bot) {
                const onlinePlayersCount = Object.keys(this.bot?.players || {}).filter(n => n && n !== this.name).length;
                if (onlinePlayersCount < 2 || this._horizonLastAddressed) {
                    this.routeResponse(source, 'Не совсем понял фразу. Напиши проще (например: добудь 10 дерева и скинь мне, возьми меч, за мной, охраняй) или "помощь".');
                }
            }
            return false;
        }

        if (from_other_bot)
            this.last_sender = source;

        // Now translate the message
        if (!settings.horizon_mode && !settings.horizon_script_only) {
            message = await handleEnglishTranslation(message);
        }
        console.log('received message from', source, ':', message);

        const checkInterrupt = () => legacyStopGeneration !== this.legacyStopGeneration ||
            this.self_prompter.shouldInterrupt(self_prompt) || this.shut_up || convoManager.responseScheduledFor(source);
        
        let behavior_log = this.bot.modes.flushBehaviorLog().trim();
        if (behavior_log.length > 0) {
            const MAX_LOG = 500;
            if (behavior_log.length > MAX_LOG) {
                behavior_log = '...' + behavior_log.substring(behavior_log.length - MAX_LOG);
            }
            behavior_log = 'Recent behaviors log: \n' + behavior_log;
            await this.history.add('system', behavior_log);
        }

        // Handle other user messages
        await this.history.add(source, message);
        this.history.save();

        if (!self_prompt && this.self_prompter.isActive()) // message is from user during self-prompting
            max_responses = 1; // force only respond to this message, then let self-prompting take over
        if (this.agentSystem) {
            try {
                return await this.agentSystem.handleMessage(source, message, checkInterrupt, max_responses);
            } catch (err) {
                console.error('[Horizon] LLM agentSystem error:', err);
                this.routeResponse(source, `ИИ сейчас недоступен (${err?.message || 'ошибка'}). Работают все скрипт-команды — напиши "помощь".`);
                return false;
            }
        }
        for (let i=0; i<max_responses; i++) {
            if (checkInterrupt()) break;
            let history = this.history.getHistory();
            let res;
            try {
                res = await this.prompter.promptConvo(history);
            } catch (err) {
                console.error('[Horizon] LLM prompter error:', err);
                this.routeResponse(source, `ИИ сейчас недоступен (${err?.message || 'ошибка'}). Работают скрипт-команды — напиши "помощь".`);
                break;
            }
            if (checkInterrupt()) break;

            console.log(`${this.name} full response to ${source}: ""${res}""`);

            if (res.trim().length === 0) {
                console.warn('no response')
                break; // empty response ends loop
            }

            let command_name = containsCommand(res);

            if (command_name) { // contains query or command
                res = truncCommandMessage(res); // everything after the command is ignored
                this.history.add(this.name, res);
                
                if (!commandExists(command_name)) {
                    this.history.add('system', `Command ${command_name} does not exist.`);
                    console.warn('Agent hallucinated command:', command_name)
                    continue;
                }

                if (checkInterrupt()) break;
                this.self_prompter.handleUserPromptedCmd(self_prompt, isAction(command_name));

                if (settings.show_command_syntax === "full") {
                    this.routeResponse(source, res);
                }
                else if (settings.show_command_syntax === "shortened") {
                    // show only "used !commandname"
                    let pre_message = res.substring(0, res.indexOf(command_name)).trim();
                    let chat_message = `*used ${command_name.substring(1)}*`;
                    if (pre_message.length > 0)
                        chat_message = `${pre_message}  ${chat_message}`;
                    this.routeResponse(source, chat_message);
                }
                else {
                    // no command at all
                    let pre_message = res.substring(0, res.indexOf(command_name)).trim();
                    if (pre_message.trim().length > 0)
                        this.routeResponse(source, pre_message);
                }

                // Stop this command chain as well as any legacy turn awaiting a reply.
                if (command_name === '!stop') this.legacyStopGeneration++;
                let execute_res = await executeCommand(this, res);

                console.log('Agent executed:', command_name, 'and got:', execute_res);
                used_command = true;

                if (execute_res)
                    this.history.add('system', execute_res);
                else
                    break;
            }
            else { // conversation response
                this.history.add(this.name, res);
                this.routeResponse(source, res);
                break;
            }
            
            this.history.save();
        }

        return used_command;
    }

    async routeResponse(to_player, message) {
        if (this.shut_up) return;
        let self_prompt = to_player === 'system' || to_player === this.name;
        if (self_prompt && this.last_sender) {
            // this is for when the agent is prompted by system while still in conversation
            // so it can respond to events like death but be routed back to the last sender
            to_player = this.last_sender;
        }

        if (convoManager.isOtherAgent(to_player) && convoManager.inConversation(to_player)) {
            // if we're in an ongoing conversation with the other bot, send the response to it
            convoManager.sendToBot(to_player, message);
        }
        else {
            // otherwise, use open chat
            this.openChat(message);
            // note that to_player could be another bot, but if we get here the conversation has ended
        }
    }

    _sendChatChunk(part) {
        if (!part) return;
        if (Array.isArray(settings.only_chat_with) && settings.only_chat_with.length > 0) {
            for (const username of settings.only_chat_with) {
                this.bot?.whisper?.(username, part);
            }
        } else if (settings.chat_ingame) {
            this.bot?.chat?.(part);
        }
    }

    async openChat(message, opts = {}) {
        let to_translate = String(message ?? '');
        let remaining = '';
        let command_name = containsCommand(to_translate);
        let translate_up_to = command_name ? to_translate.indexOf(command_name) : -1;
        if (translate_up_to != -1) { // don't translate the command
            to_translate = to_translate.substring(0, translate_up_to);
            remaining = String(message).substring(translate_up_to);
        }
        const skipOutTranslate = Boolean(
            opts?.fromHorizon ||
            settings.horizon_script_only ||
            (settings.horizon_mode && /[а-яё]/i.test(to_translate))
        );
        message = skipOutTranslate
            ? (to_translate.trim() + (remaining ? " " + remaining : ""))
            : ((await handleTranslation(to_translate)).trim() + (remaining ? " " + remaining : ""));
        // newlines are interpreted as separate chats, which triggers spam filters. replace them with spaces
        message = message.replaceAll('\n', ' ').replace(/\s+/g, ' ').trim();
        if (!message) return;

        // Дедупликация одинаковых сообщений подряд (анти-спам на сервере Horizon 26.3)
        const now = Date.now();
        if (this._lastSentChatMsg === message && now - (this._lastSentChatAt || 0) < 1500) {
            return;
        }
        this._lastSentChatMsg = message;
        this._lastSentChatAt = now;

        // Режем длинные строки <= 240 символов, чтобы сервер 26.3 не кикал за переполнение чата
        const chunks = [];
        let rest = message;
        while (rest.length > 240) {
            let cut = rest.lastIndexOf(' ', 240);
            if (cut < 120) cut = 240;
            chunks.push(rest.slice(0, cut).trim());
            rest = rest.slice(cut).trim();
        }
        if (rest) chunks.push(rest);

        const isPublicChat = !Array.isArray(settings.only_chat_with) || settings.only_chat_with.length === 0;
        if (isPublicChat && settings.speak) {
            speak(to_translate, this.prompter?.profile?.speak_model);
        }

        if (!Array.isArray(this._horizonChatQueue)) {
            this._horizonChatQueue = [];
        }
        let startIdx = 0;
        if (!this._horizonChatTimer && this._horizonChatQueue.length === 0 && chunks.length > 0) {
            this._sendChatChunk(chunks[0]);
            startIdx = 1;
        }
        for (let i = startIdx; i < chunks.length; i++) {
            this._horizonChatQueue.push(chunks[i]);
        }
        if (this._horizonChatQueue.length > 0 && !this._horizonChatTimer) {
            const flushNext = () => {
                this._horizonChatTimer = null;
                if (this._stopped || !this._horizonChatQueue?.length) return;
                const next = this._horizonChatQueue.shift();
                this._sendChatChunk(next);
                if (this._horizonChatQueue.length > 0 && !this._stopped) {
                    this._horizonChatTimer = setTimeout(flushNext, 120);
                    this._horizonChatTimer?.unref?.();
                }
            };
            this._horizonChatTimer = setTimeout(flushNext, 120);
            this._horizonChatTimer?.unref?.();
        }

        if (isPublicChat && serverProxy.getSocket()) {
            sendOutputToServer(this.name, message);
        }
    }

    startEvents() {
        // Custom events
        this.bot.on('time', () => {
            if (this.bot.time.timeOfDay == 0)
            this.bot.emit('sunrise');
            else if (this.bot.time.timeOfDay == 6000)
            this.bot.emit('noon');
            else if (this.bot.time.timeOfDay == 12000)
            this.bot.emit('sunset');
            else if (this.bot.time.timeOfDay == 18000)
            this.bot.emit('midnight');
        });

        let prev_health = this.bot.health;
        this.bot.lastDamageTime = 0;
        this.bot.lastDamageTaken = 0;
        this.bot.on('health', () => {
            if (this.bot.health > 0) {
                const aliveInvCnt = (this.bot.inventory?.items?.() || []).reduce((s, i) => s + (Number(i.count) || 1), 0);
                if (aliveInvCnt > 0) this._lastNonEmptyInvCount = aliveInvCnt;
                if (this.bot.game?.dimension) this._lastAliveDim = this.bot.game.dimension;
            }
            if (this.bot.health < prev_health) {
                this.bot.lastDamageTime = Date.now();
                this.bot.lastDamageTaken = prev_health - this.bot.health;
            }
            prev_health = this.bot.health;
        });
        this.bot.on('death', () => {
            this.bot._horizonInSosBunker = false;
            this.bot._horizonSosPending = null;
            const deathPosNow = this.bot.entity?.position;
            const liveInvCnt = (this.bot.inventory?.items?.() || []).reduce((s, i) => s + (Number(i.count) || 1), 0);
            this._lastPreDeathInvCount = Math.max(liveInvCnt, this._lastNonEmptyInvCount || 0);
            this._lastNonEmptyInvCount = 0;
            this._lastDeathDim = this.bot.game?.dimension || this._lastAliveDim || null;
            if (deathPosNow) {
                this._lastDeathPos = { x: deathPosNow.x, y: deathPosNow.y, z: deathPosNow.z };
                try {
                    this.memory_bank?.rememberPlace?.('last_death_position', deathPosNow.x, deathPosNow.y, deathPosNow.z);
                } catch {
                    // ignore
                }
            }
            this._lastDeathPosAt = Date.now();
            this.agentSystem?.cancelTask();
            this.actions.cancelResume();
            this.actions.stop().catch(error => console.error('Error stopping after death:', error));
        });
        this.bot.on('messagestr', async (message, _, jsonMsg) => {
            const isTranslateDeath = Boolean(jsonMsg?.translate && jsonMsg.translate.startsWith('death'));
            const isBotPrefix = Boolean(message && (message === this.name || message.startsWith(`${this.name} `)));
            const isPlainDeath = Boolean(!jsonMsg?.translate && isBotPrefix &&
                /\b(died|killed|slain|burned|lava|drowned|fell|blown up|shot|withered|погиб|умер|сгорел|разбился|утонул)\b/i.test(message)
            );
            if (isTranslateDeath || isPlainDeath) {
                if (isBotPrefix) {
                    console.log('Agent died: ', message);
                    const freshPos = (this._lastDeathPos && Date.now() - (this._lastDeathPosAt || 0) < 10000)
                        ? this._lastDeathPos
                        : null;
                    let death_pos = freshPos || this.bot.entity?.position;
                    this._lastDeathPos = death_pos ? { x: death_pos.x, y: death_pos.y, z: death_pos.z } : null;
                    if (death_pos) {
                        this.memory_bank.rememberPlace('last_death_position', death_pos.x, death_pos.y, death_pos.z);
                    }
                    if (settings.horizon_mode) {
                        try {
                            await handleBotDeathRecovery(this, death_pos, this._lastDeathDim || this.bot.game?.dimension, {
                                causeText: message,
                                translateKey: jsonMsg?.translate || null,
                                preDeathInvCount: this._lastPreDeathInvCount || 0,
                            });
                        } catch (err) {
                            console.error('Error in handleBotDeathRecovery:', err);
                        }
                        return;
                    }
                    let death_pos_text = null;
                    if (death_pos) {
                        death_pos_text = `x: ${death_pos.x.toFixed(2)}, y: ${death_pos.y.toFixed(2)}, z: ${death_pos.z.toFixed(2)}`;
                    }
                    const dimension = this.bot.game.dimension;
                    const note = `You died at position ${death_pos_text || "unknown"} in the ${dimension} dimension with the final message: '${message}'. Your place of death is saved as 'last_death_position'. Previous actions were stopped.`;
                    try {
                        if (this.agentSystem) await this.agentSystem.recordWorldEvent(note);
                        else await this.handleMessage('system', `${note} You have respawned and can return if needed.`);
                    } catch (error) {
                        console.error('Error handling death message:', error);
                    }
                } else if (settings.horizon_mode) {
                    const players = Object.keys(this.bot.players || {}).filter(n => n && n !== this.name);
                    const withArg = jsonMsg?.with?.[0]?.text || jsonMsg?.with?.[0]?.insertion || null;
                    const deadPlayer = (withArg && withArg !== this.name ? withArg : null) ||
                        players.find(n => message.startsWith(`${n} `) || message === n);
                    if (deadPlayer) {
                        const nowOffer = Date.now();
                        const prevOfferAt = (this._lastDeathOfferAt || (this._lastDeathOfferAt = new Map())).get(deadPlayer) || 0;
                        if (nowOffer - prevOfferAt < 10000) return;
                        this._lastDeathOfferAt.set(deadPlayer, nowOffer);
                        const livePos = this.bot.players?.[deadPlayer]?.entity?.position;
                        const cachedPos = this._playerLastPos?.get(deadPlayer);
                        const pos = livePos ? { x: livePos.x, y: livePos.y, z: livePos.z } : (cachedPos || null);
                        registerPlayerDeathOffer(this, deadPlayer, pos);
                    }
                }
            }
        });
        this.bot.on('idle', () => {
            this.bot.clearControlStates();
            this.bot.pathfinder.stop(); // clear any lingering pathfinder
            this.bot.modes.unPauseAll();
            setTimeout(() => {
                if (this.isIdle()) {
                    this.actions.resumeAction();
                }
            }, 1000);
        });

        // Init NPC controller
        this.npc.init();
        installHorizonReflexes(this);

        // Адаптивный цикл обновления: 300 мс в активности, 750 мс в полном простое horizon_mode
        const ACTIVE_INTERVAL = 300;
        const IDLE_INTERVAL = 750;
        let last = Date.now();
        const loopTimer = setTimeout(async () => {
            while (!this._stopped) {
                let start = Date.now();
                try {
                    await this.update(start - last);
                } catch (err) {
                    console.error('[Agent update error]:', err?.message || err);
                }
                const horizonQuietIdle = Boolean(
                    settings.horizon_mode &&
                    this.isIdle() &&
                    !this.self_prompter?.isActive?.() &&
                    !this.bot?._horizonCombatBusy &&
                    !this.bot?._horizonMiningProgress
                );
                const targetInterval = horizonQuietIdle ? IDLE_INTERVAL : ACTIVE_INTERVAL;
                let remaining = targetInterval - (Date.now() - start);
                if (remaining > 0) {
                    await new Promise((resolve) => {
                        const t = setTimeout(resolve, remaining);
                        t?.unref?.();
                    });
                }
                last = start;
            }
        }, ACTIVE_INTERVAL);
        loopTimer?.unref?.();

        this.bot.emit('idle');
    }

    async update(delta) {
        this.agentSystem?.tick();
        await this.bot.modes.update();
        this.self_prompter.update(delta);
        pushPositionIfMoved(this);
        await this.checkTaskDone();
    }

    isIdle() {
        return !this.taskAgent?.is_running && !this.actions.executing;
    }
    

    cleanKill(msg='Killing agent process...', code=1) {
        this._stopped = true;
        if (this._horizonChatTimer) {
            clearTimeout(this._horizonChatTimer);
            this._horizonChatTimer = null;
        }
        if (Array.isArray(this._horizonChatQueue)) {
            this._horizonChatQueue.length = 0;
        }
        this.agentSystem?.cancelTask();
        console.error(`[cleanKill] ${this.name}: ${msg} (exit code ${code})`);
        this.history.add('system', msg);
        if (this.bot?._client?.state === 'play' && !this._disconnectHandled) {
            try {
                this.bot.chat(code > 1 ? 'Restarting.': 'Exiting.');
            } catch {
                // socket already closed
            }
        }
        this.history.save();
        clearTriggerTimers(this, { clearRules: true });
        this._horizonWorldMemory?.syncPlacesFromMemoryBank?.(this.memory_bank);
        this._horizonWorldMemory?.flushSaveSync?.();
        this._horizonGlobalBrain?.flushSaveSync?.();
        if (this._horizonDecisionLogger && !this._horizonDecisionLogger.inMemoryOnly) {
            if (code !== 0) saveCrashReportSync(this, msg);
            generateSessionReport(this).catch?.(() => {});
        } else {
            this._horizonDecisionLogger?.flush?.().catch?.(() => {});
        }
        process.exit(code);
    }
    async checkTaskDone() {
        if (this.task.data) {
            let res = this.task.isDone();
            if (res) {
                await this.history.add('system', `Task ended with score : ${res.score}`);
                await this.history.save();
                // await new Promise(resolve => setTimeout(resolve, 3000)); // Wait 3 second for save to complete
                console.log('Task finished:', res.message);
                this.killAll();
            }
        }
    }

    killAll() {
        serverProxy.shutdown();
    }
}
