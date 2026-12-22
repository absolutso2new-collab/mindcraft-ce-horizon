// Русскоязычный интеллектуальный роутер команд для Mindcraft-CE (Horizon):
// - Свободный порядок слов и устойчивость к опечаткам ("тотем возьми в левую руку", "вощьми меч в рукки", "иди замногй", "железоь")
// - Уточнение количества, если не указано ("наруби дерева и скинь мне" -> "Сколько добыть...?" -> ответ "10" -> добыча и доставка!)
// - Стек фоновых задач с автовозвратом ("Задача 2 выполнена! Возвращаюсь к задаче 1: следовать за вами.")
// - Вежливые подсказки похожих команд ("Извините, такой команды нет. Возможно, вы имели в виду: ...")
// - Строго русские ответы без английского мусора из внутренних логов

import { executeCommand } from '../agent/commands/index.js';
import settings from '../agent/settings.js';
import {
    resolveItemOrBlock,
    resolveMob,
    ruLabel,
    levenshtein,
    getDropCandidatesForBlock,
    findMatchingInventoryItems,
    getLootSourceHint,
} from './mc_ru_dict.js';
import {
    formatInventorySummary,
    lookAroundSummary,
    formatSavedPlaces,
    recoverDeathLoot,
    equipSmart,
    equipBestWeapon,
    takeCategoryFromChest,
    sweepHorizonRuntimeCaches,
    walkToNear,
    equipBestToolForBlock,
    resolveSosBunkerResupply,
    formatDurabilityReport,
    pickupItems,
    ensureInventorySpaceForMining,
} from './horizon_skills.js';
import {
    computeMissingIngredients,
    formatMissingRu,
} from './craft_planner.js';
import {
    parseNaturalServerCommand,
    parseTpClarification,
    toVanillaGiveItemId,
    resolveStructure,
    resolveOnlinePlayerName,
    parseStructureClarification,
    runServerSlashCommand,
} from './server_commands.js';
import { makeSkillResult, escapeCmdArg } from './skill_result.js';
import { sweepModeSayCooldown } from '../agent/modes.js';
import { getWorkingMemory, resolveCoreference } from './working_memory.js';
import { getWorldMemory, getDimensionName, computeWorldFingerprint } from './world_memory.js';
import { getGlobalBrain, normalizePhraseTemplate, isPlausibleCorrection } from './global_brain.js';
import { generateSmartDialogueReply } from './dialogue_brain.js';
import { askGroqCompanion, hasGroqConfigured, extractOfferFromCompanionText, recordCompanionChatTurn } from './groq_chat.js';
import { parseAclCommand, checkActionPermissions, getPlayerRole, ROLES } from './access_control.js';
import { parseTriggerOrLoopCommand, clearTriggerTimers, getTriggerState } from './task_triggers.js';
import { getDecisionLogger, formatDebugSummary, generateSessionReport } from './telemetry.js';
import { resolvePlayerGazeTarget, isBotBusyForBackgroundAction } from './companion_ai.js';
import { countNearbySortChests } from './skills/storage_skills.js';
import { normalizeHorizonInput } from './nlp/fuzzy_ru.js';
import {
    HELP_TEXT,
    COMMAND_SUGGESTIONS,
    MINE_STEMS,
    DELIVER_STEMS,
    EQUIP_STEMS,
    ATTACK_STEMS,
    CRAFT_STEMS,
    SMELT_STEMS,
    SEARCH_STEMS,
    PLACE_STEMS,
    WORD_NUMBERS,
    normalizeRu,
    wordMatchesStems,
    hasAnyVerb,
    stripVerbTokens,
    extractExplicitCount,
    extractExplicitRadius,
    suggestClosestCommands,
    stripBotAddress,
    containsActionVerb,
} from './nlp/command_catalog.js';

export { extractExplicitCount, suggestClosestCommands, stripBotAddress, HELP_TEXT, escapeCmdArg };

// Персистентное состояние диалога и стека задач на каждого агента/игрока
const pendingQuestions = new Map(); // key: `${botName}:${sender}` -> { actionType, block, sender, expiresAt }
const pendingCraftRequests = new Map(); // key: `${botName}:${sender}` -> { itemName, count, missing, sender, expiresAt }
const pendingOpDialogs = new Map(); // key: `${botName}:${sender}` -> { kind, ..., expiresAt }
const pendingEquipChoices = new Map(); // key: `${botName}:${sender}` -> { hand, sender, expiresAt }
const pendingFailedUtterances = new Map(); // key: `${botName}:${sender}` -> { rawText, normKey, sender, at, expiresAt }
const agentTaskState = new WeakMap(); // agent -> { standingTask, pausedStandingTask, activeFiniteTask, activeFiniteLabel, suspendedFiniteTasks, gen }

function pruneExpiredPendingMap(map, now, maxEntries = 100) {
    for (const [k, v] of map.entries()) {
        if (!v || (v.expiresAt && now >= v.expiresAt)) {
            map.delete(k);
        }
    }
    while (map.size > maxEntries) {
        map.delete(map.keys().next().value);
    }
}

function countBotShelterMaterial(bot, mat) {
    if (!bot?.inventory?.items) return 0;
    return bot.inventory.items()
        .filter(i => (mat === 'oak_planks' || mat === 'planks') ? i.name.endsWith('_planks') : i.name === mat)
        .reduce((acc, i) => acc + (Number(i.count) || 0), 0);
}

function evaluateShelterMaterialAction(bot, size, mat) {
    const have = countBotShelterMaterial(bot, mat);
    if (have >= 72) {
        return {
            type: 'command',
            cmd: `!buildShelter(${size}, false, "${escapeCmdArg(mat)}")`,
            ack: `В инвентаре есть ${have} шт. (${ruLabel(mat)}). Строю дом!`,
        };
    }
    return {
        type: 'opDialog',
        dialog: { kind: 'shelter_source', size, material: mat, have },
        prompt: `У меня сейчас только ${have} шт. (${ruLabel(mat)}), а на дом с полом и крышей нужно 72. Накопать самому или выдать себе через консоль? Напиши «накопай» или «выдай».`,
    };
}

/**
 * Единый сборщик мусора кэшей диалогов и runtime-структур за долгие игровые сессии.
 */
export function sweepStaleHorizonCaches(agent = null, now = Date.now()) {
    pruneExpiredPendingMap(pendingQuestions, now);
    pruneExpiredPendingMap(pendingCraftRequests, now);
    pruneExpiredPendingMap(pendingOpDialogs, now);
    pruneExpiredPendingMap(pendingEquipChoices, now);
    pruneExpiredPendingMap(pendingFailedUtterances, now);
    if (agent?._playerDeaths && typeof agent._playerDeaths === 'object') {
        const players = agent.bot?.players || {};
        for (const [uname, rec] of Object.entries(agent._playerDeaths)) {
            if (!players[uname] && rec?.time && now - rec.time > 1_800_000) {
                delete agent._playerDeaths[uname];
            }
        }
    }
    if (agent) {
        sweepHorizonRuntimeCaches(agent, now);
    }
    sweepModeSayCooldown(now, 50);
}

export function getTaskState(agent) {
    if (!agent) {
        return {
            standingTask: null,
            pausedStandingTask: null,
            activeFiniteTask: null,
            activeFiniteLabel: null,
            suspendedFiniteTasks: [],
            stayPinned: false,
            gen: 0,
        };
    }
    let st = agentTaskState.get(agent);
    if (!st) {
        st = {
            standingTask: null,
            pausedStandingTask: null,
            activeFiniteTask: null,
            activeFiniteLabel: null,
            suspendedFiniteTasks: [],
            stayPinned: false,
            gen: 0,
        };
        agentTaskState.set(agent, st);
    }
    agent._horizonTaskState = st;
    if (agent.bot) {
        agent.bot._horizonTaskState = st;
    }
    return st;
}

export function clearHorizonStandingTask(agent) {
    const st = getTaskState(agent);
    st.standingTask = null;
    st.pausedStandingTask = null;
    st.activeFiniteTask = null;
    st.activeFiniteLabel = null;
    st.suspendedFiniteTasks = [];
    st.stayPinned = false;
}

export function resetHorizonRouterState(agent = null) {
    pendingQuestions.clear();
    pendingCraftRequests.clear();
    pendingOpDialogs.clear();
    pendingEquipChoices.clear();
    pendingFailedUtterances.clear();
    if (agent) {
        agentTaskState.delete(agent);
        agent._recentBotDeaths = [];
        agent._horizonOwner = null;
        agent._horizonRoles = null;
        agent._lastUtilityAction = null;
        agent._horizonUtilityDisabled = false;
        clearTriggerTimers(agent, { clearRules: true });
        agent._horizonDecisionLogger?.clear?.();
        agent._horizonWorkingMemory?.clear?.();
        agent.bot?._horizonWorkingMemory?.clear?.();
        agent._horizonGlobalBrain?.clear?.();
        agent.bot?._horizonGlobalBrain?.clear?.();
    }
}

async function waitForBotRespawnReady(bot, timeoutMs = 4500) {
    if (!bot || (typeof bot.health === 'number' && bot.health >= 18 && bot.entity?.position)) {
        await new Promise(r => setTimeout(r, 80));
        return true;
    }
    await new Promise((resolve) => {
        let done = false;
        const finish = () => {
            if (done) return;
            done = true;
            bot.off?.('spawn', onSpawn);
            bot.removeListener?.('spawn', onSpawn);
            clearTimeout(timer);
            resolve(true);
        };
        const onSpawn = () => setTimeout(finish, 300);
        const timer = setTimeout(finish, timeoutMs);
        bot.once?.('spawn', onSpawn);
    });
    return true;
}

const UNSAFE_DEATH_CAUSE_RE = /(?:lava|inFire|onFire|hotFloor|outOfWorld|void|burned|tried to swim|withered|лаве|сгорел|бездну)/i;

/**
 * Умное восстановление после смерти с анти-фид защитой:
 * - записывает точку гибели в WorldMemory.hazards и _recentBotDeaths;
 * - при повторной смерти в радиусе 18 бл. за 3 мин, бездне (y <= -60) или лаве/огне ставит задачи на паузу;
 * - при первой безопасной смерти (< 180 бл.) возрождается, добирает меч/еду из ближайшего сундука, забирает лут, экипируется и возобновляет задачу.
 */
export async function handleBotDeathRecovery(agent, deathPos, dimension = null, opts = {}) {
    if (!agent) return { autoRecover: false, reason: 'no_agent' };
    const now = opts.now ?? Date.now();
    const dimRaw = typeof dimension === 'string' ? dimension : (agent.bot?.game?.dimension || 'overworld');
    const dim = getDimensionName({ game: { dimension: dimRaw } });
    const bot = agent.bot;
    const wm = agent._horizonWorldMemory || agent._worldMemory || bot?._horizonWorldMemory;

    if (deathPos) {
        wm?.recordHazard?.(bot || { game: { dimension: dim } }, deathPos, 'bot_death');
    }
    getDecisionLogger(agent)?.log('death_recovery', { deathPos, dim, cause: opts.translateKey || opts.causeText || '' });

    const recent = (agent._recentBotDeaths || []).filter(d => d && now - d.at < 180_000);
    const causeBlob = `${opts.translateKey || ''} ${opts.causeText || ''}`;
    const isVoid = Boolean(deathPos && deathPos.y <= -60);
    const isLavaOrFire = UNSAFE_DEATH_CAUSE_RE.test(causeBlob);
    const repeatedSameZone = Boolean(
        deathPos &&
        recent.some(d =>
            (!d.dimension || !dim || d.dimension === dim) &&
            Math.hypot((d.pos.x ?? 0) - deathPos.x, (d.pos.y ?? 0) - deathPos.y, (d.pos.z ?? 0) - deathPos.z) <= 18
        )
    );

    if (deathPos) {
        recent.push({ pos: { x: deathPos.x, y: deathPos.y, z: deathPos.z }, dimension: dim, at: now });
    }
    agent._recentBotDeaths = recent;

    const coords = deathPos
        ? `[${Math.round(deathPos.x)}, ${Math.round(deathPos.y)}, ${Math.round(deathPos.z)}]`
        : '[неизвестно]';

    if (!deathPos || isVoid || isLavaOrFire || repeatedSameZone) {
        clearHorizonStandingTask(agent);
        const reason = !deathPos ? 'no_pos' : (isVoid ? 'void' : (isLavaOrFire ? 'lava_or_fire' : 'repeat_death'));
        const msg = `Погиб в опасной зоне / повторно на ${coords}, сам не бегу, чтобы не потерять вещи снова. Напиши «вернись за вещами», если путь чист.`;
        agent.openChat?.(msg);
        return { autoRecover: false, reason, message: msg };
    }

    const state = getTaskState(agent);
    const startGen = state.gen;
    const savedStanding = state.standingTask ? { ...state.standingTask } : null;
    const savedFinite = state.activeFiniteTask ? { ...state.activeFiniteTask } : null;
    const savedSuspended = [...(state.suspendedFiniteTasks || [])];
    const hasTaskToResume = Boolean(savedStanding || savedFinite || savedSuspended.length > 0);

    const curInvCountPre = (bot?.inventory?.items?.() || []).reduce((s, i) => s + (Number(i.count) || 1), 0);
    const itemsDroppedEarly = Boolean(opts.itemsDropped || ((Number(opts.preDeathInvCount) || 0) > 0 && curInvCountPre === 0));
    if (!hasTaskToResume && !opts.recoverEvenWithoutTask && !itemsDroppedEarly) {
        const msg = `Я погиб на ${coords}! Напиши «вернись за вещами», чтобы я сбегал за лутом.`;
        agent.openChat?.(msg);
        return { autoRecover: false, reason: 'no_active_task', message: msg };
    }

    agent.openChat?.(`Погиб на ${coords}, возрождаюсь и иду за вещами чтобы продолжить задачу.`);
    if (!opts.skipSpawnWait) {
        await waitForBotRespawnReady(bot, opts.respawnWaitMs ?? 4500);
    }

    const curDim = getDimensionName(bot?.game?.dimension ? bot : { game: { dimension: dim } });
    const spawnPos = bot?.entity?.position;
    const curInvCount = (bot?.inventory?.items?.() || []).reduce((s, i) => s + (Number(i.count) || 1), 0);
    const itemsDropped = Boolean(opts.itemsDropped || ((Number(opts.preDeathInvCount) || 0) > 0 && curInvCount === 0));
    const botName = agent.name || bot?.username || 'HorizonBot';
    const dimMismatch = Boolean(curDim && dim && curDim !== dim);
    const distFromSpawn = spawnPos
        ? Math.hypot(spawnPos.x - deathPos.x, spawnPos.y - deathPos.y, spawnPos.z - deathPos.z)
        : 0;
    let teleportedToDeath = false;

    // Если вещи выпали (keepInventory выкл.) ИЛИ другое измерение с активной задачей — телепортируемся на место смерти через OP!
    const slashFn = opts.slashFn || ((cmd) => runServerSlashCommand(bot, cmd));
    const canTryTp = Boolean(itemsDropped || opts.forceTpToDeath || (dimMismatch && hasTaskToResume)) && bot?._horizonHasOp !== false && (dimMismatch || distFromSpawn > 16);
    if (canTryTp && bot) {
        const tx = Math.round(deathPos.x);
        const ty = Math.round(deathPos.y);
        const tz = Math.round(deathPos.z);
        const mcDim = dim.includes('end') ? 'minecraft:the_end' : (dim.includes('nether') ? 'minecraft:the_nether' : 'minecraft:overworld');
        const tpCmd = dimMismatch
            ? `/execute in ${mcDim} run tp ${botName} ${tx} ${ty} ${tz}`
            : `/tp ${botName} ${tx} ${ty} ${tz}`;
        const tpRes = await Promise.resolve(slashFn(tpCmd)).catch(() => null);
        if (tpRes?.ok) {
            teleportedToDeath = true;
            agent.openChat?.(`Вещи выпали — телепортировался на место смерти ${coords}, подбираю лут!`);
            if (!opts.skipSpawnWait) {
                await new Promise(r => setTimeout(r, 350));
            }
        }
    }

    if (!teleportedToDeath && dimMismatch) {
        clearHorizonStandingTask(agent);
        const msg = `Возродился в другом измерении (${curDim}), не могу сам добежать до ${coords}. Напиши «вернись за вещами» позже.`;
        agent.openChat?.(msg);
        return { autoRecover: false, reason: 'wrong_dimension', message: msg };
    }
    if (!teleportedToDeath && spawnPos && distFromSpawn > 180) {
        clearHorizonStandingTask(agent);
        const msg = `Точка смерти ${coords} слишком далеко (${Math.round(distFromSpawn)} бл. > 180), не бегу сам. Напиши «вернись за вещами» если нужно.`;
        agent.openChat?.(msg);
        return { autoRecover: false, reason: 'too_far', distance: distFromSpawn, message: msg };
    }

    // Берём запасной меч/еду из известного сундука WorldMemory рядом (<= 24 бл.), если инвентарь пуст
    if (wm && bot) {
        const inv = bot.inventory?.items?.() || [];
        const hasSword = inv.some(i => i?.name?.endsWith('_sword') || i?.name?.endsWith('_axe'));
        const hasFood = inv.some(i => /cooked_|bread|apple|steak|porkchop|carrot|potato/i.test(i?.name || ''));
        try {
            if (!hasFood && wm.findContainersWithItem?.('food', curDim, spawnPos, 24)?.length > 0) {
                await (opts.takeFromChestFn || takeCategoryFromChest)(bot, 'food', 4);
            }
            if (!hasSword && wm.findContainersWithItem?.('sword', curDim, spawnPos, 24)?.length > 0) {
                await (opts.takeFromChestFn || takeCategoryFromChest)(bot, 'sword', 1);
            }
        } catch {
            // ignore optional restock failure
        }
    }

    try {
        await (opts.recoverLootFn || recoverDeathLoot)(bot, deathPos);
        await (opts.equipArmorFn || ((b) => equipSmart(b, 'armor')))(bot);
        await (opts.equipWeaponFn || equipBestWeapon)(bot);
    } catch {
        // continue resuming best-effort
    }

    if (state.gen !== startGen) {
        return { autoRecover: true, resumedFinite: false, resumedStanding: false, reason: 'superseded_by_new_command' };
    }

    state.gen++;
    const resumeGen = state.gen;
    if (savedStanding) state.standingTask = savedStanding;
    state.suspendedFiniteTasks = savedSuspended;
    if (savedFinite) {
        if (bot?._horizonExcavateCheckpoint && savedFinite.cmd?.startsWith('!excavateSpace')) {
            savedFinite.excavateCheckpoint = bot._horizonExcavateCheckpoint;
        }
        state.suspendedFiniteTasks.push(savedFinite);
    }

    const runCmdFn = opts.executeCmdFn || ((cmd) => executeCommand(agent, cmd));
    agent.openChat?.(`Вернулся на ${coords}, собрал вещи и продолжаю работу.`);
    if (state.suspendedFiniteTasks.length > 0) {
        const nextTask = state.suspendedFiniteTasks.pop();
        if (nextTask.excavateCheckpoint && bot) {
            bot._horizonExcavateCheckpoint = nextTask.excavateCheckpoint;
        }
        const cmd = rebuildResumedFiniteCmd(nextTask);
        if (typeof opts.executeCmdFn === 'function') {
            await runCmdFn(cmd);
        } else {
            state.suspendedFiniteTasks.push(nextTask);
            Promise.resolve(resumeSuspendedOrStanding(agent, null, false, state, resumeGen)).catch(() => {});
        }
    } else if (state.standingTask) {
        Promise.resolve(runCmdFn(state.standingTask.cmd)).catch(() => {});
    }

    return { autoRecover: true, resumedFinite: Boolean(savedFinite || savedSuspended.length), resumedStanding: Boolean(savedStanding) };
}

/**
 * Регистрирует смерть игрока: сохраняет координаты и предлагает в чате телепортировать его обратно.
 */
export function registerPlayerDeathOffer(agent, deadPlayer, pos) {
    if (!agent || !deadPlayer) return;
    if (!agent._playerDeaths) agent._playerDeaths = {};
    const rounded = pos
        ? { x: Math.round(pos.x), y: Math.round(pos.y), z: Math.round(pos.z) }
        : null;
    if (rounded) {
        agent._playerDeaths[deadPlayer] = { ...rounded, time: Date.now() };
    }
    const botName = agent.name || 'HorizonBot';
    const pendingKey = `${botName}:${deadPlayer}`;
    if (rounded) {
        pendingOpDialogs.set(pendingKey, {
            kind: 'player_death_tp',
            player: deadPlayer,
            pos: rounded,
            expiresAt: Date.now() + 180000,
        });
        agent.openChat?.(
            `Игрок ${deadPlayer} погиб! Координаты смерти: [${rounded.x}, ${rounded.y}, ${rounded.z}]. Напиши «да», чтобы телепортировать обратно (или «нет»).`
        );
    } else {
        agent.openChat?.(`Игрок ${deadPlayer} погиб, но точные координаты его позиции не удалось зафиксировать.`);
    }
}

// NLP-функции и каталоги вынесены в ./nlp/command_catalog.js (с ре-экспортом сверху)

function parseCountReplyOnly(raw, pendingActionType = null) {
    const norm = normalizeRu(raw)
        .replace(/^(?:ну|давай|пусть|будет|хочу|надо|нужно|где то|примерно|в\s+радиусе|радиус|на|штук|по)\s+/gu, '')
        .trim();
    if (!norm) return null;
    if (/^(?:сколько\s+найдеш\p{L}*|сколько\s+сможеш\p{L}*|любое|любой|пофиг|без\s+разниц\p{L}*|несколько|максимум)$/u.test(norm)) {
        if (pendingActionType === 'searchEntity') return 256;
        if (pendingActionType === 'searchBlock') return 128;
        if (pendingActionType === 'killAll') return 48;
        return 8;
    }
    const maxCap = (pendingActionType === 'searchEntity' || pendingActionType === 'searchBlock' || pendingActionType === 'killAll') ? 512 : 640;
    if (/^\d{1,3}(?:\s*(?:шт|штук|штуки|штука|бл|блок|блока|блоков|м|метр\p{L}*))?$/u.test(norm)) {
        return Math.max(1, Math.min(maxCap, parseInt(norm, 10)));
    }
    if (WORD_NUMBERS[norm] != null) return WORD_NUMBERS[norm];
    const m = norm.match(/^(\d{1,3})\s*стак/u);
    if (m) return Math.max(1, Math.min(maxCap, Number(m[1]) * 64));
    return null;
}

function parseCraftReplyOnly(raw) {
    const norm = normalizeRu(raw);
    if (!norm) return null;
    if (/^(?:есть|да|ага|угу|имеетс\p{L}*|скидыва\p{L}*|ща\s+скин\p{L}*|сейчас\s+скин\p{L}*|держ\p{L}*|лов\p{L}*|подбира\p{L}*|на)$/u.test(norm)) {
        return 'yes';
    }
    if (/^(?:нет|нету|неа|не\s+надо|сам|добудь\s+сам|иди\s+добудь|собери\s+сам|не\s+имеетс\p{L}*)$/u.test(norm)) {
        return 'no';
    }
    return null;
}

/**
 * Умное разбиение сложных многошаговых цепочек команд:
 * - делит по ";", "потом", "затем", "после этого"
 * - делит по запятой ",", если обе части содержат самостоятельные действия
 * - делит по " и ", ТОЛЬКО если вторая часть содержит новое действие И это НЕ связка "добудь ... и скинь/принеси" (которая обрабатывается атомарно как collectAndDeliver!).
 */
export function splitChain(text) {
    const primaryParts = String(text || '')
        .split(/\s*(?:;|,\s*(?:а\s+)?(?:потом|затем|после\s+этого)(?![\p{L}\p{N}_])|(?<![\p{L}\p{N}_])(?:\s+и\s+)?(?:потом|затем|после\s+чего|после\s+этого)(?![\p{L}\p{N}_])|\s+and\s+then\s+)\s*/iu)
        .map(s => s.trim())
        .filter(Boolean);

    const commaExpanded = [];
    for (const part of primaryParts) {
        const byComma = part.split(/\s*,\s*/u).map(s => s.trim()).filter(Boolean);
        if (byComma.length <= 1) {
            commaExpanded.push(part);
            continue;
        }
        let acc = byComma[0];
        for (let i = 1; i < byComma.length; i++) {
            const next = byComma[i].replace(/^а\s+(?:также\s+)?/iu, '').trim();
            if (containsActionVerb(acc) && containsActionVerb(next)) {
                commaExpanded.push(acc);
                acc = next;
            } else {
                acc = `${acc}, ${byComma[i]}`;
            }
        }
        commaExpanded.push(acc);
    }

    const result = [];
    for (const chunk of commaExpanded) {
        const subParts = chunk.split(/\s+и\s+/iu).map(s => s.trim()).filter(Boolean);
        if (subParts.length <= 1) {
            result.push(chunk);
            continue;
        }
        let acc = subParts[0];
        for (let i = 1; i < subParts.length; i++) {
            const next = subParts[i];
            const accNorm = normalizeRu(acc);
            const accWords = accNorm.split(' ');
            const nextWords = normalizeRu(next).split(' ');
            const isExcavationFirst = /(?:дырк|яму|ямк|котлован|комнат|хат|землянк|бункер|туннел)/u.test(accNorm);
            const isMineThenDeliver = !isExcavationFirst &&
                hasAnyVerb(accWords, [...MINE_STEMS, ...SEARCH_STEMS], 1) &&
                hasAnyVerb(nextWords, DELIVER_STEMS, 1) &&
                !hasAnyVerb(nextWords, [...MINE_STEMS, ...EQUIP_STEMS, ...ATTACK_STEMS, ...CRAFT_STEMS], 1);
            const isMineThenStore = !isExcavationFirst &&
                hasAnyVerb(accWords, MINE_STEMS, 1) &&
                /сундук/u.test(next);
            if (!isMineThenDeliver && !isMineThenStore && containsActionVerb(next)) {
                result.push(acc);
                acc = next;
            } else {
                acc = `${acc} и ${next}`;
            }
        }
        result.push(acc);
    }
    return result;
}

/**
 * Разбор одной одиночной команды (поддерживает свободный порядок слов в русском языке и опечатки).
 */
import { findMatchingInventoryItems as findInvItemsForQuery } from './mc_ru_dict.js';

const INV_HAS_RE = /^(?:а\s+)?(?:у\s+тебя\s+(?:есть|найд\w+|имеет\w*)|есть\s+ли(?:\s+у\s+тебя)?|имеется|у\s+тебя\s+ес(?:ть|т)\s+ли|где\s+(?:твой|твоя|тво[её]|твои|у\s+тебя))\s+(.+)$/u;
const WHY_RE = /^(?:почему|зачем|отчего|нафига|нахрена|че\s+ты|чё\s+ты|что\s+ты\s+так)\s+(.+)$|^(?:че|чё|что)\s+ты\s+(?:так\s+)?(?:добыва|копа|руби|прыга|скача|присед|крут|стоиш|смотр|ход|бега)\w*.*$/u;

/** Ответ на вопрос «у тебя есть <предмет>?» по реальному инвентарю. */
export function answerInventoryHas(bot, itemKey, rawLabel = '') {
    const key = itemKey || '';
    const found = key ? findInvItemsForQuery(bot, key) : [];
    const label = ruLabel(key) || rawLabel || key;
    if (found.length > 0) {
        const total = found.reduce((s, i) => s + (i.count || 0), 0);
        const parts = found.slice(0, 4).map(i => {
            let dur = '';
            if (i.maxDurability > 0 && i.durabilityUsed != null) {
                dur = ` (прочность ${Math.max(0, i.maxDurability - i.durabilityUsed)}/${i.maxDurability})`;
            }
            return `${ruLabel(i.name) || i.name} ×${i.count || 1}${dur}`;
        });
        return `Да, есть: ${parts.join(', ')}${found.length > 1 || total > 1 ? '' : ''}.`;
    }
    const tools = (bot?.inventory?.items?.() || [])
        .filter(i => /_(pickaxe|axe|shovel|hoe|sword)$/.test(i.name))
        .map(i => ruLabel(i.name) || i.name);
    const toolTxt = tools.length ? `из инструментов есть только: ${[...new Set(tools)].join(', ')}` : 'инструментов нет совсем';
    const craftHint = /^(?:axe|pickaxe|shovel|hoe|sword)$/.test(key) || /_(axe|pickaxe|shovel|hoe|sword)$/.test(key)
        ? ` Скажи «скрафти ${label}», если сделать!`
        : '';
    return `Нет, ${label} у меня нет (${toolTxt}).${craftHint}`;
}

