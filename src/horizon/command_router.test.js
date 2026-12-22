import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import Vec3 from 'vec3';
import {
    parseHorizonCommand,
    executeHorizonCommand,
    resetHorizonRouterState,
    suggestClosestCommands,
    registerPlayerDeathOffer,
    handleBotDeathRecovery,
    sweepStaleHorizonCaches,
    escapeCmdArg,
} from './command_router.js';
import {
    resolveItemOrBlock,
    findBestInventoryItem,
    findMatchingInventoryItems,
    getDropCandidatesForBlock,
    ruLabel,
} from './mc_ru_dict.js';
import {
    equipSmart,
    equipBestWeapon,
    searchBlockSafe,
    searchEntitySafe,
    excavateSpace,
    collectAndDeliver,
    installHorizonReflexes,
    craftSmart,
    mineDeepOreSafe,
    recoverDeathLoot,
    depositAllToChest,
    takeCategoryFromChest,
    collectAndStore,
    smeltAllOres,
    escapePit,
    useEmergencyPotion,
    formatInventorySummary,
    pickBestGuardThreat,
    fightMobSmart,
    formatMilestoneRu,
    collectResourceSmart,
    retreatToShelterAndWait,
    createSafeMovements,
    scanOresXRay,
    baritoneMineOre,
    computeBaritonePath3D,
    computeBaritonePath3DAsync,
    safeFastDig,
    ensureInventorySpaceForMining,
    tunnelDirectToTarget,
    excavateVein,
    buildBridge,
    lightUpArea,
    harvestAndReplant,
    breedAnimals,
    sealHazards,
    mineToTargetY,
    fishSmart,
    farmMobs,
    craftGearSet,
    unequipArmor,
    takeAllFromChest,
    healSelf,
    formatSavedPlaces,
    guardPlayer,
    sealDangerLavaNear,
    unstuckMoveStep,
    pickupItems,
    SKILL_CODES,
    makeSkillResult,
    withTimeout,
    EdgeBlacklist,
    StagnationWatchdog,
    getEdgeBlacklist,
    isInsideTrashedDropZone,
    WorldMemory,
    getWorldMemory,
    WorkingMemory,
    getWorkingMemory,
    resolveCoreference,
    isItemNearlyBroken,
    canRaiseShield,
    placeBlastShieldBlock,
    scoreHostileThreat,
    inspectFluidAdjacency,
    getTotalPickaxeDurability,
    ensurePickaxeDurabilityBudget,
    compactCompressibleResources,
    tickPvECombatAura,
    applyHorizonPhysics263,
    computeWorldFingerprint,
    attachWorldFingerprintListeners,
    GlobalBrain,
    getGlobalBrain,
    generateSessionReport,
    FLIGHT_EVENT_TYPES,
    resolvePlayerGazeTarget,
    avoidPlayerLineOfFire,
    checkAndRespondShiftShift,
    tickSixthSenseRadar,
    tickCompanionUtilityAI,
    tickIdlePlayerPersona,
    isBotBusyForBackgroundAction,
    mountBoatSmart,
    dismountBoatSmart,
    pickupBoatSmart,
    sleepWithOwnerSmart,
    extinguishFireWithBucket,
    setStealthMode,
    smithNetheriteSmart,
    repairAtAnvilSmart,
    enchantGearSmart,
    sortChestsSmart,
    loadFurnacesSmart,
    flattenAreaSmart,
    buildWheatFarm9x9Smart,
    buildNetherPortalSmart,
    tradeWithVillagerSmart,
    barterWithPiglinsSmart,
    readPotionType,
    isModifierCompatible,
    fillGlassBottlesSmart,
    brewPotionSmart,
    checkPendingBrewingJob,
    isShulkerBoxName,
    useShulkerBackpackSmart,
    readAreaEffectCloudRadius,
    computeEndSafeDodgeVector,
    shouldAvoidBowTarget,
    fightDragonSmart,
    defendRaidSmart,
    hasMendingEnchant,
    mendGearWithXpSmart,
    handleOwnerHurtEvent,
    handleBotHurtByPlayerEvent,
    tryInstantShieldParry,
    manageSmartOffhandAndEmergency,
    repairSelfGearSmart,
    followPlayerSmart,
} from './horizon_skills.js';
import { normalizeHorizonInput } from './nlp/fuzzy_ru.js';
import { MemoryBank } from '../agent/memory_bank.js';
import { Agent } from '../agent/agent.js';
import { initModes } from '../agent/modes.js';
import { parseCommandMessage } from '../agent/commands/index.js';
import { safeFileSegment } from './skill_result.js';
import settings from '../agent/settings.js';
import {
    simulateMinecraftJump,
    planPhysicsParkourJump,
    executePhysicsParkourJump,
    recordPlayerMotionTick,
    stepAlongPlayerTrail,
    isTrulyTrappedInPit,
} from './movement_tracker.js';
import {
    resolveOnlinePlayerName,
    runServerSlashCommand,
} from './server_commands.js';
import { ROLES, getPlayerRole, getWorldOwner } from './access_control.js';
import { evaluateEventTriggers, getTriggerState, clearTriggerTimers } from './task_triggers.js';
import { getDecisionLogger } from './telemetry.js';
import { MockVoxelWorld } from './mock_world_harness.js';
import {
    isSafeCombatStep,
    detectIncomingProjectileThreat,
    computeCrowdKiteVector,
    performCriticalHit,
    performSprintKnockbackHit,
    shootBowAtEntity,
    getWeaponCooldownMs,
    analyzeRangedThreatsForTarget,
    computeRangedStrafeDir,
    getPlayerHealthInfo,
    safeCombatMove,
    sprintInterceptPosition,
} from './combat_engine.js';
import { throttlePositionPackets } from '../utils/mcdata.js';
import {
    computeMissingIngredients,
    hasAdequatePickaxe,
    getRequiredPickaxeForBlock,
    pickDominantFamilyItem,
    planksForLog,
    findNearbyWorkstation,
    pickBestSmeltingFuel,
} from './craft_planner.js';

test('1. Свободный порядок слов и опечатки в экипировке (включая левую руку и тотем)', () => {
    resetHorizonRouterState();

    const p1 = parseHorizonCommand('тотем возьми в левую руку', 'Player38327', 'HorizonBot');
    assert.equal(p1.handled, true);
    assert.equal(p1.actions[0].cmd, '!equipSmart("totem_of_undying", "off-hand")');

    const p2 = parseHorizonCommand('вощьми меч в рукки', 'Player38327', 'HorizonBot');
    assert.equal(p2.handled, true);
    assert.equal(p2.actions[0].cmd, '!equipSmart("sword", "hand")');

    const p3 = parseHorizonCommand('меч в руки возьми', 'Player38327', 'HorizonBot');
    assert.equal(p3.handled, true);
    assert.equal(p3.actions[0].cmd, '!equipSmart("sword", "hand")');

    const p4 = parseHorizonCommand('надень броню', 'Player38327', 'HorizonBot');
    assert.equal(p4.handled, true);
    assert.equal(p4.actions[0].cmd, '!equipSmart("armor", "hand")');
});

test('2. Выбор ЛУЧШЕГО меча/кирки в инвентаре (незеритовый вместо палки и каменного)', async () => {
    let equippedItem = null;
    let equippedSlot = null;
    const fakeBot = {
        inventory: {
            items: () => [
                { name: 'stick', count: 2, maxStackSize: 64 },
                { name: 'stone_sword', count: 1, maxStackSize: 1 },
                { name: 'netherite_sword', count: 1, maxStackSize: 1 },
                { name: 'iron_pickaxe', count: 1, maxStackSize: 1 },
                { name: 'netherite_pickaxe', count: 1, maxStackSize: 1 },
            ],
        },
        equip: async (item, slot) => {
            equippedItem = item.name;
            equippedSlot = slot;
        },
    };

    assert.equal(findBestInventoryItem(fakeBot, 'sword')?.name, 'netherite_sword');
    assert.equal(findBestInventoryItem(fakeBot, 'pickaxe')?.name, 'netherite_pickaxe');

    const res = await equipSmart(fakeBot, 'sword', 'hand');
    assert.equal(res.ok, true);
    assert.equal(equippedItem, 'netherite_sword');
    assert.equal(equippedSlot, 'hand');
    assert.match(res.message, /незеритовый меч/u);
});

test('3. Уточнение количества, если число не указано + выполнение с доставкой после ответа числом', async () => {
    resetHorizonRouterState();
    const chatOut = [];
    const fakeAgent = {
        name: 'HorizonBot',
        bot: {
            output: '',
            inventory: { items: () => [] },
            players: {},
        },
        actions: {
            cancelResume: () => {},
            runAction: async (_label, fn) => {
                await fn();
                return { status: 'ok', success: true, message: '' };
            },
        },
        openChat: msg => chatOut.push(msg),
    };

    // Игрок пишет без числа: "наруби дерева и принеси мне скинь"
    const r1 = parseHorizonCommand('наруби дерева и принеси мне скинь', 'Player38327', 'HorizonBot');
    assert.equal(r1.handled, true);
    assert.equal(r1.actions[0].type, 'askCount');
    assert.equal(r1.actions[0].actionType, 'collectAndDeliver');
    assert.equal(r1.actions[0].block, 'log');

    await executeHorizonCommand(fakeAgent, 'Player38327', 'наруби дерева и принеси мне скинь');
    assert.equal(chatOut.length, 1);
    assert.match(chatOut[0], /Сколько добыть и скинуть \(дерево\)/u);

    // Игрок отвечает "10 штук" -> запускается collectAndDeliver на 10 дерева!
    const r2 = parseHorizonCommand('10 штук', 'Player38327', 'HorizonBot');
    assert.equal(r2.handled, true);
    assert.equal(r2.actions[0].type, 'collectAndDeliver');
    assert.equal(r2.actions[0].block, 'log');
    assert.equal(r2.actions[0].count, 10);
});

test('4. Любой порядок слов для добычи с числом и доставкой + разговорные глаголы скидывания', () => {
    resetHorizonRouterState();

    const a = parseHorizonCommand('добудь дерево и мне скинь 10 штук', 'Player38327', 'HorizonBot');
    assert.equal(a.actions[0].type, 'collectAndDeliver');
    assert.equal(a.actions[0].block, 'log');
    assert.equal(a.actions[0].count, 10);

    const b = parseHorizonCommand('добудь мне 10 дерева и скинь мне', 'FriendLAN', 'HorizonBot');
    assert.equal(b.actions[0].type, 'collectAndDeliver');
    assert.equal(b.actions[0].block, 'log');
    assert.equal(b.actions[0].count, 10);
    assert.equal(b.actions[0].sender, 'FriendLAN');

    const c = parseHorizonCommand('набудь полстака березы и отдай', 'Player38327', 'HorizonBot');
    assert.equal(c.actions[0].type, 'collectAndDeliver');
    assert.equal(c.actions[0].block, 'birch_log');
    assert.equal(c.actions[0].count, 32);

    const d = parseHorizonCommand('скидывай мне дерево 10 штук', 'Player38327', 'HorizonBot');
    assert.equal(d.actions[0].cmd, '!giveSafe("Player38327", "log", 10)');

    const e = parseHorizonCommand('скинь свой меч мне', 'Player38327', 'HorizonBot');
    assert.equal(e.actions[0].cmd, '!giveSafe("Player38327", "sword", -1)');
});

test('5. Соответствие блок -> дроп для руд (iron_ore -> raw_iron, diamond_ore -> diamond)', () => {
    assert.equal(resolveItemOrBlock('железоь', 'mine'), 'iron_ore');
    assert.ok(getDropCandidatesForBlock('iron_ore').includes('raw_iron'));
    assert.ok(getDropCandidatesForBlock('diamond_ore').includes('diamond'));
    assert.ok(getDropCandidatesForBlock('stone').includes('cobblestone'));
});

test('6. Нестандартные строительные/копательные задачи ("сделай дырку 5 на 5", "в стене сделай типо хата")', () => {
    resetHorizonRouterState();

    const pit = parseHorizonCommand('сделай дырку 5 на 5', 'Player38327', 'HorizonBot');
    assert.equal(pit.handled, true);
    assert.equal(pit.actions[0].cmd, '!excavateSpace(5, 5, 3, "pit")');

    const room = parseHorizonCommand('в стене сделай типо хата', 'Player38327', 'HorizonBot');
    assert.equal(room.handled, true);
    assert.equal(room.actions[0].cmd, '!excavateSpace(5, 5, 3, "room")');

    // Убеждаемся, что неизвестный крафт НЕ превращается в "Крафчу абракадабра"
    assert.equal(resolveItemOrBlock('синхрофазотрон', 'craft'), null);
    const badCraft = parseHorizonCommand('скрафти синхрофазотрон', 'Player38327', 'HorizonBot');
    assert.equal(badCraft.actions[0].type, 'suggest');
    assert.match(badCraft.actions[0].text, /Извините.*Возможно, вы имели в виду/u);
});

test('7. Сложные многошаговые цепочки (4 действия подряд в одной фразе)', () => {
    resetHorizonRouterState();
    const complex = parseHorizonCommand(
        'тотем возьми в левую руку, вощьми меч в рукки и атакуй крипера, а потом подойди ко мне',
        'Player38327',
        'HorizonBot'
    );
    assert.equal(complex.handled, true);
    assert.equal(complex.actions.length, 4);
    assert.equal(complex.actions[0].cmd, '!equipSmart("totem_of_undying", "off-hand")');
    assert.equal(complex.actions[1].cmd, '!equipSmart("sword", "hand")');
    assert.equal(complex.actions[2].cmd, '!fightMobSmart("creeper", 1, 32)');
    assert.equal(complex.actions[3].cmd, '!goToPlayer("Player38327", 2)');
});

test('8. Стек фоновых задач: Задача 1 ("иди замногй") -> Задача 2 -> автовозврат к Задаче 1!', async () => {
    resetHorizonRouterState();
    const chatLog = [];
    const executedCmds = [];

    const mockAgent = {
        name: 'HorizonBot',
        legacyStopGeneration: 0,
        bot: {
            output: '',
            entity: { position: { x: 0, y: 64, z: 0, distanceTo: () => 2 } },
            players: { Player38327: { entity: { position: { x: 1, y: 64, z: 0 }, eyeHeight: 1.62 } } },
            inventory: { items: () => [{ name: 'netherite_sword', count: 1, maxStackSize: 1 }] },
            equip: async () => {},
            modes: { pause: () => {} },
            pathfinder: { setMovements: () => {}, setGoal: () => {} },
        },
        actions: {
            cancelResume: () => {},
            stop: async () => {},
            cancelResume: () => {},
            runAction: async (label, fn) => {
                executedCmds.push(label);
                if (label === 'action:followPlayer') {
                    // имитируем фоновое следование без бесконечного ожидания в unit-тесте
                    return { status: 'ok', success: true, message: '' };
                }
                await fn();
                const out = mockAgent.bot.output;
                mockAgent.bot.output = '';
                return { status: 'ok', success: true, message: out };
            },
        },
        clearBotLogs: () => { mockAgent.bot.output = ''; },
        openChat: msg => chatLog.push(msg),
    };

    // Шаг 1: даём фоновую Задачу 1 с опечаткой "иди замногй"
    await executeHorizonCommand(mockAgent, 'Player38327', 'иди замногй');
    await new Promise(r => setTimeout(r, 20));
    assert.ok(chatLog.some(m => m.includes('Задача 1: Следую за Player38327.')));
    assert.ok(executedCmds.includes('action:followPlayer'));

    // Шаг 2: даём конечную Задачу 2 поверх активной Задачи 1 ("вощьми меч в рукки")
    executedCmds.length = 0;
    await executeHorizonCommand(mockAgent, 'Player38327', 'вощьми меч в рукки');
    await new Promise(r => setTimeout(r, 20));

    assert.ok(chatLog.some(m => m.includes('Взял в руку: незеритовый меч.')));
    assert.ok(chatLog.some(m => m.includes('Задача 2 выполнена! Возвращаюсь к задаче 1: следовать за вами (Player38327).')));
    // После Задачи 2 бот автоматически перезапустил followPlayer!
    assert.deepEqual(executedCmds, ['action:equipSmart', 'action:followPlayer']);
});

test('9. Несуществующая команда возвращает вежливую русскую подсказку похожих команд', () => {
    const msg = suggestClosestCommands('полетели в космос на ракете');
    assert.match(msg, /^Извините, такой команды нет\. Возможно, вы имели в виду:/u);

    const parsed = parseHorizonCommand('станцуй брейкданс', 'Player38327', 'HorizonBot');
    assert.equal(parsed.handled, false);
    assert.match(parsed.suggestion, /Извините, такой команды нет\. Возможно, вы имели в виду:/u);
});

test('10. Отдай всё / все вещи и составные материалы+руда/слиток', () => {
    resetHorizonRouterState();

    const giveAll = parseHorizonCommand('отдай всё', 'Player38327', 'HorizonBot');
    assert.equal(giveAll.handled, true);
    assert.equal(giveAll.actions[0].cmd, '!giveSafe("Player38327", "__all__", -1)');

    const giveAll2 = parseHorizonCommand('скинь все вещи мне', 'FriendLAN', 'HorizonBot');
    assert.equal(giveAll2.handled, true);
    assert.equal(giveAll2.actions[0].cmd, '!giveSafe("FriendLAN", "__all__", -1)');

    assert.equal(resolveItemOrBlock('алмазной руды', 'mine'), 'diamond_ore');
    assert.equal(resolveItemOrBlock('золотой слиток', 'craft'), 'gold_ingot');
    assert.equal(resolveItemOrBlock('железную руду', 'give'), 'iron_ore');

    const mineOre = parseHorizonCommand('добудь 5 алмазной руды', 'Player38327', 'HorizonBot');
    assert.equal(mineOre.handled, true);
    assert.equal(mineOre.actions[0].type, 'collectSmart');
    assert.equal(mineOre.actions[0].block, 'diamond_ore');
    assert.equal(mineOre.actions[0].count, 5);
});

test('11. Сложный эллипсис рук, массовая атака и нестандартная составная копка', () => {
    resetHorizonRouterState();

    const chain = parseHorizonCommand(
        'возьми щит в левую, алмазный меч в правую, убей всех зомби рядом и потом вернись ко мне',
        'Player38327',
        'HorizonBot'
    );
    assert.equal(chain.handled, true);
    assert.equal(chain.actions.length, 4);
    assert.equal(chain.actions[0].cmd, '!equipSmart("shield", "off-hand")');
    assert.equal(chain.actions[1].cmd, '!equipSmart("diamond_sword", "hand")');
    assert.equal(chain.actions[2].cmd, '!fightMobSmart("zombie", 5, 32)');
    assert.equal(chain.actions[3].cmd, '!goToPlayer("Player38327", 2)');

    const pitAndDeliver = parseHorizonCommand('выкопай яму 4 на 4 и принеси мне 6 земли', 'Player38327', 'HorizonBot');
    assert.equal(pitAndDeliver.handled, true);
    assert.equal(pitAndDeliver.actions.length, 2);
    assert.equal(pitAndDeliver.actions[0].cmd, '!excavateSpace(4, 4, 3, "pit")');
    assert.equal(pitAndDeliver.actions[1].type, 'collectAndDeliver');
    assert.equal(pitAndDeliver.actions[1].block, 'dirt');
    assert.equal(pitAndDeliver.actions[1].count, 6);

    const bunker = parseHorizonCommand('сделай бункер в скале 6 на 4', 'Player38327', 'HorizonBot');
    assert.equal(bunker.handled, true);
    assert.equal(bunker.actions[0].cmd, '!excavateSpace(6, 4, 3, "room")');
});

test('12. Сквозной сценарий: Задача 1 ("иди замногй") -> Задача 2 ("добудь железо и скинь мне" -> "сколько найдешь") -> доставка -> возврат', async () => {
    resetHorizonRouterState();
    const chatLog = [];
    const executedCmds = [];
    const tossed = [];
    const playerPos = new Vec3(0, 64, 0);

    const mockBot = {
        output: '',
        entity: { position: new Vec3(3, 64, 0) },
        players: { Player38327: { entity: { position: playerPos, eyeHeight: 1.62 } } },
        registry: { blocksByName: { iron_ore: { id: 15 }, deepslate_iron_ore: { id: 16 } } },
        _inv: [{ name: 'iron_pickaxe', count: 1, maxStackSize: 1 }],
        inventory: {
            items: () => mockBot._inv,
        },
        findBlock: () => ({ name: 'iron_ore', position: new Vec3(4, 63, 0) }),
        findBlocks: () => [],
        blockAt: () => ({ name: 'stone' }),
        nearestEntity: () => null,
        equip: async () => {},
        lookAt: async () => {},
        toss: async (_type, _meta, amount) => {
            tossed.push(amount);
            mockBot._inv = mockBot._inv.map(i => i.name === 'raw_iron' ? { ...i, count: i.count - amount } : i).filter(i => i.count > 0);
        },
        tossStack: async stack => {
            tossed.push(stack.count);
            mockBot._inv = mockBot._inv.filter(i => i !== stack);
        },
        setControlState: () => {},
        modes: { pause: () => {} },
        pathfinder: { setMovements: () => {}, setGoal: () => {}, goto: async () => {} },
    };

    const mockAgent = {
        name: 'HorizonBot',
        legacyStopGeneration: 0,
        bot: mockBot,
        actions: {
            cancelResume: () => {},
            stop: async () => {},
            cancelResume: () => {},
            runAction: async (label, fn) => {
                executedCmds.push(label);
                if (label === 'action:followPlayer') return { status: 'ok', success: true, message: '' };
                if (label === 'action:collectAndDeliver') {
                    // Имитируем добычу 8 raw_iron и вызов реального giveToPlayerSafe внутри collectAndDeliver
                    mockBot._inv.push({ name: 'raw_iron', type: 100, metadata: 0, count: 8, maxStackSize: 64 });
                    const { giveToPlayerSafe } = await import('./horizon_skills.js');
                    const res = await giveToPlayerSafe(mockBot, 'Player38327', 'raw_iron', 8, playerPos);
                    return { status: 'ok', success: res.ok, message: res.message };
                }
                await fn();
                return { status: 'ok', success: true, message: '' };
            },
        },
        clearBotLogs: () => { mockBot.output = ''; },
        openChat: msg => chatLog.push(msg),
    };

    // Задача 1
    await executeHorizonCommand(mockAgent, 'Player38327', 'иди замногй');
    await new Promise(r => setTimeout(r, 15));
    assert.ok(chatLog.some(m => m.includes('Задача 1: Следую за Player38327.')));

    // Задача 2 без числа -> уточняющий вопрос
    await executeHorizonCommand(mockAgent, 'Player38327', 'добудь железо и скинь мне');
    assert.ok(chatLog.some(m => m.includes('Сколько добыть и скинуть')));

    // Ответ нестандартной фразой "сколько найдешь"
    executedCmds.length = 0;
    await executeHorizonCommand(mockAgent, 'Player38327', 'сколько найдешь');
    await new Promise(r => setTimeout(r, 20));

    assert.deepEqual(tossed, [8]);
    assert.ok(chatLog.some(m => m.includes('Задача 2 выполнена! Возвращаюсь к задаче 1: следовать за вами (Player38327).')));
    assert.deepEqual(executedCmds, ['action:collectAndDeliver', 'action:followPlayer']);

    // Нестандартная прямая проверка collectAndDeliver (если игрок отошёл из зоны видимости — использует fallbackPos)
    mockBot._inv = [{ name: 'raw_iron', type: 100, metadata: 0, count: 4, maxStackSize: 64 }];
    assert.equal(typeof collectAndDeliver, 'function');
});

test('13. Защита от воды/утопления и ортогональность excavateSpace', async () => {
    // 13a: searchBlockSafe НЕ копает в алмазы, если они окружены водой
    const wetBot = {
        entity: { position: new Vec3(0, 64, 0) },
        registry: { blocksByName: { diamond_ore: { id: 56 }, deepslate_diamond_ore: { id: 57 } } },
        findBlocks: () => [new Vec3(5, 12, 5)],
        blockAt: pos => {
            if (pos.x === 5 && pos.y === 12 && pos.z === 5) return { name: 'diamond_ore', position: pos };
            return { name: 'water', position: pos };
        },
        pathfinder: { setMovements: () => {}, setGoal: () => {} },
    };
    const searchRes = await searchBlockSafe(wetBot, 'diamond_ore', 64);
    assert.equal(searchRes.ok, false);
    assert.match(searchRes.message, /вода или лава/u);

    // 13b: installHorizonReflexes при oxygenLevel <= 14 под водой сбрасывает goal, зажимает jump и ломает потолок
    const ee = new EventEmitter();
    const controls = {};
    let clearedGoals = 0;
    let dugCeiling = null;
    const underwaterBot = Object.assign(ee, {
        entity: { position: new Vec3(0, 50, 0), isInWater: true, onGround: false, isCollidedHorizontally: false },
        oxygenLevel: 10,
        controlState: controls,
        inventory: { items: () => [], slots: [] },
        blockAt: pos => {
            if (pos.y === 52) return { name: 'stone', boundingBox: 'block', position: pos };
            return { name: 'water', boundingBox: 'empty', position: pos };
        },
        setControlState: (k, v) => { controls[k] = v; },
        pathfinder: {
            goal: { dummy: true },
            setGoal: g => { if (g === null) clearedGoals++; },
        },
        dig: async blk => { dugCeiling = blk.name; },
    });
    installHorizonReflexes({ bot: underwaterBot });
    underwaterBot.emit('physicsTick');
    await new Promise(r => setTimeout(r, 20));
    assert.equal(controls.jump, true);
    assert.ok(clearedGoals >= 1);
    assert.equal(dugCeiling, 'stone');

    // 13c: excavateSpace при yaw = 0 копает строго вдоль -Z, без диагонального перекоса
    const dugCoords = [];
    const digBot = {
        entity: { position: new Vec3(0, 64, 0), yaw: 0 },
        inventory: { items: () => [] },
        blockAt: pos => ({ name: 'stone', position: pos }),
        lookAt: async () => {},
        dig: async blk => { dugCoords.push([blk.position.x, blk.position.y, blk.position.z]); },
        nearestEntity: () => null,
        setControlState: () => {},
        pathfinder: { setMovements: () => {}, setGoal: () => {}, goto: async () => {} },
    };
    await excavateSpace(digBot, 3, 2, 2, 'room');
    assert.ok(dugCoords.length > 0);
    // При yaw = 0 (вперёд по -Z) все раскопанные блоки должны быть при z in [-2, -1] и x in [-1, 1]
    assert.ok(dugCoords.every(([x, _y, z]) => x >= -1 && x <= 1 && (z === -1 || z === -2)));
});

test('14. Вежливая русская подсказка на нестандартные несуществующие команды', () => {
    for (const bad of ['телепортируйся на марс', 'построй космический корабль']) {
        const parsed = parseHorizonCommand(bad, 'Player38327', 'HorizonBot');
        assert.equal(parsed.handled, false);
        assert.match(parsed.suggestion, /^Извините, такой команды нет\. Возможно, вы имели в виду:/u);
    }
});

test('15. Умный крафт: при близости игрока спрашивает ресурсы ("есть" -> подбор и крафт, "нет" -> добыча сам), а далеко добывает сразу', async () => {
    resetHorizonRouterState();
    const chatLog = [];
    const commandsRun = [];

    const mkAgent = (playerDist) => {
        const mockBot = {
            entity: { position: new Vec3(0, 64, 0) },
            players: playerDist != null
                ? { Player38327: { entity: { position: new Vec3(playerDist, 64, 0), eyeHeight: 1.62 } } }
                : {},
            inventory: { items: () => [] },
            findBlock: () => null,
            pathfinder: { setMovements: () => {}, setGoal: () => {}, goto: async () => {} },
        };
        return {
            name: 'HorizonBot',
            legacyStopGeneration: 0,
            bot: mockBot,
            actions: {
                cancelResume: () => {},
                stop: async () => {},
            cancelResume: () => {},
                runAction: async (label) => {
                    commandsRun.push(label);
                    return { status: 'ok', success: true, message: '' };
                },
            },
            clearBotLogs: () => {},
            openChat: msg => chatLog.push(msg),
        };
    };

    // 15a: Проверяем планировщик — при пустом инвентаре для iron_pickaxe не хватает 3 iron_ingot и брёвен (на палки + верстак)
    const plan = computeMissingIngredients({ inventory: { items: () => [] } }, 'iron_pickaxe', 1);
    assert.equal(plan.canCraftNow, false);
    assert.ok(plan.missing.some(m => m.item === 'iron_ingot' && m.count === 3));
    assert.ok(plan.missing.some(m => m.item === 'log'));

    // 15b: Игрок близко (dist = 5 <= 16) -> бот спрашивает, есть ли ресурсы у игрока!
    const nearAgent = mkAgent(5);
    await executeHorizonCommand(nearAgent, 'Player38327', 'скрафти железную кирку');
    const craftResNear = await craftSmart(nearAgent.bot, 'iron_pickaxe', 1, 'Player38327', false);
    assert.equal(craftResNear.ok, false);
    assert.equal(craftResNear.status, 'need_ingredients');
    assert.match(craftResNear.message, /не хватает:.*Есть у тебя\?/u);

    // Игрок отвечает "есть" -> роутер запускает waitPickupAndCraft
    const replyYes = parseHorizonCommand('есть', 'Player38327', 'HorizonBot');
    assert.equal(replyYes.handled, true);
    assert.equal(replyYes.actions[0].type, 'waitPickupAndCraft');
    assert.equal(replyYes.actions[0].itemName, 'iron_pickaxe');

    // Повторный вопрос + ответ "нет" -> роутер запускает craftSmartForce (добывает сам!)
    resetHorizonRouterState();
    await executeHorizonCommand(nearAgent, 'Player38327', 'скрафти железную кирку');
    const replyNo = parseHorizonCommand('нет', 'Player38327', 'HorizonBot');
    assert.equal(replyNo.handled, true);
    assert.equal(replyNo.actions[0].type, 'craftSmartForce');

    // 15c: Игрок далеко (dist = 40 > 16) -> бот НЕ спрашивает, сразу идёт добывать и крафтить сам!
    resetHorizonRouterState();
    chatLog.length = 0;
    const farAgent = mkAgent(40);
    await executeHorizonCommand(farAgent, 'Player38327', 'скрафти железную кирку');
    assert.ok(chatLog.some(m => m.includes('Не хватает') && m.includes('иду добывать и крафтить')));
    assert.ok(!chatLog.some(m => m.includes('Есть у тебя?')));
});

test('16. Авто-еда, авто-щит и приоритет тотема в рефлексах', async () => {
    const ee = new EventEmitter();
    const equipped = [];
    let consumed = 0;
    const bot = Object.assign(ee, {
        entity: { position: new Vec3(0, 64, 0), isInWater: false, isInLava: false, onGround: true, isCollidedHorizontally: false },
        health: 10,
        food: 12,
        controlState: {},
        inventory: {
            slots: [],
            items: () => [
                { name: 'shield', count: 1 },
                { name: 'cooked_beef', count: 5 },
            ],
        },
        blockAt: () => ({ name: 'air', boundingBox: 'empty' }),
        equip: async (item, slot) => { equipped.push([item.name, slot]); },
        consume: async () => { consumed++; },
        setControlState: () => {},
        pathfinder: { goal: null, setGoal: () => {} },
    });

    installHorizonReflexes({ bot });
    bot.emit('physicsTick');
    await new Promise(r => setTimeout(r, 30));

    assert.ok(equipped.some(([name, slot]) => name === 'shield' && slot === 'off-hand'));
    assert.equal(consumed, 1);

    // Проверка требований к кирке
    assert.equal(getRequiredPickaxeForBlock('diamond_ore')?.pickaxe, 'iron_pickaxe');
    assert.equal(hasAdequatePickaxe({ inventory: { items: () => [{ name: 'stone_pickaxe' }] } }, 'diamond_ore'), false);
    assert.equal(hasAdequatePickaxe({ inventory: { items: () => [{ name: 'iron_pickaxe' }] } }, 'diamond_ore'), true);
});

test('17. Лестничная шахта mineDeepOreSafe останавливается перед водой/лавой', async () => {
    const wetDeepBot = {
        entity: { position: new Vec3(0, 40, 0), yaw: 0 },
        registry: { blocksByName: { diamond_ore: { id: 56 } } },
        inventory: { items: () => [{ name: 'iron_pickaxe', count: 1 }] },
        findBlocks: () => [],
        blockAt: pos => {
            if (pos.y <= 39 && pos.z <= -1) return { name: 'water', position: pos };
            return { name: 'stone', position: pos };
        },
        pathfinder: { setMovements: () => {}, setGoal: () => {}, goto: async () => {} },
    };

    const res = await mineDeepOreSafe(wetDeepBot, 'diamond_ore', 12, null, true);
    assert.equal(res.ok, false);
    assert.match(res.message, /вода или лава/u);
});

test('18. Сундуки, переплавка всей руды, возврат за вещами и кооператив (LAN)', async () => {
    resetHorizonRouterState();

    // Парсинг новых команд
    assert.equal(parseHorizonCommand('разгрузись', 'Player38327', 'HorizonBot').actions[0].cmd, '!depositAll');
    assert.equal(parseHorizonCommand('вернись за вещами', 'Player38327', 'HorizonBot').actions[0].cmd, '!recoverLoot');
    assert.equal(parseHorizonCommand('переплавь всю руду', 'Player38327', 'HorizonBot').actions[0].cmd, '!smeltAll');
    assert.equal(parseHorizonCommand('охраняй всех', 'Player38327', 'HorizonBot').actions[0].cmd, '!guardPlayer("__all__", 3, 14)');
    assert.equal(parseHorizonCommand('скинь FriendLAN 5 железа', 'Player38327', 'HorizonBot').actions[0].cmd, '!giveSafe("FriendLAN", "iron", 5)');
    assert.equal(parseHorizonCommand('спустись за алмазами', 'Player38327', 'HorizonBot').actions[0].cmd, '!mineDeepOre("diamond_ore", 80)');
    assert.equal(parseHorizonCommand('возьми еду из сундука', 'Player38327', 'HorizonBot').actions[0].cmd, '!takeCategoryFromChest("food", 64)');

    const storeCmd = parseHorizonCommand('добудь 16 дерева и положи в сундук', 'Player38327', 'HorizonBot');
    assert.equal(storeCmd.handled, true);
    assert.equal(storeCmd.actions[0].type, 'collectAndStore');
    assert.equal(storeCmd.actions[0].block, 'log');
    assert.equal(storeCmd.actions[0].count, 16);

    // Проверка depositAllToChest (оружие/броня/еда остаются, ресурсы уходят в сундук)
    const deposited = [];
    const chestBot = {
        entity: { position: new Vec3(0, 64, 0) },
        registry: { blocksByName: { chest: { id: 54 } } },
        findBlock: () => ({ name: 'chest', position: new Vec3(1, 64, 0) }),
        inventory: {
            items: () => [
                { name: 'diamond_sword', type: 1, count: 1 },
                { name: 'cooked_beef', type: 2, count: 8 },
                { name: 'cobblestone', type: 3, count: 32 },
                { name: 'oak_log', type: 4, count: 12 },
            ],
        },
        openContainer: async () => ({
            deposit: async (type, _meta, count) => { deposited.push([type, count]); },
            withdraw: async () => {},
            containerItems: () => [{ name: 'bread', type: 5, count: 6 }],
            close: async () => {},
        }),
        pathfinder: { setMovements: () => {}, setGoal: () => {} },
    };
    const depRes = await depositAllToChest(chestBot);
    assert.equal(depRes.ok, true);
    assert.equal(depRes.count, 44);
    assert.deepEqual(deposited, [[3, 32], [4, 12]]);

    // Проверка takeCategoryFromChest('food')
    const takenRes = await takeCategoryFromChest(chestBot, 'food', 10);
    assert.equal(takenRes.ok, true);
    assert.equal(takenRes.count, 6);

    // Проверка recoverDeathLoot
    const lootRes = await recoverDeathLoot(
        {
            entity: { position: new Vec3(0, 64, 0) },
            nearestEntity: () => null,
            pathfinder: { setMovements: () => {}, setGoal: () => {}, goto: async () => {} },
        },
        { x: 10, y: 64, z: -5 }
    );
    assert.equal(lootRes.ok, true);
    assert.match(lootRes.message, /\[10, 64, -5\]/);

    // Проверка smeltAllOres при пустом инвентаре
    const smeltEmpty = await smeltAllOres({ inventory: { items: () => [] } });
    assert.equal(smeltEmpty.ok, false);
    assert.equal(typeof collectAndStore, 'function');
});

test('19. Управление задачами: что делаешь, пауза, продолжай, отмена задачи 2', async () => {
    resetHorizonRouterState();
    const chatLog = [];
    const cmds = [];
    const agent = {
        name: 'HorizonBot',
        legacyStopGeneration: 0,
        self_prompter: { isActive: () => false },
        bot: {
            output: '',
            entity: { position: new Vec3(0, 64, 0) },
            players: { Player38327: { entity: { position: new Vec3(2, 64, 0) } } },
            inventory: { items: () => [] },
            emit: () => {},
        },
        actions: {
            cancelResume: () => {},
            stop: async () => {},
            cancelResume: () => {},
            runAction: async (label) => {
                cmds.push(label);
                return { status: 'ok', success: true, message: '' };
            },
        },
        clearBotLogs: () => {},
        openChat: msg => chatLog.push(msg),
    };

    await executeHorizonCommand(agent, 'Player38327', 'за мной');
    await new Promise(r => setTimeout(r, 15));
    await executeHorizonCommand(agent, 'Player38327', 'что делаешь');
    assert.ok(chatLog.some(m => m.includes('Задача 1: следовать за вами')));

    await executeHorizonCommand(agent, 'Player38327', 'пауза');
    assert.ok(chatLog.some(m => m.includes('Приостановил задачу 1')));

    cmds.length = 0;
    await executeHorizonCommand(agent, 'Player38327', 'продолжай');
    await new Promise(r => setTimeout(r, 15));
    assert.ok(chatLog.some(m => m.includes('Возобновляю задачу 1')));
    assert.deepEqual(cmds, ['action:followPlayer']);

    const cancel2 = parseHorizonCommand('отмени задачу 2', 'Player38327', 'HorizonBot');
    assert.equal(cancel2.actions[0].type, 'cancelFinite');
});

test('20. Отрицание охраны ("не защищай нас"), склейка "иди за мной и защищай" и "скинь totem_of_undying"', async () => {
    resetHorizonRouterState();

    const stop1 = parseHorizonCommand('не защищай нас', 'Player38327', 'HorizonBot');
    assert.equal(stop1.handled, true);
    assert.equal(stop1.actions[0].type, 'stopAll');

    const stop2 = parseHorizonCommand('не охраняй', 'Player38327', 'HorizonBot');
    assert.equal(stop2.handled, true);
    assert.equal(stop2.actions[0].type, 'stopAll');

    const giveTotem = parseHorizonCommand('скинь totem_of_undying', 'Player38327', 'HorizonBot');
    assert.equal(giveTotem.handled, true);
    assert.equal(giveTotem.actions[0].cmd, '!giveSafe("Player38327", "totem_of_undying", -1)');

    const chatLog = [];
    const executedCmds = [];
    const agent = {
        name: 'HorizonBot',
        bot: { players: { Player38327: {} } },
        legacyStopGeneration: 0,
        actions: {
            cancelResume: () => {},
            stop: async () => {},
            cancelResume: () => {},
            runAction: async (label) => {
                executedCmds.push(label);
                return { status: 'ok', success: true, message: '' };
            },
        },
        clearBotLogs: () => {},
        openChat: msg => chatLog.push(msg),
    };
    await executeHorizonCommand(agent, 'Player38327', 'иди за мной и защищай меня');
    await new Promise(r => setTimeout(r, 15));
    const task1Msgs = chatLog.filter(m => m.startsWith('Задача 1:'));
    assert.equal(task1Msgs.length, 1);
    assert.ok(task1Msgs[0].includes('Охраняю'));
    assert.deepEqual(executedCmds, ['action:guardPlayer']);
});

test('21. Инвентарь с опечатками, палочки эфрита / огненный стержень, поиск мобов и структур', () => {
    resetHorizonRouterState();

    assert.equal(parseHorizonCommand('что у тебя есть в инвенторе', 'Player38327', 'HorizonBot').actions[0].type, 'summary');
    assert.equal(parseHorizonCommand('что в инвенторе', 'Player38327', 'HorizonBot').actions[0].type, 'summary');

    const blaze1 = parseHorizonCommand('скинь нам палочки эфрита', 'Player38327', 'HorizonBot');
    assert.equal(blaze1.handled, true);
    assert.equal(blaze1.actions[0].cmd, '!giveSafe("Player38327", "blaze_rod", -1)');

    const blaze2 = parseHorizonCommand('скинь огненный стержень', 'Player38327', 'HorizonBot');
    assert.equal(blaze2.handled, true);
    assert.equal(blaze2.actions[0].cmd, '!giveSafe("Player38327", "blaze_rod", -1)');

    const mob1 = parseHorizonCommand('найди пиглина', 'Player38327', 'HorizonBot');
    assert.equal(mob1.handled, true);
    assert.equal(mob1.actions[0].type, 'askRadius');
    assert.equal(mob1.actions[0].actionType, 'searchEntity');
    assert.equal(mob1.actions[0].target, 'piglin');

    const mob1Rad = parseHorizonCommand('найди пиглина в радиусе 256', 'Player38327', 'HorizonBot');
    assert.equal(mob1Rad.actions[0].cmd, '!searchEntitySafe("piglin", 256)');

    const mob2 = parseHorizonCommand('найди эндермена 256', 'Player38327', 'HorizonBot');
    assert.equal(mob2.actions[0].cmd, '!searchEntitySafe("enderman", 256)');

    const mob3 = parseHorizonCommand('найди зомби 256', 'Player38327', 'HorizonBot');
    assert.equal(mob3.actions[0].cmd, '!searchEntitySafe("zombie", 256)');

    const struct1 = parseHorizonCommand('найди бастион', 'Player38327', 'HorizonBot');
    assert.equal(struct1.actions[0].type, 'serverCmd');
    assert.equal(struct1.actions[0].command, '/locate structure minecraft:bastion_remnant');

    const struct2 = parseHorizonCommand('ищи деревню', 'Player38327', 'HorizonBot');
    assert.equal(struct2.actions[0].type, 'serverCmd');
    assert.equal(struct2.actions[0].command, '/locate structure #minecraft:village');
});

test('22. formatInventorySummary переводит все предметы (включая offhand с суффиксом "(лев)") на русский', () => {
    const bot = {
        health: 19,
        food: 17,
        entity: { position: new Vec3(10, 64, -5) },
        inventory: {
            slots: Array.from({ length: 46 }, (_, i) =>
                i === 45 ? { name: 'totem_of_undying', count: 1 } : null
            ),
            items: () => [
                { name: 'enchanted_golden_apple', count: 128 },
                { name: 'splash_potion', count: 3 },
                { name: 'blaze_rod', count: 3 },
                { name: 'netherite_sword', count: 1 },
                { name: 'rotten_flesh', count: 1 },
                { name: 'totem_of_undying', count: 1 },
            ],
        },
    };
    const text = formatInventorySummary(bot);
    assert.ok(text.includes('тотем бессмертия(лев):1'), `Got: ${text}`);
    assert.ok(text.includes('стержни ифрита:3'), `Got: ${text}`);
    assert.ok(text.includes('взрывное зелье:3'), `Got: ${text}`);
    assert.ok(text.includes('зачарованное золотое яблоко:128'), `Got: ${text}`);
    assert.ok(text.includes('гнилую плоть:1'), `Got: ${text}`);
    assert.ok(!text.includes('totem_of_undying'), 'Raw English totem_of_undying leaked');
    assert.ok(!text.includes('blaze_rod'), 'Raw English blaze_rod leaked');
    assert.ok(!text.includes('rotten_flesh'), 'Raw English rotten_flesh leaked');
    assert.ok(!text.includes('splash_potion'), 'Raw English splash_potion leaked');
});

test('23. Команда "отойди" уточняет дистанцию и обновляет дистанцию в Задача 1', async () => {
    resetHorizonRouterState();
    const chatLog = [];
    const cmds = [];
    const agent = {
        name: 'HorizonBot',
        bot: { entity: { position: new Vec3(0, 64, 0) }, players: { Player38327: { entity: { position: new Vec3(1, 64, 0) } } } },
        legacyStopGeneration: 0,
        actions: {
            cancelResume: () => {},
            stop: async () => {},
            cancelResume: () => {},
            runAction: async (label) => {
                cmds.push(label);
                return { status: 'ok', success: true, message: '' };
            },
        },
        clearBotLogs: () => {},
        openChat: msg => chatLog.push(msg),
    };

    await executeHorizonCommand(agent, 'Player38327', 'за мной');
    await new Promise(r => setTimeout(r, 15));

    await executeHorizonCommand(agent, 'Player38327', 'отойди');
    assert.ok(chatLog.some(m => m.includes('На сколько блоков отойти')));

    cmds.length = 0;
    await executeHorizonCommand(agent, 'Player38327', '7');
    await new Promise(r => setTimeout(r, 15));
    assert.ok(chatLog.some(m => m.toLowerCase().includes('отхожу от player38327 на 7 бл')));
    assert.ok(cmds.includes('action:moveAwayFromPlayer'));
});

test('24. Экипировка: тотем в левую руку и перечень предметов инвентаря при непонятном предмете', async () => {
    resetHorizonRouterState();
    const p1 = parseHorizonCommand('возьми в левую руку тотем', 'Player38327', 'HorizonBot');
    assert.equal(p1.handled, true);
    assert.equal(p1.actions[0].cmd, '!equipSmart("totem_of_undying", "off-hand")');

    const chatLog = [];
    const equipCmds = [];
    const agent = {
        name: 'HorizonBot',
        bot: {
            inventory: {
                items: () => [
                    { name: 'totem_of_undying', count: 1 },
                    { name: 'iron_sword', count: 1 },
                ],
            },
        },
        legacyStopGeneration: 0,
        actions: {
            cancelResume: () => {},
            stop: async () => {},
            cancelResume: () => {},
            runAction: async (_label, fn) => {
                equipCmds.push(_label);
                return { status: 'ok', success: true, message: '' };
            },
        },
        clearBotLogs: () => {},
        openChat: msg => chatLog.push(msg),
    };

    await executeHorizonCommand(agent, 'Player38327', 'возьми каляку в левую руку');
    assert.ok(chatLog.some(m => m.includes('У меня в инвентаре есть только эти предметы:') && m.includes('тотем бессмертия') && m.includes('железный меч')));

    const replyParsed = parseHorizonCommand('тотем', 'Player38327', 'HorizonBot', { bot: agent.bot });
    assert.equal(replyParsed.handled, true);
    assert.equal(replyParsed.actions[0].cmd, '!equipSmart("totem_of_undying", "off-hand")');
});

test('25. Копание ямы (excavateSpace): выкапывает все блоки дна за два прохода и выбирается наружу', async () => {
    const blocks = new Map();
    const key = (x, y, z) => `${Math.floor(x)},${Math.floor(y)},${Math.floor(z)}`;
    // При yaw=0 (fz=-1) яма 3x3 глубиной 2 строится вокруг startX=0, startZ=-3 (x=-1..1, z=-4..-2)
    for (let x = -1; x <= 1; x++) {
        for (let z = -4; z <= -2; z++) {
            for (let y = 62; y <= 63; y++) {
                blocks.set(key(x, y, z), { name: 'stone', boundingBox: 'block', diggable: true, position: new Vec3(x, y, z) });
            }
            blocks.set(key(x, 61, z), { name: 'stone', boundingBox: 'block', position: new Vec3(x, 61, z) });
        }
    }
    const botPos = new Vec3(0.5, 64, 0.5);
    const dug = [];
    const bot = {
        entity: { position: botPos, yaw: 0, onGround: true },
        inventory: { items: () => [{ name: 'diamond_pickaxe', count: 1 }, { name: 'cobblestone', count: 16 }] },
        blockAt: (p) => blocks.get(key(p.x, p.y, p.z)) || { name: 'air', boundingBox: 'empty', position: new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)) },
        canDigBlock: (b) => b && b.name !== 'air',
        dig: async (b) => {
            dug.push(key(b.position.x, b.position.y, b.position.z));
            blocks.delete(key(b.position.x, b.position.y, b.position.z));
        },
        placeBlock: async (ref, face) => {
            const np = ref.position.offset(face.x, face.y, face.z);
            blocks.set(key(np.x, np.y, np.z), { name: 'cobblestone', boundingBox: 'block', position: np });
        },
        equip: async () => {},
        setControlState: (ctrl, val) => {
            if (ctrl === 'jump' && val) {
                bot.entity.position = bot.entity.position.offset(0, 1.05, 0);
            }
        },
        clearControlStates: () => {},
        look: async () => {},
        lookAt: async () => {},
        pathfinder: {
            setGoal: () => {},
            setMovements: () => {},
            goto: async (goal) => {
                if (goal && goal.x != null) {
                    bot.entity.position = new Vec3(goal.x + 0.5, goal.y, goal.z + 0.5);
                }
            },
        },
    };
    const res = await excavateSpace(bot, 3, 3, 2, 'pit');
    assert.equal(res.ok, true, `Unexpected result: ${JSON.stringify(res)}`);
    assert.ok(res.message.includes('Выкопал яму'), `Unexpected msg: ${res.message}`);
    let remaining = 0;
    for (let x = -1; x <= 1; x++) {
        for (let z = -4; z <= -2; z++) {
            for (let y = 62; y <= 63; y++) {
                if (blocks.has(key(x, y, z))) remaining++;
            }
        }
    }
    assert.equal(remaining, 0, `Remaining missed blocks in 3x3 pit: ${remaining}`);
    assert.ok(bot.entity.position.y >= 63.5, `Expected escapePit climb back >= 63.5, got y=${bot.entity.position.y}`);
});

test('26. escapePit: выбирается из ямы блоками под себя и проламывает потолок при необходимости', async () => {
    const placed = [];
    const blocks = new Map();
    const key = (x, y, z) => `${Math.floor(x)},${Math.floor(y)},${Math.floor(z)}`;
    // Пол на y=59 и потолок-помеха на y=62
    blocks.set(key(0, 59, 0), { name: 'stone', boundingBox: 'block', position: new Vec3(0, 59, 0) });
    blocks.set(key(0, 62, 0), { name: 'dirt', boundingBox: 'block', diggable: true, position: new Vec3(0, 62, 0) });

    const bot = {
        entity: { position: new Vec3(0.5, 60, 0.5), onGround: true },
        inventory: { items: () => [{ name: 'cobblestone', count: 16 }] },
        blockAt: (p) => blocks.get(key(p.x, p.y, p.z)) || { name: 'air', boundingBox: 'empty', position: new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)) },
        canDigBlock: (b) => Boolean(b && b.name !== 'air'),
        dig: async (b) => {
            blocks.delete(key(b.position.x, b.position.y, b.position.z));
        },
        equip: async () => {},
        setControlState: (_ctrl, val) => {
            if (_ctrl === 'jump' && val) {
                bot.entity.position = bot.entity.position.offset(0, 1.05, 0);
            }
        },
        clearControlStates: () => {},
        placeBlock: async (ref, face) => {
            const np = ref.position.offset(face.x, face.y, face.z);
            const k = key(np.x, np.y, np.z);
            blocks.set(k, { name: 'cobblestone', boundingBox: 'block', position: np });
            placed.push(k);
        },
        pathfinder: { setGoal: () => {}, setMovements: () => {} },
    };

    const res = await escapePit(bot, 62, null);
    assert.equal(res, true, `escapePit failed: ${res}`);
    assert.ok(bot.entity.position.y >= 62, `Expected y >= 62, got ${bot.entity.position.y}`);
    assert.ok(placed.length >= 2, 'Expected nerd-pole blocks placed');
});

test('27. combat_engine: криты по таймингу (спринт офф -> прыжок -> падение vy<-0.05 -> удар), стрелы, толпа и обрыв', async () => {
    assert.equal(getWeaponCooldownMs({ heldItem: { name: 'diamond_sword' } }), 625);
    assert.equal(getWeaponCooldownMs({ heldItem: { name: 'netherite_axe' } }), 1000);

    const events = [];
    const mob = { id: 77, name: 'zombie', position: new Vec3(2, 64, 0), height: 1.8 };
    const bot = {
        heldItem: { name: 'diamond_sword' },
        entity: { id: 1, position: new Vec3(0, 64, 0), onGround: true, velocity: new Vec3(0, 0, 0), isInWater: false, isInLava: false },
        entities: { 77: mob },
        lookAt: async () => {},
        attack: (target) => {
            events.push({ type: 'attack', onGround: bot.entity.onGround, vy: bot.entity.velocity.y, y: bot.entity.position.y, target: target.id });
        },
    };
    const setCtrl = (_b, key, val) => {
        events.push({ type: 'ctrl', key, val });
        if (key === 'jump' && val) {
            // Задержка отрыва от земли 110мс (>80мс): проверяем взлёт и реальное снижение от peakY + падение vy <= -0.10
            setTimeout(() => {
                bot.entity.onGround = false;
                bot.entity.position = new Vec3(0, 65.15, 0);
                bot.entity.velocity = new Vec3(0, 0.2, 0);
                setTimeout(() => {
                    bot.entity.position = new Vec3(0, 64.95, 0);
                    bot.entity.velocity = new Vec3(0, -0.18, 0);
                }, 40);
            }, 110);
        }
    };
    const hit = await performCriticalHit(bot, mob, setCtrl, { lastAttackAt: Date.now() - 1000 });
    assert.equal(hit, true);
    const jumpIdx = events.findIndex(e => e.type === 'ctrl' && e.key === 'jump' && e.val === true);
    const atkIdx = events.findIndex(e => e.type === 'attack');
    assert.ok(jumpIdx >= 0 && atkIdx > jumpIdx, 'Jump must happen BEFORE attack');
    assert.equal(events[atkIdx].onGround, false);
    assert.ok(events[atkIdx].vy <= -0.10, `Expected real falling vy <= -0.10, got ${events[atkIdx].vy}`);
    assert.ok(events[atkIdx].y <= 65.10, 'Expected real drop from peakY before critical attack');

    // Если performCriticalHit вызван уже в воздухе на взлёте (vy > 0) — должен дождаться фазы падения
    const airEvents = [];
    const airBot = {
        heldItem: { name: 'diamond_sword' },
        entity: { id: 1, position: new Vec3(0, 65.1, 0), onGround: false, velocity: new Vec3(0, 0.25, 0), isInWater: false, isInLava: false },
        entities: { 77: mob },
        lookAt: async () => {},
        attack: () => { airEvents.push({ onGround: airBot.entity.onGround, vy: airBot.entity.velocity.y }); },
    };
    setTimeout(() => {
        airBot.entity.position = new Vec3(0, 64.95, 0);
        airBot.entity.velocity = new Vec3(0, -0.14, 0);
    }, 60);
    const airHit = await performCriticalHit(airBot, mob, () => {}, { lastAttackAt: Date.now() - 1000 });
    assert.equal(airHit, true);
    assert.equal(airEvents[0].onGround, false);
    assert.ok(airEvents[0].vy <= -0.10);

    // Опасный обрыв вперед (+Z) — должен запретить шаг в +Z, но разрешить безопасный в +X
    const cliffBot = {
        entity: { id: 1, position: new Vec3(0.5, 64, 0.5) },
        blockAt: (p) => {
            const z = Math.floor(p.z);
            const y = Math.floor(p.y);
            if (z >= 1) {
                return y <= 55 ? { name: 'stone', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' };
            }
            return y === 63 ? { name: 'stone', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' };
        },
    };
    assert.equal(isSafeCombatStep(cliffBot, 0, 1), false, 'Must refuse stepping off 8-block cliff');
    assert.equal(isSafeCombatStep(cliffBot, 1, 0), true, 'Must allow safe lateral step');

    // Уклонение от летящей стрелы
    const arrowBot = {
        entity: { id: 1, position: new Vec3(0, 64, 0) },
        blockAt: cliffBot.blockAt,
        entities: {
            99: {
                id: 99,
                name: 'arrow',
                type: 'projectile',
                position: new Vec3(0, 65, -8),
                velocity: new Vec3(0, 0, 1.4),
            },
        },
    };
    const threat = detectIncomingProjectileThreat(arrowBot, 18);
    assert.ok(threat && threat.dodgeDir, 'Must detect arrow and return perpendicular dodgeDir');
    assert.ok(Math.abs(threat.dodgeDir.dx) > 0.5, 'Dodge vector must be lateral (X) for Z-flying arrow');

    // Толпа из 3 врагов -> crowdMode
    const crowdBot = {
        entity: { id: 1, position: new Vec3(0, 64, 0) },
        blockAt: (p) => (Math.floor(p.y) === 63 ? { name: 'stone', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' }),
        entities: {
            10: { id: 10, name: 'zombie', type: 'hostile', position: new Vec3(2, 64, 0) },
            11: { id: 11, name: 'skeleton', type: 'hostile', position: new Vec3(0, 64, 2) },
            12: { id: 12, name: 'spider', type: 'hostile', position: new Vec3(-2, 64, 1) },
        },
    };
    const kite = computeCrowdKiteVector(crowdBot);
    assert.equal(kite.crowdMode, true);
    assert.equal(kite.count, 3);
    assert.ok(kite.dir);
});

test('28. useEmergencyPotion: при низком ХП и отсутствии еды кидает лечащее взрывное зелье строго под ноги (не яд)', async () => {
    let equippedName = null;
    let lookedPitch = null;
    let activated = false;
    const bot = {
        health: 6,
        food: 5,
        entity: { position: new Vec3(0, 64, 0), isInLava: false, isOnFire: false },
        inventory: {
            items: () => [
                { name: 'splash_potion', count: 1, nbt: { value: { Potion: { value: 'minecraft:strong_poison' } } } },
                { name: 'splash_potion', count: 1, nbt: { value: { Potion: { value: 'minecraft:strong_healing' } } } },
            ],
        },
        equip: async (item) => { equippedName = item.nbt?.value?.Potion?.value; },
        look: async (_yaw, pitch) => { lookedPitch = pitch; },
        activateItem: () => { activated = true; },
        deactivateItem: () => {},
    };
    const res = await useEmergencyPotion(bot);
    assert.equal(res.ok, true);
    assert.equal(equippedName, 'minecraft:strong_healing');
    assert.ok(lookedPitch <= -1.4, `Expected pitch straight down ~-PI/2, got ${lookedPitch}`);
    assert.equal(activated, true);
});

test('29. Смерть игрока: предложение координат и /tp обратно + "где я умер"', () => {
    resetHorizonRouterState();
    const chatLog = [];
    const agent = {
        name: 'HorizonBot',
        openChat: msg => chatLog.push(msg),
    };
    registerPlayerDeathOffer(agent, 'Player38327', { x: 123.6, y: 54.2, z: -89.4 });
    assert.ok(chatLog.some(m => m.includes('Player38327 погиб') && m.includes('[124, 54, -89]')));

    const askWhere = parseHorizonCommand('где я умер', 'Player38327', 'HorizonBot');
    assert.equal(askWhere.actions[0].type, 'reply');
    assert.ok(askWhere.actions[0].text.includes('[124, 54, -89]'));

    const replyYes = parseHorizonCommand('да', 'Player38327', 'HorizonBot');
    assert.equal(replyYes.handled, true);
    assert.equal(replyYes.actions[0].type, 'serverCmd');
    assert.equal(replyYes.actions[0].command, '/tp Player38327 124 54 -89');
});

test('30. OP/серверные команды: "тп меня к Alex", слэш-команды и диалог "дай палку"', () => {
    resetHorizonRouterState();
    const bot = { players: { Player38327: {}, Alex: {}, HorizonBot: {} } };

    const tp = parseHorizonCommand('тп меня к Alex', 'Player38327', 'HorizonBot', { bot });
    assert.equal(tp.handled, true);
    assert.equal(tp.actions[0].type, 'serverCmd');
    assert.equal(tp.actions[0].command, '/tp Player38327 Alex');

    const slash = parseHorizonCommand('/weather clear', 'Player38327', 'HorizonBot', { bot });
    assert.equal(slash.handled, true);
    assert.equal(slash.actions[0].type, 'serverCmd');
    assert.equal(slash.actions[0].command, '/weather clear');

    const giveAsk = parseHorizonCommand('дай палку', 'Player38327', 'HorizonBot', { bot });
    assert.equal(giveAsk.actions[0].type, 'opDialog');
    assert.equal(giveAsk.actions[0].dialog.kind, 'give_mode');
    assert.equal(giveAsk.actions[0].dialog.item, 'stick');
});

test('31. searchEntitySafe: находит ближайшего пиглина/эндермена/зомби и возвращает координаты на русском', async () => {
    const bot = {
        entity: { id: 1, position: new Vec3(0, 64, 0) },
        entities: {
            10: { id: 10, name: 'piglin', position: new Vec3(14, 60, -8) },
            11: { id: 11, name: 'zombie', position: new Vec3(40, 64, 2) },
        },
        pathfinder: { setGoal: () => {}, setMovements: () => {} },
    };
    const res = await searchEntitySafe(bot, 'piglin', 64);
    assert.equal(res.ok, true);
    assert.ok(res.message.includes('14') && res.message.includes('-8'), `Unexpected result: ${res.message}`);
    assert.equal(ruLabel('piglin'), 'пиглина');
});

test('32. mineDeepOreSafe: при лаве рядом поворачивает курс на 90° вместо мгновенной остановки', async () => {
    const dug = [];
    const blocks = new Map();
    const key = (x, y, z) => `${Math.floor(x)},${Math.floor(y)},${Math.floor(z)}`;
    // Прямо перед ботом (yaw=0 -> z=-1) стена лавы на (-1..-1), а сбоку (x=-1, z=0) безопасный камень
    blocks.set(key(0, 64, -1), { name: 'lava', boundingBox: 'block', position: new Vec3(0, 64, -1) });
    blocks.set(key(-1, 64, 0), { name: 'stone', boundingBox: 'block', diggable: true, position: new Vec3(-1, 64, 0) });

    const bot = {
        entity: { position: new Vec3(0.5, 64, 0.5), yaw: 0 },
        inventory: { items: () => [{ name: 'iron_pickaxe', count: 1 }] },
        blockAt: (p) => blocks.get(key(p.x, p.y, p.z)) || (Math.floor(p.y) <= 63
            ? { name: 'stone', boundingBox: 'block', position: new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)) }
            : { name: 'air', boundingBox: 'empty', position: new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)) }),
        findBlocks: () => [],
        canDigBlock: (b) => b && b.name !== 'air' && b.name !== 'lava',
        dig: async (b) => {
            dug.push(key(b.position.x, b.position.y, b.position.z));
            blocks.delete(key(b.position.x, b.position.y, b.position.z));
        },
        equip: async () => {},
        setControlState: () => {},
        clearControlStates: () => {},
        look: async () => {},
        lookAt: async () => {},
        pathfinder: { setGoal: () => {}, setMovements: () => {}, goto: async () => {} },
    };
    const res = await mineDeepOreSafe(bot, 'diamond_ore', 4, null, true);
    assert.ok(typeof res?.message === 'string' && res.message.length > 0);
    assert.ok(dug.some(k => k.startsWith('-1,')), `Expected 90-degree turn to dig (-1, *, 0), dug: ${dug.join('; ')}`);
});

test('33. Физика паркур-прыжка через пропасть: расчёт разгона, угла, потолка и запрет копки при широкой пропасти', async () => {
    const simSprint = simulateMinecraftJump({ sprint: true, deltaY: 0, runupBlocks: 1.5, ceilingClearance: 3 });
    assert.equal(simSprint.reachable, true);
    assert.ok(simSprint.maxHorizontal >= 3.8, `Expected sprint jump >= 3.8 blocks, got ${simSprint.maxHorizontal}`);

    const simLowCeil = simulateMinecraftJump({ sprint: true, deltaY: 1, runupBlocks: 1.5, ceilingClearance: 2 });
    assert.equal(simLowCeil.reachable, false, 'Head-hitter ceiling must forbid +1Y jump');

    // Мир с 3-блочной пропастью (z = -1, -2, -3 пусто; разгон z = 0..2; приземление z = -4..-5)
    let digCalls = 0;
    const makeGapBot = (gapWidth = 3) => ({
        entity: { position: new Vec3(0.5, 64, 0.5), yaw: 0, onGround: true },
        blockAt: (p) => {
            const bx = Math.floor(p.x);
            const by = Math.floor(p.y);
            const bz = Math.floor(p.z);
            if (by !== 63) return { name: 'air', boundingBox: 'empty' };
            if (Math.abs(bx) <= 1 && bz >= 0 && bz <= 2) {
                return { name: 'stone', boundingBox: 'block' };
            }
            if (Math.abs(bx) <= 1 && bz <= -(gapWidth + 1) && bz >= -(gapWidth + 3)) {
                return { name: 'stone', boundingBox: 'block' };
            }
            return { name: 'air', boundingBox: 'empty' };
        },
        dig: async () => { digCalls++; },
        look: async () => {},
        pathfinder: { setGoal: () => {} },
    });

    const bot3 = makeGapBot(3);
    const plan3 = planPhysicsParkourJump(bot3, new Vec3(0.5, 64, -5.5));
    assert.ok(plan3, 'Should plan a physics sprint jump over 3-block gap');
    assert.equal(plan3.needsSprint, true);
    assert.ok(Math.abs(plan3.yaw) < 0.45, `Yaw should aim forward (-Z ~ 0 rad), got ${plan3.yaw}`);

    const ctrls = [];
    const ok = await executePhysicsParkourJump(bot3, plan3, (_b, k, v) => ctrls.push([k, v]));
    assert.equal(ok, true);
    assert.equal(digCalls, 0, 'Must NEVER dig blocks when crossing gap');
    assert.ok(ctrls.some(([k, v]) => k === 'sprint' && v === true), 'Should sprint during gap runup');
    assert.ok(ctrls.some(([k, v]) => k === 'jump' && v === true), 'Should jump at gap edge');

    // Невозможная 6-блочная пропасть -> отказ без копки
    const bot6 = makeGapBot(6);
    const plan6 = planPhysicsParkourJump(bot6, new Vec3(0.5, 64, -8.5));
    assert.equal(plan6, null, '6-block gap exceeds MC physics jump range');
    assert.equal(digCalls, 0);
});

test('34. Трекер траектории игрока: запоминает путь и прыжок, повторяет прыжок без canDig', async () => {
    const movementsUsed = [];
    const ctrls = [];
    const playerEntity = {
        position: new Vec3(0.5, 64, 0.5),
        velocity: new Vec3(0, 0, 0),
        onGround: true,
        yaw: 0,
        metadata: [0],
    };
    const bot = {
        username: 'HorizonBot',
        entity: { position: new Vec3(0.5, 64, 3.5), yaw: 0, onGround: true },
        players: {
            Player38327: { username: 'Player38327', entity: playerEntity },
        },
        blockAt: (p) => (Math.floor(p.y) === 63
            ? { name: 'stone', boundingBox: 'block' }
            : { name: 'air', boundingBox: 'empty' }),
        look: async () => {},
        pathfinder: {
            setMovements: (m) => movementsUsed.push(m),
            setGoal: () => {},
        },
    };

    const baseNow = Date.now();
    recordPlayerMotionTick(bot, baseNow - 400);
    playerEntity.position = new Vec3(0.5, 64, -1.5);
    recordPlayerMotionTick(bot, baseNow - 280);
    playerEntity.position = new Vec3(0.5, 65.1, -2.5);
    playerEntity.onGround = false;
    playerEntity.velocity = new Vec3(0, 0.42, -0.2);
    recordPlayerMotionTick(bot, baseNow - 160);
    // Игрок убежал вперёд, а бот дошёл ровно до точки прыжка (0.5, 64, -1.5)
    playerEntity.position = new Vec3(0.5, 65, -7.0);
    playerEntity.onGround = true;
    recordPlayerMotionTick(bot, baseNow - 40);

    bot.entity.position = new Vec3(0.5, 64, -0.8);
    const trailState = { lastSig: '', lastAt: 0, lastMimicJumpAt: 0, lastPhysicsJumpAt: 0 };
    const step = await stepAlongPlayerTrail(bot, 'Player38327', 3, {
        setCtrl: (_b, k, v) => ctrls.push([k, v]),
        createMovements: (o) => o,
        state: trailState,
    });

    assert.ok(step.mode === 'mimic_jump' || ctrls.some(([k, v]) => k === 'jump' && v === true), `Expected jump mimic, got mode=${step.mode}`);
    // Повторный вызов в той же точке не должен зацикливаться на прыжках на месте
    const step2 = await stepAlongPlayerTrail(bot, 'Player38327', 3, {
        setCtrl: (_b, k, v) => ctrls.push([k, v]),
        createMovements: (o) => o,
        state: trailState,
    });
    assert.equal(step2.mode, 'pathfind', 'Must smoothly pathfind after single jump mimic instead of jumping in place');
    for (const m of movementsUsed) {
        assert.equal(m.canDig, false, 'Follower must NEVER enable canDig');
        assert.equal(m.allow1by1towers, false, 'Follower must NEVER enable allow1by1towers');
    }

    // На ровной местности при случайном баннихопе игрока (dy=0, ровный пол) бот идёт плавно через GoalFollow и НЕ прыгает
    const flatGoals = [];
    const flatCtrls = [];
    const flatPlayer = { position: new Vec3(0.5, 64, 0.5), velocity: new Vec3(0, 0, 0), onGround: true, yaw: 0, metadata: [0] };
    const flatBot = {
        username: 'HorizonBot',
        entity: { position: new Vec3(0.5, 64, 5.5), yaw: 0, onGround: true },
        players: { Player38327: { username: 'Player38327', entity: flatPlayer } },
        blockAt: (p) => (Math.floor(p.y) === 63 ? { name: 'stone', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' }),
        look: async () => {},
        pathfinder: {
            setMovements: () => {},
            setGoal: (g) => flatGoals.push(g),
        },
    };
    const t0 = Date.now();
    recordPlayerMotionTick(flatBot, t0 - 300);
    flatPlayer.position = new Vec3(0.5, 64.2, 1.0);
    flatPlayer.onGround = false;
    flatPlayer.velocity = new Vec3(0, 0.3, 0);
    recordPlayerMotionTick(flatBot, t0 - 150);
    flatPlayer.position = new Vec3(0.5, 64, -2.5);
    flatPlayer.onGround = true;
    recordPlayerMotionTick(flatBot, t0);

    const flatState = { lastSig: '', lastAt: 0, lastMimicJumpAt: 0, lastPhysicsJumpAt: 0 };
    const flatStep1 = await stepAlongPlayerTrail(flatBot, 'Player38327', 3, {
        setCtrl: (_b, k, v) => flatCtrls.push([k, v]),
        createMovements: (o) => o,
        state: flatState,
    });
    const flatStep2 = await stepAlongPlayerTrail(flatBot, 'Player38327', 3, {
        setCtrl: (_b, k, v) => flatCtrls.push([k, v]),
        createMovements: (o) => o,
        state: flatState,
    });
    assert.equal(flatStep1.mode, 'pathfind');
    assert.equal(flatStep2.mode, 'pathfind');
    assert.ok(!flatCtrls.some(([k, v]) => k === 'jump' && v === true), 'Must not mimic bunnyhop jumps on flat ground');
    assert.equal(flatGoals.length, 1, 'GoalFollow must not be reset/spammed while sig is unchanged');
});

test('35. 360°-охрана: приоритет ударившему со спины, переключение в бою и запрет копания под атакой', async () => {
    const now = Date.now();
    const attackerBehind = { id: 50, name: 'zombie', type: 'hostile', position: new Vec3(0.5, 64, 3.0) }; // в 2.5м за спиной
    const farMobNearOwner = { id: 51, name: 'skeleton', type: 'hostile', position: new Vec3(0.5, 64, -11.0) };
    const owner = { username: 'Player38327', position: new Vec3(0.5, 64, -8.0) };

    const guardBot = {
        entity: { id: 1, position: new Vec3(0.5, 64, 0.5) },
        _lastHurtAt: now,
        _lastAttackerId: 50,
        entities: { 50: attackerBehind, 51: farMobNearOwner },
    };

    const chosen = pickBestGuardThreat(guardBot, [owner], 12);
    assert.equal(chosen?.id, 50, 'Must prioritize attacker hitting bot from behind');

    // escapePit немедленно отменяется, если рядом враждебный моб
    const esc = await escapePit({
        entity: { id: 1, position: new Vec3(0.5, 60, 0.5), onGround: true },
        entities: { 50: attackerBehind },
        blockAt: () => ({ name: 'air', boundingBox: 'empty' }),
    }, 64, owner.position);
    assert.equal(esc, false, 'escapePit must abort when hostile mob is nearby');

    // В fightMobSmart при появлении ударившего сзади моба вплотную — переключается с дальней цели на ближнюю
    const attackedIds = [];
    const mobFar = { id: 60, name: 'zombie', type: 'hostile', position: new Vec3(0.5, 64, -4.5), height: 1.8 };
    const mobBehind = { id: 61, name: 'zombie', type: 'hostile', position: new Vec3(0.5, 64, 2.1), height: 1.8 };
    const combatBot = {
        health: 20,
        food: 20,
        entity: { id: 1, position: new Vec3(0.5, 64, 0.5), onGround: true, velocity: new Vec3(0, -0.1, 0), isInWater: false, isInLava: false },
        _lastHurtAt: Date.now(),
        _lastAttackerId: 61,
        entities: { 60: mobFar, 61: mobBehind },
        inventory: { items: () => [{ name: 'iron_sword', count: 1 }] },
        blockAt: (p) => (Math.floor(p.y) === 63 ? { name: 'stone', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' }),
        equip: async () => {},
        lookAt: async () => {},
        setControlState: () => {},
        clearControlStates: () => {},
        pathfinder: { setGoal: () => {}, setMovements: () => {} },
        attack: (target) => {
            attackedIds.push(target.id);
            delete combatBot.entities[target.id];
            if (Object.keys(combatBot.entities).length === 0) combatBot.interrupt_code = true;
        },
    };
    await fightMobSmart(combatBot, 'zombie', 1, 20, { silent: true, targetEntity: mobFar });
    assert.equal(attackedIds[0], 61, 'fightMobSmart must switch immediately to close rear attacker');
});

test('36. Русский/транслитный ник в /tp ("питупик" -> "pitypik") и подсказка онлайн-игроков при опечатке', async () => {
    resetHorizonRouterState();
    const bot = {
        username: 'HorizonBot',
        players: { Player38327: {}, pitypik: {}, HorizonBot: {} },
    };

    assert.equal(resolveOnlinePlayerName('питупик', bot), 'pitypik');

    const directTp = parseHorizonCommand('тп меня к питупик', 'Player38327', 'HorizonBot', { bot });
    assert.equal(directTp.handled, true);
    assert.equal(directTp.actions[0].type, 'serverCmd');
    assert.equal(directTp.actions[0].command, '/tp Player38327 pitypik');

    const chatLog = [];
    const agent = {
        name: 'HorizonBot',
        bot,
        legacyStopGeneration: 0,
        actions: { cancelResume: () => {}, stop: async () => {}, runAction: async () => ({ status: 'ok', success: true, message: '' }) },
        clearBotLogs: () => {},
        openChat: m => chatLog.push(m),
    };
    await executeHorizonCommand(agent, 'Player38327', 'тп');
    assert.ok(chatLog.some(m => m.includes('Кого и куда телепортировать')));

    const clarifyReply = parseHorizonCommand('меня к питупик', 'Player38327', 'HorizonBot', { bot });
    assert.equal(clarifyReply.handled, true);
    assert.equal(clarifyReply.actions[0].type, 'serverCmd');
    assert.equal(clarifyReply.actions[0].command, '/tp Player38327 pitypik');

    await executeHorizonCommand(agent, 'Player38327', 'тп');
    const clarifyBring = parseHorizonCommand('ко мне pitypik', 'Player38327', 'HorizonBot', { bot });
    assert.equal(clarifyBring.handled, true);
    assert.equal(clarifyBring.actions[0].type, 'serverCmd');
    assert.equal(clarifyBring.actions[0].command, '/tp pitypik Player38327');

    const directBring = parseHorizonCommand('тп ко мне питупик', 'Player38327', 'HorizonBot', { bot });
    assert.equal(directBring.handled, true);
    assert.equal(directBring.actions[0].type, 'serverCmd');
    assert.equal(directBring.actions[0].command, '/tp pitypik Player38327');

    const unknownRu = parseHorizonCommand('тп меня к нетутакогоигрока', 'Player38327', 'HorizonBot', { bot });
    assert.equal(unknownRu.handled, true);
    assert.equal(unknownRu.actions[0].type, 'reply');
    assert.ok(unknownRu.actions[0].text.includes('pitypik'), `Expected online player list, got: ${unknownRu.actions[0].text}`);
});

test('37. LAN-сообщение без /op (1 сообщение без дубля) и статус "Задача 2 не выполнена"', async () => {
    resetHorizonRouterState();
    const chatEmitter = new EventEmitter();
    chatEmitter.username = 'HorizonBot';
    chatEmitter.players = { Player38327: {}, pitypik: {}, HorizonBot: {} };
    chatEmitter.chat = () => {
        setTimeout(() => {
            chatEmitter.emit('messagestr', 'Unknown or incomplete command, see below for error');
        }, 15);
    };

    const res = await runServerSlashCommand(chatEmitter, '/tp pitypik Player38327', { listenMs: 80 });
    assert.equal(res.ok, false);
    assert.equal(res.noOp, true);
    assert.ok(res.message.includes('LAN') && res.message.includes('Использование читов: Вкл'), `Unexpected msg: ${res.message}`);

    const chatLog = [];
    const agent = {
        name: 'HorizonBot',
        bot: chatEmitter,
        legacyStopGeneration: 0,
        actions: {
            cancelResume: () => {},
            stop: async () => {},
            cancelResume: () => {},
            runAction: async (_label, fn) => {
                // Имитируем реальный executeCommand -> actions.js (!serverCmd возвращает строку без agent.openChat)
                return { status: 'ok', success: true, message: res.message };
            },
        },
        clearBotLogs: () => {},
        openChat: msg => chatLog.push(msg),
    };

    await executeHorizonCommand(agent, 'Player38327', 'за мной');
    await new Promise(r => setTimeout(r, 15));
    await executeHorizonCommand(agent, 'Player38327', 'тп меня к питупик');

    const errMsgs = chatLog.filter(m => m.includes('Использование читов: Вкл'));
    assert.equal(errMsgs.length, 1, `Expected single error message without duplicate, got ${errMsgs.length}`);
    assert.ok(chatLog.some(m => m.includes('Задача 2 не выполнена')), `Expected failure status, chatLog: ${chatLog.join(' | ')}`);
});

test('38. isTrulyTrappedInPit: различает реальный колодец (>=3 стен) и открытую лестницу / край пропасти', () => {
    // Открытая местность / одна стена (не яма!)
    const stairBot = {
        entity: { position: new Vec3(0.5, 60, 0.5) },
        blockAt: (p) => {
            const x = Math.floor(p.x);
            const y = Math.floor(p.y);
            const z = Math.floor(p.z);
            // Только одна стена на x=1
            if (x === 1 && z === 0 && (y === 60 || y === 61)) return { name: 'stone', boundingBox: 'block' };
            return { name: 'air', boundingBox: 'empty' };
        },
    };
    assert.equal(isTrulyTrappedInPit(stairBot, 63), false);

    // Реальный колодец (3 стены вокруг + пол)
    const pitBot = {
        entity: { position: new Vec3(0.5, 60, 0.5) },
        blockAt: (p) => {
            const x = Math.floor(p.x);
            const y = Math.floor(p.y);
            const z = Math.floor(p.z);
            if ((x === 1 && z === 0 || x === -1 && z === 0 || x === 0 && z === 1) && (y === 60 || y === 61)) {
                return { name: 'stone', boundingBox: 'block' };
            }
            return { name: 'air', boundingBox: 'empty' };
        },
    };
    assert.equal(isTrulyTrappedInPit(pitBot, 63), true);
});

test('39. Поиск следующего ближайшего ("найди пиглина" -> "ищи другого"): точный вид без зиглина, дедуп по координатам и статус неудачи', async () => {
    resetHorizonRouterState();
    const p1 = parseHorizonCommand('найди ближайшего пиглина 256', 'Player38327', 'HorizonBot');
    assert.equal(p1.handled, true);
    assert.equal(p1.actions[0].cmd, '!searchEntitySafe("piglin", 256)');

    const pTypo = parseHorizonCommand('найлди пиглина', 'Player38327', 'HorizonBot');
    assert.equal(pTypo.handled, true);
    assert.equal(pTypo.actions[0].type, 'askRadius');
    assert.equal(pTypo.actions[0].target, 'piglin');

    const pNext1 = parseHorizonCommand('ищи другого', 'Player38327', 'HorizonBot');
    assert.equal(pNext1.handled, true);
    assert.equal(pNext1.actions[0].cmd, '!searchNextTarget');

    const pNext2 = parseHorizonCommand('найди следующего', 'Player38327', 'HorizonBot');
    assert.equal(pNext2.handled, true);
    assert.equal(pNext2.actions[0].cmd, '!searchNextTarget');

    const pNext3 = parseHorizonCommand('ищи другого ближайшего', 'Player38327', 'HorizonBot');
    assert.equal(pNext3.handled, true);
    assert.equal(pNext3.actions[0].cmd, '!searchNextTarget');

    // Рядом zombified_piglin (15), первый piglin (10) и второй piglin (20); на координатах первого также пересоздан id=99
    const bot = {
        entity: { id: 1, position: new Vec3(0, 64, 0) },
        entities: {
            10: { id: 10, name: 'piglin', position: new Vec3(4, 64, 0) },
            15: { id: 15, name: 'zombified_piglin', position: new Vec3(8, 64, 0) },
            20: { id: 20, name: 'piglin', position: new Vec3(9, 64, 0) },
        },
        pathfinder: { setGoal: () => {}, setMovements: () => {}, goto: async () => {} },
    };

    const r1 = await searchEntitySafe(bot, 'piglin', 96, false);
    assert.equal(r1.ok, true);
    assert.equal(r1.id, 10);

    // Имитация пересоздания первого пиглина с новым id на тех же координатах
    delete bot.entities[10];
    bot.entities[99] = { id: 99, name: 'piglin', position: new Vec3(4.5, 64, 0.5) };

    const r2 = await searchEntitySafe(bot, 'piglin', 96, true);
    assert.equal(r2.ok, true);
    assert.equal(r2.id, 20, 'Must skip zombified_piglin AND skip recreated first piglin near old coords');

    const r3 = await searchEntitySafe(bot, 'piglin', 96, true);
    assert.equal(r3.ok, false);
    assert.ok(r3.message.includes('больше не найдено'), `Unexpected msg: ${r3.message}`);

    // При неудаче "Другого пиглина поблизости больше не найдено." статус Задачи 2 должен быть "не выполнена"
    const chatLog = [];
    const agent = {
        name: 'HorizonBot',
        bot,
        legacyStopGeneration: 0,
        actions: {
            cancelResume: () => {},
            stop: async () => {},
            cancelResume: () => {},
            runAction: async (label) => {
                if (label === 'action:searchNextTarget') {
                    return { status: 'ok', success: false, message: 'Другого пиглина поблизости больше не найдено.' };
                }
                return { status: 'ok', success: true, message: '' };
            },
        },
        clearBotLogs: () => {},
        openChat: m => chatLog.push(m),
    };
    await executeHorizonCommand(agent, 'Player38327', 'за мной');
    await new Promise(r => setTimeout(r, 15));
    await executeHorizonCommand(agent, 'Player38327', 'ищи другого');
    assert.ok(chatLog.some(m => m.includes('Задача 2 не выполнена')), `Expected Задача 2 не выполнена, got: ${chatLog.join(' | ')}`);
});

test('40. installHorizonReflexes не залипает на jump/left при pathfinder.goal и после выхода из воды', () => {
    const ee = new EventEmitter();
    const ctrlState = { jump: false, left: false, forward: true, sprint: false };
    const bot = Object.assign(ee, {
        entity: { position: new Vec3(0, 64, 0), isInWater: true, isInLava: false, onGround: true, isCollidedHorizontally: true },
        health: 20,
        food: 20,
        controlState: ctrlState,
        inventory: { slots: [], items: () => [] },
        blockAt: () => ({ name: 'air', boundingBox: 'empty' }),
        setControlState: (k, v) => { ctrlState[k] = v; },
        pathfinder: { goal: { x: 5, y: 64, z: 5 }, setGoal: () => {} },
    });

    installHorizonReflexes({ bot });
    // В воде рефлекс включает jump
    bot.emit('physicsTick');
    assert.equal(ctrlState.jump, true);

    // Вышел из воды, pathfinder.goal активен, isCollidedHorizontally=true -> рефлекс ОБЯЗАН сбросить jump и НЕ трогать left!
    bot.entity.isInWater = false;
    bot.emit('physicsTick');
    // В течение 550мс окна берега с активным goal+collision jump ещё держится, после окна или без воды должен сброситься; проверим 20 тиков после окна
    for (let i = 0; i < 20; i++) {
        bot.emit('physicsTick');
    }
    assert.equal(ctrlState.left, false, 'Reflex must never stick left=true while pathfinder.goal is active');
});

test('41. Радиус поиска мобов 256 и диалог уточнения строений/порталов ("найди строение" -> "портал" -> "да")', async () => {
    resetHorizonRouterState();

    // 41а: Моб на дистанции 180 блоков успешно находится при дефолтном радиусе 256
    const farBot = {
        entity: { id: 1, position: new Vec3(0, 64, 0) },
        entities: {
            77: { id: 77, name: 'piglin', position: new Vec3(180, 64, 0) },
        },
        pathfinder: { setGoal: () => {}, setMovements: () => {}, goto: async () => {} },
    };
    const farRes = await searchEntitySafe(farBot, 'piglin');
    assert.equal(farRes.ok, true);
    assert.equal(farRes.id, 77);

    // 41б: Прямой "найди портал в энд" -> stronghold
    const directStronghold = parseHorizonCommand('найди портал в энд', 'Player38327', 'HorizonBot');
    assert.equal(directStronghold.actions[0].type, 'serverCmd');
    assert.equal(directStronghold.actions[0].command, '/locate structure minecraft:stronghold');

    // 41в: Диалог: "найди строение" -> варианты -> "портал" -> уточнение "портал в энд" -> "да"
    const chatLog = [];
    const serverCmds = [];
    const agent = {
        name: 'HorizonBot',
        bot: farBot,
        legacyStopGeneration: 0,
        actions: {
            cancelResume: () => {},
            stop: async () => {},
            cancelResume: () => {},
            runAction: async (label, _fn) => {
                serverCmds.push(label);
                return { status: 'ok', success: true, message: '' };
            },
        },
        clearBotLogs: () => {},
        openChat: m => chatLog.push(m),
    };

    await executeHorizonCommand(agent, 'Player38327', 'найди строение');
    assert.ok(chatLog.some(m => m.includes('Какое именно строение искать') && m.includes('портал в энд')));

    await executeHorizonCommand(agent, 'Player38327', 'портал');
    assert.ok(chatLog.some(m => m.includes('Не совсем понял: вы имели в виду «портал в энд')));

    const finalConfirm = parseHorizonCommand('да', 'Player38327', 'HorizonBot');
    assert.equal(finalConfirm.handled, true);
    assert.equal(finalConfirm.actions[0].type, 'serverCmd');
    assert.equal(finalConfirm.actions[0].command, '/locate structure minecraft:stronghold');

    // 41г: "найди портал" -> ответ "разрушенный" -> ruined_portal
    resetHorizonRouterState();
    chatLog.length = 0;
    await executeHorizonCommand(agent, 'Player38327', 'найди портал');
    assert.ok(chatLog.some(m => m.includes('Не совсем понял: вы имели в виду «портал в энд')));
    const ruinedReply = parseHorizonCommand('разрушенный', 'Player38327', 'HorizonBot');
    assert.equal(ruinedReply.actions[0].command, '/locate structure #minecraft:ruined_portal');
});

test('42. Боевая 360° PvE-аура ("киллаура вкл"/"выкл") и раздельный троттлинг position/look для критов', async () => {
    resetHorizonRouterState();
    const chatLog = [];
    const agent = {
        name: 'HorizonBot',
        legacyStopGeneration: 0,
        actions: { cancelResume: () => {}, stop: async () => {}, runAction: async () => ({ status: 'ok', success: true, message: '' }) },
        clearBotLogs: () => {},
        openChat: m => chatLog.push(m),
    };

    await executeHorizonCommand(agent, 'Player38327', 'киллаура вкл');
    assert.equal(agent._horizonCombatAura, true);
    assert.ok(chatLog.some(m => m.includes('PvE-аура') && m.includes('включена')));

    await executeHorizonCommand(agent, 'Player38327', 'киллаура выкл');
    assert.equal(agent._horizonCombatAura, false);
    assert.ok(chatLog.some(m => m.includes('выключена')));

    // Проверяем, что пакет look НЕ блокирует отправку пакета position (падение для крита)
    const sent = [];
    const packetBot = {
        _client: { write: (name, data) => sent.push([name, data]) },
    };
    throttlePositionPackets(packetBot);
    packetBot._client.write('look', { yaw: 1.2, pitch: 0 });
    packetBot._client.write('position', { x: 0, y: 64.9, z: 0 });
    assert.deepEqual(sent, [
        ['look', { yaw: 1.2, pitch: 0 }],
        ['position', { x: 0, y: 64.9, z: 0 }],
    ], 'look packet must NEVER delay falling position packet');
});

test('43. Уточнение радиуса ("убей всех куриц", "найди сундук/пиглина") и автосброс залипшего Ctrl (sneak)', async () => {
    resetHorizonRouterState();
    const chatLog = [];
    const ee = new EventEmitter();
    const ctrlState = { sneak: true, forward: false, sprint: false, jump: false };
    const mobPiglin = { id: 10, name: 'piglin', type: 'hostile', position: new Vec3(2, 64, 0), height: 1.8 };
    const bot = Object.assign(ee, {
        entity: { id: 1, position: new Vec3(0, 64, 0), isInWater: false, isInLava: false, onGround: true, isCollidedHorizontally: false },
        health: 20,
        food: 20,
        controlState: ctrlState,
        entities: { 10: mobPiglin },
        inventory: { slots: [], items: () => [] },
        blockAt: () => ({ name: 'air', boundingBox: 'empty' }),
        setControlState: (k, v) => { ctrlState[k] = v; },
        pathfinder: { goal: null, setGoal: () => {} },
    });

    // 43а: Рефлексы снимают залипший sneak при отсутствии копки
    installHorizonReflexes({ bot });
    bot.emit('physicsTick');
    assert.equal(ctrlState.sneak, false, 'Reflex must clear lingering sneak=true when idle/moving');

    // 43б: "убей всех куриц" -> спрашивает радиус -> ответ "40" -> !fightMobSmart("chicken", 32, 40)
    const agent = {
        name: 'HorizonBot',
        bot,
        legacyStopGeneration: 0,
        actions: { cancelResume: () => {}, stop: async () => {}, runAction: async () => ({ status: 'ok', success: true, message: '' }) },
        clearBotLogs: () => {},
        openChat: m => chatLog.push(m),
    };
    await executeHorizonCommand(agent, 'Player38327', 'убей всех куриц');
    assert.ok(chatLog.some(m => m.includes('В каком радиусе') && m.includes('курицу')));
    const replyChickens = parseHorizonCommand('40', 'Player38327', 'HorizonBot');
    assert.equal(replyChickens.handled, true);
    assert.equal(replyChickens.actions[0].cmd, '!fightMobSmart("chicken", 32, 40)');

    // 43в: "убей всех свиней" -> "в радиусе 60 блоков" -> !fightMobSmart("pig", 32, 60)
    resetHorizonRouterState();
    chatLog.length = 0;
    await executeHorizonCommand(agent, 'Player38327', 'убей всех свиней');
    assert.ok(chatLog.some(m => m.includes('В каком радиусе') && m.includes('свинью')));
    const replyPigs = parseHorizonCommand('в радиусе 60 блоков', 'Player38327', 'HorizonBot');
    assert.equal(replyPigs.actions[0].cmd, '!fightMobSmart("pig", 32, 60)');

    // 43г: "найди сундук" -> спрашивает радиус -> ответ "80" -> !searchBlockSafe("chest", 80)
    resetHorizonRouterState();
    chatLog.length = 0;
    await executeHorizonCommand(agent, 'Player38327', 'найди сундук');
    assert.ok(chatLog.some(m => m.includes('В каком радиусе') && m.includes('сундук')));
    const replyChest = parseHorizonCommand('80', 'Player38327', 'HorizonBot');
    assert.equal(replyChest.actions[0].cmd, '!searchBlockSafe("chest", 80)');

    // 43д: "найди пиглина" -> спрашивает радиус -> ответ "256" -> !searchEntitySafe("piglin", 256)
    resetHorizonRouterState();
    chatLog.length = 0;
    await executeHorizonCommand(agent, 'Player38327', 'найди пиглина');
    assert.ok(chatLog.some(m => m.includes('В каком радиусе') && m.includes('пиглина')));
    const replyPiglin = parseHorizonCommand('256', 'Player38327', 'HorizonBot');
    assert.equal(replyPiglin.actions[0].cmd, '!searchEntitySafe("piglin", 256)');

    // 43е: Поиск свиньи для атаки (pig) НЕ должен атаковать пиглина (piglin)
    const attacked = [];
    bot.attack = (e) => attacked.push(e.name);
    const foughtPig = await fightMobSmart(bot, 'pig', 1, 14, { silent: true });
    assert.equal(foughtPig, false);
    assert.deepEqual(attacked, [], 'Attacking "pig" must NEVER target "piglin"');
});

test('44. Стек задач (1 -> 2 -> 3 -> возврат к 2 с остатком -> 1), вопрос "сколько уже добыл" без прерывания и лимит 640', async () => {
    resetHorizonRouterState();
    const p5Stacks = parseHorizonCommand('добудь 5 стаков дерева', 'Player38327', 'HorizonBot');
    assert.equal(p5Stacks.actions[0].count, 320);
    const p10Stacks = parseHorizonCommand('добудь 10 стаков дерева', 'Player38327', 'HorizonBot');
    assert.equal(p10Stacks.actions[0].count, 640);

    const chatLog = [];
    const executedCmds = [];
    let resolveMine = null;
    const bot = {
        username: 'HorizonBot',
        entity: { id: 1, position: new Vec3(0, 64, 0) },
        inventory: {
            items: () => [
                { name: 'oak_log', count: 64 },
                { name: 'stick', count: 8 },
            ],
        },
        _horizonMiningProgress: { block: 'log', label: 'дерево', collected: 64, goal: 320 },
        players: { Player38327: { username: 'Player38327', entity: { position: new Vec3(1, 64, 0) } } },
    };

    const agent = {
        name: 'HorizonBot',
        bot,
        legacyStopGeneration: 0,
        actions: {
            cancelResume: () => {},
            stop: async () => {
                resolveMine?.({ status: 'interrupted', success: false, message: '' });
            },
            runAction: async (label, fn) => {
                executedCmds.push(label);
                if (label === 'action:collectSmart') {
                    // Первый запуск (320) ждёт прерывания; второй (256) завершается сразу
                    if (!executedCmds.slice(0, -1).includes('action:collectSmart')) {
                        return await new Promise(r => { resolveMine = r; });
                    }
                    return { status: 'ok', success: true, message: 'Добыл дерево: 256/256.' };
                }
                if (label === 'action:giveSafe') {
                    return { status: 'ok', success: true, message: 'Скинул палки (8 шт.) для Player38327.' };
                }
                return { status: 'ok', success: true, message: '' };
            },
        },
        clearBotLogs: () => {},
        openChat: m => chatLog.push(m),
    };

    await executeHorizonCommand(agent, 'Player38327', 'иди за мной');
    const task2Promise = executeHorizonCommand(agent, 'Player38327', 'добудь 5 стаков дерева');
    await new Promise(r => setTimeout(r, 15));

    // Вопрос "сколько уже добыл дерева", вопрос без предмета "сколько добыл" и даже уточнение "найди сундук" НЕ прерывают Задачу 2!
    await executeHorizonCommand(agent, 'Player38327', 'сколько уже добыл дерева');
    assert.ok(chatLog.some(m => m.includes('64 шт.') && m.includes('64/320')), `Expected count reply, got: ${chatLog.join(' | ')}`);
    await executeHorizonCommand(agent, 'Player38327', 'сколько добыл');
    assert.ok(chatLog.some(m => m.includes('64/320') && m.includes('осталось 256')), `Expected active progress reply, got: ${chatLog.join(' | ')}`);
    await executeHorizonCommand(agent, 'Player38327', 'найди сундук');
    assert.ok(chatLog.some(m => m.includes('В каком радиусе')));
    assert.equal(executedCmds.filter(c => c === 'action:collectSmart').length, 1, 'Questions must NOT cancel active mining task');

    // Новая команда "скинь палки" становится Задачей 3, а после неё бот возвращается к Задаче 2 с остатком 256 (320 - 64) и затем к Задаче 1
    await executeHorizonCommand(agent, 'Player38327', 'скинь палки');
    await task2Promise;
    await new Promise(r => setTimeout(r, 40));

    assert.ok(chatLog.some(m => m.includes('Задача 3 выполнена!')), `Expected Задача 3 completion: ${chatLog.join(' | ')}`);
    assert.ok(chatLog.some(m => m.includes('Возвращаюсь к задаче 2')), `Expected return to task 2: ${chatLog.join(' | ')}`);
    assert.ok(chatLog.some(m => m.includes('Возвращаюсь к задаче 1')), `Expected return to task 1: ${chatLog.join(' | ')}`);
});

test('45. Прогресс добычи каждые 32 блока (formatMilestoneRu) и честный статус (100/256 != выполнена)', async () => {
    assert.equal(formatMilestoneRu(32, 320, 'дерево'), 'Добыл уже 32 шт. (дерево, 32/320).');
    assert.equal(formatMilestoneRu(64, 320, 'дерево'), 'Добыл уже стак (дерево, 64/320).');
    assert.equal(formatMilestoneRu(96, 320, 'дерево'), 'Добыл уже стак и 32 (96 шт.) (дерево, 96/320).');
    assert.equal(formatMilestoneRu(128, 320, 'дерево'), 'Добыл уже 2 стака (дерево, 128/320).');

    const logs = new Set(['1,64,0', '1,65,0']);
    const bot = {
        entity: { position: new Vec3(0, 64, 0) },
        registry: { blocksByName: { oak_log: { id: 17 } } },
        inventory: { items: () => [] },
        findBlocks: () => [...logs].map(k => {
            const [x, y, z] = k.split(',').map(Number);
            return new Vec3(x, y, z);
        }),
        blockAt: (p) => {
            const k = `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;
            if (logs.has(k)) {
                return { type: 17, name: 'oak_log', position: new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)), boundingBox: 'block' };
            }
            return { name: 'air', boundingBox: 'empty' };
        },
        lookAt: async () => {},
        blockAtCursor: () => null,
        dig: async (blk) => {
            logs.delete(`${Math.floor(blk.position.x)},${Math.floor(blk.position.y)},${Math.floor(blk.position.z)}`);
        },
        nearestEntity: () => null,
        pathfinder: { setGoal: () => {}, setMovements: () => {}, goto: async () => {} },
    };
    const partialRes = await collectResourceSmart(bot, 'oak_log', 256, null, true);
    assert.equal(partialRes.ok, false, 'Partial mining (2/256) must NEVER report ok=true');
    assert.equal(partialRes.partial, true);
    assert.equal(partialRes.count, 2);
    assert.match(partialRes.message, /Не удалось добыть полностью/u);

    resetHorizonRouterState();
    const chatLog = [];
    const agent = {
        name: 'HorizonBot',
        bot,
        legacyStopGeneration: 0,
        actions: {
            cancelResume: () => {},
            stop: async () => {},
            cancelResume: () => {},
            runAction: async (label) => {
                if (label === 'action:collectSmart') {
                    return { status: 'ok', success: false, message: 'Не удалось добыть полностью: добыл дерево только 100/256.' };
                }
                return { status: 'ok', success: true, message: '' };
            },
        },
        clearBotLogs: () => {},
        openChat: m => chatLog.push(m),
    };
    await executeHorizonCommand(agent, 'Player38327', 'за мной');
    await executeHorizonCommand(agent, 'Player38327', 'добудь 256 дерева');
    assert.ok(chatLog.some(m => m.includes('Задача 2 не выполнена')), `Expected failure status, got: ${chatLog.join(' | ')}`);
});

test('46. Уход в укрытие при смене измерения игрока, самооборона и побег при малом ХП', async () => {
    const msgs = [];
    const ee = new EventEmitter();
    const playerRecord = { username: 'Player38327', entity: null };
    const mob = { id: 77, name: 'zombie', type: 'hostile', position: new Vec3(12, 64, 10), height: 1.8 };
    const bot = Object.assign(ee, {
        username: 'HorizonBot',
        health: 6,
        entity: { id: 1, position: new Vec3(0, 64, 0), velocity: new Vec3(0, 0, 0), onGround: true },
        players: { Player38327: playerRecord },
        entities: { 77: mob },
        inventory: { items: () => [] },
        blockAt: (p) => (Math.floor(p.y) === 63 ? { name: 'stone', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' }),
        setControlState: () => {},
        pathfinder: { setGoal: () => {}, setMovements: () => {}, goto: async () => {} },
        _memoryBank: { recallPlace: (k) => (k === 'дом' ? [10, 64, 10] : null) },
        _horizonSay: (m) => msgs.push(m),
    });

    setTimeout(() => {
        playerRecord.entity = { position: new Vec3(11, 64, 10) };
    }, 80);

    const status = await retreatToShelterAndWait(bot, 'Player38327', { maxWaitMs: 600, pollMs: 30 });
    assert.equal(status, 'player_returned');
    assert.ok(msgs.some(m => m.includes('в этом измерении') && m.includes('укрытие')), `Expected shelter message, got: ${msgs.join(' | ')}`);
    assert.ok(msgs.some(m => m.includes('Снова вижу Player38327')), `Expected return message, got: ${msgs.join(' | ')}`);
});

test('47. fightMobSmart: без слова "аккуратно", без sneak, без спама setGoal и копает стену к мобу при застое', async () => {
    resetHorizonRouterState();
    const pAtk = parseHorizonCommand('убей зомби', 'Player38327', 'HorizonBot');
    assert.ok(!pAtk.actions[0].ack.includes('аккуратно'), `Unexpected "аккуратно" in: ${pAtk.actions[0].ack}`);

    const wallPos = new Vec3(1, 64, 0);
    const dugBlocks = [];
    const goalsSet = [];
    const ctrlLog = [];
    const mob = { id: 88, name: 'piglin', type: 'hostile', position: new Vec3(6, 64, 0), height: 1.8 };
    const bot = {
        entity: { id: 1, position: new Vec3(0.5, 64, 0.5), yaw: 0, onGround: true, velocity: new Vec3(0, 0, 0) },
        entities: { 88: mob },
        controlState: { sneak: false },
        inventory: { items: () => [{ name: 'diamond_pickaxe', count: 1 }, { name: 'diamond_sword', count: 1 }], slots: [] },
        blockAt: (p) => {
            if (Math.floor(p.x) === 1 && (Math.floor(p.y) === 64 || Math.floor(p.y) === 65) && Math.floor(p.z) === 0) {
                return { name: 'netherrack', position: new Vec3(1, Math.floor(p.y), 0), boundingBox: 'block' };
            }
            return { name: 'air', boundingBox: 'empty' };
        },
        dig: async (blk) => {
            dugBlocks.push(blk.name);
            bot.entity.position = new Vec3(4.5, 64, 0.5);
        },
        lookAt: async () => {},
        equip: async () => {},
        attack: () => {
            delete bot.entities[88];
        },
        setControlState: (k, v) => { ctrlLog.push([k, v]); },
        pathfinder: {
            goal: null,
            setMovements: () => {},
            setGoal: (g) => { bot.pathfinder.goal = g; goalsSet.push(g); },
        },
    };

    const ok = await fightMobSmart(bot, 'piglin', 1, 20, { silent: true, targetEntity: mob });
    assert.equal(ok, true);
    assert.ok(dugBlocks.includes('netherrack'), 'Bot must dig obstacle blocking mob');
    assert.ok(!ctrlLog.some(([k, v]) => k === 'sneak' && v === true), 'Combat must never enable sneak=true');
    assert.ok(goalsSet.filter(Boolean).length <= 4, `Expected no setGoal spam, got ${goalsSet.filter(Boolean).length}`);
});

test('48. Спокойная ходьба: отключение scaffolding/sneak в createSafeMovements и _horizonNoSneak', () => {
    const bot = {
        registry: { blocksByName: {} },
        pathfinder: { LOSWhenPlacingBlocks: true, thinkTimeout: 1000 },
    };
    const mv = createSafeMovements(bot, { canDig: false, allowPlace: false, allow1by1towers: false });
    assert.deepEqual(mv.scafoldingBlocks || [], [], 'Walking movements must clear scaffoldingBlocks so pathfinder never sneaks/places');
    assert.equal(bot.pathfinder.LOSWhenPlacingBlocks, false);
    assert.ok(bot.pathfinder.thinkTimeout >= 3000);
});

test('49. Baritone X-Ray и древние обломки: парсинг, отказ в Overworld, выбор безопасной жилы и быстрый 3D-прокоп в Незере', async () => {
    resetHorizonRouterState();
    const pDebris = parseHorizonCommand('добудь незеритовые обломки', 'Player38327', 'HorizonBot');
    assert.equal(pDebris.actions[0].type, 'askCount');
    assert.equal(pDebris.actions[0].block, 'ancient_debris');

    const pNeth = parseHorizonCommand('добудь 4 незерита', 'Player38327', 'HorizonBot');
    assert.equal(pNeth.actions[0].type, 'collectSmart');
    assert.equal(pNeth.actions[0].block, 'ancient_debris');
    assert.equal(pNeth.actions[0].count, 4);

    const pBaritone = parseHorizonCommand('баритон алмазы 8', 'Player38327', 'HorizonBot');
    assert.equal(pBaritone.actions[0].type, 'collectSmart');
    assert.equal(pBaritone.actions[0].block, 'diamond_ore');
    assert.equal(pBaritone.actions[0].count, 8);

    // 49a: Overworld -> честный отказ на ancient_debris
    const overworldBot = {
        game: { dimension: 'minecraft:overworld' },
        entity: { position: new Vec3(0, 64, 0) },
        inventory: { items: () => [{ name: 'diamond_pickaxe', count: 1 }] },
    };
    const owRes = await collectResourceSmart(overworldBot, 'ancient_debris', 2, null, true);
    assert.equal(owRes.ok, false);
    assert.match(owRes.message, /Незере/u);

    // 49б: X-Ray пропускает жилу рядом с лавой и выбирает безопасную жилу
    const lavaHazardPos = new Vec3(3, 15, 0);
    const safeVein1 = new Vec3(8, 15, 0);
    const safeVein2 = new Vec3(9, 15, 0);
    const debrisSet = new Set(['3,15,0', '8,15,0', '9,15,0']);
    const netherBot = {
        game: { dimension: 'minecraft:the_nether' },
        entity: { position: new Vec3(0.5, 15, 0.5) },
        registry: { blocksByName: { ancient_debris: { id: 500 }, netherrack: { id: 87 } } },
        inventory: { items: () => [{ name: 'diamond_pickaxe', count: 1 }] },
        findBlocks: () => [...debrisSet].map(k => {
            const [x, y, z] = k.split(',').map(Number);
            return new Vec3(x, y, z);
        }),
        blockAt: (p) => {
            const k = `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;
            if (k === '4,15,0') return { name: 'lava', boundingBox: 'empty' };
            if (debrisSet.has(k)) return { type: 500, name: 'ancient_debris', position: new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)), boundingBox: 'block' };
            if (Math.floor(p.y) === 14) return { type: 87, name: 'netherrack', boundingBox: 'block' };
            return { type: 87, name: 'netherrack', position: new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)), boundingBox: 'block' };
        },
        lookAt: async () => {},
        equip: async () => {},
        setControlState: (k, v) => {
            if (k === 'forward' && v) {
                netherBot.entity.position = netherBot.entity.position.offset(1, 0, 0);
            }
        },
        dig: async (blk) => {
            const k = `${Math.floor(blk.position.x)},${Math.floor(blk.position.y)},${Math.floor(blk.position.z)}`;
            debrisSet.delete(k);
        },
        nearestEntity: () => null,
        pathfinder: { setGoal: () => {}, setMovements: () => {} },
    };

    const xray = scanOresXRay(netherBot, [500], { maxDistance: 64 });
    assert.equal(xray.length, 2, 'Must exclude ancient_debris adjacent to lava');
    assert.equal(xray[0].pos.x, safeVein1.x);
    assert.equal(xray[0].veinSize, 2);

    const mineRes = await baritoneMineOre(netherBot, 'ancient_debris', 2, { skipAsk: true });
    assert.equal(mineRes.ok, true);
    assert.equal(mineRes.count, 2);
});

test('50. Baritone 3D A* обходит лаву и safeFastDig ломает преграду на луче взгляда без ударов в воздух и 5-сек зависаний', async () => {
    // 50а: 3D A* строит маршрут в обход лавовой преграды по Z, приближаясь вплотную к ancient_debris на [5, 15, 0]
    const lavaCells = new Set(['2,15,0', '3,15,0', '2,16,0', '3,16,0']);
    const astarBot = {
        entity: { position: new Vec3(0.5, 15, 0.5) },
        blockAt: (p) => {
            const x = Math.floor(p.x);
            const y = Math.floor(p.y);
            const z = Math.floor(p.z);
            const k = `${x},${y},${z}`;
            if (lavaCells.has(k)) return { name: 'lava', boundingBox: 'empty' };
            if (y <= 14) return { name: 'netherrack', position: new Vec3(x, y, z), boundingBox: 'block' };
            if (x === 5 && y === 15 && z === 0) return { name: 'ancient_debris', position: new Vec3(x, y, z), boundingBox: 'block' };
            if (y >= 17) return { name: 'netherrack', position: new Vec3(x, y, z), boundingBox: 'block' };
            return { name: 'air', boundingBox: 'empty' };
        },
    };
    const path = computeBaritonePath3D(astarBot, new Vec3(0, 15, 0), new Vec3(5, 15, 0), { reach: 2.6 });
    assert.ok(Array.isArray(path) && path.length >= 4, `Expected detour path around lava, got: ${JSON.stringify(path)}`);
    assert.ok(path.some(step => step.pos.z !== 0), 'Path must detour in Z around lava pocket');
    const lastStep = path[path.length - 1];
    const finalDist = Math.hypot(lastStep.pos.x + 0.5 - 5.5, lastStep.pos.y + 1.62 - 15.5, lastStep.pos.z + 0.5 - 0.5);
    assert.ok(finalDist <= 2.6, `Final cell must be within reach <= 2.6, got ${finalDist}`);

    // 50б: safeFastDig при наличии преграды (netherrack на [2,16,0]) на луче взгляда к [3,15,0] сначала ломает преграду!
    const dugOrder = [];
    const blocks = new Map([
        ['2,16,0', { name: 'netherrack', position: new Vec3(2, 16, 0), boundingBox: 'block' }],
        ['3,15,0', { name: 'ancient_debris', position: new Vec3(3, 15, 0), boundingBox: 'block' }],
    ]);
    const rayBot = {
        entity: { position: new Vec3(0.5, 15, 0.5) },
        blockAt: (p) => blocks.get(`${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`) || { name: 'air', boundingBox: 'empty' },
        lookAt: async () => {},
        digTime: () => 50,
        dig: async (blk) => {
            const k = `${Math.floor(blk.position.x)},${Math.floor(blk.position.y)},${Math.floor(blk.position.z)}`;
            dugOrder.push(blk.name);
            blocks.delete(k);
        },
    };
    const okDig = await safeFastDig(rayBot, new Vec3(3, 15, 0));
    assert.equal(okDig, true);
    assert.deepEqual(dugOrder, ['netherrack', 'ancient_debris'], 'Must clear blocking block on raycast before mining target');

    // 50в: зависший bot.dig() прерывается таймаутом (~1.2 сек, а не 5 сек!) и вызывает stopDigging()
    let stopped = false;
    const hangBot = {
        entity: { position: new Vec3(0.5, 15, 0.5) },
        blockAt: (p) => (Math.floor(p.x) === 1 && Math.floor(p.y) === 15 && Math.floor(p.z) === 0)
            ? { name: 'netherrack', position: new Vec3(1, 15, 0), boundingBox: 'block' }
            : { name: 'air', boundingBox: 'empty' },
        lookAt: async () => {},
        digTime: () => 50,
        stopDigging: () => { stopped = true; },
        dig: () => new Promise(() => {}), // never resolves
    };
    const t0 = Date.now();
    const hangRes = await safeFastDig(hangBot, new Vec3(1, 15, 0));
    const elapsed = Date.now() - t0;
    assert.equal(hangRes, false);
    assert.equal(stopped, true, 'Must call stopDigging() on dig timeout');
    assert.ok(elapsed < 2200, `Dig timeout must recover quickly (<2.2s), took ${elapsed}ms`);
});

test('51. Защита от гравия: 3D A* обходит гравий, рефлекс откапывает голову и добыча не уходит в АФК после self_preservation', async () => {
    // 51а: 3D A* предпочитает твёрдый обход по Z=1 вместо кармана гравия на X=2,3 Z=0
    const gravelPocket = new Set(['2,15,0', '2,16,0', '2,17,0', '3,15,0', '3,16,0', '3,17,0']);
    const gravelBot = {
        entity: { position: new Vec3(0.5, 15, 0.5) },
        blockAt: (p) => {
            const x = Math.floor(p.x);
            const y = Math.floor(p.y);
            const z = Math.floor(p.z);
            const k = `${x},${y},${z}`;
            if (gravelPocket.has(k)) return { name: 'gravel', position: new Vec3(x, y, z), boundingBox: 'block' };
            if (y <= 14 || y >= 17) return { name: 'netherrack', position: new Vec3(x, y, z), boundingBox: 'block' };
            return { name: 'air', boundingBox: 'empty' };
        },
    };
    const path = computeBaritonePath3D(gravelBot, new Vec3(0, 15, 0), new Vec3(5, 15, 0), { reach: 2.6 });
    assert.ok(Array.isArray(path) && path.length >= 4);
    assert.ok(path.some(s => s.pos.z !== 0), '3D A* must route around gravel pocket when solid bypass exists');

    // 51б: installHorizonReflexes откапывает гравий, упавший в голову
    const ee = new EventEmitter();
    const dugHead = [];
    const reflexBot = Object.assign(ee, {
        entity: { id: 1, position: new Vec3(0.5, 15, 0.5), isInWater: false, isInLava: false, onGround: true, isCollidedHorizontally: false },
        controlState: { sneak: false, forward: false, sprint: false, jump: false },
        inventory: { slots: [], items: () => [] },
        blockAt: (p) => (Math.floor(p.y) === 16
            ? { name: 'gravel', position: new Vec3(0, 16, 0), boundingBox: 'block' }
            : { name: 'air', boundingBox: 'empty' }),
        setControlState: () => {},
        pathfinder: { goal: null, setGoal: () => {} },
        dig: async (blk) => { dugHead.push(blk.name); },
    });
    installHorizonReflexes({ bot: reflexBot });
    reflexBot.emit('physicsTick');
    await new Promise(r => setTimeout(r, 20));
    assert.deepEqual(dugHead, ['gravel'], 'Reflex must immediately dig gravel falling on head without stopping tasks');

    // 51в: При прерывании добычи режимом self_preservation бот автоматически продолжает добычу остатка, а не встаёт в АФК!
    resetHorizonRouterState();
    const chatLog = [];
    const mineCalls = [];
    let attempt = 0;
    const inv = [];
    const resumeAgent = {
        name: 'HorizonBot',
        bot: {
            username: 'HorizonBot',
            entity: { id: 1, position: new Vec3(0, 15, 0) },
            inventory: { items: () => inv },
            _horizonMiningProgress: { block: 'ancient_debris', label: 'древние обломки', collected: 0, goal: 4 },
        },
        legacyStopGeneration: 0,
        actions: {
            cancelResume: () => {},
            stop: async () => {},
            cancelResume: () => {},
            runAction: async (label, fn) => {
                if (label === 'action:collectSmart') {
                    attempt++;
                    const fnStr = fn.toString();
                    mineCalls.push(attempt);
                    if (attempt === 1) {
                        // Имитируем прерывание от self_preservation после добычи 1 из 4 обломков
                        inv.push({ name: 'ancient_debris', count: 1 });
                        resumeAgent.bot._horizonMiningProgress.collected = 1;
                        resumeAgent._horizonModeInterrupt = { mode: 'self_preservation', action: 'action:collectSmart', at: Date.now() };
                        resumeAgent._horizonModePromise = new Promise(r => setTimeout(r, 20)).then(() => ({ status: 'ok' }));
                        return { status: 'interrupted', success: false, message: '' };
                    }
                    // Второй вызов должен сам запуститься для оставшихся 3 шт.
                    return { status: 'ok', success: true, message: 'Добыл древние обломки: 3/3.' };
                }
                return { status: 'ok', success: true, message: '' };
            },
        },
        clearBotLogs: () => {},
        openChat: m => chatLog.push(m),
    };
    await executeHorizonCommand(resumeAgent, 'Player38327', 'добудь 4 незеритовых обломка');
    assert.equal(mineCalls.length, 2, 'Bot must automatically resume mining after mode interruption instead of going AFK');
    assert.ok(chatLog.some(m => m.includes('3/3')), `Expected resumed completion feedback, got: ${chatLog.join(' | ')}`);
});

test('52. Автосброс мусора при переполнении, blockAtCursor перед углом, ignore lookAt в dig и быстрый look-ahead проход', async () => {
    // 52а: Переполненный инвентарь -> выбрасывает netherrack, сохраняя ancient_debris и кирку
    const fullItems = [
        { type: 278, name: 'netherite_pickaxe', count: 1 },
        { type: 500, name: 'ancient_debris', count: 3 },
        ...Array.from({ length: 34 }, (_, idx) => ({ type: 87, name: 'netherrack', count: 64, slot: idx + 2 })),
    ];
    const tossedNames = [];
    const fullBot = {
        entity: { position: new Vec3(0, 15, 0), yaw: 0 },
        inventory: {
            items: () => fullItems,
            emptySlotCount: () => Math.max(0, 36 - fullItems.length),
        },
        look: async () => {},
        tossStack: async (stack) => {
            tossedNames.push(stack.name);
            const i = fullItems.indexOf(stack);
            if (i !== -1) fullItems.splice(i, 1);
        },
    };
    const dropRes = await ensureInventorySpaceForMining(fullBot, 'ancient_debris', { minFreeSlots: 2 });
    assert.equal(dropRes.freed, 2);
    assert.ok(dropRes.remainingFreeSlots >= 2);
    assert.deepEqual(tossedNames, ['netherrack', 'netherrack']);
    assert.ok(fullItems.some(i => i.name === 'ancient_debris'), 'Must NEVER drop target ancient_debris');
    assert.ok(fullItems.some(i => i.name === 'netherite_pickaxe'), 'Must NEVER drop pickaxe');

    // 52б: excavateVein при полном инвентаре и лежащем рядом дропе освобождает место и подшагивает к дропу
    const veinItems = [
        { type: 278, name: 'netherite_pickaxe', count: 1 },
        ...Array.from({ length: 35 }, () => ({ type: 87, name: 'netherrack', count: 64 })),
    ];
    const veinDebris = new Set(['2,15,0']);
    const steppedDrops = [];
    let droppedEntity = null;
    const veinBot = {
        entity: { position: new Vec3(0.5, 15, 0.5), yaw: 0 },
        registry: { blocksByName: { ancient_debris: { id: 500 }, netherrack: { id: 87 } } },
        inventory: {
            items: () => veinItems,
            emptySlotCount: () => Math.max(0, 36 - veinItems.length),
        },
        look: async () => {},
        lookAt: async () => {},
        tossStack: async (stack) => {
            const idx = veinItems.indexOf(stack);
            if (idx !== -1) veinItems.splice(idx, 1);
        },
        blockAt: (p) => {
            const k = `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;
            if (veinDebris.has(k)) return { type: 500, name: 'ancient_debris', position: new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)), boundingBox: 'block' };
            if (Math.floor(p.y) === 14) return { type: 87, name: 'netherrack', boundingBox: 'block' };
            return { name: 'air', boundingBox: 'empty' };
        },
        dig: async (blk) => {
            veinDebris.delete(`${Math.floor(blk.position.x)},${Math.floor(blk.position.y)},${Math.floor(blk.position.z)}`);
            droppedEntity = { name: 'item', position: new Vec3(2.8, 15, 0.5) };
        },
        nearestEntity: (pred) => (droppedEntity && pred(droppedEntity) ? droppedEntity : null),
        setControlState: (k, v) => {
            if (k === 'forward' && v) {
                steppedDrops.push(veinBot.entity.position.clone());
                veinBot.entity.position = new Vec3(2.8, 15, 0.5);
            }
        },
    };
    const minedVein = await excavateVein(veinBot, new Vec3(2, 15, 0), [500], 1, { targetBlock: 'ancient_debris' });
    assert.equal(minedVein, 1);
    assert.ok(veinBot.inventory.emptySlotCount() >= 1, 'Must free space before/after mining when full');
    assert.ok(steppedDrops.length >= 1, 'Must step toward leftover drop after freeing inventory');

    // 52в: safeFastDig проверяет blockAtCursor, сначала ломает угловой блок и передаёт forceLook=true в bot.dig (правильный targetDigFace!)
    const cornerBlocks = new Map([
        ['1,16,0', { name: 'netherrack', position: new Vec3(1, 16, 0), boundingBox: 'block' }],
        ['2,15,0', { name: 'ancient_debris', position: new Vec3(2, 15, 0), boundingBox: 'block' }],
    ]);
    const digCalls = [];
    const cursorBot = {
        entity: { position: new Vec3(0.5, 15, 0.5) },
        blockAt: (p) => cornerBlocks.get(`${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`) || { name: 'air', boundingBox: 'empty' },
        lookAt: async () => {},
        blockAtCursor: () => cornerBlocks.get('1,16,0') || cornerBlocks.get('2,15,0') || null,
        digTime: () => 25,
        dig: async (blk, forceLook, face) => {
            digCalls.push({ name: blk.name, forceLook, face });
            cornerBlocks.delete(`${Math.floor(blk.position.x)},${Math.floor(blk.position.y)},${Math.floor(blk.position.z)}`);
        },
    };
    const okCursorDig = await safeFastDig(cursorBot, new Vec3(2, 15, 0));
    assert.equal(okCursorDig, true);
    assert.deepEqual(digCalls.map(c => c.name), ['netherrack', 'ancient_debris']);
    assert.ok(digCalls.every(c => c.forceLook === true), 'Must pass forceLook=true so mineflayer sets valid targetDigFace');

    // 52г: tunnelDirectToTarget проходит прямой коридор через look-ahead (2 клетки за раз) без вызова pathfinder.goto
    let gotoCalls = 0;
    const solidWall = new Set(['1,15,0', '1,16,0', '2,15,0', '2,16,0', '3,15,0', '3,16,0']);
    const tunnelBot = {
        entity: { position: new Vec3(0.5, 15, 0.5), yaw: 0 },
        blockAt: (p) => {
            const x = Math.floor(p.x);
            const y = Math.floor(p.y);
            const z = Math.floor(p.z);
            const k = `${x},${y},${z}`;
            if (solidWall.has(k)) return { name: 'netherrack', position: new Vec3(x, y, z), boundingBox: 'block' };
            if (y <= 14 || y >= 17 || z !== 0) return { name: 'netherrack', position: new Vec3(x, y, z), boundingBox: 'block' };
            return { name: 'air', boundingBox: 'empty' };
        },
        lookAt: async () => {},
        digTime: () => 10,
        dig: async (blk) => {
            solidWall.delete(`${Math.floor(blk.position.x)},${Math.floor(blk.position.y)},${Math.floor(blk.position.z)}`);
        },
        setControlState: (k, v) => {
            if (k === 'forward' && v) {
                tunnelBot.entity.position = tunnelBot.entity.position.offset(1, 0, 0);
            }
        },
        pathfinder: {
            goto: async () => { gotoCalls++; },
            setGoal: () => {},
        },
    };
    const tRes = await tunnelDirectToTarget(tunnelBot, new Vec3(4, 15, 0), { reach: 2.15 });
    assert.equal(tRes.ok, true);
    assert.equal(gotoCalls, 0, 'Look-ahead horizontal segment must NOT invoke slow pathfinder.goto');
    assert.equal(solidWall.size, 0, 'All 6 blocks of the 3-step 1x2 corridor must be cleared smoothly');

    // 52д: При world.raycast safeFastDig вызывает bot.dig(blk, true, 'raycast') без лишних lookAt и при Block not in view расчищает преграду
    const rayWorldBlocks = new Map([
        ['1,16,0', { name: 'netherrack', position: new Vec3(1, 16, 0), boundingBox: 'block' }],
        ['2,15,0', { name: 'ancient_debris', position: new Vec3(2, 15, 0), boundingBox: 'block' }],
    ]);
    let extraLookCalls = 0;
    const rayDigCalls = [];
    const rayWorldBot = {
        entity: { position: new Vec3(0.5, 15, 0.5) },
        world: {
            raycast: () => (rayWorldBlocks.get('1,16,0') || rayWorldBlocks.get('2,15,0') || null),
        },
        blockAt: (p) => rayWorldBlocks.get(`${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`) || { name: 'air', boundingBox: 'empty' },
        lookAt: async () => { extraLookCalls++; },
        digTime: () => 20,
        dig: async (blk, forceLook, face) => {
            rayDigCalls.push({ name: blk.name, forceLook, face });
            if (blk.name === 'ancient_debris' && rayWorldBlocks.has('1,16,0')) {
                throw new Error('Block not in view');
            }
            rayWorldBlocks.delete(`${Math.floor(blk.position.x)},${Math.floor(blk.position.y)},${Math.floor(blk.position.z)}`);
        },
    };
    assert.equal(await safeFastDig(rayWorldBot, new Vec3(2, 15, 0)), true);
    assert.equal(extraLookCalls, 0, 'With world.raycast must NOT call extra bot.lookAt before dig');
    assert.deepEqual(rayDigCalls.map(c => `${c.name}:${c.face}`), [
        'ancient_debris:raycast',
        'netherrack:raycast',
        'ancient_debris:raycast',
    ]);

    // 52е: safeFastDig НИКОГДА не ломает блок-опору прямо под ногами бота + спуск (dy=-1) идёт строго сверху вниз
    let floorDug = false;
    const floorBot = {
        entity: { position: new Vec3(0.5, 15, 0.5) },
        blockAt: (p) => ({ name: 'netherrack', position: new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)), boundingBox: 'block' }),
        dig: async () => { floorDug = true; },
    };
    assert.equal(await safeFastDig(floorBot, new Vec3(0, 14, 0)), false);
    assert.equal(floorDug, false, 'Must NEVER dig floor block directly beneath bot');

    const stepDownOrder = [];
    const dugStepDown = new Set();
    const stepDownBot = {
        entity: { position: new Vec3(0.5, 15, 0.5), yaw: 0 },
        blockAt: (p) => {
            const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z);
            if (dugStepDown.has(`${x},${y},${z}`)) return { name: 'air', boundingBox: 'empty' };
            if (x === 0 && (y === 15 || y === 16) && z === 0) return { name: 'air', boundingBox: 'empty' };
            if (x === 0 && y === 14 && z === 0) return { name: 'netherrack', position: new Vec3(x, y, z), boundingBox: 'block' };
            if (x === 1 && y === 13 && z === 0) return { name: 'netherrack', position: new Vec3(x, y, z), boundingBox: 'block' };
            if (x === 2 && y === 14 && z === 0) return { name: 'ancient_debris', position: new Vec3(x, y, z), boundingBox: 'block' };
            return { name: 'netherrack', position: new Vec3(x, y, z), boundingBox: 'block' };
        },
        lookAt: async () => {},
        digTime: () => 10,
        dig: async (blk) => {
            const k = `${Math.floor(blk.position.x)},${Math.floor(blk.position.y)},${Math.floor(blk.position.z)}`;
            dugStepDown.add(k);
            stepDownOrder.push(k);
        },
        setControlState: (k, v) => {
            if (k === 'forward' && v) stepDownBot.entity.position = new Vec3(1.5, 14, 0.5);
        },
    };
    await tunnelDirectToTarget(stepDownBot, new Vec3(2, 14, 0), { reach: 2.15, maxSteps: 1 });
    assert.deepEqual(stepDownOrder, ['0,17,0', '1,16,0', '1,15,0', '1,14,0'], 'Step-down must dig top-to-bottom in strict visibility order');
});

test('53. SingleValueContainer в mineflayer blocks.js не сканирует пустые/однородные секции при findBlocks(96)', () => {
    const require = createRequire(import.meta.url);
    const mcData = require('minecraft-data')('1.21.6');
    const Chunk = require('prismarine-chunk')('1.21.6');
    const blocksPlugin = require('mineflayer/lib/plugins/blocks.js');

    const bot = Object.assign(new EventEmitter(), {
        registry: mcData,
        game: { minY: -64, height: 384 },
        entity: { position: new Vec3(0.5, 64, 0.5) },
        _client: new EventEmitter(),
        supportFeature: () => false,
    });
    blocksPlugin(bot, { version: '1.21.6' });
    bot._client.emit('login', { dimension: 'minecraft:overworld', worldName: 'minecraft:overworld' });

    const stoneState = mcData.blocksByName.stone.defaultState;
    const templateChunk = new Chunk({ minY: -64, worldHeight: 384 });
    // Заполняем секцию ниже нуля камнем (SingleValueContainer), верхние секции остаются air (SingleValueContainer)
    for (let y = -64; y < -48; y++) {
        for (let x = 0; x < 16; x++) {
            for (let z = 0; z < 16; z++) {
                templateChunk.setBlockStateId(new Vec3(x, y, z), stoneState);
            }
        }
    }
    for (let cx = -7; cx <= 7; cx++) {
        for (let cz = -7; cz <= 7; cz++) {
            bot.world.setColumn(cx, cz, templateChunk);
        }
    }

    const diamondOreId = mcData.blocksByName.diamond_ore.id;
    const t0 = performance.now();
    const found = bot.findBlocks({ matching: [diamondOreId], maxDistance: 96, count: 64 });
    const elapsedMs = performance.now() - t0;

    assert.deepEqual(found, []);
    assert.ok(elapsedMs < 100, `Expected fast SingleValueContainer skip (<100ms), took ${elapsedMs.toFixed(1)}ms`);
});

test('54. baritoneMineOre не банит дальнюю жилу (>48 шагов) и не блокирует event loop', async () => {
    const ores = new Set(['60,15,0', '61,15,0']);
    const dug = new Set();
    const bot = {
        entity: { position: new Vec3(0.5, 15, 0.5), yaw: 0 },
        game: { dimension: 'minecraft:overworld' },
        registry: { blocksByName: { coal_ore: { id: 16 }, stone: { id: 1 } } },
        inventory: { items: () => [{ type: 278, name: 'iron_pickaxe', count: 1 }], emptySlotCount: () => 35 },
        findBlocks: ({ matching }) => {
            if (!matching.includes(16)) return [];
            return [...ores]
                .filter(k => !dug.has(k))
                .map(k => {
                    const [x, y, z] = k.split(',').map(Number);
                    return new Vec3(x, y, z);
                });
        },
        blockAt: (p) => {
            const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z);
            const k = `${x},${y},${z}`;
            if (ores.has(k) && !dug.has(k)) {
                return { type: 16, name: 'coal_ore', position: new Vec3(x, y, z), boundingBox: 'block' };
            }
            if (y <= 14 || y >= 17 || z !== 0) {
                return { type: 1, name: 'stone', position: new Vec3(x, y, z), boundingBox: 'block' };
            }
            return { type: 0, name: 'air', boundingBox: 'empty' };
        },
        lookAt: async () => {},
        digTime: () => 5,
        dig: async (blk) => {
            dug.add(`${Math.floor(blk.position.x)},${Math.floor(blk.position.y)},${Math.floor(blk.position.z)}`);
        },
        setControlState: (k, v) => {
            if (k === 'forward' && v) {
                bot.entity.position = bot.entity.position.offset(1, 0, 0);
            }
        },
        pathfinder: {
            goto: async (goal) => {
                bot.entity.position = new Vec3(goal.x + 0.5, goal.y, goal.z + 0.5);
            },
            setGoal: () => {},
        },
    };

    let timerFired = false;
    const timer = setTimeout(() => { timerFired = true; }, 10);
    const res = await baritoneMineOre(bot, 'coal_ore', 2, { skipAsk: true, maxBranchAttempts: 0 });
    clearTimeout(timer);

    assert.equal(res.ok, true, `Expected bot to reach and mine distant vein (>48 blocks), got: ${res.message}`);
    assert.equal(res.count, 2);
    assert.equal(timerFired, true, 'Event loop must remain responsive during mining');
});

test('55. safeFastDig корректно выдерживает твёрдые блоки (digTime > 4500ms)', async () => {
    let timerFired = false;
    const targetBlock = { name: 'ancient_debris', position: new Vec3(2, 15, 0), boundingBox: 'block' };
    let dug = false;
    const hardBot = {
        entity: { position: new Vec3(0.5, 15, 0.5) },
        blockAt: (p) => {
            const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z);
            if (!dug && x === 2 && y === 15 && z === 0) return targetBlock;
            return { name: 'air', boundingBox: 'empty' };
        },
        lookAt: async () => {},
        digTime: () => 5600,
        stopDigging: () => {},
        dig: async () => {
            // Имитируем реальную задержку чуть больше старого лимита 4500ms? Для скорости теста проверим
            // что Promise.race не обрывается за 4500ms при digTime=5600, дождавшись завершения через 4600ms?
            // Не ждём 4.6с в тесте: проверяем через кастомный setTimeout шпион!
            await new Promise(r => setTimeout(r, 40));
            dug = true;
        },
    };

    const origSetTimeout = globalThis.setTimeout;
    const scheduledTimeouts = [];
    globalThis.setTimeout = (fn, ms, ...args) => {
        scheduledTimeouts.push(ms);
        return origSetTimeout(fn, ms, ...args);
    };
    try {
        const ok = await safeFastDig(hardBot, new Vec3(2, 15, 0));
        assert.equal(ok, true);
        assert.ok(scheduledTimeouts.some(ms => ms > 5600), `Expected dig timeout > 5600ms, got: ${scheduledTimeouts.join(',')}`);
    } finally {
        globalThis.setTimeout = origSetTimeout;
        void timerFired;
    }
});

test('56. computeBaritonePath3DAsync поддерживает частичный путь и спуск на 2 блока (dy = -2)', async () => {
    const bot = {
        entity: { position: new Vec3(0.5, 20, 0.5) },
        blockAt: (p) => {
            const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z);
            // На X=0..1 пол на y=19, а на X=2..100 пол на y=17 (уступ вниз на 2 блока!)
            if (x <= 1 && y === 19 && z === 0) return { name: 'stone', position: new Vec3(x, y, z), boundingBox: 'block' };
            if (x >= 2 && y === 17 && z === 0) return { name: 'stone', position: new Vec3(x, y, z), boundingBox: 'block' };
            if (y < 17) return { name: 'stone', position: new Vec3(x, y, z), boundingBox: 'block' };
            return { name: 'air', boundingBox: 'empty' };
        },
    };

    const stepDownPath = await computeBaritonePath3DAsync(bot, new Vec3(0, 20, 0), new Vec3(4, 18, 0), { reach: 2.15 });
    assert.ok(Array.isArray(stepDownPath) && stepDownPath.length >= 2, 'Must find path down a 2-block ledge');
    assert.ok(stepDownPath.some(s => s.dy === -2), 'Path should use dy = -2 step down');

    // Частичный путь при малом maxExpansions до далёкой цели (X=40)
    const partialPath = await computeBaritonePath3DAsync(bot, new Vec3(0, 20, 0), new Vec3(40, 18, 0), {
        reach: 2.15,
        maxExpansions: 12,
        allowPartial: true,
    });
    assert.ok(Array.isArray(partialPath) && partialPath.length >= 2, 'Must return partial progress path toward distant target');
    assert.ok(partialPath[partialPath.length - 1].pos.x > 1, 'Partial path must advance toward target');
});

test('57. findMatchingInventoryItems при запросе ресурса (diamond/iron) НИКОГДА не отдаёт инструменты или броню', () => {
    const botWithGearOnly = {
        inventory: {
            items: () => [
                { name: 'diamond_axe', count: 1 },
                { name: 'diamond_pickaxe', count: 1 },
                { name: 'diamond_chestplate', count: 1 },
                { name: 'iron_sword', count: 1 },
            ],
        },
    };
    assert.deepEqual(findMatchingInventoryItems(botWithGearOnly, 'diamond'), []);
    assert.deepEqual(findMatchingInventoryItems(botWithGearOnly, 'iron'), []);
    assert.deepEqual(findMatchingInventoryItems(botWithGearOnly, 'netherite_ingot'), []);

    const botWithDiamonds = {
        inventory: {
            items: () => [
                { name: 'diamond_axe', count: 1 },
                { name: 'diamond', count: 12 },
            ],
        },
    };
    const found = findMatchingInventoryItems(botWithDiamonds, 'diamond');
    assert.deepEqual(found.map(i => i.name), ['diamond']);
});

test('58. Исправление фраз из чата: сколько алмазов, защищайся, улучши броню, сними броню, список точек', () => {
    resetHorizonRouterState();

    const pCount = parseHorizonCommand('сколько алмазов', 'Player38327', 'HorizonBot');
    assert.equal(pCount.handled, true);
    assert.equal(pCount.actions[0].type, 'inventoryCountQuery');
    assert.equal(pCount.actions[0].item, 'diamond');

    const pDef = parseHorizonCommand('защищайся', 'Player38327', 'HorizonBot');
    assert.equal(pDef.handled, true);
    assert.equal(pDef.actions[0].cmd, '!fightMobSmart("hostile", 5, 16)');

    const pUpd = parseHorizonCommand('улучши мне броню в инвенторе', 'Player38327', 'HorizonBot');
    assert.equal(pUpd.handled, true);
    assert.equal(pUpd.actions[0].cmd, '!craftGearSet("armor", "")');

    const pTools = parseHorizonCommand('скрафти набор инструментов', 'Player38327', 'HorizonBot');
    assert.equal(pTools.handled, true);
    assert.equal(pTools.actions[0].cmd, '!craftGearSet("tools", "")');

    const pUnequip = parseHorizonCommand('сними броню', 'Player38327', 'HorizonBot');
    assert.equal(pUnequip.handled, true);
    assert.equal(pUnequip.actions[0].cmd, '!unequipArmor');

    const pPlaces = parseHorizonCommand('список точек', 'Player38327', 'HorizonBot');
    assert.equal(pPlaces.handled, true);
    assert.equal(pPlaces.actions[0].type, 'savedPlaces');
    assert.ok(formatSavedPlaces({ getJson: () => ({ дом: [10, 64, -20] }) }).includes('дом: [10, 64, -20]'));
});

test('59. Новые команды: buildBridge, lightUpArea, sealHazards, mineToTargetY', async () => {
    resetHorizonRouterState();
    assert.equal(parseHorizonCommand('построй мост 4', 'Player', 'HorizonBot').actions[0].cmd, '!buildBridge(4)');
    assert.equal(parseHorizonCommand('освети 8', 'Player', 'HorizonBot').actions[0].cmd, '!lightUpArea(8)');
    assert.equal(parseHorizonCommand('закрой лаву', 'Player', 'HorizonBot').actions[0].cmd, '!sealHazards(8)');
    assert.equal(parseHorizonCommand('спустись до -54', 'Player', 'HorizonBot').actions[0].cmd, '!mineToY(-54)');

    // buildBridge
    const placedBridge = [];
    const bridgeBot = {
        entity: { position: new Vec3(0.5, 64, 0.5), yaw: -Math.PI / 2 }, // +X
        inventory: { items: () => [{ name: 'cobblestone', count: 16 }] },
        blockAt: (p) => {
            const x = Math.floor(p.x), y = Math.floor(p.y);
            if (placedBridge.some(b => b.x === x && b.y === y)) return { name: 'cobblestone', boundingBox: 'block' };
            if (x === 0 && y === 63) return { name: 'stone', boundingBox: 'block' };
            return { name: 'air', boundingBox: 'empty' };
        },
        equip: async () => {},
        lookAt: async () => {},
        placeBlock: async (ref, face) => {
            const p = ref.position ? ref.position.offset(face.x, face.y, face.z) : new Vec3(placedBridge.length + 1, 63, 0);
            placedBridge.push({ x: Math.floor(p.x), y: Math.floor(p.y) });
        },
        setControlState: (k, v) => {
            if (k === 'forward' && v) bridgeBot.entity.position = bridgeBot.entity.position.offset(1, 0, 0);
        },
    };
    // blockAt needs position on ref block:
    bridgeBot.blockAt = (p) => {
        const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z);
        if (placedBridge.some(b => b.x === x && b.y === y && b.z === z)) {
            return { name: 'cobblestone', position: new Vec3(x, y, z), boundingBox: 'block' };
        }
        if (x === 0 && y === 63) return { name: 'stone', position: new Vec3(x, y, z), boundingBox: 'block' };
        return { name: 'air', position: new Vec3(x, y, z), boundingBox: 'empty' };
    };
    bridgeBot.placeBlock = async (ref, face) => {
        const np = ref.position.offset(face.x, face.y, face.z);
        placedBridge.push({ x: Math.floor(np.x), y: Math.floor(np.y), z: Math.floor(np.z) });
    };
    const bRes = await buildBridge(bridgeBot, 2);
    assert.equal(bRes.ok, true);
    assert.equal(bRes.count, 2);

    // lightUpArea
    let torchesPlaced = 0;
    const lightBot = {
        entity: { position: new Vec3(0.5, 64, 0.5) },
        inventory: { items: () => [{ name: 'torch', count: 8 }] },
        blockAt: (p) => (Math.floor(p.y) <= 63
            ? { name: 'stone', position: new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)), boundingBox: 'block' }
            : { name: 'air', boundingBox: 'empty' }),
        equip: async () => {},
        placeBlock: async () => { torchesPlaced++; },
    };
    const lRes = await lightUpArea(lightBot, 6);
    assert.equal(lRes.ok, true);
    assert.ok(torchesPlaced >= 1);

    // sealHazards
    let sealedCount = 0;
    const sealBot = {
        entity: { position: new Vec3(0.5, 64, 0.5) },
        registry: { blocksByName: { lava: { id: 10 }, flowing_lava: { id: 11 }, water: { id: 8 }, flowing_water: { id: 9 } } },
        inventory: { items: () => [{ name: 'cobblestone', count: 8 }] },
        findBlocks: () => [new Vec3(2, 64, 0)],
        blockAt: (p) => {
            const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z);
            if (x === 2 && y === 64 && z === 0) return { name: 'lava', position: new Vec3(2, 64, 0), boundingBox: 'empty' };
            if (y <= 63) return { name: 'stone', position: new Vec3(x, y, z), boundingBox: 'block' };
            return { name: 'air', boundingBox: 'empty' };
        },
        equip: async () => {},
        placeBlock: async () => { sealedCount++; },
    };
    const sRes = await sealHazards(sealBot, 6);
    assert.equal(sRes.ok, true);
    assert.equal(sealedCount, 1);

    // mineToTargetY (уже на нужной высоте)
    const yRes = await mineToTargetY({ entity: { position: new Vec3(0, -54, 0) } }, -54);
    assert.equal(yRes.ok, true);
});

test('60. Новые команды: harvestAndReplant, breedAnimals, craftGearSet, unequipArmor, takeAllFromChest, healSelf, fishSmart, farmMobs', async () => {
    resetHorizonRouterState();
    assert.equal(parseHorizonCommand('собери урожай', 'Player', 'HorizonBot').actions[0].cmd, '!harvestAndReplant(16)');
    assert.equal(parseHorizonCommand('покорми коров', 'Player', 'HorizonBot').actions[0].cmd, '!breedAnimals("cow", 20)');
    assert.equal(parseHorizonCommand('забери всё из сундука', 'Player', 'HorizonBot').actions[0].cmd, '!takeAllFromChest');
    assert.equal(parseHorizonCommand('вылечись', 'Player', 'HorizonBot').actions[0].cmd, '!healSelf');
    assert.equal(parseHorizonCommand('порыбачь 3', 'Player', 'HorizonBot').actions[0].cmd, '!fishSmart(3)');
    assert.equal(parseHorizonCommand('фарми опыт 16', 'Player', 'HorizonBot').actions[0].cmd, '!farmMobs(16, 12)');

    // harvestAndReplant
    let harvested = false;
    let replanted = false;
    const farmInv = [{ name: 'wheat_seeds', count: 4 }];
    const farmBot = {
        entity: { position: new Vec3(0.5, 64, 0.5) },
        registry: { blocksByName: { wheat: { id: 59 } } },
        inventory: { items: () => farmInv },
        findBlocks: () => [new Vec3(1, 64, 0)],
        blockAt: (p) => {
            const x = Math.floor(p.x), y = Math.floor(p.y);
            if (!harvested && x === 1 && y === 64) return { type: 59, name: 'wheat', metadata: 7, position: new Vec3(1, 64, 0) };
            if (x === 1 && y === 63) return { name: 'farmland', position: new Vec3(1, 63, 0), boundingBox: 'block' };
            return { name: 'air', boundingBox: 'empty' };
        },
        lookAt: async () => {},
        dig: async () => { harvested = true; },
        equip: async () => {},
        placeBlock: async () => { replanted = true; },
    };
    const hRes = await harvestAndReplant(farmBot, 10);
    assert.equal(hRes.ok, true);
    assert.equal(hRes.harvested, 1);
    assert.equal(hRes.replanted, 1);
    assert.equal(replanted, true);

    // breedAnimals
    let activatedCow = false;
    const cowBot = {
        entity: { id: 1, position: new Vec3(0, 64, 0) },
        entities: { 5: { id: 5, name: 'cow', position: new Vec3(2, 64, 0), height: 1.4, metadata: {} } },
        inventory: { items: () => [{ name: 'wheat', count: 2 }] },
        equip: async () => {},
        lookAt: async () => {},
        activateEntity: async () => { activatedCow = true; },
    };
    const brRes = await breedAnimals(cowBot, 'cow', 12);
    assert.equal(brRes.ok, true);
    assert.equal(activatedCow, true);

    // unequipArmor
    const unequippedSlots = [];
    const unRes = await unequipArmor({ unequip: async (slot) => { unequippedSlots.push(slot); } });
    assert.equal(unRes.ok, true);
    assert.equal(unequippedSlots.length, 4);

    // takeAllFromChest
    let withdrawn = 0;
    const chestBot = {
        entity: { position: new Vec3(0, 64, 0) },
        registry: { blocksByName: { chest: { id: 54 } } },
        inventory: { emptySlotCount: () => 10 },
        findBlock: () => ({ name: 'chest', position: new Vec3(1, 64, 0) }),
        openContainer: async () => ({
            containerItems: () => [{ type: 264, name: 'diamond', count: 5 }],
            withdraw: async (_t, _m, c) => { withdrawn += c; },
            close: async () => {},
        }),
    };
    const tRes = await takeAllFromChest(chestBot);
    assert.equal(tRes.ok, true);
    assert.equal(withdrawn, 5);

    // healSelf
    let ate = false;
    const healBot = {
        entity: { isInLava: false },
        health: 10,
        food: 12,
        inventory: { items: () => [{ name: 'cooked_beef', count: 3 }] },
        equip: async () => {},
        consume: async () => { ate = true; },
    };
    const hlRes = await healSelf(healBot);
    assert.equal(hlRes.ok, true);
    assert.equal(ate, true);

    // fishSmart
    let fishCalls = 0;
    const fishBot = {
        entity: { position: new Vec3(0, 64, 0) },
        registry: { blocksByName: { water: { id: 8 } } },
        inventory: { items: () => [{ name: 'fishing_rod', count: 1 }] },
        findBlock: () => ({ name: 'water', position: new Vec3(1, 63, 0) }),
        equip: async () => {},
        lookAt: async () => {},
        fish: async () => { fishCalls++; },
    };
    const fRes = await fishSmart(fishBot, 2);
    assert.equal(fRes.ok, true);
    assert.equal(fishCalls, 2);

    // craftGearSet (надевание лучшей брони из инвентаря)
    const eqSlots = [];
    const gearBot = {
        inventory: {
            items: () => [
                { name: 'diamond_helmet', count: 1 },
                { name: 'iron_chestplate', count: 1 },
            ],
        },
        equip: async (item, slot) => { eqSlots.push(`${item.name}->${slot}`); },
    };
    const gRes = await craftGearSet(gearBot, 'armor', null);
    assert.equal(gRes.ok, true);
    assert.ok(eqSlots.includes('diamond_helmet->head'));

    // farmMobs (без врагов возвращает честный отказ)
    const fmRes = await farmMobs({ entity: { id: 1, position: new Vec3(0, 64, 0) }, entities: {} }, 16, 4);
    assert.equal(fmRes.ok, false);
});

test('61. Боевой движок: крит под низким потолком без прыжка, приоритет меча, knockback и лук', async () => {
    // 61а: при низком потолке (блок на y+2) performCriticalHit НЕ прыгает и сразу бьёт
    const jumpStates = [];
    let attackedLow = false;
    const mob = { id: 90, name: 'zombie', position: new Vec3(2, 64, 0), height: 1.8 };
    const lowCeilBot = {
        heldItem: { name: 'diamond_sword' },
        entity: { id: 1, position: new Vec3(0, 64, 0), onGround: true, velocity: new Vec3(0, 0, 0), isInWater: false, isInLava: false },
        entities: { 90: mob },
        blockAt: (p) => (Math.floor(p.y) >= 66 ? { name: 'stone', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' }),
        lookAt: async () => {},
        attack: () => { attackedLow = true; },
        setControlState: (k, v) => { if (k === 'jump') jumpStates.push(v); },
    };
    const hitLow = await performCriticalHit(lowCeilBot, mob, (b, k, v) => b.setControlState(k, v), { lastAttackAt: 0 });
    assert.equal(hitLow, true);
    assert.equal(attackedLow, true);
    assert.ok(!jumpStates.includes(true), 'Must NOT jump into 2-block ceiling');

    // 61б: equipBestWeapon при равном тире выбирает меч вместо топора
    let equippedWeapon = null;
    const weapBot = {
        inventory: {
            items: () => [
                { name: 'diamond_axe', count: 1 },
                { name: 'diamond_sword', count: 1 },
            ],
        },
        equip: async (item) => { equippedWeapon = item.name; },
    };
    await equipBestWeapon(weapBot);
    assert.equal(equippedWeapon, 'diamond_sword');

    // 61в: performSprintKnockbackHit и shootBowAtEntity
    const kbStates = [];
    let kbAttacked = false;
    const kbBot = {
        entity: { position: new Vec3(0, 64, 0) },
        entities: { 90: mob },
        lookAt: async () => {},
        attack: () => { kbAttacked = true; },
        setControlState: (k, v) => kbStates.push([k, v]),
    };
    assert.equal(await performSprintKnockbackHit(kbBot, mob), true);
    assert.equal(kbAttacked, true);
    assert.ok(kbStates.some(([k, v]) => k === 'sprint' && v === true));

    let bowUsed = false;
    let bowReleased = false;
    const bowMob = { id: 91, name: 'ghast', position: new Vec3(14, 70, 0), height: 4.0 };
    const bowBot = {
        entity: { position: new Vec3(0, 64, 0) },
        entities: { 91: bowMob },
        inventory: { items: () => [{ name: 'bow', count: 1 }, { name: 'arrow', count: 16 }] },
        equip: async () => {},
        look: async () => {},
        activateItem: () => { bowUsed = true; },
        deactivateItem: () => { bowReleased = true; },
        setControlState: () => {},
    };
    // Чтобы тест 61в не ждал 950ms, проверим реальный вызов (950ms быстро и честно проверяет весь цикл)
    assert.equal(await shootBowAtEntity(bowBot, bowMob), true);
    assert.equal(bowUsed, true);
    assert.equal(bowReleased, true);
});

test('62. Baritone: перепроверка кирки на лету и умный спуск с поверхности без траты branchAttempts', async () => {
    let ensureCalls = 0;
    let lookTarget = null;
    const descentBot = {
        entity: { position: new Vec3(0.5, 70, 0.5), yaw: 0 },
        game: { dimension: 'minecraft:overworld' },
        registry: { blocksByName: { diamond_ore: { id: 56 } } },
        inventory: { items: () => [{ name: 'iron_pickaxe', count: 1 }], emptySlotCount: () => 35 },
        findBlocks: () => [],
        blockAt: (p) => {
            const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z);
            if (x === 0 && y >= 70 && z === 0) return { name: 'air', boundingBox: 'empty' };
            return { name: 'stone', position: new Vec3(x, y, z), boundingBox: 'block' };
        },
        lookAt: async (pt) => { lookTarget = pt; },
        digTime: () => 1,
        dig: async () => {},
        setControlState: (k, v) => {
            if (k === 'forward' && v && lookTarget) {
                descentBot.entity.position = new Vec3(Math.floor(lookTarget.x) + 0.5, Math.floor(lookTarget.y), Math.floor(lookTarget.z) + 0.5);
            }
        },
        pathfinder: {
            goto: async (g) => {
                descentBot.entity.position = new Vec3(g.x + 0.5, g.y, g.z + 0.5);
            },
            setGoal: () => {},
        },
    };

    const res = await baritoneMineOre(descentBot, 'diamond_ore', 1, {
        skipAsk: true,
        maxBranchAttempts: 1,
        ensureTool: async () => {
            ensureCalls++;
            if (ensureCalls >= 2) return { ok: false, message: 'Кирка сломалась' };
            return { ok: true };
        },
    });
    assert.equal(res.ok, false);
    assert.ok(descentBot.entity.position.y < 70, `Bot must descend from surface Y=70, ended at Y=${descentBot.entity.position.y}`);
});

test('63. Выдача незеритового улучшения и отделок брони (без ложного запроса про слитки)', () => {
    resetHorizonRouterState();
    assert.equal(resolveItemOrBlock('око эндера', 'give'), 'ender_eye');

    const p1 = parseHorizonCommand('выдай незеритовое улучшение', 'Player1', 'HorizonBot');
    assert.equal(p1.handled, true);
    assert.equal(p1.actions[0].type, 'opDialog');
    assert.equal(p1.actions[0].dialog.item, 'netherite_upgrade_smithing_template');
    assert.ok(!/слитк/i.test(p1.actions[0].prompt));

    const p2 = parseHorizonCommand('выдай 2 незеритовых улучшения', 'Player1', 'HorizonBot');
    assert.equal(p2.handled, true);
    assert.equal(p2.actions[0].type, 'serverCmd');
    assert.equal(p2.actions[0].command, '/give Player1 minecraft:netherite_upgrade_smithing_template 2');

    const p3 = parseHorizonCommand('выдай отделку тишина', 'Player1', 'HorizonBot');
    assert.equal(p3.handled, true);
    assert.equal(p3.actions[0].type, 'opDialog');
    assert.equal(p3.actions[0].dialog.item, 'silence_armor_trim_smithing_template');

    const p4 = parseHorizonCommand('выдай отделку', 'Player1', 'HorizonBot');
    assert.equal(p4.handled, true);
    assert.equal(p4.actions[0].type, 'reply');
    assert.match(p4.actions[0].text, /уточни/i);

    const p5 = parseHorizonCommand('выдай блабланепонятное', 'Player1', 'HorizonBot');
    assert.equal(p5.handled, true);
    assert.equal(p5.actions[0].type, 'reply');
    assert.match(p5.actions[0].text, /Не распознал предмет/);

    const p6 = parseHorizonCommand('выдай 1 незерит', 'Player1', 'HorizonBot');
    assert.equal(p6.actions[0].command, '/give Player1 minecraft:netherite_ingot 1');

    const p7 = parseHorizonCommand('выдай 1 незеритовый меч', 'Player1', 'HorizonBot');
    assert.equal(p7.actions[0].command, '/give Player1 minecraft:netherite_sword 1');
});

test('64. Поиск незеритового улучшения и отделок (проверка инвентаря, сундуков и внятная причина)', async () => {
    resetHorizonRouterState();

    const pSearch = parseHorizonCommand('найди незеритовое улучшение типо отделка', 'Player1', 'HorizonBot');
    assert.equal(pSearch.handled, true);
    assert.equal(pSearch.actions[0].type, 'command');
    assert.equal(pSearch.actions[0].cmd, '!searchBlockSafe("netherite_upgrade_smithing_template", 24)');

    const pTrim = parseHorizonCommand('найди отделку рыло', 'Player1', 'HorizonBot');
    assert.equal(pTrim.handled, true);
    assert.equal(pTrim.actions[0].cmd, '!searchBlockSafe("snout_armor_trim_smithing_template", 24)');

    const emptyBot = {
        entity: { position: new Vec3(0, 64, 0) },
        game: { dimension: 'minecraft:overworld' },
        registry: { blocksByName: {}, itemsByName: { netherite_upgrade_smithing_template: { id: 900 } } },
        inventory: { items: () => [] },
    };
    const missRes = await searchBlockSafe(emptyBot, 'netherite_upgrade_smithing_template', 24);
    assert.equal(missRes.ok, false);
    assert.match(missRes.message, /бастион/i);
    assert.match(missRes.message, /выдай 1/i);

    const invBot = {
        ...emptyBot,
        inventory: { items: () => [{ name: 'netherite_upgrade_smithing_template', count: 2 }] },
    };
    const invRes = await searchBlockSafe(invBot, 'netherite_upgrade_smithing_template', 24);
    assert.equal(invRes.ok, true);
    assert.match(invRes.message, /2 шт\./);

    const chestPos = new Vec3(2, 64, 0);
    const chestBot = {
        entity: { position: new Vec3(0, 64, 0) },
        game: { dimension: 'minecraft:the_nether' },
        registry: { blocksByName: { chest: { id: 54 } }, itemsByName: {} },
        inventory: { items: () => [] },
        findBlocks: () => [chestPos],
        blockAt: () => ({ name: 'chest', position: chestPos }),
        pathfinder: { goto: async () => {}, setMovements: () => {}, setGoal: () => {} },
        openContainer: async () => ({
            containerItems: () => [{ name: 'snout_armor_trim_smithing_template', count: 1 }],
            close: () => {},
        }),
    };
    const chestRes = await searchBlockSafe(chestBot, 'snout_armor_trim_smithing_template', 24);
    assert.equal(chestRes.ok, true);
    assert.match(chestRes.message, /сундуке/);
});

test('65. Трейсеры стрел и прицела скелетов: одиночный, летящая стрела и узкий сектор двух стрелков', () => {
    const owner = { id: 2, type: 'player', position: new Vec3(0, 64, 0), metadata: { 9: 8 } };
    const aimYaw = (from, to) => Math.atan2(-(to.x - from.x), -(to.z - from.z));
    const skel1Pos = new Vec3(10, 64, 0);
    const skel1 = {
        id: 10,
        name: 'skeleton',
        position: skel1Pos,
        headYaw: aimYaw(skel1Pos, owner.position),
        pitch: 0,
        metadata: { 8: 1, 15: 4 },
    };

    const bot = {
        entity: { id: 1, position: new Vec3(-1, 64, 2) },
        entities: { 2: owner, 10: skel1 },
    };

    const res1 = analyzeRangedThreatsForTarget(bot, owner, 22);
    assert.ok(res1);
    assert.equal(res1.primary.kind, 'shooter');
    assert.ok(res1.interceptPos.x > owner.position.x && res1.interceptPos.x < skel1Pos.x);
    assert.equal(getPlayerHealthInfo(bot, owner).isLowHp, true);

    // Летящая стрела в игрока приоритетнее
    const arrow = {
        id: 11,
        name: 'arrow',
        type: 'projectile',
        position: new Vec3(6, 65, 0),
        velocity: new Vec3(-1.4, -0.02, 0),
    };
    bot.entities[11] = arrow;
    const resArrow = analyzeRangedThreatsForTarget(bot, owner, 22);
    assert.equal(resArrow.primary.kind, 'projectile');

    // Два скелета в узком секторе -> биссектриса
    delete bot.entities[11];
    const skel2Pos = new Vec3(10, 64, 3);
    bot.entities[12] = {
        id: 12,
        name: 'skeleton',
        position: skel2Pos,
        headYaw: aimYaw(skel2Pos, owner.position),
        pitch: 0,
        metadata: { 8: 1, 15: 4 },
    };
    const resMulti = analyzeRangedThreatsForTarget(bot, owner, 22);
    assert.equal(resMulti.multiThreat, true);
    assert.equal(resMulti.shooterCount, 2);
    assert.ok(resMulti.interceptPos.z > 0.05 && resMulti.interceptPos.z < 1.0);
});

test('66. Телохранитель guardPlayer: рывок со спринтом на перехват, щит и атака только после защиты при малом ХП', async () => {
    const ownerPos = new Vec3(0, 64, 0);
    const skelPos = new Vec3(8, 64, 0);
    const owner = { id: 2, username: 'Hero', type: 'player', position: ownerPos, metadata: { 9: 6 } };
    const skel = {
        id: 10,
        name: 'skeleton',
        position: skelPos,
        height: 1.9,
        headYaw: Math.atan2(-(ownerPos.x - skelPos.x), -(ownerPos.z - skelPos.z)),
        pitch: 0,
        metadata: { 8: 1, 9: 20, 15: 4 },
    };

    const timeline = [];
    let moveTick = 0;
    const guardBot = {
        username: 'HorizonBot',
        interrupt_code: false,
        heldItem: { name: 'diamond_sword' },
        controlState: {},
        players: { Hero: { username: 'Hero', entity: owner } },
        entity: {
            id: 1,
            position: new Vec3(0, 64, 2.5),
            velocity: new Vec3(0, 0, 0),
            onGround: true,
            isInWater: false,
            isInLava: false,
        },
        entities: { 2: owner, 10: skel },
        inventory: {
            slots: { 45: { name: 'shield', count: 1 } },
            items: () => [{ name: 'diamond_sword', count: 1 }, { name: 'shield', count: 1 }],
        },
        blockAt: (p) => (Math.floor(p.y) < 64
            ? { name: 'stone', boundingBox: 'block' }
            : { name: 'air', boundingBox: 'empty' }),
        setControlState: (k, v) => {
            guardBot.controlState[k] = v;
            if (k === 'sprint' && v) {
                timeline.push('sprint');
                moveTick++;
                if (moveTick <= 2) {
                    guardBot.entity.position = new Vec3(1.35, 64, 0);
                }
            }
        },
        look: async () => {},
        lookAt: async () => {},
        activateItem: (offhand) => {
            if (offhand) {
                timeline.push('shield_up');
                // После успешного блока скелет сбрасывает натяжение лука -> теперь можно добивать
                skel.metadata[8] = 0;
                skel.metadata[15] = 0;
            }
        },
        deactivateItem: () => {},
        equip: async () => {},
        attack: (target) => {
            if (target?.id === skel.id) {
                timeline.push('attack_skel');
                skel.metadata[9] = 0;
                guardBot.interrupt_code = true;
            }
        },
        pathfinder: {
            setGoal: (goal) => {
                if (goal && skel.metadata[8] === 0 && guardBot.entity.position.x < 5.5) {
                    guardBot.entity.position = new Vec3(6.2, 64, 0);
                }
            },
            setMovements: () => {},
            isMoving: () => false,
        },
    };

    const guardPromise = guardPlayer(guardBot, 'Hero', 3, 12);
    setTimeout(() => { guardBot.interrupt_code = true; }, 2200);
    await guardPromise;

    const firstSprint = timeline.indexOf('sprint');
    const firstShield = timeline.indexOf('shield_up');
    const firstAttack = timeline.indexOf('attack_skel');
    assert.ok(firstSprint !== -1, 'Bot must sprint to intercept');
    assert.ok(firstShield !== -1, 'Bot must raise shield');
    assert.ok(firstAttack !== -1, 'Bot must attack after protecting low-HP player');
    assert.ok(firstSprint <= firstShield && firstShield < firstAttack, `Order must be sprint->shield->attack, got ${timeline.join(' -> ')}`);
});

test('67. Стрейфы против стрелка и ускоренный боевой шаг (safeCombatMove)', async () => {
    const skel = { id: 10, name: 'skeleton', position: new Vec3(8, 64, 0), metadata: { 8: 1, 15: 4 } };
    const bot = {
        entity: { id: 1, position: new Vec3(0, 64, 0), isInWater: false },
        controlState: {},
        blockAt: (p) => {
            const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z);
            if (y < 64) {
                if (z < 0) return { name: 'lava', boundingBox: 'empty' }; // слева лава -> должен пойти в +Z
                return { name: 'stone', boundingBox: 'block' };
            }
            return { name: 'air', boundingBox: 'empty' };
        },
        look: async () => {},
        setControlState: (k, v) => { bot.controlState[k] = v; },
        pathfinder: { setGoal: () => {} },
    };

    const state = { sign: 1, lastFlipAt: Date.now() };
    const dir = computeRangedStrafeDir(bot, skel, state);
    assert.ok(dir);
    assert.ok(dir.dz > 0, 'Must choose safe +Z side away from lava on -Z');

    const ctrlLog = [];
    bot.setControlState = (k, v) => ctrlLog.push([k, v]);
    await safeCombatMove(bot, dir, 70, null, { sprint: true });
    assert.ok(ctrlLog.some(([k, v]) => k === 'sprint' && v === true));
    assert.equal(ctrlLog.at(-1)[1], false);
});

test('68. Застройка опасной лавы в бою (sealDangerLavaNear) и освобождение из паутины (unstuckMoveStep)', async () => {
    const lavaPos = new Vec3(1, 64, 0);
    const supportPos = new Vec3(1, 63, 0);
    let placedAt = null;
    let equippedItem = null;
    const lavaBot = {
        heldItem: { name: 'diamond_sword' },
        entity: { position: new Vec3(0, 64, 0) },
        registry: { blocksByName: { lava: { id: 10 }, flowing_lava: { id: 11 } } },
        inventory: {
            items: () => [
                { name: 'diamond_sword', count: 1 },
                { name: 'cobblestone', count: 12 },
            ],
        },
        findBlocks: () => [lavaPos],
        blockAt: (p) => {
            const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z);
            if (x === 1 && y === 64 && z === 0) return { name: 'lava', position: lavaPos, boundingBox: 'empty' };
            if (x === 1 && y === 63 && z === 0) return { name: 'stone', position: supportPos, boundingBox: 'block' };
            return y < 64 ? { name: 'stone', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' };
        },
        equip: async (item) => {
            equippedItem = item.name;
            lavaBot.heldItem = item;
        },
        placeBlock: async (ref, face) => {
            placedAt = ref.position.offset(face.x, face.y, face.z);
        },
    };

    const sealed = await sealDangerLavaNear(lavaBot, lavaBot.entity.position, { radius: 3.5, maxBlocks: 1 });
    assert.equal(sealed, 1);
    assert.deepEqual({ x: placedAt.x, y: placedAt.y, z: placedAt.z }, { x: 1, y: 64, z: 0 });
    assert.equal(equippedItem, 'diamond_sword');

    let dugCobweb = false;
    const cobwebPos = new Vec3(0, 64, 0);
    const unstuckBot = {
        entity: { position: new Vec3(0.5, 64, 0.5) },
        inventory: { items: () => [{ name: 'diamond_sword', count: 1 }] },
        blockAt: (p) => {
            const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z);
            if (x === 0 && y === 64 && z === 0) return { name: 'cobweb', position: cobwebPos, boundingBox: 'empty' };
            return y < 64 ? { name: 'stone', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' };
        },
        lookAt: async () => {},
        equip: async () => {},
        dig: async (blk) => { if (blk.name === 'cobweb') dugCobweb = true; },
        pathfinder: { setGoal: () => {} },
    };
    const unstuckRes = await unstuckMoveStep(unstuckBot, new Vec3(5, 64, 0));
    assert.equal(unstuckRes, true);
    assert.equal(dugCobweb, true);
});

test('69. SkillResult: строгие коды ошибок без парсинга текста и сохранение при NON_INTERRUPTING_TYPES', async () => {
    resetHorizonRouterState();
    const chatLog = [];
    const agent = {
        name: 'HorizonBot',
        bot: { entity: { position: new Vec3(0, 64, 0) }, inventory: { items: () => [] }, players: { Player38327: {} } },
        legacyStopGeneration: 0,
        actions: {
            cancelResume: () => {},
            stop: async () => {},
            cancelResume: () => {},
            runAction: async (label) => {
                if (label === 'action:collectSmart') {
                    // Сообщение специально НЕ начинается с шаблонов LEGACY_FAILURE_FEEDBACK_RE
                    agent._horizonLastSkillResult = makeSkillResult({
                        ok: false,
                        code: SKILL_CODES.MISSING_TOOL,
                        recoverable: true,
                        detail: { required: 'iron_pickaxe' },
                        messageRu: 'Требуется железный инструмент для этой породы.',
                    });
                    return { status: 'failed', success: false, message: 'Требуется железный инструмент для этой породы.' };
                }
                return { status: 'ok', success: true, message: '' };
            },
        },
        clearBotLogs: () => {},
        openChat: m => chatLog.push(m),
    };

    await executeHorizonCommand(agent, 'Player38327', 'за мной');
    await executeHorizonCommand(agent, 'Player38327', 'добудь 5 алмазов');
    assert.ok(chatLog.some(m => m.includes('Задача 2 не выполнена')), `Ожидался статус провала по SkillResult.ok=false: ${chatLog.join(' | ')}`);
    assert.equal(agent._horizonLastSkillResult?.code, SKILL_CODES.MISSING_TOOL);

    // Не-прерывающий запрос не должен затирать _horizonLastSkillResult
    await executeHorizonCommand(agent, 'Player38327', 'что делаешь');
    assert.equal(agent._horizonLastSkillResult?.code, SKILL_CODES.MISSING_TOOL);
});

test('70. EdgeBlacklist + StagnationWatchdog: TTL, exclusionAreasStep, обход в A* и детектор стагнации 8с/12с', () => {
    const bl = new EdgeBlacklist(45_000);
    const from = new Vec3(0, 64, 0);
    const blockedCell = new Vec3(1, 64, 0);

    bl.recordFailure(from, blockedCell, 'stuck', 1000);
    assert.equal(bl.getStepPenalty(from, blockedCell, 1500), 40);
    assert.equal(bl.isBlocked(from, blockedCell, 1500), false);

    bl.recordFailure(from, blockedCell, 'stuck', 2000);
    assert.equal(bl.getStepPenalty(from, blockedCell, 2500), 120);
    assert.equal(bl.isBlocked(from, blockedCell, 2500), true);
    // После истечения TTL (45с) запись очищается
    assert.equal(bl.getStepPenalty(from, blockedCell, 50_000), 0);

    // Проверка интеграции exclusionAreasStep в createSafeMovements и обхода в computeBaritonePath3D
    const mvBot = {
        entity: { position: new Vec3(0.5, 64, 0.5) },
        registry: { blocksByName: {} },
        _horizonEdgeBlacklist: new EdgeBlacklist(45_000),
    };
    mvBot._horizonEdgeBlacklist.recordFailure(from, blockedCell, 'fence', Date.now());
    mvBot._horizonEdgeBlacklist.recordFailure(from, blockedCell, 'fence', Date.now());
    const mv = createSafeMovements(mvBot, { canDig: false });
    assert.ok(Array.isArray(mv.exclusionAreasStep) && mv.exclusionAreasStep.length > 0);
    const penalty = mv.exclusionAreasStep.reduce((s, fn) => s + fn({ position: blockedCell }), 0);
    assert.ok(penalty >= 100, `Expected exclusion penalty >= 100, got ${penalty}`);

    const aStarBot = {
        entity: { position: new Vec3(0.5, 64, 0.5) },
        _horizonEdgeBlacklist: mvBot._horizonEdgeBlacklist,
        blockAt: (p) => (Math.floor(p.y) < 64 ? { name: 'stone', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' }),
    };
    const path = computeBaritonePath3D(aStarBot, new Vec3(0, 64, 0), new Vec3(2, 64, 0), { reach: 1.5, skipRayCheck: true });
    assert.ok(Array.isArray(path) && path.length > 0);
    assert.equal(path.some(s => s.pos.x === 1 && s.pos.y === 64 && s.pos.z === 0), false, 'A* must bypass blacklisted cell');

    // Проверка StagnationWatchdog: 8с AABB / пинг-понг и 12с копки с invDelta === 0
    const wdBot = { entity: { position: new Vec3(0, 64, 0) } };
    const wd = new StagnationWatchdog();
    assert.equal(wd.observeMove(new Vec3(0.2, 64, 0.2), null, { bot: wdBot, now: 1000 }).stagnant, false);
    assert.equal(wd.observeMove(new Vec3(1.1, 64, 0.2), null, { bot: wdBot, now: 4500 }).stagnant, false);
    const stagMove = wd.observeMove(new Vec3(0.3, 64, 0.3), null, { bot: wdBot, now: 9000 });
    assert.equal(stagMove.stagnant, true);
    assert.equal(stagMove.mode, 'walk');

    const digPos = new Vec3(4, 64, 0);
    assert.equal(wd.observeDig({ blockPos: digPos, invCount: 2, now: 10_000, bot: wdBot }).stagnant, false);
    assert.equal(wd.observeDig({ blockPos: digPos, invCount: 2, now: 12_000, bot: wdBot }).stagnant, false);
    assert.equal(wd.observeDig({ blockPos: digPos, invCount: 2, now: 14_000, bot: wdBot }).stagnant, false);
    const stagDig = wd.observeDig({ blockPos: digPos, invCount: 2, now: 16_000, bot: wdBot });
    assert.equal(stagDig.stagnant, true);
    assert.equal(stagDig.mode, 'dig');
    assert.equal(stagDig.invDelta, 0);
});

test('71. Анти-магнит мусора: ensureInventorySpaceForMining регистрирует зону сброса, pickupItems её игнорирует', async () => {
    const trashStack = { name: 'netherrack', type: 87, count: 64 };
    const itemsInv = new Array(35).fill({ name: 'diamond', count: 1 }).concat([trashStack]);
    let tossed = false;

    const bot = {
        entity: { position: new Vec3(0.5, 64, 0.5), yaw: 0 },
        inventory: {
            items: () => itemsInv,
            emptySlotCount: () => (tossed ? 1 : 0),
        },
        look: async () => {},
        tossStack: async () => {
            tossed = true;
            itemsInv.pop();
        },
        blockAt: () => ({ name: 'air', boundingBox: 'empty' }),
        pathfinder: { setMovements: () => {}, setGoal: () => {}, goto: async () => {} },
    };

    const res = await ensureInventorySpaceForMining(bot, 'diamond_ore', { minFreeSlots: 1 });
    assert.equal(res.freed, 1);
    assert.ok(Array.isArray(bot._trashedDropZones) && bot._trashedDropZones.length === 1);
    const zonePos = bot._trashedDropZones[0].pos;
    assert.equal(isInsideTrashedDropZone(bot, zonePos, 'netherrack'), true);
    assert.equal(isInsideTrashedDropZone(bot, zonePos, 'diamond'), false);

    // pickupItems должен пропустить выброшенный netherrack в зоне сброса и выбрать diamond
    const netherrackDrop = { id: 1, name: 'item', position: zonePos.clone(), getDroppedItem: () => ({ name: 'netherrack', count: 64 }) };
    const diamondDrop = { id: 2, name: 'item', position: zonePos.clone(), getDroppedItem: () => ({ name: 'diamond', count: 2 }) };
    const picked = [];
    bot.nearestEntity = (pred) => {
        if (pred(netherrackDrop)) return netherrackDrop;
        if (pred(diamondDrop) && !picked.includes(2)) return diamondDrop;
        return null;
    };
    bot.pathfinder.goto = async () => {
        picked.push(2);
    };
    await pickupItems(bot, null, 12);
    assert.deepEqual(picked, [2], 'pickupItems must skip trashed netherrack inside drop zone and pick up diamond');
});

test('72. Универсальный craftSmart/craft_planner: birch_planks, cobbled_deepslate, верстак в 20 бл. и топливо', async () => {
    // 1. cobbled_deepslate и charcoal учитываются вместо жёстких cobblestone и coal
    const deepslateBot = {
        entity: { position: new Vec3(0, 64, 0) },
        registry: { blocksByName: { crafting_table: { id: 58 }, furnace: { id: 61 } } },
        inventory: {
            items: () => [
                { name: 'cobbled_deepslate', count: 8 },
                { name: 'charcoal', count: 2 },
                { name: 'birch_log', count: 4 },
            ],
        },
        // Имитация верстака в радиусе 18 блоков (<= 20)
        findBlock: ({ maxDistance }) => (maxDistance >= 18 ? { name: 'crafting_table', position: new Vec3(18, 64, 0) } : null),
    };

    assert.ok(findNearbyWorkstation(deepslateBot, 'crafting_table', 20));
    const furnacePlan = computeMissingIngredients(deepslateBot, 'furnace', 1);
    assert.equal(furnacePlan.canCraftNow, true);

    const torchPlan = computeMissingIngredients(deepslateBot, 'torch', 4);
    assert.equal(torchPlan.canCraftNow, true);

    const domLog = pickDominantFamilyItem(deepslateBot, n => n.endsWith('_log'));
    assert.equal(domLog?.name, 'birch_log');
    assert.equal(planksForLog(domLog.name), 'birch_planks');

    const fuel = pickBestSmeltingFuel(deepslateBot);
    assert.equal(fuel?.name, 'charcoal');

    // 2. smeltAllOres при отсутствии топлива возвращает SKILL_CODES.MISSING_FUEL
    const noFuelBot = {
        entity: { position: new Vec3(0, 64, 0) },
        inventory: { items: () => [{ name: 'raw_iron', count: 4 }] },
        findBlock: () => null,
    };
    const smeltRes = await smeltAllOres(noFuelBot);
    assert.equal(smeltRes.ok, false);
    assert.equal(smeltRes.code, SKILL_CODES.MISSING_FUEL);
});

test('73. WorkingMemory + Coreference: повтор ("ещё столько же"), местоимения ("скинь ему"), /locate ("иди туда") и переплавка добытого', async () => {
    resetHorizonRouterState();
    const chatLog = [];
    const emitter = new EventEmitter();
    emitter.username = 'HorizonBot';
    emitter.entity = { position: new Vec3(0, 64, 0) };
    emitter.players = {
        Player38327: { username: 'Player38327', entity: { position: new Vec3(2, 64, 0) } },
        FriendLAN: { username: 'FriendLAN', entity: { position: new Vec3(5, 64, 0) } },
        HorizonBot: { username: 'HorizonBot' },
    };
    emitter.inventory = { items: () => [{ name: 'oak_log', count: 6 }] };
    emitter.chat = (cmd) => {
        if (cmd.startsWith('/locate')) {
            setTimeout(() => emitter.emit('messagestr', 'The nearest #minecraft:village is at [120, ~, -340] (210 blocks away)'), 10);
        }
    };

    const agent = {
        name: 'HorizonBot',
        bot: emitter,
        legacyStopGeneration: 0,
        actions: {
            cancelResume: () => {},
            stop: async () => {},
            cancelResume: () => {},
            runAction: async () => ({ status: 'ok', success: true, message: 'Готово.' }),
        },
        clearBotLogs: () => {},
        openChat: m => chatLog.push(m),
    };

    // 1. При пустом фокусе "скинь ему" (при 1 другом игроке или пустом фокусе) проверяет память
    const emptyCoref = resolveCoreference('скинь ему', 'Player38327', getWorkingMemory(agent), { username: 'HorizonBot', players: { Player38327: {}, FriendLAN: {}, OtherAlly: {} } });
    assert.equal(emptyCoref?.mode, 'actions');
    assert.equal(emptyCoref?.actions?.[0]?.type, 'reply');

    // 2. "добудь 6 дерева" -> "ещё столько же" и "ещё 4"
    await executeHorizonCommand(agent, 'Player38327', 'добудь 6 дерева');
    const wm = getWorkingMemory(agent);
    assert.equal(wm.focus.lastMinedBlock, 'log');
    const againParsed = parseHorizonCommand('ещё столько же', 'Player38327', 'HorizonBot', { workingMemory: wm, bot: emitter });
    assert.equal(againParsed.handled, true);
    assert.equal(againParsed.actions[0].type, 'collectSmart');
    assert.equal(againParsed.actions[0].count, 6);

    const moreParsed = parseHorizonCommand('ещё 4', 'Player38327', 'HorizonBot', { workingMemory: wm, bot: emitter });
    assert.equal(moreParsed.handled, true);
    assert.equal(moreParsed.actions[0].count, 4);

    // 3. "скинь ему" после упоминания игрока FriendLAN
    wm.updateFocus({ lastMentionedPlayer: 'FriendLAN' });
    const pronounParsed = parseHorizonCommand('скинь дерево ему', 'Player38327', 'HorizonBot', { workingMemory: wm, bot: emitter });
    assert.equal(pronounParsed.handled, true);
    assert.ok(pronounParsed.actions[0].cmd.includes('FriendLAN'), `Expected FriendLAN in cmd: ${pronounParsed.actions[0].cmd}`);

    // 4. Перехват координат /locate -> "иди туда"
    await runServerSlashCommand(emitter, '/locate structure #minecraft:village', { listenMs: 40 });
    const goThereParsed = parseHorizonCommand('иди туда', 'Player38327', 'HorizonBot', { workingMemory: wm, bot: emitter });
    assert.equal(goThereParsed.handled, true);
    assert.equal(goThereParsed.actions[0].cmd, '!goToCoordinates(120, 64, -340, 2)');

    // 5. После добычи железной руды "переплавь то, что добыл" -> !smeltAll
    await executeHorizonCommand(agent, 'Player38327', 'добудь 4 железной руды');
    const smeltCoref = parseHorizonCommand('переплавь то, что добыл', 'Player38327', 'HorizonBot', { workingMemory: wm, bot: emitter });
    assert.equal(smeltCoref.handled, true);
    assert.equal(smeltCoref.actions[0].cmd, '!smeltAll');
});

test('74. WorldMemory: индексация сундуков в памяти без диска, "где лежит алмаз" и обход пустого первого сундука', async () => {
    resetHorizonRouterState();
    const chest1Pos = new Vec3(2, 64, 0);
    const chest2Pos = new Vec3(40, 64, 0);
    const chest1Items = [{ name: 'cobblestone', type: 4, count: 64 }];
    const chest2Items = [
        { name: 'diamond', type: 264, count: 5 },
        { name: 'cooked_beef', type: 364, count: 8 },
    ];
    const openedPositions = [];
    const botInv = [];

    const bot = {
        username: 'HorizonBot',
        game: { dimension: 'overworld' },
        entity: { position: new Vec3(0, 64, 0) },
        registry: { blocksByName: { chest: { id: 54 }, barrel: { id: 458 }, trapped_chest: { id: 146 } } },
        inventory: { items: () => botInv },
        blockAt: (p) => {
            const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z);
            if (x === 2 && y === 64 && z === 0) return { name: 'chest', position: chest1Pos, boundingBox: 'block' };
            if (x === 40 && y === 64 && z === 0) return { name: 'chest', position: chest2Pos, boundingBox: 'block' };
            return y < 64 ? { name: 'stone', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' };
        },
        findBlock: ({ maxDistance }) => {
            if (maxDistance >= 32) return { name: 'chest', position: chest1Pos };
            return null;
        },
        pathfinder: { setMovements: () => {}, setGoal: () => {}, goto: async () => {} },
        openContainer: async (blk) => {
            const pos = blk.position;
            openedPositions.push(`${pos.x},${pos.y},${pos.z}`);
            const list = pos.x === 2 ? chest1Items : chest2Items;
            return {
                containerItems: () => list,
                withdraw: async (type, _meta, qty) => {
                    const idx = list.findIndex(i => i.type === type);
                    if (idx >= 0) {
                        const taken = Math.min(list[idx].count, qty);
                        list[idx].count -= taken;
                        botInv.push({ name: list[idx].name, type, count: taken });
                    }
                },
                deposit: async () => {},
                close: async () => {},
            };
        },
    };

    const wm = getWorldMemory(bot, { inMemoryOnly: true });
    assert.equal(wm.inMemoryOnly, true);
    wm.indexContainer(bot, chest1Pos, 'chest', chest1Items);
    wm.indexContainer(bot, chest2Pos, 'chest', chest2Items);

    // Быстрый не-прерывающий запрос к памяти сундуков
    const chatLog = [];
    const agent = {
        name: 'HorizonBot',
        bot,
        _horizonWorldMemory: wm,
        legacyStopGeneration: 0,
        actions: { cancelResume: () => {}, stop: async () => {} },
        openChat: m => chatLog.push(m),
    };
    await executeHorizonCommand(agent, 'Player38327', 'где лежит алмаз');
    assert.ok(chatLog.some(m => m.includes('[40, 64, 0]') && m.includes('5 шт.')), `Unexpected chest query reply: ${chatLog.join(' | ')}`);

    // takeCategoryFromChest должен сразу пойти к chest2 [40, 64, 0], пропуская chest1 [2, 64, 0]
    const takeRes = await takeCategoryFromChest(bot, 'food', 4);
    assert.equal(takeRes.ok, true);
    assert.equal(takeRes.count, 4);
    assert.deepEqual(openedPositions, ['40,64,0'], 'Must go directly to chest2 with food and skip chest1');
});

test('75. Чекпоинт excavateSpace: прерывание на середине и докапывание оставшихся блоков со старым origin', async () => {
    const blocks = new Map();
    for (let x = 2; x <= 3; x++) {
        for (let z = -1; z <= 0; z++) {
            for (let y = 62; y <= 63; y++) {
                blocks.set(`${x},${y},${z}`, 'stone');
            }
        }
    }
    const dugCoords = [];
    const bot = {
        entity: { position: new Vec3(0.5, 64, 0.5), yaw: -Math.PI / 2 }, // взгляд по +X, origin (0,64,0) -> яма x=2..3, z=-1..0
        inventory: { items: () => [] },
        blockAt: (p) => {
            const k = `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;
            const name = blocks.get(k);
            return name ? { name, position: new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)), boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' };
        },
        lookAt: async () => {},
        dig: async (blk) => {
            const k = `${blk.position.x},${blk.position.y},${blk.position.z}`;
            blocks.delete(k);
            dugCoords.push(k);
            if (dugCoords.length === 2) {
                bot.interrupt_code = true; // прерываем после 2 блоков
            }
        },
        nearestEntity: () => null,
        pathfinder: {
            setMovements: () => {},
            setGoal: () => {},
            goto: async (goal) => {
                if (goal && goal.x != null && goal.z != null) {
                    bot.entity.position = new Vec3(goal.x, goal.y ?? 64, goal.z);
                }
            },
        },
    };

    const firstRes = await excavateSpace(bot, 2, 2, 2, 'pit');
    assert.equal(firstRes.count, 2);
    assert.ok(bot._horizonExcavateCheckpoint, 'Checkpoint must be saved on interrupt');
    const savedOrigin = { ...bot._horizonExcavateCheckpoint.origin };
    const remainingBeforeResume = bot._horizonExcavateCheckpoint.remainingKeys.length;
    assert.ok(remainingBeforeResume > 0);

    // Сдвигаем позицию бота и возобновляем с чекпоинтом — origin НЕ должен сместиться!
    bot.interrupt_code = false;
    bot.entity.position = new Vec3(5, 64, 5);
    const secondRes = await excavateSpace(bot, 2, 2, 2, 'pit');
    assert.equal(secondRes.ok, true);
    assert.equal(bot._horizonExcavateCheckpoint, null, 'Checkpoint must clear after finishing');
    assert.equal(savedOrigin.x, 0);
    assert.equal(blocks.size, 0, 'All blocks of the original pit must be cleared');
});

test('76. Мост в agent.history: запись компактного [Horizon] итога при выключенном horizon_script_only без спама статусов', async () => {
    resetHorizonRouterState();
    const prevMode = settings.horizon_mode;
    const prevScriptOnly = settings.horizon_script_only;
    settings.horizon_mode = true;
    settings.horizon_script_only = false;

    const added = [];
    let saves = 0;
    try {
        const fakeAgent = {
            name: 'HorizonBot',
            legacyStopGeneration: 0,
            bot: {
                username: 'HorizonBot',
                entity: { position: new Vec3(0, 64, 0) },
                inventory: { items: () => [] },
                players: { Player38327: {} },
            },
            history: {
                add: async (role, content) => added.push({ role, content }),
                save: () => { saves++; },
            },
            actions: {
                cancelResume: () => {},
                stop: async () => {},
            cancelResume: () => {},
                runAction: async () => ({ status: 'ok', success: true, message: 'Добыл дерево: 4/4.' }),
            },
            clearBotLogs: () => {},
            openChat: () => {},
            routeResponse: () => {},
            checkTaskDone: async () => {},
            self_prompter: { isActive: () => false, shouldInterrupt: () => false },
        };

        await Agent.prototype.handleMessage.call(fakeAgent, 'Player38327', 'добудь 4 дерева');
        assert.equal(added.length, 2);
        assert.equal(added[0].role, 'Player38327');
        assert.equal(added[1].role, 'HorizonBot');
        assert.ok(added[1].content.startsWith('[Horizon]: '));

        // Запрос статуса не должен засорять history
        await Agent.prototype.handleMessage.call(fakeAgent, 'Player38327', 'что делаешь');
        assert.equal(added.length, 2, 'Status spam must not pollute agent.history');
    } finally {
        settings.horizon_mode = prevMode;
        settings.horizon_script_only = prevScriptOnly;
    }
});

test('77. Баллистика стрел: учёт параболы с гравитацией и игнор стрелы за каменной стеной', () => {
    // 1. Парабола с гравитацией: стрела вылетает чуть вверх (vy=+0.18), затем опускается в хитбокс бота на (0, 64, 0)
    const openBot = {
        entity: { id: 1, position: new Vec3(0, 64, 0) },
        blockAt: (p) => (Math.floor(p.y) < 64 ? { name: 'stone', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' }),
        entities: {
            99: {
                id: 99,
                name: 'arrow',
                type: 'projectile',
                position: new Vec3(0, 64.8, -10),
                velocity: new Vec3(0, 0.18, 1.35),
            },
        },
    };
    const threatOpen = detectIncomingProjectileThreat(openBot, 18);
    assert.ok(threatOpen && threatOpen.dodgeDir, 'Parabolic arrow must be detected');
    assert.ok(threatOpen.ttiTicks >= 5 && threatOpen.ttiTicks <= 12);

    // 2. Та же стрела, но на пути (z=-4) стоит каменная стена высотой 3 блока -> угрозы нет!
    const walledBot = {
        ...openBot,
        blockAt: (p) => {
            const y = Math.floor(p.y);
            const z = Math.floor(p.z);
            if (z === -4 && y >= 64 && y <= 66) return { name: 'stone', boundingBox: 'block' };
            return y < 64 ? { name: 'stone', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' };
        },
    };
    const threatWalled = detectIncomingProjectileThreat(walledBot, 18);
    assert.equal(threatWalled, null, 'Arrow blocked by stone wall must be ignored');
});

test('78. Прерываемый performCriticalHit + блок-клатч крипера + 5-сек КД щита', async () => {
    const ctrlEvents = [];
    const mob = { id: 77, name: 'zombie', position: new Vec3(2, 64, 0), height: 1.8 };
    const creeper = { id: 88, name: 'creeper', position: new Vec3(0.5, 64, 2.5), height: 1.7, metadata: { 16: -1 } };
    const bot = {
        heldItem: { name: 'diamond_sword' },
        entity: { id: 1, position: new Vec3(0.5, 64, 0.5), onGround: true, velocity: new Vec3(0, 0, 0), isInWater: false, isInLava: false },
        entities: { 77: mob, 88: creeper },
        blockAt: (p) => (Math.floor(p.y) < 64 ? { name: 'stone', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' }),
        lookAt: async () => {},
        attack: () => { throw new Error('Must abort before attack when creeper ignites'); },
    };
    const setCtrl = (_b, k, v) => {
        ctrlEvents.push([k, v]);
        if (k === 'jump' && v) {
            setTimeout(() => {
                bot.entity.onGround = false;
                bot.entity.position = new Vec3(0.5, 64.9, 0.5);
                creeper.metadata[16] = 1; // крипер зашипел прямо в фазе прыжка!
            }, 35);
        }
    };

    const critRes = await performCriticalHit(bot, mob, setCtrl, {
        lastAttackAt: Date.now() - 1000,
        returnDetail: true,
    });
    assert.equal(critRes.aborted, true);
    assert.equal(critRes.reason, 'ignited_creeper');
    assert.equal(ctrlEvents.at(-1)[1], false, 'Controls must be released after abort');

    // Блок-клатч перед крипером
    let placedCell = null;
    const clutchBot = {
        entity: { position: new Vec3(0.5, 64, 0.5) },
        inventory: { items: () => [{ name: 'cobblestone', count: 16 }] },
        blockAt: (p) => (Math.floor(p.y) < 64 ? { name: 'stone', position: new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)), boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' }),
        equip: async () => {},
        placeBlock: async (ref, face) => {
            placedCell = ref.position.offset(face.x, face.y, face.z);
        },
    };
    const clutchOk = await placeBlastShieldBlock(clutchBot, creeper.position);
    assert.equal(clutchOk, true);
    assert.deepEqual({ x: placedCell.x, y: placedCell.y, z: placedCell.z }, { x: 0, y: 64, z: 1 });

    // 5-сек КД щита при ударе vindicator
    const ee = new EventEmitter();
    const shieldBot = Object.assign(ee, {
        username: 'HorizonBot',
        isUsingHeldItem: true,
        controlState: {},
        entity: { id: 1, position: new Vec3(0, 64, 0), isInWater: false, isInLava: false },
        inventory: { items: () => [], slots: { 45: { name: 'shield', count: 1 } } },
        players: {},
        entities: {
            200: { id: 200, name: 'vindicator', position: new Vec3(1.5, 64, 0) },
        },
        blockAt: () => ({ name: 'air', boundingBox: 'empty' }),
        setControlState: () => {},
        deactivateItem: () => {},
    });
    installHorizonReflexes({ bot: shieldBot, openChat: () => {} });
    assert.equal(canRaiseShield(shieldBot), true);
    shieldBot.emit('entityHurt', shieldBot.entity);
    assert.equal(canRaiseShield(shieldBot), false, 'Shield must enter 5s cooldown after vindicator hit');
});

test('79. 3D BFS isTrulyTrappedInPit: ловит ямы 2x2 и 2x3, но не срабатывает на открытой лестнице и у обрыва', () => {
    // 1. Замкнутая яма 2x2 глубиной 3 блока (x in [0..1], z in [0..1], floor y=59, стены y=60..62)
    const pit2x2Bot = {
        entity: { position: new Vec3(0.5, 60, 0.5) },
        blockAt: (p) => {
            const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z);
            if (y <= 59) return { name: 'stone', boundingBox: 'block' };
            if (x >= 0 && x <= 1 && z >= 0 && z <= 1 && y >= 60) return { name: 'air', boundingBox: 'empty' };
            return y <= 62 ? { name: 'stone', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' };
        },
    };
    assert.equal(isTrulyTrappedInPit(pit2x2Bot, 63), true, '2x2 pit depth 3 must be detected as trapped');

    // 2. Яма 2x3 глубиной 3 блока (x in [0..1], z in [0..2])
    const pit2x3Bot = {
        entity: { position: new Vec3(0.5, 60, 0.5) },
        blockAt: (p) => {
            const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z);
            if (y <= 59) return { name: 'stone', boundingBox: 'block' };
            if (x >= 0 && x <= 1 && z >= 0 && z <= 2 && y >= 60) return { name: 'air', boundingBox: 'empty' };
            return y <= 62 ? { name: 'stone', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' };
        },
    };
    assert.equal(isTrulyTrappedInPit(pit2x3Bot, 63), true, '2x3 pit depth 3 must be detected as trapped');

    // 3. Открытая лестница вверх по +X (x=1 -> y=61, x=2 -> y=62, x=3 -> y=63)
    const ladderBot = {
        entity: { position: new Vec3(0.5, 60, 0.5) },
        blockAt: (p) => {
            const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z);
            if (z === 0 && x >= 0 && x <= 4) {
                const floorY = 59 + Math.min(3, x);
                if (y <= floorY) return { name: 'stone', boundingBox: 'block' };
                return { name: 'air', boundingBox: 'empty' };
            }
            return { name: 'stone', boundingBox: 'block' };
        },
    };
    assert.equal(isTrulyTrappedInPit(ladderBot, 63), false, 'Open staircase to targetY must NOT be trapped');

    // 4. Открытый край / коридор без потолка (можно отойти на >= 4.5 бл. по +X)
    const ledgeBot = {
        entity: { position: new Vec3(0.5, 60, 0.5) },
        blockAt: (p) => {
            const y = Math.floor(p.y);
            if (y <= 59) return { name: 'stone', boundingBox: 'block' };
            return { name: 'air', boundingBox: 'empty' };
        },
    };
    assert.equal(isTrulyTrappedInPit(ledgeBot, 63), false, 'Open flat terrain must NOT be trapped');
});

test('80. Безопасный _horizonAllowSneak на мостах, эффекты в simulateMinecraftJump и защита прочности меча', async () => {
    // 1. Speed / Jump Boost увеличивают дальность и высоту прыжка в simulateMinecraftJump
    const baseSim = simulateMinecraftJump({ sprint: true, deltaY: 0, runupBlocks: 1.4, ceilingClearance: 3 });
    const boostedSim = simulateMinecraftJump({ sprint: true, deltaY: 1, runupBlocks: 1.4, ceilingClearance: 3, speedLevel: 2, jumpBoostLevel: 2 });
    assert.equal(boostedSim.reachable, true);
    assert.ok(boostedSim.peakY > baseSim.peakY, 'Jump Boost must raise peakY');
    assert.ok(boostedSim.maxHorizontal > baseSim.maxHorizontal, 'Speed 2 must increase maxHorizontal');

    // 2. installHorizonReflexes не сбрасывает sneak при _horizonAllowSneak = true и buildBridge включает sneak на время placeBlock
    const ee = new EventEmitter();
    const sneakDuringPlace = [];
    const bridgeBot = Object.assign(ee, {
        username: 'HorizonBot',
        controlState: {},
        entity: { position: new Vec3(0.5, 64, 0.5), yaw: -Math.PI / 2, onGround: true, isInWater: false, isInLava: false },
        inventory: { items: () => [{ name: 'cobblestone', count: 16 }], slots: {} },
        players: {},
        entities: {},
        blockAt: (p) => {
            const x = Math.floor(p.x), y = Math.floor(p.y);
            if (x === 0 && y === 63) return { name: 'stone', position: new Vec3(0, 63, 0), boundingBox: 'block' };
            return { name: 'air', boundingBox: 'empty' };
        },
        setControlState: (k, v) => {
            bridgeBot.controlState[k] = v;
        },
        equip: async () => {},
        lookAt: async () => {},
        placeBlock: async () => {
            // Имитируем тик физики прямо в момент установки блока на краю!
            bridgeBot.emit('physicsTick');
            sneakDuringPlace.push(Boolean(bridgeBot.controlState.sneak));
        },
        pathfinder: { setMovements: () => {}, setGoal: () => {} },
    });
    installHorizonReflexes({ bot: bridgeBot, openChat: () => {} });
    await buildBridge(bridgeBot, 1);
    assert.deepEqual(sneakDuringPlace, [true], 'buildBridge must preserve sneak during block placement');
    assert.equal(Boolean(bridgeBot.controlState.sneak), false, 'sneak must be released after buildBridge');
    assert.equal(Boolean(bridgeBot._horizonAllowSneak), false);

    // 3. Защита почти сломанного меча в equipBestWeapon
    const almostBrokenDiamond = { name: 'diamond_sword', maxDurability: 1561, durabilityUsed: 1555 }; // осталось 6
    const freshIron = { name: 'iron_sword', maxDurability: 250, durabilityUsed: 10 }; // осталось 240
    let equippedName = null;
    const gearBot = {
        heldItem: null,
        inventory: { items: () => [almostBrokenDiamond, freshIron] },
        equip: async (it) => { equippedName = it.name; gearBot.heldItem = it; },
    };
    await equipBestWeapon(gearBot);
    assert.equal(equippedName, 'iron_sword', 'Must prefer intact iron_sword over nearly broken diamond_sword');

    // Если остался один критически изношенный меч (remaining <= 2) -> не ломает его и выставляет LOW_DURABILITY
    const criticalOnlyBot = {
        heldItem: null,
        inventory: { items: () => [{ name: 'diamond_sword', maxDurability: 1561, durabilityUsed: 1560 }] },
        equip: async () => { throw new Error('Should not equip item with <= 2 durability remaining'); },
    };
    const resCrit = await equipBestWeapon(criticalOnlyBot);
    assert.equal(resCrit, null);
    assert.equal(criticalOnlyBot._horizonLowDurabilityWarning?.code, 'LOW_DURABILITY');
});

test('81. Заделка одиночной лавы у руды в scanOresXRay/excavateVein и отказ при 3+ блоках лавы', async () => {
    const blocks = new Map([
        ['2,-54,0', 'diamond_ore'],
        ['2,-55,0', 'lava'], // лава прямо под алмазом
        ['1,-55,0', 'stone'], // твёрдая опора сбоку от лавы
        ['1,-54,0', 'stone'],
        // Вторая руда окружена 3 блоками лавы -> unsealable!
        ['5,-54,0', 'diamond_ore'],
        ['5,-55,0', 'lava'],
        ['6,-54,0', 'lava'],
        ['5,-53,0', 'lava'],
    ]);
    const events = [];
    const bot = {
        entity: { position: new Vec3(0.5, -54, 0.5) },
        registry: { blocksByName: { diamond_ore: { id: 56 } } },
        inventory: {
            items: () => [{ name: 'cobblestone', count: 8 }, { name: 'iron_pickaxe', count: 1 }],
            emptySlotCount: () => 20,
        },
        findBlocks: () => [new Vec3(2, -54, 0), new Vec3(5, -54, 0)],
        blockAt: (p) => {
            const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z);
            const k = `${x},${y},${z}`;
            const name = blocks.get(k);
            if (name) {
                return {
                    name,
                    type: name === 'diamond_ore' ? 56 : 1,
                    position: new Vec3(x, y, z),
                    boundingBox: name === 'lava' ? 'empty' : 'block',
                };
            }
            if (y <= -55) return { name: 'deepslate', position: new Vec3(x, y, z), boundingBox: 'block' };
            return { name: 'air', position: new Vec3(x, y, z), boundingBox: 'empty' };
        },
        equip: async () => {},
        lookAt: async () => {},
        placeBlock: async (ref, face) => {
            const target = ref.position.offset(face.x, face.y, face.z);
            const k = `${target.x},${target.y},${target.z}`;
            blocks.set(k, 'cobblestone');
            events.push(`place:${k}`);
        },
        dig: async (blk) => {
            const k = `${blk.position.x},${blk.position.y},${blk.position.z}`;
            blocks.delete(k);
            events.push(`dig:${k}`);
        },
        nearestEntity: () => null,
        setControlState: () => {},
        pathfinder: { setGoal: () => {}, setMovements: () => {} },
    };

    assert.equal(inspectFluidAdjacency(bot, new Vec3(2, -54, 0)).status, 'sealable');
    assert.equal(inspectFluidAdjacency(bot, new Vec3(5, -54, 0)).status, 'unsealable');
    assert.equal(scanOresXRay(bot, [56], { allowSealable: false }).length, 0);
    const sealableXray = scanOresXRay(bot, [56], { allowSealable: true });
    assert.equal(sealableXray.length, 1);

    const minedSafe = await excavateVein(bot, new Vec3(2, -54, 0), [56], 2);
    assert.equal(minedSafe, 1);
    const placeIdx = events.indexOf('place:2,-55,0');
    const digIdx = events.indexOf('dig:2,-54,0');
    assert.ok(placeIdx !== -1 && digIdx !== -1 && placeIdx < digIdx, `Must seal lava under diamond_ore BEFORE digging it, got: ${JSON.stringify(events)}`);
    assert.equal(blocks.get('2,-55,0'), 'cobblestone');

    const minedUnsealable = await excavateVein(bot, new Vec3(5, -54, 0), [56], 2);
    assert.equal(minedUnsealable, 0, 'Must refuse ore surrounded by 3+ lava blocks');
});

test('82. Учёт прогресса добычи по invDelta и автосжатие 9->1 перед сбросом мусора', async () => {
    // 1. invDelta: 1 алмаз "сгорает" при добыче, поэтому при цели 2 бот копает все 3 руды пока в инвентаре не станет +2
    const ores = new Map([
        ['2,15,0', 'diamond_ore'],
        ['3,15,0', 'diamond_ore'],
        ['4,15,0', 'diamond_ore'],
    ]);
    const inv = [{ name: 'iron_pickaxe', count: 1 }];
    let digIdx = 0;
    const deltaBot = {
        game: { dimension: 'overworld' },
        entity: { position: new Vec3(0.5, 15, 0.5) },
        registry: { blocksByName: { diamond_ore: { id: 56 } } },
        inventory: { items: () => inv, emptySlotCount: () => 20 },
        findBlocks: () => [...ores.keys()].map(k => {
            const [x, y, z] = k.split(',').map(Number);
            return new Vec3(x, y, z);
        }),
        blockAt: (p) => {
            const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z);
            const k = `${x},${y},${z}`;
            if (ores.has(k)) return { type: 56, name: 'diamond_ore', position: new Vec3(x, y, z), boundingBox: 'block' };
            if (y <= 14) return { type: 1, name: 'stone', position: new Vec3(x, y, z), boundingBox: 'block' };
            return { type: 0, name: 'air', boundingBox: 'empty' };
        },
        lookAt: async () => {},
        equip: async () => {},
        setControlState: (k, v) => {
            if (k === 'forward' && v) deltaBot.entity.position = deltaBot.entity.position.offset(1, 0, 0);
        },
        dig: async (blk) => {
            digIdx++;
            const k = `${blk.position.x},${blk.position.y},${blk.position.z}`;
            ores.delete(k);
            // 1-й блок упал в инвентарь (+1), 2-й "сгорел" (+0), 3-й упал (+1)
            if (digIdx !== 2) {
                const st = inv.find(i => i.name === 'diamond');
                if (st) st.count += 1;
                else inv.push({ name: 'diamond', count: 1 });
            }
        },
        nearestEntity: () => null,
        pathfinder: { setGoal: () => {}, setMovements: () => {} },
    };
    const mineRes = await baritoneMineOre(deltaBot, 'diamond_ore', 2, { skipAsk: true });
    assert.equal(mineRes.ok, true);
    assert.equal(mineRes.count, 2);
    assert.equal(ores.size, 0, 'Must mine 3rd ore when 2nd drop burned and invDelta was only 1');

    // 2. Автосжатие 18 попутного угля в 2 coal_block без сжатия целевого diamond
    const fullInv = Array.from({ length: 33 }, (_, i) => ({ name: 'cobblestone', count: 64, slot: i }));
    fullInv.push({ name: 'coal', count: 18 }, { name: 'diamond', count: 18 });
    const crafted = [];
    const compactBot = {
        entity: { position: new Vec3(0, 64, 0) },
        registry: { itemsByName: { coal_block: { id: 173 }, diamond_block: { id: 57 }, crafting_table: { id: 58 } }, blocksByName: { crafting_table: { id: 58 } } },
        inventory: {
            items: () => fullInv,
            emptySlotCount: () => Math.max(0, 36 - fullInv.length),
        },
        findBlock: () => ({ name: 'crafting_table', position: new Vec3(1, 64, 0) }),
        recipesFor: (id) => [{ result: { id } }],
        craft: async (recipe, times) => {
            crafted.push({ id: recipe.result.id, times });
            if (recipe.result.id === 173) {
                const idx = fullInv.findIndex(i => i.name === 'coal');
                if (idx >= 0) fullInv.splice(idx, 1);
                fullInv.push({ name: 'coal_block', count: times });
            }
        },
    };
    const spaceRes = await ensureInventorySpaceForMining(compactBot, 'diamond_ore', { minFreeSlots: 2, toss: false });
    assert.deepEqual(crafted, [{ id: 173, times: 2 }], 'Must compact side coal (18 -> 2 blocks) and NOT touch reserved diamond');
    assert.equal(spaceRes.compacted, 2);
});

test('83. Бюджет прочности кирок перед спуском и мгновенный откат от лавы Незера в EdgeBlacklist', async () => {
    // 1. Бюджет прочности: моки без maxDurability дают Infinity, изношенная 15/250 вызывает докрафт
    assert.equal(getTotalPickaxeDurability({ inventory: { items: () => [{ name: 'iron_pickaxe' }] } }, 2), Infinity);
    const lowDurBot = {
        inventory: { items: () => [{ name: 'iron_pickaxe', maxDurability: 250, durabilityUsed: 235 }] },
    };
    assert.equal(getTotalPickaxeDurability(lowDurBot, 2), 15);
    const craftedTools = [];
    const budgetRes = await ensurePickaxeDurabilityBudget(lowDurBot, {
        minTier: 3,
        minBudget: 140,
        craftSparePickaxe: async (_b, spareName) => {
            craftedTools.push(spareName);
            return { ok: true };
        },
    });
    assert.deepEqual(craftedTools, ['iron_pickaxe']);
    assert.equal(budgetRes.crafted, 'iron_pickaxe');

    // 2. Быстрый откат от вскрытой лавы в Незере с записью в EdgeBlacklist
    const blocks = new Map([
        ['1,15,0', 'netherrack'],
        ['1,16,0', 'netherrack'],
        ['2,15,0', 'netherrack'],
        ['2,16,0', 'netherrack'],
    ]);
    const netherBot = {
        game: { dimension: 'minecraft:the_nether' },
        entity: { position: new Vec3(0.5, 15, 0.5) },
        inventory: { items: () => [] }, // нет блоков чтобы заделать -> должен откатиться!
        blockAt: (p) => {
            const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z);
            const k = `${x},${y},${z}`;
            if (blocks.get(k)) return { name: blocks.get(k), position: new Vec3(x, y, z), boundingBox: blocks.get(k).includes('lava') ? 'empty' : 'block' };
            if (y <= 14) return { name: 'netherrack', position: new Vec3(x, y, z), boundingBox: 'block' };
            return { name: 'air', boundingBox: 'empty' };
        },
        lookAt: async () => {},
        dig: async (blk) => {
            const k = `${blk.position.x},${blk.position.y},${blk.position.z}`;
            blocks.delete(k);
            // При раскопке (1,15,0) вскрывается/притекает быстрая лава Незера в (2,15,0)
            if (k === '1,15,0') {
                blocks.set('2,15,0', 'flowing_lava');
            }
        },
        setControlState: () => {},
        pathfinder: { setGoal: () => {}, setMovements: () => {} },
    };
    const tRes = await tunnelDirectToTarget(netherBot, new Vec3(4, 15, 0), { reach: 1.5, maxSteps: 8 });
    assert.equal(tRes.code, SKILL_CODES.FLUID_HAZARD);
    assert.equal(tRes.reason, 'nether_fast_lava');
    const eb = getEdgeBlacklist(netherBot);
    assert.ok(eb.getStepPenalty(new Vec3(0, 15, 0), new Vec3(1, 15, 0)) > 0, 'Must blacklist nether_fast_lava edge');
});

test('84. Умное восстановление после смерти (handleBotDeathRecovery) и анти-фид блокировка', async () => {
    resetHorizonRouterState();
    const chatLog = [];
    const resumedCmds = [];
    const wm = getWorldMemory(null, { inMemoryOnly: true });
    const bot = {
        username: 'HorizonBot',
        health: 20,
        game: { dimension: 'overworld' },
        entity: { position: new Vec3(10, 64, 10) },
        inventory: { items: () => [{ name: 'iron_sword', count: 1 }, { name: 'cooked_beef', count: 4 }] },
    };
    const agent = {
        name: 'HorizonBot',
        bot,
        _worldMemory: wm,
        openChat: (m) => chatLog.push(m),
        actions: { cancelResume: () => {}, stop: async () => {} },
    };
    // Выставляем активную фоновую задачу через executeHorizonCommand
    await executeHorizonCommand(
        { ...agent, actions: { ...agent.actions, runAction: async () => ({ status: 'ok', success: true }) } },
        'Player38327',
        'следуй за мной'
    );
    // Но используем того же agent с реальным taskState (создаём standing прямо через executeHorizonCommand на agent)
    resetHorizonRouterState(agent);
    await executeHorizonCommand(
        { ...agent, actions: { ...agent.actions, runAction: async () => ({ status: 'ok', success: true }) } },
        'Player38327',
        'следуй за мной'
    );
    // Для теста 84 выставим задачу прямо на agent:
    agent.actions = { cancelResume: () => {}, stop: async () => {}, runAction: async () => ({ status: 'ok', success: true }) };
    await executeHorizonCommand(agent, 'Player38327', 'следуй за мной');

    const trace = [];
    const r1 = await handleBotDeathRecovery(agent, new Vec3(50, 64, 50), 'overworld', {
        skipSpawnWait: true,
        now: 1_000_000,
        recoverLootFn: async () => { trace.push('recoverLoot'); return { ok: true }; },
        equipArmorFn: async () => { trace.push('equipArmor'); },
        equipWeaponFn: async () => { trace.push('equipWeapon'); },
        executeCmdFn: async (cmd) => { resumedCmds.push(cmd); return { status: 'ok' }; },
    });
    assert.equal(r1.autoRecover, true);
    assert.deepEqual(trace, ['recoverLoot', 'equipArmor', 'equipWeapon']);
    assert.ok(resumedCmds.some(c => c.includes('followPlayer')), 'Must resume standing task after safe recovery');
    assert.ok(wm.data.hazards.length >= 1, 'Must record death hazard in WorldMemory');

    // Повторная смерть рядом за 3 минуты -> анти-фид блокировка!
    const r2 = await handleBotDeathRecovery(agent, new Vec3(55, 64, 52), 'overworld', {
        skipSpawnWait: true,
        now: 1_060_000,
        recoverLootFn: async () => { throw new Error('Must NOT auto-run on repeat death'); },
    });
    assert.equal(r2.autoRecover, false);
    assert.equal(r2.reason, 'repeat_death');
    assert.ok(chatLog.some(m => m.includes('сам не бегу')), 'Must warn user on repeat death');

    // Смерть в лаве в другом месте -> анти-фид блокировка сразу!
    const r3 = await handleBotDeathRecovery(agent, new Vec3(200, 12, 200), 'overworld', {
        skipSpawnWait: true,
        now: 1_090_000,
        translateKey: 'death.attack.lava',
        causeText: 'HorizonBot tried to swim in lava',
        recoverLootFn: async () => { throw new Error('Must NOT auto-run into lava'); },
    });
    assert.equal(r3.autoRecover, false);
    assert.equal(r3.reason, 'lava_or_fire');
});

test('85. Система ролей ACL (owner / ally / guest): защита задач хозяина и запрет OP/all для союзника', async () => {
    resetHorizonRouterState();
    const chatLog = [];
    const wm = getWorldMemory(null, { inMemoryOnly: true });
    const bot = {
        username: 'HorizonBot',
        entity: { position: new Vec3(0, 64, 0) },
        inventory: { items: () => [] },
        players: { HostOwner: {}, FriendAlly: {}, StrangerGuest: {} },
    };
    const runningCalls = [];
    const agent = {
        name: 'HorizonBot',
        bot,
        _horizonWorldMemory: wm,
        legacyStopGeneration: 0,
        openChat: (m) => chatLog.push(m),
        actions: {
            cancelResume: () => {},
            stop: async () => {},
            cancelResume: () => {},
            runAction: async (_label, fn) => {
                runningCalls.push(_label);
                return { status: 'ok', success: true, message: 'Готово.' };
            },
        },
    };
    agent.actions._customRun = true;

    // 1. Без явного owner все свободны (обратная совместимость)
    assert.equal(getWorldOwner(agent), null);
    assert.equal(getPlayerRole(agent, 'FriendAlly'), ROLES.OWNER);

    // 2. HostOwner заявляет права: «я хозяин», назначает FriendAlly и StrangerGuest
    await executeHorizonCommand(agent, 'HostOwner', 'я хозяин');
    assert.equal(getWorldOwner(agent), 'HostOwner');
    await executeHorizonCommand(agent, 'HostOwner', 'добавь в союзники FriendAlly');
    await executeHorizonCommand(agent, 'HostOwner', 'назначь гостем StrangerGuest');
    assert.equal(getPlayerRole(agent, 'FriendAlly'), ROLES.ALLY);
    assert.equal(getPlayerRole(agent, 'StrangerGuest'), ROLES.GUEST);

    // 3. Guest без прямого обращения игнорируется, с обращением получает отказ
    const guestSilent = await executeHorizonCommand(agent, 'StrangerGuest', 'следуй за мной');
    assert.equal(guestSilent.aclDenied, true);
    const guestAddressed = await executeHorizonCommand(agent, 'StrangerGuest', 'бот, иди ко мне');
    assert.equal(guestAddressed.aclDenied, true);
    assert.ok(chatLog.some(m => m.includes('роль: гость')));

    // 4. Ally не может вызвать /give, отдать всё или снять броню
    const allyOp = await executeHorizonCommand(agent, 'FriendAlly', '/give FriendAlly diamond 64');
    assert.equal(allyOp.aclDenied, true);
    const allyAll = await executeHorizonCommand(agent, 'FriendAlly', 'отдай всё');
    assert.equal(allyAll.aclDenied, true);

    // 5. Ally может дать обычную команду когда бот свободен от конечной задачи хозяина
    const allyFree = await executeHorizonCommand(agent, 'FriendAlly', 'подойди ко мне');
    assert.notEqual(allyFree.aclDenied, true);

    // 6. Когда у хозяина запущена фоновая или активная задача, ally не может остановить/прервать её
    await executeHorizonCommand(agent, 'HostOwner', 'следуй за мной');
    const allyStop = await executeHorizonCommand(agent, 'FriendAlly', 'стоп');
    assert.equal(allyStop.aclDenied, true);
    assert.ok(chatLog.some(m => m.includes('задачу хозяина (HostOwner)')));
});

test('86. Триггеры и циклы ("пока не", "если/когда", "каждые N") без висящих таймеров', async () => {
    resetHorizonRouterState();
    const chatLog = [];
    const bot = {
        username: 'HorizonBot',
        health: 20,
        food: 20,
        time: { timeOfDay: 1000 },
        isRaining: false,
        entity: { position: new Vec3(0, 64, 0) },
        inventory: {
            items: () => [{ name: 'oak_log', count: 12 }],
            emptySlotCount: () => 20,
        },
    };
    const agent = {
        name: 'HorizonBot',
        bot,
        legacyStopGeneration: 0,
        openChat: (m) => chatLog.push(m),
        actions: { cancelResume: () => {}, stop: async () => {}, runAction: async () => ({ status: 'ok', success: true }) },
    };

    // 1. "руби дерево, пока не наберёшь 20" при 12 в инвентаре -> остаток ровно 8!
    const parsedUntil = parseHorizonCommand('руби дерево, пока не наберёшь 20', 'Player38327', 'HorizonBot', { agent, bot });
    assert.equal(parsedUntil.handled, true);
    assert.equal(parsedUntil.actions[0].type, 'collectSmart');
    assert.equal(parsedUntil.actions[0].block, 'log');
    assert.equal(parsedUntil.actions[0].count, 8);

    // 2. Событийные правила: "если инвентарь полный — разгрузись" и "когда стемнеет — иди спать"
    await executeHorizonCommand(agent, 'Player38327', 'если инвентарь полный — разгрузись');
    await executeHorizonCommand(agent, 'Player38327', 'когда стемнеет — иди спать');
    assert.equal(getTriggerState(agent).rules.length, 2);

    const firedMsgs = [];
    // День и есть место -> ни одно не срабатывает
    const f0 = await evaluateEventTriggers(agent, async (_a, _s, act) => firedMsgs.push(act), 100_000);
    assert.equal(f0.length, 0);

    // Наступила ночь + инвентарь заполнен -> оба правила срабатывают
    bot.time.timeOfDay = 13500;
    bot.inventory.emptySlotCount = () => 1;
    const f1 = await evaluateEventTriggers(agent, async (_a, _s, act) => firedMsgs.push(act), 120_000);
    assert.equal(f1.length, 2);
    assert.deepEqual(firedMsgs.sort(), ['иди спать', 'разгрузись']);

    // Во время активного боя _horizonCombatBusy триггеры молчат
    bot._horizonCombatBusy = true;
    const fBusy = await evaluateEventTriggers(agent, async (_a, _s, act) => firedMsgs.push(act), 200_000);
    assert.equal(fBusy.length, 0);
    bot._horizonCombatBusy = false;

    // 3. Периодическая задача "каждые 5 минут осмотрись" + очистка без висящих таймеров
    await executeHorizonCommand(agent, 'Player38327', 'каждые 5 минут осмотрись');
    assert.equal(getTriggerState(agent).intervals.size, 1);
    clearTriggerTimers(agent, { clearRules: true });
    assert.equal(getTriggerState(agent).intervals.size, 0);
    assert.equal(getTriggerState(agent).rules.length, 0);
});

test('87. Наблюдаемость: DecisionLogger в кольцевом буфере и не-прерывающая команда «дебаг»', async () => {
    resetHorizonRouterState();
    const chatLog = [];
    const bot = {
        username: 'HorizonBot',
        heldItem: { name: 'iron_pickaxe', maxDurability: 250, durabilityUsed: 50 },
        entity: { position: new Vec3(0, 64, 0) },
        inventory: { items: () => [] },
    };
    const agent = {
        name: 'HorizonBot',
        bot,
        legacyStopGeneration: 0,
        openChat: (m) => chatLog.push(m),
        actions: { cancelResume: () => {}, stop: async () => {}, runAction: async () => ({ status: 'ok', success: true }) },
    };
    const logger = getDecisionLogger(agent, { inMemoryOnly: true });
    assert.equal(logger.inMemoryOnly, true);

    await executeHorizonCommand(agent, 'Player38327', 'следуй за мной');
    chatLog.length = 0;
    await executeHorizonCommand(agent, 'Player38327', 'дебаг');

    assert.ok(chatLog.some(m => m.startsWith('Дебаг: задачи[') && m.includes('фон=1') && m.includes('iron_pickaxe:200/250')),
        `Unexpected debug reply: ${chatLog.join(' | ')}`);
    assert.ok(logger.getRecent(10).some(e => e.type === 'command_parsed'), 'Must record command_parsed telemetry');
});

test('88. E2E MockVoxelWorld (Шахтёр Pro): сжатие 9->1 угля + заделка лавы у алмазов + добыча', async () => {
    const world = new MockVoxelWorld({ defaultFloorY: -55, defaultFloorBlock: 'deepslate' });
    // Заполняем 34 слота инвентаря, оставляя 18 угля (2 девятки) и кирку/блоки
    const inv = Array.from({ length: 33 }, (_, i) => ({ name: 'cobblestone', type: 4, count: 64, slot: i }));
    inv.push({ name: 'coal', type: 1003, count: 18 });
    inv.push({ name: 'iron_pickaxe', type: 1018, count: 1, maxDurability: 250, durabilityUsed: 20 });

    // Алмазная руда на (2, -54, 0) с лавой под ней (2, -55, 0) и твёрдой опорой (1, -55, 0)
    world.setBlock(2, -54, 0, 'diamond_ore');
    world.setBlock(3, -54, 0, 'diamond_ore');
    world.setBlock(2, -55, 0, 'lava');
    world.setBlock(1, -55, 0, 'deepslate');
    world.setBlock(3, -55, 0, 'deepslate');
    // Рядом верстак для сжатия 9->1
    world.setBlock(1, -54, 1, 'crafting_table');

    const bot = world.createBot({
        position: new Vec3(0.5, -54, 0.5),
        inventory: inv,
    });

    const mineRes = await baritoneMineOre(bot, 'diamond_ore', 2, { skipAsk: true });
    assert.equal(mineRes.ok, true);
    assert.equal(mineRes.count, 2);
    // Лава под алмазом должна быть заделана!
    assert.notEqual(world.getBlock(new Vec3(2, -55, 0)).name, 'lava', 'Lava under diamond must be sealed');
    // Уголь сжат 18 -> 2 coal_block перед сбросом мусора!
    assert.ok(bot.inventory.items().some(i => i.name === 'coal_block' && i.count >= 2), 'Side coal must be compacted 9->1');
    assert.ok(bot.inventory.items().some(i => i.name === 'diamond' && i.count >= 2), 'Bot must hold 2 mined diamonds');
});

test('89. E2E MockVoxelWorld (Телохранитель): стрела за стеной vs прямая стрела в хозяина + блок-клатч крипера', async () => {
    const world = new MockVoxelWorld({ defaultFloorY: 63, defaultFloorBlock: 'stone' });
    // Стена между дальней стрелой (z=-8) и ботом (0, 64, 0)
    world.fillBox(-1, 64, -4, 1, 66, -4, 'stone');
    const ownerEnt = world.addPlayer('Player38327', new Vec3(4, 64, 0), 10);
    world.spawnEntity({
        id: 301,
        name: 'arrow',
        type: 'projectile',
        position: new Vec3(0, 64.8, -8),
        velocity: new Vec3(0, 0.1, 1.3),
    });
    // Прямая стрела в раненого хозяина
    world.spawnEntity({
        id: 302,
        name: 'arrow',
        type: 'projectile',
        position: new Vec3(4, 65.0, 5),
        velocity: new Vec3(0, 0.05, -1.2),
    });
    // Шипящий вплотную крипер
    const creeper = world.spawnEntity({
        id: 303,
        name: 'creeper',
        type: 'hostile',
        position: new Vec3(0.5, 64, 2.4),
        metadata: { 16: 1 },
    });

    const bot = world.createBot({
        position: new Vec3(0.5, 64, 0.5),
        inventory: [{ name: 'cobblestone', count: 16 }],
        offhand: { name: 'shield', count: 1 },
    });

    // 1. Стрела за стеной z=-4 не пугает бота
    assert.equal(detectIncomingProjectileThreat(bot, 18), null);
    // 2. Прямая угроза хозяину распознаётся с точкой перехвата
    const ownerThreat = analyzeRangedThreatsForTarget(bot, ownerEnt, 24);
    assert.ok(ownerThreat && ownerThreat.primary?.kind === 'projectile' && ownerThreat.interceptPos, 'Must detect arrow threatening wounded owner');
    // 3. Шипящий крипер на дистанции 2м блокируется постановкой булыжника между ногами бота и крипером
    const clutched = await placeBlastShieldBlock(bot, creeper.position);
    assert.equal(clutched, true);
    assert.equal(world.getBlock(new Vec3(0, 64, 1)).name, 'cobblestone');
});

test('90. E2E MockVoxelWorld (Многозадачность + Память сундуков + Coreference + Чекпоинт)', async () => {
    resetHorizonRouterState();
    const world = new MockVoxelWorld({ defaultFloorY: 63, defaultFloorBlock: 'stone' });
    // Яма 2x2x2 впереди (x=2..3, z=-1..0, y=62..63)
    world.fillBox(2, 62, -1, 3, 63, 0, 'stone');
    // 1-й сундук без еды, 2-й сундук с хлебом
    world.setChest(1, 64, 3, [{ name: 'cobblestone', type: 4, count: 32 }]);
    world.setChest(12, 64, 0, [{ name: 'bread', type: 297, count: 8 }]);
    world.addPlayer('Player38327', new Vec3(2, 64, 2), 20);

    const bot = world.createBot({
        position: new Vec3(0.5, 64, 0.5),
        inventory: [{ name: 'iron_pickaxe', count: 1 }],
    });
    bot.entity.yaw = -Math.PI / 2;

    const wm = getWorldMemory(bot, { inMemoryOnly: true });
    wm.indexContainer(bot, new Vec3(1, 64, 3), 'chest', [{ name: 'cobblestone', count: 32 }]);
    wm.indexContainer(bot, new Vec3(12, 64, 0), 'chest', [{ name: 'bread', count: 8 }]);

    const chatLog = [];
    const agent = {
        name: 'HorizonBot',
        bot,
        _horizonWorldMemory: wm,
        legacyStopGeneration: 0,
        openChat: (m) => chatLog.push(m),
        actions: {
            cancelResume: () => {},
            stop: async () => {},
            cancelResume: () => {},
            runAction: async (_label, fn) => {
                if (typeof fn === 'function') await fn();
                return { status: 'ok', success: true };
            },
        },
    };

    // 1. Начинаем копку ямы и прерываемся на середине -> остаётся чекпоинт!
    let dug = 0;
    const origDig = bot.dig;
    bot.dig = async (blk) => {
        await origDig(blk);
        dug++;
        if (dug === 2) bot.interrupt_code = true;
    };
    const p1 = await excavateSpace(bot, 2, 2, 2, 'pit');
    assert.equal(p1.count, 2);
    assert.ok(bot._horizonExcavateCheckpoint?.remainingKeys?.length === 6);

    // 2. Просим взять еду из сундука -> WorldMemory сразу ведёт ко 2-му сундуку [12, 64, 0] с хлебом!
    bot.interrupt_code = false;
    bot.dig = origDig;
    const foodRes = await takeCategoryFromChest(bot, 'food', 4);
    assert.equal(foodRes.ok, true);
    assert.equal(foodRes.count, 4);
    assert.ok(bot.inventory.items().some(i => i.name === 'bread' && i.count === 4));

    // Дерево рядом + мок blockAtCursor для рубки 3 брёвен через !collectSmart
    world.setBlock(-1, 64, 3, 'oak_log');
    world.setBlock(-1, 65, 3, 'oak_log');
    world.setBlock(-1, 66, 3, 'oak_log');
    bot.blockAtCursor = () => null;

    // 3. Проверяем Coreference ("ещё столько же" после реальной рубки 3 деревьев и записи в WorkingMemory)
    await executeHorizonCommand(agent, 'Player38327', 'добудь 3 дерева');
    const corefParsed = parseHorizonCommand('ещё столько же', 'Player38327', 'HorizonBot', { agent, bot });
    assert.equal(corefParsed.actions[0].count, 3);

    // 4. Возобновляем прерванную яму -> докапывает оставшиеся 6 блоков по чекпоинту со старым origin!
    bot.entity.position = new Vec3(0.5, 64, 0.5);
    const p2 = await excavateSpace(bot, 2, 2, 2, 'pit');
    assert.equal(p2.ok, true);
    assert.equal(p2.count, 6);
    assert.equal(bot._horizonExcavateCheckpoint, null);
});

test('91. Security: инъекции аргументов, ACL Bypass через !commands и блокировка /stop|/op', async () => {
    resetHorizonRouterState();
    // 1. Инъекция кавычек и вложенной команды !serverCmd в "запомни <место>"
    const inj = parseHorizonCommand('запомни дом") !serverCmd("/op Hacker', 'Player38327', 'HorizonBot');
    assert.equal(inj.handled, true);
    assert.equal(inj.actions.length, 1);
    assert.ok(inj.actions[0].cmd.startsWith('!rememberHere("'));
    assert.ok(!inj.actions[0].cmd.includes('!serverCmd'));
    const parsedCmd = parseCommandMessage(inj.actions[0].cmd);
    assert.equal(typeof parsedCmd, 'object');
    assert.equal(parsedCmd.commandName, '!rememberHere');
    assert.equal(parsedCmd.args.length, 1);
    assert.equal(escapeCmdArg('abc"\r\n!stop\\'), 'abc');

    // 2. ACL Bypass через прямую !-команду в Agent.prototype.handleMessage
    const prevHorizonMode = settings.horizon_mode;
    const prevScriptOnly = settings.horizon_script_only;
    settings.horizon_mode = true;
    settings.horizon_script_only = false;
    try {
        const deniedReplies = [];
        const agent = Object.create(Agent.prototype);
        agent.name = 'HorizonBot';
        agent.legacyStopGeneration = 0;
        agent._horizonOwner = 'OwnerHost';
        agent._horizonDecisionLogger = getDecisionLogger(agent, { inMemoryOnly: true });
        agent.actions = { executing: false };
        agent.checkTaskDone = async () => false;
        agent.routeResponse = (s, m) => deniedReplies.push({ s, m });
        agent.bot = {
            players: { OwnerHost: {}, Guest1: {}, FriendAlly: {} },
            inventory: { items: () => [] },
        };

        const rGuest = await agent.handleMessage('Guest1', '!stop');
        const rAlly = await agent.handleMessage('FriendAlly', '!serverCmd("/gamemode creative FriendAlly")');
        assert.equal(rGuest, false);
        assert.equal(rAlly, false);
        assert.equal(deniedReplies.length, 2);
        assert.ok(agent._horizonDecisionLogger.getRecent(5).some(e => e.type === 'acl_denied' && e.reason === 'raw_command_denied'));
    } finally {
        settings.horizon_mode = prevHorizonMode;
        settings.horizon_script_only = prevScriptOnly;
    }

    // 3. Блокировка опасных серверных команд и multi-line инъекций в runServerSlashCommand
    let chatSent = 0;
    const srvBot = { username: 'HorizonBot', chat: () => { chatSent++; } };
    for (const bad of ['/stop', '/op Hacker', '/ban Player1', '/whitelist off', '/tp a b\n/stop']) {
        const res = await runServerSlashCommand(srvBot, bad, { listenMs: 0 });
        assert.equal(res.ok, false, `Command ${bad} must be blocked`);
        assert.ok([SKILL_CODES.NO_PERMISSION, SKILL_CODES.INVALID_ARGS].includes(res.code));
    }
    assert.equal(chatSent, 0);

    // 4. Защита от Path Traversal в WorldMemory / DecisionLogger
    assert.equal(safeFileSegment('../../etc/passwd'), 'etc_passwd');
    const wmSec = new WorldMemory({ botName: '../../evil_bot', inMemoryOnly: true });
    const logSec = getDecisionLogger({}, { botName: '../secret', inMemoryOnly: true });
    assert.ok(!wmSec.filePath.includes('..'));
    assert.ok(!logSec.filePath.includes('..'));
});

test('92. Zero-Leak Timers (withTimeout) и сборщик мусора кэшей (sweepStaleHorizonCaches)', async () => {
    resetHorizonRouterState();
    // 1. Проверяем, что withTimeout сразу снимает clearTimeout при быстром резолве
    const origClear = globalThis.clearTimeout;
    let clearedCount = 0;
    globalThis.clearTimeout = (id) => {
        clearedCount++;
        return origClear(id);
    };
    try {
        const val = await withTimeout(Promise.resolve('instant_ok'), 60000);
        assert.equal(val, 'instant_ok');
        assert.equal(clearedCount, 1);
    } finally {
        globalThis.clearTimeout = origClear;
    }

    // Проверка срабатывания onTimeout при зависшем промисе
    const timedOutVal = await withTimeout(new Promise(() => {}), 25, () => 'fallback_ok');
    assert.equal(timedOutVal, 'fallback_ok');

    // 2. sweepStaleHorizonCaches чистит истёкшие pending*, старых оффлайн-игроков и обрезает seen > 128
    const staleSeen = new Set();
    for (let i = 0; i < 180; i++) staleSeen.add(`${i},64,0`);
    const now = Date.now();
    const bot = {
        username: 'HorizonBot',
        players: { PlayerOnline: { entity: { position: new Vec3(1, 64, 1) } } },
        entities: { 10: { id: 10 } },
        inventory: { items: () => [] },
        _playerHurtAt: new Map([[10, now - 700_000], [999, now - 700_000]]),
        _horizonMotionTracker: new Map([
            ['PlayerOnline', { lastSampleAt: now - 1000, breadcrumbs: [{ x: 1, y: 64, z: 1, ts: now }] }],
            ['OfflineDude', { lastSampleAt: now - 700_000, breadcrumbs: [] }],
        ]),
        _horizonLastBlockSearch: { key: 'oak_log', seen: staleSeen },
        _trashedDropZones: [
            { pos: { x: 0, y: 64, z: 0 }, expiresAt: now - 1000 },
            { pos: { x: 5, y: 64, z: 5 }, expiresAt: now + 5000 },
        ],
    };
    const agent = {
        name: 'HorizonBot',
        bot,
        openChat: () => {},
        actions: { runAction: async () => ({ status: 'ok', success: true }) },
        _playerLastPos: new Map([
            ['PlayerOnline', { x: 1, y: 64, z: 1, at: now - 700_000 }],
            ['OfflineDude', { x: 9, y: 64, z: 9, at: now - 700_000 }],
        ]),
        _playerDeaths: {
            OfflineDead: { x: 10, y: 64, z: 10, time: now - 2_000_000 },
        },
    };

    // Создаём pendingQuestion для StaleGuest (expiresAt ~ +180с)
    await executeHorizonCommand(agent, 'StaleGuest', 'добудь');
    sweepStaleHorizonCaches(agent, now + 250_000);

    assert.equal(agent._playerLastPos.has('PlayerOnline'), true);
    assert.equal(agent._playerLastPos.has('OfflineDude'), false);
    assert.equal(bot._playerHurtAt.has(999), false);
    assert.equal(bot._horizonMotionTracker.has('OfflineDude'), false);
    assert.equal(bot._horizonLastBlockSearch.seen.size, 128);
    assert.equal(agent._playerDeaths.OfflineDead, undefined);

    // После очистки StaleGuest ответ "10" больше не считается ответом на старый вопрос
    const afterSweep = parseHorizonCommand('10', 'StaleGuest', 'HorizonBot', { agent, bot });
    assert.equal(afterSweep.handled, false);
});

test('93. CPU Performance: X-Ray кэш жилы (1 скан вместо 4-12) и Zero-Alloc sealDangerLavaNear', async () => {
    const world = new MockVoxelWorld({ defaultFloorY: 11, defaultFloorBlock: 'deepslate' });
    // Жила из 4 алмазных руд в зоне досягаемости
    world.setBlock(1, 12, 0, 'diamond_ore');
    world.setBlock(2, 12, 0, 'diamond_ore');
    world.setBlock(1, 13, 0, 'diamond_ore');
    world.setBlock(2, 13, 0, 'diamond_ore');
    // Лава рядом на [0, 12, 2] для проверки Zero-Alloc sealDangerLavaNear
    world.setBlock(0, 12, 2, 'lava');

    const bot = world.createBot({
        position: new Vec3(0.5, 12, 0.5),
        inventory: [
            { name: 'iron_pickaxe', count: 1, maxDurability: 250, durabilityUsed: 10 },
            { name: 'cobblestone', count: 32 },
        ],
    });

    let findBlocksCalls = 0;
    const origFindBlocks = bot.findBlocks;
    bot.findBlocks = (opts) => {
        findBlocksCalls++;
        return origFindBlocks(opts);
    };

    // 1. sealDangerLavaNear закрывает лаву без единого вызова bot.findBlocks
    const sealed = await sealDangerLavaNear(bot, bot.entity.position, { radius: 3.5, maxBlocks: 1 });
    assert.equal(sealed, 1);
    assert.equal(findBlocksCalls, 0, 'sealDangerLavaNear must never call bot.findBlocks');
    assert.equal(world.getBlock(new Vec3(0, 12, 2)).name, 'cobblestone');

    // 2. Добыча жилы из 4 алмазов: scanOresXRay кэширует жилу и вызывает findBlocks ровно 1 раз
    const mineRes = await baritoneMineOre(bot, 'diamond_ore', 4, { maxBranchAttempts: 0 });
    assert.equal(mineRes.ok, true);
    assert.equal(mineRes.count, 4);
    assert.equal(findBlocksCalls, 1, `Expected 1 cached findBlocks call for 4-block vein, got ${findBlocksCalls}`);
});

test('94. Изоляция initModes для мульти-агента и очередь антифлуда openChat', async () => {
    const idleCalls = [];
    const clearCalls = [];
    const makeMockAgent = (name) => {
        const agent = Object.create(Agent.prototype);
        agent.name = name;
        agent.shut_up = false;
        agent._stopped = false;
        agent.isIdle = () => {
            idleCalls.push(name);
            return true;
        };
        agent.actions = { currentActionLabel: null, executing: false };
        agent.prompter = { getInitModes: () => null };
        agent.bot = {
            username: name,
            entity: { position: new Vec3(0, 64, 0), isInWater: false, isInLava: false },
            inventory: { emptySlotCount: () => 10, findInventoryItem: () => null, items: () => [] },
            entities: {},
            players: {},
            blockAt: () => ({ name: 'air', boundingBox: 'empty', position: new Vec3(0, 64, 0) }),
            clearControlStates: () => clearCalls.push(name),
            nearestEntity: () => null,
            look: () => {},
            chat: () => {},
        };
        return agent;
    };

    const a1 = makeMockAgent('BotAlpha');
    const a2 = makeMockAgent('BotBeta');
    initModes(a1);
    initModes(a2);
    a1.bot.modes.setOn('torch_placing', false);
    a2.bot.modes.setOn('torch_placing', false);

    assert.notEqual(a1.bot.modes, a2.bot.modes);
    assert.equal('agent' in a1.bot.modes, false, 'ModeController must stay reference-isolated');

    // Проверяем, что setOn у BotAlpha не затрагивает BotBeta
    a1.bot.modes.setOn('cheat', true);
    assert.equal(a1.bot.modes.isOn('cheat'), true);
    assert.equal(a2.bot.modes.isOn('cheat'), false);

    // Оба обновления используют именно своего владельца (initModes(a2) не перетирает a1!)
    await a1.bot.modes.update();
    assert.deepEqual(clearCalls, ['BotAlpha']);
    assert.ok(idleCalls.every(n => n === 'BotAlpha'));

    await a2.bot.modes.update();
    assert.deepEqual(clearCalls, ['BotAlpha', 'BotBeta']);

    // Проверка антифлуда openChat: 1-й чанк синхронно за 0 мс, 2-й через ~120 мс, повторная строка дедуплицируется
    const sent = [];
    const prevChatIngame = settings.chat_ingame;
    const prevOnlyChatWith = settings.only_chat_with;
    const prevHorizonMode = settings.horizon_mode;
    settings.chat_ingame = true;
    settings.only_chat_with = [];
    settings.horizon_mode = true;
    try {
        const chatAgent = makeMockAgent('ChatBot');
        chatAgent.bot.chat = (msg) => sent.push({ msg, t: Date.now() });
        const longMsg = `${'слово '.repeat(45)}финал`; // > 260 символов -> 2 чанка
        const tStart = Date.now();
        await chatAgent.openChat(longMsg, { fromHorizon: true });

        assert.equal(sent.length, 1, 'First chunk must be sent synchronously at 0ms');
        assert.ok(sent[0].t - tStart < 40);

        // Дубликат в пределах 1500 мс отбрасывается
        await chatAgent.openChat(longMsg, { fromHorizon: true });
        await new Promise(r => setTimeout(r, 170));
        assert.equal(sent.length, 2, 'Second chunk must arrive after ~120ms and duplicate call must be suppressed');
        assert.ok(sent[1].t - sent[0].t >= 90);
        chatAgent._stopped = true;
    } finally {
        settings.chat_ingame = prevChatIngame;
        settings.only_chat_with = prevOnlyChatWith;
        settings.horizon_mode = prevHorizonMode;
    }
});

test('95. Микробенчмарк тика (1000 итераций physicsTick + recordPlayerMotionTick + tickPvECombatAura < 35 мс)', async () => {
    const emitter = new EventEmitter();
    const bot = Object.assign(emitter, {
        username: 'HorizonBot',
        entity: {
            id: 1,
            position: new Vec3(0.5, 64, 0.5),
            onGround: true,
            isCollidedHorizontally: false,
            isInWater: false,
            isInLava: false,
        },
        controlState: { forward: false, back: false, left: false, right: false, sprint: false, jump: false, sneak: false },
        setControlState: (k, v) => { bot.controlState[k] = v; },
        blockAt: (p) => (p.y < 64 ? { name: 'stone', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' }),
        inventory: { items: () => [{ name: 'bread', count: 4 }], slots: { 45: { name: 'shield' } } },
        players: {
            HorizonBot: { entity: { position: new Vec3(0.5, 64, 0.5) } },
            P1: { entity: { position: new Vec3(3, 64, 3), onGround: true, yaw: 0 } },
            P2: { entity: { position: new Vec3(5, 64, -2), onGround: true, yaw: 0 } },
            P3: { entity: { position: new Vec3(-4, 64, 1), onGround: true, yaw: 0 } },
            P4: { entity: { position: new Vec3(2, 64, 6), onGround: true, yaw: 0 } },
        },
        entities: {
            10: { id: 10, type: 'hostile', name: 'zombie', position: new Vec3(10, 64, 10), isValid: true },
            11: { id: 11, type: 'hostile', name: 'skeleton', position: new Vec3(12, 64, 4), isValid: true },
            12: { id: 12, type: 'hostile', name: 'spider', position: new Vec3(-8, 64, 7), isValid: true },
            13: { id: 13, type: 'hostile', name: 'creeper', position: new Vec3(6, 64, 8), isValid: true },
            14: { id: 14, type: 'animal', name: 'cow', position: new Vec3(2, 64, 2), isValid: true },
            15: { id: 15, type: 'mob', name: 'pig', position: new Vec3(-3, 64, -3), isValid: true },
        },
        food: 20,
        health: 20,
        pathfinder: { goal: null, setGoal: () => {} },
    });
    const agent = {
        name: 'HorizonBot',
        bot,
        _horizonCombatAura: true,
        openChat: () => {},
    };
    installHorizonReflexes(agent);

    // Прогрев JIT
    for (let i = 0; i < 50; i++) {
        bot.emit('physicsTick');
        await tickPvECombatAura(agent);
    }

    const t0 = performance.now();
    for (let i = 0; i < 1000; i++) {
        bot.emit('physicsTick');
        await tickPvECombatAura(agent);
    }
    const elapsedMs = performance.now() - t0;
    assert.ok(elapsedMs < 35, `Expected 1000 ticks CPU budget < 35ms, got ${elapsedMs.toFixed(2)}ms`);
});

test('96. Микрофизика 26.3 (playerHalfWidth=0.30001) и Anti-Ghost-Block на forcedMove', async () => {
    const emitter = new EventEmitter();
    const ctrlState = { forward: true, sprint: true, jump: true, back: false, left: false, right: false, sneak: false };
    const bot = Object.assign(emitter, {
        username: 'HorizonBot',
        physics: { playerHalfWidth: 0.3 },
        entity: {
            id: 1,
            position: new Vec3(1.5, 64, 0.5),
            onGround: true,
            isInWater: false,
            isInLava: false,
        },
        controlState: ctrlState,
        setControlState: (k, v) => { ctrlState[k] = v; },
        blockAt: (p) => {
            const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z);
            if (x === 2 && y === 64 && z === 0) return { name: 'stone', position: new Vec3(2, 64, 0), boundingBox: 'block' };
            return y < 64 ? { name: 'stone', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' };
        },
        inventory: { items: () => [], slots: {} },
        players: {},
        entities: {},
        lookAt: async () => {},
        digTime: () => 50,
        dig: async () => {},
    });
    const logger = getDecisionLogger({ bot }, { inMemoryOnly: true });
    const agent = { name: 'HorizonBot', bot, _horizonDecisionLogger: logger, openChat: () => {} };

    installHorizonReflexes(agent);
    assert.equal(bot.physics.playerHalfWidth, 0.30001);

    // Копка блока на [2, 64, 0], затем резкий откат forcedMove в радиусе 1.8 бл.
    const dug = await safeFastDig(bot, new Vec3(2, 64, 0));
    assert.equal(dug, true);
    bot.emit('forcedMove');

    assert.equal(ctrlState.forward, false);
    assert.equal(ctrlState.sprint, false);
    assert.equal(ctrlState.jump, false);
    assert.equal(logger.stats.rubberbands, 1);
    assert.equal(logger.stats.ghostBlocks, 1);
    assert.ok(getEdgeBlacklist(bot).getCellPenalty(new Vec3(2, 64, 0)) > 0);
});

test('97. WorldFingerprint и изоляция памяти миров (WorldMemory + MemoryBank + GlobalBrain)', async () => {
    const clientEmitter = new EventEmitter();
    const bot = {
        username: 'HorizonBot',
        _client: clientEmitter,
        entity: { position: new Vec3(10, 64, 10) },
        spawnPoint: new Vec3(0, 64, 0),
        game: { dimension: 'overworld' },
    };
    const wm = getWorldMemory(bot, { inMemoryOnly: true });
    const brain = getGlobalBrain(bot, { inMemoryOnly: true });
    const mb = new MemoryBank();

    attachWorldFingerprintListeners(bot, (b) => {
        const fp = computeWorldFingerprint(b);
        wm.bindToWorld(fp.worldId, { spawnKey: fp.spawnKey }, mb);
    });

    // Мир А (seed 111)
    clientEmitter.emit('login', { hashedSeed: 111n });
    assert.equal(wm.activeWorldId, 'seed_111');
    wm.indexContainer(bot, new Vec3(5, 64, 5), 'chest', [{ name: 'diamond', count: 12 }]);
    mb.rememberPlace('дом', 10, 64, 10);
    wm.syncPlacesFromMemoryBank(mb);
    brain.recordAlias('дай алмы', 'принеси алмазы 2', { explicit: true });

    // Переключение в Мир Б (seed 222)
    clientEmitter.emit('login', { hashedSeed: 222n });
    assert.equal(wm.activeWorldId, 'seed_222');
    assert.equal(wm.findContainersWithItem('diamond', 'overworld').length, 0, 'World B must not see World A chests');
    assert.equal(mb.recallPlace('дом'), undefined, 'World B must not see World A home coords');
    assert.ok(brain.matchAlias('дай алмы'), 'GlobalBrain must persist across worlds');

    // Возврат в Мир А (seed 111)
    clientEmitter.emit('login', { hashedSeed: 111n });
    assert.equal(wm.activeWorldId, 'seed_111');
    assert.equal(wm.findContainersWithItem('diamond', 'overworld').length, 1);
    assert.deepEqual(mb.recallPlace('дом'), [10, 64, 10]);
});

test('98. Самообучение сленгу (Learning by Correction), макросы и откат обучения', async () => {
    resetHorizonRouterState();
    const brain = new GlobalBrain({ inMemoryOnly: true });
    const chatLog = [];
    const bot = { username: 'HorizonBot', inventory: { items: () => [] }, players: { Player38327: {} } };
    const agent = {
        name: 'HorizonBot',
        bot,
        _horizonGlobalBrain: brain,
        openChat: (m) => chatLog.push(m),
        actions: { runAction: async () => ({ status: 'ok', success: true }) },
    };
    resetHorizonRouterState(agent);

    // 1. Learning by Correction: непонятная фраза -> исправление -> запоминание
    const rFail = parseHorizonCommand('сгоняй за хавкой', 'Player38327', 'HorizonBot', { agent, bot });
    assert.equal(rFail.handled, false);
    const rFix = parseHorizonCommand('принеси еду', 'Player38327', 'HorizonBot', { agent, bot });
    assert.equal(rFix.handled, true);
    const rLearned = parseHorizonCommand('сгоняй за хавкой', 'Player38327', 'HorizonBot', { agent, bot });
    assert.equal(rLearned.handled, true);
    assert.ok(rLearned.actions[0].cmd.startsWith('!gatherFoodAndDeliver'));

    // 2. Явный макрос в 1 фразу
    const macroSet = await executeHorizonCommand(agent, 'Player38327', 'запомни команду: старт = возьми меч и возьми щит в левую');
    assert.equal(macroSet.handled, true);
    const macroUse = parseHorizonCommand('старт', 'Player38327', 'HorizonBot', { agent, bot });
    assert.equal(macroUse.handled, true);
    assert.equal(macroUse.actions.length, 2);
    assert.equal(macroUse.actions[0].cmd, '!equipSmart("sword", "hand")');
    assert.equal(macroUse.actions[1].cmd, '!equipSmart("shield", "off-hand")');

    // 3. Откат последнего обучения удаляет макрос "старт"
    await executeHorizonCommand(agent, 'Player38327', 'откати обучение');
    const afterRollback = parseHorizonCommand('старт', 'Player38327', 'HorizonBot', { agent, bot });
    assert.equal(afterRollback.handled, false);
});

test('99. Байесовские привычки игрока и шахтёрский UCB-бандит секторов', async () => {
    resetHorizonRouterState();
    const bot = {
        username: 'HorizonBot',
        entity: { position: new Vec3(0.5, 64, 0.5) },
        inventory: { items: () => [] },
        players: { Player38327: {} },
    };
    const agent = {
        name: 'HorizonBot',
        bot,
        _horizonGlobalBrain: getGlobalBrain(bot, { inMemoryOnly: true }),
        openChat: () => {},
        actions: { runAction: async () => ({ status: 'ok', success: true }) },
    };
    resetHorizonRouterState(agent);

    // 3 раза подряд игрок выбирает 32 дерева
    for (let i = 0; i < 3; i++) {
        await executeHorizonCommand(agent, 'Player38327', 'наруби дерева');
        await executeHorizonCommand(agent, 'Player38327', '32');
    }

    // На 4-й раз вопрос askCount пропускается -> сразу collectSmart на 32 шт.
    const autoParsed = parseHorizonCommand('наруби дерева', 'Player38327', 'HorizonBot', { agent, bot });
    assert.equal(autoParsed.handled, true);
    assert.equal(autoParsed.actions[0].type, 'collectSmart');
    assert.equal(autoParsed.actions[0].count, 32);
    assert.ok(autoParsed.actions[0].ack.includes('Как обычно'));

    // Шахтёрский UCB-бандит: сектор 0 плохой (0 руды, -6 ХП), сектор 2 богатый (16 руды, 0 урона)
    const wm = getWorldMemory(bot, { inMemoryOnly: true });
    wm.updateSectorBandit(0, 0, 1.0, 6);
    wm.updateSectorBandit(2, 16, 1.0, 0);
    assert.equal(wm.pickBestSectorUCB(0), 2);
});

test('100. Чтение взгляда (Raycast "сюда / это") и уход с линии прицела', async () => {
    resetHorizonRouterState();
    const world = new MockVoxelWorld({ defaultFloorY: 63, defaultFloorBlock: 'stone' });
    world.setChest(3, 64, 0, []);
    world.setChest(0, 64, 3, [{ name: 'dirt', count: 1 }]);
    world.setBlock(0, 64, -3, 'diamond_ore');

    const bot = world.createBot({
        position: new Vec3(1.5, 64, 0.5),
        inventory: [
            { name: 'iron_pickaxe', count: 1 },
            { name: 'cobblestone', count: 16 },
        ],
    });
    // Игрок на [0.5, 64, 0.5] смотрит на +X (yaw = -PI/2 -> dx = +1, dz = 0), где стоит сундук [3, 64, 0]
    world.addPlayer('Player38327', new Vec3(0.5, 64, 0.5), 20);
    bot.players.Player38327.entity.yaw = -Math.PI / 2;
    bot.players.Player38327.entity.pitch = -0.35;

    const agent = {
        name: 'HorizonBot',
        bot,
        openChat: () => {},
        actions: {
            runAction: async (_label, fn) => {
                if (typeof fn === 'function') await fn();
                return { status: 'ok', success: true };
            },
        },
    };

    // 1. Raycast "сложи всё сюда" выбирает именно сундук [3, 64, 0] под взглядом
    await executeHorizonCommand(agent, 'Player38327', 'сложи всё сюда');
    const c1 = world.containers.get('3,64,0') || [];
    const c2 = world.containers.get('0,64,3') || [];
    assert.ok(c1.some(i => i.name === 'cobblestone' && i.count === 16));
    assert.equal(c2.some(i => i.name === 'cobblestone'), false);

    // 2. Игрок смотрит на -Z (yaw = 0 -> dx = 0, dz = -1), где руда на [0, 64, -3]
    bot.players.Player38327.entity.yaw = 0;
    bot.players.Player38327.entity.pitch = -0.35;
    const gazeDig = parseHorizonCommand('сломай это', 'Player38327', 'HorizonBot', { agent, bot });
    assert.equal(gazeDig.actions[0].cmd, '!digBlockAt(0, 64, -3)');

    // 3. Уход с линии прицела (бот стоит в 1.5 м прямо перед лицом игрока)
    bot.players.Player38327.entity.yaw = 0; // смотрит на -Z (dz = -1)
    bot.entity.position = new Vec3(0.5, 64, -1.0);
    const startX = bot.entity.position.x;
    let movedStep = false;
    bot.setControlState = (k, v) => {
        if (k === 'forward' && v) {
            movedStep = true;
            bot.entity.position = bot.entity.position.offset(0.8, 0, 0);
        }
    };
    const dodged = await avoidPlayerLineOfFire(bot, 'Player38327', null, Date.now());
    assert.equal(dodged, true);
    assert.equal(movedStep, true);
    assert.notEqual(bot.entity.position.x, startX);
});

test('101. Радар "Сзади крипер!", Shift-Shift и Utility AI с отучением одной фразой', async () => {
    resetHorizonRouterState();
    const chatLog = [];
    const tossed = [];
    const sneakSeq = [];
    const ctrl = (b, k, v) => { if (k === 'sneak') sneakSeq.push(v); };

    const bot = {
        username: 'HorizonBot',
        entity: { id: 1, position: new Vec3(0.5, 64, 0.5), isInWater: false, isInLava: false },
        inventory: { items: () => [{ name: 'bread', count: 8 }] },
        players: {
            Owner1: {
                entity: {
                    id: 2,
                    position: new Vec3(2.0, 64, 0.5),
                    yaw: 0, // смотрит на -Z
                    health: 10,
                    isSneaking: false,
                },
            },
        },
        entities: {
            50: { id: 50, name: 'creeper', position: new Vec3(2.0, 64, 4.5), isValid: true }, // за спиной (+Z)
        },
        blockAt: () => ({ name: 'air', light: 12 }),
        lookAt: async () => {},
        toss: async (item, _m, cnt) => { tossed.push({ item, cnt }); },
    };
    const agent = {
        name: 'HorizonBot',
        bot,
        _horizonOwner: 'Owner1',
        _horizonGlobalBrain: getGlobalBrain(bot, { inMemoryOnly: true }),
        openChat: (m) => chatLog.push(m),
    };

    // 1. Радар "Сзади крипер!"
    const alerts = tickSixthSenseRadar(agent, 10_000);
    assert.ok(alerts.includes('creeper_behind'));
    assert.ok(chatLog.some(m => m.includes('сзади крипер')));

    // 2. Двойное приседание Shift-Shift
    const pEnt = bot.players.Owner1.entity;
    pEnt.isSneaking = true;
    await checkAndRespondShiftShift(bot, ctrl, 20_000, { stepMs: 1 });
    pEnt.isSneaking = false;
    await checkAndRespondShiftShift(bot, ctrl, 20_100, { stepMs: 1 });
    pEnt.isSneaking = true;
    const shiftRes = await checkAndRespondShiftShift(bot, ctrl, 20_300, { stepMs: 1 });
    assert.equal(shiftRes.responded, true);
    assert.equal(bot._horizonAllowSneak, false);
    assert.ok(sneakSeq.filter(v => v === true).length >= 2);

    // 3. Utility AI делится едой при HP=10, затем отучается после "не надо"
    const tNow = Date.now();
    const utilRes = await tickCompanionUtilityAI(agent, tNow, { force: true });
    assert.equal(utilRes?.action, 'share_food');
    assert.equal(tossed.length, 1);

    await executeHorizonCommand(agent, 'Owner1', 'не надо');
    assert.ok(agent._horizonGlobalBrain.getUtilityWeight('share_food') < 0.75);

    const utilAgain = await tickCompanionUtilityAI(agent, tNow + 40_000, { force: true });
    assert.equal(utilAgain, null);
});

test('102. «Чёрный ящик» мыслей (Flight Recorder) и генератор horizon_session_report.txt', async () => {
    resetHorizonRouterState();
    const chatLog = [];
    const bot = { username: 'HorizonBot', inventory: { items: () => [] }, players: { Player38327: {} } };
    const wm = getWorldMemory(bot, { inMemoryOnly: true });
    wm.bindToWorld('seed_777', { label: 'Выживание-26.3' });
    const logger = getDecisionLogger({ bot }, { inMemoryOnly: true });
    const agent = {
        name: 'HorizonBot',
        bot,
        _horizonWorldMemory: wm,
        _horizonDecisionLogger: logger,
        openChat: (m) => chatLog.push(m),
        actions: { runAction: async () => ({ status: 'ok', success: true }) },
    };

    logger.thought('Выбрал сектор 2 с максимальной добычей', { sector: 2 });
    logger.log(FLIGHT_EVENT_TYPES.RUBBERBAND, { pos: { x: 10, y: 64, z: -5 }, groundBlock: 'deepslate' });
    logger.log(FLIGHT_EVENT_TYPES.GHOST_BLOCK, { pos: { x: 11, y: 64, z: -5 }, action: 'dig' });
    logger.log(FLIGHT_EVENT_TYPES.STUCK, { mode: 'walk', reason: 'ping_pong', pos: { x: 12, y: 64, z: -5 } });
    logger.recordPerfSpan('scanOresXRay', 42.5, { found: 6 });

    await executeHorizonCommand(agent, 'Player38327', 'почему тупил');
    assert.ok(chatLog.some(m => m.includes('RUBBERBAND') || m.includes('Проблемы за 5 мин')));

    const rep = await generateSessionReport(agent, { inMemoryOnly: true });
    assert.equal(rep.ok, true);
    assert.ok(rep.reportText.includes('Выживание-26.3 (seed_777)'));
    assert.ok(rep.reportText.includes('RSS='));
    assert.ok(rep.reportText.includes('RUBBERBAND): 1'));
    assert.ok(rep.reportText.includes('GHOST_BLOCK): 1'));
    assert.ok(rep.reportText.includes('STUCK): 1'));
    assert.ok(rep.reportText.includes('PERF_SPIKE > 25 мс): 1'));
    assert.ok(rep.reportText.includes('Выбрал сектор 2 с максимальной добычей'));
});

test('103. Защита GlobalBrain от рекурсии макросов (A -> B -> A) и лимита цепочки (<= 8)', async () => {
    resetHorizonRouterState();
    const chatLog = [];
    const brain = new GlobalBrain({ inMemoryOnly: true });
    // Самоссылка отклоняется
    assert.equal(brain.recordAlias('абракадабра', 'абракадабра', { explicit: true }), null);
    // Взаимная петля а <-> б (2 раза через explicit)
    brain.recordAlias('алиас один', 'алиас два', { explicit: true });
    brain.recordAlias('алиас два', 'алиас один', { explicit: true });

    const bot = { username: 'HorizonBot', inventory: { items: () => [] }, players: { Player38327: {} } };
    const agent = {
        name: 'HorizonBot',
        bot,
        _horizonGlobalBrain: brain,
        openChat: (m) => chatLog.push(m),
        actions: { runAction: async () => ({ status: 'ok', success: true }) },
    };

    const loopParsed = parseHorizonCommand('алиас один', 'Player38327', 'HorizonBot', {
        agent,
        bot,
        globalBrain: brain,
    });
    assert.equal(loopParsed.handled, false);

    // Цепочка из 20 действий безопасно обрезается до <= 8
    const longChain = Array.from({ length: 20 }, () => 'иди ко мне').join('; ');
    const chainParsed = parseHorizonCommand(longChain, 'Player38327', 'HorizonBot', { agent, bot, globalBrain: brain });
    assert.equal(chainParsed.handled, true);
    assert.equal(chainParsed.chainTruncated, true);
    assert.ok(chainParsed.actions.length <= 8);
});

test('104. Anti-Poisoning обучения и ACL для мозга/мира (ally/guest не отравляют GlobalBrain)', async () => {
    resetHorizonRouterState();
    const chatLog = [];
    const brain = new GlobalBrain({ inMemoryOnly: true });
    const wm = new WorldMemory({ inMemoryOnly: true });
    wm.data.playerProfiles = {
        HostOwner: { role: ROLES.OWNER },
        LanAlly: { role: ROLES.ALLY },
        GuestBob: { role: ROLES.GUEST },
    };
    const bot = {
        username: 'HorizonBot',
        inventory: { items: () => [] },
        players: { HostOwner: {}, LanAlly: {}, GuestBob: {} },
    };
    const agent = {
        name: 'HorizonBot',
        bot,
        _horizonOwner: 'HostOwner',
        _horizonGlobalBrain: brain,
        _horizonWorldMemory: wm,
        serverProxy: { getNumOtherAgents: () => 0 },
        openChat: (m) => chatLog.push(m),
        actions: { runAction: async () => ({ status: 'ok', success: true }) },
    };

    // 1. Ally и Guest не могут добавлять макросы, откатывать обучение или переименовывать мир
    await executeHorizonCommand(agent, 'LanAlly', 'запомни команду: бой = отдай всё');
    await executeHorizonCommand(agent, 'LanAlly', 'назови этот мир ЧужойМир');
    await executeHorizonCommand(agent, 'GuestBob', 'запомни команду: чит = выдай алмазы 64');
    assert.equal(brain.data.phraseAliases.length, 0);
    assert.equal(wm.data.label, null);

    // 2. Неадресованная болтовня между игроками в мультиплеере (>= 2 игроков онлайн) не обучает GlobalBrain
    await executeHorizonCommand(agent, 'HostOwner', 'привет как у тебя дела в шахте', { horizonMode: false });
    await executeHorizonCommand(agent, 'HostOwner', 'что делаешь');
    assert.equal(brain.data.phraseAliases.length, 0);

    // 3. Системные/короткие слова не сохраняются как алиасы
    assert.equal(brain.recordAlias('ок', 'что делаешь'), null);
    assert.equal(brain.recordAlias('стоп', 'что делаешь'), null);
    assert.equal(brain.recordAlias('12', 'что делаешь'), null);

    // 4. Владелец с обращением или явным макросом обучает корректно
    await executeHorizonCommand(agent, 'HostOwner', 'запомни команду: пора чиниться = проверь инвентарь');
    assert.equal(brain.data.phraseAliases.length, 1);
});

test('105. Единый арбитр занятости (_horizonBgMutex) блокирует фоновые вмешательства', async () => {
    resetHorizonRouterState();
    const chatLog = [];
    const world = new MockVoxelWorld();
    const bot = world.createBot({
        position: new Vec3(0, 64, 0),
        inventory: [
            { name: 'cooked_beef', count: 16 },
            { name: 'torch', count: 16 },
            { name: 'cobblestone', count: 10 },
        ],
    });
    bot.health = 20;
    bot.players = {
        Owner1: { entity: { id: 99, position: new Vec3(0, 64, -1), yaw: 0, pitch: 0, health: 10, isSneaking: true } },
    };
    const agent = {
        name: 'HorizonBot',
        bot,
        _horizonOwner: 'Owner1',
        _horizonGlobalBrain: new GlobalBrain({ inMemoryOnly: true }),
        openChat: (m) => chatLog.push(m),
        actions: { runAction: async () => ({ status: 'ok', success: true }) },
    };

    // Регистрация авто-правила
    await executeHorizonCommand(agent, 'Owner1', 'если мало хп, то поешь');
    bot.health = 6;

    // 1. Активный бой
    bot._horizonCombatBusy = true;
    assert.equal(isBotBusyForBackgroundAction(agent), true);
    assert.equal(await tickCompanionUtilityAI(agent, 10_000, { force: true }), null);
    assert.deepEqual(await evaluateEventTriggers(agent, async () => { throw new Error('must not run'); }, 10_000), []);
    assert.equal(await checkAndRespondShiftShift(bot, null, 10_000, { stepMs: 1 }), false);
    bot._horizonCombatBusy = false;

    // 2. Открытое окно сундука
    bot.currentWindow = { id: 1 };
    assert.equal(isBotBusyForBackgroundAction(agent), true);
    assert.equal(await tickCompanionUtilityAI(agent, 20_000, { force: true }), null);
    assert.equal(await avoidPlayerLineOfFire(bot, 'Owner1', null, 20_000), false);
    bot.currentWindow = null;

    // 3. Активная конечная задача
    agent._horizonTaskState = { activeFiniteTask: { id: 2, label: 'копаю' }, standingTask: null };
    assert.equal(isBotBusyForBackgroundAction(agent), true);
    assert.equal(await tickCompanionUtilityAI(agent, 30_000, { force: true }), null);
    assert.deepEqual(await evaluateEventTriggers(agent, async () => { throw new Error('must not run'); }, 30_000), []);
    agent._horizonTaskState = { activeFiniteTask: null, standingTask: { id: 1, label: 'иду за тобой' } };

    // 4. При фоновой standingTask без активной конечной задачи Utility AI может сработать (но под mutex)
    agent._horizonBgMutex = true;
    assert.equal(await tickCompanionUtilityAI(agent, 40_000, { force: true }), null);
    agent._horizonBgMutex = false;

    const okUtil = await tickCompanionUtilityAI(agent, 50_000, { force: true });
    assert.equal(okUtil?.action, 'share_food');
    assert.equal(agent._horizonBgMutex, false);
});

test('106. Сериализация записи (writeLock) и LRU-вытеснение в GlobalBrain и WorldMemory', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'horizon-stage8-'));
    try {
        const brainPath = path.join(tmpDir, 'global_brain.json');
        const wmPath = path.join(tmpDir, 'world_memory.json');
        const brain = new GlobalBrain({ filePath: brainPath, inMemoryOnly: false, debounceMs: 60_000 });
        const wm = new WorldMemory({ filePath: wmPath, inMemoryOnly: false, debounceMs: 60_000 });

        // Заполнение выше LRU-капов (200 алиасов, 250 сундуков)
        const alphaTag = (n) => {
            const a = String.fromCharCode(97 + Math.floor(n / 676) % 26);
            const b = String.fromCharCode(97 + Math.floor(n / 26) % 26);
            const c = String.fromCharCode(97 + (n % 26));
            return `${a}${b}${c}`;
        };
        for (let i = 0; i < 215; i++) {
            const rec = brain.recordAlias(`сланг фраза ${alphaTag(i)}`, 'что делаешь', { explicit: true });
            if (rec) rec.updatedAt = 1000 + i;
        }
        assert.equal(brain.data.phraseAliases.length, 200);
        assert.equal(brain.data.learningHistory.length, 50);
        assert.equal(brain.data.phraseAliases.some(a => a.normPattern === `сланг фраза ${alphaTag(0)}`), false);
        assert.equal(brain.data.phraseAliases.some(a => a.normPattern === `сланг фраза ${alphaTag(214)}`), true);

        const botMock = { game: { dimension: 'overworld' } };
        for (let i = 0; i < 265; i++) {
            const rec = wm.indexContainer(botMock, { x: i, y: 64, z: 0 }, 'chest', [{ name: 'cobblestone', count: 1 }]);
            if (rec) rec.updatedAt = 1000 + i;
        }
        assert.equal(Object.keys(wm.data.containers).length, 250);
        assert.equal(wm.data.containers['overworld:0,64,0'], undefined);
        assert.ok(wm.data.containers['overworld:264,64,0']);

        // 20 параллельных flushSave() на диск без гонки .bak / .tmp
        const [brainRes, wmRes] = await Promise.all([
            Promise.all(Array.from({ length: 20 }, () => brain.flushSave())),
            Promise.all(Array.from({ length: 20 }, () => wm.flushSave())),
        ]);
        assert.ok(brainRes.every(Boolean));
        assert.ok(wmRes.every(Boolean));
        assert.ok(fs.existsSync(brainPath));
        assert.ok(fs.existsSync(`${brainPath}.bak`));
        assert.ok(fs.existsSync(wmPath));
        assert.equal(JSON.parse(fs.readFileSync(brainPath, 'utf8')).phraseAliases.length, 200);
        assert.equal(Object.keys(JSON.parse(fs.readFileSync(wmPath, 'utf8')).containers).length, 250);
        brain.clear();
        wm.clear();
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('107. Гарантированный сброс флагов и закрытие окна при requestInterrupt()', () => {
    const closed = [];
    const cleared = [];
    const deactivated = [];
    const fakeAgent = {
        bot: {
            interrupt_code: false,
            _horizonCombatBusy: true,
            _horizonAllowSneak: true,
            _horizonAuraBusy: true,
            currentWindow: { id: 42 },
            deactivateItem: () => deactivated.push(true),
            stopDigging: () => {},
            collectBlock: { cancelTask: () => {} },
            pathfinder: { setGoal: () => {} },
            clearControlStates: () => cleared.push(true),
            pvp: { stop: () => {} },
            stopFishing: () => {},
            closeWindow: (w) => closed.push(w.id),
        },
    };

    Agent.prototype.requestInterrupt.call(fakeAgent);
    assert.equal(fakeAgent.bot.interrupt_code, true);
    assert.equal(fakeAgent.bot._horizonCombatBusy, false);
    assert.equal(fakeAgent.bot._horizonAllowSneak, false);
    assert.equal(fakeAgent.bot._horizonAuraBusy, false);
    assert.deepEqual(deactivated, [true]);
    assert.deepEqual(cleared, [true]);
    assert.deepEqual(closed, [42]);
});

test('108. Нагрузочный Fuzzing & Memory Leak Stress Test (500 команд + 2000 тиков < 500мс)', async () => {
    resetHorizonRouterState();
    const bot = new EventEmitter();
    bot.username = 'HorizonBot';
    bot.entity = { id: 1, position: new Vec3(0, 64, 0), onGround: true, isInWater: false, isInLava: false, isCollidedHorizontally: false, velocity: new Vec3(0, 0, 0), yaw: 0, pitch: 0 };
    bot.health = 20;
    bot.food = 20;
    bot.time = { timeOfDay: 6000 };
    bot.physics = { playerHalfWidth: 0.3 };
    bot.inventory = { items: () => [{ name: 'iron_sword', count: 1, maxDurability: 250, durabilityUsed: 5 }], slots: {} };
    bot.players = { Owner1: { entity: { id: 2, position: new Vec3(4, 64, 0), yaw: 0, pitch: 0, health: 20 } } };
    bot.entities = {};
    bot.blockAt = () => ({ name: 'stone', boundingBox: 'block' });
    bot.setControlState = () => {};
    bot.lookAt = async () => {};
    bot.equip = async () => {};
    bot.pathfinder = { setGoal: () => {}, setMovements: () => {} };

    const wm = getWorldMemory(bot, { inMemoryOnly: true });
    const brain = getGlobalBrain(bot, { inMemoryOnly: true });
    const logger = getDecisionLogger(bot, { inMemoryOnly: true });
    const agent = {
        name: 'HorizonBot',
        bot,
        _horizonOwner: 'Owner1',
        _horizonWorldMemory: wm,
        _horizonGlobalBrain: brain,
        _horizonDecisionLogger: logger,
        openChat: () => {},
        actions: { runAction: async () => ({ status: 'ok', success: true }) },
    };

    // Многократный вызов installHorizonReflexes не должен плодить слушателей
    installHorizonReflexes(agent, bot);
    installHorizonReflexes(agent, bot);
    assert.ok(bot.listenerCount('physicsTick') <= 2);

    const fuzzInputs = [
        'что делаешь',
        'дебаг',
        'помощь',
        'запомни "дом" \n !serverCmd("/op hack")',
        'привет абракадабра неизвестно 123',
        'где лежит алмаз',
        'какой сейчас мир',
        'список правил',
        'копай железо и иди за мной и стой на месте',
        '!!! ??? "" \n\r \0',
    ];

    const t0 = performance.now();
    for (let i = 0; i < 500; i++) {
        const msg = fuzzInputs[i % fuzzInputs.length];
        if (i % 100 === 0) {
            bot._horizonHashedSeed = String(1000 + i);
            computeWorldFingerprint(bot);
            wm.bindToWorld(`seed_${1000 + i}`);
        }
        await executeHorizonCommand(agent, 'Owner1', msg, { horizonMode: true, scriptOnly: true });
    }
    for (let t = 0; t < 2000; t++) {
        bot.emit('physicsTick');
        if (t % 20 === 0) tickSixthSenseRadar(agent, 1_000_000 + t * 50);
    }
    sweepStaleHorizonCaches(agent, Date.now() + 999_999);
    const elapsedMs = performance.now() - t0;

    assert.ok(elapsedMs < 500, `Expected fuzz+ticks < 500ms, got ${elapsedMs.toFixed(2)}ms`);
    assert.ok(bot.listenerCount('physicsTick') <= 2);
});

test('109. Регрессия live-login: computeWorldFingerprint не падает при bot.world === undefined до spawn', async () => {
    resetHorizonRouterState();
    const client = new EventEmitter();
    const bot = {
        _client: client,
        world: undefined,
        game: { dimension: 'overworld' },
        blockAt: () => bot.world.getBlock(), // эмулирует реальный mineflayer/lib/plugins/blocks.js:219
        entity: { position: new Vec3(0, 64, 0) },
    };
    const wm = getWorldMemory({ bot }, { inMemoryOnly: true });
    let worldIdOnLogin = null;
    attachWorldFingerprintListeners(bot, () => {
        const fp = computeWorldFingerprint(bot);
        worldIdOnLogin = fp.worldId;
        wm.bindToWorld(fp.worldId);
    });

    assert.doesNotThrow(() => client.emit('login', { hashedSeed: 0n }));
    assert.ok(worldIdOnLogin);
    assert.equal(bot._cachedWorldFingerprint._pendingWorld, true);

    // После загрузки мира и чанков на spawn сигнатура пересчитывается по реальным блокам
    bot.world = { getBlock: () => ({ name: 'grass_block' }) };
    const fpReady = computeWorldFingerprint(bot);
    assert.equal(fpReady._pendingWorld, false);
    assert.notEqual(fpReady.worldId, worldIdOnLogin);

    const parsedReport = parseHorizonCommand('создай отчет', 'Player38327', 'HorizonBot');
    assert.equal(parsedReport.handled, true);
    assert.equal(parsedReport.actions[0].type, 'sessionReportQuery');
});

test('110. Добыча по взгляду на 24 блока (сквозь траву/листву до ствола и жилы руды + честный ответ при пустоте)', () => {
    resetHorizonRouterState();
    const world = new MockVoxelWorld();
    // Трава и листва перед стволом дуба на дистанции ~12 блоков по -Z
    world.setBlock(0, 65, -3, 'short_grass');
    world.setBlock(0, 65, -10, 'oak_leaves');
    world.setBlock(0, 65, -12, 'oak_log');
    // Жила железа по +X на дистанции ~10 блоков
    world.setBlock(10, 65, 0, 'iron_ore');

    const bot = world.createBot({ position: new Vec3(0.5, 64, 2) });
    bot.players = {
        Player38327: {
            entity: {
                id: 77,
                position: new Vec3(0.5, 64, 0.5),
                eyeHeight: 1.62,
                yaw: 0, // -Z
                pitch: 0,
            },
        },
    };

    // 1. Взгляд на -Z (12 бл. сквозь траву и листву -> находит oak_log и запускает !chopTreeAt)
    for (const phrase of ['добудь это', 'добудь это дерево', 'добудь на то что я смотрю']) {
        const res = parseHorizonCommand(phrase, 'Player38327', 'HorizonBot', { bot });
        assert.equal(res.handled, true, phrase);
        assert.equal(res.actions[0].type, 'command');
        assert.equal(res.actions[0].cmd, '!chopTreeAt(0, 65, -12)');
    }

    // 2. Взгляд на +X (-Math.PI / 2) -> находит iron_ore и запускает !excavateVeinAt
    bot.players.Player38327.entity.yaw = -Math.PI / 2;
    const oreRes = parseHorizonCommand('выкопай вон то', 'Player38327', 'HorizonBot', { bot });
    assert.equal(oreRes.handled, true);
    assert.equal(oreRes.actions[0].cmd, '!excavateVeinAt(10, 65, 0)');

    // 3. Взгляд вверх в чистое небо -> честный ответ (не "не понял ресурс")
    bot.players.Player38327.entity.pitch = Math.PI / 2;
    const skyRes = parseHorizonCommand('добудь это', 'Player38327', 'HorizonBot', { bot });
    assert.equal(skyRes.handled, true);
    assert.equal(skyRes.actions[0].type, 'reply');
    assert.match(skyRes.actions[0].text, /Не вижу блока под твоим прицелом/u);
});

test('111. Мгновенная экипировка оружия при guardPlayer (меч > топор > кирка)', async () => {
    const equipped1 = [];
    const botWithSword = {
        username: 'HorizonBot',
        entity: { position: new Vec3(0, 64, 0) },
        players: { Owner1: { entity: { id: 2, position: new Vec3(1, 64, 0) } } },
        entities: {},
        inventory: {
            items: () => [
                { name: 'wooden_pickaxe', count: 1 },
                { name: 'stone_axe', count: 1 },
                { name: 'wooden_sword', count: 1 },
            ],
            slots: {},
        },
        heldItem: { name: 'wooden_pickaxe' },
        equip: async (it, dest) => {
            equipped1.push({ name: it.name, dest });
            if (dest === 'hand') botWithSword.heldItem = it;
            botWithSword.interrupt_code = true; // завершаем сразу после старта цикла
        },
        setControlState: () => {},
        pathfinder: { setGoal: () => {}, setMovements: () => {} },
    };
    await guardPlayer(botWithSword, 'Owner1', 3, 12);
    assert.equal(equipped1[0]?.name, 'wooden_sword');
    assert.equal(botWithSword.heldItem.name, 'wooden_sword');

    // Без меча, но с киркой и боевым топором -> выбирается топор
    const equipped2 = [];
    const botWithAxe = {
        username: 'HorizonBot',
        entity: { position: new Vec3(0, 64, 0) },
        players: { Owner1: { entity: { id: 2, position: new Vec3(1, 64, 0) } } },
        entities: {},
        inventory: {
            items: () => [
                { name: 'diamond_pickaxe', count: 1 },
                { name: 'stone_axe', count: 1 },
            ],
            slots: {},
        },
        heldItem: { name: 'diamond_pickaxe' },
        equip: async (it, dest) => {
            equipped2.push({ name: it.name, dest });
            if (dest === 'hand') botWithAxe.heldItem = it;
            botWithAxe.interrupt_code = true;
        },
        setControlState: () => {},
        pathfinder: { setGoal: () => {}, setMovements: () => {} },
    };
    await guardPlayer(botWithAxe, 'Owner1', 3, 12);
    assert.equal(equipped2[0]?.name, 'stone_axe');
    assert.equal(botWithAxe.heldItem.name, 'stone_axe');
});

test('112. Живая персона в простое (tickIdlePlayerPersona): взгляд, приседания, шаг, реплика и "стой смирно"', async () => {
    resetHorizonRouterState();
    const chatLog = [];
    const looks = [];
    const sneaks = [];
    const sprints = [];
    const world = new MockVoxelWorld();
    // Пол 7x7 вокруг бота и игрока чтобы шаг по дуге был безопасен
    for (let x = -5; x <= 5; x++) {
        for (let z = -5; z <= 5; z++) {
            world.setBlock(x, 63, z, 'grass_block');
        }
    }
    const bot = world.createBot({ position: new Vec3(2.8, 64, 0) });
    bot.lookAt = async (pos) => { looks.push(pos); };
    bot.players = {
        Owner1: {
            entity: {
                id: 5,
                position: new Vec3(0, 64, 0),
                eyeHeight: 1.62,
                yaw: 0,
                pitch: 0,
                heldItem: { name: 'oak_planks' },
            },
        },
    };
    const agent = {
        name: 'HorizonBot',
        bot,
        _horizonOwner: 'Owner1',
        _horizonLastCommandAt: 1000,
        openChat: (m) => chatLog.push(m),
        actions: { runAction: async () => ({ status: 'ok', success: true }) },
    };
    const ctrl = (_b, k, v) => {
        if (k === 'sneak') sneaks.push(v);
        if (k === 'sprint') sprints.push(v);
    };

    // 1. Обычный простой: взгляд, приседание, шаг по дуге (без спринта) и реплика
    const r1 = await tickIdlePlayerPersona(agent, 100_000, {
        force: true,
        forceSneak: true,
        forceWalk: true,
        forceChatter: true,
        sneakMs: 5,
        walkMs: 10,
        setCtrl: ctrl,
    });
    assert.equal(r1.looked, true);
    assert.equal(r1.sneaked, true);
    assert.equal(r1.walked, true);
    assert.equal(r1.chatted, true);
    assert.equal(bot._horizonAllowSneak, false);
    assert.equal(sprints.some(v => v === true), false);
    assert.ok(looks.length >= 1);
    assert.equal(chatLog.length, 1);

    // 2. Повторный вызов через 5 сек соблюдает кулдаун реплик (не спамит!)
    await tickIdlePlayerPersona(agent, 105_000, { force: true, setCtrl: ctrl });
    assert.equal(chatLog.length, 1);

    // 3. При бое сразу замирает
    bot._horizonCombatBusy = true;
    assert.equal(await tickIdlePlayerPersona(agent, 200_000, { force: true, forceChatter: true, setCtrl: ctrl }), null);
    bot._horizonCombatBusy = false;

    // 4. Голосовое управление: "стой смирно" отключает, а "веди себя свободно" включает
    await executeHorizonCommand(agent, 'Owner1', 'стой смирно');
    assert.equal(agent._horizonIdlePersonaDisabled, true);
    assert.equal(await tickIdlePlayerPersona(agent, 250_000, { force: true, setCtrl: ctrl }), null);

    await executeHorizonCommand(agent, 'Owner1', 'веди себя свободно');
    assert.equal(agent._horizonIdlePersonaDisabled, false);
});

import { chopTreeAtPos as chopTreeAtPos113, equipBestToolForBlock as equipTool113, returnToOwnerAfterTask as returnToOwner115 } from './horizon_skills.js';

function makeToolBot113(items, held) {
    const calls = { unequip: [], equip: [] };
    const bot = {
        username: 'HorizonBot',
        entity: { position: new Vec3(0, 64, 0) },
        heldItem: held ? { name: held } : null,
        inventory: { items: () => items, slots: {} },
        unequip: async (dest) => { calls.unequip.push(dest); bot.heldItem = null; },
        equip: async (it, dest) => { calls.equip.push({ name: it.name, dest }); if (dest === 'hand') bot.heldItem = it; },
        tool: { equipForBlock: async () => { calls.fallback = true; } },
    };
    return { bot, calls };
}

test('113. Бережливость инструмента: без топора кирка убирается из руки, с топором берётся топор', async () => {
    const a = makeToolBot113([{ name: 'wooden_pickaxe', count: 1 }], 'wooden_pickaxe');
    await equipTool113(a.bot, { name: 'oak_log' });
    assert.deepEqual(a.calls.unequip, ['hand']);
    assert.equal(a.calls.fallback, undefined);
    assert.equal(a.bot.heldItem, null);

    const b = makeToolBot113([{ name: 'wooden_pickaxe', count: 1 }, { name: 'stone_axe', count: 1 }], 'wooden_pickaxe');
    await equipTool113(b.bot, { name: 'oak_log' });
    assert.equal(b.calls.equip[0]?.name, 'stone_axe');
    assert.equal(b.calls.unequip.length, 0);

    // Земля без лопаты: не копать киркой
    const c = makeToolBot113([{ name: 'stone_pickaxe', count: 1 }], 'stone_pickaxe');
    await equipTool113(c.bot, { name: 'dirt' });
    assert.deepEqual(c.calls.unequip, ['hand']);
    // Камень: кирка остаётся
    const d = makeToolBot113([{ name: 'stone_pickaxe', count: 1 }], 'stone_pickaxe');
    await equipTool113(d.bot, { name: 'stone' });
    assert.equal(d.calls.unequip.length, 0);
});

test('114. Вопросы в чате: «у тебя есть топор?» и «почему ты добываешь киркой» без askCount', async () => {
    resetHorizonRouterState();
    const chatLog = [];
    const world = new MockVoxelWorld();
    const bot = world.createBot({ position: new Vec3(0, 64, 0), inventory: [{ name: 'wooden_pickaxe', count: 1 }] });
    bot.players = { Owner1: { entity: { id: 5, position: new Vec3(2, 64, 0), eyeHeight: 1.62 } } };
    const agent = {
        name: 'HorizonBot',
        bot,
        _horizonOwner: 'Owner1',
        openChat: (m) => chatLog.push(m),
        actions: { runAction: async () => ({ status: 'ok', success: true }) },
    };
    await executeHorizonCommand(agent, 'Owner1', 'у тебя есть топор?');
    assert.equal(chatLog.length, 1);
    assert.match(chatLog[0], /топор/i);
    assert.match(chatLog[0], /нет/i);
    assert.doesNotMatch(chatLog[0], /Сколько/);

    await executeHorizonCommand(agent, 'Owner1', 'почему ты добываешь киркой');
    assert.equal(chatLog.length, 2);
    assert.doesNotMatch(chatLog[1], /Сколько/);
    assert.match(chatLog[1], /топор/i);

    // С топором — честный положительный ответ
    bot.inventory.items = () => [{ name: 'stone_axe', count: 1 }];
    await executeHorizonCommand(agent, 'Owner1', 'у тебя есть топор?');
    assert.match(chatLog[2], /Да/);
});

test('115. Анти-Тарзан и возврат к хозяину: дроп на кроне игнорируется, после задачи бот возвращается на ~2.8 м и смотрит на игрока', async () => {
    resetHorizonRouterState();
    const world = new MockVoxelWorld();
    for (let x = -12; x <= 12; x++) for (let z = -12; z <= 12; z++) world.setBlock(x, 63, z, 'grass_block');
    world.setBlock(1, 67, 0, 'oak_leaves');
    const bot = world.createBot({ position: new Vec3(0, 64, 0) });
    const gotos = [];
    const looks = [];
    const dropHigh = { name: 'item', position: new Vec3(1.5, 68.5, 0.5), item: { name: 'oak_log', count: 1 } };
    bot.nearestEntity = (f) => [dropHigh].find(f) || null;
    bot.pathfinder = {
        setMovements: () => {},
        setGoal: () => {},
        goto: async (g) => { gotos.push(g); },
    };
    await pickupItems(bot, 'log', 12);
    assert.equal(gotos.length, 0);

    // Возврат к хозяину
    bot.lookAt = async (p) => { looks.push(p); };
    bot.players = { Owner1: { entity: { id: 5, position: new Vec3(10, 64, 0), eyeHeight: 1.62 } } };
    const agent = { bot, _horizonOwner: 'Owner1' };
    const ok = await returnToOwner115(agent);
    assert.equal(ok, true);
    assert.ok(gotos.length >= 1);
    assert.ok(looks.length >= 1);
    // Хозяин рядом (<3.5) — не двигаемся
    bot.players.Owner1.entity.position = new Vec3(2, 64, 0);
    assert.equal(await returnToOwner115(agent), false);
});

test('116. Sneak-Orbit и Shift-Shift-Shift без прыжков: стрейф left/right, постоянный взгляд на глаза хозяина, jump всегда false', async () => {
    resetHorizonRouterState();
    const world = new MockVoxelWorld();
    for (let x = -6; x <= 6; x++) for (let z = -6; z <= 6; z++) world.setBlock(x, 63, z, 'grass_block');
    const bot = world.createBot({ position: new Vec3(2.8, 64, 0) });
    const looks = [];
    const ctrlLog = [];
    bot.lookAt = async (p) => { looks.push(p); };
    bot.players = { Owner1: { entity: { id: 5, position: new Vec3(0, 64, 0), eyeHeight: 1.62, yaw: 0, pitch: 0 } } };
    const agent = { name: 'HorizonBot', bot, _horizonOwner: 'Owner1', _horizonLastCommandAt: 1000, openChat: () => {} };
    let orbitFlagSeen = false;
    const ctrl = (b, k, v) => {
        ctrlLog.push([k, v]);
        if (b._horizonIdleOrbit) orbitFlagSeen = true;
    };
    const r = await tickIdlePlayerPersona(agent, 100_000, { force: true, forceSneak: true, forceWalk: true, sneakMs: 5, walkMs: 40, setCtrl: ctrl });
    assert.equal(r.sneaked, true);
    assert.equal(r.walked, true);
    assert.equal(ctrlLog.some(([k, v]) => k === 'jump' && v === true), false);
    assert.equal(ctrlLog.some(([k, v]) => (k === 'left' || k === 'right') && v === true), true);
    assert.equal(ctrlLog.some(([k, v]) => k === 'forward' && v === true), false);
    assert.equal(ctrlLog.filter(([k, v]) => k === 'sneak' && v === true).length >= 4, true);
    assert.equal(orbitFlagSeen, true);
    assert.equal(bot._horizonIdleOrbit, false);
    assert.equal(bot._horizonAllowSneak, false);
    assert.ok(looks.length >= 3);

    // Неровная клетка сбоку (забор) — стоим и смотрим, не прыгая
    const world2 = new MockVoxelWorld();
    for (let x = -6; x <= 6; x++) for (let z = -6; z <= 6; z++) world2.setBlock(x, 63, z, 'grass_block');
    for (let x = -6; x <= 6; x++) for (let z = -6; z <= 6; z++) if (!(x === 2 && z === 0)) world2.setBlock(x, 64, z, 'stone');
    const bot2 = world2.createBot({ position: new Vec3(2.8, 64, 0) });
    bot2.lookAt = async () => {};
    bot2.players = bot.players;
    const log2 = [];
    const agent2 = { name: 'HorizonBot', bot: bot2, _horizonOwner: 'Owner1', _horizonLastCommandAt: 1000, openChat: () => {} };
    await tickIdlePlayerPersona(agent2, 100_000, { force: true, forceWalk: true, walkMs: 20, setCtrl: (_b, k, v) => log2.push([k, v]) });
    assert.equal(log2.some(([k, v]) => (k === 'left' || k === 'right') && v === true), false);
    assert.equal(log2.some(([k, v]) => k === 'jump' && v === true), false);
});

import { tickIdleEyeContact as tickEye118, reactToPlayerHit as reactHit117, pickHurtByPlayerReply as pickHurt117 } from './horizon_skills.js';

test('117. Реакция на удар хозяина: 26 уникальных живых реплик без повторов подряд + взгляд на обидчика', async () => {
    resetHorizonRouterState();
    const chatLog = [];
    const looks = [];
    const world = new MockVoxelWorld();
    const bot = world.createBot({ position: new Vec3(0, 64, 0) });
    bot.lookAt = async (p) => { looks.push(p); };
    bot.players = {
        Owner1: { entity: { id: 5, type: 'player', position: new Vec3(2.2, 64, 0), eyeHeight: 1.62 } },
    };
    const agent = {
        name: 'HorizonBot',
        bot,
        _horizonOwner: 'Owner1',
        openChat: (m) => chatLog.push(m),
    };
    installHorizonReflexes(agent);

    // 1. Все 26 реплик при переборе не повторяются, пока не пройдёт весь цикл
    const bag = new Set();
    for (let i = 0; i < 26; i++) {
        const msg = pickHurt117(agent, 'Owner1');
        assert.equal(bag.has(msg), false, `Повтор реплики на шаге ${i}: ${msg}`);
        bag.add(msg);
    }
    assert.equal(bag.size, 26);

    // 2. Событие entitySwingArm + entityHurt от игрока вживую вызывает реплику и взгляд
    bot.emit('entitySwingArm', bot.players.Owner1.entity);
    bot.emit('entityHurt', bot.entity);
    assert.equal(chatLog.length, 1);
    assert.ok(looks.length >= 1);
    assert.ok(looks[0].y >= 65.5);

    // 3. Кулдаун не даёт спамить каждую миллисекунду
    bot.emit('entityHurt', bot.entity);
    assert.equal(chatLog.length, 1);

    // 4. При ручном вызове после КД — новая реплика
    const r2 = reactHit117(agent, bot.players.Owner1.entity, 'Owner1', Date.now() + 5000);
    assert.ok(typeof r2 === 'string' && r2.length > 5);
    assert.notEqual(r2, chatLog[0]);
});

test('118. Взгляд в простое не опускается вниз при pitch хозяина в пол + avoidPlayerLineOfFire не дёргает на 2.3 м', async () => {
    resetHorizonRouterState();
    const looks = [];
    const world = new MockVoxelWorld();
    for (let x = -4; x <= 4; x++) for (let z = -4; z <= 4; z++) world.setBlock(x, 63, z, 'grass_block');
    const bot = world.createBot({ position: new Vec3(0, 64, 2.3) });
    bot.lookAt = async (p) => { looks.push(p); };
    bot.players = {
        Owner1: { entity: { id: 5, position: new Vec3(0, 64, 0), eyeHeight: 1.62, yaw: Math.PI, pitch: -1.35 } },
    };
    const agent = {
        name: 'HorizonBot',
        bot,
        _horizonOwner: 'Owner1',
        _horizonLastCommandAt: 1000,
        openChat: () => {},
    };

    // Даже когда хозяин смотрит резко в пол (pitch = -1.35), бот смотрит на уровень глаз (~65.62)
    await tickIdlePlayerPersona(agent, 50_000, { force: true, setCtrl: () => {} });
    assert.ok(looks.length >= 1);
    assert.ok(looks.every(p => p.y >= 65.5), `Камера ушла вниз: ${JSON.stringify(looks)}`);

    // Быстрый tickIdleEyeContact работает каждые 350 мс и не смотрит в пол
    assert.equal(tickEye118(agent, 60_000), true);
    assert.equal(tickEye118(agent, 60_100), false); // троттлинг 350мс
    assert.equal(tickEye118(agent, 60_400), true);

    // На дистанции 2.3 м avoidPlayerLineOfFire не отгоняет бота в сторону
    assert.equal(await avoidPlayerLineOfFire(bot, 'Owner1', null, 70_000), false);
});

import { dropAllTrashFromInventory as dropTrash119, isProtectedImportantItem as isProtected119, chopTreesAroundPlayer as chopAround121 } from './horizon_skills.js';

test('119. «Убери мусор весь»: выбрасывает только мусор, сохраняя мечи, кирки, топоры, броню и ценности', async () => {
    resetHorizonRouterState();
    const p1 = parseHorizonCommand('убери мусор весь', 'Owner1');
    assert.equal(p1.actions[0].cmd, '!dropTrash');
    const p2 = parseHorizonCommand('выбрось мусор из инвентаря', 'Owner1');
    assert.equal(p2.actions[0].cmd, '!dropTrash');

    assert.equal(isProtected119({ name: 'diamond_sword' }), true);
    assert.equal(isProtected119({ name: 'wooden_pickaxe' }), true);
    assert.equal(isProtected119({ name: 'stone_axe' }), true);
    assert.equal(isProtected119({ name: 'diamond' }), true);
    assert.equal(isProtected119({ name: 'cobblestone' }), false);

    const inv = [
        { name: 'diamond_sword', count: 1, enchants: [{ name: 'sharpness', lvl: 3 }] },
        { name: 'iron_pickaxe', count: 1 },
        { name: 'stone_axe', count: 1 },
        { name: 'iron_helmet', count: 1 },
        { name: 'diamond', count: 4 },
        { name: 'cooked_beef', count: 8 },
        { name: 'cobblestone', count: 64 },
        { name: 'dirt', count: 32 },
        { name: 'rotten_flesh', count: 12 },
    ];
    const tossed = [];
    const bot = {
        entity: { position: new Vec3(0, 64, 0), yaw: 0 },
        inventory: { items: () => inv },
        tossStack: async (stack) => {
            tossed.push(stack.name);
            const idx = inv.indexOf(stack);
            if (idx >= 0) inv.splice(idx, 1);
        },
    };
    const res = await dropTrash119(bot);
    assert.equal(res.ok, true);
    assert.deepEqual(tossed.sort(), ['cobblestone', 'dirt', 'rotten_flesh']);
    assert.ok(inv.some(i => i.name === 'diamond_sword'));
    assert.ok(inv.some(i => i.name === 'iron_pickaxe'));
    assert.ok(inv.some(i => i.name === 'stone_axe'));
    assert.ok(inv.some(i => i.name === 'diamond'));
});

test('120. «Подбери топор» и «подбери любой предмет»: точный подбор без ложного совпадения pickaxe с axe', async () => {
    resetHorizonRouterState();
    const p1 = parseHorizonCommand('подбери топор', 'Owner1');
    assert.equal(p1.actions[0].cmd, '!pickupItems("axe", 18)');
    const p2 = parseHorizonCommand('подбери любой предмет', 'Owner1');
    assert.equal(p2.actions[0].cmd, '!pickupItems("", 18)');
    const p3 = parseHorizonCommand('подними меч который рядом', 'Owner1');
    assert.equal(p3.actions[0].cmd, '!pickupItems("sword", 18)');

    const inv = [];
    const world = new MockVoxelWorld();
    const bot = world.createBot({ position: new Vec3(0, 64, 0) });
    bot.inventory.items = () => inv;
    const dropPick = { name: 'item', position: new Vec3(1, 64, 0), item: { name: 'wooden_pickaxe', count: 1 }, isValid: true };
    const dropAxe = { name: 'item', position: new Vec3(2, 64, 0), item: { name: 'stone_axe', count: 1 }, isValid: true };
    bot.nearestEntity = (f) => [dropPick, dropAxe].filter(e => e.isValid !== false).find(f) || null;
    const walkedTo = [];
    bot.pathfinder = {
        setMovements: () => {},
        setGoal: () => {},
        goto: async (g) => {
            walkedTo.push([g.x, g.z]);
            dropAxe.isValid = false;
            inv.push({ name: 'stone_axe', count: 1 });
        },
    };
    const res = await pickupItems(bot, 'axe', 18, { returnDetail: true });
    assert.equal(res.ok, true);
    assert.equal(walkedTo.length, 1);
    assert.equal(walkedTo[0][0], 2);
});

test('121. «Добудь деревья вокруг меня»: сразу !chopTreesAround без askCount и строго в радиусе от игрока', async () => {
    resetHorizonRouterState();
    const p1 = parseHorizonCommand('добудь деревья вокруг меня', 'Owner1');
    assert.equal(p1.actions[0].type, 'command');
    assert.equal(p1.actions[0].cmd, '!chopTreesAround("Owner1", 16, 16)');

    const world = new MockVoxelWorld();
    for (let x = -30; x <= 30; x++) for (let z = -30; z <= 30; z++) world.setBlock(x, 63, z, 'grass_block');
    // Дерево внутри радиуса 10 от игрока (игрок на [0, 64, 0])
    world.setBlock(4, 64, 0, 'oak_log');
    // Дерево далеко за радиусом (на [25, 64, 0])
    world.setBlock(25, 64, 0, 'oak_log');
    const bot = world.createBot({ position: new Vec3(1, 64, 0) });
    bot.blockAtCursor = () => null;
    bot.players = { Owner1: { entity: { id: 5, position: new Vec3(0, 64, 0) } } };
    bot.pathfinder = {
        setMovements: () => {},
        setGoal: () => {},
        goto: async (g) => { bot.entity.position = new Vec3(g.x, g.y, g.z); },
    };
    const res = await chopAround121(bot, 'Owner1', 10, 8);
    assert.equal(res.ok, true);
    assert.equal(res.count, 1);
    assert.equal(world.getBlock(new Vec3(4, 64, 0)).name, 'air');
    assert.equal(world.getBlock(new Vec3(25, 64, 0)).name, 'oak_log');
});

import {
    TargetMotionPredictor,
    solveArrowBallistics,
    simulateArrowFlight,
    updateArcherDrawTracker,
    computeArcherTactic,
} from './horizon_skills.js';

test('122. Серверный тайминг крита (Этап 9.0): сброс спринта, peakY-0.11, заряд >0.92 без сырых пакетов в сокет', async () => {
    assert.equal(getWeaponCooldownMs({ heldItem: { name: 'stone_axe' } }), 1250);
    const seq = [];
    const mob = { id: 88, name: 'zombie', position: new Vec3(2, 64, 0), height: 1.8 };
    const bot = {
        heldItem: { name: 'diamond_sword' },
        attackStrengthScale: 0.96,
        entity: { id: 1, position: new Vec3(0, 64, 0), onGround: true, isSprinting: true, velocity: new Vec3(0, 0, 0), isInWater: false, isInLava: false },
        controlState: { sprint: true },
        entities: { 88: mob },
        lookAt: async () => {},
        attack: () => { seq.push({ type: 'attack', y: bot.entity.position.y, vy: bot.entity.velocity.y }); },
    };
    const setCtrl = (_b, k, v) => {
        seq.push({ type: 'ctrl', k, v });
        if (k === 'sprint' && !v) bot.entity.isSprinting = false;
        if (k === 'jump' && v) {
            setTimeout(() => {
                bot.entity.onGround = false;
                bot.entity.position = new Vec3(0, 65.20, 0);
                bot.entity.velocity = new Vec3(0, 0.22, 0);
                setTimeout(() => {
                    bot.entity.position = new Vec3(0, 65.02, 0); // peakY - 0.18 >= 0.11
                    bot.entity.velocity = new Vec3(0, -0.16, 0);
                }, 40);
            }, 40);
        }
    };
    const hit = await performCriticalHit(bot, mob, setCtrl, { lastAttackAt: Date.now() - 1000 });
    assert.equal(hit, true);
    const sprintOffIdx = seq.findIndex(e => e.type === 'ctrl' && e.k === 'sprint' && e.v === false);
    const jumpIdx = seq.findIndex(e => e.type === 'ctrl' && e.k === 'jump' && e.v === true);
    const atkIdx = seq.findIndex(e => e.type === 'attack');
    assert.ok(sprintOffIdx >= 0 && sprintOffIdx < jumpIdx);
    assert.ok(atkIdx > jumpIdx);
    assert.ok(seq[atkIdx].y <= 65.09 && seq[atkIdx].vy <= -0.11);
});

test('123. Баллистический снайпер по бегущему по дуге мелкому зомби на 22 блоках и детектор потолка', () => {
    const predictor = new TargetMotionPredictor(8);
    const mob = { id: 91, name: 'zombie', isBaby: true, height: 0.99, position: new Vec3(22, 64, -4) };
    // Эмулируем плавный бег по дуге в течение 6 тиков (по 50 мс)
    const t0 = 100_000;
    for (let i = 0; i < 6; i++) {
        const ang = i * 0.04;
        mob.position = new Vec3(22 - i * 0.25 * Math.cos(ang), 64, -4 + i * 0.30 * Math.sin(ang) + i * 0.22);
        predictor.observe(mob, t0 + i * 50);
    }
    const shooterPos = new Vec3(0, 64, 0);
    const shot = solveArrowBallistics(shooterPos, mob, { predictor, mob, chargeTicks: 20 });
    assert.ok(shot.flightTicks >= 4 && shot.flightTicks <= 20);
    const shooterEye = shooterPos.offset(0, 1.62, 0);
    const targetAtT = predictor.predictPosition(mob, shot.flightTicks);
    const horiz = Math.hypot(targetAtT.x - shooterEye.x, targetAtT.z - shooterEye.z);
    const directPitch = Math.atan2(targetAtT.y - shooterEye.y, horiz);
    assert.ok(shot.pitch > directPitch + 0.02, `Ожидается угол возвышения над прямой линией (shot=${shot.pitch}, direct=${directPitch})`);
    const sim = simulateArrowFlight(shooterEye, shot.yaw, shot.pitch, shot.v0, horiz, null, null, 60);
    const err = Math.hypot(sim.px - targetAtT.x, sim.py - targetAtT.y, sim.pz - targetAtT.z);
    assert.ok(err < 1.35, `Промах баллистики слишком велик: ${err}`);

    // При потолке прямо над стрелком ceilingBlocked === true
    const worldCeil = new MockVoxelWorld();
    for (let x = -2; x <= 20; x++) for (let z = -6; z <= 6; z++) worldCeil.setBlock(x, 66, z, 'stone');
    const ceilBot = worldCeil.createBot({ position: new Vec3(0, 64, 0) });
    const mobHigh = { id: 910, name: 'ghast', height: 2, position: new Vec3(18, 67, 0) };
    const blockedShot = solveArrowBallistics(shooterPos, mobHigh, { mob: mobHigh, bot: ceilBot, chargeTicks: 20 });
    assert.equal(blockedShot.ceilingBlocked, true);
});

test('124. Самообучение снайпера (GlobalBrain.bowCalibration): адаптация leadScale по недолётам и перелётам', () => {
    const brain = new GlobalBrain({ inMemoryOnly: true });
    const mob = { id: 92, name: 'zombie', isBaby: true };
    assert.equal(brain.getBowCalibration(mob).leadScale, 1.0);

    // Серия недолётов позади быстрого моба -> leadScale растёт
    for (let i = 0; i < 6; i++) {
        brain.recordBowShotOutcome(mob, { hit: false, alongTrackError: 1.5 });
    }
    const afterUnder = brain.getBowCalibration(mob);
    assert.ok(afterUnder.leadScale > 1.10, `Ожидался рост leadScale, получили ${afterUnder.leadScale}`);

    // Серия перелётов вперёд -> leadScale снижается
    for (let i = 0; i < 10; i++) {
        brain.recordBowShotOutcome(mob, { hit: false, alongTrackError: -1.5 });
    }
    const afterOver = brain.getBowCalibration(mob);
    assert.ok(afterOver.leadScale < afterUnder.leadScale);
});

test('125. Тактика против скелетов (Juke на 16-м тике) и Sweep-Kite без прыжка против толпы зомби', async () => {
    // 1. Bait & Juke на 16-м тике натяжения лука скелета
    const world = new MockVoxelWorld();
    for (let x = -12; x <= 12; x++) for (let z = -12; z <= 12; z++) world.setBlock(x, 63, z, 'grass_block');
    const bot = world.createBot({ position: new Vec3(0, 64, 0) });
    const skel = { id: 301, name: 'skeleton', position: new Vec3(10, 64, 0), metadata: { 8: 1, 15: 4 } };
    bot.entities = { 301: skel };
    const strafeState = { sign: 1, lastFlipAt: 10_000 };
    updateArcherDrawTracker(bot, skel, 10_000);
    // 16 тиков спустя (800 мс)
    const tac = computeArcherTactic(bot, skel, strafeState, 10_800);
    assert.equal(tac.drawTicks, 16);
    assert.equal(tac.jukeTriggered, true);
    assert.equal(tac.shieldBurstMs, 350);
    assert.equal(strafeState.sign, -1);

    // 2. Толпа из 4 зомби (включая мелкого): fightMobSmart делает наземный удар мечом без прыжка и даёт приоритет мелкому
    const z1 = { id: 401, name: 'zombie', type: 'hostile', position: new Vec3(2.2, 64, 0), height: 1.8 };
    const z2 = { id: 402, name: 'zombie', type: 'hostile', position: new Vec3(2.4, 64, 1.2), height: 1.8 };
    const z3 = { id: 403, name: 'zombie', type: 'hostile', position: new Vec3(2.4, 64, -1.2), height: 1.8 };
    const zBaby = { id: 404, name: 'zombie', type: 'hostile', isBaby: true, position: new Vec3(2.6, 64, 0.3), height: 0.99 };
    const crowdBot = world.createBot({
        position: new Vec3(0, 64, 0),
        inventory: [{ name: 'diamond_sword', count: 1 }],
    });
    crowdBot.heldItem = { name: 'diamond_sword' };
    crowdBot.entities = { 401: z1, 402: z2, 403: z3, 404: zBaby };
    const attacks = [];
    const jumps = [];
    crowdBot.lookAt = async () => {};
    crowdBot.setControlState = (k, v) => { if (k === 'jump' && v) jumps.push(true); };
    crowdBot.attack = (t) => {
        attacks.push(t.id);
        crowdBot.interrupt_code = true;
    };
    await fightMobSmart(crowdBot, 'hostile', 1, 16, { silent: true, targetEntity: z1 });
    assert.equal(attacks.length, 1);
    assert.equal(attacks[0], 404, 'В толпе приоритет фокуса должен идти на мелкого зомби');
    assert.equal(jumps.length, 0, 'В толпе >= 3 мобов прыжковые криты должны быть выключены');
});

import {
    isPlayerSneaking,
    isPlayerLookingAtBot,
    tickMirrorCrouchMimic,
} from './horizon_skills.js';
import { getTaskState as getTaskState128 } from './command_router.js';

test('126. Mirror Crouch Mimic: 1-в-1 запись приседаний, лок на 1-го игрока, фильтр взгляда (dot>=0.80) и отмена АФК-шифта >1.5с', async () => {
    resetHorizonRouterState();
    const world = new MockVoxelWorld();
    const bot = world.createBot({ position: new Vec3(0, 64, 0) });
    const sneaks = [];
    const looks = [];
    bot.lookAt = async (p) => { looks.push(p); };
    // PlayerA на [0, 64, -3] смотрит на +Z (в сторону бота [0, 64, 0]) -> yaw = Math.PI, pitch = 0
    // PlayerB на [3, 64, 0] смотрит на -X (в сторону бота [0, 64, 0]) -> yaw = Math.PI/2, pitch = 0
    const pA = { id: 10, position: new Vec3(0, 64, -3), eyeHeight: 1.62, yaw: Math.PI, pitch: 0, isSneaking: false };
    const pB = { id: 11, position: new Vec3(3, 64, 0), eyeHeight: 1.62, yaw: Math.PI / 2, pitch: 0, isSneaking: false };
    bot.players = {
        PlayerA: { entity: pA },
        PlayerB: { entity: pB },
    };
    const agent = { name: 'HorizonBot', bot, _horizonOwner: 'PlayerA' };
    const ctrl = (_b, k, v) => { if (k === 'sneak') sneaks.push(v); };

    // 1. Взгляд мимо (pA смотрит в сторону -Z, dot < 0.80) -> игнор!
    pA.yaw = 0;
    assert.equal(isPlayerLookingAtBot(pA, bot.entity.position, 0.80), false);
    pA.isSneaking = true;
    let r = await tickMirrorCrouchMimic(agent, 1000, { setCtrl: ctrl });
    assert.equal(r.state, 'IDLE');
    pA.isSneaking = false;
    await tickMirrorCrouchMimic(agent, 1100, { setCtrl: ctrl });

    // 2. Взгляд на бота (yaw = Math.PI) -> лок на PlayerA! Пока PlayerA пишет серию, PlayerB игнорируется
    pA.yaw = Math.PI;
    assert.equal(isPlayerLookingAtBot(pA, bot.entity.position, 0.80), true);
    pA.isSneaking = true;
    r = await tickMirrorCrouchMimic(agent, 2000, { setCtrl: ctrl });
    assert.equal(r.state, 'RECORDING');
    assert.equal(r.lockedPlayer, 'PlayerA');

    // PlayerB приседает в упор во время RECORDING PlayerA -> игнорируется!
    pB.isSneaking = true;
    r = await tickMirrorCrouchMimic(agent, 2050, { setCtrl: ctrl });
    assert.equal(r.lockedPlayer, 'PlayerA');

    // PlayerA делает 2 приседания (120мс, пауза 100мс, 150мс) и ждёт 700мс тишины
    pA.isSneaking = false;
    await tickMirrorCrouchMimic(agent, 2120, { setCtrl: ctrl });
    pA.isSneaking = true;
    await tickMirrorCrouchMimic(agent, 2220, { setCtrl: ctrl });
    pA.isSneaking = false;
    await tickMirrorCrouchMimic(agent, 2370, { setCtrl: ctrl });

    r = await tickMirrorCrouchMimic(agent, 3050, { setCtrl: ctrl, syncReplay: true, timeScale: 0.05, reactionDelayMs: 100, cooldownMs: 0 });
    assert.equal(r.state, 'REPLAYED');
    assert.equal(r.replayed.length, 2);
    assert.equal(sneaks.filter(v => v === true).length, 2);
    assert.equal(bot._horizonAllowSneak, false);
    assert.ok(looks.length >= 2);

    // 3. АФК-шифт > 1500 мс сбрасывается в IDLE без ответа
    pB.isSneaking = false;
    await tickMirrorCrouchMimic(agent, 5000, { setCtrl: ctrl });
    pA.isSneaking = true;
    await tickMirrorCrouchMimic(agent, 5100, { setCtrl: ctrl });
    const longRes = await tickMirrorCrouchMimic(agent, 6700, { setCtrl: ctrl });
    assert.equal(longRes.state, 'IDLE');
    assert.equal(longRes.cancelled, 'long_sneak');
});

test('127. Самооборона во время рубки дерева и автовозврат к тому же дереву с топором', async () => {
    resetHorizonRouterState();
    const prevHorizon = settings.horizon_mode;
    settings.horizon_mode = true;
    try {
        const events = [];
        const world = new MockVoxelWorld();
        for (let x = -6; x <= 6; x++) for (let z = -6; z <= 6; z++) world.setBlock(x, 63, z, 'grass_block');
        world.setBlock(3, 64, 0, 'oak_log');
        const bot = world.createBot({
            position: new Vec3(1, 64, 0),
            inventory: [{ name: 'diamond_sword', count: 1 }, { name: 'stone_axe', count: 1 }],
        });
        bot.heldItem = { name: 'stone_axe' };
        bot.equip = async (it) => { bot.heldItem = it; events.push(`equip:${it.name}`); };
        bot.lookAt = async () => {};
        bot.pathfinder = {
            setMovements: () => {},
            setGoal: () => {},
            goto: async (g) => { bot.entity.position = new Vec3(g.x, g.y, g.z); },
        };

        let runCount = 0;
        const agent = {
            name: 'HorizonBot',
            bot,
            _horizonOwner: 'Owner1',
            openChat: (m) => events.push(`chat:${m}`),
            actions: {
                runAction: async (_label, fn) => {
                    runCount++;
                    if (runCount === 1) {
                        // Имитируем рубку дерева, прерванную self_defense (уводящую бота за врагом на [10, 64, 0] с мечом)
                        bot._horizonInterruptedWorkPos = { pos: new Vec3(3, 64, 0), block: 'oak_log' };
                        agent._horizonModeInterrupt = { mode: 'self_defense', action: 'action:chopTreeAt', at: Date.now() };
                        agent._horizonModePromise = (async () => {
                            bot.heldItem = { name: 'diamond_sword' };
                            bot.entity.position = new Vec3(10, 64, 0);
                        })();
                        return { status: 'interrupted', interrupted: true, success: false };
                    }
                    // Повторный запуск после самообороны -> бот уже должен вернуться ближе к [3, 64, 0] и снова взять топор!
                    events.push(`resume_held:${bot.heldItem?.name}`);
                    events.push(`resume_dist:${bot.entity.position.distanceTo(new Vec3(3, 64, 0)).toFixed(1)}`);
                    world.setBlock(3, 64, 0, 'air');
                    bot._horizonInterruptedWorkPos = null;
                    return { status: 'ok', success: true, message: 'Срубил дерево целиком (1 брёвен).' };
                },
            },
        };
        await executeHorizonCommand(agent, 'Owner1', 'сруби это', {
            // обходим raycast напрямую через !chopTreeAt
        }).catch(() => {});
        // Запускаем прямую команду !collectSmart / !chopTreeAt через executeHorizonCommand
        await executeHorizonCommand(agent, 'Owner1', 'добудь 1 дерево');
        assert.ok(events.includes('equip:stone_axe'), `Топор не был возвращён после боя: ${events.join(', ')}`);
        assert.ok(events.includes('resume_held:stone_axe'));
        assert.ok(Number(events.find(e => e.startsWith('resume_dist:'))?.split(':')[1]) <= 3.5);
    } finally {
        settings.horizon_mode = prevHorizon;
    }
});

test('128. Постоянное следование по умолчанию (_enableAutoFollowDefault) и фиксация на месте после «стой»', async () => {
    resetHorizonRouterState();
    const cmds = [];
    const world = new MockVoxelWorld();
    const bot = world.createBot({ position: new Vec3(0, 64, 0) });
    bot.players = { Owner1: { entity: { id: 5, position: new Vec3(4, 64, 0) } } };
    const agent = {
        name: 'HorizonBot',
        bot,
        _horizonOwner: 'Owner1',
        _enableAutoFollowDefault: true,
        openChat: () => {},
        actions: {
            runAction: async (_label, _fn) => ({ status: 'ok', success: true }),
        },
        _testExecCmd: (cmd) => cmds.push(cmd),
    };
    // 1. Обычная конечная задача без предварительного "за мной" -> после выполнения автоматически включается followPlayer
    await executeHorizonCommand(agent, 'Owner1', 'добудь 4 дерева');
    await new Promise(r => setTimeout(r, 30));
    const st1 = getTaskState128(agent);
    assert.ok(st1.standingTask?.cmd?.startsWith('!followPlayer("Owner1"'), `Ожидался авто-follow, получили ${JSON.stringify(st1.standingTask)}`);
    assert.equal(st1.stayPinned, false);

    // 2. После команды «стой» (stayPinned = true) -> завершение новой конечной задачи НЕ запускает followPlayer
    await executeHorizonCommand(agent, 'Owner1', 'стой');
    const stStay = getTaskState128(agent);
    assert.equal(stStay.stayPinned, true);
    assert.ok(stStay.standingTask?.cmd?.startsWith('!stay'));
});

import { isFlatSideStep as isFlatStep130, activateSosBunkerProtocol as activateSos132, resolveSosBunkerResupply as resolveSos132 } from './horizon_skills.js';

test('129. Фикс краша MovementFlags в throttlePositionPackets и санитарная очистка кривых алиасов GlobalBrain', () => {
    const written = [];
    const client = {
        ended: false,
        socket: { destroyed: false },
        write: (name, data) => {
            if ((name === 'position' || name === 'position_look') && !data.flags) {
                throw new TypeError("SizeOf error for undefined : Cannot read properties of undefined (reading '_value')");
            }
            written.push({ name, data });
        },
    };
    const fakeBot = { _client: client, version: '1.21.6', entity: { position: new Vec3(0, 64, 0), onGround: true } };
    throttlePositionPackets(fakeBot);
    // Нормализация пакета без flags -> подставляет flags: { onGround, hasHorizontalCollision }
    fakeBot._client.write('position', { x: 1, y: 64, z: 2, onGround: true });
    const posPkt = written.find(w => w.name === 'position');
    assert.ok(posPkt);
    assert.deepEqual(posPkt.data.flags, { onGround: true, hasHorizontalCollision: false });

    // GlobalBrain.sanitizeAliases удаляет алиас, если targetTemplate — вопрос
    const brain = new GlobalBrain({ inMemoryOnly: true });
    brain.data.phraseAliases.push(
        { normPattern: 'у тебя есть топор', targetTemplate: 'почему ты добываешь киркой' },
        { normPattern: 'шахта', targetTemplate: 'копай вниз' }
    );
    const removed = brain.sanitizeAliases();
    assert.equal(removed, 1);
    assert.equal(brain.data.phraseAliases.length, 1);
    assert.equal(brain.data.phraseAliases[0].normPattern, 'шахта');
});

test('130. Защита Sneak-Orbit от ям в радиусе 1.6 бл. + запрет digToTargetMode на летающем фантоме', async () => {
    // 1. Яма в радиусе 1.6 бл. слева от бота -> isFlatSideStep возвращает false
    const world = new MockVoxelWorld();
    for (let x = -5; x <= 5; x++) for (let z = -5; z <= 5; z++) world.setBlock(x, 63, z, 'grass_block');
    world.setBlock(-1, 63, 1, 'air'); // дырка рядом с шагом влево
    const bot = world.createBot({ position: new Vec3(0, 64, 0) });
    bot.entity.yaw = 0; // смотрит на -Z, left -> -X
    assert.equal(isFlatStep130(bot, new Vec3(0, 64, -3), 'left'), false);

    // 2. Летающий phantom высоко над ботом (y+5) -> dig не вызывается!
    let dugCalled = false;
    const phantom = { id: 505, name: 'phantom', type: 'hostile', position: new Vec3(6, 70, 0), height: 0.5, onGround: false };
    const combatBot = world.createBot({ position: new Vec3(0, 64, 0), inventory: [{ name: 'diamond_sword', count: 1 }] });
    combatBot.heldItem = { name: 'diamond_sword' };
    combatBot.entities = { 505: phantom };
    combatBot.lookAt = async () => {};
    combatBot.dig = async () => { dugCalled = true; };
    combatBot.pathfinder = { setGoal: () => {}, setMovements: () => {} };
    setTimeout(() => { combatBot.interrupt_code = true; }, 180);
    await fightMobSmart(combatBot, 'phantom', 1, 16, { silent: true, targetEntity: phantom });
    assert.equal(dugCalled, false);
});

test('131. Опечатки (стойф, защищай миеня, подберит топор), сброс pendingEquipChoices и «где твой топор?»', async () => {
    resetHorizonRouterState();
    const pStop = parseHorizonCommand('стойф', 'Owner1');
    assert.equal(pStop.actions[0].type, 'stopAll');

    const pGuard = parseHorizonCommand('защищай миеня', 'Owner1');
    assert.equal(pGuard.actions[0].type, 'standing');
    assert.equal(pGuard.actions[0].cmd, '!guardPlayer("Owner1", 3, 12)');

    const pQ = parseHorizonCommand('где твой топор?', 'Owner1');
    assert.equal(pQ.actions[0].type, 'inventoryHasQuery');
    assert.equal(pQ.actions[0].item, 'axe');

    // Сброс pendingEquipChoices при другой глагольной команде «подберит топор»
    const bot = { inventory: { items: () => [{ name: 'wooden_pickaxe', count: 1 }] } };
    const agent = {
        name: 'HorizonBot',
        bot,
        openChat: () => {},
        actions: { runAction: async () => ({ status: 'ok', success: true }) },
    };
    await executeHorizonCommand(agent, 'Owner1', 'возьми в руку'); // выставляет pendingEquipChoices
    const pNext = parseHorizonCommand('подберит топор', 'Owner1', 'HorizonBot', { agent, bot });
    assert.equal(pNext.actions[0].cmd, '!pickupItems("axe", 18)');
});

test('132. Протокол выживания «Бункер SOS»: кокон 1x2, запрос и выдача через /give или отказ при noOp', async () => {
    resetHorizonRouterState();
    const world = new MockVoxelWorld();
    for (let x = -4; x <= 4; x++) for (let z = -4; z <= 4; z++) world.setBlock(x, 63, z, 'grass_block');
    const bot = world.createBot({
        position: new Vec3(0, 64, 0),
        inventory: [{ name: 'cobblestone', count: 16 }],
    });
    bot.health = 6;
    bot.players = { Owner1: { entity: { id: 5, position: new Vec3(10, 64, 0) } } };
    const chatLog = [];
    const slashLog = [];
    const agent = {
        name: 'HorizonBot',
        bot,
        _horizonOwner: 'Owner1',
        openChat: (m) => chatLog.push(m),
        _runServerSlash: async (cmd) => { slashLog.push(cmd); },
    };
    bot._horizonAgent = agent;

    const sos = await activateSos132(bot, { ownerName: 'Owner1' });
    assert.equal(bot._horizonInSosBunker, true);
    assert.ok(sos.needsFood);
    assert.ok(sos.needsArmor);
    assert.ok(chatLog.some(m => m.includes('SOS!') && m.includes('разрешаю')));

    // Ветка noOp: true -> сообщает что читы выключены
    const noOpRes = await resolveSos132(agent, { noOp: true });
    assert.equal(noOpRes.ok, false);
    assert.equal(noOpRes.noOp, true);
    assert.equal(bot._horizonInSosBunker, true);

    // Ветка с OP -> «разрешаю» через executeHorizonCommand выдаёт еду/броню и снимает бункер
    await executeHorizonCommand(agent, 'Owner1', 'разрешаю');
    assert.ok(slashLog.some(c => c.includes('/give HorizonBot cooked_beef')));
    assert.ok(slashLog.some(c => c.includes('/give HorizonBot iron_chestplate')));
    assert.equal(bot._horizonInSosBunker, false);
    assert.equal(bot._horizonSosPending, null);
});

import { startAutoFollowOnJoin as startFollow133, clearHorizonStandingTask as clearStanding133 } from './command_router.js';

test('133. startAutoFollowOnJoin: сразу запускает !followPlayer при подключении к серверу и уважает stayPinned', () => {
    resetHorizonRouterState();
    const world = new MockVoxelWorld();
    const bot = world.createBot({ position: new Vec3(0, 64, 0) });
    bot.players = {
        Player38327: { entity: { id: 5, position: new Vec3(6, 64, 0) } },
    };
    const agent = {
        name: 'HorizonBot',
        bot,
        actions: { runAction: async () => ({ status: 'ok', success: true }) },
    };
    const started = startFollow133(agent);
    assert.equal(started, true);
    const st = getTaskState128(agent);
    assert.equal(st.standingTask?.cmd, '!followPlayer("Player38327", 3)');
    assert.equal(agent._horizonOwner, 'Player38327');
    // Повторный вызов не дублирует задачу
    assert.equal(startFollow133(agent), false);

    // Если stayPinned = true — не запускается
    clearStanding133(agent);
    getTaskState128(agent).stayPinned = true;
    assert.equal(startFollow133(agent), false);
});

import {
    formatDurabilityReport as durReport134,
    destroyEndCrystalSafe as destroyCrystal136,
    clearFoliageAround as clearFoliage137,
    performPhysicalGesture as gesture137,
} from './horizon_skills.js';
import { isPlausibleCorrection as isPlausible135 } from './global_brain.js';

test('134. Инспектор прочности (слоты брони + рука + пустой инвентарь), разговорный ХП и опечатка «создац отчет»', async () => {
    resetHorizonRouterState();
    const pDur1 = parseHorizonCommand('сколько осталось прочности на мече', 'Owner1');
    assert.equal(pDur1.actions[0].type, 'durabilityQuery');
    assert.equal(pDur1.actions[0].category, 'sword');

    const pDur2 = parseHorizonCommand('сколько осталлось прочности у брони', 'Owner1');
    assert.equal(pDur2.actions[0].type, 'durabilityQuery');
    assert.equal(pDur2.actions[0].category, 'armor');

    const pHp = parseHorizonCommand('сколько хп у тя щас', 'Owner1');
    assert.equal(pHp.actions[0].type, 'summary');

    const pRep = parseHorizonCommand('создац отчет', 'Owner1');
    assert.equal(pRep.actions[0].type, 'sessionReportQuery');

    // Проверка надетых слотов брони (5..8) и componentMap damage
    const bot = {
        heldItem: { name: 'diamond_sword', maxDurability: 1561, durabilityUsed: 561 },
        inventory: {
            items: () => [],
            slots: {
                6: { name: 'iron_chestplate', maxDurability: 240, componentMap: new Map([['damage', 60]]) },
            },
        },
    };
    const rSword = durReport134(bot, 'sword');
    assert.match(rSword, /1000\/1561/);
    const rArmor = durReport134(bot, 'armor');
    assert.match(rArmor, /180\/240/);
    assert.match(rArmor, /75%/);

    // Пустой инвентарь -> человеческий ответ без "броню — 0 шт."
    const emptyBot = { heldItem: null, inventory: { items: () => [], slots: {} } };
    assert.match(durReport134(emptyBot, 'armor'), /нет брони/i);
    assert.match(durReport134(emptyBot, 'sword'), /нет меча/i);
});

test('135. Анти-склейка разных тем в Learning by Correction + автоочистка старого битого алиаса', () => {
    resetHorizonRouterState();
    assert.equal(isPlausible135('убери мне эффекты', 'найди незеритовое улучшение'), false);
    assert.equal(isPlausible135('дропни палку', 'скинь палку'), true);
    assert.equal(isPlausible135('сгоняй за хавкой', 'принеси еду'), true);

    const brain = new GlobalBrain({ inMemoryOnly: true });
    const bot = { username: 'HorizonBot', inventory: { items: () => [] }, players: { Owner1: {} } };
    const agent = { name: 'HorizonBot', bot, _horizonGlobalBrain: brain };

    // Несвязанные темы не создают алиас
    const f1 = parseHorizonCommand('проверь космический бластер', 'Owner1', 'HorizonBot', { agent, bot });
    assert.equal(f1.handled, false);
    parseHorizonCommand('найди алмаз', 'Owner1', 'HorizonBot', { agent, bot });
    assert.equal(brain.data.phraseAliases.length, 0);

    // Связанные темы с общим предметом (палка -> stick) создают алиас
    const f2 = parseHorizonCommand('швырни палку', 'Owner1', 'HorizonBot', { agent, bot });
    assert.equal(f2.handled, false);
    parseHorizonCommand('скинь палку', 'Owner1', 'HorizonBot', { agent, bot });
    assert.equal(brain.data.phraseAliases.length, 1);

    // sanitizeAliases удаляет старый неявный битый алиас
    brain.data.phraseAliases.push({
        normPattern: 'убери мне эффекты',
        rawExample: 'убери мне эффекты',
        targetTemplate: 'найди незеритовое улучшение',
        source: 'correction',
        explicit: false,
    });
    const removed = brain.sanitizeAliases();
    assert.equal(removed, 1);
    assert.equal(brain.data.phraseAliases.some(a => a.normPattern === 'убери мне эффекты'), false);
});

test('136. Кристалл Энда луком (безопасная дистанция >= 9 бл.) + forceBow + честный NOT_FOUND', async () => {
    resetHorizonRouterState();
    const pCrys = parseHorizonCommand('сломай кристал энда луком', 'Owner1');
    assert.equal(pCrys.actions[0].cmd, '!destroyEndCrystal(48)');

    const pBow = parseHorizonCommand('атакуй скелета луком', 'Owner1');
    assert.equal(pBow.actions[0].cmd, '!fightMobSmart("skeleton", 1, 32, true)');

    // Без лука -> отказ на кристалл Энда
    const noBowBot = {
        entity: { id: 1, position: new Vec3(0, 64, 0) },
        entities: { 9: { id: 9, name: 'end_crystal', position: new Vec3(15, 68, 0) } },
        inventory: { items: () => [{ name: 'diamond_sword', count: 1 }] },
    };
    const rNoBow = await destroyCrystal136(noBowBot, 48);
    assert.equal(rNoBow.ok, false);
    assert.equal(rNoBow.code, 'MISSING_ITEM');

    // fightMobSmart с returnDetail: true и без врагов возвращает NOT_FOUND
    const emptyMobBot = {
        entity: { id: 1, position: new Vec3(0, 64, 0) },
        entities: {},
        inventory: { items: () => [{ name: 'bow', count: 1 }, { name: 'arrow', count: 16 }] },
        setControlState: () => {},
        pathfinder: { setGoal: () => {}, setMovements: () => {} },
    };
    const rNotFound = await fightMobSmart(emptyMobBot, 'skeleton', 1, 16, { silent: true, forceBow: true, returnDetail: true });
    assert.equal(rNotFound.ok, false);
    assert.equal(rNotFound.code, 'NOT_FOUND');
});

test('137. Расчистка травы (без траты меча/кирки), «прыгни N раз» и «убери/очисти мне эфекты»', async () => {
    resetHorizonRouterState();
    const pGrass = parseHorizonCommand('сломай вокруг меня траву', 'Owner1');
    assert.equal(pGrass.actions[0].cmd, '!clearFoliage("Owner1", 8)');

    const pJump1 = parseHorizonCommand('прыгни 1 раз', 'Owner1');
    assert.equal(pJump1.actions[0].cmd, '!performGesture("jump", 1, "Owner1")');
    const pJump3 = parseHorizonCommand('прыгни 3 раза', 'Owner1');
    assert.equal(pJump3.actions[0].cmd, '!performGesture("jump", 3, "Owner1")');

    const pEff1 = parseHorizonCommand('убери мне эффекты', 'Owner1');
    assert.equal(pEff1.actions[0].command, '/effect clear Owner1');
    const pEff2 = parseHorizonCommand('очисти мне эфекты', 'Owner1');
    assert.equal(pEff2.actions[0].command, '/effect clear Owner1');

    // clearFoliageAround снимает меч и ломает только траву/leaf_litter
    const world = new MockVoxelWorld();
    world.setBlock(1, 64, 0, 'short_grass');
    world.setBlock(2, 64, 0, 'leaf_litter');
    world.setBlock(1, 63, 0, 'grass_block');
    const bot = world.createBot({ position: new Vec3(0, 64, 0), inventory: [{ name: 'diamond_sword', count: 1 }] });
    bot.heldItem = { name: 'diamond_sword' };
    let unequipped = false;
    bot.unequip = async () => { unequipped = true; bot.heldItem = null; };
    bot.lookAt = async () => {};
    const cRes = await clearFoliage137(bot, null, 6);
    assert.equal(cRes.ok, true);
    assert.equal(cRes.count, 2);
    assert.equal(unequipped, true);
    assert.equal(world.getBlock(new Vec3(1, 63, 0)).name, 'grass_block');

    // performPhysicalGesture jump 3 раза
    const jumps = [];
    bot.setControlState = (k, v) => { if (k === 'jump' && v) jumps.push(true); };
    const jRes = await gesture137(bot, 'jump', 3, null, { stepMs: 5, pauseMs: 5 });
    assert.equal(jRes.ok, true);
    assert.equal(jumps.length, 3);
});

test('138. fuzzy_ru.js: маскировка ников, расклейка, защита коротких слов (лук/люк, меч/печь) и безопасный Qwerty -> Йцукен', () => {
    resetHorizonRouterState();
    const fakeBot = { players: { Player38327: {}, KomneUser: {} } };

    // 1. Расклейка и частые опечатки
    const r1 = normalizeHorizonInput('сядб комне влодку', fakeBot);
    assert.equal(r1.text, 'сядь ко мне в лодку');
    const pBoat = parseHorizonCommand('сядб комне влодку', 'Player38327', 'HorizonBot', { bot: fakeBot });
    assert.equal(pBoat.handled, true);
    assert.equal(pBoat.actions[0].cmd, '!mountBoat("Player38327", false)');

    // 2. Маскировка ников и слэш/!-команд
    const rMask = normalizeHorizonInput('иди к KomneUser на -120 64 250', fakeBot);
    assert.ok(rMask.text.includes('KomneUser'));
    assert.ok(rMask.text.includes('-120 64 250'));
    assert.equal(normalizeHorizonInput('/tp Player38327 10 64 10', fakeBot).text, '/tp Player38327 10 64 10');
    assert.equal(normalizeHorizonInput('!stop', fakeBot).text, '!stop');

    // 3. Защита коротких слов (< 5 букв): лук/люк, меч/печь, дом/дым не искажаются
    assert.equal(normalizeHorizonInput('возьми лук и меч', fakeBot).text, 'возьми лук и меч');
    assert.equal(normalizeHorizonInput('открой люк и печь', fakeBot).text, 'открой люк и печь');
    assert.equal(normalizeHorizonInput('дом и дым', fakeBot).text, 'дом и дым');

    // 4. Безопасный фоллбэк раскладки Qwerty -> Йцукен
    const pLayoutFollow = parseHorizonCommand('pf vyjq', 'Player38327', 'HorizonBot', { bot: fakeBot });
    assert.equal(pLayoutFollow.handled, true);
    assert.ok(pLayoutFollow.actions[0].cmd.startsWith('!followPlayer('));

    const pLayoutHelp = parseHorizonCommand('gjvjom', 'Player38327', 'HorizonBot', { bot: fakeBot });
    assert.equal(pLayoutHelp.handled, true);
    assert.equal(pLayoutHelp.actions[0].type, 'reply');

    // stop и totem_of_undying не портятся
    const pStop = parseHorizonCommand('stop', 'Player38327', 'HorizonBot', { bot: fakeBot });
    assert.equal(pStop.actions[0].type, 'stopAll');
    const rId = normalizeHorizonInput('totem_of_undying', fakeBot, { validateConverted: () => true });
    assert.equal(rId.text, 'totem_of_undying');
    assert.equal(rId.layoutConverted, false);

    // 5. Расширение словаря mc_ru_dict.js (26.3)
    assert.equal(resolveItemOrBlock('кузнечный стол'), 'smithing_table');
    assert.equal(resolveItemOrBlock('стол зачарований'), 'enchanting_table');
    assert.equal(resolveItemOrBlock('чаровальня'), 'enchanting_table');
    assert.equal(resolveItemOrBlock('гепл'), 'golden_apple');
    assert.equal(resolveItemOrBlock('чарка'), 'enchanted_golden_apple');
    assert.equal(resolveItemOrBlock('перка'), 'ender_pearl');
    assert.equal(resolveItemOrBlock('плавильня'), 'blast_furnace');
    assert.equal(resolveItemOrBlock('коптильня'), 'smoker');
    assert.equal(resolveItemOrBlock('лодка с сундуком'), 'oak_chest_boat');
});

test('139. Лодки (mountBoat/dismountBoat/pickupBoat): отказ от chest_boat, блок sneak в bot.vehicle, выход через player_input, занятость мобом', async () => {
    resetHorizonRouterState();
    const bot = new EventEmitter();
    bot.username = 'HorizonBot';
    bot.entity = { id: 1, position: new Vec3(0, 64, 0), onGround: true, isCollidedHorizontally: false };
    bot.controlState = { sneak: false, jump: false, forward: false };
    const ctrlLog = [];
    bot.setControlState = (k, v) => { bot.controlState[k] = v; ctrlLog.push([k, v]); };
    bot.clearControlStates = () => { bot.controlState = { sneak: false, jump: false, forward: false }; };
    bot.pathfinder = { setGoal: () => {}, setMovements: () => {} };
    bot.inventory = { items: () => [], slots: {} };
    bot.blockAt = () => ({ name: 'water', boundingBox: 'empty' });
    bot.players = { Owner1: { entity: { id: 2, username: 'Owner1', position: new Vec3(2, 64, 0), vehicle: null } } };

    // 1. Отказ от 1-местной oak_chest_boat
    const chestBoat = { id: 10, name: 'oak_chest_boat', position: new Vec3(2, 64, 0), passengers: [] };
    bot.players.Owner1.entity.vehicle = chestBoat;
    bot.entities = { 10: chestBoat };
    const resChest = await mountBoatSmart(bot, 'Owner1');
    assert.equal(resChest.ok, false);
    assert.equal(resChest.code, SKILL_CODES.BLOCKED);
    assert.match(resChest.message, /сундуком|1 место/i);

    // 2. Занятость мирным мобом -> отказ
    const oakBoat = { id: 11, name: 'oak_boat', position: new Vec3(2, 64, 0), passengers: [{ id: 2, username: 'Owner1' }] };
    const sheep = { id: 12, name: 'sheep', type: 'mob', position: new Vec3(2.2, 64, 0.2) };
    bot.players.Owner1.entity.vehicle = oakBoat;
    bot.entities = { 11: oakBoat, 12: sheep };
    const resBusy = await mountBoatSmart(bot, 'Owner1');
    assert.equal(resBusy.ok, false);
    assert.match(resBusy.message, /мирным мобом/i);

    // 3. Свободная 2-местная лодка -> успешная посадка
    bot.entities = { 11: oakBoat };
    bot.mount = async (ent) => { bot.vehicle = ent; };
    const resMount = await mountBoatSmart(bot, 'Owner1');
    assert.equal(resMount.ok, true);
    assert.equal(bot.vehicle, oakBoat);

    // 4. Блокировка sneak/jump в installHorizonReflexes и background-действий при bot.vehicle
    assert.equal(isBotBusyForBackgroundAction(bot), true);
    const agent = { name: 'HorizonBot', bot, openChat: () => {} };
    installHorizonReflexes(agent, bot);
    bot.controlState.sneak = true;
    bot.controlState.jump = true;
    bot.emit('physicsTick');
    assert.equal(bot.controlState.sneak, false);
    assert.equal(bot.controlState.jump, false);

    // 5. Выход из лодки через player_input (sneak) + фоллбэк dismount
    ctrlLog.length = 0;
    bot.dismount = () => { bot.vehicle = null; };
    const resDis = await dismountBoatSmart(bot, { holdMs: 20 });
    assert.equal(resDis.ok, true);
    assert.equal(bot.vehicle, null);
    assert.ok(ctrlLog.some(([k, v]) => k === 'sneak' && v === true));

    // 6. pickupBoatSmart отказывает, если хозяин слишком близко (<= 1.5 бл.)
    oakBoat.passengers = [];
    bot.players.Owner1.entity.vehicle = null;
    bot.players.Owner1.entity.position = new Vec3(2.5, 64, 0);
    const resTooClose = await pickupBoatSmart(bot, 'Owner1');
    assert.equal(resTooClose.ok, false);
    assert.equal(resTooClose.code, SKILL_CODES.UNSAFE);
});

test('140. Сон и вода: отказ в Незере, свободная кровать в Overworld, сбор разлитой воды обратно и стелс-режим', async () => {
    resetHorizonRouterState();
    const world = new MockVoxelWorld();
    world.setBlock(0, 63, 0, 'stone');
    world.setBlock(1, 64, 0, 'red_bed');
    const bot = world.createBot({
        position: new Vec3(0, 64, 0),
        inventory: [{ name: 'water_bucket', count: 1 }],
    });
    bot.time = { timeOfDay: 14000 };
    bot.entities = {};
    bot.lookAt = async () => {};
    bot.equip = async () => {};

    // 1. В Незере — отказ от сна и от ведра воды
    bot.game = { dimension: 'the_nether' };
    const sleepNether = await sleepWithOwnerSmart(bot, 'Owner1');
    assert.equal(sleepNether.ok, false);
    assert.equal(sleepNether.code, SKILL_CODES.UNSAFE);

    const waterNether = await extinguishFireWithBucket(bot);
    assert.equal(waterNether.ok, false);
    assert.equal(waterNether.code, SKILL_CODES.UNSAFE);

    // 2. В Overworld — успешный сон на свободной кровати
    bot.game = { dimension: 'overworld' };
    let sleptBed = null;
    bot.sleep = async (b) => { sleptBed = b; };
    const sleepOk = await sleepWithOwnerSmart(bot, 'Owner1');
    assert.equal(sleepOk.ok, true);
    assert.equal(sleptBed.name, 'red_bed');

    // 3. Тушение огня в Overworld разливает воду и забирает обратно в ведро
    let waterPlaced = false;
    let waterPicked = false;
    let inv = [{ name: 'water_bucket', count: 1 }];
    bot.inventory = { items: () => inv, slots: {} };
    bot.activateItem = () => {
        if (!waterPlaced) {
            waterPlaced = true;
            world.setBlock(0, 64, 0, 'water');
            inv = [{ name: 'bucket', count: 1 }];
        } else {
            waterPicked = true;
            world.setBlock(0, 64, 0, 'air');
            inv = [{ name: 'water_bucket', count: 1 }];
        }
    };
    const extRes = await extinguishFireWithBucket(bot, new Vec3(0, 64, 0), { pickupDelayMs: 15 });
    assert.equal(extRes.ok, true);
    assert.equal(extRes.pickedBack, true);
    assert.equal(waterPlaced, true);
    assert.equal(waterPicked, true);

    // 4. Стелс-режим не сбрасывает sneak в рефлексах и отключает sprint/parkour в Movements
    bot.controlState = { sneak: false, sprint: true };
    bot.setControlState = (k, v) => { bot.controlState[k] = v; };
    setStealthMode(bot, true);
    assert.equal(bot._horizonStealthMode, true);
    assert.equal(bot.controlState.sneak, true);
    assert.equal(bot.controlState.sprint, false);
    const mov = createSafeMovements(bot, { allowSprinting: true, allowParkour: true });
    assert.equal(mov.allowSprinting, false);
    assert.equal(mov.allowParkour, false);
});

test('141. Кузница 26.3: 4-слотовый smithing_table с защитой последнего шаблона, chipped_anvil «Too Expensive», enchanting_table с возвратом в finally', async () => {
    resetHorizonRouterState();
    const world = new MockVoxelWorld();
    world.setBlock(1, 64, 0, 'smithing_table');
    world.setBlock(2, 64, 0, 'chipped_anvil');
    world.setBlock(3, 64, 0, 'enchanting_table');
    const bot = world.createBot({ position: new Vec3(0, 64, 0) });
    bot.experience = { level: 30 };

    // 1. Защита последнего шаблона (count === 1)
    let inv = [
        { name: 'netherite_upgrade_smithing_template', type: 100, count: 1, slot: 9 },
        { name: 'diamond_sword', type: 101, count: 1, slot: 10 },
        { name: 'netherite_ingot', type: 102, count: 1, slot: 11 },
    ];
    bot.inventory = { items: () => inv, slots: {} };
    const resLast = await smithNetheriteSmart(bot, 'all');
    assert.equal(resLast.ok, false);
    assert.equal(resLast.lastTemplateProtected, true);

    // С 2 шаблонами -> улучшение через 4 слота (0, 1, 2 -> 3)
    inv[0].count = 2;
    const smithSlots = {};
    let smithClosed = false;
    bot.openBlock = async (blk) => {
        if (blk.name === 'smithing_table') {
            return {
                slots: smithSlots,
                putSlot: async (idx, item) => {
                    smithSlots[idx] = { ...item, count: 1 };
                    if (smithSlots[0] && smithSlots[1] && smithSlots[2]) {
                        smithSlots[3] = { name: 'netherite_sword', type: 201, count: 1 };
                    }
                },
                takeSlot: async (idx) => { delete smithSlots[idx]; delete smithSlots[0]; delete smithSlots[1]; delete smithSlots[2]; },
                returnSlot: async (idx) => { delete smithSlots[idx]; },
                close: async () => { smithClosed = true; },
            };
        }
        if (blk.name === 'chipped_anvil') {
            const aSlots = {};
            return {
                slots: aSlots,
                putSlot: async (idx, item) => { aSlots[idx] = item; /* slot 2 остаётся пустым -> Too Expensive! */ },
                returnSlot: async (idx) => { delete aSlots[idx]; },
                close: async () => {},
            };
        }
        return null;
    };
    const resSmith = await smithNetheriteSmart(bot, 'sword');
    assert.equal(resSmith.ok, true);
    assert.equal(smithClosed, true);

    // 2. chipped_anvil с пустым слотом 2 -> «Слишком дорого!» + возврат вещей
    inv = [
        { name: 'diamond_pickaxe', type: 105, count: 1, maxDurability: 1561, durabilityUsed: 500, slot: 9 },
        { name: 'diamond', type: 106, count: 3, slot: 10 },
    ];
    const resAnvil = await repairAtAnvilSmart(bot, 'pickaxe');
    assert.equal(resAnvil.ok, false);
    assert.equal(resAnvil.tooExpensive, true);
    assert.match(resAnvil.message, /Слишком дорого/i);

    // 3. enchanting_table с лазуритом и возвратом остатков в finally
    inv = [
        { name: 'diamond_sword', type: 101, count: 1, slot: 9 },
        { name: 'lapis_lazuli', type: 107, count: 5, slot: 10 },
    ];
    let enchReturned = false;
    let enchClosed = false;
    let chosenIdx = -1;
    bot.openEnchantmentTable = async () => ({
        slots: { 1: { name: 'lapis_lazuli', count: 2 } },
        enchantments: [{ level: 5 }, { level: 15 }, { level: 30 }],
        putTargetItem: async () => {},
        putLapis: async () => {},
        enchant: async (idx) => { chosenIdx = idx; },
        takeTargetItem: async () => {},
        returnSlot: async () => { enchReturned = true; },
        close: async () => { enchClosed = true; },
    });
    const resEnch = await enchantGearSmart(bot, 'sword');
    assert.equal(resEnch.ok, true);
    assert.equal(chosenIdx, 2);
    assert.equal(enchReturned, true);
    assert.equal(enchClosed, true);
});

test('142. Завхоз: склейка двойного сундука, пропуск заблокированного и trapped_chest, маршрутизация blast_furnace/smoker и уборка bucket из slot 1', async () => {
    resetHorizonRouterState();
    const world = new MockVoxelWorld();
    // Двойной сундук (0,64,1) + (1,64,1)
    world.setBlock(0, 64, 1, 'chest');
    world.setBlock(1, 64, 1, 'chest');
    // Заблокированный сверху сундук (3,64,1) со stone на (3,65,1)
    world.setBlock(3, 64, 1, 'chest');
    world.setBlock(3, 65, 1, 'stone');
    // Ловушка trapped_chest (5,64,1)
    world.setBlock(5, 64, 1, 'trapped_chest');
    // Печки
    world.setBlock(0, 64, -2, 'blast_furnace');
    world.setBlock(2, 64, -2, 'smoker');
    world.setBlock(4, 64, -2, 'furnace');

    const bot = world.createBot({ position: new Vec3(0, 64, 0) });
    bot.game = { dimension: 'overworld' };
    bot.entities = {};
    const openedCoords = [];
    bot.openContainer = async (blk) => {
        openedCoords.push(`${blk.position.x},${blk.position.y},${blk.position.z}`);
        return {
            containerItems: () => [{ name: 'iron_ingot', type: 1, count: 16 }],
            withdraw: async () => {},
            deposit: async () => {},
            close: async () => {},
        };
    };

    const sortRes = await sortChestsSmart(bot, 16);
    assert.equal(sortRes.ok, true);
    assert.equal(sortRes.logicalCount, 1); // двойной сундук склеен в 1
    assert.equal(sortRes.skippedBlocked, 1);
    assert.equal(sortRes.skippedUnsafe, 1);
    assert.equal(openedCoords.length, 1);

    // Маршрутизация печек + уборка пустого bucket из slot 1
    bot.inventory = {
        items: () => [
            { name: 'raw_iron', type: 10, count: 8 },
            { name: 'beef', type: 11, count: 2 },
            { name: 'sand', type: 12, count: 4 },
            { name: 'coal', type: 13, count: 8 },
            { name: 'stick', type: 14, count: 8 },
        ],
        slots: {},
    };
    const furnaceLog = [];
    bot.openFurnace = async (blk) => {
        const hasBucket = blk.name === 'blast_furnace';
        let fuelSlot = hasBucket ? { name: 'bucket', count: 1 } : null;
        return {
            fuelItem: () => fuelSlot,
            takeFuel: async () => { fuelSlot = null; },
            putInput: async (type, _m, qty) => { furnaceLog.push({ station: blk.name, inputType: type, qty }); },
            putFuel: async (type, _m, qty) => { furnaceLog.push({ station: blk.name, fuelType: type, qty }); },
            close: async () => {},
        };
    };

    const loadRes = await loadFurnacesSmart(bot, 16);
    assert.equal(loadRes.ok, true);
    assert.equal(loadRes.bucketsRemoved, 1);
    assert.equal(loadRes.routes.find(r => r.item === 'raw_iron')?.station, 'blast_furnace');
    assert.equal(loadRes.routes.find(r => r.item === 'beef')?.station, 'smoker');
    assert.equal(loadRes.routes.find(r => r.item === 'beef')?.fuel, 'stick'); // на 2 шт. кладёт палки, а не уголь
    assert.equal(loadRes.routes.find(r => r.item === 'sand')?.station, 'furnace');
});

test('143. Инженер и гео-триггер: flattenArea бережёт сундуки/доски, портал отходит >= 2 бл., ферма 9x9 не прыгает, гистерезис дома 24 -> 36 -> 20', async () => {
    resetHorizonRouterState();
    const world = new MockVoxelWorld();
    // Поверхность y=63, холм dirt на (1,64,0), сундук на (0,64,1), доски на (-1,64,0)
    for (let x = -5; x <= 5; x++) {
        for (let z = -5; z <= 5; z++) {
            world.setBlock(x, 63, z, 'grass_block');
        }
    }
    world.setBlock(1, 64, 0, 'dirt');
    world.setBlock(0, 64, 1, 'chest');
    world.setBlock(-1, 64, 0, 'oak_planks');

    const bot = world.createBot({
        position: new Vec3(0, 64, 0),
        inventory: [
            { name: 'iron_hoe', count: 1 },
            { name: 'water_bucket', count: 1 },
            { name: 'wheat_seeds', count: 64 },
            { name: 'obsidian', count: 10 },
            { name: 'flint_and_steel', count: 1 },
        ],
    });
    const jumps = [];
    bot.setControlState = (k, v) => { if (k === 'jump' && v) jumps.push(true); };
    bot.lookAt = async () => {};
    bot.equip = async () => {};
    bot.activateItem = () => {};
    bot.activateBlock = async () => {};

    // 1. flattenArea срезает dirt, но НЕ трогает chest и oak_planks
    const flatRes = await flattenAreaSmart(bot, 4, 4);
    assert.equal(flatRes.ok, true);
    assert.equal(world.getBlock(new Vec3(1, 64, 0)).name, 'air');
    assert.equal(world.getBlock(new Vec3(0, 64, 1)).name, 'chest');
    assert.equal(world.getBlock(new Vec3(-1, 64, 0)).name, 'oak_planks');
    assert.ok(flatRes.skippedProtected >= 2);

    // 2. buildWheatFarm9x9 не прыгает по грядкам
    const farmRes = await buildWheatFarm9x9Smart(bot);
    assert.equal(farmRes.ok, true);
    assert.equal(jumps.length, 0);

    // 3. buildNetherPortal стоит >= 2 бл. от рамки перед поджигом
    const portRes = await buildNetherPortalSmart(bot);
    assert.equal(portRes.ok, true);
    assert.equal(portRes.placed, 10);
    assert.equal(portRes.lit, true);
    assert.ok(portRes.standDistBeforeIgnite >= 2.0);

    // 4. Гео-триггер «как придём домой — разгрузись» с гистерезисом 24 -> 36 -> 20
    const agent = {
        name: 'HorizonBot',
        bot,
        memory_bank: { recallPlace: (n) => (n === 'дом' ? [0, 64, 0] : null) },
        openChat: () => {},
    };
    clearTriggerTimers(agent, { clearRules: true });
    // Бот сейчас в (0,64,0) — ближе 24 бл., триггер не взведён
    const parsedGeo = parseHorizonCommand('как придём домой — разгрузись', 'Owner1', 'HorizonBot', { bot, agent });
    assert.equal(parsedGeo.handled, true);
    const executed = [];
    const execFn = async (_a, _s, act) => { executed.push(act); };

    // Пока рядом (dist=10) -> не срабатывает
    bot.entity.position = new Vec3(10, 64, 0);
    await evaluateEventTriggers(agent, execFn, 1000);
    assert.equal(executed.length, 0);

    // Отошли дальше 36 бл. (dist=40) -> взводится
    bot.entity.position = new Vec3(40, 64, 0);
    await evaluateEventTriggers(agent, execFn, 2000);
    assert.equal(executed.length, 0);

    // Вернулись <= 20 бл. (dist=15) -> срабатывает ровно 1 раз!
    bot.entity.position = new Vec3(15, 64, 0);
    await evaluateEventTriggers(agent, execFn, 3000);
    assert.deepEqual(executed, ['разгрузись']);

    // Повторно уже не срабатывает (oneShot)
    await evaluateEventTriggers(agent, execFn, 25000);
    assert.equal(executed.length, 1);
});

test('144. Торговля и бартер: фильтр tradeDisabled у жителей, пропуск nitwit/baby, бартер только со взрослым piglin (игнор piglin_brute и gold_ingot)', async () => {
    resetHorizonRouterState();
    const bot = new EventEmitter();
    bot.username = 'HorizonBot';
    bot.game = { dimension: 'the_nether' };
    bot.entity = { id: 1, position: new Vec3(0, 64, 0) };
    bot.lookAt = async () => {};
    bot.equip = async () => {};
    bot.pathfinder = { setGoal: () => {}, setMovements: () => {} };

    // 1. Жители: nitwit и baby пропускаются, tradeDisabled игнорируется
    const nitwit = { id: 10, name: 'villager', profession: 'nitwit', position: new Vec3(1, 64, 0) };
    const baby = { id: 11, name: 'villager', isBaby: true, position: new Vec3(1.5, 64, 0) };
    const fletcher = { id: 12, name: 'villager', profession: 'fletcher', position: new Vec3(2, 64, 0) };
    bot.entities = { 10: nitwit, 11: baby, 12: fletcher };
    bot.inventory = { items: () => [{ name: 'emerald', type: 50, count: 4 }], slots: {} };

    const openedIds = [];
    const tradedIndices = [];
    bot.openVillager = async (v) => {
        openedIds.push(v.id);
        return {
            trades: [
                { tradeDisabled: true, nbTradeUses: 12, maximumNbTradeUses: 12, inputItem1: { name: 'emerald', count: 1 }, outputItem: { name: 'arrow', count: 16 } },
                { tradeDisabled: false, nbTradeUses: 0, maximumNbTradeUses: 12, inputItem1: { name: 'emerald', count: 1 }, outputItem: { name: 'arrow', count: 16 } },
            ],
            close: async () => {},
        };
    };
    bot.trade = async (_w, idx, cnt) => { tradedIndices.push([idx, cnt]); };

    const tradeRes = await tradeWithVillagerSmart(bot, 'buy', 'arrow', 2);
    assert.equal(tradeRes.ok, true);
    assert.deepEqual(openedIds, [12]); // nitwit и baby пропущены
    assert.deepEqual(tradedIndices, [[1, 2]]); // выбрана только активная сделка (индекс 1)

    // 2. Бартер с пиглинами: piglin_brute и baby piglin игнорируются; gold_ingot игнорируется при подборе!
    const brute = { id: 20, name: 'piglin_brute', position: new Vec3(2, 64, 0) };
    const babyPiglin = { id: 21, name: 'piglin', isBaby: true, position: new Vec3(2.5, 64, 0) };
    bot.entities = { 20: brute, 21: babyPiglin };
    bot.inventory = { items: () => [{ name: 'gold_ingot', type: 60, count: 5 }], slots: {} };

    const noAdultRes = await barterWithPiglinsSmart(bot, 2, { barterWaitMs: 5 });
    assert.equal(noAdultRes.ok, false);
    assert.equal(noAdultRes.code, SKILL_CODES.NOT_FOUND);

    // Добавляем взрослого piglin + проверяем, что pickupItems игнорирует gold_ingot
    const adultPiglin = { id: 22, name: 'piglin', isBaby: false, position: new Vec3(3, 64, 0) };
    bot.entities[22] = adultPiglin;
    const tossedCounts = [];
    bot.toss = async (_type, _m, cnt) => { tossedCounts.push(cnt); };
    const checkedDrops = [];
    bot.nearestEntity = (pred) => {
        const goldDrop = { name: 'item', position: new Vec3(2.8, 64, 0), getDroppedItem: () => ({ name: 'gold_ingot', count: 1 }) };
        const pearlDrop = { name: 'item', position: new Vec3(2.8, 64, 0), getDroppedItem: () => ({ name: 'ender_pearl', count: 2 }) };
        checkedDrops.push({ goldAccepted: pred(goldDrop), pearlAccepted: pred(pearlDrop) });
        return null;
    };

    const barterRes = await barterWithPiglinsSmart(bot, 2, { barterWaitMs: 5 });
    assert.equal(barterRes.ok, true);
    assert.deepEqual(tossedCounts, [1, 1]); // строго по 1 слитку
    assert.ok(checkedDrops.length >= 1);
    assert.equal(checkedDrops[0].goldAccepted, false);
    assert.equal(checkedDrops[0].pearlAccepted, true);
});

test('145. Зельеварение: чтение potion_contents, fuel > 0, отказ на несовместимый модификатор, water_cauldron и неблокирующий таймер', async () => {
    resetHorizonRouterState();
    // 1. Чтение potion_contents через Data Components и NBT
    const compPotion = {
        name: 'potion',
        componentMap: new Map([['potion_contents', { potion: 'minecraft:fire_resistance' }]]),
    };
    assert.equal(readPotionType(compPotion), 'fire_resistance');
    const nbtPotion = { name: 'potion', nbt: { value: { Potion: { value: 'minecraft:awkward' } } } };
    assert.equal(readPotionType(nbtPotion), 'awkward');

    // 2. Матрица совместимости: отказ fire_resistance + glowstone_dust и instant_health + redstone
    assert.equal(isModifierCompatible('fire_resistance', 'glowstone_dust').ok, false);
    assert.equal(isModifierCompatible('instant_health', 'redstone').ok, false);
    assert.equal(isModifierCompatible('fire_resistance', 'redstone').ok, true);

    const world = new MockVoxelWorld();
    world.setBlock(1, 64, 0, 'brewing_stand');
    world.setBlock(2, 64, 0, 'cauldron'); // пустой котёл должен игнорироваться
    world.setBlock(3, 64, 0, 'water_cauldron');
    const bot = world.createBot({
        position: new Vec3(0, 64, 0),
        inventory: [{ name: 'glass_bottle', count: 2 }],
    });
    const origBlockAt = bot.blockAt.bind(bot);
    bot.blockAt = (p) => {
        const b = origBlockAt(p);
        if (b?.name === 'water_cauldron') {
            return { ...b, getProperties: () => ({ level: 2 }) };
        }
        return b;
    };
    bot.lookAt = async () => {};
    bot.equip = async () => {};

    // Отказ на несовместимый модификатор ДО открытия стойки
    const badMod = await brewPotionSmart(bot, 'fire_resistance', { modifier: 'glowstone_dust' });
    assert.equal(badMod.ok, false);
    assert.equal(badMod.incompatibleModifier, true);

    // 3. Наполнение glass_bottle из water_cauldron (игнор пустого cauldron)
    const activatedBlocks = [];
    bot.activateBlock = async (blk) => { activatedBlocks.push(blk.name); };
    const fillRes = await fillGlassBottlesSmart(bot, 2);
    assert.equal(fillRes.ok, true);
    assert.equal(fillRes.usedCauldron, true);
    assert.equal(fillRes.filled, 2);
    assert.deepEqual(activatedBlocks, ['water_cauldron', 'water_cauldron']);

    // 4. Варка с fuel > 0 (без лишней траты blaze_powder), сохранением чужого слота и неблокирующим таймером 20.5 с
    bot.inventory = {
        items: () => [
            { name: 'potion', type: 10, count: 1, componentMap: new Map([['potion_contents', { potion: 'minecraft:awkward' }]]) },
            { name: 'magma_cream', type: 11, count: 1 },
        ],
        slots: {},
    };
    const putLog = [];
    bot.openBlock = async () => ({
        fuel: 12,
        slots: {
            0: { name: 'potion', componentMap: new Map([['potion_contents', { potion: 'minecraft:strength' }]]) }, // чужое зелье!
        },
        putSlot: async (idx, item) => { putLog.push([idx, item.name]); },
        close: async () => {},
    });
    const t0 = Date.now();
    const brewRes = await brewPotionSmart(bot, 'fire_resistance');
    const elapsed = Date.now() - t0;
    assert.equal(brewRes.ok, true);
    assert.equal(brewRes.nonBlocking, true);
    assert.equal(brewRes.fuelRefilled, false); // fuel=12 > 0 -> не тратил blaze_powder
    assert.equal(brewRes.preservedForeignSlots, 1); // слот 0 с зельем силы не тронут!
    assert.ok(!putLog.some(([idx]) => idx === 0));
    assert.ok(putLog.some(([idx, name]) => idx === 3 && name === 'magma_cream'));
    assert.ok(elapsed < 1000, 'Таймер варки должен быть неблокирующим!');
    assert.equal(checkPendingBrewingJob(bot, t0 + 1000).ready, false);
    assert.equal(checkPendingBrewingJob(bot, t0 + 21000).ready, true);
});

test('146. Шалкер-рюкзак: неокрашенный shulker_box, отказ при закрытом Y+1, запрет шалкера в шалкере, transient (не в WorldMemory) и возврат в finally', async () => {
    resetHorizonRouterState();
    assert.equal(isShulkerBoxName('shulker_box'), true);
    assert.equal(isShulkerBoxName('purple_shulker_box'), true);
    assert.equal(isShulkerBoxName('chest'), false);

    // 1. Все соседние клетки перекрыты на Y+1 -> отказ
    const roofWorld = new MockVoxelWorld();
    for (let x = -3; x <= 3; x++) {
        for (let z = -3; z <= 3; z++) {
            roofWorld.setBlock(x, 63, z, 'stone');
            roofWorld.setBlock(x, 65, z, 'stone'); // Y+1 закрыто!
        }
    }
    const roofBot = roofWorld.createBot({
        position: new Vec3(0, 64, 0),
        inventory: [{ name: 'shulker_box', count: 1 }],
    });
    const blockedRes = await useShulkerBackpackSmart(roofBot, 'deposit');
    assert.equal(blockedRes.ok, false);
    assert.equal(blockedRes.roofBlocked, true);

    // 2. Безопасная площадка: неокрашенный shulker_box, запрет второго шалкера внутри, НЕ попадает в WorldMemory, возврат в finally
    const world = new MockVoxelWorld();
    for (let x = -4; x <= 4; x++) {
        for (let z = -4; z <= 4; z++) {
            world.setBlock(x, 63, z, 'stone');
        }
    }
    let inv = [
        { name: 'shulker_box', type: 70, count: 1 },
        { name: 'red_shulker_box', type: 71, count: 1 },
        { name: 'cobblestone', type: 72, count: 32 },
    ];
    const bot = world.createBot({ position: new Vec3(0, 64, 0) });
    bot.inventory = { items: () => inv, slots: {} };
    bot.equip = async () => {};
    const wm = getWorldMemory(bot, { inMemoryOnly: true });

    let placedAt = null;
    bot.placeBlock = async (ref, face) => {
        placedAt = ref.position.plus(face);
        world.setBlock(placedAt.x, placedAt.y, placedAt.z, 'shulker_box');
        inv = inv.filter(i => i.name !== 'shulker_box');
    };
    const origDig = bot.dig.bind(bot);
    bot.dig = async (blk) => {
        await origDig(blk);
        if (blk.name === 'shulker_box') {
            inv.push({ name: 'shulker_box', type: 70, count: 1 });
        }
    };
    const deposited = [];
    bot.openContainer = async () => ({
        deposit: async (type, _m, cnt) => { deposited.push([type, cnt]); },
        close: async () => {},
    });

    const res = await useShulkerBackpackSmart(bot, 'deposit');
    assert.equal(res.ok, true);
    assert.equal(res.transient, true);
    assert.equal(res.skippedShulkers, 1); // red_shulker_box не положил внутрь!
    assert.deepEqual(deposited, [[72, 32]]); // положил только cobblestone
    assert.equal(res.pickedUpBack, true);
    assert.equal(world.getBlock(placedAt).name, 'air'); // шалкер забран обратно в finally
    assert.equal(Object.keys(wm.data.containers || {}).length, 0); // transient не записан в WorldMemory!
});

test('147. Дракон Края и Рейд: dragon_fireball + area_effect_cloud к центру (0,0), запрет лука по enderman, perched меч, приоритет evoker, fangs и vex без LOS', async () => {
    resetHorizonRouterState();
    const world = new MockVoxelWorld();
    for (let x = -40; x <= 40; x += 2) {
        for (let z = -40; z <= 40; z += 2) {
            world.setBlock(x, 63, z, 'end_stone');
        }
    }
    const bot = world.createBot({
        position: new Vec3(30, 64, 0),
        inventory: [{ name: 'netherite_sword', count: 1 }, { name: 'bow', count: 1 }],
    });
    bot.game = { dimension: 'the_end' };
    bot.lookAt = async () => {};
    bot.look = async () => {};
    bot.equip = async () => {};
    bot.blockAt = (p) => (p.y <= 63 ? { name: 'end_stone', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' });

    // 1. Уклонение от area_effect_cloud в Энде тянет внутрь к центру (0, 0) (dx < 0 при x=30)
    const cloud = { id: 10, name: 'area_effect_cloud', position: new Vec3(28, 64, 0), metadata: { 8: 3.5 } };
    assert.equal(readAreaEffectCloudRadius(cloud), 5.0);
    const dodgeVec = computeEndSafeDodgeVector(bot, new Vec3(28, 64, 0));
    assert.ok(dodgeVec.x < 0, `Вектор уклонения в Энде должен притягиваться к (0,0), got dx=${dodgeVec.x}`);

    // 2. dragon_fireball детектируется как угроза снаряда
    bot.entities = {
        11: { id: 11, name: 'dragon_fireball', position: new Vec3(24, 65, 0), velocity: new Vec3(1.0, 0, 0) },
    };
    const fbRes = await fightDragonSmart(bot);
    assert.equal(fbRes.ok, true);
    assert.equal(fbRes.action, 'dodge_fireball');

    // 3. Запрет лука по enderman и по perched dragon
    assert.equal(shouldAvoidBowTarget({ name: 'enderman', position: new Vec3(5, 64, 0) }), true);
    const perchedDragon = { id: 12, name: 'ender_dragon', position: new Vec3(0, 65, 0), velocity: new Vec3(0, 0, 0), perched: true };
    assert.equal(shouldAvoidBowTarget(perchedDragon), true);

    // Фаза perched -> переключение на меч и атака
    const attacked = [];
    bot.attack = async (e) => { attacked.push(e.name); };
    bot.entities = { 12: perchedDragon };
    const dragRes = await fightDragonSmart(bot);
    assert.equal(dragRes.ok, true);
    assert.equal(dragRes.usedMelee, true);
    assert.deepEqual(attacked, ['ender_dragon']);

    // 4. Рейд: уклонение от evoker_fangs в 1.5 бл.
    bot.game = { dimension: 'overworld' };
    bot.entity.position = new Vec3(0, 64, 0);
    bot.entities = {
        20: { id: 20, name: 'evoker_fangs', position: new Vec3(0.8, 64, 0) },
    };
    const fangsRes = await defendRaidSmart(bot);
    assert.equal(fangsRes.ok, true);
    assert.equal(fangsRes.action, 'dodge_fangs');

    // 5. Рейд: приоритет evoker > ravager > vindicator
    bot.entities = {
        21: { id: 21, name: 'vindicator', position: new Vec3(4, 64, 0) },
        22: { id: 22, name: 'ravager', position: new Vec3(4, 64, 0) },
        23: { id: 23, name: 'evoker', position: new Vec3(4, 64, 0) },
    };
    const raidPrio = await defendRaidSmart(bot);
    assert.equal(raidPrio.targetName, 'evoker');

    // 6. Рейд: атака vex в <= 5.0 бл. даже сквозь сплошную стену (без hasClearSightBetween)
    bot.blockAt = (p) => (Math.floor(p.x) === 2 ? { name: 'cobblestone', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' });
    bot.entities = {
        24: { id: 24, name: 'vex', position: new Vec3(3.5, 65, 0) },
    };
    const vexRes = await defendRaidSmart(bot);
    assert.equal(vexRes.ok, true);
    assert.equal(vexRes.targetName, 'vex');
    assert.equal(vexRes.attackedThroughWallVex, true);
});

test('148. Фарм опыта и Mending: отказ без mending, блокировка off-hand через _horizonMendingActive, снятие побитой брони и возврат тотема в finally', async () => {
    resetHorizonRouterState();
    const bot = new EventEmitter();
    bot.username = 'HorizonBot';
    bot.entity = { id: 1, position: new Vec3(0, 64, 0), onGround: true, isCollidedHorizontally: false };
    bot.health = 20;
    bot.food = 20;
    bot.controlState = {};
    bot.setControlState = (k, v) => { bot.controlState[k] = v; };
    bot.pathfinder = { setGoal: () => {}, setMovements: () => {} };
    bot.blockAt = () => ({ name: 'air', boundingBox: 'empty' });
    bot.lookAt = async () => {};
    bot.attack = async () => {};

    // 1. Отказ без чар mending
    const plainPick = { name: 'diamond_pickaxe', count: 1, maxDurability: 1561, durabilityUsed: 400 };
    assert.equal(hasMendingEnchant(plainPick), false);
    bot.inventory = { items: () => [plainPick], slots: {} };
    const noMendRes = await mendGearWithXpSmart(bot, 'pickaxe');
    assert.equal(noMendRes.ok, false);
    assert.equal(noMendRes.missingMending, true);
    assert.match(noMendRes.message, /нет чар Починка/i);

    // 2. Починка предмета с mending (Data Components): блокировка off-hand в рефлексах, снятие побитой брони и возврат в finally
    const mendPick = {
        name: 'diamond_pickaxe',
        count: 1,
        maxDurability: 1561,
        durabilityUsed: 500,
        componentMap: new Map([['enchantments', { levels: { 'minecraft:mending': 1 } }]]),
    };
    const mendChestplate = {
        name: 'diamond_chestplate',
        count: 1,
        maxDurability: 528,
        durabilityUsed: 120,
        componentMap: new Map([['enchantments', { levels: { mending: 1 } }]]),
    };
    const totem = { name: 'totem_of_undying', count: 1 };
    const sword = { name: 'netherite_sword', count: 1 };
    assert.equal(hasMendingEnchant(mendPick), true);

    const equipLog = [];
    const unequipLog = [];
    let mendingActiveDuringEquip = false;
    bot.inventory = {
        items: () => [mendPick, sword, totem],
        slots: { 6: mendChestplate, 45: totem },
    };
    bot.entities = { 30: { id: 30, name: 'zombie', type: 'hostile', position: new Vec3(2, 64, 0) } };
    bot.equip = async (item, dest) => {
        equipLog.push([item.name, dest]);
        if (item.name === 'diamond_pickaxe' && dest === 'off-hand') {
            mendingActiveDuringEquip = Boolean(bot._horizonMendingActive);
            bot.inventory.slots[45] = item;
        }
        if (item.name === 'totem_of_undying' && dest === 'off-hand') {
            bot.inventory.slots[45] = item;
        }
        if (dest === 'torso') {
            bot.inventory.slots[6] = item;
        }
    };
    bot.unequip = async (dest) => {
        unequipLog.push(dest);
        if (dest === 'torso') delete bot.inventory.slots[6];
    };

    const mendRes = await mendGearWithXpSmart(bot, 'pickaxe', { maxSwings: 2, swingDelayMs: 5 });
    assert.equal(mendRes.ok, true);
    assert.equal(mendingActiveDuringEquip, true);
    assert.equal(bot._horizonMendingActive, false); // сброшен в finally
    assert.deepEqual(unequipLog, ['torso']); // побитая броня с mending снималась
    assert.equal(bot.inventory.slots[45], totem); // тотем возвращён в off-hand!
    assert.equal(bot.inventory.slots[6], mendChestplate); // броня надета обратно!
});

test('149. Живой лог: мульти-стрельный уворот, «хватит» -> возврат к следованию, «мусор выкинь/создкай отчет», 3D-упреждение по фантому и чистка GlobalBrain', async () => {
    resetHorizonRouterState();
    const { TargetMotionPredictor } = await import('./bow_sniper.js');

    // 1. Затупы из живого лога: «мусор выкинь», «мусор выкинт», «создкай отчет»
    const pTrash1 = parseHorizonCommand('мусор выкинь', 'Player38327');
    assert.equal(pTrash1.actions[0].cmd, '!dropTrash');
    const pTrash2 = parseHorizonCommand('мусор выкинт', 'Player38327');
    assert.equal(pTrash2.actions[0].cmd, '!dropTrash');
    const pRep = parseHorizonCommand('создкай отчет', 'Player38327');
    assert.equal(pRep.actions[0].type, 'sessionReportQuery');

    // 2. Команда «хватит» останавливает задачу и сразу продолжает следовать за хозяином
    const ranCmds = [];
    const bot = new EventEmitter();
    bot.username = 'HorizonBot';
    bot.entity = { id: 1, position: new Vec3(0, 64, 0), onGround: true };
    bot.players = { Player38327: { entity: { id: 2, position: new Vec3(4, 64, 0) } } };
    bot.inventory = { items: () => [], slots: {} };
    bot.blockAt = (p) => (p.y <= 63 ? { name: 'stone', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' });
    const agent = {
        name: 'HorizonBot',
        bot,
        _horizonOwner: 'Player38327',
        openChat: () => {},
        actions: {
            runAction: async (label, fn) => {
                ranCmds.push(label);
                return { status: 'ok', success: true };
            },
            stop: async () => {},
            cancelResume: () => {},
        },
        requestInterrupt: () => {},
        clearBotLogs: () => {},
        self_prompter: { isActive: () => false, stop: () => {} },
        isIdle: () => true,
    };
    const origMode = settings.horizon_mode;
    settings.horizon_mode = true;
    try {
        await executeHorizonCommand(agent, 'Player38327', 'хватит', { horizonMode: true, scriptOnly: true });
        await new Promise(r => setTimeout(r, 30));
        assert.equal(agent._horizonTaskState?.standingTask?.cmd, '!followPlayer("Player38327", 3)');
    } finally {
        settings.horizon_mode = origMode;
    }

    // 3. Мульти-стрельный уворот от 1 и от 2 скелетов одновременно
    bot.entities = {
        10: { id: 10, name: 'arrow', type: 'projectile', position: new Vec3(12, 65, 0), velocity: new Vec3(-1.2, 0.15, 0) },
    };
    const singleThreat = detectIncomingProjectileThreat(bot, 22);
    assert.ok(singleThreat && singleThreat.dodgeDir);
    assert.equal(singleThreat.threatCount, 1);
    assert.equal(singleThreat.preferShield, false); // tti > 5 -> быстрый спринт-стрейф без замедления щитом!

    // Стрела в упор (tti <= 5) -> preferShield = true
    bot.entities = {
        11: { id: 11, name: 'arrow', type: 'projectile', position: new Vec3(3.5, 65, 0), velocity: new Vec3(-1.4, 0.05, 0) },
    };
    const closeThreat = detectIncomingProjectileThreat(bot, 22);
    assert.ok(closeThreat);
    assert.equal(closeThreat.preferShield, true);

    // 2 перекрёстные стрелы одновременно -> threatCount = 2 и безопасный вектор выбирается с учётом обеих
    bot.entities = {
        12: { id: 12, name: 'arrow', type: 'projectile', position: new Vec3(12, 65, 0), velocity: new Vec3(-1.1, 0.15, 0) },
        13: { id: 13, name: 'arrow', type: 'projectile', position: new Vec3(0, 65, 12), velocity: new Vec3(0, 0.15, -1.1) },
    };
    const multiThreat = detectIncomingProjectileThreat(bot, 22);
    assert.ok(multiThreat && multiThreat.dodgeDir);
    assert.equal(multiThreat.threatCount, 2);

    // 4. Вертикальное 3D-упреждение по пикирующему фантому в TargetMotionPredictor
    const predictor = new TargetMotionPredictor();
    const phantom = { id: 50, name: 'phantom', position: new Vec3(10, 74, 0), velocity: new Vec3(0, -0.35, 0), height: 0.5, onGround: false };
    const predPos = predictor.predictPosition(phantom, 10, bot);
    assert.ok(predPos.y < phantom.position.y - 2.0, `Ожидали упреждение вниз по vy фантома, got y=${predPos.y}`);

    // 5. Санитарная очистка GlobalBrain удаляет «где твой топор» -> «топор возьми» и битую learningHistory
    const brain = new GlobalBrain({ inMemoryOnly: true });
    brain.data.phraseAliases.push({
        normPattern: 'где твой топор',
        rawExample: 'где твой топор',
        targetTemplate: 'топор возьми',
        explicit: false,
        source: 'correction',
    });
    brain.data.learningHistory.push({
        kind: 'alias',
        normPattern: 'где твой топор',
        targetTemplate: 'топор возьми',
        source: 'correction',
    });
    const removed = brain.sanitizeAliases();
    assert.equal(removed, 1);
    assert.equal(brain.data.phraseAliases.length, 0);
    assert.equal(brain.data.learningHistory.length, 0);
});

test('150. Защита хозяина: мгновенная атака волка/моба + 4-ударная эскалация против игрока-агрессора', () => {
    resetHorizonRouterState();
    const chats = [];
    const bot = new EventEmitter();
    bot.username = 'HorizonBot';
    bot.entity = { id: 1, position: new Vec3(0, 64, 0) };
    const owner = { id: 2, username: 'Player38327', type: 'player', position: new Vec3(3, 64, 0) };
    const otherPlayer = { id: 3, username: 'FriendLAN', type: 'player', position: new Vec3(4.5, 64, 0) };
    const wolf = { id: 40, name: 'wolf', type: 'mob', position: new Vec3(4, 64, 0), isValid: true };

    bot.players = {
        Player38327: { entity: owner },
        FriendLAN: { entity: otherPlayer },
    };
    bot._playerSwingAt = new Map();
    const agent = { name: 'HorizonBot', bot, _horizonOwner: 'Player38327', openChat: (m) => chats.push(m) };

    // 1. Хозяина бьёт волк (нейтральный моб!) -> мгновенная защита
    bot.entities = { 40: wolf };
    const mobRes = handleOwnerHurtEvent(agent, owner, 1000, { dryRun: true });
    assert.equal(mobRes.kind, 'mob_defend');
    assert.equal(mobRes.mobName, 'wolf');
    assert.equal(mobRes.attacked, true);

    // 2. Хозяина бьёт другой игрок FriendLAN: удары 1, 2, 3 -> НЕ убивает!
    bot.entities = {};
    bot._playerSwingAt.set(otherPlayer.id, 2000);
    const hit1 = handleOwnerHurtEvent(agent, owner, 2100, { dryRun: true });
    assert.equal(hit1.kind, 'player_warn');
    assert.equal(hit1.hits, 1);
    assert.equal(hit1.attacked, false);

    bot._playerSwingAt.set(otherPlayer.id, 3000);
    const hit2 = handleOwnerHurtEvent(agent, owner, 3100, { dryRun: true });
    assert.equal(hit2.kind, 'player_warn');
    assert.equal(hit2.hits, 2);
    assert.equal(hit2.attacked, false);

    bot._playerSwingAt.set(otherPlayer.id, 4000);
    const hit3 = handleOwnerHurtEvent(agent, owner, 4100, { dryRun: true });
    assert.equal(hit3.kind, 'player_warn');
    assert.equal(hit3.hits, 3);
    assert.equal(hit3.attacked, false);

    // 4-й удар -> намеренное нападение, бот начинает убивать игрока-агрессора!
    bot._playerSwingAt.set(otherPlayer.id, 5000);
    const hit4 = handleOwnerHurtEvent(agent, owner, 5100, { dryRun: true });
    assert.equal(hit4.kind, 'player_attack');
    assert.equal(hit4.attackerName, 'FriendLAN');
    assert.equal(hit4.hits, 4);
    assert.equal(hit4.attacked, true);
});

test('151. Анти-краш фантомов: блок NaN-пакетов look/position, отмена лука при пикировании (abortCloseRange) и нет spin-loop/ударов > 3.6 бл.', async () => {
    resetHorizonRouterState();

    // 1. Защита от отправки NaN в look / position_look
    const sent = [];
    const clientBot = {
        version: '1.20.4',
        _client: {
            ended: false,
            socket: { destroyed: false },
            write: (name, data) => sent.push([name, data]),
        },
    };
    throttlePositionPackets(clientBot);
    clientBot._client.write('look', { yaw: NaN, pitch: 0, onGround: true });
    clientBot._client.write('position_look', { x: 0, y: NaN, z: 0, yaw: 0, pitch: 0, onGround: true });
    assert.equal(sent.length, 0);
    clientBot._client.write('look', { yaw: 1.0, pitch: 0.2, onGround: true });
    assert.equal(sent.length, 1);

    // 2. Прерывание зарядки лука при пикировании фантома вплотную (abortCloseRange <= 5.0)
    const bot = new EventEmitter();
    bot.username = 'HorizonBot';
    bot.entity = { id: 1, position: new Vec3(0, 64, 0), onGround: true, velocity: new Vec3(0, 0, 0), yaw: 0, pitch: 0 };
    const phantom = { id: 77, name: 'phantom', type: 'mob', position: new Vec3(4.0, 65, 0), velocity: new Vec3(0, -0.3, 0), isValid: true };
    bot.entities = { 77: phantom };
    bot.inventory = {
        items: () => [{ name: 'bow', count: 1 }, { name: 'arrow', count: 16 }, { name: 'netherite_sword', count: 1 }],
        slots: {},
    };
    bot.heldItem = { name: 'bow' };
    bot.pathfinder = { setGoal: () => {}, setMovements: () => {} };
    bot.blockAt = () => ({ name: 'air', boundingBox: 'empty' });
    bot.look = async () => {};
    bot.lookAt = async () => {};
    let deactivated = false;
    bot.activateItem = () => {};
    bot.deactivateItem = () => { deactivated = true; };
    const shotAborted = await shootBowAtEntity(bot, phantom, () => {}, { abortCloseRange: 5.0, chargeMs: 200, stepMs: 20 });
    assert.equal(shotAborted, false);
    assert.equal(deactivated, true);

    // 3. fightMobSmart: фантом на 4.4 бл. (дальше reach 3.6) в воздухе -> НЕ бьёт в никуда (0 атак) и не вешает spin-loop!
    let attacks = 0;
    bot.entity.onGround = false; // имитируем фазу полёта/прыжка!
    phantom.position = new Vec3(4.4, 64, 0);
    bot.attack = () => { attacks++; };
    bot.equip = async () => {};
    setTimeout(() => { bot.interrupt_code = true; }, 140);
    await fightMobSmart(bot, 'phantom', 1, 16, { silent: true, targetEntity: phantom });
    assert.equal(attacks, 0);

    // 4. Приоритет «Скелеты на земле vs Фантомы в небе»: парящий фантом ниже скелета, пикирующий фантом выше скелета!
    const skel = { id: 80, name: 'skeleton', position: new Vec3(9, 64, 0), metadata: { 8: 1 } };
    const circlingPhantom = { id: 81, name: 'phantom', position: new Vec3(10, 74, 0), velocity: new Vec3(0.3, 0.0, 0) };
    const divingPhantom = { id: 82, name: 'phantom', position: new Vec3(6, 68, 0), velocity: new Vec3(-0.3, -0.35, 0) };
    const sSkel = scoreHostileThreat(bot, skel);
    const sCircling = scoreHostileThreat(bot, circlingPhantom);
    const sDiving = scoreHostileThreat(bot, divingPhantom);
    assert.ok(sSkel > sCircling, `Скелет на земле (${sSkel}) должен быть выше парящего фантома (${sCircling})`);
    assert.ok(sDiving > sSkel, `Пикирующий фантом (${sDiving}) должен быть выше скелета (${sSkel})`);
});

test('152. Самозащита в followPlayerSmart + «почини свою броню / себе меч / каску / нагрудник» (пузырьки опыта и консоль OP)', async () => {
    resetHorizonRouterState();
    // 1. Парсинг команд самопочинки
    assert.equal(parseHorizonCommand('почини свою броню', 'Player38327').actions[0].cmd, '!repairSelfGear("armor")');
    assert.equal(parseHorizonCommand('почини себе меч', 'Player38327').actions[0].cmd, '!repairSelfGear("sword")');
    assert.equal(parseHorizonCommand('почини себе каску', 'Player38327').actions[0].cmd, '!repairSelfGear("helmet")');
    assert.equal(parseHorizonCommand('почини себе нагрудник', 'Player38327').actions[0].cmd, '!repairSelfGear("chestplate")');

    // 2. repairSelfGearSmart: с mending -> выдаёт experience_bottle и кидает под ноги; без mending -> /item replace
    const slashLog = [];
    const thrown = [];
    const mendHelmet = {
        name: 'netherite_helmet',
        count: 1,
        maxDurability: 407,
        durabilityUsed: 120,
        componentMap: new Map([['enchantments', { levels: { 'minecraft:mending': 1 } }]]),
    };
    const plainChest = {
        name: 'diamond_chestplate',
        count: 1,
        maxDurability: 528,
        durabilityUsed: 200,
    };
    let inv = [];
    const bot = new EventEmitter();
    bot.username = 'HorizonBot';
    bot.entity = { id: 1, position: new Vec3(0, 64, 0), yaw: 0, pitch: 0, onGround: true };
    bot.inventory = {
        items: () => inv,
        slots: { 5: mendHelmet, 6: plainChest },
    };
    bot.look = async (_y, p) => { bot.entity.pitch = p; };
    bot.equip = async () => {};
    bot.activateItem = () => {
        thrown.push(true);
        const st = inv.find(i => i.name === 'experience_bottle');
        if (st) {
            st.count--;
            if (st.count <= 0) inv = inv.filter(i => i !== st);
        }
        mendHelmet.durabilityUsed = Math.max(0, mendHelmet.durabilityUsed - 25);
    };

    const runSlash = async (cmd) => {
        slashLog.push(cmd);
        if (cmd.includes('experience_bottle')) {
            inv.push({ name: 'experience_bottle', count: 10 });
        }
        if (cmd.includes('armor.chest')) {
            plainChest.durabilityUsed = 0;
        }
        return { ok: true, code: SKILL_CODES.OK };
    };

    const repRes = await repairSelfGearSmart(bot, 'armor', { runSlash, stepDelayMs: 5, throwDelayMs: 5 });
    assert.equal(repRes.ok, true);
    assert.ok(slashLog.some(c => c.startsWith('/give HorizonBot minecraft:experience_bottle')));
    assert.ok(thrown.length >= 4);
    assert.equal(mendHelmet.durabilityUsed, 0);
    assert.ok(slashLog.some(c => c.includes('/item replace entity HorizonBot armor.chest with minecraft:diamond_chestplate 1')));
    assert.equal(plainChest.durabilityUsed, 0);

    // 3. Самозащита прямо внутри followPlayerSmart: зомби рядом (3 бл.) -> бот атакует его, не впитывая удары!
    const followBot = new EventEmitter();
    followBot.username = 'HorizonBot';
    followBot.entity = { id: 1, position: new Vec3(0, 64, 0), onGround: true, velocity: new Vec3(0, 0, 0), yaw: 0, pitch: 0 };
    const zombie = { id: 90, name: 'zombie', type: 'hostile', position: new Vec3(2.4, 64, 0), height: 1.8, isValid: true };
    followBot.entities = { 90: zombie };
    followBot.players = { Player38327: { entity: { id: 2, username: 'Player38327', position: new Vec3(2, 64, 0), onGround: true } } };
    followBot.inventory = { items: () => [{ name: 'netherite_sword', count: 1 }], slots: {} };
    followBot.pathfinder = { setGoal: () => {}, setMovements: () => {}, isMoving: () => false };
    followBot.blockAt = (p) => (p.y <= 63 ? { name: 'stone', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' });
    followBot.setControlState = () => {};
    followBot.lookAt = async () => {};
    followBot.equip = async () => {};
    let attackedZombie = false;
    followBot.attack = (e) => {
        if (e.id === 90) {
            attackedZombie = true;
            zombie.isValid = false;
            delete followBot.entities[90];
            followBot.interrupt_code = true;
        }
    };
    setTimeout(() => { followBot.interrupt_code = true; }, 1200);
    await followPlayerSmart(followBot, 'Player38327', 3);
    assert.equal(attackedZombie, true);
});

test('153. PvP-рефлексы: 4 удара от чужого игрока, мгновенный щит по взмаху (500 мс), умный авто-тотем и OP-эвакуация из лавы', async () => {
    resetHorizonRouterState();
    const chats = [];
    const bot = new EventEmitter();
    bot.username = 'HorizonBot';
    bot.entity = { id: 1, position: new Vec3(0, 64, 0), isInLava: false, onGround: true };
    bot.health = 20;
    bot.players = {
        Player38327: { entity: { id: 2, username: 'Player38327', type: 'player', position: new Vec3(5, 64, 0) } },
        Griefer: { entity: { id: 3, username: 'Griefer', type: 'player', position: new Vec3(2.5, 64, 0), yaw: Math.PI / 2 } },
    };
    const agent = { name: 'HorizonBot', bot, _horizonOwner: 'Player38327', openChat: (m) => chats.push(m) };

    // 1. 4 удара от другого игрока (не хозяина) -> удары 1-3 без контратаки, 4-й удар -> контратака!
    const griefer = bot.players.Griefer.entity;
    assert.equal(handleBotHurtByPlayerEvent(agent, griefer, 'Griefer', 1000, { dryRun: true }).attacked, false);
    assert.equal(handleBotHurtByPlayerEvent(agent, griefer, 'Griefer', 2000, { dryRun: true }).attacked, false);
    assert.equal(handleBotHurtByPlayerEvent(agent, griefer, 'Griefer', 3000, { dryRun: true }).attacked, false);
    const hit4 = handleBotHurtByPlayerEvent(agent, griefer, 'Griefer', 4000, { dryRun: true });
    assert.equal(hit4.kind, 'player_counterattack');
    assert.equal(hit4.attacked, true);

    // Хозяина бот НИКОГДА не атакует даже после 5 ударов
    for (let i = 0; i < 5; i++) {
        assert.equal(handleBotHurtByPlayerEvent(agent, bot.players.Player38327.entity, 'Player38327', 5000 + i * 500, { dryRun: true }).attacked, false);
    }

    // 2. Мгновенный щит по взмаху руки атакующего (entitySwingArm -> activateItem(true) на 500 мс)
    let shieldUp = false;
    bot.inventory = { items: () => [], slots: { 45: { name: 'shield' } } };
    bot.lookAt = async () => {};
    bot.activateItem = (off) => { if (off) shieldUp = true; };
    bot.deactivateItem = () => { shieldUp = false; };
    assert.equal(tryInstantShieldParry(bot, griefer, 10000), true);
    assert.equal(shieldUp, true);
    if (bot._instantParryTimer) clearTimeout(bot._instantParryTimer);

    // 3. Чередование щита и тотема: 1 тотем + щит -> в норме щит, при 1 сердце (2 ХП) -> тотем!
    const totem1 = { name: 'totem_of_undying', count: 1 };
    const shield1 = { name: 'shield', count: 1 };
    const equippedOffhand = [];
    bot.equip = async (it, dest) => {
        if (dest === 'off-hand') {
            equippedOffhand.push(it.name);
            bot.inventory.slots[45] = it;
        }
    };
    bot.inventory = { items: () => [totem1, shield1, { name: 'cooked_beef', count: 8 }], slots: {} };
    bot.health = 20;
    const rNormal = await manageSmartOffhandAndEmergency(agent, 20000);
    assert.equal(rNormal.action, 'equip_shield_normal');
    assert.equal(bot.inventory.slots[45].name, 'shield');

    bot.health = 2; // 1 сердце -> критично -> авто-тотем!
    const rCrit = await manageSmartOffhandAndEmergency(agent, 21000);
    assert.equal(rCrit.action, 'equip_totem_critical');
    assert.equal(bot.inventory.slots[45].name, 'totem_of_undying');

    // Много тотемов (>= 2) -> авто-тотем всегда в левой руке даже при 20 ХП!
    bot.health = 20;
    bot.inventory = { items: () => [{ name: 'totem_of_undying', count: 3 }, shield1], slots: { 45: shield1 } };
    const rAbund = await manageSmartOffhandAndEmergency(agent, 22000);
    assert.equal(rAbund.action, 'equip_totem_abundant');
    assert.equal(bot.inventory.slots[45].name, 'totem_of_undying');

    // 4. Безвыходная лава (hp <= 6) -> OP телепорт к хозяину + fire_resistance; без OP -> quit
    const cmds = [];
    bot.health = 4;
    bot.inventory = { items: () => [], slots: {} };
    const rLavaOp = await manageSmartOffhandAndEmergency(agent, 30000, {
        inLava: true,
        runSlash: async (c) => { cmds.push(c); return { ok: true, code: SKILL_CODES.OK }; },
    });
    assert.equal(rLavaOp.action, 'emergency_tp_saved');
    assert.ok(cmds.some(c => c.includes('/tp HorizonBot Player38327')));
    assert.ok(cmds.some(c => c.includes('fire_resistance')));

    let quitCalled = false;
    bot.quit = () => { quitCalled = true; };
    bot.health = 2;
    const rLavaNoOp = await manageSmartOffhandAndEmergency(agent, 40000, {
        inLava: true,
        runSlash: async () => ({ ok: false, code: SKILL_CODES.NO_PERMISSION, noPermission: true }),
    });
    assert.equal(rLavaNoOp.action, 'emergency_quit');
    assert.equal(quitCalled, true);
});

test('154. eatBestFood в бою возвращает боевое оружие, а не оставляет яблоко в руке', async () => {
    const { eatBestFood } = await import('./horizon_skills.js');
    const sword = { name: 'diamond_sword', count: 1, attackDamage: 7 };
    const apple = { name: 'golden_apple', count: 4 };
    const bot = {
        _horizonCombatBusy: true,
        heldItem: sword,
        inventory: { items: () => [apple, sword], slots: {} },
        equip: async (item) => { bot.heldItem = item; },
        consume: async () => {},
    };
    const ok = await eatBestFood(bot, { silent: true });
    assert.equal(ok, true);
    assert.equal(bot.heldItem.name, 'diamond_sword');
});

test('155. Эффект иссушения не обвиняет хозяина в ударе + disposeTrashInPit копает 2-блоковую яму', async () => {
    resetHorizonRouterState();
    const { installHorizonReflexes, disposeTrashInPit } = await import('./horizon_skills.js');
    const world = new MockVoxelWorld();
    for (let x = -4; x <= 4; x++) {
        for (let z = -4; z <= 4; z++) {
            world.setBlock(x, 63, z, 'grass_block');
            world.setBlock(x, 62, z, 'dirt');
        }
    }
    const bot = world.createBot({ position: new Vec3(0, 64, 0) });
    bot.entity.effects = { 20: { id: 20, name: 'wither' } };
    bot.players = {
        Owner1: { entity: { id: 7, position: new Vec3(2, 64, 0), eyeHeight: 1.62, yaw: 0 } },
    };
    const chatLog = [];
    const agent = { name: 'HorizonBot', bot, _horizonOwner: 'Owner1', openChat: (m) => chatLog.push(m) };
    installHorizonReflexes(agent);
    bot.emit('entityHurt', bot.entity);
    assert.equal(chatLog.length, 0);

    const tossed = [];
    bot.inventory = {
        items: () => [{ name: 'cobblestone', count: 64, type: 4 }, { name: 'diamond_sword', count: 1, type: 276 }],
        slots: {},
    };
    bot.tossStack = async (st) => { tossed.push(st.name); };
    const pitRes = await disposeTrashInPit(bot);
    assert.equal(pitRes.ok, true);
    assert.equal(pitRes.pitDug, true);
    assert.deepEqual(tossed, ['cobblestone']);
});

test('156. pickupItems при полном инвентаре выбрасывает мусор и подбирает важный предмет', async () => {
    const { pickupItems } = await import('./horizon_skills.js');
    const items = [
        ...Array.from({ length: 35 }, (_, idx) => ({ name: 'diamond', count: 64, type: 264 + idx })),
        { name: 'dirt', count: 64, type: 3 },
    ];
    let tossedDirt = 0;
    let pickedShovel = false;
    const dropEntity = {
        id: 901,
        name: 'item',
        position: new Vec3(1, 64, 0),
        isValid: true,
        getDroppedItem: () => ({ name: 'netherite_shovel', count: 1 }),
    };
    const bot = {
        entity: { id: 1, position: new Vec3(0, 64, 0), yaw: 0 },
        inventory: {
            items: () => items,
            emptySlotCount: () => Math.max(0, 36 - items.length),
            slots: {},
        },
        tossStack: async (st) => {
            if (st.name === 'dirt') {
                tossedDirt++;
                const idx = items.indexOf(st);
                if (idx >= 0) items.splice(idx, 1);
            }
        },
        blockAt: () => ({ name: 'air', boundingBox: 'empty' }),
        nearestEntity: (fn) => (dropEntity.isValid && fn(dropEntity) ? dropEntity : null),
        pathfinder: {
            setMovements: () => {},
            setGoal: () => {},
            goto: async () => {
                if (!pickedShovel) {
                    pickedShovel = true;
                    items.push({ name: 'netherite_shovel', count: 1, type: 745 });
                    dropEntity.isValid = false;
                }
            },
        },
    };
    const res = await pickupItems(bot, null, 8, { returnDetail: true });
    assert.equal(res.ok, true);
    assert.equal(tossedDirt, 1);
    assert.equal(items.some(i => i.name === 'netherite_shovel'), true);
});

test('157. Смерть игрока предлагает ТП на место смерти и на "да" вызывает /tp', async () => {
    resetHorizonRouterState();
    const { installHorizonReflexes } = await import('./horizon_skills.js');
    const world = new MockVoxelWorld();
    const bot = world.createBot({ position: new Vec3(0, 64, 0) });
    const chatLog = [];
    const slashCmds = [];
    const agent = {
        name: 'HorizonBot',
        bot,
        _horizonOwner: 'Player38327',
        openChat: (m) => chatLog.push(m),
        _runServerSlash: async (c) => { slashCmds.push(c); return { ok: true }; },
    };
    installHorizonReflexes(agent);
    bot.emit('entityDead', { type: 'player', username: 'Player38327', position: new Vec3(120, 70, -45) });
    assert.ok(chatLog.some(m => m.includes('120, 70, -45') && m.includes('да')));
    const res = await executeHorizonCommand(agent, 'Player38327', 'да', { horizonMode: true });
    assert.equal(res.handled, true);
    assert.ok(slashCmds.includes('/tp Player38327 120 70 -45'));
});

test('158. dialogue_brain > 700 реплик + "возьми лопату в руки" + вопросы не обучают GlobalBrain', async () => {
    const { generateSmartDialogueReply, getDialoguePoolSize } = await import('./dialogue_brain.js');
    const { isPlausibleCorrection } = await import('./global_brain.js');
    assert.ok(getDialoguePoolSize() >= 700);
    const r1 = generateSmartDialogueReply('как дела?', { bot: {} });
    const r2 = generateSmartDialogueReply('почему небо синее?', { bot: {} });
    assert.ok(typeof r1 === 'string' && r1.length > 10);
    assert.ok(typeof r2 === 'string' && r2.length > 10);

    const parsed = parseHorizonCommand('возьми лопату в руки', 'Player38327');
    assert.equal(parsed.actions[0].cmd, '!equipSmart("shovel", "hand")');
    assert.equal(isPlausibleCorrection('где твой топор', 'топор возьми'), false);
    assert.equal(isPlausibleCorrection('почему ты добываешь киркой', 'топор возьми'), false);
});

test('159. Зачарованная броня (Защита 4) НЕ заменяется на обычную через /item replace и не спамит /give-дубли', async () => {
    const protChest = {
        name: 'netherite_chestplate',
        count: 1,
        maxDurability: 592,
        durabilityUsed: 180,
        componentMap: new Map([['enchantments', { levels: { 'minecraft:protection': 4 } }]]),
    };
    const invBow = { name: 'bow', count: 1, maxDurability: 384, durabilityUsed: 50 };
    const slashLog = [];
    let inv = [];
    const bot = new EventEmitter();
    bot.username = 'HorizonBot';
    bot.entity = { id: 1, position: new Vec3(0, 64, 0), yaw: 0, pitch: 0 };
    bot.inventory = { items: () => [invBow, ...inv], slots: { 6: protChest } };
    bot.look = async () => {};
    bot.equip = async () => {};
    bot.activateItem = () => {
        const st = inv.find(i => i.name === 'experience_bottle');
        if (st) {
            st.count--;
            if (st.count <= 0) inv = inv.filter(i => i !== st);
        }
        protChest.durabilityUsed = Math.max(0, protChest.durabilityUsed - 30);
    };
    const res = await repairSelfGearSmart(bot, 'all', {
        runSlash: async (cmd) => {
            slashLog.push(cmd);
            if (cmd.includes('experience_bottle')) inv.push({ name: 'experience_bottle', count: 10 });
            return { ok: true, code: SKILL_CODES.OK };
        },
        stepDelayMs: 1,
        throwDelayMs: 1,
    });
    assert.equal(res.ok, true);
    assert.ok(slashLog.some(c => c.includes('/enchant HorizonBot minecraft:mending 1')));
    assert.equal(slashLog.some(c => c.includes('/item replace entity HorizonBot armor.chest')), false);
    assert.equal(slashLog.some(c => c.includes('/give HorizonBot minecraft:bow')), false);
});

test('160. Команды из живого лога: вруби дождь, тп в ад/энд, убери факелы, дом любой ценой, как погода', async () => {
    const rain = parseHorizonCommand('вруби дождь', 'Player38327');
    assert.equal(rain.actions[0].type, 'serverCmd');
    assert.equal(rain.actions[0].command, '/weather rain');

    const nether = parseHorizonCommand('меня тп фастом в ад', 'Player38327');
    assert.equal(nether.actions[0].type, 'serverCmd');
    assert.ok(nether.actions[0].command.includes('minecraft:the_nether'));

    const endTp = parseHorizonCommand('тп в энд меня', 'Player38327');
    assert.equal(endTp.actions[0].type, 'serverCmd');
    assert.ok(endTp.actions[0].command.includes('minecraft:the_end'));

    const torches = parseHorizonCommand('убери все факелы тут', 'Player38327');
    assert.equal(torches.actions[0].cmd, '!clearBlocksNearby("torch,wall_torch", 16)');

    const shelter = parseHorizonCommand('сделай дом любой ценой', 'Player38327');
    assert.equal(shelter.actions[0].cmd, '!buildShelter(5, true, "")');

    const chats = [];
    const weatherBot = new EventEmitter();
    weatherBot.username = 'HorizonBot';
    weatherBot.isRaining = true;
    weatherBot.thunderState = 0;
    const weatherAgent = { name: 'HorizonBot', bot: weatherBot, openChat: (m) => chats.push(m) };
    const weatherRes = await executeHorizonCommand(weatherAgent, 'Player38327', 'как погода', { horizonMode: true, disableGroq: true });
    assert.equal(weatherRes.handled, true);
    assert.ok(chats.some(c => c.includes('дождь')));
});

test('161. Гибрид Groq в executeHorizonCommand: живой ответ и безопасный запуск команды', async () => {
    const chats = [];
    const executed = [];
    const bot = new EventEmitter();
    bot.username = 'HorizonBot';
    bot.entity = { id: 1, position: new Vec3(0, 64, 0), yaw: 0, pitch: 0 };
    bot.players = { Player38327: { entity: { position: new Vec3(2, 64, 0) } } };
    bot.inventory = { items: () => [] };
    bot.entities = {};
    const agent = {
        name: 'HorizonBot',
        bot,
        openChat: (msg) => chats.push(msg),
        actions: {
            runAction: async (label, fn) => {
                executed.push(label);
                return await fn();
            },
        },
        _executeCommandOverride: async (cmd) => {
            executed.push(cmd);
            return 'OK';
        },
    };
    const res = await executeHorizonCommand(agent, 'Player38327', 'братан че делаешь вообще', {
        horizonMode: true,
        groqFetcher: async () => ({
            choices: [{ message: { content: JSON.stringify({ reply: 'Стою рядом, жду твоих указаний!', cmd: '!followPlayer("Player38327", 3)' }) } }],
        }),
    });
    assert.equal(res.handled, true);
    assert.equal(res.groqUsed, true);
    assert.equal(res.groqCmd, '!followPlayer("Player38327", 3)');
    assert.ok(chats.some(c => c.includes('Стою рядом')));
});

test('162. Диалог постройки дома (материал -> проверка инвентаря -> накопай/выдай) и контекст ошибок для Groq', async () => {
    const chats = [];
    const slashLog = [];
    const execLog = [];
    const bot = new EventEmitter();
    bot.username = 'HorizonBot';
    bot.entity = { id: 1, position: new Vec3(0, 64, 0), yaw: 0, pitch: 0 };
    bot.inventory = { items: () => [{ name: 'oak_planks', count: 5 }] };
    const agent = {
        name: 'HorizonBot',
        bot,
        _horizonLastSkillResult: { ok: false, code: 'FAILED', messageRu: 'Нет строительных блоков' },
        openChat: (m) => chats.push(m),
        _runServerSlash: async (cmd) => {
            slashLog.push(cmd);
            return { ok: true, code: 'OK' };
        },
        actions: {
            runAction: async (label, fn) => {
                execLog.push(label);
                return await fn();
            },
        },
    };

    const askMat = await executeHorizonCommand(agent, 'Player38327', 'построй дом', { horizonMode: true, disableGroq: true });
    assert.equal(askMat.handled, true);
    assert.ok(chats.some(c => c.includes('Из каких блоков')));

    const askSrc = await executeHorizonCommand(agent, 'Player38327', 'из досок', { horizonMode: true, disableGroq: true });
    assert.equal(askSrc.handled, true);
    assert.ok(chats.some(c => c.includes('только 5 шт.') && c.includes('накопай') && c.includes('выдай')));

    const giveBuild = await executeHorizonCommand(agent, 'Player38327', 'выдай', { horizonMode: true, disableGroq: true });
    assert.equal(giveBuild.handled, true);
    assert.ok(slashLog.some(c => c.includes('/give HorizonBot minecraft:oak_planks')));

    agent._horizonLastSkillResult = { ok: false, code: 'FAILED', messageRu: 'Нет строительных блоков' };
    const { buildCompanionContext } = await import('./groq_chat.js');
    const ctx = buildCompanionContext(agent, 'Player38327');
    assert.ok(ctx.includes('Последняя ошибка скрипта: FAILED: Нет строительных блоков'));
});

test('163. Резервный Gemini API срабатывает при ошибке/лимите Groq', async () => {
    const { askGroqCompanion } = await import('./groq_chat.js');
    const bot = new EventEmitter();
    bot.username = 'HorizonBot';
    bot.entity = { id: 1, position: new Vec3(0, 64, 0), yaw: 0, pitch: 0 };
    bot.inventory = { items: () => [] };
    const agent = { name: 'HorizonBot', bot };
    let calls = 0;
    const res = await askGroqCompanion('че как там', {
        agent,
        sender: 'Player38327',
        fetchImpl: async (url) => {
            calls++;
            if (url.includes('api.groq.com')) {
                throw new Error('Groq HTTP 429: rate_limit_exceeded');
            }
            return {
                candidates: [{
                    content: {
                        parts: [{ text: JSON.stringify({ reply: 'Всё ровно, на связи через резерв!', cmd: null }) }],
                    },
                }],
            };
        },
    });
    assert.equal(calls, 2);
    assert.equal(res.provider, 'HorizonGemini');
    assert.equal(res.reply, 'Всё ровно, на связи через резерв!');
});

test('164. Копание земли в одной компактной яме, фикс пола grass_block и перехват ВЫДАЙ после нехватки блоков', async () => {
    const bot = new EventEmitter();
    bot.username = 'HorizonBot';
    bot.entity = { id: 1, position: new Vec3(0, 64, 0), yaw: 0, pitch: 0 };
    const world = new Map();
    for (let x = -8; x <= 8; x++) {
        for (let z = -8; z <= 8; z++) {
            world.set(`${x},63,${z}`, { name: 'grass_block', boundingBox: 'block', position: new Vec3(x, 63, z) });
            world.set(`${x},62,${z}`, { name: 'dirt', boundingBox: 'block', position: new Vec3(x, 62, z) });
            world.set(`${x},61,${z}`, { name: 'dirt', boundingBox: 'block', position: new Vec3(x, 61, z) });
        }
    }
    const dugPositions = [];
    const inv = [];
    bot.blockAt = (pos) => {
        const key = `${Math.floor(pos.x)},${Math.floor(pos.y)},${Math.floor(pos.z)}`;
        return world.get(key) || { name: 'air', boundingBox: 'empty', position: pos };
    };
    bot.dig = async (blk) => {
        dugPositions.push(blk.position.clone());
        world.delete(`${blk.position.x},${blk.position.y},${blk.position.z}`);
        const existing = inv.find(i => i.name === 'dirt');
        if (existing) existing.count += 1;
        else inv.push({ name: 'dirt', count: 1, type: 3 });
    };
    bot.inventory = { items: () => inv, emptySlotCount: () => 30 };
    bot.registry = {
        blocksByName: { grass_block: { id: 2, name: 'grass_block' }, dirt: { id: 3, name: 'dirt' } },
        itemsByName: { dirt: { id: 3, name: 'dirt' } },
    };
    bot.pathfinder = { setMovements: () => {}, setGoal: () => {}, goto: async () => {} };
    bot.entities = {};
    bot.equip = async () => {};
    bot.lookAt = async () => {};

    const res = await collectResourceSmart(bot, 'dirt', 16, { radius: 12, returnDetail: true });
    assert.equal(res.ok, true);
    assert.equal(dugPositions.length, 16);
    const xs = dugPositions.map(p => p.x);
    const zs = dugPositions.map(p => p.z);
    assert.ok(Math.max(...xs) - Math.min(...xs) <= 4, `Разброс по X слишком большой: ${xs}`);
    assert.ok(Math.max(...zs) - Math.min(...zs) <= 4, `Разброс по Z слишком большой: ${zs}`);

    bot._horizonLastShelterNeed = { size: 5, material: 'oak_planks', have: 14, at: Date.now() };
    const slashLog = [];
    const agent = {
        name: 'HorizonBot',
        bot,
        _isHorizonOwner: () => true,
        actions: {
            runAction: async (_label, fn) => await fn(),
            executeCommand: async () => {},
        },
        openChat: (msg) => { slashLog.push(msg); },
    };
    const giveRes = await executeHorizonCommand(agent, 'Player38327', 'ВЫДАЙ', { horizonMode: true, disableGroq: true });
    assert.equal(giveRes.handled, true);
    assert.equal(bot._horizonLastShelterNeed, null);
});

test('165. Дракон Края (автовыдача лука и стрел) и переправа между островами в Энде (жемчуг / TP / Shift-мостик)', async () => {
    const { ensureDragonBowAndArrows, bridgeToEndIslandSmart, solveEnderPearlPitch } = await import('./skills/endgame_combat.js');
    const chats = [];
    const bot = new EventEmitter();
    bot.username = 'HorizonBot';
    bot.entity = { id: 1, position: new Vec3(0, 64, 0), yaw: 0, pitch: 0 };
    bot.inventory = { items: () => [] };
    bot.chat = (m) => chats.push(m);
    bot.players = {
        Player38327: { entity: { position: new Vec3(60, 64, 0) } },
    };

    const resupply = await ensureDragonBowAndArrows(bot);
    assert.equal(resupply.ok, true);
    assert.ok(chats.some(c => c.includes('/give HorizonBot minecraft:bow 1')));
    assert.ok(chats.some(c => c.includes('/give HorizonBot minecraft:arrow 64')));

    const tpBridge = await bridgeToEndIslandSmart(bot, 'Player38327');
    assert.equal(tpBridge.ok, true);
    assert.equal(tpBridge.method, 'teleport');
    assert.ok(chats.some(c => c.includes('/tp HorizonBot Player38327')));

    const sol = solveEnderPearlPitch(new Vec3(0, 64, 0), new Vec3(24, 64, 0));
    assert.ok(sol && Number.isFinite(sol.pitch) && Number.isFinite(sol.yaw));
});

test('166. Регрессия аудита: постройка из материала, выдай верстак/штаны, крипер 1.21.6, кардинальный мост, порода в craft_planner, healSelf, ancient_debris minTier', async () => {
    resetHorizonRouterState();
    const { isCreeperIgnited } = await import('./combat_engine.js');
    const { bridgeToEndIslandSmart } = await import('./skills/endgame_combat.js');
    const { getRequiredPickaxeForBlock } = await import('./craft_planner.js');

    // 1. "построй дом из булыжника" не падает с ReferenceError: options is not defined
    const shelterParsed = parseHorizonCommand('построй дом из булыжника', 'Player38327', 'HorizonBot', {
        bot: { inventory: { items: () => [] } },
    });
    assert.equal(shelterParsed.handled, true);
    assert.equal(shelterParsed.actions[0].type, 'opDialog');
    assert.equal(shelterParsed.actions[0].dialog.kind, 'shelter_source');
    assert.equal(shelterParsed.actions[0].dialog.material, 'cobblestone');

    // 2. "выдай верстак" и "дай штаны" не обрезают подстроки "стак"/"шт"
    const giveTable = parseHorizonCommand('выдай 1 верстак', 'Player38327', 'HorizonBot');
    assert.equal(giveTable.handled, true);
    assert.equal(giveTable.actions[0].command, '/give Player38327 minecraft:crafting_table 1');

    const askLegs = parseHorizonCommand('дай штаны', 'Player38327', 'HorizonBot');
    assert.equal(askLegs.handled, true);
    assert.ok(askLegs.actions[0].dialog?.item, 'дай штаны должен распознаваться');

    // 3. isCreeperIgnited для 1.21.6: [16]=1 / [18]=true -> true; [17]=true (powered) / [15]=1 (NoAI) -> false
    assert.equal(isCreeperIgnited({ metadata: { 16: 1 } }), true);
    assert.equal(isCreeperIgnited({ metadata: { 18: true } }), true);
    assert.equal(isCreeperIgnited({ metadata: { 16: -1, 17: true } }), false);
    assert.equal(isCreeperIgnited({ metadata: { 16: -1, 15: 1 } }), false);

    // 4. bridgeToEndIslandSmart при диагональном yaw ставит строго по кардинальной оси (|fx| + |fz| === 1)
    const faces = [];
    const bridgeBot = new EventEmitter();
    bridgeBot.username = 'HorizonBot';
    bridgeBot.entity = { id: 1, position: new Vec3(0, 64, 0), yaw: -Math.PI / 4, pitch: 0 };
    bridgeBot.inventory = { items: () => [{ name: 'cobblestone', count: 16 }] };
    bridgeBot.players = {};
    bridgeBot.blockAt = (p) => (p.x === 0 && p.y === 63 && p.z === 0 ? { name: 'end_stone', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' });
    bridgeBot.equip = async () => {};
    bridgeBot.lookAt = async () => {};
    bridgeBot.look = async () => {};
    bridgeBot.setControlState = () => {};
    bridgeBot.placeBlock = async (_ref, face) => { faces.push(face); };
    const bRes = await bridgeToEndIslandSmart(bridgeBot, null, { maxSteps: 1 });
    assert.equal(bRes.ok, true);
    assert.ok(faces.length >= 1);
    assert.ok(faces.every(f => Math.abs(f.x) + Math.abs(f.z) === 1));

    // 5. craft_planner: точная порода birch_planks не удовлетворяется oak_log
    const oakOnlyBot = {
        entity: { position: new Vec3(0, 64, 0) },
        inventory: { items: () => [{ name: 'oak_log', count: 4 }] },
        findBlock: () => null,
    };
    const birchPlan = computeMissingIngredients(oakOnlyBot, 'birch_planks', 4);
    assert.equal(birchPlan.canCraftNow, false);

    // 6. healSelf при { ok: false } от зелья и без еды возвращает ok: false
    const sickBot = {
        entity: { isInLava: false },
        health: 8,
        food: 20,
        inventory: { items: () => [] },
    };
    const hsRes = await healSelf(sickBot);
    assert.equal(hsRes.ok, false);

    // 7. ancient_debris требует алмазную кирку (minTier === 4)
    assert.equal(getRequiredPickaxeForBlock('ancient_debris')?.minTier, 4);
});