/** Ответ на вопросы «почему / зачем ...» по текущему состоянию бота. */
export function answerWhyQuestion(agent, topicRaw, state) {
    const topic = String(topicRaw || '').toLowerCase();
    const bot = agent?.bot;
    const axes = findInvItemsForQuery(bot, 'axe');
    if (/кирк|инструмент|топор|лопат|руб|дерев/u.test(topic)) {
        if (axes.length === 0) {
            return 'Топора в инвентаре нет, поэтому дерево киркой не рублю — берегу её прочность. Скажи «скрафти топор», и буду рубить как надо.';
        }
        return `Для дерева беру ${ruLabel(axes[0].name) || axes[0].name}, а кирку оставляю для камня и руды — так инструменты служат дольше.`;
    }
    if (/прыг|скач|двиг|присед|шифт|крут|стоиш|ходиш|бега|смотр|простой|стоишь/u.test(topic)) {
        const tasks = state ? formatTasksOverview(state) : '';
        const idle = !agent?._horizonIdlePersonaDisabled;
        return tasks && !/нет/i.test(String(tasks).slice(0, 12))
            ? `Сейчас занят: ${String(tasks).slice(0, 140)}`
            : (idle ? 'Просто вожусь рядом, пока нет задач (могу «стой смирно» — тогда замру).' : 'Стою смирно, как ты просил.');
    }
    return 'Делаю то, что запланировано в задачах. Напиши «задачи», чтобы увидеть список, или «стоп», чтобы остановить.';
}

export function parseSingleHorizonCommand(rawText, sender = 'Player', bot = null) {
    const text = String(rawText || '')
        .replace(/^(?:пожалуйста|пж|слушай|эй)\s+/iu, '')
        .replace(/\s+(?:пожалуйста|пж)$/iu, '')
        .trim();
    if (!text) return null;

    const low = normalizeRu(text);
    const words = low.split(' ').filter(Boolean);

    // 1. Справка и быстрые разговорные/служебные реплики
    if (/^(?:помощ|команд|справк|что умеешь|help|commands|\?)/u.test(low)) {
        return { type: 'reply', text: HELP_TEXT };
    }
    if (/^(?:привет|здарова|ку|хай|здорово|добрый день|hi|hello)$/u.test(low)) {
        return { type: 'reply', text: `Привет, ${sender}! Готов помогать. Напиши задачу или «помощь».` };
    }
    if (/^(?:че|чё|что|ау|ты тут|живой|как дела|кто ты)$/u.test(low)) {
        return { type: 'reply', text: `Я тут, на связи! Пиши задачу по-русски (например: «за мной», «добудь 10 дерева и скинь мне», «возьми меч»).` };
    }
    if (/на\s+русс?ком|по[- ]?русс?ки/u.test(low)) {
        return { type: 'reply', text: 'Понял, общаюсь только на русском языке!' };
    }
    if (/^(?:умри|сдохни|убейся|суицид)$/u.test(low)) {
        return { type: 'reply', text: 'Умирать не буду — я ещё пригожусь! Если нужно убрать меня из мира, нажми «Убрать бота» в меню паузы или напиши /бот стоп.' };
    }
    if (/^(?:убей|прикончи|убе[ий]\s+пожалуйста)\s+меня(?:\s+пожалуйста)?$/u.test(low)) {
        return {
            type: 'serverCmd',
            command: `/kill ${sender}`,
            ack: `Убиваю ${sender} командой /kill по твоей просьбе.`,
        };
    }

    // 1.5. Приоритетный отчёт (с опечатками «создац отчет», «создкай отчет», «сделац отчет», «составь отчет») ДО CRAFT_STEMS
    if (/^(?:(?:сохрани|созда\p{L}*|создк\p{L}*|сдела\p{L}*|состав\p{L}*|напиш\p{L}*|сгенерируй|покажи|дай|выведи)\s+)?отч[её]т(?:\s+сессии)?$|^(?:почему\s+тупил|что\s+случилось|диагностика\s+ошибок)$/u.test(low)) {
        return { type: 'sessionReportQuery', save: !/почему\s+тупил/u.test(low) };
    }

    // 1.6. Физические мини-команды: «прыгни N раз», «присядь N раз», «посмотри на меня»
    {
        const jumpM = low.match(/^(?:прыгн[иь]|подпрыгн[иь]|попрыгай|jump)(?:\s+(\d+)(?:\s+раз\p{L}*)?)?$/u);
        if (jumpM) {
            const cnt = jumpM[1] ? Math.max(1, Math.min(10, Number(jumpM[1]))) : 1;
            return { type: 'command', cmd: `!performGesture("jump", ${cnt}, "${escapeCmdArg(sender)}")`, ack: null };
        }
        const crouchM = low.match(/^(?:присяд[иь]|поприседай|crouch)(?:\s+(\d+)(?:\s+раз\p{L}*)?)?$/u);
        if (crouchM) {
            const cnt = crouchM[1] ? Math.max(1, Math.min(10, Number(crouchM[1]))) : 1;
            return { type: 'command', cmd: `!performGesture("crouch", ${cnt}, "${escapeCmdArg(sender)}")`, ack: null };
        }
        if (/^(?:посмотри|глянь|повернись)\s+(?:на\s+меня|сюда|ко\s+мне)$/u.test(low)) {
            return { type: 'command', cmd: `!performGesture("look", 1, "${escapeCmdArg(sender)}")`, ack: null };
        }
    }

    // 1.7. Кристалл Энда — безопасное дистанционное уничтожение луком (НИКОГДА не в MINE_STEMS!)
    if (/(?:кристалл?\s+энд\p{L}*|эндер\s+кристалл?|end[_\s]?crystal)/u.test(low) &&
        /(?:слома|уничтож|взорв|сбей|сбит|расстреля|убей|атаку|выстрел|стреля|убер)/u.test(low)) {
        return {
            type: 'command',
            cmd: '!destroyEndCrystal(48)',
            ack: 'Ищу кристалл Энда для безопасного выстрела с дистанции...',
        };
    }

    // 1.8. Расчистка травы/цветов/кустов вокруг (без траты прочности меча/кирки)
    if (/(?:слома|убер|расчист|скос|покос|очист|выруб)\p{L}*/u.test(low) &&
        /(?:^|\s)(?:трав\p{L}*|цвет\p{L}*|куст\p{L}*|заросл\p{L}*|сорняк\p{L}*|листь\p{L}*\s+на\s+земл\p{L}*|опавш\p{L}*\s+листь\p{L}*)(?=\s|$)/u.test(low)) {
        const radM = low.match(/(?:в\s+радиусе|радиус)\s*(\d+)/u);
        const rad = radM ? Math.max(2, Math.min(20, Number(radM[1]))) : 8;
        return {
            type: 'command',
            cmd: `!clearFoliage("${escapeCmdArg(sender)}", ${rad})`,
            ack: `Расчищаю траву и кусты вокруг (радиус ${rad} бл.).`,
        };
    }

    // 1.9. Патч 9.2: Лодки/вагонетки, синхронный сон, стелс, кузница 26.3, завхоз/печки, прогрессия, инженер, торговля
    if (/(?:сяд[ьу]|сад[иь]с[ь]?|прыг\p{L}*|зале[зж]\p{L}*)(?:\s+\S+){0,3}\s+в\s+(?:лодк\p{L}*|плот\p{L}*)|(?:сяд[ьу]|сад[иь]с[ь]?|встан[ь]?)\s+за\s+рул\p{L}*/u.test(low)) {
        return { type: 'command', cmd: `!mountBoat("${escapeCmdArg(sender)}", false)`, ack: 'Сажусь в лодку!' };
    }
    if (/(?:сяд[ьу]|сад[иь]с[ь]?|прыг\p{L}*|зале[зж]\p{L}*)(?:\s+\S+){0,3}\s+в\s+вагонетк\p{L}*/u.test(low)) {
        return { type: 'command', cmd: `!mountBoat("${escapeCmdArg(sender)}", true)`, ack: 'Сажусь в вагонетку!' };
    }
    if (/^(?:слез[ь]?|вылез[иь]?|выйд[иь]?)(?:\s+из\s+(?:лодк\p{L}*|вагонетк\p{L}*|плот\p{L}*|транспорт\p{L}*))?$/u.test(low)) {
        return { type: 'command', cmd: '!dismountBoat', ack: 'Вылезаю из транспорта.' };
    }
    if (/(?:забер\p{L}*|подбер\p{L}*|слома\p{L}*|убер\p{L}*)\s+лодк\p{L}*/u.test(low)) {
        return { type: 'command', cmd: `!pickupBoat("${escapeCmdArg(sender)}")`, ack: 'Забираю лодку.' };
    }
    // Управление лодкой: «плыви к деревне», «плыви к ближайшему острову», «плыви вперёд/назад/влево/вправо»
    // Если бот уже сидит в лодке — понимаем и короткие команды вроде «в деревню», «на остров», «вперёд», «налево»!
    const inBoatShortCmd = Boolean(bot?.vehicle) && (
        Boolean(resolveStructure(low)) ||
        /^(?:(?:в|к|на)\s+)?(?:остров\p{L}*|берег\p{L}*|суш[ауеи]|впер[её]д|назад|обратно|влево|налево|вправо|направо|на\s+север|на\s+юг|на\s+восток|на\s+запад|север|юг|восток|запад)(?:\s+\d+\s*(?:бл\p{L}*|метр\p{L}*)?)?$/u.test(low)
    );
    if (inBoatShortCmd || /(?:^|\s)(?:плыв\p{L}*|поплы\p{L}*|отплы\p{L}*|подплы\p{L}*|греб\p{L}*|рул\p{L}*)(?=\s|$)|(?:сда[йв]\p{L}*\s+назад\s+на\s+лодк)/u.test(low)) {
        const distM = low.match(/(\d+)\s*(?:бл\p{L}*|метр\p{L}*)?/u);
        const sailDist = distM ? Math.max(4, Math.min(200, Number(distM[1]))) : 0;
        const coordM = low.match(/(-?\d+)\s+(-?\d+)(?:\s+(-?\d+))?/);
        if (coordM && !/(\d+)\s*бл/u.test(low)) {
            const cx = Number(coordM[1]);
            const cz = coordM[3] != null ? Number(coordM[3]) : Number(coordM[2]);
            return {
                type: 'command',
                cmd: `!sailBoat("coords", "${cx},${cz}", "${escapeCmdArg(sender)}", 0)`,
                ack: `Плыву на лодке к координатам [${cx}, ${cz}]!`,
            };
        }
        const struct = resolveStructure(low);
        if (struct) {
            return {
                type: 'command',
                cmd: `!sailBoat("structure", "${escapeCmdArg(struct.id)}", "${escapeCmdArg(sender)}", 0)`,
                ack: `Ищу ${struct.label} и плыву туда на лодке!`,
            };
        }
        if (/(?:остров\p{L}*|берег\p{L}*|суш[ауеи]|земл[яюе]|причал\p{L}*)/u.test(low)) {
            return {
                type: 'command',
                cmd: `!sailBoat("island", "", "${escapeCmdArg(sender)}", 0)`,
                ack: 'Ищу ближайший остров/берег и плыву туда на лодке!',
            };
        }
        if (/(?:ко\s+мне|за\s+мной|сюда)/u.test(low)) {
            return {
                type: 'command',
                cmd: `!sailBoat("player", "${escapeCmdArg(sender)}", "${escapeCmdArg(sender)}", 0)`,
                ack: `Плыву на лодке к ${sender}!`,
            };
        }
        let dir = 'forward';
        let dirRu = 'вперёд';
        if (/(?:назад|обратно)/u.test(low)) { dir = 'backward'; dirRu = 'назад'; }
        else if (/(?:влево|налево|левее)/u.test(low)) { dir = 'left'; dirRu = 'налево'; }
        else if (/(?:вправо|направо|правее)/u.test(low)) { dir = 'right'; dirRu = 'направо'; }
        else if (/север/u.test(low)) { dir = 'north'; dirRu = 'на север'; }
        else if (/юг/u.test(low)) { dir = 'south'; dirRu = 'на юг'; }
        else if (/восток/u.test(low)) { dir = 'east'; dirRu = 'на восток'; }
        else if (/запад/u.test(low)) { dir = 'west'; dirRu = 'на запад'; }
        else if (/(?:туда|куда\s+я\s+смотр)/u.test(low)) { dir = 'look'; dirRu = 'туда, куда ты смотришь'; }
        return {
            type: 'command',
            cmd: `!sailBoat("direction", "${dir}", "${escapeCmdArg(sender)}", ${sailDist})`,
            ack: `Плыву на лодке ${dirRu}${sailDist ? ` (${sailDist} бл.)` : ''}!`,
        };
    }
    if (/(?:лож\p{L}*\s+спат\p{L}*|посп\p{L}*|спи)\s+со\s+мной|^(?:пойд[её]м|давай|пора|ляг|ложись|иди)\s+спат\p{L}*(?:\s+ты)?$|^спать\s+ляг$|^(?:ляг|ложись)\s+на\s+кровать/u.test(low)) {
        return { type: 'command', cmd: `!sleepWithOwner("${escapeCmdArg(sender)}")`, ack: 'Иду ложиться спать вместе с тобой.' };
    }
    if (/(?:выключ\p{L}*|отключ\p{L}*|убер\p{L}*|хватит)\s+(?:режим\s+)?(?:стелс\p{L}*|тихи\p{L}*\s+шаг|краст\p{L}*)/u.test(low)) {
        return { type: 'command', cmd: '!setStealthMode(false)', ack: 'Выключаю режим стелс.' };
    }
    if (/^(?:(?:включ\p{L}*\s+)?(?:режим\s+)?стелс|крадис[ь]?|тихи\p{L}*\s+шаг)$/u.test(low)) {
        return { type: 'command', cmd: '!setStealthMode(true)', ack: 'Включаю режим стелс (иду на Shift).' };
    }
    if (/(?:улучш\p{L}*|апгрейд\p{L}*|передела\p{L}*)\s+(.+?)\s+(?:до|в)\s+незерит\p{L}*/u.test(low)) {
        const m = low.match(/(?:улучш\p{L}*|апгрейд\p{L}*|передела\p{L}*)\s+(.+?)\s+(?:до|в)\s+незерит\p{L}*/u);
        const rawTarget = m?.[1]?.trim() || '';
        const targetKey = rawTarget === 'все' || rawTarget === 'всё' ? 'all' : (resolveItemOrBlock(rawTarget, 'equip') || 'all');
        return { type: 'command', cmd: `!smithNetherite("${escapeCmdArg(targetKey)}")`, ack: 'Иду к кузнечному столу для улучшения до незерита.' };
    }
    if (/(?:почин\p{L}*|отремонтир\p{L}*)\s*(.*?)\s*на\s+наковальн\p{L}*/u.test(low)) {
        const m = low.match(/(?:почин\p{L}*|отремонтир\p{L}*)\s*(.*?)\s*на\s+наковальн\p{L}*/u);
        const rawTarget = m?.[1]?.trim() || '';
        const targetKey = rawTarget ? (resolveItemOrBlock(rawTarget, 'equip') || '') : '';
        return { type: 'command', cmd: `!repairAtAnvil("${escapeCmdArg(targetKey)}")`, ack: 'Иду чинить снаряжение на наковальне.' };
    }
    if (/^зачару\p{L}*(?:\s+(.+))?$/u.test(low)) {
        const m = low.match(/^зачару\p{L}*(?:\s+(.+))?$/u);
        const rawTarget = m?.[1]?.trim() || '';
        const targetKey = rawTarget ? (resolveItemOrBlock(rawTarget, 'equip') || '') : '';
        return { type: 'command', cmd: `!enchantGear("${escapeCmdArg(targetKey)}")`, ack: 'Иду к столу зачарований.' };
    }
    if (/(?:рассортир\p{L}*\s+сундук\p{L}*|навед\p{L}*\s+поряд\p{L}*\s+(?:на\s+баз\p{L}*|в\s+сундук\p{L}*)|отсортир\p{L}*\s+(?:все\s+|ближайш\p{L}*\s+)?сундук\p{L}*|сортир\p{L}*\s+(?:все\s+|ближайш\p{L}*\s+)?сундук\p{L}*)/u.test(low)) {
        const isAllExplicit = /(?:^|\s)(?:все|везде|на\s+баз\p{L}*|сундуки)(?=$|\s|[.,!?])/u.test(low);
        const isGroupExplicit = /(?:^|\s)ближайшие(?=$|\s|[.,!?])/u.test(low);
        const isSingleExplicit = /(?:^|\s)(?:ближайший|этот|один|в\s+сундуке)(?=$|\s|[.,!?])/u.test(low);
        const chestCount = bot ? countNearbySortChests(bot, 20) : 0;
        if (chestCount >= 5 && !isAllExplicit && !isGroupExplicit && !isSingleExplicit) {
            return {
                type: 'opDialog',
                dialog: { kind: 'sort_scope', radius: 20, count: chestCount },
                prompt: `Вокруг много сундуков (${chestCount} шт.). Пересортировать все (только те, где есть вещи) или ближайшие? Напиши «все», «ближайшие» или «ближайший».`,
            };
        }
        if (isGroupExplicit) {
            return { type: 'command', cmd: '!sortChests(20, "nearest_group")', ack: 'Сортирую ближайшие сундуки (пропуская пустые).' };
        }
        if (isSingleExplicit || (!isAllExplicit && /сундук(?:\s|$)/u.test(low))) {
            return { type: 'command', cmd: '!sortChests(20, "nearest")', ack: 'Иду аккуратно сортировать вещи в ближайшем сундуке.' };
        }
        return { type: 'command', cmd: '!sortChests(20, "all")', ack: 'Навожу порядок и сортирую сундуки с вещами на базе.' };
    }
    if (/(?:загруз\p{L}*|заполн\p{L}*|раскида\p{L}*)\s+печ\p{L}*/u.test(low)) {
        return { type: 'command', cmd: '!loadFurnaces(20)', ack: 'Загружаю печки, плавильни и коптильни.' };
    }
    if (/(?:развейс\p{L}*|прокачайс\p{L}*)\s+до\s+(дерев\p{L}*|камн\p{L}*|желез\p{L}*|алмаз\p{L}*)/u.test(low)) {
        const m = low.match(/(?:развейс\p{L}*|прокачайс\p{L}*)\s+до\s+(дерев\p{L}*|камн\p{L}*|желез\p{L}*|алмаз\p{L}*)/u);
        const tWord = m?.[1] || 'желез';
        const tier = tWord.startsWith('алмаз') ? 'diamond' : (tWord.startsWith('желез') ? 'iron' : (tWord.startsWith('камн') ? 'stone' : 'wood'));
        return { type: 'command', cmd: `!progressToTier("${tier}", false, "${escapeCmdArg(sender)}")`, ack: `Запускаю авто-прогрессию до уровня: ${tier}.` };
    }
    if (/оден[ь]?\s+нас\s+двоих\s+в\s+(желез\p{L}*|алмаз\p{L}*)/u.test(low)) {
        const m = low.match(/оден[ь]?\s+нас\s+двоих\s+в\s+(желез\p{L}*|алмаз\p{L}*)/u);
        const tier = m?.[1]?.startsWith('алмаз') ? 'diamond' : 'iron';
        return { type: 'command', cmd: `!progressToTier("${tier}", true, "${escapeCmdArg(sender)}")`, ack: `Одеваю нас двоих в ${tier === 'diamond' ? 'алмазы' : 'железо'}!` };
    }
    if (/(?:заполн\p{L}*|засып\p{L}*|застро\p{L}*|задел\p{L}*|заравн\p{L}*)\s+(?:тут|здесь|вокруг|все|эти)?\s*(?:ям\p{L}*|дыр\p{L}*)/u.test(low)
        || /^(?:ну\s+)?(?:теперь\s+)?(?:заполн\p{L}*|засып\p{L}*|заравн\p{L}*)(?:\s+(?:тут|здесь|вокруг|все))?$/u.test(low)) {
        return { type: 'command', cmd: '!flattenArea(22, 22, true)', ack: 'Засыпаю ямы вокруг (радиус 11 бл.) без сноса построек.' };
    }
    if (/выровня\p{L}*\s+площадк\p{L}*(?:\s+(\d+)\s*(?:на|x|х|\*)\s*(\d+))?/u.test(low)) {
        const m = low.match(/выровня\p{L}*\s+площадк\p{L}*(?:\s+(\d+)\s*(?:на|x|х|\*)\s*(\d+))?/u);
        const w = m?.[1] ? Math.max(2, Math.min(24, Number(m[1]))) : 8;
        const l = m?.[2] ? Math.max(2, Math.min(24, Number(m[2]))) : w;
        return { type: 'command', cmd: `!flattenArea(${w}, ${l})`, ack: `Выравниваю площадку ${w}×${l} (постройки не трогаю).` };
    }
    if (/(?:построй|сделай|создай)\s+ферм\p{L}*\s+пшениц\p{L}*/u.test(low)) {
        return { type: 'command', cmd: '!buildWheatFarm9x9', ack: 'Строю ферму пшеницы 9×9 без вытаптывания грядок.' };
    }
    if (/(?:построй|сделай|создай)\s+портал\s+в\s+(?:ад|незер)/u.test(low)) {
        return { type: 'command', cmd: '!buildNetherPortal', ack: 'Строю и зажигаю портал в Незер.' };
    }
    if (/(?:посмотр\p{L}*|покаж\p{L}*|провер\p{L}*)\s+торг\p{L}*\s+жител\p{L}*/u.test(low)) {
        return { type: 'command', cmd: '!tradeVillager("inspect", "", 8)', ack: 'Проверяю торги ближайших жителей.' };
    }
    if (/наторгу\p{L}*\s+изумруд\p{L}*/u.test(low)) {
        return { type: 'command', cmd: '!tradeVillager("emeralds", "emerald", 12)', ack: 'Иду торговать с жителями за изумруды.' };
    }
    if (/куп\p{L}*\s+(.+?)\s+у\s+жител\p{L}*/u.test(low)) {
        const m = low.match(/куп\p{L}*\s+(.+?)\s+у\s+жител\p{L}*/u);
        const rawItem = m?.[1]?.trim() || '';
        const itemKey = resolveItemOrBlock(rawItem, 'equip') || rawItem;
        return { type: 'command', cmd: `!tradeVillager("buy", "${escapeCmdArg(itemKey)}", 8)`, ack: `Ищу жителя, чтобы купить ${ruLabel(itemKey)}.` };
    }
    if (/(?:поторгу\p{L}*|поменя\p{L}*|бартер\p{L}*)\s+с\s+пиглин\p{L}*/u.test(low)) {
        const mCnt = low.match(/на\s+(\d+)\s+золот\p{L}*/u) || low.match(/(\d+)\s+золот\p{L}*/u);
        const cnt = mCnt ? Math.max(1, Math.min(64, Number(mCnt[1]))) : 8;
        return { type: 'command', cmd: `!barterPiglins(${cnt})`, ack: `Иду на бартер с пиглинами (${cnt} золота).` };
    }

    // 1.10. Патч 9.3: Зельеварение, Шалкер-рюкзак, Дракон Края, Рейд, Фарм XP и Mending
    if (/(?:свар\p{L}*|приготов\p{L}*|сдела\p{L}*|продл\p{L}*)\s+(?:взрывн\p{L}*\s+)?зель\p{L}*/u.test(low)) {
        const isSplash = /взрывн\p{L}*/u.test(low);
        const isExtend = /продл\p{L}*/u.test(low);
        const isBoost = /усил\p{L}*/u.test(low);
        let pType = 'fire_resistance';
        if (/сил\p{L}*/u.test(low)) pType = 'strength';
        else if (/лечен\p{L}*|исцел\p{L}*|хил/u.test(low)) pType = 'healing';
        else if (/ночн\p{L}*\s+зрен\p{L}*/u.test(low)) pType = 'night_vision';
        else if (/скорост\p{L}*|стремит\p{L}*/u.test(low)) pType = 'swiftness';
        else if (/регенер\p{L}*/u.test(low)) pType = 'regeneration';
        else if (/огнест\p{L}*|огн\p{L}*/u.test(low)) pType = 'fire_resistance';
        const mod = isSplash ? 'gunpowder' : (isExtend ? 'redstone' : (isBoost ? 'glowstone_dust' : ''));
        return { type: 'command', cmd: `!brewPotion("${pType}", "${mod}")`, ack: 'Иду к зельеварке для варки зелья.' };
    }
    if (/(?:слож\p{L}*|убер\p{L}*|полож\p{L}*)\s+(?:вс[её]\s+)?в\s+шалкер\p{L}*/u.test(low)) {
        return { type: 'command', cmd: '!useShulker("deposit", "")', ack: 'Ставлю шалкер, складываю ресурсы и забираю его обратно.' };
    }
    if (/(?:достан\p{L}*|возьм\p{L}*|забер\p{L}*)\s+(.+?)\s+из\s+шалкер\p{L}*/u.test(low)) {
        const m = low.match(/(?:достан\p{L}*|возьм\p{L}*|забер\p{L}*)\s+(.+?)\s+из\s+шалкер\p{L}*/u);
        const rawItem = m?.[1]?.trim() || '';
        const itemKey = rawItem === 'все' || rawItem === 'всё' ? 'all' : (resolveItemOrBlock(rawItem, 'equip') || rawItem);
        return { type: 'command', cmd: `!useShulker("withdraw", "${escapeCmdArg(itemKey)}")`, ack: `Достаю ${ruLabel(itemKey)} из шалкера и забираю его обратно.` };
    }
    if (/^(?:постав\p{L}*|размест\p{L}*)\s+шалкер\p{L}*$/u.test(low)) {
        return { type: 'command', cmd: '!useShulker("place", "")', ack: 'Ставлю шалкеровый ящик на безопасную клетку.' };
    }
    if (/(?:помог\p{L}*\s+убит\p{L}*|убе\p{L}*|атаку\p{L}*|бей)\s+дракон\p{L}*/u.test(low)) {
        return { type: 'command', cmd: '!fightDragon', ack: 'Вступаю в бой с Драконом Края!' };
    }
    if (/(?:стройся|достройся|переберись|переправься|кинь\s+жемчуг|мостик)\s+(?:на|до|к)\s+(?:другой\s+|соседний\s+)?остров/u.test(low)) {
        return { type: 'command', cmd: `!bridgeEndIsland("${escapeCmdArg(sender)}")`, ack: 'Перебираюсь на другой остров (жемчуг / Бедварс-мостик на Shift)!' };
    }
    if (/(?:защища\p{L}*|обороня\p{L}*|отбе\p{L}*)\s+(?:деревн\p{L}*\s+)?(?:от\s+)?рейд\p{L}*/u.test(low)) {
        return { type: 'command', cmd: '!defendRaid', ack: 'Защищаю деревню от рейда!' };
    }
    if (/(?:пофарм\p{L}*|фарм\p{L}*)\s+(?:опыт|хп|xp)\s+(?:здесь|тут|на\s+месте|на\s+фармилк\p{L}*)/u.test(low)) {
        return { type: 'command', cmd: '!farmXP', ack: 'Фармлю опыт на месте (чистый Sweeping Edge без прыжков).' };
    }
    if (/(?:почин\p{L}*|отремонтир\p{L}*)\s*(.*?)\s*опытом/u.test(low)) {
        const m = low.match(/(?:почин\p{L}*|отремонтир\p{L}*)\s*(.*?)\s*опытом/u);
        const rawTarget = m?.[1]?.trim() || '';
        const targetKey = rawTarget ? (resolveItemOrBlock(rawTarget, 'equip') || '') : '';
        return { type: 'command', cmd: `!mendGear("${escapeCmdArg(targetKey)}")`, ack: 'Чиню предмет опытом с «Починкой».' };
    }
    if (/^(?:почин\p{L}*|отремонтир\p{L}*)\s+(?:мне|игроку)\s+(.+)$/u.test(low)) {
        return {
            type: 'opDialog',
            dialog: { kind: 'give_mode', item: 'experience_bottle', target: sender, count: 16 },
            prompt: 'Я могу чинить только своё снаряжение («почини свою кирку»), а тебе могу выдать 16 пузырьков опыта — напиши «выдай»!',
        };
    }
    if (/^(?:почин\p{L}*|отремонтир\p{L}*)\s+(?:(?:себе|сво[йюяёеи]\p{L}*)\s+)?(.+)$/u.test(low) && !/наковальн/u.test(low)) {
        const m = low.match(/^(?:почин\p{L}*|отремонтир\p{L}*)\s+(?:(?:себе|сво[йюяёеи]\p{L}*)\s+)?(.+)$/u);
        const rawTarget = (m?.[1] || '').replace(/^(?:себе|сво[йюяёеи]\p{L}*)\s+/u, '').trim();
        const targetKey = (!rawTarget || /^(?:вс[её]|снаряжен\p{L}*|вещи)$/u.test(rawTarget))
            ? 'all'
            : (resolveItemOrBlock(rawTarget, 'equip') || rawTarget);
        return {
            type: 'command',
            cmd: `!repairSelfGear("${escapeCmdArg(targetKey)}")`,
            ack: `Чиню ${targetKey === 'all' ? 'своё снаряжение' : ruLabel(targetKey)} (опытом / консолью).`,
        };
    }

    // 2. Стоп / тихо / рестарт / управление задачами / возврат за лутом
    if (/^(?:стоп|стопэ|стойф|тормози|стой нафиг|остановись|stop|abort)$/u.test(low)) {
        return { type: 'stopAll', cmd: '!stop', resumeFollow: false, ack: 'Останавливаю все задачи.' };
    }
    if (/^(?:хватит|хватит уже|достаточно|отмена|отмени|прекрати|не надо|cancel)$/u.test(low)) {
        return { type: 'stopAll', cmd: '!stop', resumeFollow: true, ack: 'Останавливаю текущую задачу.' };
    }
    if (/^(?:что\s+делаешь|чем\s+занят|задачи|список\s+задач|статус\s+задач|tasks)$/u.test(low)) {
        return { type: 'taskStatus' };
    }
    if (/^(?:дебаг|диагностика|статус\s+системы|debug)$/u.test(low)) {
        return { type: 'debugStatus' };
    }
    // Вопросы строго ДО глагольных стеммов: «у тебя есть топор?», «почему ты добываешь киркой?»
    {
        const mHas = INV_HAS_RE.exec(low);
        if (mHas) {
            const rawItem = mHas[1].replace(/\s+ли$/u, '').trim();
            const key = resolveItemOrBlock(rawItem, 'equip') || resolveItemOrBlock(rawItem);
            return { type: 'inventoryHasQuery', item: key, rawItem };
        }
        if (WHY_RE.test(low)) {
            return { type: 'whyQuery', text: low };
        }
    }
    if (/^(?:пауза|приостанови(?:\s+задачу)?|поставь\s+на\s+паузу|pause)$/u.test(low)) {
        return { type: 'pauseTask' };
    }
    if (/^(?:продолжай|возобнови(?:\s+задачу)?|продолжи|resume)$/u.test(low)) {
        return { type: 'resumeTask' };
    }
    if (/^(?:отмени\s+задачу\s*2|отмена\s+задачи\s*2|пропусти(?:\s+задачу)?|хватит\s+копать|брось\s+задачу)$/u.test(low)) {
        return { type: 'cancelFinite' };
    }
    if (/^(?:вернись\s+за\s+вещами|забери\s+лут|сбегай\s+за\s+вещами|вернись\s+на\s+место\s+смерти|подбери\s+мои\s+вещи|recover\s+loot)$/u.test(low)) {
        return { type: 'command', cmd: '!recoverLoot', ack: 'Бегу к месту гибели за вещами...' };
    }

    // 2.5. Серверные команды (OP / консоль): /tp, /give, тп меня к..., сделай день, включи креатив и т.д.
    const serverCmd = parseNaturalServerCommand(text, sender, bot);
    if (serverCmd) {
        return serverCmd;
    }

    // Копать безопасно (обход пропасти/воды к последней замеченной руде или в глубину)
    if (/^(?:копай\s+безопасно|копай\s+в\s+обход|доберись\s+туда|прокопайся\s+туда|иди\s+туда\s+аккуратно|безопасный\s+туннель)$/u.test(low)) {
        return { type: 'safeTunnelLast' };
    }
    if (/^(?:добудь|выкопай|копай|выкопай\s+е[её]|добудь\s+е[её])$/u.test(low)) {
        return { type: 'mineLastFound' };
    }
    if (/^(?:тихо|молчи|заткнись|не пиши|stfu|quiet|shut up)$/u.test(low)) {
        return { type: 'command', cmd: '!stfu' };
    }
    if (/^(?:рестарт|перезапуск|перезагрузись|restart)$/u.test(low)) {
        return { type: 'command', cmd: '!restart', ack: 'Перезапускаюсь...' };
    }

    // Отрицание / прекращение охраны или следования ("не защищай нас", "не охраняй", "хватит охранять", "отстань")
    if (/^(?:не\s+(?:защища\p{L}*|охраня\p{L}*|прикрыва\p{L}*|следу\p{L}*|ход\p{L}*|бега\p{L}*)(?:\s+(?:меня|нас|его|е[её]|всех|команду|игроков|за\s+мной|за\s+\w+))?|хватит\s+(?:охранять|защищать|прикрывать|следовать|ходить|бегать)(?:\s+(?:меня|нас|всех|за\s+мной))?|перестань\s+(?:охранять|защищать|прикрывать|следовать|ходить|бегать)(?:\s+(?:меня|нас|всех|за\s+мной))?|отстань(?:\s+от\s+меня)?|хватит\s+охраны|стоп\s+охрана|stop\s+(?:guarding|following))$/iu.test(low)) {
        return { type: 'stopAll', cmd: '!stop', ack: 'Хорошо, прекращаю охрану и следование.' };
    }
    if (/^(?:где\s+я\s+умер|где\s+я\s+погиб|координаты\s+смерти|моя\s+смерть|куда\s+я\s+умер)$/u.test(low)) {
        return { type: 'playerDeathCoords', sender };
    }
    if (/^(?:киллаура|килаура|аура|автобой|боевая\s+аура)(?:\s+(?:вкл|включи|on|1))?$/iu.test(low) ||
        /^(?:включи|вкл)\s+(?:киллауру|килауру|боевую\s+ауру|автобой)$/iu.test(low)) {
        return { type: 'toggleCombatAura', enabled: true };
    }
    if (/^(?:(?:киллаура|килаура|аура|автобой|боевая\s+аура)\s+(?:выкл|выключи|off|0)|(?:выключи|выкл|убери|отключи)\s+(?:киллауру|килауру|боевую\s+ауру|автобой))$/iu.test(low)) {
        return { type: 'toggleCombatAura', enabled: false };
    }

    // 3. Инвентарь / статус / прочность / разведка
    if (/(?:прочност\p{L}*|износ\p{L}*|ударов\s+осталось|цел(?:ый|ая|ое|ые)\s+(?:ли\s+)?(?:меч|кирк|топор|брон|щит|лук)|сломан\p{L}*\s+(?:ли\s+)?(?:меч|кирк|топор|брон|щит|лук))/u.test(low)) {
        let cat = null;
        if (/брон\p{L}*|шлем|нагруд|понож|ботин/u.test(low)) cat = 'armor';
        else if (/меч/u.test(low)) cat = 'sword';
        else if (/кирк/u.test(low)) cat = 'pickaxe';
        else if (/топор/u.test(low)) cat = 'axe';
        else if (/лопат/u.test(low)) cat = 'shovel';
        else if (/лук/u.test(low)) cat = 'bow';
        else if (/щит/u.test(low)) cat = 'shield';
        return { type: 'durabilityQuery', category: cat };
    }
    if (/^(?:(?:сколько|скок|как|какое)\s+(?:у\s+(?:тебя|тя)\s+)?(?:щас\s+|сейчас\s+)?(?:хп|сердец|жизн\p{L}*|здоров\p{L}*|ед[ыа]|сытост\p{L}*|голод\p{L}*)(?:\s+у\s+(?:тебя|тя))?(?:\s+(?:щас|сейчас))?|жизни|сердца|инвентарь|инвентор|что у тебя(?:\s+есть)?(?:\s+в\s+инвентар[еи]|\s+в\s+инвентор[еи]|\s+в\s+рюкзаке|\s+с\s+собой)?|ч[её]\s+(?:у\s+тебя\s+(?:есть\s+)?)?(?:в\s+инвентар[еи]|в\s+инвентор[еи]|в\s+рюкзаке|с\s+собой|есть)|что\s+(?:есть\s+)?в\s+(?:инвентар[еи]|инвентор[еи]|рюкзаке)|какие\s+вещи(?:\s+у\s+тебя)?|вещи|рюкзак|статус|хп|здоровье|где ты|inventory|stats|status)$/u.test(low)) {
        return { type: 'summary' };
    }
    if (/^(?:осмотрись|что рядом|разведка|что вокруг|кто рядом|look around|scan)$/u.test(low)) {
        return { type: 'lookAround' };
    }

    // 3.5. Вопрос о количестве уже добытого ресурса / прогрессе / инвентаре ("сколько уже добыл", "сколько осталось", "долго еще")
    if (/^(?:сколько\s+(?:уже\s+)?(?:осталось|ещ[её](?:\s+добыт\p{L}*)?)|долго\s+ещ[её])$/u.test(low)) {
        return { type: 'inventoryCountQuery', item: null, rawQuery: '' };
    }
    const invCountMatch1 = low.match(/^сколько\s+(?:уже\s+)?(?:добыл\p{L}*|нарубил\p{L}*|накопал\p{L}*|собрал\p{L}*|насобирал\p{L}*|у\s+тебя(?:\s+есть)?|есть)(?:\s+в\s+инвентар[еи]|\s+в\s+инвентор[еи])?(?:\s+(.+))?$/u);
    const invCountMatch2 = !invCountMatch1 && low.match(/^сколько\s+(.+?)\s+(?:уже\s+)?(?:добыл\p{L}*|нарубил\p{L}*|накопал\p{L}*|собрал\p{L}*|насобирал\p{L}*|у\s+тебя(?:\s+есть)?|есть|в\s+инвентар[еи]|в\s+инвентор[еи])$/u);
    const invCountBare = !invCountMatch1 && !invCountMatch2 && low.match(/^сколько\s+(?:у\s+тебя\s+|у\s+нас\s+)?(.+?)(?:\s+в\s+инвентар[еи]|\s+в\s+инвентор[еи]|\s+в\s+рюкзаке)?$/u);
    if (invCountMatch1 || invCountMatch2 || invCountBare) {
        const rawTarget = (invCountMatch1 ? invCountMatch1[1] : (invCountMatch2 ? invCountMatch2[1] : invCountBare[1])) || '';
        const cleanedTarget = rawTarget
            .replace(/^(?:уже|у\s+тебя|у\s+нас|в\s+инвентар[еи]|в\s+инвентор[еи]|в\s+рюкзаке|штук|шт)\s+/gu, '')
            .trim();
        if (!cleanedTarget && (invCountMatch1 || invCountMatch2)) {
            return { type: 'inventoryCountQuery', item: null, rawQuery: '' };
        }
        if (cleanedTarget) {
            const item = resolveItemOrBlock(cleanedTarget, 'give') || resolveItemOrBlock(cleanedTarget, 'mine');
            if (item) {
                return { type: 'inventoryCountQuery', item, rawQuery: cleanedTarget };
            }
        }
    }
    if (/^(?:список\s+точек|мои\s+точки|мои\s+места|запомненные\s+(?:места|точки)|где\s+(?:дом|база)|saved\s+places)$/u.test(low)) {
        return { type: 'savedPlaces' };
    }

    // 3.6. Быстрый запрос к памяти сундуков ("где лежит алмаз", "в каком сундуке железо", "память сундуков")
    if (/^(?:память\s+сундук\p{L}*|что\s+в\s+сундуках|какие\s+сундук\p{L}*)$/u.test(low)) {
        return { type: 'worldChestQuery', item: null };
    }
    const chestQueryMatch = low.match(/^(?:где\s+(?:лежит|лежат|находится|находятся|хранится|хранятся)\s+(.+?)|в\s+каком\s+сундук[еа]\s+(?:лежит|лежат|есть\s+)?(.+?))(?:\s+в\s+сундук\p{L}*)?$/u);
    if (chestQueryMatch) {
        const rawTarget = (chestQueryMatch[1] || chestQueryMatch[2] || '').trim();
        const item = resolveItemOrBlock(rawTarget, 'give') || resolveItemOrBlock(rawTarget, 'mine') || rawTarget;
        if (item) {
            return { type: 'worldChestQuery', item };
        }
    }

    // 4. Движение и фоновые (standing) задачи: следовать, охранять, ждать
    if (/^(?:иди\s+ко\s+мне|ко\s+мне|подойди(?:\s+ко\s+мне)?|подбеги(?:\s+ко\s+мне)?|вернись\s+ко\s+мне|беги\s+ко\s+мне|сюда|иди\s+сюда|come(?:\s+here)?|come to me)$/u.test(low)) {
        const safeSender = escapeCmdArg(sender);
        return { type: 'command', cmd: `!goToPlayer("${safeSender}", 2)`, ack: `Подхожу к ${safeSender}.` };
    }
    // Ловит "следуй за мной", "за мной", "иди за мной", а также опечатки "иди замногй", "замной", "беги за мной"
    if (/^(?:следуй|иди|беги|ходи|пошли)?\s*(?:за\s*мной|за\s*мно[йгк]й?|замной|follow\s*me)$/u.test(low) ||
        (words.length <= 3 && words.some(w => (w.startsWith('зам') && levenshtein(w, 'замной') <= 1) || (w === 'за' && words.some(x => levenshtein(x, 'мной') <= 1))))) {
        const safeSender = escapeCmdArg(sender);
        return {
            type: 'standing',
            cmd: `!followPlayer("${safeSender}", 3)`,
            standingLabel: `следовать за вами (${safeSender})`,
            ack: `Следую за ${safeSender}.`,
        };
    }
    let m = text.match(/^(?:следуй\s+за|иди\s+за|беги\s+за|follow)\s+([A-Za-zА-Яа-яЁё0-9_]{2,20})$/iu);
    if (m) {
        const resolved = resolveOnlinePlayerName(m[1], bot);
        if (resolved || !/[а-яё]/i.test(m[1])) {
            const safeTarget = escapeCmdArg(resolved || m[1]);
            return {
                type: 'standing',
                cmd: `!followPlayer("${safeTarget}", 3)`,
                standingLabel: `следовать за ${safeTarget}`,
                ack: `Следую за ${safeTarget}.`,
            };
        }
    }
    m = text.match(/^(?:иди\s+к|подойди\s+к|go\s+to\s+player)\s+([A-Za-zА-Яа-яЁё0-9_]{2,20})$/iu);
    if (m) {
        const resolved = resolveOnlinePlayerName(m[1], bot);
        if (resolved || !/[а-яё]/i.test(m[1])) {
            const safeTarget = escapeCmdArg(resolved || m[1]);
            return { type: 'command', cmd: `!goToPlayer("${safeTarget}", 2)`, ack: `Иду к ${safeTarget}.` };
        }
    }
    if (/^(?:стой|жди|на\s+месте|оставайся(?:\s+тут|\s+здесь)?|подожди|stay|wait|hold)$/u.test(low)) {
        return {
            type: 'standing',
            cmd: '!stay(-1)',
            standingLabel: 'ждать на месте',
            ack: 'Жду на месте.',
        };
    }
    m = low.match(/^(?:отойди|отодвинься|отступи|назад|шаг\s+назад|move\s*away)(?:\s+от\s+меня)?(?:\s+(?:на\s+)?(\d+)(?:\s+блок\p{L}*)?)?$/u);
    if (m) {
        if (m[1]) {
            const d = Math.max(1, Math.min(32, Number(m[1])));
            return { type: 'moveAwayFromPlayer', sender, distance: d };
        }
        return { type: 'askMoveAwayDist', sender };
    }
    m = low.match(/^(?:иди(?:\s+на)?|координаты|точка|goto|go\s+to)\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)$/u);
    if (m) {
        return { type: 'command', cmd: `!goToCoordinates(${m[1]}, ${m[2]}, ${m[3]}, 1)`, ack: `Иду на [${m[1]}, ${m[2]}, ${m[3]}].` };
    }

    // Самооборона и активный бой рядом ("защищайся", "отбивайся", "фарми опыт")
    if (/^(?:защищайся|отбивайся|дерись|самооборона|в\s+бой|defend(?:\s+yourself)?)$/u.test(low)) {
        return { type: 'command', cmd: '!fightMobSmart("hostile", 5, 16)', ack: 'Отбиваюсь от врагов рядом!' };
    }
    if (/^(?:фарми|пофарми|фарм)(?:\s+(?:опыт|мобов|врагов|экспу))?(?:\s+(?:в\s+радиусе\s+)?(\d+))?$/u.test(low)) {
        const fm = low.match(/(\d+)/u);
        const r = fm ? Math.max(6, Math.min(64, Number(fm[1]))) : 24;
        return { type: 'command', cmd: `!farmMobs(${r}, 12)`, ack: `Фармлю мобов и опыт в радиусе ${r} бл.` };
    }

    // Охрана (фоновая задача!)
    if (/^(?:охраняй|защищай|охрана|прикрой)\s+(?:всех|нас|команду|игроков|всех\s+рядом)$/u.test(low)) {
        return {
            type: 'standing',
            cmd: '!guardPlayer("__all__", 3, 14)',
            standingLabel: 'охранять всю команду',
            ack: 'Охраняю всех игроков рядом.',
        };
    }
    m = text.match(/^(?:охраняй|защищай|охрана|прикрой|прикрывай|телохранитель|будь\s+телохранителем|guard|protect)(?:\s+(?:меня|([A-Za-zА-Яа-яЁё0-9_]{2,20})))?(?:\s+от\s+\p{L}+)?$/iu);
    if (m) {
        let targetPlayer = sender;
        if (m[1]) {
            const argLow = normalizeRu(m[1]);
            const resolved = resolveOnlinePlayerName(m[1], bot);
            if (!resolved && (levenshtein(argLow, 'меня') <= 2 || levenshtein(argLow, 'нас') <= 2 || levenshtein(argLow, 'мну') <= 1)) {
                targetPlayer = sender;
            } else if (!resolved && /[а-яё]/i.test(m[1])) {
                targetPlayer = null;
            } else {
                targetPlayer = resolved || m[1];
            }
        }
        if (targetPlayer) {
            const safeTargetPlayer = escapeCmdArg(targetPlayer);
            return {
                type: 'standing',
                cmd: `!guardPlayer("${safeTargetPlayer}", 3, 12)`,
                standingLabel: targetPlayer === sender ? `охранять вас (${safeTargetPlayer})` : `охранять ${safeTargetPlayer}`,
                ack: `Охраняю ${safeTargetPlayer}.`,
            };
        }
    }
    if (/^(?:мирный|не\s+бей|хватит\s+драться|peaceful)$/u.test(low)) {
        return { type: 'command', cmd: '!setMode("hunting", false)', ack: 'Мирный режим включён.' };
    }

    // 5. Ямы, комнаты в стене, постройка укрытия ("сделай дырку 5 на 5", "в стене сделай типо хата", "построй дом")
    if (/(?:дырк|яму|ямк|котлован)/u.test(low)) {
        const dims = [...low.matchAll(/(\d+)/gu)].map(x => Number(x[1]));
        const w = Math.max(2, Math.min(9, dims[0] || 5));
        const l = Math.max(2, Math.min(9, dims[1] || w));
        const h = Math.max(2, Math.min(5, dims[2] || 3));
        return {
            type: 'command',
            cmd: `!excavateSpace(${w}, ${l}, ${h}, "pit")`,
            ack: `Копаю яму ${w}x${l} глубиной ${h}.`,
        };
    }
    if ((/в\s+стен|в\s+гор|в\s+скал|землянк|пещерк|бункер|туннел|проход/u.test(low) && /(?:хат|дом|комнат|баз|укрыт|бункер|туннел|проход|выкоп|сдела|выро)/u.test(low)) ||
        /(?:выкопай|вырой|пророй|прокопай)\s+(?:хату|дом|комнату|землянку|бункер|туннель|проход)/u.test(low)) {
        const dims = [...low.matchAll(/(\d+)/gu)].map(x => Number(x[1]));
        const w = Math.max(2, Math.min(9, dims[0] || 5));
        const l = Math.max(2, Math.min(9, dims[1] || 5));
        const h = Math.max(2, Math.min(5, dims[2] || 3));
        return {
            type: 'command',
            cmd: `!excavateSpace(${w}, ${l}, ${h}, "room")`,
            ack: `Выкапываю комнату в стене (${w}x${l}x${h}).`,
        };
    }
    if (/(?:построй|возведи|сделай)\s+(?:мост|переправ\p{L}*)/u.test(low)) {
        const len = extractExplicitCount(low) || 12;
        return {
            type: 'command',
            cmd: `!buildBridge(${Math.max(1, Math.min(32, len))})`,
            ack: `Строю мост длиной ${Math.max(1, Math.min(32, len))} бл.`,
        };
    }
    if (/(?:построй|строй|возведи|сделай)\s+(?:дом|домик|хату|коробку|укрытие|будку)(?:\s+.*)?$/u.test(low)) {
        const dim = Math.max(4, Math.min(7, extractExplicitCount(low) || 5));
        const autoGather = /(?:любой\s+ценой|накопай|сам\s+добудь)/u.test(low);
        if (autoGather) {
            return {
                type: 'command',
                cmd: `!buildShelter(${dim}, true, "")`,
                ack: 'Добываю блоки и строю укрытие!',
            };
        }
        const matMatch = low.match(/(?:из|с)\s+([а-яёa-z0-9_\s]+)$/u);
        if (matMatch) {
            const rawMat = matMatch[1].replace(/\b(?:блоков|блока|блок)\b/gu, '').trim();
            const mat = resolveItemOrBlock(rawMat, 'mine') || resolveItemOrBlock(rawMat, 'craft');
            if (mat) {
                return evaluateShelterMaterialAction(bot || null, dim, mat);
            }
        }
        return {
            type: 'opDialog',
            dialog: { kind: 'shelter_material', size: dim },
            prompt: 'Из каких блоков построить дом (нужно около 72 шт. на пол, стены и крышу)? Напиши, например: из досок, из булыжника или из земли.',
        };
    }
    if (/^(?:убери|сломай|снеси|сними)(?:\s+все)?\s+факел\p{L}*(?:\s+(?:тут|здесь|рядом|вокруг))?$/iu.test(low)) {
        return {
            type: 'command',
            cmd: '!clearBlocksNearby("torch,wall_torch", 16)',
            ack: 'Убираю факелы вокруг.',
        };
    }

    // 6. Копать вниз / глубокая шахта / выбраться на поверхность
    m = low.match(/^(?:спустись|лестница|копай|спуск)(?:\s+вниз)?\s+(?:до|на\s+высоту|на\s+уровень)\s+(-?\d{1,3})$/u);
    if (m) {
        const ty = Math.max(-59, Math.min(250, Number(m[1])));
        return { type: 'command', cmd: `!mineToY(${ty})`, ack: `Спускаюсь по безопасной шахте до высоты Y=${ty}.` };
    }
    m = text.match(/^(?:спустись(?:\s+в\s+шахту)?\s+за|шахта\s+за|копай\s+шахту\s+за)\s+(.+)$/iu);
    if (m) {
        const ore = resolveItemOrBlock(m[1], 'mine') || 'diamond_ore';
        return { type: 'command', cmd: `!mineDeepOre("${ore}", 80)`, ack: `Начинаю безопасный спуск в шахту за ${ruLabel(ore)}.` };
    }
    if (/(?:копай|рой|бури)\s+(?:вниз|под\s+собой|шахту)/u.test(low) || /^dig\s+down/u.test(low)) {
        const d = extractExplicitCount(low) || 10;
        return { type: 'command', cmd: `!digDown(${d})`, ack: `Копаю вниз на ${d} бл.` };
    }
    if (/^(?:на\s+поверхность|вылезай|наверх|выбирайся|surface|go\s+to\s+surface)$/u.test(low)) {
        return { type: 'command', cmd: '!goToSurface', ack: 'Выбираюсь на поверхность.' };
    }

    // 7. Сундуки ("разгрузись", "забери всё из сундука", "положи в сундук ...", "возьми из сундука ...") — проверяем ДО обычного "возьми"!
    if (/^(?:разгрузись|разгрузи\s+инвентарь|сложи\s+вс[её]\s+в\s+сундук|убери\s+вс[её]\s+в\s+сундук|выгрузи(?:\s+вс[её])?\s+в\s+сундук|убери\s+лишнее\s+в\s+сундук)$/u.test(low)) {
        return { type: 'command', cmd: '!depositAll', ack: 'Иду к сундуку складывать лишние ресурсы.' };
    }
    if (/^(?:забери\s+вс[её]\s+из\s+сундук\p{L}*|достань\s+вс[её]\s+из\s+сундук\p{L}*|очисти\s+сундук|вынеси\s+сундук)$/u.test(low)) {
        return { type: 'command', cmd: '!takeAllFromChest', ack: 'Забираю всё из ближайшего сундука.' };
    }
    if (/^(?:посмотри\s+сундук|что\s+в\s+сундуке|проверь\s+сундук|view\s+chest)$/u.test(low)) {
        return { type: 'command', cmd: '!viewChest', ack: 'Смотрю содержимое сундука.' };
    }
    if (/из\s+сундук/u.test(low)) {
        const count = Math.max(1, Math.min(256, extractExplicitCount(low) || 64));
        const cleanedChest = low.replace(/из\s+сундука?/gu, '');
        const item = resolveItemOrBlock(cleanedChest, 'chest');
        if (!item) return { type: 'suggest', text: suggestClosestCommands(rawText, 'не понял, какой предмет взять из сундука') };
        return { type: 'command', cmd: `!takeCategoryFromChest("${item}", ${count})`, ack: `Беру ${ruLabel(item)} из сундука.` };
    }
    if (/в\s+сундук/u.test(low) && /(?:полож|слож|убер|спряч|закин)/u.test(low) && !hasAnyVerb(words, MINE_STEMS, 1)) {
        const count = extractExplicitCount(low) || 64;
        const cleanedChest = low.replace(/в\s+сундук/gu, '').replace(/(?:положи|сложи|убери|спрячь|закинь)/gu, '');
        const rawItem = resolveItemOrBlock(cleanedChest, 'chest');
        if (!rawItem) return { type: 'suggest', text: suggestClosestCommands(rawText, 'не понял, какой предмет положить в сундук') };
        const concreteChestItem = (bot ? findMatchingInventoryItems(bot, rawItem)?.[0]?.name : null) ||
            ({ iron: 'iron_ingot', gold: 'gold_ingot', copper: 'copper_ingot', log: 'oak_log', wood: 'oak_log', planks: 'oak_planks', food: 'cooked_beef', sword: 'diamond_sword', pickaxe: 'diamond_pickaxe' }[rawItem] || rawItem);
        return { type: 'command', cmd: `!putInChest("${escapeCmdArg(concreteChestItem)}", ${count})`, ack: `Кладу ${ruLabel(concreteChestItem)} в сундук.` };
    }

    // 7.5. Полезные бытовые/боевые команды (свет, ферма, лава, рыбалка, комплект брони/инструментов, лечение)
    if (/^(?:сними\s+брон\p{L}*|разденься|убери\s+брон\p{L}*|unequip\s+armor)$/u.test(low)) {
        return { type: 'command', cmd: '!unequipArmor', ack: 'Снимаю броню в инвентарь.' };
    }
    if (/(?:улучш\p{L}*|обнов\p{L}*)\s+(?:мне\s+|себе\s+|мою\s+)?(?:брон\p{L}*|экипировк\p{L}*|инструмент\p{L}*)/u.test(low) ||
        /(?:скрафт\p{L}*|сдела\p{L}*|созда\p{L}*)\s+(?:полн\p{L}*\s+)?(?:сет|комплект|набор)\s+(?:брон\p{L}*|инструмент\p{L}*)/u.test(low) ||
        /^(?:скрафт\p{L}*|сдела\p{L}*)\s+(?:себе\s+|мне\s+)?(?:алмазн\p{L}*|железн\p{L}*|незерит\p{L}*|кожан\p{L}*|золот\p{L}*|медн\p{L}*)?\s*(?:брон\p{L}*|инструмент\p{L}*)$/u.test(low)) {
        const isTools = /инструмент/u.test(low);
        const mat = /незерит/u.test(low) ? 'netherite'
            : (/алмаз/u.test(low) ? 'diamond'
                : (/желез/u.test(low) ? 'iron'
                    : (/медн/u.test(low) ? 'copper'
                        : (/золот/u.test(low) ? 'golden'
                            : (/кожан/u.test(low) ? 'leather'
                                : (/камен/u.test(low) ? 'stone' : ''))))));
        const kind = isTools ? 'tools' : 'armor';
        return {
            type: 'command',
            cmd: `!craftGearSet("${kind}", "${mat}")`,
            ack: kind === 'tools' ? 'Делаю набор инструментов.' : 'Улучшаю и надеваю броню.',
        };
    }
    if (/^(?:освети(?:\s+вс[её]|\s+пещеру|\s+территорию|\s+вокруг)?|расставь\s+факел\p{L}*|поставь\s+факел\p{L}*(?:\s+вокруг)?)(?:\s+(\d+))?$/u.test(low)) {
        const r = extractExplicitCount(low) || 16;
        return { type: 'command', cmd: `!lightUpArea(${Math.max(4, Math.min(32, r))})`, ack: 'Расставляю факелы вокруг.' };
    }
    if (/^(?:собери\s+урожай|убери\s+урожай|ферма|пересади\s+урожай|собери\s+пшеницу|harvest)(?:\s+(\d+))?$/u.test(low)) {
        const r = extractExplicitCount(low) || 16;
        return { type: 'command', cmd: `!harvestAndReplant(${Math.max(4, Math.min(32, r))})`, ack: 'Собираю и пересаживаю урожай.' };
    }
    if (/^(?:покорми|размножь|накорми)\s+(?:животных|скот|коров|овец|свиней|куриц|всех)(?:\s+(\d+))?$/u.test(low)) {
        const animal = /коров/u.test(low) ? 'cow' : (/овец|овц/u.test(low) ? 'sheep' : (/свин/u.test(low) ? 'pig' : (/куриц/u.test(low) ? 'chicken' : 'all')));
        return { type: 'command', cmd: `!breedAnimals("${animal}", 20)`, ack: 'Иду кормить и размножать животных.' };
    }
    if (/^(?:принеси|добудь|достань|насобирай)\s+(?:еды|еду|поесть|мяса|мясо)(?:\s+(\d+))?$/u.test(low) || /^(?:накорми\s+меня|дай\s+поесть)$/u.test(low)) {
        const c = extractExplicitCount(low) || 6;
        return { type: 'command', cmd: `!gatherFoodAndDeliver("${escapeCmdArg(sender)}", ${Math.max(1, Math.min(32, c))})`, ack: `Добываю и несу еду (${Math.max(1, Math.min(32, c))} шт.).` };
    }
    if (/^(?:закрой|застрой|заделай|убери|залей)\s+(?:лаву|воду|дыру\s+с\s+лавой|источник\p{L}*)$/u.test(low)) {
        return { type: 'command', cmd: '!sealHazards(8)', ack: 'Заделываю источники лавы и воды рядом.' };
    }
    if (/^(?:порыбачь|рыбачь|рыбалка|налови\s+рыбы|лови\s+рыбу|fish)(?:\s+(\d+))?$/u.test(low)) {
        const c = extractExplicitCount(low) || 5;
        return { type: 'command', cmd: `!fishSmart(${Math.max(1, Math.min(32, c))})`, ack: `Иду рыбачить (${Math.max(1, Math.min(32, c))} шт.).` };
    }
    if (/^(?:вылечись|похилься|хилься|подлечись|выпей\s+зелье|heal)$/u.test(low)) {
        return { type: 'command', cmd: '!healSelf', ack: 'Лечусь...' };
    }

    // 8. Экипировка в СВОБОДНОМ порядке слов и с опечатками!
    // Примеры: "возьми меч в руки", "вощьми меч в рукки", "меч в руки возьми", "тотем возьми в левую руку", "надень броню"
    const hasEquipVerb = hasAnyVerb(words, EQUIP_STEMS, 1);
    const mentionsHandSlot = /(?:в\s+лев\p{L}*(?:\s+рук\p{L}*)?|во\s+втор\p{L}*(?:\s+рук\p{L}*)?|в\s+прав\p{L}*(?:\s+рук\p{L}*)?|в\s+рук[иуе]|оффхенд|offhand)/u.test(low);
    const nonToolWords = words.filter(w => !/^(?:лопат|мотыг|кирк|топор|меч)/u.test(w));
    if ((hasEquipVerb || mentionsHandSlot) && !hasAnyVerb(nonToolWords, DELIVER_STEMS, 1) && !hasAnyVerb(nonToolWords, MINE_STEMS, 1)) {
        const isOffhand = /(?:лев\p{L}*(?:\s+рук\p{L}*)?|втор\p{L}*(?:\s+рук\p{L}*)?|оффхенд|offhand|off-hand)/u.test(low);
        const strippedRaw = stripVerbTokens(words, EQUIP_STEMS).join(' ');
        const stripped = strippedRaw
            .replace(/(?<![\p{L}\p{N}_])(?:в\s+(?:лев\p{L}*|прав\p{L}*|втор\p{L}*)\s+рук\p{L}*|в\s+рук[иуе]|в\s+оффхенд|оффхенд|offhand|off-hand)(?![\p{L}\p{N}_])/giu, ' ')
            .replace(/\s+/g, ' ')
            .trim();
        const item = resolveItemOrBlock(stripped, 'equip');
        const hand = isOffhand ? 'off-hand' : 'hand';
        if (!item) {
            return { type: 'askEquipFromInventory', hand, sender };
        }
        return {
            type: 'command',
            cmd: `!equipSmart("${item}", "${hand}")`,
            ack: null, // equipSmart сам пишет точный русский результат ("Взял в левую руку: тотем бессмертия.")
        };
    }

    // 8.9. Очистка инвентаря от мусора (любой порядок слов: «убери мусор весь», «мусор выкинь», «мусор выкинт», «хлам выброси»)
    if (/^(?:убер[иь]|выброс[иь]?|выкин[иьт]?|скин[иь]?|очист[иь]?|почист[иь]?)\s+(?:(?:весь|вс[её])\s+)?(?:мусор|хлам)(?:\s+(?:весь|вс[её]|из\s+инвентаря))?$|^(?:(?:весь|вс[её])\s+)?(?:мусор|хлам)\s+(?:убер[иь]|выброс[иь]?|выкин[иьт]?|скин[иь]?|очист[иь]?|почист[иь]?)(?:\s+(?:весь|вс[её]))?$|^очист[иь]?\s+инвентарь(?:\s+от\s+(?:мусора|хлама))?$/u.test(low)) {
        return {
            type: 'command',
            cmd: '!dropTrash',
            ack: 'Убираю мусор из инвентаря (мечи, инструменты и ценности не трогаю).',
        };
    }

    // 9. Подбор дропа с земли ("подбери лут", "подбери топор", "подберит топор", "подбери любой предмет", "подними меч")
    if (/^(?:(?:подбер[иь]\p{L}*|подним[иь]\p{L}*|собер[иь](?:\s+с\s+земли)?|pickup)(?:\s+(?:лут|дроп|предметы?|вещи|вс[её]|любой\s+предмет|все\s+предметы|что\s+(?:рядом|валяется|лежит)|рядом|с\s+земли))*|loot)$/u.test(low)) {
        return { type: 'command', cmd: '!pickupItems("", 18)', ack: 'Собираю выпавшие предметы рядом.' };
    }
    if (/^(?:подбер[иь]\p{L}*|подним[иь]\p{L}*|собер[иь](?:\s+с\s+земли)?|pickup)\s+(.+)$/iu.test(text)) {
        const rest = text
            .replace(/^(?:подбер[иь]\p{L}*|подним[иь]\p{L}*|собер[иь](?:\s+с\s+земли)?|pickup)\s+/iu, '')
            .replace(/(?<![\p{L}\p{N}_])(?:который|которая|которое|которые|рядом|с\s+земли|валяется|валяются|лежит|лежат|тут|здесь|вон|тот|ту|то|этот|эту|это|около\s+\S+|пожалуйста|пж)(?![\p{L}\p{N}_])/giu, ' ')
            .replace(/\s+/g, ' ')
            .trim();
        const isAny = !rest || /^(?:любой|любую|любое|все|всё|предмет|предметы|вещь|вещи|лут|дроп)$/iu.test(rest);
        const item = isAny ? '' : (resolveItemOrBlock(rest, 'give') || resolveItemOrBlock(rest) || '');
        return {
            type: 'command',
            cmd: `!pickupItems("${item}", 18)`,
            ack: `Подбираю ${item ? ruLabel(item) : 'предметы рядом'}.`,
        };
    }

    // 10. Добыча и доставка (в ЛЮБОМ порядке слов!):
    // - "наруби дерева и принеси мне скинь" -> спрашивает сколько!
    // - "добудь мне железоь и принеси скинь" -> спрашивает сколько!
    // - "добудь дерево и мне скинь 10 штук" -> сразу добывает 10 и скидывает!
    // - "добудь мне 10 дерева и скинь мне" -> сразу добывает 10 и скидывает!
    // - "принеси 8 железа" -> сразу добывает 8 и скидывает!
    const isExplicitPlaceCmd = wordMatchesStems(words[0], PLACE_STEMS, 0) ||
        /^(?:постав[ьи]|став[ьи]|установ[ьи]|размест[ьи]|place)\b/iu.test(low);
    const hasMine = hasAnyVerb(words, MINE_STEMS, 1) || /^(?:mine|chop|gather|baritone|xray)\b/i.test(low);
    const hasSearch = hasAnyVerb(words, SEARCH_STEMS, 1) || /^(?:find|search)\b/i.test(low);
    const hasDeliver = !isExplicitPlaceCmd && (hasAnyVerb(words, DELIVER_STEMS, 1) || /\b(?:bring|give|drop)\b/i.test(low));
    const startsWithBring = !isExplicitPlaceCmd && (wordMatchesStems(words[0], ['принес', 'достав'], 1) || /^(?:bring)\b/i.test(low));
    const explicitCountInMine = extractExplicitCount(low);
    const searchWordsOnly = stripVerbTokens(words, SEARCH_STEMS);
    const maybeSearchMob = hasSearch && !hasMine && !startsWithBring && !hasDeliver
        ? resolveMob(searchWordsOnly.join(' '))
        : null;
    const isRadiusSearch = hasSearch && !hasMine && !startsWithBring && !hasDeliver &&
        /(?:в\s+радиусе|радиус)/u.test(low);
    const treatAsMineOrDeliver = hasMine || startsWithBring ||
        (hasSearch && !isRadiusSearch && !(maybeSearchMob && maybeSearchMob !== 'hostile') && (explicitCountInMine != null || hasDeliver));

    if (treatAsMineOrDeliver) {
        const wantStore = /сундук/u.test(low) && !hasDeliver;
        const wantDeliver = hasDeliver || startsWithBring;
        const explicitCount = explicitCountInMine;
        const strippedWords = stripVerbTokens(words, MINE_STEMS, SEARCH_STEMS, DELIVER_STEMS)
            .filter(w => !['сундук', 'сундука', 'луком', 'лука', 'арбалетом', 'мечом', 'топором', 'киркой', 'из'].includes(w));
        const aroundMatch = /(?:вокруг\s+(?:меня|нас|себя)|рядом\s+со\s+мной|поблизости|в\s+радиусе(?:\s+\d+)?)/u.test(low);
        const block = resolveItemOrBlock(strippedWords.join(' '), 'mine');
        if (aroundMatch && (block === 'log' || block?.endsWith?.('_log') || /дерев|бревн|лес|дуб|бер[её]з|ель|сосн/u.test(low)) && !wantDeliver && !wantStore) {
            const radM = low.match(/(?:в\s+радиусе|радиус)\s*(\d+)/u);
            const rad = radM ? Math.max(6, Math.min(32, Number(radM[1]))) : 16;
            const cnt = Math.max(1, Math.min(128, explicitCount ?? 16));
            return {
                type: 'command',
                cmd: `!chopTreesAround("${escapeCmdArg(sender)}", ${rad}, ${cnt})`,
                ack: `Рублю деревья вокруг тебя (радиус ${rad} бл., до ${cnt} брёвен).`,
            };
        }
        if (!block) {
            return { type: 'suggest', text: suggestClosestCommands(rawText, 'не понял, какой ресурс нужно добыть') };
        }
        if (explicitCount == null) {
            return {
                type: 'askCount',
                actionType: wantStore ? 'collectAndStore' : (wantDeliver ? 'collectAndDeliver' : 'collectSmart'),
                block,
                sender,
            };
        }
        if (wantStore) {
            return {
                type: 'collectAndStore',
                block,
                count: explicitCount,
                sender,
                ack: `Добываю и складываю в сундук ${ruLabel(block)} (${explicitCount} шт.).`,
            };
        }
        if (wantDeliver) {
            return {
                type: 'collectAndDeliver',
                block,
                count: explicitCount,
                sender,
                ack: `Добываю и несу ${ruLabel(block)} (${explicitCount} шт.).`,
            };
        }
        return {
            type: 'collectSmart',
            block,
            count: explicitCount,
            ack: `Добываю ${ruLabel(block)} (${explicitCount} шт.).`,
        };
    }

    // 10.5. Просьба "дай <предмет>" -> предлагаем выбор: выдать через консоль (/give) или добыть и принести!
    const askGiveMatch = text.match(/^дай(?:\s+мне)?\s+(.+)$/iu);
    if (askGiveMatch && !/(?:^|\s)(?:все|все\s+вещи|весь\s+инвентарь|весь\s+лут|all)(?:\s|$)/u.test(low)) {
        const restRaw = askGiveMatch[1].trim();
        const firstWord = restRaw.split(/\s+/)[0];
        const isKnownNick = Boolean(firstWord && bot?.players?.[firstWord]);
        if (!isKnownNick) {
            const explicitCount = extractExplicitCount(normalizeRu(restRaw));
            const cleanedItem = normalizeRu(restRaw).replace(/\b\d{1,3}\b/g, '').replace(/(?<=^|\s)(?:шт|штук[аи]?|стак\p{L}*)(?=$|\s)/giu, '').trim();
            const item = resolveItemOrBlock(cleanedItem, 'give');
            if (item === 'armor_trim_smithing_template') {
                return {
                    type: 'reply',
                    text: 'Уточни, какую именно отделку выдать: незеритовое улучшение, тишина, рыло, ребро, око, шпиль, страж, дюна, поток и др.',
                };
            }
            if (item) {
                const countNote = explicitCount ? ` (${explicitCount} шт.)` : '';
                return {
                    type: 'opDialog',
                    dialog: { kind: 'give_mode', item, count: explicitCount, target: sender },
                    prompt: `Вам выдать ${ruLabel(item)}${countNote} через консоль (/give) или добыть и принести? Напиши «консоль» или «добыть» (или «из рюкзака»).`,
                };
            }
        }
    }

    // 11. Передача / выбрасывание предметов из инвентаря (без копки):
    // "скинь дерево мне", "скинь FriendLAN 5 железа", "скидывай мне дерево 10 штук", "скинь свой меч мне", "отдай всё"
    if (hasDeliver) {
        let targetPlayer = sender;
        let workingLow = low;
        const reservedEn = new Set(['all', 'sword', 'pickaxe', 'axe', 'shovel', 'hoe', 'armor', 'shield', 'totem', 'food', 'wood', 'log', 'iron', 'gold', 'diamond', 'coal', 'stone', 'torch', 'totem_of_undying', 'blaze_rod', 'rotten_flesh', 'enchanted_golden_apple', 'splash_potion']);
        const nickMatch = text.match(/^(?:скин\p{L}*|скидыва\p{L}*|отдай\p{L}*|переда\p{L}*|кин\p{L}*|выброс\p{L}*|выкин\p{L}*|дай)\s+([A-Za-z0-9_]{2,16})\s+(.+)$/iu);
        if (nickMatch) {
            const candidate = nickMatch[1];
            const isOnline = Boolean(bot?.players?.[candidate]);
            if (isOnline || (!candidate.includes('_') && !reservedEn.has(candidate.toLowerCase()))) {
                targetPlayer = candidate;
                workingLow = normalizeRu(nickMatch[2]);
            }
        } else if (bot?.players) {
            const tokens = text.trim().split(/\s+/);
            const botName = bot.username || 'HorizonBot';
            const foundIdx = tokens.findIndex(t => t && t !== botName && bot.players[t]);
            if (foundIdx > 0) {
                targetPlayer = tokens[foundIdx];
                tokens.splice(foundIdx, 1);
                workingLow = normalizeRu(tokens.join(' '));
            }
        }

        if (/(?:^|\s)(?:все|все\s+вещи|весь\s+инвентарь|весь\s+лут|all)(?:\s|$)/u.test(workingLow)) {
            return { type: 'command', cmd: `!giveSafe("${escapeCmdArg(targetPlayer)}", "__all__", -1)`, ack: null };
        }
        const explicitCount = extractExplicitCount(workingLow);
        const workingWords = workingLow.split(' ').filter(Boolean);
        const strippedWords = stripVerbTokens(workingWords, DELIVER_STEMS);
        const item = resolveItemOrBlock(strippedWords.join(' '), 'give');
        if (!item) {
            return { type: 'suggest', text: suggestClosestCommands(rawText, 'не понял, какой предмет нужно скинуть') };
        }
        const num = explicitCount != null ? explicitCount : -1;
        return {
            type: 'command',
            cmd: `!giveSafe("${escapeCmdArg(targetPlayer)}", "${escapeCmdArg(item)}", ${num})`,
            ack: null, // giveToPlayerSafe сам пишет точный русский отчёт
        };
    }

    // 12. Бой с мобами (в т.ч. аккуратное убийство крипера, принудительный лук и "убей всех куриц/свиней" с уточнением радиуса!)
    if (hasAnyVerb(words, ATTACK_STEMS, 1) || /^(?:kill|attack|fight|расстреля\p{L}*|стреля\p{L}*)\b/iu.test(low)) {
        const forceBow = /(?:^|\s)(?:луком|из\s+лука|с\s+лука|арбалетом|из\s+арбалета|с\s+арбалета)(?=\s|$)|^(?:расстреля|стреля)/u.test(low);
        const isAllTargets = /(?:^|\s)(?:всех|все|всю|всего)(?=\s|$)/u.test(low);
        const radiusInfo = extractExplicitRadius(low);
        const explicitCount = isAllTargets && radiusInfo && !radiusInfo.nearWord ? null : extractExplicitCount(low);
        const strippedWords = stripVerbTokens(words, ATTACK_STEMS)
            .filter(w => !['луком', 'лука', 'арбалетом', 'арбалета', 'мечом', 'топором', 'из', 'с'].includes(w));
        const mob = resolveMob(strippedWords.join(' ')) || 'hostile';

        if (isAllTargets) {
            if (!radiusInfo) {
                return {
                    type: 'askRadius',
                    actionType: 'killAll',
                    target: mob,
                    sender,
                };
            }
            const r = Math.max(4, Math.min(256, radiusInfo.radius));
            const count = Math.max(1, Math.min(64, explicitCount ?? (radiusInfo.nearWord ? 5 : 32)));
            return {
                type: 'command',
                cmd: forceBow ? `!fightMobSmart("${mob}", ${count}, ${r}, true)` : `!fightMobSmart("${mob}", ${count}, ${r})`,
                ack: forceBow ? `Расстреливаю всех (${ruLabel(mob)}) из лука в радиусе ${r} бл.` : `Убиваю всех (${ruLabel(mob)}) в радиусе ${r} бл.`,
            };
        }

        const isPluralMob = /(?:пиглинов|свиней|куриц|коров|овец|скелетов|пауков|криперов|слизней|эндерменов|гастов|ифритов|разбойников|мобов|врагов)/u.test(low);
        const count = Math.max(1, Math.min(64, explicitCount ?? (isPluralMob ? 5 : 1)));
        const r = isPluralMob ? 64 : 32;
        const ack = forceBow
            ? `Атакую ${ruLabel(mob)} из лука.`
            : (mob === 'hostile' ? 'Ищу врагов рядом...' : `Атакую ${ruLabel(mob)}.`);
        return {
            type: 'command',
            cmd: forceBow ? `!fightMobSmart("${mob}", ${count}, ${r}, true)` : `!fightMobSmart("${mob}", ${count}, ${r})`,
            ack,
        };
    }

    // 12.5. Повторный поиск другого/следующего ближайшего моба или объекта ("ищи другого", "найди другого пиглина")
    if (/^(?:(?:ищи|найди|найлди|поищи|найд\p{L}*)\s+)?(?:друг(?:ой|ого|ую|ое)(?:\s+ближайш\p{L}*)?|следующ(?:ий|его|ую|ее)(?:\s+ближайш\p{L}*)?|ещ[её]\s+одного)(?:\s+(.+))?$/iu.test(low)) {
        const rest = low
            .replace(/^(?:(?:ищи|найди|найлди|поищи|найд\p{L}*)\s+)?(?:друг\p{L}*|следующ\p{L}*|ещ[её]\s+одного)(?:\s+ближайш\p{L}*)?\s*/iu, '')
            .trim();
        if (!rest) {
            return { type: 'command', cmd: '!searchNextTarget', ack: 'Ищу следующего ближайшего...' };
        }
        const mob = resolveMob(rest);
        if (mob && mob !== 'hostile') {
            return { type: 'searchNext', mob };
        }
        const blk = resolveItemOrBlock(rest, 'search');
        if (blk) {
            return { type: 'searchNextBlock', block: blk };
        }
    }

    // 13. Безопасный поиск мобов, структур или блоков/руд ("найди сундук", "найди пиглина", "ищи алмазы") с вопросом радиуса
    if (hasAnyVerb(words, SEARCH_STEMS, 1) || /^(?:find|search)\b/i.test(low)) {
        const radiusInfo = extractExplicitRadius(low);
        const strippedWords = stripVerbTokens(words, SEARCH_STEMS);
        const targetStr = strippedWords.join(' ');
        const isLootOrBlockQuery = /(?:^|\s)блок\p{L}*|(?:стерж|палк|палочк|порош|пыл|слез|жемчуг|око|глаз|слиз|нитк|порох|шерст|кож|пер[оья]|чешу|яйц|руд[ауы])/u.test(targetStr);
        const mob = isLootOrBlockQuery ? null : resolveMob(targetStr);
        if (mob && mob !== 'hostile') {
            if (!radiusInfo) {
                return {
                    type: 'askRadius',
                    actionType: 'searchEntity',
                    target: mob,
                    sender,
                };
            }
            const r = Math.max(8, Math.min(512, radiusInfo.radius));
            return {
                type: 'command',
                cmd: `!searchEntitySafe("${mob}", ${r})`,
                ack: `Ищу ближайшего моба (${ruLabel(mob)}) в радиусе ${r} бл...`,
            };
        }
        const structure = resolveStructure(targetStr);
        if (structure) {
            return {
                type: 'serverCmd',
                command: `/locate structure ${structure.id}`,
                ack: `Ищу ближайшую структуру: ${structure.label}...`,
            };
        }
        const block = resolveItemOrBlock(targetStr, 'search');
        if (!block) {
            return {
                type: 'reply',
                text: `Не могу найти «${targetStr}»: не знаю такой блок, предмет или структуру. Примеры: найди алмазы, найди бастион, найди незеритовое улучшение, найди сундук.`,
            };
        }
        if (getLootSourceHint(block)) {
            return {
                type: 'command',
                cmd: `!searchBlockSafe("${block}", 24)`,
                ack: `Проверяю ближайшие сундуки на наличие: ${ruLabel(block)}...`,
            };
        }
        if (!radiusInfo) {
            return {
                type: 'askRadius',
                actionType: 'searchBlock',
                target: block,
                sender,
            };
        }
        const r = Math.max(8, Math.min(256, radiusInfo.radius));
        return {
            type: 'command',
            cmd: `!searchBlockSafe("${block}", ${r})`,
            ack: `Ищу ${ruLabel(block)} в радиусе ${r} бл...`,
        };
    }

    // 14. Умный крафт и переплавка (проверяем, что предмет РЕАЛЬНО распознан, без "Крафчу дырку_5_на"!)
    if (hasAnyVerb(words, CRAFT_STEMS, 1) || wordMatchesStems(words[0], ['сдела'], 1) || /^(?:craft|make)\b/i.test(low)) {
        const count = Math.max(1, Math.min(256, extractExplicitCount(low) || 1));
        const strippedWords = stripVerbTokens(words, CRAFT_STEMS, ['сдела']);
        const item = resolveItemOrBlock(strippedWords.join(' '), 'craft');
        if (!item) {
            return { type: 'suggest', text: suggestClosestCommands(rawText, 'такого предмета для крафта или постройки нет в списке команд') };
        }
        return {
            type: 'craftSmart',
            item,
            count,
            sender,
            ack: null,
        };
    }

    if (hasAnyVerb(words, SMELT_STEMS, 1) || /^(?:smelt|cook)\b/i.test(low)) {
        if (/(?:всю\s+руд|вс[её]|все\s+руд)/u.test(low)) {
            return { type: 'command', cmd: '!smeltAll', ack: 'Переплавляю всю сырую руду.' };
        }
        const count = extractExplicitCount(low) || 1;
        const strippedWords = stripVerbTokens(words, SMELT_STEMS);
        const rawSmelt = resolveItemOrBlock(strippedWords.join(' '), 'smelt');
        if (!rawSmelt) {
            return { type: 'suggest', text: suggestClosestCommands(rawText, 'не понял, что нужно переплавить') };
        }
        if (rawSmelt === 'ore') {
            return { type: 'command', cmd: '!smeltAll', ack: 'Переплавляю всю сырую руду.' };
        }
        const concreteSmelt = (bot ? findMatchingInventoryItems(bot, rawSmelt)?.[0]?.name : null) ||
            ({ log: 'oak_log', wood: 'oak_log', food: 'beef' }[rawSmelt] || rawSmelt);
        return {
            type: 'command',
            cmd: `!smeltItem("${escapeCmdArg(concreteSmelt)}", ${count})`,
            ack: `Плавлю ${ruLabel(concreteSmelt)} (x${count}).`,
        };
    }
    if (/^(?:забери\s+из\s+печ|очисти\s+печ|разгрузи\s+печ|clear\s+furnace)$/u.test(low)) {
        return { type: 'command', cmd: '!clearFurnace', ack: 'Забираю готовое из печи.' };
    }

    // 15. Еда, установка блоков, память точек, сон
    if (/^(?:поешь|ешь|покушай|перекуси|хавай|eat)$/u.test(low)) {
        return { type: 'command', cmd: '!eatBest', ack: 'Перекусываю...' };
    }
    if (hasAnyVerb(words, PLACE_STEMS, 1) || /^(?:став[ьи]|place)\b/iu.test(low)) {
        const strippedWords = stripVerbTokens(words, [...PLACE_STEMS, 'став'])
            .filter(w => !['тут', 'сюда', 'здесь', 'рядом', 'пожалуйста', 'пж', 'на', 'воду', 'землю', 'пол'].includes(w));
        const onlyPronoun = strippedWords.length === 0 || strippedWords.every(w => ['его', 'ее', 'её', 'это', 'их', 'него', 'нее'].includes(w));
        let rawBlock = onlyPronoun ? null : resolveItemOrBlock(strippedWords.join(' '), 'place');
        if (!rawBlock && onlyPronoun) {
            const wmFocus = bot?._horizonWorkingMemory?.focus;
            rawBlock = wmFocus?.lastCraftedItem || wmFocus?.lastMinedBlock || null;
        }
        if (!rawBlock) {
            return { type: 'suggest', text: suggestClosestCommands(rawText, 'не понял, какой блок поставить') };
        }
        const concreteBlock = (bot ? findMatchingInventoryItems(bot, rawBlock)?.[0]?.name : null) ||
            ({ log: 'oak_log', wood: 'oak_log', planks: 'oak_planks' }[rawBlock] || rawBlock);
        return {
            type: 'command',
            cmd: `!placeBlockNear("${escapeCmdArg(concreteBlock)}", "${escapeCmdArg(sender)}")`,
            ack: `Ставлю ${ruLabel(concreteBlock)}.`,
        };
    }

    if (/^(?:это\s+дом|запомни\s+дом|тут\s+дом)$/u.test(low)) {
        return { type: 'command', cmd: '!rememberHere("дом")', ack: 'Запомнил это место как дом.' };
    }
    if (/^(?:это\s+база|запомни\s+базу|тут\s+база)$/u.test(low)) {
        return { type: 'command', cmd: '!rememberHere("база")', ack: 'Запомнил это место как базу.' };
    }
    m = text.match(/^(?:запомни(?:\s+место)?|remember)\s+(.+)$/iu);
    if (m) {
        const place = escapeCmdArg(m[1], { maxLen: 48 });
        if (!place) {
            return { type: 'reply', text: 'Укажи корректное название места (без спецсимволов).' };
        }
        return { type: 'command', cmd: `!rememberHere("${place}")`, ack: `Запомнил точку «${place}».` };
    }
    if (/^(?:домой|иди\s+домой|вернись\s+домой|go\s+home)$/u.test(low)) {
        return { type: 'command', cmd: '!goToRememberedPlace("дом")', ack: 'Иду домой.' };
    }
    if (/^(?:на\s+базу|иди\s+на\s+базу|вернись\s+на\s+базу)$/u.test(low)) {
        return { type: 'command', cmd: '!goToRememberedPlace("база")', ack: 'Иду на базу.' };
    }
    m = text.match(/^(?:иди\s+в\s+место|к\s+точке)\s+(.+)$/iu);
    if (m) {
        const place = escapeCmdArg(m[1], { maxLen: 48 });
        if (!place) {
            return { type: 'reply', text: 'Укажи корректное название точки.' };
        }
        return { type: 'command', cmd: `!goToRememberedPlace("${place}")`, ack: `Иду к точке «${place}».` };
    }
    if (/^(?:спи|поспи|ложись(?:\s+спать)?|кровать|sleep|bed)$/u.test(low)) {
        return { type: 'command', cmd: `!sleepWithOwner("${escapeCmdArg(sender)}")`, ack: 'Иду спать на свободную кровать.' };
    }

    m = low.match(/^(?:режим|mode)\s+([a-z_]+)\s+(вкл|on|true|1|выкл|off|false|0)$/u);
    if (m) {
        const on = ['вкл', 'on', 'true', '1'].includes(m[2]);
        return { type: 'command', cmd: `!setMode("${m[1]}", ${on})`, ack: `Режим ${m[1]}: ${on ? 'вкл' : 'выкл'}.` };
    }

    return null;
}

/**
 * Разбирает входящее сообщение (с учётом ответа числом на вопрос бота, обращения по имени и цепочек).
 */
export function parseHorizonCommand(rawMessage, sender = 'Player', botName = 'HorizonBot', options = {}) {
    let { text, addressed } = stripBotAddress(rawMessage, botName);
    if (!text) return { handled: false, addressed, actions: [] };

    // 4-ступенчатый NLP-нормализатор (маскировка ников/чисел, расклейка, опечатки, безопасный фоллбэк Qwerty -> Йцукен)
    const normRes = normalizeHorizonInput(text, options.bot || null, {
        validateConverted: (cand) => {
            const p = parseSingleHorizonCommand(cand, sender, options.bot || null);
            if (!p) return false;
            if (p.type === 'suggest') return false;
            if (p.type === 'reply') return /^(?:помощ|команд|справк|привет|здарова|ку|хай|че|чё|что|ау|ты тут|живой|как дела|кто ты)/iu.test(cand);
            return true;
        },
    });
    text = normRes.text;

    const pendingKey = `${botName || 'HorizonBot'}:${sender}`;
    if (options.bot?._horizonSosPending) {
        const lowSos = normalizeRu(text);
        if (/^(?:разрешаю|да|выдай|можно|подтверждаю|выдавай|ок|yes|allow)$/u.test(lowSos)) {
            return {
                handled: true,
                addressed: true,
                actions: [{ type: 'sosResupply', sender }],
            };
        }
    }

    const pendingOp = pendingOpDialogs.get(pendingKey);
    const brain = options.globalBrain ||
        (options.agent || options.bot ? getGlobalBrain(options.agent || options.bot) : null);

    // -1. Ответ на OP/консольный диалог ("консоль" / "добыть", число для /give, уточнение /tp)
    if (pendingOp && Date.now() < pendingOp.expiresAt) {
        const isOwner = getPlayerRole(options.agent || options.bot, sender) === ROLES.OWNER;
        const lowReply = normalizeRu(text);
        if (pendingOp.kind === 'give_mode') {
            if (/^(?:консоль|через\s+консоль|команд\p{L}*|выдай|читом|оп|1)$/u.test(lowReply)) {
                pendingOpDialogs.delete(pendingKey);
                if (isOwner) brain?.recordGiveModeChoice?.(sender, 'console');
                if (pendingOp.count != null) {
                    const vanillaId = toVanillaGiveItemId(pendingOp.item);
                    return {
                        handled: true,
                        addressed: true,
                        actions: [{
                            type: 'serverCmd',
                            command: `/give ${pendingOp.target} minecraft:${vanillaId} ${pendingOp.count}`,
                            ack: `Выдаю ${ruLabel(pendingOp.item)} (${pendingOp.count} шт.) через консоль.`,
                        }],
                    };
                }
                return {
                    handled: true,
                    addressed: true,
                    actions: [{
                        type: 'opDialog',
                        dialog: { kind: 'give_count', item: pendingOp.item, target: pendingOp.target },
                        prompt: `В каком количестве выдать ${ruLabel(pendingOp.item)} через консоль? Напиши число (например: 1, 16 или 64).`,
                    }],
                };
            }
            if (/^(?:добыть|добыт\p{L}*|принес\p{L}*|сам|выживани\p{L}*|честно|2|добыть\s+и\s+принести)$/u.test(lowReply)) {
                pendingOpDialogs.delete(pendingKey);
                if (isOwner) brain?.recordGiveModeChoice?.(sender, 'mine');
                if (pendingOp.count != null) {
                    return {
                        handled: true,
                        addressed: true,
                        actions: [{
                            type: 'collectAndDeliver',
                            block: pendingOp.item,
                            count: pendingOp.count,
                            sender: pendingOp.target,
                            ack: `Принял! Добываю и несу ${ruLabel(pendingOp.item)} (${pendingOp.count} шт.).`,
                        }],
                    };
                }
                return {
                    handled: true,
                    addressed: true,
                    actions: [{
                        type: 'askCount',
                        actionType: 'collectAndDeliver',
                        block: pendingOp.item,
                        sender: pendingOp.target,
                    }],
                };
            }
            if (/^(?:из\s+рюкзак\p{L}*|из\s+инвентар\p{L}*|скинь|отдай|3)$/u.test(lowReply)) {
                pendingOpDialogs.delete(pendingKey);
                return {
                    handled: true,
                    addressed: true,
                    actions: [{
                        type: 'command',
                        cmd: `!giveSafe("${escapeCmdArg(pendingOp.target)}", "${escapeCmdArg(pendingOp.item)}", ${pendingOp.count ?? -1})`,
                        ack: null,
                    }],
                };
            }
        } else if (pendingOp.kind === 'give_count') {
            const countReply = parseCountReplyOnly(text);
            if (countReply != null) {
                pendingOpDialogs.delete(pendingKey);
                const vanillaId = toVanillaGiveItemId(pendingOp.item);
                return {
                    handled: true,
                    addressed: true,
                    actions: [{
                        type: 'serverCmd',
                        command: `/give ${pendingOp.target} minecraft:${vanillaId} ${countReply}`,
                        ack: `Выдаю ${ruLabel(pendingOp.item)} (${countReply} шт.) через консоль.`,
                    }],
                };
            }
        } else if (pendingOp.kind === 'tp_target' || pendingOp.kind === 'tp_clarify') {
            const tpAction = parseTpClarification(text, sender, options.bot || null, pendingOp.who);
            if (tpAction) {
                pendingOpDialogs.delete(pendingKey);
                return { handled: true, addressed: true, actions: [tpAction] };
            }
        } else if (pendingOp.kind === 'player_death_tp') {
            if (/^(?:да|ага|угу|ок|давай|конечно|тп|телепорт\p{L}*|обратно|верни|yes)$/u.test(lowReply)) {
                pendingOpDialogs.delete(pendingKey);
                const p = pendingOp.pos;
                return {
                    handled: true,
                    addressed: true,
                    actions: [{
                        type: 'serverCmd',
                        command: `/tp ${pendingOp.player} ${Math.round(p.x)} ${Math.round(p.y)} ${Math.round(p.z)}`,
                        ack: `Телепортирую ${pendingOp.player} обратно на место смерти [${Math.round(p.x)}, ${Math.round(p.y)}, ${Math.round(p.z)}].`,
                    }],
                };
            }
            if (/(?:координат|где|покажи|скажи)/u.test(lowReply)) {
                const p = pendingOp.pos;
                return {
                    handled: true,
                    addressed: true,
                    actions: [{
                        type: 'reply',
                        text: `Координаты смерти ${pendingOp.player}: [${Math.round(p.x)}, ${Math.round(p.y)}, ${Math.round(p.z)}]. Напиши «да», если телепортировать обратно.`,
                    }],
                };
            }
            if (/^(?:нет|не\s+надо|не|отмена|no)$/u.test(lowReply)) {
                pendingOpDialogs.delete(pendingKey);
                return {
                    handled: true,
                    addressed: true,
                    actions: [{ type: 'reply', text: 'Хорошо, не телепортирую.' }],
                };
            }
        } else if (pendingOp.kind === 'structure_choice' || pendingOp.kind === 'structure_disambiguate') {
            const structAction = parseStructureClarification(text, pendingOp);
            if (structAction) {
                pendingOpDialogs.delete(pendingKey);
                return { handled: true, addressed: true, actions: [structAction] };
            }
        } else if (pendingOp.kind === 'shelter_material') {
            if (/^(?:построй|возведи|сделай)\s+(?:дом|домик|хату|коробку|укрытие|будку)/u.test(lowReply)) {
                pendingOpDialogs.delete(pendingKey);
            } else {
                if (/^(?:отмена|стоп|не\s+надо|забудь|нет)$/u.test(lowReply)) {
                    pendingOpDialogs.delete(pendingKey);
                    return { handled: true, addressed: true, actions: [{ type: 'reply', text: 'Хорошо, отменяю постройку дома.' }] };
                }
                const cleanedMat = lowReply
                    .replace(/^(?:из|с)\s+/u, '')
                    .replace(/(?:^|\s)(?:блоков|блока|блок)(?=\s|$)/gu, ' ')
                    .trim();
                const isAny = /^(?:любых|любой|любого|пофиг|по\s*фигу|без\s*разницы|неважно|все\s+равно|что\s+есть)$/u.test(cleanedMat);
                const mat = isAny
                    ? 'oak_planks'
                    : (resolveItemOrBlock(cleanedMat, 'mine') || resolveItemOrBlock(cleanedMat, 'craft'));
                if (mat) {
                    pendingOpDialogs.delete(pendingKey);
                    const nextAct = evaluateShelterMaterialAction(options.bot || null, pendingOp.size || 5, mat);
                    return { handled: true, addressed: true, actions: [nextAct] };
                }
                if (parseSingleHorizonCommand(text, sender, options.bot || null)) {
                    pendingOpDialogs.delete(pendingKey);
                } else {
                    return {
                        handled: true,
                        addressed: true,
                        actions: [{ type: 'reply', text: 'Не понял материал. Напиши название блока, например: доски, булыжник, камень или земля.' }],
                    };
                }
            }
        } else if (pendingOp.kind === 'sort_scope') {
            if (/^(?:отмена|стоп|не\s+надо|забудь|нет)$/u.test(lowReply)) {
                pendingOpDialogs.delete(pendingKey);
                return { handled: true, addressed: true, actions: [{ type: 'reply', text: 'Хорошо, отменяю сортировку сундуков.' }] };
            }
            if (/(?:^|\s)(?:все|всё|всех|везде|баз\p{L}*)(?=$|\s|[.,!?])/u.test(lowReply)) {
                pendingOpDialogs.delete(pendingKey);
                return {
                    handled: true,
                    addressed: true,
                    actions: [{
                        type: 'command',
                        cmd: `!sortChests(${pendingOp.radius || 20}, "all")`,
                        ack: 'Пересортирую все сундуки, в которых есть вещи (пустые пропущу).',
                    }],
                };
            }
            if (/(?:^|\s)(?:ближайшие|несколько|пару)(?=$|\s|[.,!?])/u.test(lowReply)) {
                pendingOpDialogs.delete(pendingKey);
                return {
                    handled: true,
                    addressed: true,
                    actions: [{
                        type: 'command',
                        cmd: `!sortChests(${pendingOp.radius || 20}, "nearest_group")`,
                        ack: 'Сортирую ближайшие сундуки (пропуская пустые).',
                    }],
                };
            }
            if (/(?:^|\s)(?:ближайший|один|этот|только\s+один)(?=$|\s|[.,!?])/u.test(lowReply)) {
                pendingOpDialogs.delete(pendingKey);
                return {
                    handled: true,
                    addressed: true,
                    actions: [{
                        type: 'command',
                        cmd: `!sortChests(${pendingOp.radius || 20}, "nearest")`,
                        ack: 'Аккуратно сортирую вещи в ближайшем сундуке.',
                    }],
                };
            }
            if (parseSingleHorizonCommand(text, sender, options.bot || null)) {
                pendingOpDialogs.delete(pendingKey);
            } else {
                return {
                    handled: true,
                    addressed: true,
                    actions: [{ type: 'reply', text: 'Напиши «все», «ближайшие» или «ближайший» (или «отмена»).' }],
                };
            }
        } else if (pendingOp.kind === 'shelter_source') {
            if (/^(?:построй|возведи|сделай)\s+(?:дом|домик|хату|коробку|укрытие|будку)/u.test(lowReply)) {
                pendingOpDialogs.delete(pendingKey);
            } else {
                if (/^(?:отмена|стоп|не\s+надо|забудь|нет)$/u.test(lowReply)) {
                    pendingOpDialogs.delete(pendingKey);
                    return { handled: true, addressed: true, actions: [{ type: 'reply', text: 'Хорошо, отменяю постройку дома.' }] };
                }
                if (/(?:накоп|сам|добуд|копай|руби|собери)/u.test(lowReply)) {
                    pendingOpDialogs.delete(pendingKey);
                    return {
                        handled: true,
                        addressed: true,
                        actions: [{
                            type: 'command',
                            cmd: `!buildShelter(${pendingOp.size || 5}, true, "${escapeCmdArg(pendingOp.material)}")`,
                            ack: `Хорошо, добываю ${ruLabel(pendingOp.material)} и строю дом!`,
                        }],
                    };
                }
                if (/(?:выда|консол|себе|дай|(?<![\p{L}\p{N}_])(?:оп|op)(?![\p{L}\p{N}_]))/u.test(lowReply)) {
                    pendingOpDialogs.delete(pendingKey);
                    return {
                        handled: true,
                        addressed: true,
                        actions: [{
                            type: 'shelterGiveAndBuild',
                            size: pendingOp.size || 5,
                            material: pendingOp.material,
                            have: pendingOp.have || 0,
                        }],
                    };
                }
                if (parseSingleHorizonCommand(text, sender, options.bot || null)) {
                    pendingOpDialogs.delete(pendingKey);
                } else {
                    return {
                        handled: true,
                        addressed: true,
                        actions: [{ type: 'reply', text: 'Напиши «накопай» (добуду сам) или «выдай» (выдам себе через консоль).' }],
                    };
                }
            }
        }
    }

    const helpOffer = options.bot?._horizonPendingHelpOffer;
    if (helpOffer && Date.now() < Number(helpOffer.expiresAt || 0) && (!helpOffer.owner || helpOffer.owner === sender)) {
        const lowHelp = normalizeRu(text);
        if (/^(?:да|нужна|нужно|помоги|го|давай|тащи|срочно|ага|угу|быстрее|тп)$/u.test(lowHelp)) {
            options.bot._horizonPendingHelpOffer = null;
            const targetPlayer = helpOffer.owner || sender;
            const ownerEnt = options.bot?.players?.[targetPlayer]?.entity;
            const farOrUnseen = !ownerEnt?.position || !options.bot?.entity?.position || options.bot.entity.position.distanceTo(ownerEnt.position) > 10;
            const rescueActions = [];
            if (farOrUnseen && options.bot?._horizonHasOp !== false) {
                rescueActions.push({
                    type: 'command',
                    cmd: `!serverCmd("/tp ${escapeCmdArg(botName)} ${escapeCmdArg(targetPlayer)}")`,
                    ack: `лечу на помощь к ${targetPlayer}!`,
                });
            }
            rescueActions.push({ type: 'command', cmd: '!equipSmart("armor", "hand")', ack: null });
            rescueActions.push({ type: 'command', cmd: '!fightMobSmart("hostile", 10, 24)', ack: 'надеваю броню и разношу всех вокруг!' });
            return { handled: true, addressed: true, actions: rescueActions };
        }
        if (/^(?:нет|не\s+нужна|не\s+надо|сам|справлюсь|норм)$/u.test(lowHelp)) {
            options.bot._horizonPendingHelpOffer = null;
            return { handled: true, addressed: true, actions: [{ type: 'reply', text: 'ок, понял, если что просто свистни)' }] };
        }
    }

    const lastNeed = options.bot?._horizonLastShelterNeed;
    if (lastNeed && Date.now() - Number(lastNeed.at || 0) <= 180000 && (!lastNeed.owner || lastNeed.owner === sender)) {
        const lowGive = normalizeRu(text);
        if (/^(?:выда[йть]|выдавай|дай\s+себе|себе\s+выдай)$/u.test(lowGive)) {
            options.bot._horizonLastShelterNeed = null;
            return {
                handled: true,
                addressed: true,
                actions: [{
                    type: 'shelterGiveAndBuild',
                    size: lastNeed.size || 5,
                    material: lastNeed.material || 'oak_planks',
                    have: lastNeed.have || 0,
                }],
            };
        }
    }

    const pendingEquip = pendingEquipChoices.get(pendingKey);
    if (pendingEquip && Date.now() < pendingEquip.expiresAt) {
        const lowReply = normalizeRu(text);
        if (/^(?:отмена|нет|не\s+надо|забудь)$/u.test(lowReply)) {
            pendingEquipChoices.delete(pendingKey);
            return { handled: true, addressed: true, actions: [{ type: 'reply', text: 'Хорошо, отменяю выбор предмета.' }] };
        }
        const isOtherVerbCmd = /^(?:подбер|подним|стоп|стой|иди|добудь|наруб|накоп|выкоп|убей|атак|охраня|защищ|сброс|выки|выброс|убер|очист|скрафт|полож|слож|посмотри|отчет|отчёт|почему|зачем|у\s+тебя)/u.test(lowReply);
        if (isOtherVerbCmd) {
            pendingEquipChoices.delete(pendingKey);
        } else {
            let matchedItem = resolveItemOrBlock(text, 'equip');
            if (!matchedItem && lowReply.length >= 3 && options.bot?.inventory?.items) {
                const invItems = options.bot.inventory.items();
                const found = invItems.find(it => {
                    const ru = normalizeRu(ruLabel(it.name));
                    const en = normalizeRu(it.name.replace(/_/g, ' '));
                    return ru.includes(lowReply) || lowReply.includes(ru) || en.includes(lowReply) || it.name === lowReply;
                });
                if (found) matchedItem = found.name;
            }
            if (matchedItem) {
                pendingEquipChoices.delete(pendingKey);
                return {
                    handled: true,
                    addressed: true,
                    actions: [{
                        type: 'command',
                        cmd: `!equipSmart("${matchedItem}", "${pendingEquip.hand}")`,
                        ack: null,
                    }],
                };
            }
        }
    }

    const pendingCraft = pendingCraftRequests.get(pendingKey);

    // 0. Ответ игрока на вопрос о ресурсах для крафта ("есть" / "скидываю" или "нет" / "сам")
    if (pendingCraft && Date.now() < pendingCraft.expiresAt) {
        const craftReply = parseCraftReplyOnly(text);
        if (craftReply === 'yes') {
            pendingCraftRequests.delete(pendingKey);
            return {
                handled: true,
                addressed: true,
                actions: [{
                    type: 'waitPickupAndCraft',
                    itemName: pendingCraft.itemName,
                    count: pendingCraft.count,
                    sender: pendingCraft.sender,
                    ack: 'Скидывайте, я подберу и скрафчу!',
                }],
            };
        }
        if (craftReply === 'no') {
            pendingCraftRequests.delete(pendingKey);
            return {
                handled: true,
                addressed: true,
                actions: [{
                    type: 'craftSmartForce',
                    itemName: pendingCraft.itemName,
                    count: pendingCraft.count,
                    sender: pendingCraft.sender,
                    ack: `Понял, сам добуду ресурсы и скрафчу ${ruLabel(pendingCraft.itemName)}!`,
                }],
            };
        }
    }

    const pending = pendingQuestions.get(pendingKey);

    // 1. Проверяем, не является ли сообщение ответом числом на недавний вопрос ("Сколько добыть?", "На сколько отойти?", "В каком радиусе?")
    if (pending && Date.now() < pending.expiresAt) {
        const countReply = parseCountReplyOnly(text, pending.actionType);
        if (countReply != null) {
            pendingQuestions.delete(pendingKey);
            if (pending.actionType === 'moveAwayFromPlayer') {
                const d = Math.max(1, Math.min(32, countReply));
                return {
                    handled: true,
                    addressed: true,
                    actions: [{
                        type: 'moveAwayFromPlayer',
                        sender: pending.sender || sender,
                        distance: d,
                    }],
                };
            }
            if (pending.actionType === 'killAll') {
                const r = Math.max(4, Math.min(256, countReply));
                return {
                    handled: true,
                    addressed: true,
                    actions: [{
                        type: 'command',
                        cmd: `!fightMobSmart("${pending.target}", 32, ${r})`,
                        ack: `Убиваю всех (${ruLabel(pending.target)}) в радиусе ${r} бл.`,
                    }],
                };
            }
            if (pending.actionType === 'searchEntity') {
                const r = Math.max(8, Math.min(512, countReply));
                return {
                    handled: true,
                    addressed: true,
                    actions: [{
                        type: 'command',
                        cmd: `!searchEntitySafe("${pending.target}", ${r})`,
                        ack: `Ищу ближайшего моба (${ruLabel(pending.target)}) в радиусе ${r} бл...`,
                    }],
                };
            }
            if (pending.actionType === 'searchBlock') {
                const r = Math.max(8, Math.min(256, countReply));
                return {
                    handled: true,
                    addressed: true,
                    actions: [{
                        type: 'command',
                        cmd: `!searchBlockSafe("${pending.target}", ${r})`,
                        ack: `Ищу ${ruLabel(pending.target)} в радиусе ${r} бл...`,
                    }],
                };
            }
            if (pending.actionType === 'collectSmart' || pending.actionType === 'collectAndDeliver' || pending.actionType === 'collectAndStore') {
                if (getPlayerRole(options.agent || options.bot, sender) === ROLES.OWNER) {
                    brain?.recordCountChoice?.(sender, pending.block, countReply);
                }
            }
            const action = pending.actionType === 'collectAndDeliver'
                ? {
                    type: 'collectAndDeliver',
                    block: pending.block,
                    count: countReply,
                    sender: pending.sender,
                    ack: `Принял! Добываю и несу ${ruLabel(pending.block)} (${countReply} шт.).`,
                }
                : (pending.actionType === 'collectAndStore'
                    ? {
                        type: 'collectAndStore',
                        block: pending.block,
                        count: countReply,
                        sender: pending.sender,
                        ack: `Принял! Добываю и кладу в сундук ${ruLabel(pending.block)} (${countReply} шт.).`,
                    }
                    : {
                        type: 'collectSmart',
                        block: pending.block,
                        count: countReply,
                        ack: `Принял! Добываю ${ruLabel(pending.block)} (${countReply} шт.).`,
                    });
            return { handled: true, addressed: true, actions: [action] };
        }
    }

    // Прямые слэш-команды не дробим через splitChain
    if (/^\/[a-z]/i.test(text) || /^(?:команда|консоль|введи|выполни|пропиши|сервер)\s+/iu.test(text)) {
        const directSrv = parseNaturalServerCommand(text, sender, options.bot || null);
        if (directSrv) {
            if (pendingOp) pendingOpDialogs.delete(pendingKey);
            return { handled: true, addressed, actions: [directSrv], scriptOnly: Boolean(options.scriptOnly) };
        }
    }

    // 0. ACL-команды ролей («я хозяин», «добавь в союзники <Ник>», «кто хозяин»)
    const aclCmd = parseAclCommand(text, sender, options.agent || null, options.bot || null);
    if (aclCmd) {
        return {
            handled: true,
            addressed,
            actions: [aclCmd],
            scriptOnly: Boolean(options.scriptOnly),
        };
    }

    // Разрешение контекстных ссылок ("ещё столько же", "скинь ему", "иди туда", "переплавь то, что добыл")
    const workingMem = options.workingMemory ||
        (options.agent ? getWorkingMemory(options.agent) : (options.bot ? getWorkingMemory(options.bot) : null));
    if (workingMem) {
        const coref = resolveCoreference(text, sender, workingMem, options.bot || null);
        if (coref?.mode === 'actions') {
            return {
                handled: true,
                addressed,
                actions: coref.actions,
                scriptOnly: Boolean(options.scriptOnly),
            };
        }
        if (coref?.mode === 'rewrite' && coref.text) {
            text = coref.text;
        }
    }

    // 0.1. Отучение от навязчивой инициативы Utility AI одной фразой («не надо» / «перестань» в течение 15 с)
    const isOwner = getPlayerRole(options.agent || options.bot, sender) === ROLES.OWNER;
    const lowImmediate = normalizeRu(text);
    if (isOwner && /^(?:не\s+надо|перестань|хватит\s+помогать|не\s+помогай)$/u.test(lowImmediate) &&
        options.agent?._lastUtilityAction &&
        (Date.now() - options.agent._lastUtilityAction.at) <= 15_000) {
        const lastKey = options.agent._lastUtilityAction.key;
        options.agent._lastUtilityAction = null;
        brain?.penalizeUtilityWeight?.(lastKey, 0.45);
        return {
            handled: true,
            addressed: true,
            actions: [{ type: 'reply', text: 'Понял, больше не буду предлагать эту помощь сам!' }],
            scriptOnly: Boolean(options.scriptOnly),
        };
    }

    // 0.2. Команды самообучения (макросы, откат, список), миров, инициативы и отчёта сессии
    const macroMatch = text.match(/^(?:запомни\s+команду|добавь\s+макрос|создай\s+макрос)\s*:\s*(.+?)\s*=\s*(.+)$/iu);
    if (macroMatch) {
        if (!isOwner) {
            return {
                handled: true,
                addressed,
                aclDenied: true,
                actions: [{ type: 'reply', text: 'Добавлять макросы и обучать новым командам может только хозяин.' }],
                scriptOnly: Boolean(options.scriptOnly),
            };
        }
        const lhs = macroMatch[1].trim();
        const rhs = macroMatch[2].trim();
        if (brain) {
            const rec = brain.recordAlias(lhs, rhs, { explicit: true, source: 'macro' });
            return {
                handled: true,
                addressed,
                actions: [{
                    type: 'reply',
                    text: rec
                        ? `Запомнил команду: «${lhs}» = «${rhs}».`
                        : 'Не могу запомнить такую фразу (слишком короткая, системная или ссылается сама на себя).',
                }],
                scriptOnly: Boolean(options.scriptOnly),
            };
        }
    }
    if (/^(?:откати\s+обучение|забудь\s+последнюю\s+команду|отмена\s+обучения|отмени\s+обучение)$/u.test(lowImmediate)) {
        if (!isOwner) {
            return {
                handled: true,
                addressed,
                aclDenied: true,
                actions: [{ type: 'reply', text: 'Откатывать обучение может только хозяин.' }],
                scriptOnly: Boolean(options.scriptOnly),
            };
        }
        const rb = brain ? brain.rollbackLastLearning() : { ok: false, message: 'Память обучения не инициализирована.' };
        return {
            handled: true,
            addressed,
            actions: [{ type: 'reply', text: rb.message }],
            scriptOnly: Boolean(options.scriptOnly),
        };
    }
    if (/^(?:чему\s+ты\s+научился|что\s+выучил|список\s+обучений|мои\s+макросы)$/u.test(lowImmediate)) {
        const desc = brain ? brain.describeLearned() : 'Память обучения пуста.';
        return {
            handled: true,
            addressed,
            actions: [{ type: 'reply', text: desc }],
            scriptOnly: Boolean(options.scriptOnly),
        };
    }
    if (/^(?:инициатива\s+(?:выкл|выключи|off|0)|не\s+проявляй\s+инициативу|отключи\s+инициативу)$/u.test(lowImmediate)) {
        return {
            handled: true,
            addressed,
            actions: [{ type: 'toggleUtilityAI', enabled: false }],
            scriptOnly: Boolean(options.scriptOnly),
        };
    }
    if (/^(?:инициатива\s+(?:вкл|включи|on|1)|включи\s+инициативу)$/u.test(lowImmediate)) {
        return {
            handled: true,
            addressed,
            actions: [{ type: 'toggleUtilityAI', enabled: true }],
            scriptOnly: Boolean(options.scriptOnly),
        };
    }
    if (/^(?:стой\s+смирно|не\s+крутись|замри|будь\s+тихо|веди\s+себя\s+тихо)$/u.test(lowImmediate)) {
        return {
            handled: true,
            addressed,
            actions: [{ type: 'toggleIdlePersona', enabled: false }],
            scriptOnly: Boolean(options.scriptOnly),
        };
    }
    if (/^(?:веди\s+себя\s+свободно|можешь\s+двигаться|оживись)$/u.test(lowImmediate)) {
        return {
            handled: true,
            addressed,
            actions: [{ type: 'toggleIdlePersona', enabled: true }],
            scriptOnly: Boolean(options.scriptOnly),
        };
    }
    if (/^(?:какой\s+сейчас\s+мир|что\s+за\s+мир|id\s+мира|отпечаток\s+мира)$/u.test(lowImmediate)) {
        return {
            handled: true,
            addressed,
            actions: [{ type: 'worldMetaQuery', op: 'current' }],
            scriptOnly: Boolean(options.scriptOnly),
        };
    }
    const renameWorldMatch = text.match(/^назови\s+(?:этот\s+)?мир\s+(.+)$/iu);
    if (renameWorldMatch) {
        if (!isOwner) {
            return {
                handled: true,
                addressed,
                aclDenied: true,
                actions: [{ type: 'reply', text: 'Переименовывать мир может только хозяин.' }],
                scriptOnly: Boolean(options.scriptOnly),
            };
        }
        return {
            handled: true,
            addressed,
            actions: [{ type: 'worldMetaQuery', op: 'rename', label: renameWorldMatch[1].trim() }],
            scriptOnly: Boolean(options.scriptOnly),
        };
    }
    if (/^(?:список\s+миров|какие\s+миры|известные\s+миры)$/u.test(lowImmediate)) {
        return {
            handled: true,
            addressed,
            actions: [{ type: 'worldMetaQuery', op: 'list' }],
            scriptOnly: Boolean(options.scriptOnly),
        };
    }
    if (/^(?:(?:сохрани|созда\p{L}|сдела\p{L}|сгенерируй|покажи|дай|выведи)\s+)?отч[её]т(?:\s+сессии)?$|^(?:почему\s+тупил|что\s+случилось|диагностика\s+ошибок)$/u.test(lowImmediate)) {
        return {
            handled: true,
            addressed,
            actions: [{ type: 'sessionReportQuery', save: !/почему\s+тупил/u.test(lowImmediate) }],
            scriptOnly: Boolean(options.scriptOnly),
        };
    }

    // 0.3. Невербальный Raycast взгляда игрока («сложи всё сюда», «открой этот сундук», «добудь это / то дерево», «добудь на то что я смотрю», «убей этого», «куда смотрю»)
    if (options.bot && /(?:^|\s)(?:сюда|этот|эту|это|то\s+дерево|ту\s+руду|вон\s+то|тут|здесь|(?:на\s+то[,\s]*что|туда[,\s]*куда|куда)\s+(?:я\s+)?смотрю)(?=\s|$|[.,!?])/u.test(lowImmediate)) {
        if (/^(?:сложи|положи|убери|разгрузись|сбрось)(?:\s+вс[её])?\s+(?:сюда|в\s+этот\s+сундук|тут|здесь)$/u.test(lowImmediate)) {
            const gaze = resolvePlayerGazeTarget(options.bot, sender, 24);
            if (gaze?.kind === 'chest') {
                return {
                    handled: true,
                    addressed,
                    actions: [{ type: 'gazeDeposit', pos: gaze.pos, ack: `Складываю вещи в сундук по твоему взгляду [${gaze.pos.x}, ${gaze.pos.y}, ${gaze.pos.z}].` }],
                    scriptOnly: Boolean(options.scriptOnly),
                };
            }
        }
        if (/^(?:открой|посмотри|проверь)\s+(?:этот\s+сундук|сундук\s+тут|сундук\s+здесь|это)$/u.test(lowImmediate)) {
            const gaze = resolvePlayerGazeTarget(options.bot, sender, 24);
            if (gaze?.kind === 'chest') {
                return {
                    handled: true,
                    addressed,
                    actions: [{ type: 'gazeOpenChest', pos: gaze.pos, ack: `Подхожу к сундуку [${gaze.pos.x}, ${gaze.pos.y}, ${gaze.pos.z}].` }],
                    scriptOnly: Boolean(options.scriptOnly),
                };
            }
        }
        const gazeMineMatch = lowImmediate.match(/^(сломай|выкопай|разрушь|добудь|сруби|наруби|накопай|убери)\s+(?:(?:на\s+)?то[,\s]*что\s+(?:я\s+)?смотрю|туда[,\s]*куда\s+(?:я\s+)?смотрю|куда\s+(?:я\s+)?смотрю|(?:вон\s+то|(?:вон\s+)?(?:это|вот\s+это|тут|здесь|это\s+дерево|то\s+дерево|этот\s+ствол|этот\s+блок|эту\s+руду|ту\s+руду)))$/u);
        if (gazeMineMatch) {
            const gazeVerb = gazeMineMatch[1];
            const singleBlockOnly = gazeVerb === 'сломай' || gazeVerb === 'разрушь' || gazeVerb === 'убери';
            const gaze = resolvePlayerGazeTarget(options.bot, sender, 24, { ignoreFoliage: true });
            if (gaze?.kind === 'block') {
                const blkName = String(gaze.block?.name || '');
                if (!singleBlockOnly && (blkName.endsWith('_log') || blkName.endsWith('_stem') || blkName.endsWith('_wood'))) {
                    return {
                        handled: true,
                        addressed,
                        actions: [{
                            type: 'command',
                            cmd: `!chopTreeAt(${gaze.pos.x}, ${gaze.pos.y}, ${gaze.pos.z})`,
                            ack: `Рублю ${ruLabel(blkName)} целиком по твоему взгляду [${gaze.pos.x}, ${gaze.pos.y}, ${gaze.pos.z}].`,
                        }],
                        scriptOnly: Boolean(options.scriptOnly),
                    };
                }
                if (!singleBlockOnly && (blkName.endsWith('_ore') || blkName === 'ancient_debris')) {
                    return {
                        handled: true,
                        addressed,
                        actions: [{
                            type: 'command',
                            cmd: `!excavateVeinAt(${gaze.pos.x}, ${gaze.pos.y}, ${gaze.pos.z})`,
                            ack: `Выкапываю жилу (${ruLabel(blkName)}) по твоему взгляду [${gaze.pos.x}, ${gaze.pos.y}, ${gaze.pos.z}].`,
                        }],
                        scriptOnly: Boolean(options.scriptOnly),
                    };
                }
                return {
                    handled: true,
                    addressed,
                    actions: [{
                        type: 'command',
                        cmd: `!digBlockAt(${gaze.pos.x}, ${gaze.pos.y}, ${gaze.pos.z})`,
                        ack: `Ломаю ${ruLabel(blkName || 'блок')} на [${gaze.pos.x}, ${gaze.pos.y}, ${gaze.pos.z}].`,
                    }],
                    scriptOnly: Boolean(options.scriptOnly),
                };
            }
            if (gaze?.kind === 'entity') {
                return {
                    handled: true,
                    addressed,
                    actions: [{
                        type: 'gazeAttack',
                        mob: gaze.entity.name || 'hostile',
                        entity: gaze.entity,
                        ack: `Атакую цель по взгляду (${ruLabel(gaze.entity.name || 'моба')}).`,
                    }],
                    scriptOnly: Boolean(options.scriptOnly),
                };
            }
            return {
                handled: true,
                addressed,
                actions: [{
                    type: 'reply',
                    text: 'Не вижу блока под твоим прицелом (подойди ближе 24 блоков и наведи курсор на блок).',
                }],
                scriptOnly: Boolean(options.scriptOnly),
            };
        }
        if (/^(?:убей|атакуй|бей|ударь)\s+(?:этого|эту|это|его|е[её]|тут|вон\s+того)$/u.test(lowImmediate)) {
            const gaze = resolvePlayerGazeTarget(options.bot, sender, 24);
            if (gaze?.kind === 'entity') {
                return {
                    handled: true,
                    addressed,
                    actions: [{
                        type: 'gazeAttack',
                        mob: gaze.entity.name || 'hostile',
                        entity: gaze.entity,
                        ack: `Атакую ${ruLabel(gaze.entity.name || 'моба')} по твоему взгляду.`,
                    }],
                    scriptOnly: Boolean(options.scriptOnly),
                };
            }
        }
        if (/^(?:иди|беги|встань)\s+(?:туда\s+)?(?:куда\s+(?:я\s+)?смотрю|на\s+эту\s+точку|сюда\s+под\s+прицел)$/u.test(lowImmediate)) {
            const gaze = resolvePlayerGazeTarget(options.bot, sender, 24);
            if (gaze?.pos) {
                return {
                    handled: true,
                    addressed,
                    actions: [{
                        type: 'command',
                        cmd: `!goToCoordinates(${gaze.pos.x}, ${gaze.pos.y}, ${gaze.pos.z}, 1)`,
                        ack: `Иду в точку по твоему взгляду [${gaze.pos.x}, ${gaze.pos.y}, ${gaze.pos.z}].`,
                    }],
                    scriptOnly: Boolean(options.scriptOnly),
                };
            }
        }
    }

    // 0.4. Проверка выученных фраз и макросов в GlobalBrain (с защитой от циклов, глубиной <= 2, не перебиваем прямые вопросы)
    const aliasDepth = Number(options._aliasDepth || 0);
    const aliasVisited = options._aliasVisited instanceof Set ? options._aliasVisited : new Set();
    const isDirectQuestion = INV_HAS_RE.test(lowImmediate) || WHY_RE.test(lowImmediate);
    if (!isDirectQuestion && aliasDepth < 2 && brain) {
        const normCur = normalizePhraseTemplate(text).normPattern;
        if (!normCur || !aliasVisited.has(normCur)) {
            const nextVisited = new Set(aliasVisited);
            if (normCur) nextVisited.add(normCur);
            const aliasHit = brain.matchAlias(text, { maxDepth: 2 - aliasDepth, visited: new Set(aliasVisited) });
            if (aliasHit?.rewriteText) {
                const normRewrite = normalizePhraseTemplate(aliasHit.rewriteText).normPattern;
                if (normRewrite && !nextVisited.has(normRewrite)) {
                    nextVisited.add(normRewrite);
                    getDecisionLogger(options.agent || options.bot).thought('alias_matched', { raw: text, rewrite: aliasHit.rewriteText });
                    const resolvedAlias = parseHorizonCommand(aliasHit.rewriteText, sender, botName, {
                        ...options,
                        _fromAlias: true,
                        _aliasDepth: aliasDepth + 1,
                        _aliasVisited: nextVisited,
                    });
                    if (resolvedAlias.handled) {
                        return { ...resolvedAlias, addressed: addressed || resolvedAlias.addressed };
                    }
                }
            }
        }
    }

    // Условные циклы («пока не»), правила («если/когда ..., то ...») и периодические задачи («каждые N ...»)
    const trigRole = getPlayerRole(options.agent || options.bot, sender);
    const trigRes = parseTriggerOrLoopCommand(text, sender, options.bot || null, options.agent || null, {
        role: trigRole,
        parseSingle: parseSingleHorizonCommand,
        countItem: countItemInInventory,
        executePeriodic: (a, s, m, o) => executeHorizonCommand(a, s, m, o),
    });
    if (trigRes?.handled) {
        return {
            handled: true,
            addressed,
            actions: trigRes.actions,
            scriptOnly: Boolean(options.scriptOnly),
        };
    }

    const allParts = splitChain(text);
    const MAX_CHAIN_ACTIONS = 8;
    const chainTruncated = allParts.length > MAX_CHAIN_ACTIONS;
    const parts = chainTruncated ? allParts.slice(0, MAX_CHAIN_ACTIONS) : allParts;
    const botRef = options.bot || options.agent?.bot || null;
    const onlinePlayersCount = botRef?.players
        ? Object.keys(botRef.players).filter(u => u && u !== (botRef.username || botName)).length
        : 0;
    const isMultiplayerChat = onlinePlayersCount >= 2 || (options.agent?.serverProxy?.getNumOtherAgents?.() > 0);
    const allowLearnFromSender = isOwner && (!isMultiplayerChat || addressed || Boolean(options.isWhisper));

    const actions = [];
    for (const part of parts) {
        const parsed = parseSingleHorizonCommand(part, sender, options.bot || null);
        if (!parsed) {
            const looksLikeQuestion = /\?\s*$/.test(text) || /^(?:почему|зачем|отчего|у\s+тебя\s+есть|есть\s+ли|имеется)\b/u.test(lowImmediate);
            if (!options._fromAlias && allowLearnFromSender && !looksLikeQuestion && !/^\d+$/.test(lowImmediate) && text.length >= 3) {
                pendingFailedUtterances.set(pendingKey, {
                    rawText: text,
                    normKey: normalizePhraseTemplate(text).normPattern,
                    sender,
                    at: Date.now(),
                    expiresAt: Date.now() + 14_000,
                });
            }
            return {
                handled: false,
                addressed,
                actions: [],
                suggestion: suggestClosestCommands(text),
                scriptOnly: Boolean(options.scriptOnly),
            };
        }
        // Автоподстановка привычек игрока (Habit Tracking) при отсутствии явного числа
        if (parsed.type === 'askCount' && brain) {
            const autoCount = brain.getAutoHabitCount(sender, parsed.block);
            if (autoCount > 0) {
                getDecisionLogger(options.agent || options.bot).thought('habit_count_applied', { sender, block: parsed.block, count: autoCount });
                actions.push({
                    type: parsed.actionType,
                    block: parsed.block,
                    count: autoCount,
                    sender: parsed.sender || sender,
                    ack: `Как обычно, добываю ${ruLabel(parsed.block)} (${autoCount} шт.)!`,
                });
                continue;
            }
        }
        if (parsed.type === 'opDialog' && parsed.dialog?.kind === 'give_mode' && parsed.dialog.count && brain) {
            const autoMode = brain.getAutoGiveMode(sender);
            if (autoMode === 'console') {
                const vanillaId = toVanillaGiveItemId(parsed.dialog.item);
                actions.push({
                    type: 'serverCmd',
                    command: `/give ${parsed.dialog.target} minecraft:${vanillaId} ${parsed.dialog.count}`,
                    ack: `Как обычно, выдаю ${ruLabel(parsed.dialog.item)} (${parsed.dialog.count} шт.) через консоль.`,
                });
                continue;
            }
            if (autoMode === 'mine') {
                actions.push({
                    type: 'collectAndDeliver',
                    block: parsed.dialog.item,
                    count: parsed.dialog.count,
                    sender: parsed.dialog.target,
                    ack: `Как обычно, добываю и несу ${ruLabel(parsed.dialog.item)} (${parsed.dialog.count} шт.)!`,
                });
                continue;
            }
        }
        actions.push(parsed);
    }

    // Learning by Correction: если хозяин в течение 25 с исправил непонятную фразу на валидную команду
    if (!options._fromAlias && allowLearnFromSender && brain && actions.length > 0 &&
        !actions.every(a => ['reply', 'suggest', 'taskStatus', 'debugStatus', 'stopAll'].includes(a.type))) {
        const prevFailed = pendingFailedUtterances.get(pendingKey);
        pendingFailedUtterances.delete(pendingKey);
        if (prevFailed && (Date.now() - prevFailed.at) <= 14_000 && prevFailed.rawText !== text && isPlausibleCorrection(prevFailed.rawText, text)) {
            brain.recordAlias(prevFailed.rawText, text, { source: 'correction' });
            getDecisionLogger(options.agent || options.bot).thought('learned_correction', { from: prevFailed.rawText, to: text });
        }
    }

    // Если пришла новая полноценная команда — старые ожидающие диалоги сбрасываем
    if (pending && !actions.some(a => a.type === 'askCount' || a.type === 'askMoveAwayDist' || a.type === 'askRadius')) {
        pendingQuestions.delete(pendingKey);
    }
    if (pendingOp && !actions.some(a => a.type === 'opDialog')) {
        pendingOpDialogs.delete(pendingKey);
    }
    if (pendingEquip && !actions.some(a => a.type === 'askEquipFromInventory')) {
        pendingEquipChoices.delete(pendingKey);
    }
    if (!actions.some(a => a.type === 'craftSmart' || a.type === 'craftSmartForce')) {
        pendingCraftRequests.delete(pendingKey);
    }

    return {
        handled: actions.length > 0,
        addressed,
        actions,
        chainTruncated,
        scriptOnly: Boolean(options.scriptOnly),
    };
}

/**
 * Извлекает только русскоязычные осмысленные сообщения из вывода ActionManager (отсекая английские технические логи).
 */
function extractCleanRussianFeedback(rawResult) {
    if (!rawResult || typeof rawResult !== 'string') return '';
    const lines = rawResult
        .replace(/^Action output:\s*/i, '')
        .split('\n')
        .map(l => l.trim())
        .filter(line => line && /[а-яё]/i.test(line) && !/^Code output:/i.test(line));
    if (lines.length === 0) return '';
    return lines[lines.length - 1];
}

const NON_INTERRUPTING_TYPES = new Set([
    'reply',
    'suggest',
    'summary',
    'lookAround',
    'inventoryCountQuery',
    'savedPlaces',
    'worldChestQuery',
    'taskStatus',
    'debugStatus',
    'playerDeathCoords',
    'toggleCombatAura',
    'toggleUtilityAI',
    'toggleIdlePersona',
    'inventoryHasQuery',
    'durabilityQuery',
    'whyQuery',
    'worldMetaQuery',
    'sessionReportQuery',
    'askCount',
    'askRadius',
    'askMoveAwayDist',
    'registerRule',
    'registerPeriodic',
    'clearRules',
    'askEquipFromInventory',
    'opDialog',
    'sosResupply',
    'mineLastFound',
]);

// Legacy-фоллбэк ТОЛЬКО когда agent._horizonLastSkillResult не выставлен (например, в старых unit-тестах с ручным моком runAction)
const LEGACY_FAILURE_FEEDBACK_RE = /^(?:Не удалось|Не могу|Не вижу|Не смог|У меня нет|У меня в инвентаре нет|В радиусе|Для постройки|Координаты последней|Рядом нет сундука|Рядом не найден|Рядом враг|Сейчас день|Свободной кровати|Нет прав|Сервер запретил|Игрок «|Команда отклонена|Другого|Поискал вокруг|Древние обломки встречаются)/u;

function resolveExecutionOutcome(agent, rawRes, cleanRu) {
    const sr = agent?._horizonLastSkillResult;
    if (sr && typeof sr === 'object' && typeof sr.ok === 'boolean') {
        return {
            failed: !sr.ok,
            skillResult: makeSkillResult(sr),
        };
    }
    const rawFailed = (rawRes && typeof rawRes === 'object' && (rawRes.ok === false || rawRes.success === false || rawRes.status === 'cancelled' || rawRes.status === 'failed'))
        || (typeof rawRes === 'string' && !cleanRu && /\b(?:cancelled|interrupted|timed?\s*out|unavailable|requires \d|unknown command|failed|error)\b/i.test(rawRes));
    const failed = Boolean(rawFailed || LEGACY_FAILURE_FEEDBACK_RE.test(cleanRu));
    return {
        failed,
        skillResult: null,
    };
}

function countItemInInventory(bot, item) {
    if (!bot?.inventory?.items || !item) return 0;
    const cands = getDropCandidatesForBlock(item);
    const seenObjs = new Set();
    let total = 0;
    for (const cand of cands) {
        for (const stack of findMatchingInventoryItems(bot, cand)) {
            if (seenObjs.has(stack)) continue;
            seenObjs.add(stack);
            total += Number(stack.count) || 0;
        }
    }
    if (total === 0) {
        for (const stack of findMatchingInventoryItems(bot, item)) {
            if (seenObjs.has(stack)) continue;
            seenObjs.add(stack);
            total += Number(stack.count) || 0;
        }
    }
    return total;
}

function formatInventoryItemCount(bot, item) {
    const prog = bot?._horizonMiningProgress;
    if (!item) {
        if (prog && prog.goal > 0) {
            const invCount = countItemInInventory(bot, prog.block);
            const rem = Math.max(0, prog.goal - prog.collected);
            return `По текущей задаче (${prog.label}) добыто ${prog.collected}/${prog.goal}, осталось ${rem} шт. (в инвентаре: ${invCount} шт.).`;
        }
        return formatInventorySummary(bot);
    }
    const total = countItemInInventory(bot, item);
    const stacks = Math.floor(total / 64);
    const rem = total % 64;
    const stackDesc = stacks > 0
        ? ` (${stacks} стак.${rem > 0 ? ` и ${rem} шт.` : ''})`
        : '';
    const label = ruLabel(item);
    let progressNote = '';
    if (prog && prog.goal > 0) {
        const progCands = getDropCandidatesForBlock(prog.block);
        const qCands = getDropCandidatesForBlock(item);
        if (prog.block === item || progCands.some(c => qCands.includes(c))) {
            progressNote = ` По текущей задаче добыто ${prog.collected}/${prog.goal}.`;
        }
    }
    return `В инвентаре: ${label} — ${total} шт.${stackDesc}.${progressNote}`;
}

function buildFiniteTaskDescriptor(action, cmd, ackText, taskNumber, bot) {
    const isMining = action.type === 'collectSmart' || action.type === 'collectAndDeliver' || action.type === 'collectAndStore';
    return {
        id: taskNumber || 1,
        type: action.type,
        cmd,
        label: ackText || cmd,
        block: isMining ? action.block : null,
        sender: action.sender || null,
        targetCount: isMining ? Number(action.count) || 1 : null,
        initialHave: isMining && action.block ? countItemInInventory(bot, action.block) : 0,
        sourceAction: { ...action },
    };
}

function rebuildResumedFiniteCmd(task) {
    const rem = task.remainingCount ?? task.targetCount;
    if (task.type === 'collectSmart' && task.block && rem) {
        return `!collectSmart("${escapeCmdArg(task.block)}", ${rem})`;
    }
    if (task.type === 'collectAndDeliver' && task.block && rem) {
        return `!collectAndDeliver("${escapeCmdArg(task.sender || '')}", "${escapeCmdArg(task.block)}", ${rem})`;
    }
    if (task.type === 'collectAndStore' && task.block && rem) {
        return `!collectAndStore("${escapeCmdArg(task.block)}", ${rem}, "${escapeCmdArg(task.sender || '')}")`;
    }
    if (task.bridgeRemaining > 0 && task.cmd?.startsWith('!buildBridge')) {
        return `!buildBridge(${task.bridgeRemaining})`;
    }
    return task.cmd;
}

async function resumeSuspendedOrStanding(agent, finishedId, wasFailed, state, expectedGen) {
    if (state.gen !== expectedGen) return;
    if (state.suspendedFiniteTasks.length > 0) {
        const prevFinite = state.suspendedFiniteTasks.pop();
        if (prevFinite.excavateCheckpoint && agent?.bot) {
            agent.bot._horizonExcavateCheckpoint = prevFinite.excavateCheckpoint;
        }
        if (prevFinite.cmd?.startsWith('!goToCoordinates') && agent?.bot?.entity?.position) {
            const m = prevFinite.cmd.match(/!goToCoordinates\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*\)/);
            if (m) {
                const dist = Math.hypot(
                    agent.bot.entity.position.x - Number(m[1]),
                    agent.bot.entity.position.y - Number(m[2]),
                    agent.bot.entity.position.z - Number(m[3])
                );
                if (dist <= Number(m[4]) + 0.8) {
                    await resumeSuspendedOrStanding(agent, finishedId, wasFailed, state, expectedGen);
                    return;
                }
            }
        }
        const cmd = rebuildResumedFiniteCmd(prevFinite);
        const prefix = finishedId
            ? (wasFailed ? `Задача ${finishedId} не выполнена — ` : `Задача ${finishedId} выполнена! `)
            : '';
        agent.openChat(`${prefix}Возвращаюсь к задаче ${prevFinite.id}: ${prevFinite.label.replace(/\.+$/, '')}.`);
        const resumedDesc = {
            ...prevFinite,
            cmd,
            targetCount: prevFinite.remainingCount ?? prevFinite.targetCount,
            initialHave: prevFinite.block ? countItemInInventory(agent.bot, prevFinite.block) : 0,
        };
        state.activeFiniteTask = resumedDesc;
        state.activeFiniteLabel = prevFinite.label;
        let res = null;
        if (agent) agent._horizonLastSkillResult = null;
        try {
            res = await executeCommand(agent, cmd);
        } finally {
            if (state.gen === expectedGen) {
                state.activeFiniteTask = null;
                state.activeFiniteLabel = null;
            }
        }
        if (state.gen !== expectedGen) return;
        const cleanRu = extractCleanRussianFeedback(res);
        if (cleanRu) agent.openChat(cleanRu);
        const { failed: nextFailed } = resolveExecutionOutcome(agent, res, cleanRu);
        await resumeSuspendedOrStanding(agent, prevFinite.id, nextFailed, state, expectedGen);
        return;
    }

    if (state.standingTask) {
        const prefix = finishedId
            ? (wasFailed ? `Задача ${finishedId} не выполнена — ` : `Задача ${finishedId} выполнена! `)
            : '';
        agent.openChat(`${prefix}Возвращаюсь к задаче ${state.standingTask.id}: ${state.standingTask.label}.`);
        Promise.resolve(executeCommand(agent, state.standingTask.cmd)).catch(err => {
            console.warn('[Horizon] Resume standing task error:', err?.message || err);
        });
    } else if (!state.stayPinned && Boolean(agent?._enableAutoFollowDefault || settings.horizon_mode)) {
        const owner = agent?._horizonOwner || agent?._horizonLastSender || null;
        if (owner && owner !== agent?.name && (agent?._enableAutoFollowDefault || agent?.bot?.players?.[owner]?.entity)) {
            state.standingTask = {
                id: 1,
                cmd: `!followPlayer("${escapeCmdArg(owner)}", 3)`,
                label: `следую за ${owner}`,
                sender: owner,
            };
            Promise.resolve(executeCommand(agent, state.standingTask.cmd)).catch(err => {
                console.warn('[Horizon] Auto-follow resume error:', err?.message || err);
            });
        }
    }
}

function formatTasksOverview(state) {
    const parts = [];
    parts.push(
        state.standingTask
            ? `Задача 1: ${state.standingTask.label}`
            : (state.pausedStandingTask ? `Задача 1 (на паузе): ${state.pausedStandingTask.label}` : 'Задача 1: нет')
    );
    for (const suspended of state.suspendedFiniteTasks) {
        const remNote = suspended.remainingCount ? ` (осталось ${suspended.remainingCount} шт.)` : '';
        parts.push(`Задача ${suspended.id} (приостановлена): ${suspended.label}${remNote}`);
    }
    if (state.activeFiniteTask) {
        parts.push(`Задача ${state.activeFiniteTask.id}: ${state.activeFiniteTask.label}`);
    } else if (state.activeFiniteLabel) {
        parts.push(`Текущая задача: ${state.activeFiniteLabel}`);
    } else {
        parts.push('Задача 2: нет');
    }
    return parts.join(' | ');
}

/**
 * Выполняет команду / цепочку команд, управляя вопросами о количестве и автовозвратом к прерванным задачам и Задаче 1!
 */
export async function executeHorizonCommand(agent, source, message, options = {}) {
    const botName = agent?.name || 'HorizonBot';
    const workingMem = getWorkingMemory(agent);
    const logger = getDecisionLogger(agent);
    if (agent) {
        agent._horizonRunCommand = (a, s, m, o) => executeHorizonCommand(a, s, m, o);
        agent._horizonSweepCaches = (ts) => sweepStaleHorizonCaches(agent, ts);
    }
    const pendingDeath = agent?._horizonPendingDeathTp;
    if (pendingDeath && Date.now() < pendingDeath.expiresAt &&
        (!pendingDeath.playerName || pendingDeath.playerName === source || source === agent?._horizonOwner)) {
        const cleanDeathAns = String(message || '').trim().toLowerCase().replace(/[.!?]+$/g, '');
        if (/^(?:да|ага|угу|давай|конечно|тп|телепорт(?:ируй)?|верни)$/u.test(cleanDeathAns)) {
            const deathRole = getPlayerRole(agent, source);
            if (deathRole === ROLES.GUEST) {
                const denied = 'Телепортация доступна только хозяину и союзникам.';
                agent?.openChat?.(denied);
                return { handled: true, addressed: true, aclDenied: true, actions: [], summaryRu: denied };
            }
            agent._horizonPendingDeathTp = null;
            pendingOpDialogs.delete(`${botName}:${pendingDeath.playerName || source}`);
            const tpTarget = pendingDeath.playerName || source;
            const dp = pendingDeath.pos;
            const tpCmd = `/tp ${tpTarget} ${dp.x} ${dp.y} ${dp.z}`;
            const slashRes = typeof agent._runServerSlash === 'function'
                ? await agent._runServerSlash(tpCmd).catch(() => null)
                : await runServerSlashCommand(agent.bot, tpCmd, { sender: source }).catch(() => null);
            const ok = slashRes ? slashRes.ok !== false : false;
            const replyMsg = ok
                ? `Телепортировал ${tpTarget} на место смерти [${dp.x}, ${dp.y}, ${dp.z}].`
                : (slashRes?.message || 'Не удалось телепортировать (нет прав читов на сервере).');
            agent?.openChat?.(replyMsg);
            return { handled: true, addressed: true, actions: ok ? [{ type: 'serverCmd', command: tpCmd }] : [], summaryRu: replyMsg, slashRes };
        }
        if (/^(?:нет|не\s+надо|не|отмена)$/u.test(cleanDeathAns)) {
            agent._horizonPendingDeathTp = null;
            pendingOpDialogs.delete(`${botName}:${pendingDeath.playerName || source}`);
            const cancelMsg = 'Окей, оставляю тебя на текущем месте.';
            agent?.openChat?.(cancelMsg);
            return { handled: true, addressed: true, actions: [], summaryRu: cancelMsg };
        }
    }
    const parsed = parseHorizonCommand(message, source, botName, {
        ...options,
        agent,
        bot: agent?.bot || options.bot,
        workingMemory: workingMem,
    });
    if (parsed.handled && Array.isArray(parsed.actions) && !parsed.actions.some(a => a.type === 'opDialog' || a.type === 'askCount' || a.type === 'shelterGiveAndBuild')) {
        const pk = `${botName}:${source}`;
        if (pendingOpDialogs.has(pk)) pendingOpDialogs.delete(pk);
        if (agent?.bot?._horizonLastShelterNeed) agent.bot._horizonLastShelterNeed = null;
        if (agent?.bot?._horizonPendingHelpOffer) agent.bot._horizonPendingHelpOffer = null;
    }

    const senderRole = getPlayerRole(agent, source);
    const botPlayers = agent?.bot?.players || options.bot?.players || {};
    const mpCount = Object.keys(botPlayers).filter(n => n && n !== botName).length;
    const isUnaddressedMpChat = mpCount >= 2 && !parsed.addressed && !options.isWhisper;
    const canUseGroq = options.horizonMode !== false && options.scriptOnly !== true && options.disableGroq !== true && senderRole !== ROLES.GUEST && !isUnaddressedMpChat && (
        typeof options.groqFetcher === 'function' ||
        (!process.env.NODE_TEST_CONTEXT && process.env.NODE_ENV !== 'test' && hasGroqConfigured())
    );

    // 0.7. Перехват ответа игрока на последнее предложение бота (поставить кровать / осветить факелами / построить укрытие и т.д.)
    const pendingOffer = agent?._horizonPendingOffer;
    if (pendingOffer && Date.now() < pendingOffer.expiresAt && !parsed.handled) {
        const lowOfferAns = normalizeRu(message);
        const isAgreeOffer = /^(?:да|ага|угу|ок|окей|давай|го|погнали|конечно|хочу|ставь|поста?в[ьи]|строй|построй|освет[иь]|освещай|факел\p{L}*|лож\p{L}*|спим|пошли|делай|сделай)(?:\s+(?:кроват\p{L}*|факел\p{L}*|укрыт\p{L}*|дом|спат\p{L}*))?$/u.test(lowOfferAns);
        const isDeclineOffer = /^(?:нет|неа|не\s*хочу|нехочу|незочу|не\s*надо|ненадо|потом|не\s*сейчас|отстань|не\s*нужно)$/u.test(lowOfferAns);
        if (isAgreeOffer) {
            agent._horizonPendingOffer = null;
            const chosenCmd = (pendingOffer.altCmd && /(?:факел|освет)/u.test(lowOfferAns))
                ? pendingOffer.altCmd
                : pendingOffer.cmd;
            const ackText = `Принял — выполняю: ${pendingOffer.label}!`;
            agent?.openChat?.(ackText);
            recordCompanionChatTurn(agent, 'user', message);
            recordCompanionChatTurn(agent, 'assistant', ackText);
            const execRes = await executeCommand(agent, chosenCmd);
            const cleanOut = extractCleanRussianFeedback(execRes);
            if (cleanOut) agent?.openChat?.(cleanOut);
            return { ...parsed, handled: true, summaryRu: cleanOut || ackText, executedOfferCmd: chosenCmd };
        }
        if (isDeclineOffer) {
            agent._horizonPendingOffer = null;
            const declineReply = 'окей, тогда не будем — если что понадобится, просто скажи)';
            agent?.openChat?.(declineReply);
            recordCompanionChatTurn(agent, 'user', message);
            recordCompanionChatTurn(agent, 'assistant', declineReply);
            return { ...parsed, handled: true, summaryRu: declineReply };
        }
    }

    // Разговорные приветствия/«как дела» при активном ИИ отправляем в живой диалог вместо роботизированной заглушки
    const isCasualGreeting = Boolean(
        parsed.handled && canUseGroq &&
        parsed.actions?.length === 1 && parsed.actions[0]?.type === 'reply' &&
        /^(?:привет|здарова|ку|хай|здорово|добрый день|hi|hello|че|чё|что|ау|ты тут|живой|как дела|кто ты)$/iu.test(normalizeRu(message))
    );

    if (!parsed.handled || isCasualGreeting || (parsed.actions?.length > 0 && parsed.actions.every(a => a.type === 'suggest') && canUseGroq)) {
        // В режиме Horizon: сначала пробуем Groq-компаньона (если ключ настроен), иначе локальный dialogue_brain / подсказку!
        if (options.horizonMode !== false && !isUnaddressedMpChat) {
            if (canUseGroq) {
                const preGroqGen = getTaskState(agent).gen;
                const groqRes = await askGroqCompanion(message, {
                    agent,
                    sender: source,
                    fetchImpl: options.groqFetcher || null,
                });
                if (groqRes) {
                    const liveState = getTaskState(agent);
                    if (liveState.gen !== preGroqGen) {
                        return { ...parsed, handled: true, summaryRu: '', groqUsed: true, groqStale: true };
                    }
                    if (groqRes.reply) agent?.openChat?.(groqRes.reply);
                    let execCmd = null;
                    if (groqRes.cmd) {
                        agent._horizonPendingOffer = null;
                        const isPrivilegedGroq = /^!(?:serverCmd|stop|clearBlocksNearby)\b/.test(groqRes.cmd);
                        const permCheck = isPrivilegedGroq && senderRole !== ROLES.OWNER
                            ? { allowed: false }
                            : checkActionPermissions(agent, source, [{ type: 'command', cmd: groqRes.cmd }], liveState, true);
                        if (permCheck.allowed) {
                            execCmd = groqRes.cmd;
                            if (/^!(?:followPlayer|guardPlayer)\b/.test(execCmd)) {
                                liveState.gen++;
                                liveState.stayPinned = false;
                                liveState.standingTask = {
                                    id: 1,
                                    cmd: execCmd,
                                    label: execCmd.startsWith('!guardPlayer') ? `охраняю ${source}` : `следую за ${source}`,
                                    sender: source,
                                };
                            } else if (execCmd === '!stop') {
                                liveState.gen++;
                                liveState.standingTask = null;
                                liveState.pausedStandingTask = null;
                                liveState.activeFiniteTask = null;
                                liveState.activeFiniteLabel = null;
                            }
                            Promise.resolve(executeCommand(agent, execCmd)).then((cmdOut) => {
                                const fb = extractCleanRussianFeedback(cmdOut);
                                if (fb) agent?.openChat?.(fb);
                            }).catch(err => {
                                console.warn('[HorizonGroq] cmd error:', err?.message || err);
                            });
                        }
                    } else if (groqRes.reply) {
                        const detectedOffer = extractOfferFromCompanionText(groqRes.reply, agent?.bot || options.bot, source);
                        if (detectedOffer) {
                            agent._horizonPendingOffer = detectedOffer;
                        }
                    }
                    return {
                        ...parsed,
                        handled: true,
                        summaryRu: groqRes.reply || execCmd || '',
                        groqUsed: true,
                        groqCmd: execCmd,
                    };
                }
            }
            if (!parsed.handled && senderRole !== ROLES.GUEST) {
                const smartDialogue = generateSmartDialogueReply(message, { agent, bot: agent?.bot || options.bot, sender: source, skipLearn: canUseGroq });
                const replyText = smartDialogue || parsed.suggestion || suggestClosestCommands(message);
                agent?.openChat?.(replyText);
                return { ...parsed, handled: true, summaryRu: replyText, isStatusSpam: !smartDialogue };
            }
        }
        if (!parsed.handled) return parsed;
    }

    // Склеиваем несколько фоновых standing-команд в одной фразе ("иди за мной и защищай меня" -> один guardPlayer!)
    const standingActions = parsed.actions.filter(a => a.type === 'standing');
    let executionActions = parsed.actions;
    if (standingActions.length > 1) {
        const strongest = standingActions.find(a => a.cmd.startsWith('!guardPlayer')) || standingActions[standingActions.length - 1];
        let kept = false;
        executionActions = parsed.actions.filter(a => {
            if (a.type !== 'standing') return true;
            if (!kept && a === strongest) {
                kept = true;
                return true;
            }
            return false;
        });
    }

    const state = getTaskState(agent);
    const pendingKey = `${botName}:${source}`;

    // ACL-проверка прав доступа (owner | ally | guest)
    const perm = checkActionPermissions(agent, source, executionActions, state, parsed.addressed);
    if (!perm.allowed) {
        logger.log('acl_denied', { sender: source, role: perm.role, reason: perm.reason, message: String(message).slice(0, 100) });
        if (!perm.silent && perm.reply) {
            agent?.openChat?.(perm.reply);
        }
        return { ...parsed, handled: true, aclDenied: true, summaryRu: perm.reply || '', isStatusSpam: true };
    }
    if (parsed.chainTruncated) {
        agent?.openChat?.('Цепочка слишком длинная — выполняю первые 8 команд.');
    }
    logger.log('command_parsed', { sender: source, role: perm.role, types: executionActions.map(a => a.type) });

    // Не-прерывающие запросы и уточняющие вопросы ("сколько добыл", "что делаешь", "дебаг") НЕ сбрасывают текущую задачу!
    if (executionActions.every(a => NON_INTERRUPTING_TYPES.has(a.type))) {
        for (const action of executionActions) {
            if (action.type === 'reply' || action.type === 'suggest') {
                agent.openChat(action.text);
            } else if (action.type === 'summary') {
                agent.openChat(formatInventorySummary(agent.bot));
            } else if (action.type === 'lookAround') {
                agent.openChat(lookAroundSummary(agent.bot));
            } else if (action.type === 'inventoryCountQuery') {
                agent.openChat(formatInventoryItemCount(agent.bot, action.item));
            } else if (action.type === 'savedPlaces') {
                agent.openChat(formatSavedPlaces(agent.memory_bank));
            } else if (action.type === 'worldChestQuery') {
                const wm = getWorldMemory(agent.bot || agent);
                const reply = wm.describeItemLocations(action.item, getDimensionName(agent.bot), agent.bot?.entity?.position || null);
                agent.openChat(reply);
                parsed.summaryRu = reply;
            } else if (action.type === 'taskStatus') {
                agent.openChat(formatTasksOverview(state));
            } else if (action.type === 'debugStatus') {
                const wm = getWorldMemory(agent.bot || agent);
                const dbg = formatDebugSummary(agent, state, wm, logger);
                agent.openChat(dbg);
                parsed.summaryRu = dbg;
            } else if (action.type === 'playerDeathCoords') {
                const who = action.sender || source;
                const pos = agent?._playerDeaths?.[who] || agent?._playerLastPos?.get?.(who) || agent?._playerLastPos?.[who];
                if (pos) {
                    agent.openChat(`Координаты смерти ${who}: [${Math.round(pos.x)}, ${Math.round(pos.y)}, ${Math.round(pos.z)}].`);
                } else {
                    agent.openChat(`Я не зафиксировал координаты смерти ${who}.`);
                }
            } else if (action.type === 'toggleCombatAura') {
                agent._horizonCombatAura = Boolean(action.enabled);
                agent.openChat(action.enabled
                    ? 'Боевая 360° PvE-аура (с критами в падении) включена.'
                    : 'Боевая PvE-аура выключена.');
            } else if (action.type === 'toggleUtilityAI') {
                agent._horizonUtilityDisabled = !action.enabled;
                const msgU = action.enabled
                    ? 'Ненавязчивая инициатива (Utility AI) включена.'
                    : 'Ненавязчивая инициатива (Utility AI) выключена.';
                agent.openChat(msgU);
                parsed.summaryRu = msgU;
            } else if (action.type === 'inventoryHasQuery') {
                const ansH = answerInventoryHas(agent.bot, action.item, action.rawItem);
                agent.openChat(ansH);
                parsed.summaryRu = ansH;
            } else if (action.type === 'durabilityQuery') {
                const ansD = formatDurabilityReport(agent.bot, action.category);
                agent.openChat(ansD);
                parsed.summaryRu = ansD;
            } else if (action.type === 'whyQuery') {
                const ansW = answerWhyQuestion(agent, action.text, state);
                agent.openChat(ansW);
                parsed.summaryRu = ansW;
            } else if (action.type === 'sosResupply') {
                const sosRes = await resolveSosBunkerResupply(agent, {
                    noOp: Boolean(agent._noOp || agent.bot?._horizonSosPending?.noOp),
                    runSlash: (cmd) => agent._runServerSlash ? agent._runServerSlash(cmd) : runServerSlashCommand(agent.bot, cmd, { sender: source }),
                });
                agent.openChat(sosRes.message);
                parsed.summaryRu = sosRes.message;
                if (sosRes.ok && state.suspendedFiniteTasks.length > 0) {
                    Promise.resolve(resumeSuspendedOrStanding(agent, null, false, state, state.gen)).catch(() => {});
                }
            } else if (action.type === 'toggleIdlePersona') {
                agent._horizonIdlePersonaDisabled = !action.enabled;
                const msgP = action.enabled
                    ? 'Принял, веду себя свободно!'
                    : 'Хорошо, стою смирно и не отвлекаю.';
                agent.openChat(msgP);
                parsed.summaryRu = msgP;
            } else if (action.type === 'registerRule') {
                const st = getTriggerState(agent);
                st.rules.push(action.rule);
                agent.openChat(action.ack);
                parsed.summaryRu = action.ack;
            } else if (action.type === 'clearRules') {
                clearTriggerTimers(agent, { clearRules: true });
                agent.openChat(action.ack);
                parsed.summaryRu = action.ack;
            } else if (action.type === 'registerPeriodic') {
                const st = getTriggerState(agent);
                if (typeof action.schedulePeriodic === 'function') {
                    action.schedulePeriodic(action.intervalMs, action.actionText, action.sender, action.intervalLabel);
                } else if (agent && typeof action.executePeriodic === 'function') {
                    const handle = setInterval(() => {
                        if (isBotBusyForBackgroundAction(agent)) return;
                        agent._horizonBgMutex = true;
                        Promise.resolve().then(() => action.executePeriodic(agent, action.sender, action.actionText, { fromTrigger: true }))
                            .catch(() => {})
                            .finally(() => { agent._horizonBgMutex = false; });
                    }, action.intervalMs);
                    handle.unref?.();
                    st.intervals.add(handle);
                    st.periodicMeta.push({ intervalMs: action.intervalMs, intervalLabel: action.intervalLabel, actionText: action.actionText, sender: action.sender });
                }
                agent.openChat(action.ack);
                parsed.summaryRu = action.ack;
            } else if (action.type === 'worldMetaQuery') {
                const wm = getWorldMemory(agent.bot || agent);
                let reply = '';
                if (action.op === 'rename') {
                    wm.renameCurrentWorld(action.label);
                    reply = `Назвал текущий мир (${wm.activeWorldId}): «${action.label}».`;
                } else if (action.op === 'list') {
                    const list = wm.listKnownWorlds();
                    reply = list.length
                        ? `Миры (${list.length}): ${list.map(w => `${w.active ? '*' : ''}${w.label || w.worldId}(сунд:${w.containersCount})`).join(', ')}`
                        : 'Пока сохранён только текущий мир.';
                } else {
                    const fp = agent.bot ? computeWorldFingerprint(agent.bot) : null;
                    const id = wm.activeWorldId || fp?.worldId || 'default';
                    reply = wm.data?.label
                        ? `Текущий мир: «${wm.data.label}» (id: ${id}).`
                        : `Текущий мир (WorldFingerprint): ${id}.`;
                }
                agent.openChat(reply);
                parsed.summaryRu = reply;
            } else if (action.type === 'sessionReportQuery') {
                const rep = await generateSessionReport(agent, { save: action.save });
                agent.openChat(rep.summaryRu);
                parsed.summaryRu = rep.summaryRu;
            } else if (action.type === 'askMoveAwayDist') {
                pendingQuestions.set(pendingKey, {
                    actionType: 'moveAwayFromPlayer',
                    sender: action.sender || source,
                    expiresAt: Date.now() + 180000,
                });
                agent.openChat('На сколько блоков отойти? Напиши число (например: 5 или 10).');
                return parsed;
            } else if (action.type === 'askRadius') {
                pendingQuestions.set(pendingKey, {
                    actionType: action.actionType,
                    target: action.target,
                    sender: action.sender || source,
                    expiresAt: Date.now() + 180000,
                });
                const lbl = ruLabel(action.target);
                const prompt = action.actionType === 'killAll'
                    ? `В каком радиусе (сколько блоков) убить всех (${lbl})? Напиши число (например: 20, 50 или 100).`
                    : action.actionType === 'searchEntity'
                        ? `В каком радиусе (сколько блоков) искать ${lbl}? Напиши число (например: 64, 128 или 256).`
                        : `В каком радиусе (сколько блоков) искать ${lbl}? Напиши число (например: 32, 64 или 128).`;
                agent.openChat(prompt);
                return parsed;
            } else if (action.type === 'askEquipFromInventory') {
                const rawItems = agent?.bot?.inventory?.items?.() || [];
                const uniqRu = [...new Set(rawItems.map(i => ruLabel(i.name)))];
                if (uniqRu.length === 0) {
                    agent.openChat('У меня пустой инвентарь, нечего взять в руку.');
                    return parsed;
                }
                pendingEquipChoices.set(pendingKey, {
                    hand: action.hand,
                    sender: action.sender || source,
                    expiresAt: Date.now() + 180000,
                });
                const handLabel = action.hand === 'off-hand' ? 'в левую руку' : 'в руку';
                agent.openChat(`У меня в инвентаре есть только эти предметы: ${uniqRu.slice(0, 10).join(', ')}. Что именно мне взять ${handLabel}?`);
                return parsed;
            } else if (action.type === 'opDialog') {
                pendingOpDialogs.set(pendingKey, {
                    ...action.dialog,
                    expiresAt: Date.now() + 180000,
                });
                agent.openChat(action.prompt);
                return parsed;
            } else if (action.type === 'mineLastFound') {
                const lastBlock = agent._horizonLastFoundBlock;
                if (!lastBlock) {
                    agent.openChat('Сначала напиши, что добыть (например: «добудь 5 алмазов»).');
                    return parsed;
                }
                pendingQuestions.set(pendingKey, {
                    actionType: 'collectSmart',
                    block: lastBlock,
                    sender: source,
                    expiresAt: Date.now() + 180000,
                });
                agent.openChat(`Сколько добыть (${ruLabel(lastBlock)})? Напиши число, например: 5 или 10.`);
                return parsed;
            } else if (action.type === 'askCount') {
                pendingQuestions.set(pendingKey, {
                    actionType: action.actionType,
                    block: action.block,
                    sender: action.sender,
                    expiresAt: Date.now() + 180000,
                });
                const verbDesc = action.actionType === 'collectAndStore'
                    ? 'добыть и сложить в сундук'
                    : (action.actionType === 'collectAndDeliver' ? 'добыть и скинуть' : 'добыть');
                agent.openChat(`Сколько ${verbDesc} (${ruLabel(action.block)})? Напиши число, например: 10 или стак.`);
                return parsed;
            }
        }
        const statusOnlyTypes = new Set(['taskStatus', 'debugStatus', 'inventoryHasQuery', 'durabilityQuery', 'whyQuery', 'summary', 'inventoryCountQuery', 'savedPlaces', 'worldChestQuery', 'lookAround']);
        parsed.isStatusSpam = executionActions.every(a => statusOnlyTypes.has(a.type));
        if (!parsed.summaryRu) {
            const firstReply = executionActions.find(a => a.type === 'reply' || a.type === 'suggest');
            parsed.summaryRu = firstReply?.text || '';
        }
        return parsed;
    }

    // Определяем, есть ли в пакете конечные (выполнимые до конца) задачи поверх активной фоновой/предыдущей конечной задачи
    const hasFiniteTask = executionActions.some(a =>
        !['reply', 'suggest', 'summary', 'lookAround', 'inventoryCountQuery', 'savedPlaces', 'worldChestQuery', 'askCount', 'askRadius', 'askMoveAwayDist', 'askEquipFromInventory', 'playerDeathCoords', 'toggleCombatAura', 'toggleUtilityAI', 'toggleIdlePersona', 'inventoryHasQuery', 'durabilityQuery', 'whyQuery', 'sosResupply', 'worldMetaQuery', 'sessionReportQuery', 'opDialog', 'standing', 'stopAll', 'taskStatus', 'pauseTask', 'resumeTask', 'cancelFinite'].includes(a.type)
    );
    if (agent) {
        agent._horizonLastCommandAt = Date.now();
    }
    const activeStandingBefore = state.standingTask ? { ...state.standingTask } : null;

    let interruptedPrevFinite = false;
    if (hasFiniteTask && state.activeFiniteTask) {
        const prev = state.activeFiniteTask;
        const isSameCmdRestart = Boolean(prev.cmd && executionActions.some(a => a.cmd === prev.cmd));
        const extra = {};
        if (prev.cmd?.startsWith('!excavateSpace') && agent?.bot?._horizonExcavateCheckpoint) {
            extra.excavateCheckpoint = {
                ...agent.bot._horizonExcavateCheckpoint,
                remainingKeys: [...(agent.bot._horizonExcavateCheckpoint.remainingKeys || [])],
            };
        }
        if (prev.cmd?.startsWith('!buildBridge') && agent?.bot?._horizonBridgeCheckpoint?.remainingLength > 0) {
            extra.bridgeRemaining = agent.bot._horizonBridgeCheckpoint.remainingLength;
        }
        if (!isSameCmdRestart) {
            if (prev.block && prev.targetCount > 0) {
                const prog = agent?.bot?._horizonMiningProgress;
                const gained = (prog && prog.block === prev.block)
                    ? Number(prog.collected) || 0
                    : Math.max(0, countItemInInventory(agent.bot, prev.block) - (prev.initialHave || 0));
                const remaining = prev.targetCount - gained;
                if (remaining > 0) {
                    state.suspendedFiniteTasks.push({ ...prev, ...extra, remainingCount: remaining });
                }
            } else {
                state.suspendedFiniteTasks.push({ ...prev, ...extra });
            }
        }
        state.activeFiniteTask = null;
        interruptedPrevFinite = true;
    }

    const myGen = ++state.gen;
    const hasBackground = Boolean(activeStandingBefore) || state.suspendedFiniteTasks.length > 0;
    const taskNumber = hasBackground && hasFiniteTask
        ? ((activeStandingBefore ? activeStandingBefore.id : 0) + state.suspendedFiniteTasks.length + 1)
        : null;

    // Временно отключаем встроенный 1-сек таймер resumeAction на время выполнения цепочки Задачи 2/3, чтобы они не подрались
    if (activeStandingBefore && hasFiniteTask) {
        agent?.actions?.cancelResume?.();
    }
    if (interruptedPrevFinite) {
        agent?.actions?.cancelResume?.();
        await agent?.actions?.stop?.();
    }

    let executedFinite = false;
    let lastCleanFeedback = '';
    let waitingCraftReply = false;
    let waitingEquipReply = false;
    let modeRetries = 0;

    let standingChangedInChain = false;
    try {
        for (let idx = 0; idx < executionActions.length; idx++) {
            if (state.gen !== myGen) break;
            const action = executionActions[idx];

            if (action.type === 'reply' || action.type === 'suggest') {
                agent.openChat(action.text);
                continue;
            }
            if (action.type === 'summary') {
                agent.openChat(formatInventorySummary(agent.bot));
                continue;
            }
            if (action.type === 'lookAround') {
                agent.openChat(lookAroundSummary(agent.bot));
                continue;
            }
            if (action.type === 'inventoryCountQuery') {
                agent.openChat(formatInventoryItemCount(agent.bot, action.item));
                continue;
            }
            if (action.type === 'savedPlaces') {
                agent.openChat(formatSavedPlaces(agent.memory_bank));
                continue;
            }
            if (action.type === 'worldChestQuery') {
                const wm = getWorldMemory(agent.bot || agent);
                agent.openChat(wm.describeItemLocations(action.item, getDimensionName(agent.bot), agent.bot?.entity?.position || null));
                continue;
            }
            if (action.type === 'playerDeathCoords') {
                const who = action.sender || source;
                const pos = agent?._playerDeaths?.[who] || agent?._playerLastPos?.get?.(who) || agent?._playerLastPos?.[who];
                if (pos) {
                    agent.openChat(`Координаты смерти ${who}: [${Math.round(pos.x)}, ${Math.round(pos.y)}, ${Math.round(pos.z)}].`);
                } else {
                    agent.openChat(`Я не зафиксировал координаты смерти ${who}.`);
                }
                continue;
            }
            if (action.type === 'toggleCombatAura') {
                agent._horizonCombatAura = Boolean(action.enabled);
                agent.openChat(action.enabled
                    ? 'Боевая 360° PvE-аура (с критами в падении) включена.'
                    : 'Боевая PvE-аура выключена.');
                continue;
            }
            if (action.type === 'askMoveAwayDist') {
                pendingQuestions.set(pendingKey, {
                    actionType: 'moveAwayFromPlayer',
                    sender: action.sender || source,
                    expiresAt: Date.now() + 180000,
                });
                agent.openChat('На сколько блоков отойти? Напиши число (например: 5 или 10).');
                return parsed;
            }
            if (action.type === 'askRadius') {
                pendingQuestions.set(pendingKey, {
                    actionType: action.actionType,
                    target: action.target,
                    sender: action.sender || source,
                    expiresAt: Date.now() + 180000,
                });
                const lbl = ruLabel(action.target);
                const prompt = action.actionType === 'killAll'
                    ? `В каком радиусе (сколько блоков) убить всех (${lbl})? Напиши число (например: 20, 50 или 100).`
                    : action.actionType === 'searchEntity'
                        ? `В каком радиусе (сколько блоков) искать ${lbl}? Напиши число (например: 64, 128 или 256).`
                        : `В каком радиусе (сколько блоков) искать ${lbl}? Напиши число (например: 32, 64 или 128).`;
                agent.openChat(prompt);
                return parsed;
            }
            if (action.type === 'askEquipFromInventory') {
                const rawItems = agent?.bot?.inventory?.items?.() || [];
                const uniqRu = [...new Set(rawItems.map(i => ruLabel(i.name)))];
                if (uniqRu.length === 0) {
                    agent.openChat('У меня пустой инвентарь, нечего взять в руку.');
                    return parsed;
                }
                pendingEquipChoices.set(pendingKey, {
                    hand: action.hand,
                    sender: action.sender || source,
                    expiresAt: Date.now() + 180000,
                });
                const handLabel = action.hand === 'off-hand' ? 'в левую руку' : 'в руку';
                agent.openChat(`У меня в инвентаре есть только эти предметы: ${uniqRu.slice(0, 10).join(', ')}. Что именно мне взять ${handLabel}?`);
                return parsed;
            }
            if (action.type === 'taskStatus') {
                agent.openChat(formatTasksOverview(state));
                continue;
            }
            if (action.type === 'pauseTask') {
                if (!state.standingTask) {
                    agent.openChat('Сейчас нет активной фоновой задачи для паузы.');
                    continue;
                }
                state.pausedStandingTask = { ...state.standingTask };
                state.standingTask = null;
                agent?.actions?.cancelResume?.();
                agent.legacyStopGeneration++;
                await executeCommand(agent, '!stop');
                agent.openChat(`Приостановил задачу 1 (${state.pausedStandingTask.label}). Напиши «продолжай», когда нужно вернуться.`);
                return parsed;
            }
            if (action.type === 'resumeTask') {
                if (!state.pausedStandingTask) {
                    agent.openChat('Нет приостановленной задачи.');
                    continue;
                }
                state.standingTask = { ...state.pausedStandingTask };
                state.pausedStandingTask = null;
                agent.openChat(`Возобновляю задачу 1: ${state.standingTask.label}.`);
                Promise.resolve(executeCommand(agent, state.standingTask.cmd)).catch(err => {
                    console.warn('[Horizon] Resume paused task error:', err?.message || err);
                });
                return parsed;
            }
            if (action.type === 'cancelFinite') {
                state.activeFiniteTask = null;
                state.activeFiniteLabel = null;
                state.suspendedFiniteTasks = [];
                agent?.actions?.cancelResume?.();
                agent.legacyStopGeneration++;
                await executeCommand(agent, '!stop');
                agent.openChat('Отменил текущую задачу.');
                if (activeStandingBefore) {
                    agent.openChat(`Возвращаюсь к задаче ${activeStandingBefore.id}: ${activeStandingBefore.label}.`);
                    Promise.resolve(executeCommand(agent, activeStandingBefore.cmd)).catch(() => {});
                }
                return parsed;
            }
            if (action.type === 'opDialog') {
                pendingOpDialogs.set(pendingKey, {
                    ...action.dialog,
                    expiresAt: Date.now() + 180000,
                });
                agent.openChat(action.prompt);
                return parsed;
            }
            if (action.type === 'shelterGiveAndBuild') {
                const matName = action.material || 'oak_planks';
                // Сначала подберём, если такие блоки уже валяются рядом на земле
                await pickupItems(agent.bot, matName, 12).catch(() => {});
                let haveNow = countBotShelterMaterial(agent.bot, matName);
                if (haveNow < 45) {
                    const need = Math.max(1, 80 - haveNow);
                    const slotsNeeded = Math.min(4, Math.max(2, Math.ceil(need / 64) + 1));
                    // Освобождаем место в инвентаре ДО /give, чтобы сервер не выбросил предметы на пол
                    await ensureInventorySpaceForMining(agent.bot, matName, {
                        minFreeSlots: slotsNeeded,
                        maxStacksToDrop: 6,
                    }).catch(() => {});
                    const vanillaId = toVanillaGiveItemId(matName);
                    const giveCmd = `/give ${botName} minecraft:${vanillaId} ${need}`;
                    const slashRes = typeof agent._runServerSlash === 'function'
                        ? await agent._runServerSlash(giveCmd).catch(() => null)
                        : await runServerSlashCommand(agent.bot, giveCmd, { sender: source }).catch(() => null);
                    if (!slashRes?.ok) {
                        agent.openChat('У меня нет прав OP для выдачи через консоль. Напиши «построй дом» и выбери «накопай», чтобы я добыл блоки сам.');
                        return parsed;
                    }
                    await new Promise(r => setTimeout(r, 400));
                    haveNow = countBotShelterMaterial(agent.bot, matName);
                    if (haveNow < 45) {
                        await ensureInventorySpaceForMining(agent.bot, matName, { minFreeSlots: 2, maxStacksToDrop: 6 }).catch(() => {});
                        await pickupItems(agent.bot, matName, 8).catch(() => {});
                        haveNow = countBotShelterMaterial(agent.bot, matName);
                    }
                    agent.openChat(`Выдал себе ${ruLabel(matName)} (в инвентаре ${haveNow} шт.), строю дом!`);
                } else {
                    agent.openChat(`Подобрал ${ruLabel(matName)} с земли (в инвентаре ${haveNow} шт.), строю дом!`);
                }
                action.cmd = `!buildShelter(${action.size || 5}, false, "${escapeCmdArg(matName)}")`;
            }
            if (action.type === 'mineLastFound') {
                const lastBlock = agent._horizonLastFoundBlock;
                if (!lastBlock) {
                    agent.openChat('Сначала напиши, что добыть (например: «добудь 5 алмазов»).');
                    return parsed;
                }
                pendingQuestions.set(pendingKey, {
                    actionType: 'collectSmart',
                    block: lastBlock,
                    sender: source,
                    expiresAt: Date.now() + 180000,
                });
                agent.openChat(`Сколько добыть (${ruLabel(lastBlock)})? Напиши число, например: 5 или 10.`);
                return parsed;
            }
            if (action.type === 'askCount') {
                pendingQuestions.set(pendingKey, {
                    actionType: action.actionType,
                    block: action.block,
                    sender: action.sender,
                    expiresAt: Date.now() + 180000,
                });
                const verbDesc = action.actionType === 'collectAndStore'
                    ? 'добыть и сложить в сундук'
                    : (action.actionType === 'collectAndDeliver' ? 'добыть и скинуть' : 'добыть');
                agent.openChat(`Сколько ${verbDesc} (${ruLabel(action.block)})? Напиши число, например: 10 или стак.`);
                return parsed;
            }
            if (action.type === 'stopAll') {
                const shouldResumeFollow = Boolean(
                    action.resumeFollow &&
                    !state.stayPinned &&
                    (agent?._enableAutoFollowDefault || settings.horizon_mode)
                );
                state.standingTask = null;
                state.pausedStandingTask = null;
                state.activeFiniteTask = null;
                state.activeFiniteLabel = null;
                state.suspendedFiniteTasks = [];
                clearTriggerTimers(agent, { clearRules: false });
                pendingQuestions.delete(pendingKey);
                pendingCraftRequests.delete(pendingKey);
                pendingOpDialogs.delete(pendingKey);
                pendingEquipChoices.delete(pendingKey);
                agent.agentSystem?.cancelTask?.();
                agent.legacyStopGeneration++;
                agent.openChat(shouldResumeFollow
                    ? 'Останавливаю задачу и продолжаю следовать за тобой.'
                    : (action.ack || 'Останавливаюсь.'));
                await executeCommand(agent, '!stop');
                if (shouldResumeFollow) {
                    const followTarget = agent?._horizonOwner || source;
                    if (followTarget && followTarget !== botName && (agent?._enableAutoFollowDefault || agent?.bot?.players?.[followTarget]?.entity)) {
                        const followCmd = `!followPlayer("${escapeCmdArg(followTarget)}", 3)`;
                        state.standingTask = {
                            id: 1,
                            cmd: followCmd,
                            label: `следовать за ${followTarget}`,
                            sender: followTarget,
                        };
                        Promise.resolve(executeCommand(agent, followCmd)).catch(() => {});
                    }
                }
                return parsed;
            }
            if (action.type === 'standing') {
                standingChangedInChain = true;
                if (agent) agent._horizonIdlePersonaDisabled = false;
                state.pausedStandingTask = null;
                state.stayPinned = String(action.cmd || '').startsWith('!stay');
                state.standingTask = {
                    id: 1,
                    cmd: action.cmd,
                    label: action.standingLabel,
                    sender: source,
                };
                agent.openChat(`Задача 1: ${action.ack}`);
                // Фоновая бесконечная задача запускается без блокировки очереди следующих сообщений чата!
                Promise.resolve(executeCommand(agent, action.cmd)).catch(err => {
                    console.warn('[Horizon] Standing task ended:', err?.message || err);
                });
                continue;
            }

            // Конечная задача (Задача 2 / 3 / цепочка действий)
            let cmd = action.cmd;
            let ackText = action.ack;
            if (action.type === 'collectSmart') {
                cmd = `!collectSmart("${escapeCmdArg(action.block)}", ${action.count})`;
            } else if (action.type === 'collectAndDeliver') {
                cmd = `!collectAndDeliver("${escapeCmdArg(action.sender)}", "${escapeCmdArg(action.block)}", ${action.count})`;
            } else if (action.type === 'collectAndStore') {
                cmd = `!collectAndStore("${escapeCmdArg(action.block)}", ${action.count}, "${escapeCmdArg(action.sender)}")`;
            } else if (action.type === 'waitPickupAndCraft') {
                cmd = `!waitPickupAndCraft("${escapeCmdArg(action.sender)}", "${escapeCmdArg(action.itemName)}", ${action.count})`;
            } else if (action.type === 'craftSmartForce') {
                cmd = `!craftSmart("${escapeCmdArg(action.itemName)}", ${action.count}, "${escapeCmdArg(action.sender)}", true)`;
            } else if (action.type === 'gazeDeposit') {
                if (agent.bot && action.pos) {
                    agent.bot._horizonTargetChestPos = action.pos;
                    workingMem.updateFocus({ lastChestPos: action.pos });
                }
                cmd = '!depositAll';
            } else if (action.type === 'gazeOpenChest') {
                if (agent.bot && action.pos) {
                    agent.bot._horizonTargetChestPos = action.pos;
                    workingMem.updateFocus({ lastChestPos: action.pos });
                    cmd = `!goToCoordinates(${Math.floor(action.pos.x)}, ${Math.floor(action.pos.y)}, ${Math.floor(action.pos.z)}, 2)`;
                }
            } else if (action.type === 'gazeAttack') {
                if (agent.bot && action.entity) {
                    agent.bot._horizonGazeTargetEntity = action.entity;
                }
                cmd = `!fightMobSmart("${escapeCmdArg(action.mob || 'hostile')}", 1, 12)`;
            } else if (action.type === 'serverCmd' || action.type === 'locateAndTp') {
                const escaped = escapeCmdArg(action.command || '', { allowSelectorBang: true, maxLen: 240 });
                cmd = `!serverCmd("${escaped}")`;
            } else if (action.type === 'moveAwayFromPlayer') {
                const who = action.sender || source;
                if (state.standingTask?.cmd) {
                    state.standingTask.cmd = state.standingTask.cmd
                        .replace(/!followPlayer\("([^"]+)",\s*\d+\)/, `!followPlayer("$1", ${action.distance})`)
                        .replace(/!guardPlayer\("([^"]+)",\s*\d+(,\s*\d+)?\)/, (_, p, r) => `!guardPlayer("${p}", ${action.distance}${r || ', 14'})`);
                    if (activeStandingBefore) activeStandingBefore.cmd = state.standingTask.cmd;
                }
                cmd = `!moveAwayFromPlayer("${escapeCmdArg(who)}", ${action.distance})`;
                ackText = `Отхожу от ${who} на ${action.distance} бл.`;
            } else if (action.type === 'searchNext') {
                if (agent._horizonLastSearch?.kind === 'entity' && agent._horizonLastSearch.target === action.mob) {
                    cmd = '!searchNextTarget';
                    ackText = `Ищу следующего ближайшего: ${ruLabel(action.mob)}...`;
                } else {
                    cmd = `!searchEntitySafe("${action.mob}", 256)`;
                    ackText = `Ищу ближайшего моба: ${ruLabel(action.mob)}...`;
                }
            } else if (action.type === 'searchNextBlock') {
                if (agent._horizonLastSearch?.kind === 'block' && agent._horizonLastSearch.target === action.block) {
                    cmd = '!searchNextTarget';
                    ackText = `Ищу следующий ближайший: ${ruLabel(action.block)}...`;
                } else {
                    cmd = `!searchBlockSafe("${action.block}", 64)`;
                    ackText = `Ищу ${ruLabel(action.block)} поблизости...`;
                }
            } else if (action.type === 'safeTunnelLast') {
                const blkPos = agent._horizonLastBlockedTarget?.pos;
                if (blkPos) {
                    cmd = `!tunnelSafeTo(${Math.round(blkPos.x)}, ${Math.round(blkPos.y)}, ${Math.round(blkPos.z)})`;
                    ackText = `Прокапываю безопасный обход к [${Math.round(blkPos.x)}, ${Math.round(blkPos.y)}, ${Math.round(blkPos.z)}].`;
                } else {
                    cmd = '!mineDeepOre("diamond_ore", 80)';
                    ackText = 'Начинаю безопасный спуск в шахту за алмазами.';
                }
            } else if (action.type === 'craftSmart') {
                const plan = computeMissingIngredients(agent.bot, action.item, action.count);
                const senderEnt = action.sender ? agent.bot?.players?.[action.sender]?.entity : null;
                const dist = senderEnt?.position && agent.bot?.entity?.position
                    ? agent.bot.entity.position.distanceTo(senderEnt.position)
                    : Infinity;
                const playerIsNear = Boolean(senderEnt && dist <= 16);
                if (!plan.unknownRecipe && !plan.canCraftNow && playerIsNear) {
                    pendingCraftRequests.set(pendingKey, {
                        itemName: action.item,
                        count: action.count,
                        missing: plan.missing,
                        sender: action.sender,
                        expiresAt: Date.now() + 180000,
                    });
                    cmd = `!craftSmart("${escapeCmdArg(action.item)}", ${action.count}, "${escapeCmdArg(action.sender)}", false)`;
                    waitingCraftReply = true;
                } else {
                    ackText = !plan.unknownRecipe && !plan.canCraftNow
                        ? `Не хватает (${formatMissingRu(plan.missing)}), иду добывать и крафтить ${ruLabel(action.item)}!`
                        : `Крафчу ${ruLabel(action.item)} (x${action.count}).`;
                    cmd = `!craftSmart("${escapeCmdArg(action.item)}", ${action.count}, "${escapeCmdArg(action.sender || '')}", true)`;
                }
            }

            if (ackText && idx === 0 && modeRetries === 0) {
                const prefix = taskNumber ? `Задача ${taskNumber}: ` : '';
                const formattedAck = prefix
                    ? `${prefix}${ackText.charAt(0).toLowerCase()}${ackText.slice(1)}`
                    : ackText;
                agent.openChat(formattedAck);
            }

            if (action.type === 'repeatUntilStop') {
                executedFinite = true;
                const inner = action.innerAction;
                let innerCmd = inner?.cmd || null;
                if (!innerCmd && inner) {
                    if (inner.type === 'collectSmart') innerCmd = `!collectSmart("${escapeCmdArg(inner.block)}", ${inner.count})`;
                    else if (inner.type === 'collectAndDeliver') innerCmd = `!collectAndDeliver("${escapeCmdArg(inner.sender || source)}", "${escapeCmdArg(inner.block)}", ${inner.count})`;
                    else if (inner.type === 'collectAndStore') innerCmd = `!collectAndStore("${escapeCmdArg(inner.block)}", ${inner.count}, "${escapeCmdArg(inner.sender || source)}")`;
                    else if (inner.type === 'craftSmart' || inner.type === 'craftSmartForce') innerCmd = `!craftSmart("${escapeCmdArg(inner.item || inner.itemName)}", ${inner.count}, "${escapeCmdArg(inner.sender || source)}", true)`;
                    else if (inner.type === 'moveAwayFromPlayer') innerCmd = `!moveAwayFromPlayer("${escapeCmdArg(inner.sender || source)}", ${inner.distance})`;
                    else if (inner.type === 'serverCmd') innerCmd = `!serverCmd("${escapeCmdArg(inner.command || '', { allowSelectorBang: true, maxLen: 240 })}")`;
                }
                if (!innerCmd) {
                    agent.openChat('Не удалось определить команду для повтора.');
                    continue;
                }
                agent.openChat(action.ack);
                state.activeFiniteLabel = action.ack;
                state.activeFiniteTask = buildFiniteTaskDescriptor(action, innerCmd, action.ack, taskNumber, agent.bot);
                for (let rep = 0; rep < (action.maxIters || 20) && state.gen === myGen && !agent.bot?.interrupt_code; rep++) {
                    const stepRes = await executeCommand(agent, innerCmd);
                    const { failed: repFailed } = resolveExecutionOutcome(agent, stepRes, extractCleanRussianFeedback(stepRes));
                    if (repFailed || state.gen !== myGen) break;
                }
                continue;
            }

            state.activeFiniteLabel = ackText || cmd;
            state.activeFiniteTask = buildFiniteTaskDescriptor(action, cmd, ackText, taskNumber, agent.bot);
            executedFinite = true;
            agent._horizonPendingCraft = null;
            agent._horizonPendingEquip = null;
            agent._horizonLastSkillResult = null;
            if (modeRetries === 0) agent._horizonModeInterrupt = null;
            const res = await executeCommand(agent, cmd);
            if (state.gen !== myGen) break;

            if (agent._horizonModeInterrupt && Date.now() - agent._horizonModeInterrupt.at < 15000 && modeRetries < 5) {
                agent._horizonModeInterrupt = null;
                if (agent._horizonModePromise) {
                    await agent._horizonModePromise.catch(() => {});
                }
                if (state.gen !== myGen) break;
                const workInfo = agent?.bot?._horizonInterruptedWorkPos;
                if (workInfo?.pos && agent?.bot?.entity?.position) {
                    if (agent.bot.entity.position.distanceTo(workInfo.pos) > 3.5) {
                        await walkToNear(agent.bot, workInfo.pos, 2.5, 8000).catch(() => {});
                    }
                    if (workInfo.block) {
                        await equipBestToolForBlock(agent.bot, { name: workInfo.block }).catch(() => {});
                    }
                }
                const desc = state.activeFiniteTask;
                if (desc?.block && desc.targetCount > 0) {
                    const prog = agent?.bot?._horizonMiningProgress;
                    const gained = (prog && prog.block === desc.block)
                        ? Number(prog.collected) || 0
                        : Math.max(0, countItemInInventory(agent.bot, desc.block) - (desc.initialHave || 0));
                    const remaining = desc.targetCount - gained;
                    if (remaining <= 0) {
                        modeRetries = 0;
                        continue;
                    }
                    action.count = remaining;
                }
                modeRetries++;
                idx--;
                continue;
            }
            modeRetries = 0;

            if (agent._horizonPendingCraft) {
                const req = agent._horizonPendingCraft;
                agent._horizonPendingCraft = null;
                pendingCraftRequests.set(`${botName}:${req.sender || source}`, req);
                waitingCraftReply = true;
            }
            if (agent._horizonPendingEquip) {
                const eq = agent._horizonPendingEquip;
                agent._horizonPendingEquip = null;
                pendingEquipChoices.set(`${botName}:${eq.sender || source}`, {
                    ...eq,
                    sender: eq.sender || source,
                    expiresAt: Date.now() + 180000,
                });
                waitingEquipReply = true;
            }

            const cleanRu = extractCleanRussianFeedback(res);
            if (cleanRu) {
                lastCleanFeedback = cleanRu;
                agent.openChat(cleanRu);
            }
            const { failed: stepFailed, skillResult: stepSkillRes } = resolveExecutionOutcome(agent, res, cleanRu);
            if (action.type === 'locateAndTp' && !stepFailed && stepSkillRes?.locatedPos) {
                const lp = stepSkillRes.locatedPos;
                const tpCmd = `/tp ${action.tpTarget || source} ${lp.x} ${lp.y} ${lp.z}`;
                await executeCommand(agent, `!serverCmd("${escapeCmdArg(tpCmd, { allowSelectorBang: true, maxLen: 240 })}")`).catch(() => {});
                agent.openChat(`Телепортировал ${action.tpTarget || source} к ${action.structureLabel || 'структуре'} [${lp.x}, ${lp.y}, ${lp.z}].`);
            }
            logger.log('skill_done', { type: action.type, cmd, ok: !stepFailed, code: stepSkillRes?.code || null });
            const dropItem = action.block ? (getDropCandidatesForBlock(action.block)[0] || action.block) : (action.itemName || action.item || null);
            const cmdPlayerMatch = String(cmd || '').match(/^!(?:giveSafe|goToPlayer|followPlayer|guardPlayer)\("([^"]+)"/);
            const mentionedPlayer = (cmdPlayerMatch?.[1] && cmdPlayerMatch[1] !== '__all__' && cmdPlayerMatch[1] !== botName && cmdPlayerMatch[1] !== source)
                ? cmdPlayerMatch[1]
                : ((action.sender && action.sender !== source && action.sender !== botName) ? action.sender : null);
            const isRepeatableAction = ['collectSmart', 'collectAndDeliver', 'collectAndStore', 'craftSmart', 'craftSmartForce'].includes(action.type);
            workingMem.record({
                sender: source,
                rawText: message,
                actionType: action.type,
                cmd,
                block: action.block || null,
                item: dropItem,
                count: action.count ?? null,
                targetPlayer: mentionedPlayer,
                targetPos: stepSkillRes?.locatedPos || stepSkillRes?.pos || null,
                skillCode: stepSkillRes?.code || null,
                ok: !stepFailed,
                finiteAction: isRepeatableAction ? { ...action, cmd } : null,
            });
            if (waitingCraftReply || waitingEquipReply) break;
        }
    } finally {
        if (state.gen === myGen) {
            state.activeFiniteLabel = null;
            state.activeFiniteTask = null;
        }
    }

    // Автоматический возврат к прерванной Задаче 2 (из стека) или к фоновой Задаче 1!
    if (executedFinite && !waitingCraftReply && !waitingEquipReply && state.gen === myGen) {
        const { failed } = resolveExecutionOutcome(agent, null, lastCleanFeedback);
        // Если бой с Драконом успешно завершён, вычищаем любые дубли !fightDragon из отложенного стека
        if (!failed && executionActions.some(a => a.cmd === '!fightDragon')) {
            state.suspendedFiniteTasks = state.suspendedFiniteTasks.filter(t => t?.cmd !== '!fightDragon');
        }
        if (state.suspendedFiniteTasks.length > 0) {
            Promise.resolve(resumeSuspendedOrStanding(agent, taskNumber, failed, state, myGen)).catch(err => {
                console.warn('[Horizon] Resume suspended task error:', err?.message || err);
            });
        } else if (activeStandingBefore && state.standingTask && !standingChangedInChain) {
            const statusMsg = failed
                ? `Задача ${taskNumber} не выполнена — возвращаюсь к задаче ${activeStandingBefore.id}: ${activeStandingBefore.label}.`
                : `Задача ${taskNumber} выполнена! Возвращаюсь к задаче ${activeStandingBefore.id}: ${activeStandingBefore.label}.`;
            agent.openChat(statusMsg);
            Promise.resolve(executeCommand(agent, activeStandingBefore.cmd)).catch(err => {
                console.warn('[Horizon] Resume standing task error:', err?.message || err);
            });
        } else if (!state.stayPinned && !state.standingTask && Boolean(agent?._enableAutoFollowDefault || settings.horizon_mode)) {
            const owner = agent?._horizonOwner || source;
            if (owner && owner !== botName && (agent?._enableAutoFollowDefault || agent?.bot?.players?.[owner]?.entity)) {
                state.standingTask = {
                    id: 1,
                    cmd: `!followPlayer("${escapeCmdArg(owner)}", 3)`,
                    label: `следую за ${owner}`,
                    sender: owner,
                };
                Promise.resolve(executeCommand(agent, state.standingTask.cmd)).catch(err => {
                    console.warn('[Horizon] Default follow start error:', err?.message || err);
                });
            }
        }
    }

    const firstAck = executionActions.find(a => a.ack)?.ack || '';
    parsed.summaryRu = lastCleanFeedback || firstAck || '';
    parsed.isStatusSpam = false;
    return parsed;
}

/**
 * Автоматически запускает следование за хозяином (или первым онлайн-игроком) сразу после входа в мир.
 */
export function startAutoFollowOnJoin(agent) {
    const bot = agent?.bot;
    if (!agent || !bot?.players || agent._stopped) return false;
    const state = getTaskState(agent);
    if (state.stayPinned || state.standingTask || state.activeFiniteTask || state.pausedStandingTask) return false;

    const botName = agent.name || bot.username || 'HorizonBot';
    const brainOwner = agent._horizonGlobalBrain?.getOwnerName?.() || null;
    const preferred = [settings.horizon_owner, agent._horizonOwner, brainOwner].filter(Boolean);
    let targetOwner = null;
    for (const cand of preferred) {
        if (cand !== botName && bot.players[cand]?.entity?.position) {
            targetOwner = cand;
            break;
        }
    }
    if (!targetOwner) {
        for (const uname of Object.keys(bot.players)) {
            if (uname && uname !== botName && bot.players[uname]?.entity?.position) {
                targetOwner = uname;
                break;
            }
        }
    }
    if (!targetOwner) return false;

    if (!agent._horizonOwner) agent._horizonOwner = targetOwner;
    state.standingTask = {
        id: 1,
        cmd: `!followPlayer("${escapeCmdArg(targetOwner)}", 3)`,
        label: `следую за ${targetOwner}`,
        sender: targetOwner,
    };
    Promise.resolve(executeCommand(agent, state.standingTask.cmd)).catch(err => {
        console.warn('[Horizon] Auto-follow on join error:', err?.message || err);
    });
    return true;
}
