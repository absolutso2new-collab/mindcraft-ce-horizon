// Улучшенные навыки Horizon для Mindcraft-CE:
// - плавная безопасная навигация без проваливания в воду/лаву, плавание, выход на берег и анти-утопление
// - ассист прыжков на гранях блоков (не зависает на ступеньке в 1 блок)
// - аккуратное убийство криперов (удар + отход на сброс шипения, без паники и спама)
// - естественная рубка деревьев снизу вверх по одному стволу
// - умный выбор лучшего меча/инструмента/брони/тотема (в т.ч. в левую руку)
// - надёжная передача предметов и доставка добытых руд (raw_iron / diamond / брёвна)
// - копка ям и комнат в стене ("сделай дырку 5 на 5", "в стене сделай хату")

import * as skills from '../agent/library/skills.js';
import * as world from '../agent/library/world.js';
import * as mc from '../utils/mcdata.js';
import pf from 'mineflayer-pathfinder';
import Vec3 from 'vec3';
import {
    matchesFamily,
    expandFamily,
    resolveBlockFamilyInWorld,
    findBestInventoryItem,
    findMatchingInventoryItems,
    getDropCandidatesForBlock,
    scoreGearItem,
    ruLabel,
    getLootSourceHint,
    GEAR_CATEGORIES,
} from './mc_ru_dict.js';
import {
    computeMissingIngredients,
    getGatherPlanForIngredient,
    getRecipeIngredients,
    getRequiredPickaxeForBlock,
    hasAdequatePickaxe,
    formatMissingRu,
    pickDominantFamilyItem,
    planksForLog,
    findNearbyWorkstation,
    pickBestSmeltingFuel,
} from './craft_planner.js';
import { SKILL_CODES, makeSkillResult, withTimeout } from './skill_result.js';
import { EdgeBlacklist, StagnationWatchdog, getEdgeBlacklist } from './navigation_guard.js';
import {
    WorldMemory,
    getWorldMemory,
    getDimensionName,
    isStorageBlock,
    isStationBlock,
    SECTOR_VECTORS,
    computeWorldFingerprint,
    attachWorldFingerprintListeners,
} from './world_memory.js';
import { GlobalBrain, getGlobalBrain } from './global_brain.js';
import { getDecisionLogger, generateSessionReport, FLIGHT_EVENT_TYPES } from './telemetry.js';
import { runServerSlashCommand } from './server_commands.js';
import {
    isBotBusyForBackgroundAction,
    resolvePlayerGazeTarget,
    avoidPlayerLineOfFire,
    checkAndRespondShiftShift,
    tickSixthSenseRadar,
    tickCompanionUtilityAI,
    tickIdlePlayerPersona,
    tickIdleEyeContact,
    observeOwnerActivityEvent,
    reactToPlayerHit,
    pickHurtByPlayerReply,
    isPlayerSneaking,
    isPlayerLookingAtBot,
    tickMirrorCrouchMimic,
    replayCrouchSequence,
    isFlatSideStep,
    hasClearSightBetween,
} from './companion_ai.js';
import {
    WorkingMemory,
    getWorkingMemory,
    resolveCoreference,
} from './working_memory.js';
import {
    chooseSafeCombatDir,
    detectIncomingProjectileThreat,
    computeCrowdKiteVector,
    performCriticalHit,
    performSprintKnockbackHit,
    shootBowAtEntity,
    safeCombatMove,
    getWeaponCooldownMs,
    isRangedMobAiming,
    getPlayerHealthInfo,
    analyzeRangedThreatsForTarget,
    computeRangedStrafeDir,
    sprintInterceptPosition,
    isCreeperIgnited,
    anyCreeperIgnitedNear,
    simulateProjectileToTarget,
    scoreHostileThreat,
    updateArcherDrawTracker,
    computeArcherTactic,
} from './combat_engine.js';
import {
    TargetMotionPredictor,
    getBowPredictor,
    solveArrowBallistics,
    simulateArrowFlight,
    trackArrowAndCalibrate,
} from './bow_sniper.js';
import {
    recordPlayerMotionTick,
    stepAlongPlayerTrail,
    isTrulyTrappedInPit,
    planPhysicsParkourJump,
    executePhysicsParkourJump,
    hasGapAhead,
    pruneStaleTrailForFollow,
} from './movement_tracker.js';
import {
    ORE_PROFILES,
    TRASH_BLOCKS_PRIORITY,
    isProtectedImportantItem,
    dropAllTrashFromInventory,
    disposeTrashInPit,
    COMPACT_9_TO_1_MAP,
    isInsideTrashedDropZone,
    isBaritoneOreTarget,
    checkDimensionForOre,
    scanOresXRay,
    fastStepIntoCell,
    tunnelDirectToTarget,
    excavateVein,
    baritoneMineOre,
    computeBaritonePath3D,
    computeBaritonePath3DAsync,
    safeFastDig,
    ensureInventorySpaceForMining,
    compactCompressibleResources,
    inspectFluidAdjacency,
    sealFluidAroundOre,
    getTotalPickaxeDurability,
    ensurePickaxeDurabilityBudget,
    countTargetDropsInInventory,
    getAdaptivePingMs,
} from './baritone_miner.js';
import {
    isChestBoatName,
    isTwoSeatBoatName,
    getBoatOccupants,
    mountBoatSmart,
    dismountBoatSmart,
    pickupBoatSmart,
    sailBoatSmart,
    isBotBoatDriver,
    placeBlockNearSmart,
    sleepWithOwnerSmart,
    extinguishFireWithBucket,
    setStealthMode,
    checkSculkStealthAuto,
    hasNearbyPiglin,
    ensureGoldArmorForPiglins,
} from './skills/coop_skills.js';
import {
    snapshotContainerToWorldMemory,
    verifyAndGetStorageBlock,
    isProtectedUtilityItem,
    findNearestStorage,
    depositAllToChest,
    takeCategoryFromChest,
    collectAndStore,
    smeltAllOres,
    takeAllFromChest,
    classifyStorageCategory,
    isChestBlockedAbove,
    deduplicateDoubleChests,
    sortChestsSmart,
    classifySmeltableItem,
    loadFurnacesSmart,
} from './skills/storage_skills.js';
import {
    smithNetheriteSmart,
    repairAtAnvilSmart,
    enchantGearSmart,
    repairSelfGearSmart,
} from './skills/forge_skills.js';
import {
    NATURAL_TERRAIN_BLOCKS,
    progressToTierSmart,
    flattenAreaSmart,
    buildWheatFarm9x9Smart,
    buildNetherPortalSmart,
} from './skills/progression_skills.js';
import {
    tradeWithVillagerSmart,
    barterWithPiglinsSmart,
} from './skills/trade_skills.js';
import {
    POTION_RECIPES,
    readPotionType,
    isModifierCompatible,
    fillGlassBottlesSmart,
    brewPotionSmart,
    checkPendingBrewingJob,
} from './skills/brewing_skills.js';
import {
    isShulkerBoxName,
    findSafeShulkerPlacement,
    useShulkerBackpackSmart,
} from './skills/shulker_skills.js';
import {
    readAreaEffectCloudRadius,
    computeEndSafeDodgeVector,
    isDragonPerched,
    shouldAvoidBowTarget,
    fightDragonSmart,
    ensureDragonBowAndArrows,
    bridgeToEndIslandSmart,
    detectEvokerFangsNear,
    canAttackRaidTarget,
    defendRaidSmart,
    hasMendingEnchant,
    isXpFarmTrash,
    farmXpSmart,
    mendGearWithXpSmart,
} from './skills/endgame_combat.js';
import {
    buildBridge,
    lightUpArea,
    harvestAndReplant,
    breedAnimals,
    gatherFoodAndDeliver,
    sealHazards,
    fishSmart,
    farmMobs,
    healSelf,
    clearFoliageAround,
    performPhysicalGesture,
} from './skills/utility_skills.js';
import { evaluateEventTriggers } from './task_triggers.js';

export {
    ORE_PROFILES,
    TRASH_BLOCKS_PRIORITY,
    isProtectedImportantItem,
    dropAllTrashFromInventory,
    disposeTrashInPit,
    COMPACT_9_TO_1_MAP,
    isInsideTrashedDropZone,
    isBaritoneOreTarget,
    checkDimensionForOre,
    scanOresXRay,
    fastStepIntoCell,
    tunnelDirectToTarget,
    excavateVein,
    baritoneMineOre,
    computeBaritonePath3D,
    computeBaritonePath3DAsync,
    safeFastDig,
    ensureInventorySpaceForMining,
    compactCompressibleResources,
    inspectFluidAdjacency,
    sealFluidAroundOre,
    getTotalPickaxeDurability,
    ensurePickaxeDurabilityBudget,
    countTargetDropsInInventory,
    SKILL_CODES,
    makeSkillResult,
    withTimeout,
    EdgeBlacklist,
    StagnationWatchdog,
    getEdgeBlacklist,
    WorldMemory,
    getWorldMemory,
    WorkingMemory,
    getWorkingMemory,
    resolveCoreference,
    isCreeperIgnited,
    anyCreeperIgnitedNear,
    simulateProjectileToTarget,
    scoreHostileThreat,
    updateArcherDrawTracker,
    computeArcherTactic,
    TargetMotionPredictor,
    getBowPredictor,
    solveArrowBallistics,
    simulateArrowFlight,
    trackArrowAndCalibrate,
    snapshotContainerToWorldMemory,
    verifyAndGetStorageBlock,
    isProtectedUtilityItem,
    findNearestStorage,
    depositAllToChest,
    takeCategoryFromChest,
    collectAndStore,
    smeltAllOres,
    takeAllFromChest,
    classifyStorageCategory,
    isChestBlockedAbove,
    deduplicateDoubleChests,
    sortChestsSmart,
    classifySmeltableItem,
    loadFurnacesSmart,
    isChestBoatName,
    isTwoSeatBoatName,
    getBoatOccupants,
    mountBoatSmart,
    dismountBoatSmart,
    pickupBoatSmart,
    sailBoatSmart,
    isBotBoatDriver,
    placeBlockNearSmart,
    sleepWithOwnerSmart,
    extinguishFireWithBucket,
    setStealthMode,
    checkSculkStealthAuto,
    hasNearbyPiglin,
    ensureGoldArmorForPiglins,
    smithNetheriteSmart,
    repairAtAnvilSmart,
    enchantGearSmart,
    repairSelfGearSmart,
    NATURAL_TERRAIN_BLOCKS,
    progressToTierSmart,
    flattenAreaSmart,
    buildWheatFarm9x9Smart,
    buildNetherPortalSmart,
    tradeWithVillagerSmart,
    barterWithPiglinsSmart,
    POTION_RECIPES,
    readPotionType,
    isModifierCompatible,
    fillGlassBottlesSmart,
    brewPotionSmart,
    checkPendingBrewingJob,
    isShulkerBoxName,
    findSafeShulkerPlacement,
    useShulkerBackpackSmart,
    readAreaEffectCloudRadius,
    computeEndSafeDodgeVector,
    isDragonPerched,
    shouldAvoidBowTarget,
    fightDragonSmart,
    ensureDragonBowAndArrows,
    bridgeToEndIslandSmart,
    detectEvokerFangsNear,
    canAttackRaidTarget,
    defendRaidSmart,
    hasMendingEnchant,
    isXpFarmTrash,
    farmXpSmart,
    mendGearWithXpSmart,
    buildBridge,
    lightUpArea,
    harvestAndReplant,
    breedAnimals,
    gatherFoodAndDeliver,
    sealHazards,
    fishSmart,
    farmMobs,
    healSelf,
    clearFoliageAround,
    performPhysicalGesture,
    getAdaptivePingMs,
    SECTOR_VECTORS,
    computeWorldFingerprint,
    attachWorldFingerprintListeners,
    GlobalBrain,
    getGlobalBrain,
    getDecisionLogger,
    generateSessionReport,
    FLIGHT_EVENT_TYPES,
    resolvePlayerGazeTarget,
    avoidPlayerLineOfFire,
    checkAndRespondShiftShift,
    tickSixthSenseRadar,
    tickCompanionUtilityAI,
    tickIdlePlayerPersona,
    tickIdleEyeContact,
    reactToPlayerHit,
    pickHurtByPlayerReply,
    isPlayerSneaking,
    isPlayerLookingAtBot,
    tickMirrorCrouchMimic,
    replayCrouchSequence,
    isFlatSideStep,
    hasClearSightBetween,
    isBotBusyForBackgroundAction,
};

const { GoalFollow, GoalNear, GoalXZ } = pf.goals;

export const BUILDING_BLOCKS = new Set([
    'dirt', 'cobblestone', 'cobbled_deepslate', 'stone', 'andesite', 'diorite', 'granite',
    'oak_planks', 'birch_planks', 'spruce_planks', 'jungle_planks', 'acacia_planks',
    'dark_oak_planks', 'mangrove_planks', 'cherry_planks', 'poplar_planks', 'sandstone', 'netherrack',
]);

export function createSafeMovements(bot, opts = {}) {
    if (bot?.pathfinder) {
        if (opts.allowPlace !== true && 'LOSWhenPlacingBlocks' in bot.pathfinder) {
            bot.pathfinder.LOSWhenPlacingBlocks = false;
        }
        if (typeof bot.pathfinder.thinkTimeout === 'number' && bot.pathfinder.thinkTimeout < 3000) {
            bot.pathfinder.thinkTimeout = 3000;
        }
        if (typeof bot.pathfinder.tickTimeout === 'number' && bot.pathfinder.tickTimeout > 25) {
            bot.pathfinder.tickTimeout = 25;
        }
    }
    try {
        const movements = new pf.Movements(bot);
        movements.dontCreateFlow = true;
        movements.dontMineUnderFallingBlock = true;
        movements.allowFreeMotion = false;
        movements.liquidCost = opts.liquidCost ?? 40;
        const stealth = Boolean(bot?._horizonStealthMode);
        let canDig = opts.canDig ?? true;
        if (canDig && isNonOverworldDimension(bot)) {
            const hasPick = findMatchingInventoryItems(bot, 'pickaxe').some(i => !isItemNearlyBroken(i, 5));
            if (!hasPick && (bot?._horizonHasOp === false || hasNearbyHostile(bot, 8))) {
                canDig = false;
            }
        }
        movements.canDig = canDig;
        movements.allowParkour = stealth ? false : (opts.allowParkour ?? true);
        movements.allowSprinting = stealth ? false : (opts.allowSprinting ?? false);
        movements.allow1by1towers = opts.allow1by1towers ?? false;
        movements.placeCost = opts.placeCost ?? (movements.allow1by1towers ? 18 : 100);
        if (typeof opts.digCost === 'number') {
            movements.digCost = opts.digCost;
        }
        movements.maxDropDown = opts.maxDropDown ?? 3;
        movements.canOpenDoors = true;
        if (opts.allowPlace !== true && opts.allow1by1towers !== true) {
            movements.scafoldingBlocks = [];
        }
        for (const glass of ['glass', 'glass_pane']) {
            const id = bot.registry?.blocksByName?.[glass]?.id;
            if (id != null) movements.blocksCantBreak.add(id);
        }
        const edgeBlacklist = opts.edgeBlacklist || getEdgeBlacklist(bot);
        if (!Array.isArray(movements.exclusionAreasStep)) {
            movements.exclusionAreasStep = [];
        }
        movements.exclusionAreasStep.push((block) => {
            if (!block?.position) return 0;
            if (typeof block.name === 'string' && block.name.endsWith('_leaves')) {
                return 25 + edgeBlacklist.getCellPenalty(block.position);
            }
            return edgeBlacklist.getCellPenalty(block.position);
        });
        return movements;
    } catch {
        const edgeBlacklist = opts.edgeBlacklist || getEdgeBlacklist(bot);
        const stealth = Boolean(bot?._horizonStealthMode);
        return {
            dontCreateFlow: true,
            allowFreeMotion: false,
            canDig: opts.canDig ?? true,
            allowParkour: stealth ? false : (opts.allowParkour ?? true),
            allowSprinting: stealth ? false : (opts.allowSprinting ?? false),
            scafoldingBlocks: (opts.allowPlace !== true && opts.allow1by1towers !== true) ? [] : undefined,
            exclusionAreasStep: [
                (block) => (block?.position ? edgeBlacklist.getCellPenalty(block.position) : 0),
            ],
        };
    }
}

// snapshotContainerToWorldMemory и verifyAndGetStorageBlock перенесены в ./skills/storage_skills.js

function isWaterLike(block) {
    if (!block?.name) return false;
    return block.name === 'water' || block.name === 'bubble_column' || block.name === 'kelp' ||
        block.name === 'kelp_plant' || block.name === 'seagrass' || block.name === 'tall_seagrass';
}

export function isFluidBlock(block) {
    return isWaterLike(block) || block?.name === 'lava' || block?.name === 'flowing_lava' || block?.name === 'flowing_water';
}

function hasAdjacentFluid(bot, pos) {
    const offsets = [
        [0, 1, 0], [0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1],
    ];
    for (const [dx, dy, dz] of offsets) {
        const b = bot.blockAt(pos.offset(dx, dy, dz));
        if (isFluidBlock(b)) return true;
    }
    return false;
}

export function setCtrl(bot, key, val) {
    if (!bot?.setControlState) return;
    const next = Boolean(val);
    if (Boolean(bot.controlState?.[key]) !== next) {
        bot.setControlState(key, next);
    }
}

function countBuildingBlocks(bot) {
    return (bot.inventory?.items() || [])
        .filter(i => BUILDING_BLOCKS.has(i.name))
        .reduce((acc, i) => acc + i.count, 0);
}

export function isItemNearlyBroken(item, minRemaining = 10) {
    if (!item || typeof item.maxDurability !== 'number' || item.maxDurability <= 0) return false;
    if (typeof item.durabilityUsed !== 'number') return false;
    return item.durabilityUsed >= item.maxDurability - minRemaining;
}

export function canRaiseShield(bot, now = Date.now()) {
    return bot?.inventory?.slots?.[45]?.name === 'shield' && now >= (bot?._shieldDisabledUntil || 0);
}

/**
 * Фикс микрофизики Rust-движка Horizon 26.3:
 * устраняет залипание на краях ступенек и при выходе из воды (0.6_f32 / 2 = 0.3000000119...).
 */
export function applyHorizonPhysics263(bot) {
    if (bot?.physics && Math.abs((bot.physics.playerHalfWidth ?? 0.3) - 0.3) < 1e-6) {
        bot.physics.playerHalfWidth = 0.30001;
        return true;
    }
    return false;
}

/**
 * Ставит 1 строительный блок между ботом и взрывающимся крипером на уровне ног (уменьшает урон в 4-6 раз).
 */
export async function placeBlastShieldBlock(bot, creeperPos) {
    if (!bot?.entity?.position || !creeperPos || typeof bot.blockAt !== 'function') return false;
    const blockItem = (bot.inventory?.items?.() || []).find(i => BUILDING_BLOCKS.has(i.name));
    if (!blockItem) return false;

    const botPos = bot.entity.position;
    const dx = creeperPos.x - botPos.x;
    const dz = creeperPos.z - botPos.z;
    const len = Math.hypot(dx, dz);
    if (len < 1e-4) return false;

    const base = botPos.floored ? botPos.floored() : new Vec3(Math.floor(botPos.x), Math.floor(botPos.y), Math.floor(botPos.z));
    const stepX = Math.abs(dx) >= Math.abs(dz) ? Math.sign(dx) : 0;
    const stepZ = stepX === 0 ? Math.sign(dz) : 0;
    const targetCell = base.offset(stepX, 0, stepZ);

    const existing = bot.blockAt(targetCell);
    if (existing && existing.name !== 'air' && existing.name !== 'cave_air' && !isFluidBlock(existing)) {
        return false;
    }

    const supportOffsets = [[0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]];
    for (const [ox, oy, oz] of supportOffsets) {
        const refPos = targetCell.offset(ox, oy, oz);
        const refBlk = bot.blockAt(refPos);
        if (refBlk && refBlk.name !== 'air' && refBlk.name !== 'cave_air' && !isFluidBlock(refBlk)) {
            try {
                if (typeof bot.placeBlock === 'function') {
                    await bot.equip?.(blockItem, 'hand');
                    await bot.placeBlock(refBlk, new Vec3(-ox, -oy, -oz));
                } else {
                    await skills.placeBlock(bot, blockItem.name, targetCell.x, targetCell.y, targetCell.z, 'bottom', true);
                }
                bot._lastModifiedBlock = { pos: targetCell, action: 'place', at: Date.now() };
                return true;
            } catch {
                // try next face
            }
        }
    }
    return false;
}

function getSimpleEnchantBonus(item) {
    if (!item) return 0;
    let bonus = 0;
    const addArr = (arr) => {
        if (!Array.isArray(arr)) return;
        for (const e of arr) {
            const lvl = Number(e?.lvl ?? e?.level ?? 1) || 1;
            const name = String(e?.name || e?.id || '').replace(/^minecraft:/, '').toLowerCase();
            if (name === 'sharpness' || name === 'protection' || name === 'efficiency' || name === 'power') bonus += lvl * 12;
            else if (name === 'mending' || name === 'unbreaking') bonus += lvl * 10;
            else bonus += lvl * 6;
        }
    };
    addArr(item.enchants);
    const comp = item.componentMap?.get?.('enchantments') || item.componentMap?.get?.('minecraft:enchantments');
    if (comp?.data && Array.isArray(comp.data)) addArr(comp.data);
    else if (comp?.data?.enchantments && Array.isArray(comp.data.enchantments)) addArr(comp.data.enchantments);
    const nbtList = item.nbt?.value?.Enchantments?.value?.value;
    if (Array.isArray(nbtList)) {
        for (const e of nbtList) {
            const lvl = Number(e?.lvl?.value ?? e?.lvl ?? 1) || 1;
            bonus += lvl * 8;
        }
    }
    return bonus;
}

function isCombatWeaponItem(item) {
    const n = String(item?.name || '');
    return n === 'mace' || n === 'trident' || n.endsWith('_sword') || (n.endsWith('_axe') && !n.endsWith('_pickaxe'));
}

export async function equipBestWeapon(bot, opts = {}) {
    const items = bot.inventory?.items() || [];
    const preferSword = Boolean(opts.preferSword);
    const preferAxe = Boolean(opts.preferAxe) && !preferSword;
    const weapons = items
        .filter(i => i.name === 'mace' || i.name === 'trident' || i.name.endsWith('_sword') ||
            (i.name.endsWith('_axe') && !i.name.endsWith('_pickaxe')))
        .sort((a, b) => {
            const isAxeA = a.name.endsWith('_axe') && !a.name.endsWith('_pickaxe');
            const isAxeB = b.name.endsWith('_axe') && !b.name.endsWith('_pickaxe');
            const bonusA = a.name.endsWith('_sword') ? (preferSword ? 1000 : (preferAxe ? 0 : 2)) : (isAxeA && preferAxe ? 1000 : 0);
            const bonusB = b.name.endsWith('_sword') ? (preferSword ? 1000 : (preferAxe ? 0 : 2)) : (isAxeB && preferAxe ? 1000 : 0);
            const sa = scoreGearItem(a.name) + getSimpleEnchantBonus(a) + bonusA - (isItemNearlyBroken(a, 10) ? 500 : 0);
            const sb = scoreGearItem(b.name) + getSimpleEnchantBonus(b) + bonusB - (isItemNearlyBroken(b, 10) ? 500 : 0);
            return sb - sa || (b.attackDamage || 0) - (a.attackDamage || 0);
        });
    const fallback = weapons.length > 0 ? weapons : items
        .filter(i => i.name.endsWith('_pickaxe') || i.name.endsWith('_shovel'))
        .sort((a, b) => (scoreGearItem(b.name) - (isItemNearlyBroken(b, 10) ? 500 : 0)) - (scoreGearItem(a.name) - (isItemNearlyBroken(a, 10) ? 500 : 0)));
    const chosen = fallback[0];
    if (chosen) {
        if (isItemNearlyBroken(chosen, 2)) {
            bot._horizonLowDurabilityWarning = { item: chosen.name, code: 'LOW_DURABILITY' };
            return null;
        }
        bot._horizonLowDurabilityWarning = null;
        if (bot.heldItem?.name === chosen.name && !isItemNearlyBroken(bot.heldItem, 10)) return chosen;
        try {
            await bot.equip(chosen, 'hand');
            return chosen;
        } catch {
            return null;
        }
    }
    // В Энде/Аду/другом измерении без оружия: экстренно выдаём алмазный меч (чтобы не бить эндермена землёй!)
    if (isNonOverworldDimension(bot) && bot._horizonHasOp !== false && opts.allowEmergencyWeapon !== false) {
        const now = Date.now();
        if (now - (bot._lastEmergencySwordGiveAt || 0) >= 6000) {
            bot._lastEmergencySwordGiveAt = now;
            const botName = bot.username || 'HorizonBot';
            const res = await runServerSlashCommand(bot, `/give ${botName} minecraft:diamond_sword 1`, { timeoutMs: 1800 }).catch(() => null);
            if (res?.ok) {
                let sw = (bot.inventory?.items?.() || []).find(i => i?.name === 'diamond_sword');
                if (!sw) {
                    await new Promise(r => setTimeout(r, 180));
                    sw = (bot.inventory?.items?.() || []).find(i => i?.name === 'diamond_sword');
                }
                if (sw) {
                    await bot.equip?.(sw, 'hand').catch(() => {});
                    return sw;
                }
            }
        }
    }
    return null;
}

export function isNonOverworldDimension(bot) {
    const dim = getDimensionName(bot).toLowerCase();
    return Boolean(dim && !dim.includes('overworld'));
}

function needsPickaxeForBlock(block) {
    const name = String(block?.name || '');
    if (!name || name === 'air' || name === 'cave_air' || name === 'void_air') return false;
    if (name.endsWith('_log') || name.endsWith('_stem') || name.endsWith('_planks') || name === 'chest' || name === 'crafting_table') return false;
    if (name.includes('dirt') || name.includes('grass_block') || name === 'sand' || name === 'gravel' || name === 'clay' || name === 'soul_sand' || name === 'soul_soil') return false;
    if (name.includes('leaves') || name.includes('wool') || name.includes('torch') || name === 'cobweb' || name === 'vine' || name === 'snow') return false;
    return true;
}

/**
 * Экстренная выдача и экипировка алмазной кирки вне Обычного мира (Энд/Ад/другие измерения),
 * чтобы бот никогда не ломал end_stone/камень/обсидиан голыми руками под ударами мобов.
 */
export async function ensureNonOverworldPickaxe(bot, block = null, opts = {}) {
    if (!bot?.inventory?.items) return { ok: false, reason: 'no_inventory' };
    if (!isNonOverworldDimension(bot)) return { ok: false, inOverworld: true };

    const blkName = String(block?.name || '');
    const rawDigMs = (block && typeof bot.digTime === 'function') ? Number(bot.digTime(block)) : 0;
    const isSlowDig = Number.isFinite(rawDigMs) && rawDigMs > 1200;
    if (!opts.force && block && !needsPickaxeForBlock(block) && !isSlowDig) {
        return { ok: false, notNeeded: true };
    }

    const needsDiamondTier = blkName === 'obsidian' || blkName === 'crying_obsidian' || blkName === 'ancient_debris' || blkName === 'respawn_anchor';
    const pickCandidates = findMatchingInventoryItems(bot, 'pickaxe')
        .filter(i => !isItemNearlyBroken(i, 5))
        .sort((a, b) => scoreGearItem(b.name) - scoreGearItem(a.name));
    const best = pickCandidates[0] || null;
    const bestGoodEnough = Boolean(best) && (
        needsDiamondTier
            ? (best.name === 'diamond_pickaxe' || best.name === 'netherite_pickaxe')
            : (!isSlowDig || best.name === 'diamond_pickaxe' || best.name === 'netherite_pickaxe' || best.name === 'iron_pickaxe')
    );

    if (bestGoodEnough) {
        if (bot.heldItem?.name !== best.name) {
            await bot.equip?.(best, 'hand').catch(() => {});
        }
        return { ok: true, gave: false, item: best };
    }

    if (bot._horizonHasOp === false) {
        if (best && bot.heldItem?.name !== best.name) {
            await bot.equip?.(best, 'hand').catch(() => {});
            return { ok: true, gave: false, item: best, weak: true };
        }
        return { ok: false, noOp: true };
    }

    const now = Date.now();
    if (!opts.force && now - (bot._lastEmergencyPickaxeGiveAt || 0) < 6000) {
        if (best && bot.heldItem?.name !== best.name) {
            await bot.equip?.(best, 'hand').catch(() => {});
            return { ok: true, gave: false, item: best };
        }
        return { ok: false, cooldown: true };
    }
    bot._lastEmergencyPickaxeGiveAt = now;

    const botName = bot.username || 'HorizonBot';
    const res = await runServerSlashCommand(bot, `/give ${botName} minecraft:diamond_pickaxe 1`, { timeoutMs: 1800 }).catch(() => null);
    if (!res?.ok) {
        return { ok: false, failedGive: true };
    }
    let fresh = findMatchingInventoryItems(bot, 'pickaxe')
        .filter(i => !isItemNearlyBroken(i, 5))
        .sort((a, b) => scoreGearItem(b.name) - scoreGearItem(a.name))[0] || null;
    if (!fresh) {
        await new Promise(r => setTimeout(r, 180));
        fresh = findMatchingInventoryItems(bot, 'pickaxe')
            .filter(i => !isItemNearlyBroken(i, 5))
            .sort((a, b) => scoreGearItem(b.name) - scoreGearItem(a.name))[0] || null;
    }
    if (fresh) {
        await bot.equip?.(fresh, 'hand').catch(() => {});
    }
    if (opts.announce !== false && now - (bot._lastEmergencyPickaxeChatAt || 0) > 15000) {
        bot._lastEmergencyPickaxeChatAt = now;
        bot.chat?.('Нет подходящей кирки в этом измерении — выдаю себе алмазную кирку!');
    }
    return { ok: Boolean(fresh || res.ok), gave: true, item: fresh };
}

/**
 * Глобальная защита bot.dig вне Обычного мира (Энд/Ад/др.):
 * - до копки твёрдого блока без кирки (или digTime > 1.2с) мгновенно экипирует/выдаёт алмазную кирку;
 * - если копка идёт > 2с (или > 1.2с без кирки) или бот получает урон от мобов — прерывает копку,
 *   выдаёт кирку и не даёт забить бота насмерть, пока он бьёт камень рукой.
 */
export function installNonOverworldDigGuard(bot) {
    if (!bot || typeof bot.dig !== 'function' || bot._horizonNonOverworldDigGuard) return;
    const origDig = bot.dig.bind(bot);
    bot._horizonNonOverworldDigGuard = true;
    bot._origDig = origDig;

    bot.dig = async function guardedNonOverworldDig(block, ...rest) {
        if (!block || !isNonOverworldDimension(bot)) {
            return origDig(block, ...rest);
        }

        const blkName = String(block?.name || '');
        const isObsidian = blkName === 'obsidian' || blkName === 'crying_obsidian' || blkName === 'respawn_anchor' || blkName === 'ancient_debris' || blkName === 'ender_chest';
        const heldIsPick = String(bot.heldItem?.name || '').endsWith('_pickaxe') && !isItemNearlyBroken(bot.heldItem, 5);
        const initialDigMs = typeof bot.digTime === 'function' ? Number(bot.digTime(block)) : 0;

        if ((needsPickaxeForBlock(block) && !heldIsPick) || (Number.isFinite(initialDigMs) && initialDigMs > 1200 && !isObsidian)) {
            await ensureNonOverworldPickaxe(bot, block).catch(() => {});
        }

        const afterDigMs = typeof bot.digTime === 'function' ? Number(bot.digTime(block)) : 0;
        const nowHeldPick = String(bot.heldItem?.name || '').endsWith('_pickaxe') && !isItemNearlyBroken(bot.heldItem, 5);
        if (!isObsidian && Number.isFinite(afterDigMs) && afterDigMs > 2000 && !nowHeldPick) {
            if (hasNearbyHostile(bot, 8)) {
                throw new Error('aborted_slow_barehand_dig_under_attack');
            }
        }

        const runAttempt = (timeoutMs) => new Promise((resolve, reject) => {
            let settled = false;
            const startHp = Number(bot.health ?? 20);
            let timer = null;

            const cleanup = () => {
                if (timer) { clearTimeout(timer); timer = null; }
                bot.off?.('health', onHealth);
            };
            const abortWith = (reason) => {
                if (settled) return;
                settled = true;
                cleanup();
                try { bot.stopDigging?.(); } catch { /* ignore */ }
                reject(new Error(reason));
            };
            const onHealth = () => {
                if (Number(bot.health ?? startHp) < startHp && hasNearbyHostile(bot, 6.5)) {
                    abortWith('dig_aborted_damage');
                }
            };

            bot.on?.('health', onHealth);
            if (timeoutMs > 0) {
                timer = setTimeout(() => abortWith('dig_too_slow'), timeoutMs);
            }

            Promise.resolve(origDig(block, ...rest)).then(
                (val) => {
                    if (settled) return;
                    settled = true;
                    cleanup();
                    resolve(val);
                },
                (err) => {
                    if (settled) return;
                    settled = true;
                    cleanup();
                    reject(err);
                }
            );
        });

        const firstLimitMs = isObsidian ? 12000 : (nowHeldPick ? 2600 : 1400);
        try {
            return await runAttempt(firstLimitMs);
        } catch (err) {
            if (err?.message === 'dig_too_slow' && !isObsidian) {
                const pickRes = await ensureNonOverworldPickaxe(bot, block, { force: true }).catch(() => null);
                if (pickRes?.ok && !hasNearbyHostile(bot, 4.0)) {
                    return await runAttempt(2400);
                }
            }
            throw err;
        }
    };
}

export async function equipBestToolForBlock(bot, block) {
    if (!block) return;
    const name = block.name || '';
    let category = null;
    if (name.endsWith('_log') || name.endsWith('_stem') || name.endsWith('_planks') || name === 'chest' || name === 'crafting_table') {
        category = 'axe';
    } else if (name.includes('dirt') || name.includes('grass_block') || name === 'sand' || name === 'gravel' || name === 'clay') {
        category = 'shovel';
    } else if (name.includes('leaves') || name.includes('wool')) {
        category = 'hoe';
    } else {
        category = 'pickaxe';
    }
    const candidates = findMatchingInventoryItems(bot, category)
        .sort((a, b) => (scoreGearItem(b.name) - (isItemNearlyBroken(b, 10) ? 500 : 0)) - (scoreGearItem(a.name) - (isItemNearlyBroken(a, 10) ? 500 : 0)));
    const best = candidates[0] || (category === 'axe' || category === 'shovel' ? null : findBestInventoryItem(bot, category));
    if (category === 'pickaxe' && isNonOverworldDimension(bot)) {
        const rawDigMs = typeof bot.digTime === 'function' ? Number(bot.digTime(block)) : 0;
        const brokenOrMissing = !best || isItemNearlyBroken(best, 5) || (Number.isFinite(rawDigMs) && rawDigMs > 1500 && best.name !== 'diamond_pickaxe' && best.name !== 'netherite_pickaxe');
        if (brokenOrMissing) {
            const emPick = await ensureNonOverworldPickaxe(bot, block).catch(() => null);
            if (emPick?.ok) return;
        }
    }
    if (!best && (category === 'axe' || category === 'shovel')) {
        // Нет нужного инструмента: не ломать кирку/меч/лопату/мотыгу о ствол/землю — убрать из руки
        const held = String(bot.heldItem?.name || '');
        if (/_(pickaxe|sword|shovel|hoe|axe)$/.test(held)) {
            try {
                await bot.unequip?.('hand');
            } catch {
                // ignore unequip error
            }
        }
        bot._horizonNoToolFor = category;
        return;
    }
    bot._horizonNoToolFor = null;
    if (best) {
        if (isItemNearlyBroken(best, 2)) {
            bot._horizonLowDurabilityWarning = { item: best.name, code: 'LOW_DURABILITY' };
            return;
        }
        bot._horizonLowDurabilityWarning = null;
        if (bot.heldItem?.name === best.name && !isItemNearlyBroken(bot.heldItem, 10)) return;
        try {
            await bot.equip(best, 'hand');
            return;
        } catch {
            // fallback to pathfinder tool
        }
    }
    try {
        await bot.tool?.equipForBlock?.(block);
    } catch {
        // ignore
    }
}

/**
 * Умная экипировка оружия/инструмента/брони/тотема по категории или имени, включая левую руку ('off-hand').
 */
export async function equipSmart(bot, targetOrCategory, destination = 'hand') {
    const items = bot.inventory?.items() || [];
    if (items.length === 0) {
        return { ok: false, message: 'Инвентарь пуст, нечего взять.' };
    }

    if (targetOrCategory === 'armor') {
        const equipped = [];
        for (const [cat, slot, slotIdx] of [
            ['helmet', 'head', 5],
            ['chestplate', 'torso', 6],
            ['leggings', 'legs', 7],
            ['boots', 'feet', 8],
        ]) {
            const best = findBestInventoryItem(bot, cat);
            if (best) {
                const worn = bot.inventory?.slots?.[slotIdx];
                if (worn) {
                    const wornScore = scoreGearItem(worn.name) + getSimpleEnchantBonus(worn);
                    const bestScore = scoreGearItem(best.name) + getSimpleEnchantBonus(best);
                    if (bestScore <= wornScore) continue;
                }
                try {
                    await bot.equip(best, slot);
                    equipped.push(ruLabel(best.name));
                } catch {
                    // ignore single slot failure
                }
            }
        }
        const offhandItem = findBestInventoryItem(bot, 'totem_of_undying') || findBestInventoryItem(bot, 'shield');
        if (offhandItem) {
            try {
                await bot.equip(offhandItem, 'off-hand');
                equipped.push(`${ruLabel(offhandItem.name)} (лев. рука)`);
            } catch {
                // ignore
            }
        }
        if (equipped.length === 0) {
            return makeSkillResult({ ok: false, code: SKILL_CODES.MISSING_ITEM, message: 'У меня в инвентаре нет брони.' });
        }
        return makeSkillResult({ ok: true, code: SKILL_CODES.OK, message: `Надел: ${equipped.join(', ')}.` });
    }

    const best = findBestInventoryItem(bot, targetOrCategory);
    if (!best) {
        const uniqueNames = [...new Set((bot.inventory?.items() || []).map(i => i.name))];
        const availableRu = uniqueNames.slice(0, 12).map(n => ruLabel(n));
        const whereRu = destination === 'off-hand' ? 'в левую руку' : 'в руку';
        const availText = availableRu.length > 0
            ? `У меня в инвентаре нет ${ruLabel(targetOrCategory)}, есть только: ${availableRu.join(', ')}. Что именно взять ${whereRu}?`
            : 'Инвентарь пуст, нечего взять.';
        return makeSkillResult({
            ok: false,
            code: SKILL_CODES.MISSING_ITEM,
            status: 'missing_equip_item',
            hand: destination || 'hand',
            availableItems: uniqueNames,
            message: availText,
        });
    }

    let slot = destination || 'hand';
    if (slot !== 'off-hand') {
        if (best.name.endsWith('_helmet') || best.name === 'turtle_helmet') slot = 'head';
        else if (best.name.endsWith('_chestplate') || best.name === 'elytra') slot = 'torso';
        else if (best.name.endsWith('_leggings')) slot = 'legs';
        else if (best.name.endsWith('_boots')) slot = 'feet';
    }

    try {
        await bot.equip(best, slot);
        const whereRu = slot === 'off-hand' ? 'в левую руку' : (slot === 'hand' ? 'в руку' : 'на себя');
        return { ok: true, item: best.name, message: `Взял ${whereRu}: ${ruLabel(best.name)}.` };
    } catch (err) {
        return { ok: false, message: `Не удалось экипировать ${ruLabel(best.name)}: ${err?.message || 'ошибка'}.` };
    }
}

async function pillarUp(bot, blocks = 3) {
    const item = (bot.inventory?.items() || []).find(i => BUILDING_BLOCKS.has(i.name));
    if (!item) return false;
    try {
        await bot.equip(item, 'hand');
    } catch {
        return false;
    }
    const startY = Math.floor(bot.entity.position.y);
    for (let step = 0; step < blocks; step++) {
        if (bot.interrupt_code) return false;
        const pos = bot.entity.position.floored();
        const below = bot.blockAt(pos.offset(0, -1, 0));
        if (!below || below.name === 'air') break;
        bot.setControlState('jump', true);
        await new Promise(r => setTimeout(r, 220));
        try {
            await bot.placeBlock(below, new Vec3(0, 1, 0));
        } catch {
            // ignore single miss
        }
        bot.setControlState('jump', false);
        await new Promise(r => setTimeout(r, 120));
        if (bot.entity.position.y >= startY + blocks - 0.2) break;
    }
    return true;
}

function isEntityAlive(bot, entity) {
    return Boolean(entity && bot.entities?.[entity.id] && entity.isValid !== false);
}

async function stepBackFromEntity(bot, targetEntity, desiredDist = 5.2, durationMs = 700) {
    bot.pathfinder?.setGoal?.(null);
    const deadline = Date.now() + durationMs;
    while (Date.now() < deadline && !bot.interrupt_code && isEntityAlive(bot, targetEntity)) {
        const d = bot.entity.position.distanceTo(targetEntity.position);
        if (d >= desiredDist) break;
        const dx = bot.entity.position.x - targetEntity.position.x;
        const dz = bot.entity.position.z - targetEntity.position.z;
        const safeDir = chooseSafeCombatDir(bot, dx, dz);
        if (!safeDir) {
            break; // Сзади и по бокам обрыв/лава — стоим на месте, не падаем!
        }
        await bot.look(safeDir.yaw, 0, true);
        setCtrl(bot, 'forward', true);
        setCtrl(bot, 'sprint', true);
        if (bot.entity.isCollidedHorizontally && bot.entity.onGround) {
            setCtrl(bot, 'jump', true);
        } else if (!bot.entity.isInWater) {
            setCtrl(bot, 'jump', false);
        }
        await new Promise(r => setTimeout(r, 60));
    }
    setCtrl(bot, 'forward', false);
    setCtrl(bot, 'sprint', false);
    if (!bot.entity.isInWater) setCtrl(bot, 'jump', false);
}

function getPotionInfoText(item) {
    try {
        return [
            item.name,
            item.customName,
            item.displayName,
            item.components ? JSON.stringify(item.components) : '',
            item.nbt ? JSON.stringify(item.nbt) : '',
        ].filter(Boolean).join(' ').toLowerCase();
    } catch {
        return String(item?.name || '').toLowerCase();
    }
}

const HARMFUL_POTION_RE = /harming|instant_damage|poison|weakness|slowness|wither|infested|oozing|weaving|wind_charged/;

/**
 * Экстренное использование зелий при низком ХП и отсутствии еды (или в огне/лаве):
 * - взрывные/туманные зелья кидает строго под себя (pitch = -Math.PI/2)
 * - обычные зелья выпивает; вредные (яд/урон) игнорирует.
 */
export async function useEmergencyPotion(bot, opts = {}) {
    const items = bot?.inventory?.items?.() || [];
    const candidates = items.filter(i =>
        i.name === 'splash_potion' || i.name === 'lingering_potion' || i.name === 'potion'
    );
    if (candidates.length === 0) return { ok: false };

    const scored = [];
    for (const item of candidates) {
        const info = getPotionInfoText(item);
        if (HARMFUL_POTION_RE.test(info)) continue;
        let score = 0;
        if (item.name === 'splash_potion') score += 50;
        else if (item.name === 'lingering_potion') score += 35;
        else score += 20;

        if (opts.inFire && /fire_resistance/i.test(info)) score += 100;
        if (/healing|instant_health/i.test(info)) score += 60;
        else if (/regeneration/i.test(info)) score += 45;
        else if (/turtle_master|absorption/i.test(info)) score += 30;
        else if (/fire_resistance/i.test(info)) score += 15;
        scored.push({ item, score });
    }

    if (scored.length === 0) return { ok: false };
    scored.sort((a, b) => b.score - a.score);
    const best = scored[0].item;

    try {
        await bot.equip(best, 'hand');
        if (best.name === 'splash_potion' || best.name === 'lingering_potion') {
            await bot.look?.(bot.entity?.yaw || 0, -Math.PI / 2, true);
            bot.activateItem?.();
            await new Promise(r => setTimeout(r, 80));
            bot.deactivateItem?.();
            return { ok: true, kind: 'splash', item: best.name };
        }
        await bot.consume?.();
        return { ok: true, kind: 'drink', item: best.name };
    } catch {
        return { ok: false };
    }
}

function hasNearbyHostile(bot, maxRange = 5.5) {
    if (!bot?.entity?.position || !bot?.entities) return false;
    const pos = bot.entity.position;
    for (const id in bot.entities) {
        const e = bot.entities[id];
        if (!e || e.id === bot.entity.id || !e.position) continue;
        if (isEntityAlive(bot, e) && mc.isHostile(e) && pos.distanceTo(e.position) <= maxRange) {
            return true;
        }
    }
    return false;
}

/**
 * Выбирает наиболее опасного враждебного моба вокруг бота (360°) и охраняемых игроков:
 * 1) недавний атакующий по боту (удар в спину/сбоку -> мгновенный разворот);
 * 2) любой враг вплотную к боту (<= 5.5 м);
 * 3) враг в радиусе `guardRadius` от охраняемых игроков.
 */
export function pickBestGuardThreat(bot, owners = [], guardRadius = 12) {
    if (!bot?.entity?.position) return null;
    const now = Date.now();
    const scanRadius = Math.max(guardRadius + 6, 18);

    const candidates = Object.values(bot.entities || {})
        .filter(e => e && e.id !== bot.entity.id && e.position && isEntityAlive(bot, e) && mc.isHostile(e));

    let best = null;
    let bestScore = -Infinity;

    for (const mob of candidates) {
        const dBot = bot.entity.position.distanceTo(mob.position);
        if (dBot > scanRadius) continue;

        let minOwnerDist = Infinity;
        for (const o of owners) {
            if (o?.position) {
                minOwnerDist = Math.min(minOwnerDist, mob.position.distanceTo(o.position));
            }
        }
        const mobDistLimit = ['phantom', 'ghast', 'blaze', 'vex', 'breeze'].includes(mob.name)
            ? Math.max(guardRadius + 10, 22)
            : guardRadius;
        if (dBot > 5.5 && minOwnerDist > mobDistLimit) continue;

        const score = scoreHostileThreat(bot, mob, owners, { now, guardRadius });
        if (score > bestScore) {
            bestScore = score;
            best = mob;
        }
    }

    return best;
}

export function findMatchingMob(bot, target, radius = 32, excludeIds = null) {
    const want = String(target || 'hostile').toLowerCase().trim();
    const list = world.getNearbyEntities(bot, radius).filter(e =>
        e && e.id !== bot.entity.id && e.type !== 'player' && (!excludeIds || !excludeIds.has(e.id))
    );
    const matched = (want === 'hostile' || want === 'enemy' || want === 'enemies')
        ? list.filter(e => mc.isHostile(e))
        : list.filter(e => {
            const nm = String(e.name || '').toLowerCase();
            const dn = String(e.displayName || '').toLowerCase();
            return nm === want || dn === want || nm.endsWith(`:${want}`);
        });
    if (matched.length <= 1 || !bot?.entity?.position) return matched[0] || null;

    // Приоритет целям на том же уровне Y и в прямой видимости (не залипать на мобе в 30 блоках за горой!)
    const botPos = bot.entity.position;
    const eye = botPos.offset ? botPos.offset(0, 1.62, 0) : new Vec3(botPos.x, botPos.y + 1.62, botPos.z);
    const canCheckLos = typeof bot.blockAt === 'function';
    let best = matched[0];
    let bestScore = Infinity;
    for (const e of matched) {
        if (!e.position) continue;
        const dist = botPos.distanceTo(e.position);
        const dy = Math.abs(e.position.y - botPos.y);
        const los = canCheckLos && e.position.offset
            ? hasClearSightBetween(bot, eye, e.position.offset(0, 1.0, 0))
            : true;
        const score = dist + dy * 2.5 + (los ? 0 : 14);
        if (score < bestScore) {
            bestScore = score;
            best = e;
        }
    }
    return best;
}

/**
 * Умный бой с мобами:
 * - крипер: удар и безопасный отход без падения в обрыв/лаву;
 * - уклонение от летящих стрел и снарядов (перпендикулярно траектории);
 * - правильные криты по таймингу падения (прыжок -> фаза падения vy < -0.05 -> удар) в дуэли (1–2 врага);
 * - в толпе 3–5+ врагов: отход от центра толпы с быстрыми ударами на дистанции (без прыжка в толпу);
 * - при сталкивании в яму: экстренный побег вверх (escapePit); при малом ХП без еды — экстренные зелья.
 */
export function getMinArmorRemainingDurability(bot) {
    const slots = bot?.inventory?.slots;
    if (!slots) return Infinity;
    let minRem = Infinity;
    let hasAnyArmor = false;
    for (const idx of [5, 6, 7, 8]) {
        const it = slots[idx];
        if (!it || !it.name) continue;
        hasAnyArmor = true;
        if (it.maxDurability > 0 && it.durabilityUsed != null) {
            minRem = Math.min(minRem, Math.max(0, it.maxDurability - it.durabilityUsed));
        }
    }
    return hasAnyArmor ? minRem : 0;
}

/**
 * Протокол выживания «Бункер SOS»:
 * замуровывается в герметичный кокон 1x2 (или закапывается на 3 бл. вниз при отсутствии блоков),
 * ставит _horizonInSosBunker = true, сохраняет запрос sos_resupply_permission и просит хозяина помочь.
 */
export async function activateSosBunkerProtocol(bot, opts = {}) {
    if (!bot?.entity?.position) return null;
    const ownerName = opts.ownerName || bot._horizonAgent?._horizonOwner || Object.keys(bot.players || {}).find(u => u !== bot.username) || null;
    const say = opts.say || ((msg) => bot._horizonAgent?.openChat?.(msg) ?? skills.log(bot, msg));

    bot._horizonInSosBunker = true;
    bot.pathfinder?.setGoal?.(null);

    let buildBlock = (bot.inventory?.items?.() || []).find(i => BUILDING_BLOCKS.has(i.name));
    if (!buildBlock && !opts.noOp && bot._horizonHasOp !== false && typeof bot._client?.write === 'function') {
        const botName = bot.username || 'HorizonBot';
        const gRes = await runServerSlashCommand(bot, `/give ${botName} minecraft:cobblestone 16`, { timeoutMs: 1800 }).catch(() => null);
        if (gRes?.ok) {
            await new Promise(r => setTimeout(r, 180));
            buildBlock = (bot.inventory?.items?.() || []).find(i => BUILDING_BLOCKS.has(i.name));
        }
    }
    const placed = [];
    const base = bot.entity.position.floored();
    let mode = 'cocoon';

    if (buildBlock && typeof bot.placeBlock === 'function' && typeof bot.blockAt === 'function') {
        try {
            await bot.equip?.(buildBlock, 'hand');
            const wallOffsets = [
                [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1],
                [1, 1, 0], [-1, 1, 0], [0, 1, 1], [0, 1, -1],
                [0, 2, 0],
            ];
            for (const [dx, dy, dz] of wallOffsets) {
                const targetPos = base.offset(dx, dy, dz);
                const cur = bot.blockAt(targetPos);
                if (cur && cur.boundingBox === 'block') continue;
                const support = bot.blockAt(targetPos.offset(0, -1, 0));
                if (support && support.boundingBox === 'block') {
                    await bot.placeBlock(support, new Vec3(0, 1, 0)).catch(() => {});
                    placed.push(targetPos);
                } else if (dx === 0 && dy === 2 && dz === 0) {
                    // Ставим крышу через валидный единичный faceVector от верхней стены [1,1,0] -> [1,2,0] -> [0,2,0]
                    const wallTop = bot.blockAt(base.offset(1, 1, 0));
                    if (wallTop && wallTop.boundingBox === 'block') {
                        await bot.placeBlock(wallTop, new Vec3(0, 1, 0)).catch(() => {});
                        const helper = bot.blockAt(base.offset(1, 2, 0));
                        if (helper && helper.boundingBox === 'block') {
                            await bot.placeBlock(helper, new Vec3(-1, 0, 0)).catch(() => {});
                            placed.push(targetPos);
                        }
                    }
                }
            }
        } catch {
            // ignore place errors
        }
    } else if (typeof bot.dig === 'function' && typeof bot.blockAt === 'function') {
        mode = 'burrow';
        for (let d = 1; d <= 3; d++) {
            const below = bot.blockAt(base.offset(0, -d, 0));
            if (below && below.name !== 'bedrock' && below.boundingBox === 'block') {
                await equipBestToolForBlock(bot, below).catch(() => {});
                await bot.dig(below).catch(() => {});
            }
        }
    }

    const posNow = bot.entity.position.floored();
    const minArmor = getMinArmorRemainingDurability(bot);
    const needsFood = !findBestInventoryItem(bot, 'food');
    const needsArmor = minArmor <= 15;
    bot._horizonSosPending = {
        pos: posNow,
        placed,
        mode,
        ownerName,
        needsFood,
        needsArmor,
        noOp: Boolean(opts.noOp),
        createdAt: Date.now(),
    };

    const coordsStr = `[${posNow.x}, ${posNow.y}, ${posNow.z}]`;
    const needParts = [];
    if (needsFood) needParts.push('еды');
    if (needsArmor) needParts.push('брони');
    const needText = needParts.length ? needParts.join(' и ') : 'помощи';
    say(`SOS! Критическое состояние (${Math.round(bot.health ?? 0)} ХП), нет ${needText} — замуровался в бункере ${coordsStr}. Подойди и скинь вещи или напиши «разрешаю», чтобы выдать через /give!`);
    return bot._horizonSosPending;
}

/**
 * Завершает SOS-бункер после выдачи /give или получения вещей от хозяина:
 * надевает броню, ест, разбирает кокон и снимает _horizonInSosBunker.
 */
export async function resolveSosBunkerResupply(agent, opts = {}) {
    const bot = agent?.bot;
    const sos = bot?._horizonSosPending;
    if (!bot || !sos) return { ok: false, message: 'Бот сейчас не в SOS-бункере.' };
    if (opts.noOp || sos.noOp) {
        const p = sos.pos || bot.entity.position.floored();
        return {
            ok: false,
            noOp: true,
            message: `Читы/OP выключены — не могу использовать /give. Подойди к бункеру [${p.x}, ${p.y}, ${p.z}] и скинь еду или броню!`,
        };
    }

    const runSlash = opts.runSlash || (async (cmd) => agent?._runServerSlash?.(cmd));
    const targetName = bot.username || agent.name || 'HorizonBot';
    if (sos.needsFood) {
        await runSlash(`/give ${targetName} cooked_beef 16`);
    }
    if (sos.needsArmor) {
        await runSlash(`/give ${targetName} iron_chestplate 1`);
        await runSlash(`/give ${targetName} iron_helmet 1`);
    }
    await equipSmart(bot, 'armor').catch(() => {});
    await eatBestFood(bot, { silent: true }).catch(() => {});

    // Разбираем выход из кокона
    for (const p of (sos.placed || []).slice(0, 4)) {
        const blk = bot.blockAt?.(p);
        if (blk && blk.boundingBox === 'block' && typeof bot.dig === 'function') {
            await equipBestToolForBlock(bot, blk).catch(() => {});
            await bot.dig(blk).catch(() => {});
        }
    }
    bot._horizonInSosBunker = false;
    bot._horizonSosPending = null;
    return {
        ok: true,
        message: 'Выдал припасы, экипировался и выхожу из бункера — возвращаюсь к работе!',
    };
}

/** Извлекает остаток прочности предмета (учитывая durabilityUsed и 1.20.5+/1.21.6 componentMap/nbt damage). */
export function getItemDurabilityInfo(item) {
    if (!item?.name) return null;
    const maxD = Number(item.maxDurability || 0);
    if (!maxD) return null;
    let used = item.durabilityUsed;
    if (used == null && item.componentMap && typeof item.componentMap.get === 'function') {
        const dmg = item.componentMap.get('damage');
        if (dmg != null) used = Number(dmg?.data ?? dmg?.value ?? dmg);
    }
    if (used == null && Array.isArray(item.components)) {
        const dmgComp = item.components.find(c => c?.type === 'damage' || c?.name === 'damage');
        if (dmgComp != null) used = Number(dmgComp.data ?? dmgComp.value ?? 0);
    }
    if (used == null && item.nbt?.value?.Damage?.value != null) {
        used = Number(item.nbt.value.Damage.value);
    }
    used = Number.isFinite(Number(used)) ? Math.max(0, Number(used)) : 0;
    const remaining = Math.max(0, maxD - used);
    const pct = Math.round((remaining / maxD) * 100);
    return { remaining, max: maxD, used, pct };
}

/**
 * Инспектор прочности снаряжения (рука, левая рука, слоты брони 5..8 и инвентарь).
 */
export function formatDurabilityReport(bot, targetCategory = null) {
    if (!bot) return 'Инвентарь недоступен.';
    const seen = new Set();
    const allItems = [];
    const pushItem = (it, slotTag) => {
        if (!it || !it.name || seen.has(it)) return;
        seen.add(it);
        allItems.push({ item: it, slotTag });
    };
    if (bot.heldItem) pushItem(bot.heldItem, 'в руке');
    const slots = bot.inventory?.slots || {};
    const armorSlots = [[5, 'на голове'], [6, 'на груди'], [7, 'на ногах'], [8, 'на ступнях'], [45, 'в лев. руке']];
    for (const [idx, tag] of armorSlots) {
        if (slots[idx]) pushItem(slots[idx], tag);
    }
    for (const it of (bot.inventory?.items?.() || [])) {
        pushItem(it, 'в инвентаре');
    }

    const matchesCat = (name, cat) => {
        if (!cat) return /_(sword|pickaxe|axe|shovel|hoe|helmet|chestplate|leggings|boots)$/.test(name) || ['bow', 'crossbow', 'shield', 'trident', 'mace', 'elytra', 'shears', 'flint_and_steel'].includes(name);
        if (cat === 'armor') return /_(helmet|chestplate|leggings|boots)$/.test(name) || name === 'elytra' || name === 'turtle_helmet';
        if (cat === 'axe') return name.endsWith('_axe') && !name.endsWith('_pickaxe');
        if (['sword', 'pickaxe', 'shovel', 'hoe', 'helmet', 'chestplate', 'leggings', 'boots'].includes(cat)) return name.endsWith(`_${cat}`);
        return name === cat || matchesFamily(cat, name);
    };

    const matched = allItems.filter(({ item }) => matchesCat(item.name, targetCategory));
    if (matched.length === 0) {
        if (targetCategory === 'armor') return 'На мне сейчас нет брони и в инвентаре её тоже нет.';
        if (targetCategory === 'sword') return 'У меня сейчас нет меча (ни в руке, ни в инвентаре).';
        if (targetCategory === 'pickaxe') return 'У меня сейчас нет кирки (ни в руке, ни в инвентаре).';
        if (targetCategory === 'axe') return 'У меня сейчас нет топора (ни в руке, ни в инвентаре).';
        if (targetCategory === 'bow') return 'У меня сейчас нет лука (ни в руке, ни в инвентаре).';
        if (targetCategory === 'shield') return 'У меня сейчас нет щита (ни в руке, ни в инвентаре).';
        if (targetCategory) return `У меня сейчас нет предмета «${ruLabel(targetCategory)}» (ни на себе, ни в инвентаре).`;
        return 'У меня сейчас нет экипировки с прочностью.';
    }

    const parts = matched.slice(0, 6).map(({ item, slotTag }) => {
        const d = getItemDurabilityInfo(item);
        const nameRu = ruLabel(item.name) || item.name;
        if (!d) return `${nameRu} (${slotTag})`;
        return `${nameRu} (${slotTag}): ${d.remaining}/${d.max} (${d.pct}%)`;
    });
    return `Прочность: ${parts.join('; ')}.`;
}

/**
 * Безопасное дистанционное уничтожение кристалла Энда (НИКОГДА не подходит ближе 9 бл.).
 */
export async function destroyEndCrystalSafe(bot, maxRange = 48, opts = {}) {
    if (!bot?.entity?.position || !bot.entities) {
        return makeSkillResult({ ok: false, code: SKILL_CODES.FAILED, message: 'Не вижу мир.' });
    }
    const items = bot.inventory?.items?.() || [];
    const hasBowAndArrows = Boolean(
        (items.find(i => i.name === 'bow') || items.find(i => i.name === 'crossbow')) &&
        items.find(i => i.name === 'arrow' || i.name === 'spectral_arrow' || i.name === 'tipped_arrow')
    );
    if (!hasBowAndArrows) {
        return makeSkillResult({
            ok: false,
            code: SKILL_CODES.MISSING_ITEM,
            message: 'У меня нет лука и стрел, а ломать кристалл Энда вблизи опасно — взорвётся!',
        });
    }

    let crystal = null;
    let bestDist = Infinity;
    if (opts.targetEntity?.position && opts.targetEntity.isValid !== false) {
        crystal = opts.targetEntity;
        bestDist = bot.entity.position.distanceTo(crystal.position);
    } else {
        const exclude = opts.excludeIds || null;
        for (const id in bot.entities) {
            const e = bot.entities[id];
            if (!e || !e.position || e.isValid === false) continue;
            if (exclude && (exclude instanceof Map ? (exclude.get(e.id) || 0) >= 2 : exclude.has?.(e.id))) continue;
            const n = String(e.name || '').toLowerCase();
            if (n !== 'end_crystal' && n !== 'ender_crystal') continue;
            const d = bot.entity.position.distanceTo(e.position);
            if (d <= maxRange && d < bestDist) {
                bestDist = d;
                crystal = e;
            }
        }
    }
    if (!crystal) {
        return makeSkillResult({
            ok: false,
            code: SKILL_CODES.NOT_FOUND,
            message: `В радиусе ${maxRange} бл. кристалл Энда не найден.`,
        });
    }

    // Если ближе 10 бл. — сначала отойти на безопасную дистанцию >= 10 бл.
    if (bestDist < 10.0) {
        await stepBackFromEntity(bot, crystal, 11.0, 900);
        bestDist = bot.entity.position.distanceTo(crystal.position);
    }
    if (bestDist < 9.0) {
        return makeSkillResult({
            ok: false,
            code: SKILL_CODES.HAZARD,
            message: 'Слишком близко к кристаллу Энда (< 9 бл.) — отменяю выстрел, чтобы не погибнуть от взрыва!',
        });
    }

    // Проверяем железную решётку прямо на линии выстрела, чтобы не стрелять в клетку впустую
    if (typeof bot.blockAt === 'function') {
        const fromEye = bot.entity.position.offset(0, bot.entity.eyeHeight ?? 1.62, 0);
        const toCenter = crystal.position.offset(0, 1.0, 0);
        const dx = toCenter.x - fromEye.x;
        const dy = toCenter.y - fromEye.y;
        const dz = toCenter.z - fromEye.z;
        const distLine = Math.hypot(dx, dy, dz);
        const steps = Math.min(220, Math.ceil(distLine / 0.4));
        for (let s = 1; s < steps; s++) {
            const t = s / steps;
            const blk = bot.blockAt(new Vec3(
                Math.floor(fromEye.x + dx * t),
                Math.floor(fromEye.y + dy * t),
                Math.floor(fromEye.z + dz * t),
            ));
            if (blk?.name === 'iron_bars') {
                return makeSkillResult({
                    ok: false,
                    code: SKILL_CODES.BLOCKED,
                    caged: true,
                    message: 'Кристалл Энда закрыт железной решёткой — с лука не пробить!',
                });
            }
        }
    }

    const shotOk = await shootBowAtEntity(bot, crystal, setCtrl, {
        abortOnEndHazard: true,
        abortAnyHostileRange: 4.5,
        ignoreCeiling: true,
    });
    return makeSkillResult({
        ok: Boolean(shotOk),
        code: shotOk ? SKILL_CODES.OK : SKILL_CODES.FAILED,
        message: shotOk
            ? `Сбил кристалл Энда выстрелом из лука с безопасной дистанции (${Math.round(bestDist)} бл.)!`
            : 'Не удалось попасть по кристаллу Энда.',
    });
}

export async function fightMobSmart(bot, target = 'hostile', count = 1, radius = 32, opts = {}) {
    if (opts.forceBow) {
        const invItems = bot.inventory?.items?.() || [];
        const hasBow = Boolean(invItems.find(i => i.name === 'bow' || i.name === 'crossbow'));
        const hasArrows = Boolean(invItems.find(i => i.name === 'arrow' || i.name === 'spectral_arrow' || i.name === 'tipped_arrow'));
        if (!hasBow || !hasArrows) {
            const msg = 'У меня нет лука и стрел для дистанционной атаки.';
            if (!opts.silent) skills.log(bot, msg);
            return opts.returnDetail ? makeSkillResult({ ok: false, code: SKILL_CODES.MISSING_ITEM, message: msg }) : false;
        }
    }
    bot.modes?.pause?.('cowardice');
    bot.modes?.pause?.('self_defense');
    bot._horizonCombatBusy = true;
    setCtrl(bot, 'sneak', false);
    let defeated = 0;
    const goalCount = Math.max(1, Math.min(32, Number(count) || 1));
    let shieldRaised = false;
    let lastPotionAt = 0;
    const fightStartHp = Number(bot.health ?? 20);
    let lastArchetype = 'melee';

    try {
        for (let i = 0; i < goalCount; i++) {
            if (bot.interrupt_code) break;
            const gazeMob = i === 0 ? bot._horizonGazeTargetEntity : null;
            if (i === 0 && gazeMob) bot._horizonGazeTargetEntity = null;
            const preferredMob = opts.targetEntity || gazeMob;
            let mob = (i === 0 && preferredMob && isEntityAlive(bot, preferredMob))
                ? preferredMob
                : findMatchingMob(bot, target, radius);
            if (!mob) {
                if (defeated === 0 && !opts.silent) {
                    skills.log(bot, `Рядом не найден: ${ruLabel(target)}.`);
                }
                break;
            }

            await equipBestWeapon(bot);
            let isGolem = mob.name === 'iron_golem';
            let isCreeper = mob.name === 'creeper';
            let isRanged = ['skeleton', 'stray', 'pillager', 'bogged'].includes(mob.name);
            lastArchetype = String(bot.game?.dimension || '').includes('nether')
                ? 'nether'
                : (isRanged ? 'ranged' : (computeCrowdKiteVector(bot).count >= 3 ? 'crowd' : 'melee'));
            const combatStartY = bot.entity.position.y;
            shieldRaised = false;

            if (isGolem && bot.entity.position.distanceTo(mob.position) < 6.5 &&
                bot.entity.position.y < mob.position.y + 2.2 && countBuildingBlocks(bot) >= 3) {
                await pillarUp(bot, 3);
            }

            const startedAt = Date.now();
            let lastHit = 0;
            let lastJumpAt = 0;
            let airborneFarSince = 0;
            let targetLockUntil = 0;
            let lastStrafeAt = 0;
            let lastLavaCheckAt = 0;
            let approachBestDist = bot.entity.position.distanceTo(mob.position);
            let lastApproachAt = startedAt;
            let lastEscapeUpAt = 0;
            let triedUnstuck = false;
            let digToTargetMode = false;
            let lastNavSig = '';
            const strafeState = { sign: 1, lastFlipAt: 0 };
            let creeperMovements = isCreeper ? createSafeMovements(bot, { canDig: false, allowSprinting: true }) : null;
            let isAirborneRangedMob = ['ghast', 'blaze', 'phantom', 'vex', 'breeze', 'ender_dragon', 'wither', 'allay', 'parrot', 'bat', 'bee'].includes(mob.name) ||
                (mob.position.y - bot.entity.position.y > 3.2 && !mob.onGround);
            while (isEntityAlive(bot, mob) && !bot.interrupt_code && Date.now() - startedAt < 55000) {
                if (!bot?.entity?.position || !mob?.position) break;
                isGolem = mob.name === 'iron_golem';
                isCreeper = mob.name === 'creeper';
                isRanged = ['skeleton', 'stray', 'pillager', 'bogged'].includes(mob.name);
                if (isCreeper && !creeperMovements) {
                    creeperMovements = createSafeMovements(bot, { canDig: false, allowSprinting: true });
                }
                isAirborneRangedMob = ['ghast', 'blaze', 'phantom', 'vex', 'breeze', 'ender_dragon', 'wither', 'allay', 'parrot', 'bat', 'bee'].includes(mob.name) ||
                    (mob.position.y - bot.entity.position.y > 3.2 && !mob.onGround);
                const now = Date.now();
                let dist = bot.entity.position.distanceTo(mob.position);

                if (opts.guardOwner?.position) {
                    const guardRanged = analyzeRangedThreatsForTarget(bot, opts.guardOwner, 22);
                    const ownerHp = getPlayerHealthInfo(bot, opts.guardOwner);
                    const primaryRanged = guardRanged?.primary;
                    if (primaryRanged) {
                        const incomingArrow = primaryRanged.kind === 'projectile';
                        const aimingAtLowHpOwner = ownerHp.isLowHp && primaryRanged.urgency >= 550 &&
                            !(primaryRanged.shooter?.id === mob.id && dist <= 3.5);
                        if (incomingArrow || aimingAtLowHpOwner) {
                            break;
                        }
                    }
                }

                if (now - lastLavaCheckAt >= 2500) {
                    lastLavaCheckAt = now;
                    await sealDangerLavaNear(bot, bot.entity.position, { radius: 3.0, maxBlocks: 1, cooldownMs: 2500 });
                }

                // Если рядом появился шипящий крипер или ударил другой враг (Threat Scoring) — переключаемся!
                const ignitedNear = anyCreeperIgnitedNear(bot, 4.5);
                if (ignitedNear && ignitedNear.id !== mob.id) {
                    mob = ignitedNear;
                    dist = bot.entity.position.distanceTo(mob.position);
                    digToTargetMode = false;
                    lastNavSig = '';
                }
                const closerThreat = Object.values(bot.entities || {}).find(e => {
                    if (!e || e.id === mob.id || !e.position || !isEntityAlive(bot, e) || !mc.isHostile(e)) return false;
                    const dE = bot.entity.position.distanceTo(e.position);
                    // 1. Удар в упор — всегда перехватываем
                    if (bot._lastAttackerId === e.id && now - (bot._lastHurtAt || 0) <= 1500 && dE <= 4.5 && dist > 3.0) {
                        return true;
                    }
                    // 2. Пикирующий фантом в упор (<= 4.2 бл.) — срочный перехват, не бросаем наземных врагов на далёких летунов
                    if (e.name === 'phantom' && dE <= 4.2) {
                        return true;
                    }
                    // 3. Если текущая цель — фантом в воздухе, а наземный враг БЛИЖЕ его (или в <= 14 бл. при парящем фантоме) -> переключаемся на наземного с топором/мечом!
                    if (mob.name === 'phantom' && e.name !== 'phantom' && (dE < dist - 0.5 || (dist > 8.0 && Number(mob.velocity?.y ?? 0) >= -0.04 && dE <= 14.0))) {
                        return true;
                    }
                    if (now < targetLockUntil) return false;
                    return dE <= 3.5 && dist > 4.2 && scoreHostileThreat(bot, e, [], { now }) > scoreHostileThreat(bot, mob, [], { now });
                });
                if (closerThreat) {
                    mob = closerThreat;
                    dist = bot.entity.position.distanceTo(mob.position);
                    approachBestDist = dist;
                    lastApproachAt = now;
                    targetLockUntil = now + 1800;
                    digToTargetMode = false;
                    lastNavSig = '';
                    await equipBestWeapon(bot, mob.name === 'phantom' ? { preferAxe: true } : {});
                }

                if (dist > radius + 14) break;

                // 1. Тактическое отступление при критическом ХП (без тотема) или толпе + экстренный хил + Бункер SOS
                const hasTotemOffhand = bot.inventory?.slots?.[45]?.name === 'totem_of_undying';
                const crowdPreview = computeCrowdKiteVector(bot);
                const ownerCritHp = opts.guardOwner && getPlayerHealthInfo(bot, opts.guardOwner).isLowHp;
                const minArmorRem = getMinArmorRemainingDurability(bot);
                const hasFoodNow = Boolean(findBestInventoryItem(bot, 'food'));
                const hasHealPotionNow = Boolean((bot.inventory?.items?.() || []).find(i =>
                    i.name === 'potion' || i.name === 'splash_potion' || i.name === 'golden_apple' || i.name === 'enchanted_golden_apple'
                ));
                const critHpTrigger = ((bot.health ?? 20) <= 8 && !hasTotemOffhand) || ((bot.health ?? 20) <= 10 && crowdPreview.count >= 3);
                if (!ownerCritHp && critHpTrigger) {
                    const awayDir = chooseSafeCombatDir(
                        bot,
                        bot.entity.position.x - mob.position.x,
                        bot.entity.position.z - mob.position.z
                    );
                    if (awayDir) {
                        await safeCombatMove(bot, awayDir, 380, setCtrl, { sprint: true });
                    }
                    await eatBestFood(bot, { silent: true }).catch(() => {});
                    await equipBestWeapon(bot, mob?.name === 'phantom' ? { preferAxe: true } : {}).catch(() => {});
                    if ((bot.health ?? 20) <= 10 && now - lastPotionAt > 3500) {
                        lastPotionAt = now;
                        await useEmergencyPotion(bot, { inFire: Boolean(bot.entity.isInLava) });
                        await equipBestWeapon(bot);
                    }
                    if (!hasFoodNow && !hasHealPotionNow && (minArmorRem <= 15 || (bot.health ?? 20) <= 8)) {
                        await activateSosBunkerProtocol(bot, {
                            ownerName: opts.guardOwner?.username || null,
                            noOp: Boolean(opts.noOp),
                            say: opts.say,
                        });
                        return false;
                    }
                    if ((bot.health ?? 20) < 14 && (bot.food ?? 20) < 16) {
                        break;
                    }
                }

                // 1b. Экстренное зелье при низком ХП и отсутствии еды (или критически низком ХП)
                const hasFood = Boolean(findBestInventoryItem(bot, 'food'));
                if (((bot.health ?? 20) <= 10 && !hasFood) || (bot.health ?? 20) <= 7) {
                    if (now - lastPotionAt > 3500) {
                        lastPotionAt = now;
                        await useEmergencyPotion(bot, { inFire: Boolean(bot.entity.isInLava) });
                        await equipBestWeapon(bot);
                    }
                }

                // 2. Если в бою реально зажали в яму и рядом никого в упор — выбираемся наверх
                if (dist > 3.5 && bot.entity.position.y < combatStartY - 1.8 &&
                    isTrulyTrappedInPit(bot, Math.max(combatStartY, mob.position.y))) {
                    await escapePit(bot, Math.max(combatStartY, mob.position.y), mob.position);
                    continue;
                }

                // 3. Заранее видим ВСЕ летящие стрелы/снаряды: быстрый спринт-стрейф без замедления щитом,
                // а если стрела в упор (<= 5 тиков) или зажат — разворот лицом + щит!
                const projThreat = detectIncomingProjectileThreat(bot, 22);
                if (projThreat) {
                    if (projThreat.dodgeDir && !projThreat.preferShield) {
                        if (shieldRaised) {
                            try { bot.deactivateItem?.(); } catch { /* ignore */ }
                            shieldRaised = false;
                        }
                        await safeCombatMove(bot, projThreat.dodgeDir, 280, setCtrl, { sprint: true, jumpIfBlocked: false });
                        continue;
                    }
                    // Стрела в упор или мульти-перекрёстный огонь без коридора: лицом к стреле + щит!
                    try {
                        if (projThreat.entity?.position) {
                            await bot.lookAt?.(projThreat.entity.position, true);
                        }
                    } catch { /* ignore */ }
                    if (!shieldRaised && canRaiseShield(bot, now)) {
                        try {
                            bot.activateItem?.(true);
                            shieldRaised = true;
                        } catch {
                            // ignore
                        }
                    }
                    if (projThreat.dodgeDir) {
                        await safeCombatMove(bot, projThreat.dodgeDir, 170, setCtrl, { sprint: false });
                        continue;
                    }
                }

                if (mob.name === 'creeper') {
                    const ignited = isCreeperIgnited(mob);
                    const coolingDown = Date.now() - lastHit < 850;
                    const awayCreeper = chooseSafeCombatDir(
                        bot,
                        bot.entity.position.x - mob.position.x,
                        bot.entity.position.z - mob.position.z
                    );
                    // Максимально быстрая застройка: если крипер шипит в < 3.6 бл. ИЛИ некуда убежать (< 4.5 бл.)!
                    if (ignited && (dist < 3.6 || (!awayCreeper && dist < 4.5))) {
                        await placeBlastShieldBlock(bot, mob.position);
                        if (!shieldRaised && canRaiseShield(bot, now)) {
                            try {
                                await bot.lookAt?.(mob.position.offset(0, 0.9, 0), true);
                                bot.activateItem?.(true);
                                shieldRaised = true;
                            } catch {
                                // ignore
                            }
                        }
                    }
                    if ((ignited || coolingDown) && dist < 5.6) {
                        bot.pathfinder?.setGoal?.(null);
                        if (awayCreeper) {
                            // Мгновенный спринт-отрыв, чтобы крипер потух и не взорвался!
                            if (shieldRaised && dist >= 3.6) {
                                try { bot.deactivateItem?.(); } catch { /* ignore */ }
                                shieldRaised = false;
                            }
                            await safeCombatMove(bot, awayCreeper, 360, setCtrl, {
                                sprint: !shieldRaised,
                                jumpIfBlocked: true,
                            });
                        } else {
                            await stepBackFromEntity(bot, mob, 5.6, 420);
                        }
                        if (ignited && isEntityAlive(bot, mob) && bot.entity.position.distanceTo(mob.position) < 3.8) {
                            await placeBlastShieldBlock(bot, mob.position);
                        }
                        continue;
                    }
                    if (ignited && dist < 6.2) {
                        await new Promise(r => setTimeout(r, 90));
                        continue;
                    }
                    if (dist > 3.25) {
                        bot.pathfinder.setMovements(creeperMovements || createSafeMovements(bot, { canDig: false, allowSprinting: true }));
                        bot.pathfinder.setGoal(new GoalFollow(mob, 2.7), true);
                        await new Promise(r => setTimeout(r, 110));
                        continue;
                    }
                    bot.pathfinder.setGoal(null);
                    const hitCreeper = await performSprintKnockbackHit(bot, mob, setCtrl);
                    if (hitCreeper) {
                        lastHit = Date.now();
                    }
                    const postHitAway = chooseSafeCombatDir(
                        bot,
                        bot.entity.position.x - mob.position.x,
                        bot.entity.position.z - mob.position.z
                    );
                    if (postHitAway) {
                        await safeCombatMove(bot, postHitAway, 360, setCtrl, { sprint: true, jumpIfBlocked: true });
                    } else {
                        await stepBackFromEntity(bot, mob, 5.6, 450);
                    }
                    continue;
                }

                // 4. Толпа (3+ врагов рядом): меч для sweeping-ударов и 360°-переключение на ближайшего по кулдауну
                const crowd = computeCrowdKiteVector(bot);
                if (crowd.crowdMode) {
                    // Отстрел мелкого зомби из лука на подходе (6..18 бл.), пока основная толпа далеко
                    const isBabyMob121 = (e) => Boolean(e?.isBaby || (['zombie', 'husk', 'drowned', 'zombie_villager', 'zombified_piglin'].includes(e?.name) && e?.metadata?.[16] === true) || (e?.name === 'piglin' && e?.metadata?.[17] === true));
                    const babyFar = Object.values(bot.entities || {}).find(e =>
                        e && e.id !== bot.entity.id && e.position && isEntityAlive(bot, e) &&
                        isBabyMob121(e) &&
                        (() => { const d = bot.entity.position.distanceTo(e.position); return d >= 6 && d <= 18; })()
                    );
                    if (babyFar && dist > 5.0 && now - lastHit >= 1100) {
                        const shotOk = await shootBowAtEntity(bot, babyFar, setCtrl);
                        if (shotOk) {
                            lastHit = Date.now();
                            await equipBestWeapon(bot, { preferSword: true });
                            continue;
                        }
                    }

                    if (!bot.heldItem?.name?.endsWith('_sword')) {
                        await equipBestWeapon(bot, { preferSword: true });
                    }
                    // Sweep-Kite: полный 100% заряд меча + остановка на земле без спринта для Sweeping Attack
                    const cdCrowd = getWeaponCooldownMs(bot);
                    const crowdHostiles = Object.values(bot.entities || {})
                        .filter(e => e && e.id !== bot.entity.id && e.position && isEntityAlive(bot, e) && mc.isHostile(e))
                        .map(e => ({ e, d: bot.entity.position.distanceTo(e.position), isBaby: isBabyMob121(e) }))
                        .filter(x => x.d <= 3.55)
                        .sort((a, b) => (b.isBaby - a.isBaby) || (a.d - b.d));
                    const crowdTarget = crowdHostiles[0]?.e || mob;
                    const dTarget = bot.entity.position.distanceTo(crowdTarget.position);
                    if (dTarget <= 3.55 && now - lastHit >= cdCrowd) {
                        if (!isCombatWeaponItem(bot.heldItem)) {
                            await equipBestWeapon(bot, { preferSword: true }).catch(() => {});
                        }
                        if (shieldRaised) {
                            try { bot.deactivateItem?.(); } catch { /* ignore */ }
                            shieldRaised = false;
                        }
                        for (const k of ['forward', 'back', 'left', 'right', 'sprint', 'jump']) {
                            setCtrl(bot, k, false);
                        }
                        try {
                            await bot.lookAt(crowdTarget.position.offset(0, (crowdTarget.height || 1.8) * 0.75, 0), true);
                            bot.attack(crowdTarget);
                            lastHit = Date.now();
                            bot._lastAttackAt = lastHit;
                        } catch {
                            // ignore
                        }
                    }
                    if (crowd.dir) {
                        await safeCombatMove(bot, crowd.dir, 200, setCtrl, { sprint: true });
                        continue;
                    }
                }

                // 5. Дуэль (1–2 врага): лук против летающих/дальних целей, сближение со щитом и крит в падении
                if (dist <= 4.5 && digToTargetMode) {
                    digToTargetMode = false;
                    lastNavSig = '';
                    await equipBestWeapon(bot);
                }
                if (opts.forceBow) {
                    if (dist < 6.5) {
                        await stepBackFromEntity(bot, mob, 8.5, 450);
                        continue;
                    }
                    if (dist <= 26 && now - lastHit >= 1050) {
                        const shotOk = await shootBowAtEntity(bot, mob, setCtrl);
                        if (shotOk) {
                            lastHit = Date.now();
                            continue;
                        }
                    }
                }
                // Перехват пикирующего фантома: пре-прыжок заранее на 4.5..7.5 бл., чтобы фаза падения совпала с подлётом фантома!
                const phantomDiving = mob.name === 'phantom' && (Number(mob.velocity?.y ?? 0) < -0.04 || dist <= 4.2);
                const phantomPreJumpZone = phantomDiving && dist > 3.6 && dist <= 7.5 && (mob.position.y - bot.entity.position.y) <= 5.5;
                const phantomMeleeZone = mob.name === 'phantom' && dist <= 3.8 && (mob.position.y - bot.entity.position.y) <= 3.6;

                if (phantomPreJumpZone || phantomMeleeZone) {
                    airborneFarSince = 0;
                    await equipBestWeapon(bot, { preferAxe: true }).catch(() => {});
                    const weaponCd = getWeaponCooldownMs(bot);
                    const charged = Date.now() - lastHit >= Math.max(450, weaponCd - 120);

                    try {
                        if (isEntityAlive(bot, mob) && mob.position) {
                            await bot.lookAt?.(mob.position.offset(0, 0.3, 0), true);
                        }
                        if (phantomPreJumpZone && bot.entity.onGround && charged && now - lastJumpAt >= 650) {
                            // Пре-прыжок навстречу пикирующему фантому: через ~350 мс бот будет падать ровно при влёте фантома в <= 3.8 бл.!
                            lastJumpAt = now;
                            setCtrl(bot, 'sprint', false);
                            setCtrl(bot, 'jump', true);
                            await new Promise(r => setTimeout(r, 75));
                            setCtrl(bot, 'jump', false);

                            const interceptDeadline = Date.now() + 460;
                            while (!bot.interrupt_code && isEntityAlive(bot, mob) && Date.now() < interceptDeadline) {
                                await new Promise(r => setTimeout(r, 35));
                                if (!bot.entity?.position || !mob.position) break;
                                const curD = bot.entity.position.distanceTo(mob.position);
                                const vyNow = Number(bot.entity.velocity?.y ?? 0);
                                await bot.lookAt?.(mob.position.offset(0, 0.3, 0), true);
                                // Настоящий крит в падении (vy <= -0.08) ровно в момент подлёта фантома!
                                if (curD <= 3.8 && !bot.entity.onGround && vyNow <= -0.08) {
                                    await bot.attack?.(mob);
                                    lastHit = Date.now();
                                    bot._lastAttackAt = lastHit;
                                    break;
                                }
                                if (bot.entity.onGround && Date.now() - lastJumpAt > 200) break;
                            }
                            continue;
                        }
                        // Если фантом уже в упор (<= 3.6 бл.): бьём сразу заряженным топором (не тратим 400 мс на запоздалый прыжок!)
                        const liveDist = (bot.entity?.position && mob?.position)
                            ? bot.entity.position.distanceTo(mob.position)
                            : Infinity;
                        if (isEntityAlive(bot, mob) && liveDist <= 3.6 && charged) {
                            await bot.attack?.(mob);
                            lastHit = Date.now();
                            bot._lastAttackAt = lastHit;
                        }
                    } catch { /* ignore */ }
                    await new Promise(r => setTimeout(r, 90));
                    continue;
                }

                const invItemsNow = bot.inventory?.items?.() || [];
                const hasBowAndArrows = invItemsNow.some(i => i.name === 'bow' || i.name === 'crossbow') &&
                    invItemsNow.some(i => i.name === 'arrow' || i.name === 'spectral_arrow' || i.name === 'tipped_arrow');
                const anyCloseHostile = Object.values(bot.entities || {}).some(e =>
                    e && e.id !== bot.entity.id && e.position && isEntityAlive(bot, e) && mc.isHostile(e) &&
                    bot.entity.position.distanceTo(e.position) <= 5.2
                );

                // Дальняя дистанция (любой враг >= 7.5 бл. или летун > 4.5 бл., пока вплотную <= 5.2 никого нет): быстро берём ЛУК и стреляем!
                const airborneAbove = isAirborneRangedMob && hasBowAndArrows && !anyCloseHostile &&
                    (dist > 4.5 || (mob.position.y - bot.entity.position.y) > 2.2) && dist <= 32;
                const rangedFarGround = !isAirborneRangedMob && hasBowAndArrows && !anyCloseHostile &&
                    mob.name !== 'enderman' && dist >= 7.5 && dist <= 28;
                if (airborneAbove || rangedFarGround || (hasBowAndArrows && !anyCloseHostile && dist > 8.5 && digToTargetMode && dist <= 26)) {
                    const bowItem = invItemsNow.find(i => i.name === 'bow') || invItemsNow.find(i => i.name === 'crossbow');
                    if (bowItem && bot.heldItem?.name !== bowItem.name && typeof bot.equip === 'function') {
                        try { await bot.equip(bowItem, 'hand'); } catch { /* ignore */ }
                    }
                    if (now - lastHit >= 900) {
                        const shotOk = await shootBowAtEntity(bot, mob, setCtrl, {
                            abortCloseRange: mob.name === 'phantom' ? 4.5 : 5.2,
                            abortAnyHostileRange: 5.2,
                        });
                        if (shotOk) {
                            airborneFarSince = 0;
                            lastHit = Date.now();
                            // Как только враги подошли ближе 5.2 бл. — берём топор/меч; на дальней дистанции держим лук!
                            const curD = bot.entity?.position && mob?.position ? bot.entity.position.distanceTo(mob.position) : dist;
                            if (curD <= 5.2) {
                                await equipBestWeapon(bot, { preferAxe: mob.name === 'phantom' });
                            }
                            continue;
                        }
                    }
                    if (airborneAbove) {
                        await new Promise(r => setTimeout(r, 110));
                        continue;
                    }
                }
                if (anyCloseHostile || dist <= 5.2) {
                    if (bot.heldItem?.name === 'bow' || bot.heldItem?.name === 'crossbow') {
                        await equipBestWeapon(bot, { preferAxe: mob.name === 'phantom' }).catch(() => {});
                    }
                }
                if (mob.name === 'phantom' && !hasBowAndArrows) {
                    await equipBestWeapon(bot, { preferAxe: true }).catch(() => {});
                }
                if (isAirborneRangedMob && !hasBowAndArrows && (dist > 10.5 || (mob.position.y - bot.entity.position.y) > 8.0)) {
                    if (!airborneFarSince) airborneFarSince = now;
                    else if (now - airborneFarSince >= 2500) break; // без лука не висим столбом под кружащим фантомом
                } else {
                    airborneFarSince = 0;
                }
                if (dist > 3.65) {
                    const isDiggingNow = Boolean(bot.targetDigBlock || bot.pathfinder?.isMining?.());
                    // Если pathfinder сейчас копает блок — НЕ перебиваем взгляд (bot.look) и не перезапускаем копку!
                    // Иначе каждые 140мс сбрасывается прогресс копки и бот бесконечно «тыкает» блок по 0.2с!
                    if (isDiggingNow) {
                        await new Promise(r => setTimeout(r, 140));
                        continue;
                    }
                    if (mob.name === 'enderman' && !digToTargetMode && dist <= 20 && Math.abs(mob.position.y - bot.entity.position.y) <= 5 && typeof bot.look === 'function') {
                        try {
                            const dxE = mob.position.x - bot.entity.position.x;
                            const dzE = mob.position.z - bot.entity.position.z;
                            await bot.look(Math.atan2(-dxE, -dzE), -0.35, true);
                        } catch {
                            // ignore
                        }
                    }
                    const mobAim = isRanged ? isRangedMobAiming(mob) : null;
                    if (isRanged && dist >= 3.8 && dist <= 18 && (now - lastStrafeAt >= 360 || (mobAim?.usingItem && now - lastStrafeAt >= 260))) {
                        const tactic = computeArcherTactic(bot, mob, strafeState, now);
                        if (tactic?.dir) {
                            // Свободный боковой коридор: опускаем щит и делаем быстрый спринт-стрейф (100% скорость > 30% со щитом!)
                            if (shieldRaised) {
                                try { bot.deactivateItem?.(); } catch { /* ignore */ }
                                shieldRaised = false;
                                strafeState.shieldBurstUntil = 0;
                            }
                            lastStrafeAt = now;
                            await safeCombatMove(bot, tactic.dir, 240, setCtrl, {
                                sprint: true,
                                jumpIfBlocked: true,
                            });
                            lastNavSig = '';
                            continue;
                        }
                        // Некуда стрейфиться (зажат): разворачиваемся лицом к скелету и поднимаем щит!
                        if (!shieldRaised && canRaiseShield(bot, now)) {
                            try {
                                await bot.lookAt?.(mob.position.offset(0, 1.4, 0), true);
                                bot.activateItem?.(true);
                                shieldRaised = true;
                                strafeState.shieldBurstUntil = now + (tactic?.shieldBurstMs || 350);
                            } catch { /* ignore */ }
                        }
                    }
                    if (dist < approachBestDist - 0.65) {
                        approachBestDist = dist;
                        lastApproachAt = now;
                        triedUnstuck = false;
                    } else if (!triedUnstuck && !digToTargetMode && now - lastApproachAt >= 1500) {
                        triedUnstuck = true;
                        await unstuckMoveStep(bot, mob.position, setCtrl);
                        const afterDist = bot.entity?.position ? bot.entity.position.distanceTo(mob.position) : dist;
                        if (afterDist < approachBestDist - 0.5) {
                            approachBestDist = afterDist;
                            lastApproachAt = Date.now();
                            lastNavSig = '';
                            continue;
                        }
                    } else if (!isAirborneRangedMob && !digToTargetMode && now - lastApproachAt >= 1800) {
                        const mobHigher = mob.position.y > bot.entity.position.y + 3.0;
                        // Если цель наверху/на поверхности, а мы в яме — сначала вылезаем наверх на открытую площадь, а НЕ роем тоннель в гору!
                        if (mobHigher && now - lastEscapeUpAt >= 7000) {
                            lastEscapeUpAt = now;
                            bot.pathfinder?.setGoal?.(null);
                            if (isNonOverworldDimension(bot) && countBuildingBlocks(bot) < 8 && bot._horizonHasOp !== false && now - (bot._lastEscapeBlocksGiveAt || 0) >= 15000) {
                                bot._lastEscapeBlocksGiveAt = now;
                                const botName = bot.username || 'HorizonBot';
                                await runServerSlashCommand(bot, `/give ${botName} minecraft:cobblestone 32`, { timeoutMs: 1800 }).catch(() => null);
                                await new Promise(r => setTimeout(r, 150));
                            }
                            const climbed = await escapePit(bot, Math.min(bot.entity.position.y + 10, mob.position.y), mob.position);
                            if (climbed) {
                                approachBestDist = bot.entity?.position ? bot.entity.position.distanceTo(mob.position) : dist;
                                lastApproachAt = Date.now();
                                triedUnstuck = false;
                                lastNavSig = '';
                                continue;
                            }
                        }
                        digToTargetMode = true;
                        lastNavSig = '';
                    }

                    // Если застряли на недостижимом далёком мобе за горой > 10с — пробуем выбраться наверх и переключиться на более близкого
                    if (!isAirborneRangedMob && digToTargetMode && dist > 11 && now - lastApproachAt >= 10000) {
                        if (now - lastEscapeUpAt >= 7000 && mob.position.y > bot.entity.position.y + 2.0) {
                            lastEscapeUpAt = now;
                            bot.pathfinder?.setGoal?.(null);
                            await escapePit(bot, Math.min(bot.entity.position.y + 10, mob.position.y), mob.position).catch(() => {});
                            lastApproachAt = Date.now();
                            digToTargetMode = false;
                            lastNavSig = '';
                            continue;
                        }
                        const alt = findMatchingMob(bot, target, radius, new Set([mob.id]));
                        if (alt && isEntityAlive(bot, alt)) {
                            mob = alt;
                            approachBestDist = bot.entity.position.distanceTo(mob.position);
                            lastApproachAt = Date.now();
                            digToTargetMode = false;
                            triedUnstuck = false;
                            lastNavSig = '';
                            continue;
                        }
                    }

                    // Ручная пробивка 1–2 блоков перегородки ТОЛЬКО вблизи моба (<= 9.5 бл.), а не тоннель на 30 блоков сквозь гору!
                    if (!isAirborneRangedMob && digToTargetMode && dist <= 9.5 && !hasNearbyHostile(bot, 3.6) && now - lastApproachAt >= 1800 && typeof bot.blockAt === 'function' && typeof bot.dig === 'function') {
                        bot.pathfinder?.setGoal?.(null);
                        const [fdx, fdz] = cardinalDirTo(bot.entity.position, mob.position);
                        const basePos = bot.entity.position.floored();
                        const dyBias = mob.position.y < bot.entity.position.y - 1 ? -1 : (mob.position.y > bot.entity.position.y + 1 ? 1 : 0);
                        const digTargets = dyBias > 0
                            ? [basePos.offset(0, 2, 0), basePos.offset(fdx, 1, fdz), basePos.offset(fdx, 2, fdz)]
                            : (dyBias < 0
                                ? [basePos.offset(fdx, 1, fdz), basePos.offset(fdx, 0, fdz), basePos.offset(fdx, -1, fdz)]
                                : [basePos.offset(fdx, 1, fdz), basePos.offset(fdx, 0, fdz)]);
                        let dugAny = false;
                        for (const bp of digTargets) {
                            if (hasNearbyHostile(bot, 3.6)) break;
                            const blk = bot.blockAt(bp);
                            if (!blk || !blk.name || blk.name === 'air' || blk.name === 'cave_air' || blk.name === 'void_air') continue;
                            if (blk.name === 'bedrock' || isFluidBlock(blk) || hasAdjacentFluid(bot, bp)) continue;
                            if (blk.boundingBox && blk.boundingBox !== 'block') continue;
                            await equipBestToolForBlock(bot, blk);
                            const estDigMs = typeof bot.digTime === 'function' ? Number(bot.digTime(blk)) : 0;
                            if (isNonOverworldDimension(bot) && Number.isFinite(estDigMs) && estDigMs > 2200) {
                                // Без быстрой кирки под мобами не стоим 15с в ручной копке
                                continue;
                            }
                            try {
                                await bot.lookAt?.(bp.offset(0.5, 0.5, 0.5), true);
                                await withTimeout(bot.dig(blk), 2300, () => {
                                    bot.stopDigging?.();
                                    return null;
                                });
                                dugAny = true;
                            } catch {
                                // ignore dig fail
                            }
                        }
                        if (dugAny) {
                            lastApproachAt = Date.now();
                        }
                    }

                    // Щит при сближении со скелетом НЕ зажимаем постоянно (иначе скорость падает до 30% и бот ловит стрелы!)
                    if (isRanged && shieldRaised && (!strafeState.shieldBurstUntil || now >= strafeState.shieldBurstUntil)) {
                        try { bot.deactivateItem?.(); } catch { /* ignore */ }
                        shieldRaised = false;
                    }
                    // Воздушный/пикирующий моб без лука: стоим на твёрдой земле и ждём пикирования <= 4.8 бл.
                    if (isAirborneRangedMob) {
                        bot.pathfinder?.setGoal?.(null);
                        setCtrl(bot, 'jump', false);
                        try {
                            if (isEntityAlive(bot, mob) && mob.position) {
                                await bot.lookAt?.(mob.position.offset(0, (mob.height || 1.0) * 0.5, 0), true);
                            }
                        } catch { /* ignore */ }
                        await new Promise(r => setTimeout(r, 150));
                        continue;
                    }
                    const preferClimbOut = digToTargetMode && (mob.position.y > bot.entity.position.y + 2.0 || dist > 11);
                    const wantSprint = dist > 6 && !shieldRaised && !digToTargetMode;
                    const navSig = `${mob.id}:${digToTargetMode ? 1 : 0}:${preferClimbOut ? 1 : 0}:${wantSprint ? 1 : 0}`;
                    if (navSig !== lastNavSig || !bot.pathfinder?.goal) {
                        if (digToTargetMode && !isAirborneRangedMob) {
                            const canTowerOut = preferClimbOut && countBuildingBlocks(bot) >= 3;
                            bot.pathfinder.setMovements(createSafeMovements(bot, {
                                canDig: true,
                                allowPlace: canTowerOut,
                                allow1by1towers: canTowerOut,
                                placeCost: canTowerOut ? 10 : 100,
                                digCost: preferClimbOut ? 26 : 8,
                                dontCreateFlow: true,
                                dontMineUnderFallingBlock: true,
                                allowSprinting: false,
                            }));
                            bot.pathfinder.setGoal(new GoalFollow(mob, 2.2), true);
                        } else {
                            bot.pathfinder.setMovements(createSafeMovements(bot, {
                                canDig: false,
                                allowPlace: false,
                                allow1by1towers: false,
                                allowSprinting: wantSprint,
                            }));
                            bot.pathfinder.setGoal(new GoalFollow(mob, 2.4), true);
                        }
                        lastNavSig = navSig;
                    }
                    await new Promise(r => setTimeout(r, 140));
                    continue;
                }

                lastNavSig = '';
                if (digToTargetMode) {
                    digToTargetMode = false;
                    await equipBestWeapon(bot);
                }
                if (shieldRaised) {
                    try { bot.deactivateItem?.(); } catch { /* ignore */ }
                    shieldRaised = false;
                }
                bot.pathfinder.setGoal(null);

                const jumpLeadMs = Math.max(30, getWeaponCooldownMs(bot) - 420);
                if (now - lastHit >= jumpLeadMs) {
                    if (!isCombatWeaponItem(bot.heldItem)) {
                        await equipBestWeapon(bot, mob?.name === 'phantom' ? { preferAxe: true } : {}).catch(() => {});
                    }
                    setCtrl(bot, 'sprint', false);
                    let hitOk = false;
                    if (!isGolem) {
                        const critRes = await performCriticalHit(bot, mob, setCtrl, {
                            lastAttackAt: lastHit,
                            shieldRaised,
                            returnDetail: true,
                        });
                        if (critRes?.aborted) {
                            if (critRes.reason === 'ignited_creeper') {
                                const cr = anyCreeperIgnitedNear(bot, 4.5);
                                if (cr) {
                                    await placeBlastShieldBlock(bot, cr.position);
                                    await stepBackFromEntity(bot, cr, 5.3, 600);
                                }
                            } else if (critRes.reason === 'incoming_projectile') {
                                const pt = detectIncomingProjectileThreat(bot, 12);
                                if (pt?.dodgeDir) {
                                    await safeCombatMove(bot, pt.dodgeDir, 200, setCtrl, { sprint: !canRaiseShield(bot) });
                                }
                            }
                            continue;
                        }
                        hitOk = Boolean(critRes?.ok);
                    } else {
                        try {
                            await bot.lookAt(mob.position.offset(0, (mob.height || 1.8) * 0.75, 0), true);
                            bot.attack(mob);
                            bot._lastAttackAt = Date.now();
                            hitOk = true;
                        } catch {
                            hitOk = false;
                        }
                    }
                    if (hitOk) {
                        lastHit = Date.now();
                    }
                } else if (dist < 2.1) {
                    const sideDir = chooseSafeCombatDir(
                        bot,
                        bot.entity.position.x - mob.position.x,
                        bot.entity.position.z - mob.position.z
                    );
                    if (sideDir) {
                        await safeCombatMove(bot, sideDir, 150, setCtrl);
                        continue;
                    }
                }
                await new Promise(r => setTimeout(r, 100));
            }

            if (shieldRaised) {
                try { bot.deactivateItem?.(); } catch { /* ignore */ }
                shieldRaised = false;
            }

            if (!isEntityAlive(bot, mob)) {
                defeated++;
                if (!hasNearbyHostile(bot, 8.0)) {
                    await pickupItems(bot, null, 7);
                }
            }
        }
    } finally {
        bot._horizonCombatBusy = false;
        bot.modes?.unpause?.('self_defense');
        bot.modes?.unpause?.('cowardice');
        if (shieldRaised) {
            try { bot.deactivateItem?.(); } catch { /* ignore */ }
        }
        bot.pathfinder?.setGoal?.(null);
        setCtrl(bot, 'forward', false);
        setCtrl(bot, 'sprint', false);
        setCtrl(bot, 'sneak', false);
        if (!bot.entity?.isInWater) setCtrl(bot, 'jump', false);
        const fightHpLost = Math.max(0, fightStartHp - Number(bot.health ?? fightStartHp));
        if (defeated > 0 || fightHpLost > 0) {
            getGlobalBrain(bot).recordCombatOutcome(lastArchetype, fightHpLost);
        }
    }

    if (opts.returnDetail) {
        return makeSkillResult({
            ok: defeated > 0,
            code: defeated > 0 ? SKILL_CODES.OK : SKILL_CODES.NOT_FOUND,
            count: defeated,
            message: defeated > 0 ? `Победил целей: ${defeated}.` : `Рядом не найден: ${ruLabel(target)}.`,
        });
    }
    return defeated > 0;
}

function cardinalDirTo(fromPos, toPos = null) {
    if (toPos) {
        const dx = toPos.x - fromPos.x;
        const dz = toPos.z - fromPos.z;
        if (Math.abs(dx) >= Math.abs(dz) && Math.abs(dx) > 0.2) {
            return [dx > 0 ? 1 : -1, 0];
        }
        if (Math.abs(dz) > 0.2) {
            return [0, dz > 0 ? 1 : -1];
        }
    }
    return [1, 0];
}

/**
 * Побег из ям, 1-блоковых столбов и необычных углублений:
 * 1) расчищает потолок над головой при необходимости,
 * 2) пробует выбраться через pathfinder с копкой и постановкой блоков,
 * 3) при неудаче ставит столб под себя (если есть блоки) или выкапывает 2-блоковую ступеньку вверх.
 */
export async function escapePit(bot, targetY = null, targetPos = null) {
    if (!bot?.entity?.position || bot.interrupt_code) return false;
    if (hasNearbyHostile(bot, 3.6)) return false;
    const goalY = targetY != null ? targetY : Math.floor(bot.entity.position.y) + 2;

    // 1. Расчищаем блок прямо над головой, если мешает выбраться
    const headClearPos = bot.entity.position.floored().offset(0, 2, 0);
    const overhead = bot.blockAt?.(headClearPos);
    if (overhead && overhead.name !== 'air' && overhead.name !== 'cave_air' && overhead.name !== 'bedrock' &&
        !isFluidBlock(overhead) && !hasAdjacentFluid(bot, headClearPos)) {
        await equipBestToolForBlock(bot, overhead);
        try {
            await bot.lookAt?.(headClearPos.offset(0.5, 0.5, 0.5), true);
            await bot.dig?.(overhead);
        } catch {
            // ignore
        }
    }

    // 2. Пытаемся выбраться через pathfinder (разрешаем 1x1 подстройку по верху, копка с высоким штрафом чтобы не бурить гору)
    if (isNonOverworldDimension(bot)) {
        await ensureNonOverworldPickaxe(bot, { name: 'end_stone' }).catch(() => {});
        if (countBuildingBlocks(bot) < 6 && bot._horizonHasOp !== false && Date.now() - (bot._lastEscapeBlocksGiveAt || 0) >= 15000) {
            bot._lastEscapeBlocksGiveAt = Date.now();
            const botName = bot.username || 'HorizonBot';
            await runServerSlashCommand(bot, `/give ${botName} minecraft:cobblestone 32`, { timeoutMs: 1800 }).catch(() => null);
            await new Promise(r => setTimeout(r, 150));
        }
    }
    const dest = targetPos || bot.entity.position.offset(2, Math.max(2, goalY - bot.entity.position.y), 0);
    try {
        bot.pathfinder.setMovements(createSafeMovements(bot, {
            canDig: true,
            allowPlace: true,
            allow1by1towers: true,
            placeCost: 10,
            digCost: 22,
            allowParkour: true,
            allowSprinting: false,
            maxDropDown: 3,
            liquidCost: 40,
        }));
        await withTimeout(
            bot.pathfinder.goto(new GoalNear(dest.x, goalY, dest.z, 2)),
            6000
        );
    } catch {
        // fallback to manual pillar / stair escape
    }
    bot.pathfinder?.setGoal?.(null);

    if (bot.entity.position.y >= goalY - 0.5) return true;

    // 3a. Если есть строительные блоки — ставим под себя до targetY
    const neededUp = Math.min(4, Math.max(1, Math.ceil(goalY - bot.entity.position.y)));
    if (countBuildingBlocks(bot) >= 1) {
        const upClear = bot.blockAt?.(bot.entity.position.floored().offset(0, 2, 0));
        if (!upClear || upClear.name === 'air' || upClear.name === 'cave_air') {
            await pillarUp(bot, neededUp);
        }
    }

    if (bot.entity.position.y >= goalY - 0.5) return true;

    // 3b. Если блоков нет (или над головой перекрытие) — выкапываем ступеньки вверх в сторону цели / стены!
    const [fx, fz] = cardinalDirTo(bot.entity.position, targetPos);
    const dirs = [[fx, fz], [-fz, fx], [fz, -fx], [-fx, -fz]];
    const pitHardDeadline = Date.now() + 25_000;

    try {
        for (let step = 0; step < 4 && !bot.interrupt_code && Date.now() < pitHardDeadline; step++) {
            if (hasNearbyHostile(bot, 3.6)) return false;
            if (bot.entity.position.y >= goalY - 0.5) break;
            const cur = bot.entity.position.floored();
            let stepped = false;

            for (const [dx, dz] of dirs) {
                if (bot.interrupt_code || Date.now() >= pitHardDeadline) break;
                const headPos = cur.offset(0, 2, 0);
                const legNext = cur.offset(dx, 1, dz);
                const headNext = cur.offset(dx, 2, dz);
                const stepBase = cur.offset(dx, 0, dz);

                const blocked = [headPos, legNext, headNext].some(p => {
                    const b = bot.blockAt?.(p);
                    return b && (b.name === 'bedrock' || isFluidBlock(b) || hasAdjacentFluid(bot, p));
                });
                if (blocked) continue;

                for (const p of [headPos, legNext, headNext]) {
                    const b = bot.blockAt?.(p);
                    if (b && b.name !== 'air' && b.name !== 'cave_air') {
                        await equipBestToolForBlock(bot, b);
                        try {
                            await bot.lookAt?.(p.offset(0.5, 0.5, 0.5), true);
                            await bot.dig?.(b);
                        } catch {
                            // continue
                        }
                    }
                }

                // Если под ступенькой пусто — попробуем поставить туда блок, если есть
                const baseBlk = bot.blockAt?.(stepBase);
                if ((!baseBlk || baseBlk.name === 'air' || baseBlk.name === 'cave_air') && countBuildingBlocks(bot) > 0) {
                    const blockItem = (bot.inventory?.items() || []).find(i => BUILDING_BLOCKS.has(i.name));
                    if (blockItem) {
                        try {
                            await skills.placeBlock(bot, blockItem.name, stepBase.x, stepBase.y, stepBase.z, 'bottom', true);
                        } catch {
                            // ignore
                        }
                    }
                }

                const baseAfter = bot.blockAt?.(stepBase);
                if (!baseAfter || baseAfter.name === 'air' || baseAfter.name === 'cave_air' || isFluidBlock(baseAfter)) {
                    continue;
                }

                // Прыжок + шаг вперёд на ступеньку (fx, Y+1, fz)
                try {
                    const yaw = Math.atan2(-dx, -dz);
                    await bot.look?.(yaw, 0, true);
                    setCtrl(bot, 'forward', true);
                    setCtrl(bot, 'jump', true);
                    await new Promise(r => setTimeout(r, 420));
                    setCtrl(bot, 'jump', false);
                    setCtrl(bot, 'forward', false);
                } catch {
                    setCtrl(bot, 'jump', false);
                    setCtrl(bot, 'forward', false);
                }
                stepped = true;
                break;
            }

            if (!stepped) break;
        }
    } finally {
        setCtrl(bot, 'jump', false);
        setCtrl(bot, 'forward', false);
        bot.pathfinder?.setGoal?.(null);
    }

    return bot.entity.position.y >= goalY - 0.5;
}

/**
 * Уходит в ближайшее укрытие (дом из MemoryBank, кровать/сундук/верстак или мини-укрытие),
 * если игрок пропал из текущего измерения, и спокойно ждёт возвращения игрока (защищаясь при угрозе).
 */
export async function retreatToShelterAndWait(bot, playerName, opts = {}) {
    if (!bot?.entity?.position) return 'interrupted';
    if (bot.players?.[playerName]?.entity?.position) return 'player_returned';

    const sayOnce = (msg) => {
        if (typeof bot._horizonSay === 'function') bot._horizonSay(msg);
        else skills.log(bot, msg);
    };

    let shelterPos = null;
    const mem = bot._memoryBank;
    if (mem?.recallPlace) {
        for (const key of ['дом', 'home', 'укрытие', 'shelter', 'база', 'base']) {
            const saved = mem.recallPlace(key);
            if (Array.isArray(saved) && saved.length >= 3) {
                shelterPos = new Vec3(saved[0], saved[1], saved[2]);
                break;
            }
        }
    }

    if (!shelterPos && typeof bot.findBlock === 'function') {
        const anchorIds = [...expandFamily('bed'), 'chest', 'trapped_chest', 'barrel', 'crafting_table']
            .map(n => bot.registry?.blocksByName?.[n]?.id)
            .filter(id => id != null);
        if (anchorIds.length > 0) {
            const anchor = bot.findBlock({ matching: anchorIds, maxDistance: 32 });
            if (anchor?.position) shelterPos = anchor.position.clone ? anchor.position.clone() : new Vec3(anchor.position.x, anchor.position.y, anchor.position.z);
        }
    }

    // Если хозяин в другом измерении и у бота есть OP — сначала пробуем телепортироваться к нему!
    if (!opts.noAutoTp && bot._horizonHasOp !== false && typeof bot._client?.write === 'function' && bot.players?.[playerName]) {
        const botName = bot.username || 'HorizonBot';
        const tpRes = await runServerSlashCommand(bot, `/tp ${botName} ${playerName}`, { timeoutMs: 2000 }).catch(() => null);
        if (tpRes?.ok) {
            await new Promise(r => setTimeout(r, 500));
            if (bot.players?.[playerName]?.entity?.position) {
                sayOnce(`Телепортировался к ${playerName} в его измерение и продолжаю следовать!`);
                return 'player_returned';
            }
        }
    }

    sayOnce(`Не вижу ${playerName} в этом измерении — застраиваюсь в укрытие и жду команды.`);

    if (shelterPos && bot.entity.position.distanceTo(shelterPos) > 3.0) {
        try {
            bot.pathfinder?.setMovements?.(createSafeMovements(bot, {
                canDig: false,
                allowPlace: false,
                allow1by1towers: false,
                allowSprinting: false,
            }));
            await withTimeout(
                bot.pathfinder?.goto?.(new GoalNear(shelterPos.x, shelterPos.y, shelterPos.z, 2.0)),
                12000,
                () => null
            );
        } catch {
            // ignore nav error, hold safest reachable spot
        }
        bot.pathfinder?.setGoal?.(null);
    }

    const pos = bot.entity.position;
    const roof2 = bot.blockAt?.(pos.offset(0, 2, 0));
    const roof3 = bot.blockAt?.(pos.offset(0, 3, 0));
    const hasRoof = (roof2 && roof2.boundingBox === 'block') || (roof3 && roof3.boundingBox === 'block');
    if (!shelterPos && !hasRoof) {
        let sheltered = false;
        if (countBuildingBlocks(bot) >= 20) {
            const built = await buildQuickShelter(bot, 5);
            sheltered = Boolean(built?.ok);
        }
        if (!sheltered && typeof bot.placeBlock === 'function' && typeof bot.blockAt === 'function') {
            // Быстрый герметичный кокон 1x2 за пару секунд (если блоков нет/не хватило на дом и есть OP — выдаём cobblestone 16)
            await activateSosBunkerProtocol(bot, { ownerName: playerName, say: () => {} }).catch(() => {});
        }
    }

    const startedAt = Date.now();
    const maxWaitMs = opts.maxWaitMs ?? Infinity;
    while (!bot.interrupt_code && Date.now() - startedAt < maxWaitMs) {
        if (bot.players?.[playerName]?.entity?.position) {
            sayOnce(`Снова вижу ${playerName}, продолжаю следовать.`);
            return 'player_returned';
        }

        const threat = pickBestGuardThreat(bot, [], 7.5);
        if (threat) {
            const hostilesCount = Object.values(bot.entities || {}).filter(e =>
                e && e.id !== bot.entity.id && e.position && isEntityAlive(bot, e) && mc.isHostile(e) &&
                bot.entity.position.distanceTo(e.position) <= 8.5
            ).length;
            if ((bot.health ?? 20) <= 8 || hostilesCount >= 3) {
                const awayDir = chooseSafeCombatDir(
                    bot,
                    bot.entity.position.x - threat.position.x,
                    bot.entity.position.z - threat.position.z
                );
                if (awayDir) {
                    await safeCombatMove(bot, awayDir, 320, setCtrl);
                } else if (bot.pathfinder?.goto) {
                    try {
                        const runTarget = bot.entity.position.offset(
                            (bot.entity.position.x - threat.position.x) * 2,
                            0,
                            (bot.entity.position.z - threat.position.z) * 2
                        );
                        bot.pathfinder.setMovements(createSafeMovements(bot, {
                            canDig: false,
                            allowPlace: false,
                            allow1by1towers: false,
                            allowSprinting: true,
                        }));
                        await withTimeout(
                            bot.pathfinder.goto(new GoalNear(runTarget.x, runTarget.y, runTarget.z, 2)),
                            1500,
                            () => null
                        );
                    } catch {
                        // ignore
                    }
                    bot.pathfinder?.setGoal?.(null);
                }
            } else {
                await fightMobSmart(bot, threat.name, 1, 10, { silent: true, targetEntity: threat });
            }
            continue;
        }

        setCtrl(bot, 'sneak', false);
        bot.pathfinder?.setGoal?.(null);
        await new Promise(r => setTimeout(r, opts.pollMs ?? 350));
    }
    return 'interrupted';
}

const LAVA_SCAN_SCRATCH_VEC = new Vec3(0, 0, 0);

/**
 * Быстро заделывает ближайшую опасную лаву строительным блоком во время боя/ходьбы/охраны
 * без вызовов findBlocks и без лишних аллокаций Vec3 при отсутствии лавы.
 */
export async function sealDangerLavaNear(bot, anchorPos = null, opts = {}) {
    if (!bot?.entity?.position || typeof bot.blockAt !== 'function') return 0;
    const now = Date.now();
    const cooldownMs = opts.cooldownMs ?? 1800;
    if (now - (bot._lastAutoLavaSealAt || 0) < cooldownMs) return 0;

    const hasBlockItem = () => (bot.inventory?.items?.() || []).find(i => BUILDING_BLOCKS.has(i.name));
    if (!hasBlockItem()) return 0;

    const center = anchorPos || bot.entity.position;
    const bx = Math.floor(center.x);
    const by = Math.floor(center.y);
    const bz = Math.floor(center.z);
    const cleanKey = `${bx},${by},${bz}`;
    if (!opts.force && bot._lastLavaCleanScan && bot._lastLavaCleanScan.key === cleanKey && (now - bot._lastLavaCleanScan.at) < cooldownMs) {
        return 0;
    }

    const radius = Math.max(1.5, Math.min(6, Number(opts.radius) || 3.5));
    const maxBlocks = Math.max(1, Math.min(4, Number(opts.maxBlocks) || 2));
    const rInt = Math.ceil(radius);
    const cxOff = center.x - bx;
    const czOff = center.z - bz;

    let lavaPositions = null;
    for (let dx = -rInt; dx <= rInt; dx++) {
        for (let dz = -rInt; dz <= rInt; dz++) {
            if (Math.hypot(dx + 0.5 - cxOff, dz + 0.5 - czOff) > radius) continue;
            for (let dy = -1; dy <= 1; dy++) {
                LAVA_SCAN_SCRATCH_VEC.x = bx + dx;
                LAVA_SCAN_SCRATCH_VEC.y = by + dy;
                LAVA_SCAN_SCRATCH_VEC.z = bz + dz;
                const b = bot.blockAt(LAVA_SCAN_SCRATCH_VEC);
                if (b && (b.name === 'lava' || b.name === 'flowing_lava')) {
                    if (!lavaPositions) lavaPositions = [];
                    lavaPositions.push(new Vec3(bx + dx, by + dy, bz + dz));
                }
            }
        }
    }

    if (!lavaPositions || lavaPositions.length === 0) {
        bot._lastLavaCleanScan = { key: cleanKey, at: now };
        return 0;
    }
    bot._lastLavaCleanScan = null;
    lavaPositions.sort((a, b) =>
        Math.hypot(a.x + 0.5 - center.x, a.y - center.y, a.z + 0.5 - center.z) -
        Math.hypot(b.x + 0.5 - center.x, b.y - center.y, b.z + 0.5 - center.z)
    );

    const prevHeldName = bot.heldItem?.name || null;
    let sealed = 0;

    for (const pos of lavaPositions) {
        if (sealed >= maxBlocks || bot.interrupt_code) break;
        const blockItem = hasBlockItem();
        if (!blockItem) break;
        const blk = bot.blockAt(pos);
        if (blk && blk.name !== 'lava' && blk.name !== 'flowing_lava') continue;

        const offsets = [[0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0]];
        for (const [ox, oy, oz] of offsets) {
            const ref = bot.blockAt(pos.offset ? pos.offset(ox, oy, oz) : new Vec3(pos.x + ox, pos.y + oy, pos.z + oz));
            if (ref && ref.name !== 'air' && ref.name !== 'cave_air' && ref.name !== 'void_air' && !isFluidBlock(ref)) {
                try {
                    if (typeof bot.placeBlock === 'function') {
                        await bot.equip?.(blockItem, 'hand');
                        await bot.placeBlock(ref, new Vec3(-ox, -oy, -oz));
                    } else {
                        await skills.placeBlock(bot, blockItem.name, pos.x, pos.y, pos.z, 'bottom', true);
                    }
                    sealed++;
                    bot._lastAutoLavaSealAt = Date.now();
                    break;
                } catch {
                    // try next support face
                }
            }
        }
    }

    if (sealed > 0 && opts.restoreWeapon !== false) {
        if (prevHeldName && !BUILDING_BLOCKS.has(prevHeldName)) {
            await equipBestWeapon(bot);
        } else {
            await equipBestWeapon(bot);
        }
    }
    return sealed;
}

const TANGLED_OBSTACLE_BLOCKS = new Set(['cobweb', 'sweet_berry_bush', 'powder_snow', 'vine']);

/**
 * Активное освобождение из препятствий: пролом паутины/кустов/листвы, застройка лавы впереди,
 * перепрыгивание 1-блочной ступеньки и боковой обход зацепа хитбоксом.
 */
export async function unstuckMoveStep(bot, targetPos = null, setCtrlArg = null) {
    if (!bot?.entity?.position || bot.interrupt_code) return false;
    const ctrl = setCtrlArg || setCtrl;
    const pos = bot.entity.position;
    const base = pos.floored ? pos.floored() : new Vec3(Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z));
    bot.pathfinder?.setGoal?.(null);

    // 1. Ломаем задерживающие блоки (паутина, кусты, рыхлый снег, лианы, листва у головы)
    if (typeof bot.blockAt === 'function' && typeof bot.dig === 'function') {
        const [fdx, fdz] = cardinalDirTo(pos, targetPos);
        const checkOffsets = [
            [0, 0, 0], [0, 1, 0],
            [fdx, 0, fdz], [fdx, 1, fdz],
        ];
        for (const [ox, oy, oz] of checkOffsets) {
            const b = bot.blockAt(base.offset(ox, oy, oz));
            if (!b?.name) continue;
            const isTangle = TANGLED_OBSTACLE_BLOCKS.has(b.name) ||
                (oy >= 1 && (ox !== 0 || oz !== 0) && b.name.endsWith('_leaves'));
            if (isTangle) {
                try {
                    await equipBestToolForBlock(bot, b);
                    await bot.lookAt?.(b.position?.offset ? b.position.offset(0.5, 0.5, 0.5) : base.offset(ox + 0.5, oy + 0.5, oz + 0.5), true);
                    await bot.dig(b);
                    return true;
                } catch {
                    // continue
                }
            }
        }
    }

    // 2. Если рядом мешает лава — пробуем заделать строительным блоком
    const sealed = await sealDangerLavaNear(bot, pos, { radius: 2.8, maxBlocks: 1, cooldownMs: 1200, restoreWeapon: false });
    if (sealed > 0) return true;

    // 3. Проверка 1-блочного уступа к цели -> спринт + прыжок вперёд
    const dx = targetPos ? targetPos.x - pos.x : 1;
    const dz = targetPos ? targetPos.z - pos.z : 0;
    const len = Math.hypot(dx, dz);
    const ux = len > 1e-4 ? dx / len : 1;
    const uz = len > 1e-4 ? dz / len : 0;
    if (typeof bot.blockAt === 'function' && pos.offset) {
        const feet = bot.blockAt(pos.offset(ux * 0.9, 0, uz * 0.9));
        const head = bot.blockAt(pos.offset(ux * 0.9, 1.1, uz * 0.9));
        const above = bot.blockAt(pos.offset(0, 2.0, 0));
        const solidFeet = feet && feet.name !== 'air' && feet.name !== 'cave_air' && (!feet.boundingBox || feet.boundingBox === 'block');
        const clearHead = !head || head.name === 'air' || head.name === 'cave_air' || head.boundingBox === 'empty';
        const clearAbove = !above || above.name === 'air' || above.name === 'cave_air' || above.boundingBox === 'empty';
        if (solidFeet && clearHead && clearAbove) {
            try {
                await bot.look?.(Math.atan2(-ux, -uz), 0, true);
                ctrl(bot, 'forward', true);
                ctrl(bot, 'sprint', true);
                ctrl(bot, 'jump', true);
                await new Promise(r => setTimeout(r, 220));
            } finally {
                ctrl(bot, 'jump', false);
                ctrl(bot, 'sprint', false);
                ctrl(bot, 'forward', false);
            }
            return true;
        }
    }

    // 4. Боковой безопасный шаг вокруг угла/препятствия с чередованием стороны и учётом EdgeBlacklist
    const bl = getEdgeBlacklist(bot);
    const primarySign = -(bot._unstuckSide || 1);
    const candidates = [
        { sign: primarySign, dir: chooseSafeCombatDir(bot, -uz * primarySign, ux * primarySign) },
        { sign: -primarySign, dir: chooseSafeCombatDir(bot, -uz * -primarySign, ux * -primarySign) },
        { sign: primarySign, dir: chooseSafeCombatDir(bot, -ux, -uz) },
    ];
    for (const cand of candidates) {
        if (!cand.dir) continue;
        const stepDest = {
            x: pos.x + cand.dir.dx * 1.4,
            y: pos.y,
            z: pos.z + cand.dir.dz * 1.4,
        };
        if (bl.isBlocked(pos, stepDest)) continue;
        bot._unstuckSide = cand.sign;
        await safeCombatMove(bot, cand.dir, 260, ctrl, { sprint: true, jumpIfBlocked: true });
        if (bot.entity?.position && bot.entity.position.distanceTo(pos) < 0.25) {
            bl.recordFailure(pos, stepDest, 'unstuck_blocked');
        }
        return true;
    }
    return false;
}

/**
 * Плавное бесконечное следование за игроком (идёт по следу игрока, повторяет прыжки,
 * перепрыгивает пропасти с разгона по физике и НИКОГДА не ломает блоки дома).
 */
export async function followPlayerSmart(bot, playerName, followDist = 3, opts = {}) {
    let lastKnownPos = bot.players?.[playerName]?.entity?.position?.clone?.() || null;
    const hasPlayerRecord = Boolean(bot.players?.[playerName]);
    if (!lastKnownPos && !hasPlayerRecord) {
        skills.log(bot, `Игрок ${playerName} сейчас не виден поблизости.`);
        return false;
    }

    bot.modes?.pause?.('cowardice');
    pruneStaleTrailForFollow(bot, playerName);
    let lastProgressPos = bot.entity.position.clone();
    let lastProgressAt = Date.now();
    let lastUnstuckAt = 0;
    let isChasing = false;
    let lostEntityAt = lastKnownPos ? 0 : Date.now();
    const trailState = { lastSig: '', lastAt: 0, lastPhysicsJumpAt: 0, lastMimicJumpAt: 0 };
    const walkWatchdog = new StagnationWatchdog();

    while (!bot.interrupt_code) {
        const entity = bot.players?.[playerName]?.entity;
        const now = Date.now();
        recordPlayerMotionTick(bot, now);

        if (entity?.position) {
            lostEntityAt = 0;
            lastKnownPos = entity.position.clone();
            // Авто-посадка в 2-местную лодку хозяина и авто-выход вслед за ним (не выкидывать, если сел по команде!)
            if (entity.vehicle && isTwoSeatBoatName(entity.vehicle.name) && !bot.vehicle) {
                const occ = getBoatOccupants(bot, entity.vehicle, playerName);
                if (occ.total < 2 && bot.entity.position.distanceTo(entity.vehicle.position) <= 10) {
                    await mountBoatSmart(bot, playerName, { autoFollow: true, allowSpawnBoat: false }).catch(() => {});
                }
            } else if (!entity.vehicle && bot.vehicle && isTwoSeatBoatName(bot.vehicle.name) && !bot._horizonExplicitBoat) {
                await dismountBoatSmart(bot).catch(() => {});
            }
            if (bot.vehicle) {
                // Если бот в своей лодке за рулём, а хозяин уплыл > 6 бл. по воде — плывём за хозяином!
                if (isTwoSeatBoatName(bot.vehicle.name) && isBotBoatDriver(bot) && entity.position &&
                    bot.entity.position.distanceTo(entity.position) > 6.5) {
                    const ownerOnWater = Boolean(entity.vehicle || entity.isInWater ||
                        bot.blockAt?.(entity.position.floored())?.name?.includes('water'));
                    if (ownerOnWater) {
                        await sailBoatSmart(bot, 'player', playerName, {
                            ownerName: playerName,
                            maxDurationMs: 2200,
                            silent: true,
                        }).catch(() => {});
                        continue;
                    }
                }
                await new Promise(r => setTimeout(r, 250));
                continue;
            }
            // Постоянная самозащита во время «иди за мной»: бот НИКОГДА не впитывает удары от мобов/фантомов!
            if (!bot._horizonCombatBusy && !bot._horizonInSosBunker) {
                const hurtRecently = now - (bot._lastHurtAt || 0) <= 4000;
                let selfThreat = null;
                if (bot._horizonOwnerAttacker && now - bot._horizonOwnerAttacker.at <= 3500 &&
                    isEntityAlive(bot, bot._horizonOwnerAttacker.entity)) {
                    selfThreat = bot._horizonOwnerAttacker.entity;
                    bot._horizonOwnerAttacker = null;
                }
                if (!selfThreat) {
                    const hostiles = Object.values(bot.entities || {}).filter(e =>
                        e && e.id !== bot.entity.id && e.position && isEntityAlive(bot, e) && mc.isHostile(e)
                    );
                    let bestScore = -Infinity;
                    for (const h of hostiles) {
                        const d = bot.entity.position.distanceTo(h.position);
                        const isDivingPhantom = h.name === 'phantom' && ((Number(h.velocity?.y ?? 0) < -0.10 && d <= 9.5) || d <= 4.5);
                        const isAimingArcher = ['skeleton', 'stray', 'bogged', 'pillager'].includes(h.name) && d <= 13 && (isRangedMobAiming(h).usingItem || hurtRecently);
                        const isAttacker = hurtRecently && (h.id === bot._lastAttackerId || d <= 8.5);
                        if (d <= 6.0 || isDivingPhantom || isAimingArcher || isAttacker) {
                            const sc = scoreHostileThreat(bot, h, entity ? [entity] : [], { now });
                            if (sc > bestScore) {
                                bestScore = sc;
                                selfThreat = h;
                            }
                        }
                    }
                }
                if (selfThreat) {
                    bot.pathfinder?.setGoal?.(null);
                    trailState.lastSig = '';
                    await fightMobSmart(bot, selfThreat.name, 1, selfThreat.name === 'phantom' ? 22 : 16, {
                        targetEntity: selfThreat,
                        silent: true,
                    });
                    lastProgressPos = bot.entity.position.clone();
                    lastProgressAt = Date.now();
                    continue;
                }
            }
            await sealDangerLavaNear(bot, bot.entity.position, { radius: 2.8, maxBlocks: 1, cooldownMs: 2500, restoreWeapon: false });
            const dist = bot.entity.position.distanceTo(entity.position);
            if (dist > followDist + 0.8) isChasing = true;
            else if (dist <= followDist + 0.25) isChasing = false;

            if (isChasing) {
                const pathMoving = Boolean(bot.pathfinder?.isMoving?.());
                const stag = walkWatchdog.observeMove(bot.entity.position, entity.position, { bot, now });
                if (stag.stagnant) {
                    bot.pathfinder?.setGoal?.(null);
                    trailState.lastSig = '';
                    await unstuckMoveStep(bot, entity.position, setCtrl);
                    lastProgressPos = bot.entity.position.clone();
                    lastProgressAt = Date.now();
                    continue;
                }
                if (bot.entity.position.distanceTo(lastProgressPos) >= 0.85) {
                    lastProgressPos = bot.entity.position.clone();
                    lastProgressAt = now;
                } else {
                    const dx = entity.position.x - bot.entity.position.x;
                    const dz = entity.position.z - bot.entity.position.z;
                    if (!pathMoving && now - lastProgressAt > 1700 && hasGapAhead(bot, dx, dz) && now - trailState.lastPhysicsJumpAt >= 3200) {
                        const plan = planPhysicsParkourJump(bot, entity.position);
                        if (plan) {
                            trailState.lastPhysicsJumpAt = now;
                            await executePhysicsParkourJump(bot, plan, setCtrl);
                            lastProgressPos = bot.entity.position.clone();
                            lastProgressAt = Date.now();
                            trailState.lastSig = '';
                            continue;
                        }
                    }
                    if (!pathMoving && now - lastProgressAt > 2400 &&
                        !hasNearbyHostile(bot, 3.6) &&
                        isTrulyTrappedInPit(bot, entity.position.y)) {
                        await escapePit(bot, entity.position.y, entity.position);
                        lastProgressPos = bot.entity.position.clone();
                        lastProgressAt = Date.now();
                        trailState.lastSig = '';
                        continue;
                    }
                    if (now - lastProgressAt > 1700 && now - lastUnstuckAt >= 2200) {
                        lastUnstuckAt = now;
                        const moved = await unstuckMoveStep(bot, entity.position, setCtrl);
                        if (moved) {
                            lastProgressPos = bot.entity.position.clone();
                            lastProgressAt = Date.now();
                            trailState.lastSig = '';
                            continue;
                        }
                    }
                    if (!pathMoving && now - lastProgressAt > 3200) {
                        pruneStaleTrailForFollow(bot, playerName, now);
                        trailState.lastSig = '';
                        lastProgressAt = now;
                    }
                }

                await stepAlongPlayerTrail(bot, playerName, followDist, {
                    setCtrl,
                    createMovements: o => createSafeMovements(bot, { ...o, canDig: false, allowPlace: false, allow1by1towers: false }),
                    state: trailState,
                });
            } else {
                if (trailState.lastSig !== 'idle') {
                    setCtrl(bot, 'sneak', false);
                    bot.pathfinder?.setGoal?.(null);
                    trailState.lastSig = 'idle';
                    lastProgressPos = bot.entity.position.clone();
                    lastProgressAt = now;
                    try { bot.lookAt?.(entity.position.offset(0, entity.eyeHeight ?? 1.62, 0), false)?.catch?.(() => {}); } catch { /* ignore */ }
                }
                await avoidPlayerLineOfFire(bot, playerName, setCtrl, now);
                await checkAndRespondShiftShift(bot, setCtrl, now);
            }
        } else {
            if (!lostEntityAt) lostEntityAt = now;
            if (lastKnownPos && bot.entity.position.distanceTo(lastKnownPos) > followDist + 2 && now - lostEntityAt < 5000) {
                if (trailState.lastSig !== 'lastKnown' || now - trailState.lastAt > 2500) {
                    bot.pathfinder.setMovements(createSafeMovements(bot, {
                        canDig: false,
                        allowPlace: false,
                        allow1by1towers: false,
                        allowParkour: true,
                        allowSprinting: true,
                    }));
                    bot.pathfinder.setGoal(new GoalNear(lastKnownPos.x, lastKnownPos.y, lastKnownPos.z, followDist), true);
                    trailState.lastSig = 'lastKnown';
                    trailState.lastAt = now;
                }
            } else if (bot.players?.[playerName]) {
                lastKnownPos = null;
                bot.pathfinder?.setGoal?.(null);
                const shelterRes = await retreatToShelterAndWait(bot, playerName, opts);
                if (shelterRes !== 'player_returned') break;
                lastProgressPos = bot.entity.position.clone();
                lastProgressAt = Date.now();
                trailState.lastSig = '';
                lostEntityAt = 0;
                continue;
            }
        }
        await new Promise(r => setTimeout(r, 250));
    }

    for (const k of ['jump', 'left', 'right', 'forward', 'sprint', 'sneak']) {
        setCtrl(bot, k, false);
    }
    bot.pathfinder?.setGoal?.(null);
    return true;
}

/**
 * Непрерывная охрана игрока (хоста или друга) или всей команды:
 * - видит летящие стрелы и прицел скелетов/стрелков (metadata[8]/headYaw), резко ускоряется и закрывает игрока щитом/телом;
 * - при нескольких стрелках перехватывает самого срочного и перекрывает узкий сектор;
 * - при низком HP игрока держится вплотную и убивает врагов только после защиты (или когда прицел сброшен);
 * - автоматически застраивает опасную лаву рядом и освобождается из препятствий.
 */
export async function guardPlayer(bot, playerName, followDist = 3, guardRadius = 12, opts = {}) {
    const isAll = playerName === '__all__';
    const getTargets = () => {
        if (isAll) {
            return Object.values(bot.players || {})
                .filter(p => p.username !== bot.username && p.entity)
                .map(p => p.entity);
        }
        const ent = bot.players?.[playerName]?.entity;
        return ent ? [ent] : [];
    };

    if (!isAll && getTargets().length === 0 && !bot.players?.[playerName]) {
        return false;
    }

    bot.modes?.pause?.('cowardice');
    try {
    if (!isAll) pruneStaleTrailForFollow(bot, playerName);

    if (!bot.currentWindow && !bot.targetDigBlock && !bot.inventory?.slots?.[45]) {
        const shieldItem = (bot.inventory?.items?.() || []).find(i => i.name === 'shield');
        if (shieldItem && typeof bot.equip === 'function') {
            try { await bot.equip(shieldItem, 'off-hand'); } catch { /* ignore */ }
        }
    }
    if (!bot.currentWindow && !bot.targetDigBlock) {
        await equipBestWeapon(bot, { preferSword: true });
    }

    let lastProgressPos = bot.entity.position.clone();
    let lastProgressAt = Date.now();
    let lastUnstuckAt = 0;
    let lastWeaponCheckAt = Date.now();
    let isChasing = false;
    const trailState = { lastSig: '', lastAt: 0, lastPhysicsJumpAt: 0, lastMimicJumpAt: 0 };
    const walkWatchdog = new StagnationWatchdog();

    while (!bot.interrupt_code) {
        const owners = getTargets();
        const now = Date.now();
        recordPlayerMotionTick(bot, now);

        if (now - lastWeaponCheckAt >= 2000 && !bot._horizonCombatBusy && !bot.currentWindow && !bot.targetDigBlock && !bot.usingHeldItem) {
            lastWeaponCheckAt = now;
            const heldName = String(bot.heldItem?.name || '');
            const holdingWeapon = heldName === 'mace' || heldName === 'trident' || heldName.endsWith('_sword') ||
                (heldName.endsWith('_axe') && !heldName.endsWith('_pickaxe'));
            if (!holdingWeapon || isItemNearlyBroken(bot.heldItem, 10)) {
                await equipBestWeapon(bot, { preferSword: true });
            }
        }

        if (owners.length === 0) {
            if (!isAll && bot.players?.[playerName]) {
                const shelterRes = await retreatToShelterAndWait(bot, playerName, { guardRadius, ...opts });
                if (shelterRes !== 'player_returned') break;
                lastProgressPos = bot.entity.position.clone();
                lastProgressAt = Date.now();
                trailState.lastSig = '';
                continue;
            }
            await new Promise(r => setTimeout(r, 400));
            continue;
        }
        owners.sort((a, b) => bot.entity.position.distanceTo(a.position) - bot.entity.position.distanceTo(b.position));
        const primaryOwner = owners[0];
        const ownerKey = primaryOwner.username || playerName;
        const ownerDist = bot.entity.position.distanceTo(primaryOwner.position);

        await sealDangerLavaNear(bot, primaryOwner.position, { radius: 3.5, maxBlocks: 1, cooldownMs: 2200 });
        const ownerHp = getPlayerHealthInfo(bot, primaryOwner);
        const ranged = analyzeRangedThreatsForTarget(bot, primaryOwner, 22);
        const alreadyInterceptedCooldown = Boolean(
            ranged?.primary?.kind === 'shooter' &&
            !ranged.primary.aimState?.usingItem &&
            bot._lastInterceptedShooterId === ranged.primary.shooter?.id &&
            now - (bot._lastBodyguardInterceptAt || 0) <= 2500
        );

        // 1. Активный перехват стрел и прицела скелетов: резко ускоряемся и закрываем игрока собой/щитом
        if (ranged?.primary && !alreadyInterceptedCooldown) {
            bot.pathfinder?.setGoal?.(null);
            trailState.lastSig = '';
            setCtrl(bot, 'sneak', false);

            const interRes = await sprintInterceptPosition(
                bot,
                ranged.interceptPos,
                ranged.primary.facePos,
                setCtrl,
                { raiseShield: canRaiseShield(bot, now), maxMs: ranged.multiThreat ? 260 : 340 }
            );
            if (interRes.blocked && bot.pathfinder?.setMovements && bot.pathfinder?.setGoal) {
                bot.pathfinder.setMovements(createSafeMovements(bot, {
                    canDig: false,
                    allowPlace: false,
                    allow1by1towers: false,
                    allowParkour: true,
                    allowSprinting: true,
                }));
                bot.pathfinder.setGoal(
                    new GoalNear(ranged.interceptPos.x, ranged.interceptPos.y, ranged.interceptPos.z, 1),
                    true
                );
                await new Promise(r => setTimeout(r, 200));
            } else if (interRes.reached && !bot.interrupt_code) {
                await new Promise(r => setTimeout(r, ranged.multiThreat ? 90 : 140));
            }
            bot._lastBodyguardInterceptAt = Date.now();
            bot._lastInterceptedShooterId = ranged.primary.shooter?.id || null;
            await new Promise(r => setTimeout(r, 60));
            continue;
        }

        // 2. Контратака/убийство угроз: при низком HP игрока — только после защиты и рядом с игроком
        let threat = pickBestGuardThreat(bot, owners, guardRadius);
        let skipKillToStayClose = false;
        if (ownerHp.isLowHp) {
            if (bot._lastInterceptedShooterId != null && now - (bot._lastBodyguardInterceptAt || 0) <= 2500) {
                const recentShooter = bot.entities?.[bot._lastInterceptedShooterId];
                if (recentShooter && isEntityAlive(bot, recentShooter)) {
                    threat = recentShooter;
                }
            }
            const threatOwnerDist = threat?.position ? threat.position.distanceTo(primaryOwner.position) : Infinity;
            if ((!threat || threatOwnerDist > 5.5) && ownerDist > 4.0) {
                skipKillToStayClose = true;
            }
        }

        if (threat && !skipKillToStayClose) {
            trailState.lastSig = '';
            setCtrl(bot, 'sneak', false);
            try { bot.deactivateItem?.(); } catch { /* ignore */ }
            await fightMobSmart(bot, threat.name, 1, guardRadius + 10, {
                silent: true,
                targetEntity: threat,
                guardOwner: primaryOwner,
            });
            await new Promise(r => setTimeout(r, 100));
            continue;
        }

        const effectiveFollowDist = ownerHp.isLowHp ? Math.min(followDist, 2.0) : followDist;
        if (ownerDist > effectiveFollowDist + 0.8) isChasing = true;
        else if (ownerDist <= effectiveFollowDist + 0.25) isChasing = false;

        if (isChasing) {
            const pathMoving = Boolean(bot.pathfinder?.isMoving?.());
            const stag = walkWatchdog.observeMove(bot.entity.position, primaryOwner.position, { bot, now });
            if (stag.stagnant) {
                bot.pathfinder?.setGoal?.(null);
                trailState.lastSig = '';
                await unstuckMoveStep(bot, primaryOwner.position, setCtrl);
                lastProgressPos = bot.entity.position.clone();
                lastProgressAt = Date.now();
                continue;
            }
            if (bot.entity.position.distanceTo(lastProgressPos) >= 0.85) {
                lastProgressPos = bot.entity.position.clone();
                lastProgressAt = now;
            } else {
                const dx = primaryOwner.position.x - bot.entity.position.x;
                const dz = primaryOwner.position.z - bot.entity.position.z;
                if (!pathMoving && now - lastProgressAt > 1700 && hasGapAhead(bot, dx, dz) && now - trailState.lastPhysicsJumpAt >= 3200) {
                    const plan = planPhysicsParkourJump(bot, primaryOwner.position);
                    if (plan) {
                        trailState.lastPhysicsJumpAt = now;
                        await executePhysicsParkourJump(bot, plan, setCtrl);
                        lastProgressPos = bot.entity.position.clone();
                        lastProgressAt = Date.now();
                        trailState.lastSig = '';
                        continue;
                    }
                }
                if (!pathMoving && now - lastProgressAt > 2400 &&
                    !hasNearbyHostile(bot, 3.6) &&
                    isTrulyTrappedInPit(bot, primaryOwner.position.y)) {
                    await escapePit(bot, primaryOwner.position.y, primaryOwner.position);
                    lastProgressPos = bot.entity.position.clone();
                    lastProgressAt = Date.now();
                    trailState.lastSig = '';
                    continue;
                }
                if (now - lastProgressAt > 1700 && now - lastUnstuckAt >= 2200) {
                    lastUnstuckAt = now;
                    const moved = await unstuckMoveStep(bot, primaryOwner.position, setCtrl);
                    if (moved) {
                        lastProgressPos = bot.entity.position.clone();
                        lastProgressAt = Date.now();
                        trailState.lastSig = '';
                        continue;
                    }
                }
                if (!pathMoving && now - lastProgressAt > 3200) {
                    pruneStaleTrailForFollow(bot, ownerKey, now);
                    trailState.lastSig = '';
                    lastProgressAt = now;
                }
            }

            await stepAlongPlayerTrail(bot, ownerKey, effectiveFollowDist, {
                setCtrl,
                createMovements: o => createSafeMovements(bot, { ...o, canDig: false, allowPlace: false, allow1by1towers: false }),
                state: trailState,
            });
        } else {
            if (trailState.lastSig !== 'idle') {
                setCtrl(bot, 'sneak', false);
                bot.pathfinder?.setGoal?.(null);
                trailState.lastSig = 'idle';
                lastProgressPos = bot.entity.position.clone();
                lastProgressAt = now;
                try { bot.lookAt?.(primaryOwner.position.offset(0, primaryOwner.eyeHeight ?? 1.62, 0), false)?.catch?.(() => {}); } catch { /* ignore */ }
            }
            await avoidPlayerLineOfFire(bot, ownerKey, setCtrl, now);
            await checkAndRespondShiftShift(bot, setCtrl, now);
        }
        await new Promise(r => setTimeout(r, hasNearbyHostile(bot, 22) ? 80 : 220));
    }

    } finally {
        try { bot.deactivateItem?.(); } catch { /* ignore */ }
        for (const k of ['jump', 'left', 'right', 'forward', 'sprint', 'sneak']) {
            setCtrl(bot, k, false);
        }
        bot.pathfinder?.setGoal?.(null);
        bot.modes?.unpause?.('cowardice');
    }
    return true;
}

export function formatMilestoneRu(count, goal, label) {
    const n = Math.max(0, Number(count) || 0);
    const stacks = Math.floor(n / 64);
    const rem = n % 64;
    let amount = `${n} шт.`;
    if (n === 32) {
        amount = '32 шт.';
    } else if (n === 64) {
        amount = 'стак';
    } else if (rem === 0 && stacks >= 2) {
        amount = stacks <= 4 ? `${stacks} стака` : `${stacks} стаков`;
    } else if (stacks >= 1 && rem === 32) {
        const sLabel = stacks === 1 ? 'стак' : (stacks <= 4 ? `${stacks} стака` : `${stacks} стаков`);
        amount = `${sLabel} и 32 (${n} шт.)`;
    }
    return `Добыл уже ${amount} (${label}, ${n}/${goal}).`;
}

function createMiningProgressReporter(bot, blockOrFamily, goal, opts = {}) {
    const label = ruLabel(blockOrFamily);
    bot._horizonMiningProgress = { block: blockOrFamily, label, collected: 0, goal };
    let nextMilestone = 32;
    return (collectedNow) => {
        if (bot._horizonMiningProgress) {
            bot._horizonMiningProgress.collected = collectedNow;
        }
        while (collectedNow >= nextMilestone && nextMilestone < goal) {
            const msg = formatMilestoneRu(nextMilestone, goal, label);
            if (typeof opts.onProgress === 'function') opts.onProgress(msg);
            else if (typeof bot._horizonSay === 'function') bot._horizonSay(msg);
            nextMilestone += 32;
        }
    };
}

/**
 * Естественная рубка деревьев: находит основание ближайшего дерева, подходит вплотную,
 * берёт лучший топор и рубит один ствол снизу вверх, собирая дроп после каждого дерева.
 */
export async function chopTreesNatural(bot, blockOrFamily = 'log', count = 8, opts = {}) {
    const targetCount = Math.max(1, Math.min(640, Number(count) || 8));
    const reportProgress = opts.reportProgress || createMiningProgressReporter(bot, blockOrFamily, targetCount, opts);
    const logNames = blockOrFamily === 'log' || blockOrFamily === 'wood'
        ? expandFamily('log')
        : [blockOrFamily];
    const logIds = logNames
        .map(n => bot.registry?.blocksByName?.[n]?.id)
        .filter(id => id != null);
    if (logIds.length === 0) return { broken: 0 };

    const startInvCount = countTargetDropsInInventory(bot, blockOrFamily);
    let sawAnyInvGrowth = false;
    let broken = 0;
    const failedBases = new Set();
    const maxTreeAttempts = Math.max(40, Math.ceil(targetCount / 2) + 30);
    let exploreTries = 0;
    const chopStartAt = Date.now();
    const chopHardDeadline = chopStartAt + (opts.maxDurationMs ?? Math.min(240_000, Math.max(60_000, targetCount * 3500)));
    const chopStartHp = Number(bot.health ?? 20);
    let lastExploreSector = null;
    const getEffectiveBroken = () => {
        const curInv = countTargetDropsInInventory(bot, blockOrFamily);
        if (curInv > startInvCount) sawAnyInvGrowth = true;
        return sawAnyInvGrowth ? Math.max(0, curInv - startInvCount) : broken;
    };

    const originPos = opts.centerPos || bot.entity?.position || null;
    const radiusCap = opts.maxRadius != null ? Math.max(4, Number(opts.maxRadius)) : null;
    const withinRadius = (pos) => {
        if (!radiusCap || !originPos) return true;
        return Math.hypot(pos.x - originPos.x, pos.z - originPos.z) <= radiusCap;
    };

    try {
        for (let treeAttempt = 0; treeAttempt < maxTreeAttempts && getEffectiveBroken() < targetCount && !bot.interrupt_code && Date.now() < chopHardDeadline; treeAttempt++) {
        await new Promise(r => (typeof setImmediate === 'function' ? setImmediate(r) : setTimeout(r, 0)));
        let candidates = bot.findBlocks({
            matching: logIds,
            maxDistance: radiusCap ? Math.min(48, radiusCap + 12) : 48,
            count: 64,
        }).filter(pos => !failedBases.has(`${pos.x},${pos.y},${pos.z}`) && !hasAdjacentFluid(bot, pos) && withinRadius(pos));

        if (candidates.length === 0 && !radiusCap) {
            candidates = bot.findBlocks({
                matching: logIds,
                maxDistance: 80,
                count: 64,
            }).filter(pos => !failedBases.has(`${pos.x},${pos.y},${pos.z}`) && !hasAdjacentFluid(bot, pos));
        }

        if (candidates.length === 0) {
            if (!opts.noExplore && !radiusCap && exploreTries < 3 && bot.entity?.position && bot.pathfinder?.goto) {
                exploreTries++;
                const wmTree = bot._horizonWorldMemory || getWorldMemory(bot);
                lastExploreSector = wmTree.pickBestSectorUCB(exploreTries - 1);
                const [sx, sz] = SECTOR_VECTORS[lastExploreSector] || [Math.cos((exploreTries * 2.1) % (Math.PI * 2)), Math.sin((exploreTries * 2.1) % (Math.PI * 2))];
                const ex = Math.round(bot.entity.position.x + sx * 24);
                const ez = Math.round(bot.entity.position.z + sz * 24);
                try {
                    bot.pathfinder.setMovements(createSafeMovements(bot, {
                        canDig: false,
                        allowPlace: false,
                        allow1by1towers: false,
                        allowSprinting: false,
                    }));
                    const goalObj = GoalXZ ? new GoalXZ(ex, ez) : new GoalNear(ex, Math.round(bot.entity.position.y), ez, 3);
                    await withTimeout(
                        bot.pathfinder.goto(goalObj),
                        4500,
                        () => null
                    );
                } catch {
                    // try another direction
                } finally {
                    bot.pathfinder?.setGoal?.(null);
                }
                continue;
            }
            break;
        }

        // Предпочитаем нижний блок ближайшего ствола около уровня земли бота
        candidates.sort((a, b) => {
            const dA = Math.hypot(a.x - bot.entity.position.x, a.z - bot.entity.position.z) + Math.max(0, a.y - bot.entity.position.y) * 1.5;
            const dB = Math.hypot(b.x - bot.entity.position.x, b.z - bot.entity.position.z) + Math.max(0, b.y - bot.entity.position.y) * 1.5;
            return dA - dB;
        });

        let basePos = candidates[0];
        // Спускаемся к основанию этого же ствола (с предохранителем от бесконечного ствола)
        for (let downSteps = 0; downSteps < 24; downSteps++) {
            const below = bot.blockAt(basePos.offset(0, -1, 0));
            if (below && logIds.includes(below.type)) {
                basePos = below.position;
            } else {
                break;
            }
        }

        // Подходим к основанию ствола плавно без лишнего спринта
        bot._horizonInterruptedWorkPos = { pos: basePos.clone ? basePos.clone() : basePos, block: blockOrFamily };
        try {
            const movements = createSafeMovements(bot, { canDig: true, allowSprinting: false });
            bot.pathfinder.setMovements(movements);
            await bot.pathfinder.goto(new GoalNear(basePos.x, basePos.y, basePos.z, 2.2));
        } catch {
            failedBases.add(`${basePos.x},${basePos.y},${basePos.z}`);
            continue;
        }

        // Собираем все блоки этого ствола снизу вверх (в пределах досягаемости 6 блоков по высоте)
        const trunkPositions = [];
        for (let dy = 0; dy <= 6; dy++) {
            for (let dx = -1; dx <= 1; dx++) {
                for (let dz = -1; dz <= 1; dz++) {
                    const p = basePos.offset(dx, dy, dz);
                    const blk = bot.blockAt(p);
                    if (blk && logIds.includes(blk.type)) {
                        trunkPositions.push(p);
                    }
                }
            }
        }
        trunkPositions.sort((a, b) => a.y - b.y || a.distanceTo(basePos) - b.distanceTo(basePos));

        let brokeOnThisTree = 0;
        for (const logPos of trunkPositions) {
            if (getEffectiveBroken() >= targetCount || bot.interrupt_code || Date.now() >= chopHardDeadline) break;
            const blk = bot.blockAt(logPos);
            if (!blk || !logIds.includes(blk.type)) continue;

            const eyePos = bot.entity.position.offset(0, 1.62, 0);
            if (eyePos.distanceTo(logPos.offset(0.5, 0.5, 0.5)) > 4.6) {
                try {
                    bot.pathfinder.setMovements(createSafeMovements(bot, { canDig: true, allowSprinting: false }));
                    await bot.pathfinder.goto(new GoalNear(logPos.x, basePos.y, logPos.z, 1.8));
                } catch {
                    continue;
                }
            }
            if (bot.entity.position.offset(0, 1.62, 0).distanceTo(logPos.offset(0.5, 0.5, 0.5)) > 4.9) {
                continue;
            }

            // Если мешает листва перед лицом — убираем её
            await bot.lookAt(logPos.offset(0.5, 0.5, 0.5), true);
            const inSight = bot.blockAtCursor(4.8);
            if (inSight && !inSight.position.equals(logPos) && inSight.name.includes('leaves')) {
                await safeFastDig(bot, inSight.position, { equipForBlock: equipBestToolForBlock });
            }

            const fresh = bot.blockAt(logPos);
            if (!fresh || !logIds.includes(fresh.type) || bot.interrupt_code) continue;

            const dugLog = await safeFastDig(bot, logPos, { equipForBlock: equipBestToolForBlock });
            if (dugLog) {
                broken++;
                brokeOnThisTree++;
                reportProgress(getEffectiveBroken());
            } else {
                break;
            }
        }

        if (brokeOnThisTree === 0) {
            failedBases.add(`${basePos.x},${basePos.y},${basePos.z}`);
        } else {
            await new Promise(r => setTimeout(r, 250));
            await ensureInventorySpaceForMining(bot, blockOrFamily, { minFreeSlots: 2 });
            await pickupItems(bot, 'log', 8);
            reportProgress(getEffectiveBroken());
        }
    }
    } finally {
        if (!bot.interrupt_code) bot._horizonInterruptedWorkPos = null;
        bot.pathfinder?.setGoal?.(null);
        setCtrl(bot, 'forward', false);
        setCtrl(bot, 'sprint', false);
    }

    const totalBroken = getEffectiveBroken();
    if (lastExploreSector != null && (bot._horizonWorldMemory || totalBroken > 0)) {
        const wmTree = bot._horizonWorldMemory || getWorldMemory(bot);
        const mins = Math.max(0.25, (Date.now() - chopStartAt) / 60000);
        const hpLoss = Math.max(0, chopStartHp - Number(bot.health ?? chopStartHp));
        wmTree.updateSectorBandit(lastExploreSector, totalBroken, mins, hpLoss);
    }
    return { broken: totalBroken };
}

/**
 * Рубит деревья в среднем радиусе вокруг указанного игрока (по умолчанию 16 бл., до 16 брёвен),
 * подбирает дроп и при необходимости возвращается к игроку.
 */
export async function chopTreesAroundPlayer(bot, playerName = null, radius = 16, count = 16) {
    const r = Math.max(4, Math.min(32, Number(radius) || 16));
    const goal = Math.max(1, Math.min(128, Number(count) || 16));
    const playerEnt = playerName ? bot?.players?.[playerName]?.entity : null;
    const centerPos = playerEnt?.position ? playerEnt.position.clone() : bot?.entity?.position?.clone?.();
    if (!centerPos) {
        return makeSkillResult({ ok: false, code: SKILL_CODES.FAILED, message: 'Не удалось определить позицию для поиска деревьев.' });
    }
    const { broken } = await chopTreesNatural(bot, 'log', goal, {
        centerPos,
        maxRadius: r,
        noExplore: true,
    });
    if (broken > 0) {
        await pickupItems(bot, 'log', Math.min(16, r));
    }
    return makeSkillResult({
        ok: broken > 0,
        code: broken > 0 ? SKILL_CODES.OK : SKILL_CODES.NOT_FOUND,
        count: broken,
        message: broken > 0
            ? `Срубил деревья вокруг тебя: ${broken} брёвен (радиус ${r} бл.).`
            : `В радиусе ${r} бл. вокруг тебя деревьев не найдено.`,
    });
}

/**
 * Рубит конкретное дерево по координатам ствола (например, указанное взглядом игрока),
 * спускаясь к основанию и выкапывая весь ствол целиком.
 */
export async function chopTreeAtPos(bot, pos) {
    if (!pos || !bot?.entity?.position || typeof bot.blockAt !== 'function') {
        return makeSkillResult({ ok: false, code: SKILL_CODES.FAILED, message: 'Не вижу дерево.' });
    }
    let anchor = new Vec3(Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z));
    let startBlk = bot.blockAt(anchor);
    const isLogBlk = (b) => Boolean(b?.name && (b.name.endsWith('_log') || b.name.endsWith('_stem') || b.name.endsWith('_wood')));
    if (!isLogBlk(startBlk)) {
        outer: for (let dx = -2; dx <= 2; dx++) {
            for (let dy = -2; dy <= 2; dy++) {
                for (let dz = -2; dz <= 2; dz++) {
                    const p = anchor.offset(dx, dy, dz);
                    const b = bot.blockAt(p);
                    if (isLogBlk(b)) {
                        anchor = p;
                        startBlk = b;
                        break outer;
                    }
                }
            }
        }
    }
    if (!isLogBlk(startBlk)) {
        return makeSkillResult({ ok: false, code: SKILL_CODES.NOT_FOUND, message: 'Не нашёл ствол дерева в указанной точке.' });
    }

    let basePos = anchor;
    for (let d = 0; d < 24; d++) {
        const below = bot.blockAt(basePos.offset(0, -1, 0));
        if (isLogBlk(below)) basePos = basePos.offset(0, -1, 0);
        else break;
    }

    if (bot.entity.position.distanceTo(basePos) > 3.2) {
        await walkToNear(bot, basePos, 2.2, 10_000);
    }

    const trunk = [];
    for (let dy = 0; dy <= 10; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
            for (let dz = -1; dz <= 1; dz++) {
                const p = basePos.offset(dx, dy, dz);
                const b = bot.blockAt(p);
                if (isLogBlk(b)) trunk.push(p);
            }
        }
    }
    trunk.sort((a, b) => a.y - b.y);

    let broke = 0;
    bot._horizonInterruptedWorkPos = { pos: basePos.clone ? basePos.clone() : basePos, block: startBlk?.name || 'oak_log' };
    for (const lp of trunk) {
        if (bot.interrupt_code || broke >= 16) break;
        const fresh = bot.blockAt(lp);
        if (!isLogBlk(fresh)) continue;
        if (bot.entity.position.offset(0, 1.62, 0).distanceTo(lp.offset(0.5, 0.5, 0.5)) > 4.6) {
            await walkToNear(bot, new Vec3(lp.x, basePos.y, lp.z), 2.0, 5000);
        }
        const ok = await safeFastDig(bot, lp, { equipForBlock: equipBestToolForBlock });
        if (ok) broke++;
    }
    if (!bot.interrupt_code) bot._horizonInterruptedWorkPos = null;
    if (broke > 0) await pickupItems(bot, 'log', 7);
    return makeSkillResult({
        ok: broke > 0,
        code: broke > 0 ? SKILL_CODES.OK : SKILL_CODES.FAILED,
        count: broke,
        message: broke > 0 ? `Срубил дерево целиком (${broke} брёвен).` : 'Не удалось срубить дерево.',
    });
}

/**
 * Подходит и выкапывает конкретную жилу руды по координатам (по взгляду игрока).
 */
export async function excavateVeinAtPos(bot, pos) {
    if (!pos || !bot?.entity?.position || typeof bot.blockAt !== 'function') {
        return makeSkillResult({ ok: false, code: SKILL_CODES.FAILED, message: 'Не вижу руду.' });
    }
    const anchor = new Vec3(Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z));
    const blk = bot.blockAt(anchor);
    if (!blk || blk.name === 'air' || blk.name === 'cave_air') {
        return makeSkillResult({ ok: false, code: SKILL_CODES.NOT_FOUND, message: 'В этой точке уже воздух.' });
    }
    const fam = expandFamily(blk.name);
    const ids = fam.map(n => bot.registry?.blocksByName?.[n]?.id ?? (n === blk.name ? blk.type : null)).filter(id => id != null);
    if (ids.length === 0 && blk.type != null) ids.push(blk.type);
    const mined = await excavateVein(bot, anchor, ids, 16, {
        targetBlock: blk.name,
        equipForBlock: equipBestToolForBlock,
    });
    if (mined > 0) await pickupItems(bot, blk.name, 7);
    return makeSkillResult({
        ok: mined > 0,
        code: mined > 0 ? SKILL_CODES.OK : SKILL_CODES.FAILED,
        count: mined,
        message: mined > 0 ? `Выкопал жилу (${ruLabel(blk.name)}: ${mined} шт.).` : `Не удалось выкопать ${ruLabel(blk.name)}.`,
    });
}

const ORE_TARGET_Y = {
    ancient_debris: 15,
    nether_quartz_ore: 60,
    nether_gold_ore: 60,
    diamond_ore: -54,
    deepslate_diamond_ore: -54,
    redstone_ore: -54,
    deepslate_redstone_ore: -54,
    gold_ore: -16,
    deepslate_gold_ore: -16,
    lapis_ore: 0,
    deepslate_lapis_ore: 0,
    iron_ore: 16,
    deepslate_iron_ore: 16,
    copper_ore: 48,
    deepslate_copper_ore: 48,
    coal_ore: 64,
    deepslate_coal_ore: 64,
};

/**
 * Автоматически проверяет и при необходимости крафтит/просит нужную кирку перед добычей.
 */
export async function ensureToolForBlock(bot, blockOrFamily, sender = null, skipAsk = false) {
    const candidates = expandFamily(blockOrFamily);
    const sample = candidates[0] || blockOrFamily;
    const req = getRequiredPickaxeForBlock(sample);
    if (!req || hasAdequatePickaxe(bot, sample)) {
        return { ok: true };
    }
    const craftRes = await craftSmart(bot, req.pickaxe, 1, sender, skipAsk);
    if (craftRes.ok) {
        return { ok: true, crafted: req.pickaxe };
    }
    return craftRes;
}

/**
 * Безопасная лестничная шахта вниз до целевой высоты руды с проверкой воды/лавы,
 * реальным контролем спуска и обходом препятствий поворотом на 90°.
 */
export async function mineDeepOreSafe(bot, blockOrFamily = 'diamond_ore', maxSteps = 80, sender = null, skipAsk = true, opts = {}) {
    const names = expandFamily(blockOrFamily);
    const sample = names[0] || blockOrFamily;
    const dimCheck = checkDimensionForOre(bot, sample);
    if (!dimCheck.ok) {
        return { ok: false, stepsDone: 0, message: dimCheck.message };
    }
    const targetY = ORE_TARGET_Y[sample] ?? 16;

    const toolRes = await ensureToolForBlock(bot, sample, sender, skipAsk);
    if (!toolRes.ok) {
        return toolRes;
    }

    await ensurePickaxeDurabilityBudget(bot, {
        minTier: sample.includes('diamond') || sample.includes('redstone') || sample.includes('gold') ? 3 : 2,
        goal: 8,
        craftSparePickaxe: (b, spare) => craftSmart(b, spare, 1, sender, true),
    });

    const ids = names.map(n => bot.registry?.blocksByName?.[n]?.id).filter(id => id != null);
    const yaw = bot.entity?.yaw || 0;
    const rawX = -Math.sin(yaw);
    const rawZ = -Math.cos(yaw);
    let fx = Math.abs(rawX) >= Math.abs(rawZ) ? (rawX >= 0 ? 1 : -1) : 0;
    let fz = fx === 0 ? (rawZ >= 0 ? 1 : -1) : 0;

    let stepsDone = 0;
    let attempts = 0;
    let stalledTurns = 0;
    let lastFluidBlockReason = null;
    const maxAttempts = Math.max(maxSteps * 2, 40);
    const hardDeadline = Date.now() + (opts.maxDurationMs ?? 90_000);

    try {
        while (stepsDone < maxSteps && attempts < maxAttempts && !bot.interrupt_code && Date.now() < hardDeadline) {
        await new Promise(r => (typeof setImmediate === 'function' ? setImmediate(r) : setTimeout(r, 0)));
        attempts++;
        if (ids.length > 0 && typeof bot.findBlocks === 'function') {
            const nearby = bot.findBlocks({ matching: ids, maxDistance: 16, count: 8 })
                .filter(p => !hasAdjacentFluid(bot, p));
            if (nearby.length > 0) {
                return {
                    ok: true,
                    pos: nearby[0],
                    stepsDone,
                    message: `Спустился на Y=${Math.round(bot.entity.position.y)} и нашёл ${ruLabel(blockOrFamily)} на [${nearby[0].x}, ${nearby[0].y}, ${nearby[0].z}]!`,
                };
            }
        }

        const cur = bot.entity.position.floored();
        if (cur.y <= targetY) break;

        // Перебираем до 4 кардинальных направлений, чтобы обойти воду/лаву/пропасть
        const candidates = [[fx, fz], [-fz, fx], [fz, -fx], [-fx, -fz]];
        let chosenDir = null;
        let blockReason = null;

        for (let ci = 0; ci < candidates.length; ci++) {
            const [dx, dz] = candidates[ci];
            const nextStep = cur.offset(dx, -1, dz);
            const stepBlocks = [
                cur.offset(0, 2, 0),
                nextStep.offset(0, 2, 0),
                nextStep.offset(0, 1, 0),
                nextStep,
            ];
            let dirOk = true;
            for (const p of stepBlocks) {
                const blk = bot.blockAt(p);
                if (blk && (blk.name === 'bedrock' || isFluidBlock(blk))) {
                    blockReason = blk.name === 'bedrock' ? 'коренная порода' : 'вода или лава';
                    if (/вода|лава/u.test(blockReason)) lastFluidBlockReason = blockReason;
                    dirOk = false;
                    break;
                }
                if (hasAdjacentFluid(bot, p)) {
                    blockReason = 'рядом обнаружена вода или лава';
                    lastFluidBlockReason = blockReason;
                    dirOk = false;
                    break;
                }
            }
            if (!dirOk) continue;

            const floorBelow = bot.blockAt(nextStep.offset(0, -1, 0));
            if (!floorBelow || floorBelow.name === 'air' || floorBelow.name === 'cave_air' || isFluidBlock(floorBelow)) {
                blockReason = isFluidBlock(floorBelow) ? 'под ногами вода или лава' : 'впереди пустота или пропасть';
                if (/вода|лава/u.test(blockReason)) lastFluidBlockReason = blockReason;
                continue;
            }
            chosenDir = [dx, dz];
            break;
        }

        if (!chosenDir) {
            return {
                ok: false,
                stepsDone,
                message: `Остановил лестничную шахту на Y=${cur.y}: со всех сторон ${blockReason || 'вода, лава или пропасть'}.`,
            };
        }

        [fx, fz] = chosenDir;
        const nextStep = cur.offset(fx, -1, fz);
        const digOrder = [
            cur.offset(0, 2, 0),
            nextStep.offset(0, 2, 0),
            nextStep.offset(0, 1, 0),
            nextStep,
        ];

        for (const p of digOrder) {
            if (bot.interrupt_code) break;
            const blk = bot.blockAt(p);
            if (!blk || blk.name === 'air' || blk.name === 'cave_air') continue;
            await equipBestToolForBlock(bot, blk);
            if (bot.interrupt_code) break;
            try {
                await bot.lookAt?.(p.offset(0.5, 0.5, 0.5), true);
                await bot.dig?.(blk);
            } catch {
                // try step anyway or rotate next loop
            }
        }

        const beforeY = bot.entity.position.y;
        bot.pathfinder?.setMovements?.(createSafeMovements(bot, { canDig: false, allowPlace: false, allowParkour: false, allowSprinting: false }));
        await fastStepIntoCell(bot, nextStep, { maxMs: 360, fallbackMs: 1200 });

        const movedDown = bot.entity.position.y < beforeY - 0.3 ||
            bot.entity.position.distanceTo(nextStep.offset(0.5, 0, 0.5)) <= 1.4;
        if (!movedDown) {
            stalledTurns++;
            if (stalledTurns >= 4) {
                return {
                    ok: false,
                    stepsDone,
                    message: lastFluidBlockReason
                        ? `Остановил лестничную шахту на Y=${cur.y}: не удалось безопасно обойти (${lastFluidBlockReason}).`
                        : `Остановил лестничную шахту на Y=${cur.y}: не получается спуститься дальше.`,
                };
            }
            // Поворачиваем направление, если шаг не сдвинул бота вниз
            [fx, fz] = [-fz, fx];
            continue;
        }

        stalledTurns = 0;
        lastFluidBlockReason = null;
        stepsDone++;

        if (stepsDone % 6 === 0) {
            const torch = (bot.inventory?.items() || []).find(i => i.name === 'torch');
            if (torch) {
                try {
                    await skills.placeBlock(bot, 'torch', nextStep.x, nextStep.y, nextStep.z, 'bottom', true);
                } catch {
                    // ignore torch fail
                }
            }
        }
    }

    if (ids.length > 0 && typeof bot.findBlocks === 'function') {
        const nearby = bot.findBlocks({ matching: ids, maxDistance: sample === 'ancient_debris' ? 64 : 20, count: 8 })
            .filter(p => !hasAdjacentFluid(bot, p));
        if (nearby.length > 0) {
            return {
                ok: true,
                pos: nearby[0],
                stepsDone,
                message: `Спустился до Y=${Math.round(bot.entity.position.y)} и нашёл ${ruLabel(blockOrFamily)}.`,
            };
        }
    }

    // Безопасный горизонтальный 1x2 стрип-майнинг на целевой высоте (вкл. поиск древних обломков на Y=15)
    const stripSteps = opts.stripMineSteps ?? (sample === 'ancient_debris' ? 36 : 0);
    if (stripSteps > 0 && !bot.interrupt_code && Date.now() < hardDeadline) {
        for (let s = 0; s < stripSteps && !bot.interrupt_code && Date.now() < hardDeadline; s++) {
            await new Promise(r => (typeof setImmediate === 'function' ? setImmediate(r) : setTimeout(r, 0)));
            const cur = bot.entity.position.floored();
            const dirs = [[fx, fz], [-fz, fx], [fz, -fx], [-fx, -fz]];
            let chosen = null;
            for (const [dx, dz] of dirs) {
                const next = cur.offset(dx, 0, dz);
                const head = next.offset(0, 1, 0);
                const floor = next.offset(0, -1, 0);
                const bFoot = bot.blockAt(next);
                const bHead = bot.blockAt(head);
                const bFloor = bot.blockAt(floor);
                if ((bFoot && (bFoot.name === 'bedrock' || isFluidBlock(bFoot))) ||
                    (bHead && (bHead.name === 'bedrock' || isFluidBlock(bHead))) ||
                    hasAdjacentFluid(bot, next) || hasAdjacentFluid(bot, head)) {
                    continue;
                }
                if (!bFloor || bFloor.name === 'air' || bFloor.name === 'cave_air' || isFluidBlock(bFloor)) {
                    continue;
                }
                chosen = [dx, dz];
                break;
            }
            if (!chosen) break;
            [fx, fz] = chosen;
            const next = cur.offset(fx, 0, fz);
            for (const p of [next.offset(0, 1, 0), next]) {
                if (bot.interrupt_code) break;
                const blk = bot.blockAt(p);
                if (!blk || blk.name === 'air' || blk.name === 'cave_air') continue;
                await equipBestToolForBlock(bot, blk);
                if (bot.interrupt_code) break;
                try {
                    await bot.lookAt?.(p.offset(0.5, 0.5, 0.5), true);
                    await bot.dig?.(blk);
                } catch {
                    // ignore
                }
            }
            await fastStepIntoCell(bot, next, { maxMs: 360, fallbackMs: 1000 });
            stepsDone++;
            if (ids.length > 0 && typeof bot.findBlocks === 'function') {
                const found = scanOresXRay(bot, ids, { nearDist: 48, maxDistance: 64 });
                if (found.length > 0) {
                    return {
                        ok: true,
                        pos: found[0].pos,
                        stepsDone,
                        message: `Нашёл ${ruLabel(blockOrFamily)} на Y=${found[0].pos.y} (${found.length} бл. в зоне скана).`,
                    };
                }
            }
        }
    }
    } finally {
        if (!bot.interrupt_code) bot._horizonInterruptedWorkPos = null;
        bot.pathfinder?.setGoal?.(null);
        setCtrl(bot, 'forward', false);
        setCtrl(bot, 'sprint', false);
    }

    return {
        ok: false,
        stepsDone,
        message: `Прошёл ${stepsDone} ступ. до Y=${Math.round(bot.entity.position.y)}, но ${ruLabel(blockOrFamily)} пока не встретилась.`,
    };
}

/**
 * Пошаговый безопасный тоннель/обход к указанным координатам ("копай безопасно").
 */
export async function tunnelSafelyTo(bot, targetPos, maxSteps = 40) {
    if (!targetPos || !bot?.entity?.position) {
        return { ok: false, message: 'Не задана цель для безопасной копки.' };
    }
    const tx = Number(targetPos.x);
    const ty = Number(targetPos.y);
    const tz = Number(targetPos.z);

    let steps = 0;
    for (let i = 0; i < maxSteps && !bot.interrupt_code; i++) {
        const cur = bot.entity.position.floored();
        if (cur.distanceTo(new Vec3(tx, ty, tz)) <= 3.5) {
            return {
                ok: true,
                steps,
                message: `Безопасно добрался до [${tx}, ${ty}, ${tz}] за ${steps} шагов.`,
            };
        }

        const [fx, fz] = cardinalDirTo(cur, { x: tx, y: ty, z: tz });
        const dy = ty < cur.y - 1 ? -1 : (ty > cur.y + 1 ? 1 : 0);
        const dirs = [[fx, fz], [-fz, fx], [fz, -fx], [-fx, -fz]];
        let moved = false;

        for (const [dx, dz] of dirs) {
            const nextPos = cur.offset(dx, dy, dz);
            const neededClear = dy > 0
                ? [cur.offset(0, 2, 0), nextPos, nextPos.offset(0, 1, 0)]
                : (dy < 0
                    ? [cur.offset(0, 2, 0), nextPos.offset(0, 2, 0), nextPos.offset(0, 1, 0), nextPos]
                    : [nextPos, nextPos.offset(0, 1, 0)]);

            const hasDanger = neededClear.some(p => {
                const b = bot.blockAt?.(p);
                return (b && (b.name === 'bedrock' || isFluidBlock(b))) || hasAdjacentFluid(bot, p);
            });
            if (hasDanger) continue;

            const floorPos = nextPos.offset(0, -1, 0);
            const floorBlk = bot.blockAt?.(floorPos);
            if (!floorBlk || floorBlk.name === 'air' || floorBlk.name === 'cave_air' || isFluidBlock(floorBlk)) {
                if (countBuildingBlocks(bot) > 0 && floorBlk && !isFluidBlock(floorBlk)) {
                    const bItem = (bot.inventory?.items() || []).find(item => BUILDING_BLOCKS.has(item.name));
                    if (bItem) {
                        try {
                            await skills.placeBlock(bot, bItem.name, floorPos.x, floorPos.y, floorPos.z, 'bottom', true);
                        } catch {
                            continue;
                        }
                    }
                } else {
                    continue;
                }
            }

            for (const p of neededClear) {
                const b = bot.blockAt?.(p);
                if (b && b.name !== 'air' && b.name !== 'cave_air') {
                    await equipBestToolForBlock(bot, b);
                    try {
                        await bot.lookAt?.(p.offset(0.5, 0.5, 0.5), true);
                        await bot.dig?.(b);
                    } catch {
                        // ignore
                    }
                }
            }

            try {
                bot.pathfinder.setMovements(createSafeMovements(bot, { canDig: false, allowParkour: false, allowSprinting: false }));
                await withTimeout(
                    bot.pathfinder.goto(new GoalNear(nextPos.x, nextPos.y, nextPos.z, 0.9)),
                    2500,
                    () => null
                );
                steps++;
                moved = true;
                break;
            } catch {
                // try next dir
            }
        }
        bot.pathfinder?.setGoal?.(null);
        if (!moved) break;
    }

    const dist = Math.round(bot.entity.position.distanceTo(new Vec3(tx, ty, tz)));
    return {
        ok: dist <= 4,
        steps,
        message: dist <= 4
            ? `Безопасно добрался до [${tx}, ${ty}, ${tz}].`
            : `Прокопал безопасный обход (${steps} шаг., осталось ${dist}м до [${tx}, ${ty}, ${tz}]), дальше путь перекрыт.`,
    };
}

/**
 * Универсальная безопасная добыча ресурса (деревья — естественной рубкой по стволу, руды/блоки — с авто-киркой, глубокой шахтой и защитой от воды/лавы).
 */
export async function collectResourceSmart(bot, blockOrFamily, count = 8, sender = null, skipAsk = false, opts = {}) {
    const goal = Math.max(1, Math.min(640, Number(count) || 8));
    const reportProgress = createMiningProgressReporter(bot, blockOrFamily, goal, opts);
    const isTree = blockOrFamily === 'log' || blockOrFamily === 'wood' ||
        String(blockOrFamily).endsWith('_log') || String(blockOrFamily).endsWith('_stem');

    try {
        if (isTree) {
            const { broken } = await chopTreesNatural(bot, blockOrFamily, goal, { ...opts, reportProgress });
            await pickupItems(bot, 'log', 9);
            const completed = broken >= goal;
            return makeSkillResult({
                ok: completed,
                partial: broken > 0 && !completed,
                code: completed ? SKILL_CODES.OK : (broken > 0 ? SKILL_CODES.PARTIAL : SKILL_CODES.NOT_FOUND),
                count: broken,
                goal,
                message: completed
                    ? `Добыл дерево: ${broken}/${goal}.`
                    : (broken > 0
                        ? `Не удалось добыть полностью: добыл дерево только ${broken}/${goal}.`
                        : 'Не нашёл доступных деревьев рядом.'),
            });
        }

        if (isBaritoneOreTarget(blockOrFamily)) {
            return await baritoneMineOre(bot, blockOrFamily, goal, {
                ...opts,
                sender,
                skipAsk,
                ensureTool: ensureToolForBlock,
                equipForBlock: equipBestToolForBlock,
                pickupItems,
                craftSparePickaxe: (b, spare) => craftSmart(b, spare, 1, sender, true),
                onProgress: (brokenNow) => reportProgress(brokenNow),
            });
        }

        const resolvedBlock = resolveBlockFamilyInWorld(bot, blockOrFamily, 64);
        const toolCheck = await ensureToolForBlock(bot, resolvedBlock, sender, skipAsk);
        if (!toolCheck.ok) {
            return toolCheck;
        }

        // Компактная послойная копка земли/дёрна в ОДНОЙ яме 5x5 вместо дырок в разных местах
        if ((blockOrFamily === 'dirt' || blockOrFamily === 'grass_block') && typeof bot.blockAt === 'function' && typeof bot.dig === 'function') {
            const surfaceGoal = goal;
            let surfaceBroken = 0;
            const origin = bot.entity.position.floored();
            const surfaceSample = bot.registry?.blocksByName?.grass_block ? { name: 'grass_block' } : { name: 'dirt' };
            await equipBestToolForBlock(bot, surfaceSample);

            const isDirtOrGrass = (b) => Boolean(b && (b.name === 'grass_block' || b.name === 'dirt'));
            const isOpenCover = (b) => !b || b.name === 'air' || b.name === 'cave_air'
                || ['short_grass', 'tall_grass', 'grass', 'fern', 'large_fern', 'dead_bush', 'leaf_litter', 'dandelion', 'poppy', 'snow'].includes(b.name);

            // Ищем лучший центр компактной ямы (в 2..8 бл. от бота, с максимумом земли в 5x5)
            let bestPit = origin.offset(3, 0, 0);
            let bestScore = -1;
            for (let cx = -6; cx <= 6; cx += 2) {
                for (let cz = -6; cz <= 6; cz += 2) {
                    const distCenter = Math.hypot(cx, cz);
                    if (distCenter < 2 || distCenter > 8) continue;
                    let score = 0;
                    for (let dx = -2; dx <= 2; dx++) {
                        for (let dz = -2; dz <= 2; dz++) {
                            for (let dy = 2; dy >= -1; dy--) {
                                const bp = origin.offset(cx + dx, dy, cz + dz);
                                if (isDirtOrGrass(bot.blockAt(bp)) && isOpenCover(bot.blockAt(bp.offset(0, 1, 0)))) {
                                    score++;
                                    break;
                                }
                            }
                        }
                    }
                    if (score > bestScore) {
                        bestScore = score;
                        bestPit = origin.offset(cx, 0, cz);
                    }
                }
            }

            // Если рядом не нашли компактный участок (например, в узком месте/тесте) — центр у бота
            const pitCenter = bestScore >= 4 ? bestPit : origin;
            const layerTops = [];
            for (let dx = -2; dx <= 2; dx++) {
                const zOrder = (dx % 2 === 0) ? [-2, -1, 0, 1, 2] : [2, 1, 0, -1, -2];
                for (const dz of zOrder) {
                    if (pitCenter.x + dx === origin.x && pitCenter.z + dz === origin.z) continue;
                    for (let dy = 2; dy >= -2; dy--) {
                        const bp = pitCenter.offset(dx, dy, dz);
                        if (isDirtOrGrass(bot.blockAt(bp)) && isOpenCover(bot.blockAt(bp.offset(0, 1, 0)))) {
                            layerTops.push(bp);
                            break;
                        }
                    }
                }
            }

            // Копаем послойно внутри одной ямы 5x5: сначала верхний слой, затем глубже на 1..3 блока
            const orderedTargets = [];
            const depthLayers = Math.max(1, Math.min(4, Math.ceil(surfaceGoal / Math.max(1, layerTops.length)) + 1));
            for (let depth = 0; depth < depthLayers; depth++) {
                for (const topPos of layerTops) {
                    orderedTargets.push(topPos.offset(0, -depth, 0));
                }
            }

            for (const bp of orderedTargets) {
                if (surfaceBroken >= surfaceGoal || bot.interrupt_code) break;
                const blk = bot.blockAt(bp);
                if (!isDirtOrGrass(blk)) continue;
                const distB = bot.entity.position.distanceTo(bp.offset(0.5, 0.5, 0.5));
                if (distB > 4.2) {
                    try {
                        bot.pathfinder.setMovements(createSafeMovements(bot, { canDig: false, allowParkour: false, allowSprinting: true }));
                        await withTimeout(bot.pathfinder.goto(new GoalNear(bp.x, bp.y, bp.z, 3.0)), 3500, () => null);
                    } catch { continue; }
                }
                const fresh = bot.blockAt(bp);
                if (!isDirtOrGrass(fresh)) continue;
                await equipBestToolForBlock(bot, fresh);
                try {
                    await bot.lookAt?.(bp.offset(0.5, 0.5, 0.5), true);
                    await bot.dig(fresh);
                    surfaceBroken++;
                    reportProgress(surfaceBroken);
                    if (surfaceBroken % 6 === 0) {
                        await pickupItems(bot, 'dirt', 8);
                    }
                    if (surfaceBroken % 12 === 0) {
                        await ensureInventorySpaceForMining(bot, blockOrFamily, { minFreeSlots: 2 });
                    }
                } catch { /* ignore single block dig fail */ }
            }
            bot.pathfinder?.setGoal?.(null);
            await ensureInventorySpaceForMining(bot, blockOrFamily, { minFreeSlots: 2 });
            await pickupItems(bot, 'dirt', 12);
            if (surfaceBroken >= Math.min(surfaceGoal, 4)) {
                const completed = surfaceBroken >= surfaceGoal;
                return makeSkillResult({
                    ok: completed,
                    partial: surfaceBroken > 0 && !completed,
                    code: completed ? SKILL_CODES.OK : SKILL_CODES.PARTIAL,
                    count: surfaceBroken,
                    goal: surfaceGoal,
                    message: completed
                        ? `Добыл ${ruLabel(blockOrFamily)}: ${surfaceBroken}/${surfaceGoal}.`
                        : `Добыл компактную яму земли: ${surfaceBroken}/${surfaceGoal}.`,
                });
            }
        }

        const freshResolved = resolveBlockFamilyInWorld(bot, blockOrFamily, 64);
        const sample = bot.registry?.blocksByName?.[freshResolved] ? { name: freshResolved } : null;
        if (sample) await equipBestToolForBlock(bot, sample);

        let brokeCount = 0;
        let needTool = false;
        if (goal <= 32) {
            const res = await skills.collectBlockResult(bot, freshResolved, goal);
            await ensureInventorySpaceForMining(bot, blockOrFamily, { minFreeSlots: 2 });
            await pickupItems(bot, null, 9);
            brokeCount = res?.broken ?? (res?.status === 'ok' ? goal : 0);
            needTool = /Missing the required tool/i.test(res?.blocker || res?.text || '');
            reportProgress(brokeCount);
        } else {
            while (brokeCount < goal && !bot.interrupt_code) {
                const chunk = Math.min(32, goal - brokeCount);
                const res = await skills.collectBlockResult(bot, freshResolved, chunk);
                await ensureInventorySpaceForMining(bot, blockOrFamily, { minFreeSlots: 2 });
                await pickupItems(bot, null, 9);
                const chunkBroken = res?.broken ?? (res?.status === 'ok' ? chunk : 0);
                if (/Missing the required tool/i.test(res?.blocker || res?.text || '')) {
                    needTool = true;
                }
                if (chunkBroken <= 0) break;
                brokeCount += chunkBroken;
                reportProgress(brokeCount);
            }
        }

        const completed = brokeCount >= goal;
        return makeSkillResult({
            ok: completed,
            partial: brokeCount > 0 && !completed,
            code: completed
                ? SKILL_CODES.OK
                : (brokeCount > 0
                    ? SKILL_CODES.PARTIAL
                    : (needTool ? SKILL_CODES.MISSING_TOOL : SKILL_CODES.NOT_FOUND)),
            count: brokeCount,
            goal,
            message: completed
                ? `Добыл ${ruLabel(blockOrFamily)}: ${brokeCount}/${goal}.`
                : (brokeCount > 0
                    ? `Не удалось добыть полностью: добыл ${ruLabel(blockOrFamily)} только ${brokeCount}/${goal}.`
                    : (needTool
                        ? `Не могу добыть ${ruLabel(blockOrFamily)}: нужна подходящая кирка в инвентаре!`
                        : `Не удалось найти или добыть ${ruLabel(blockOrFamily)} поблизости.`)),
        });
    } finally {
        if (bot?._horizonMiningProgress?.block === blockOrFamily) {
            bot._horizonMiningProgress = null;
        }
    }
}

/**
 * Безопасный поиск блока ("ищи алмазы") БЕЗ слепого копания в подземные озёра и без утопления!
 */
export async function searchBlockSafe(bot, blockOrFamily, maxRange = 64, skipPrevious = false) {
    const lootHint = getLootSourceHint(blockOrFamily);
    const dimCheck = checkDimensionForOre(bot, blockOrFamily);
    if (!dimCheck.ok) {
        return { ok: false, message: dimCheck.message };
    }
    const names = expandFamily(blockOrFamily);
    const ids = names
        .map(n => bot.registry?.blocksByName?.[n]?.id)
        .filter(id => id != null);
    const isKnownNonBlockItem = Boolean(
        lootHint ||
        blockOrFamily === 'armor_trim_smithing_template' ||
        bot.registry?.itemsByName?.[blockOrFamily]
    );
    if (lootHint || (ids.length === 0 && isKnownNonBlockItem)) {
        const matchItem = (i) => {
            if (!i?.name) return false;
            if (blockOrFamily === 'armor_trim_smithing_template') {
                return i.name.endsWith('_armor_trim_smithing_template');
            }
            return i.name === blockOrFamily;
        };
        const invMatches = (bot.inventory?.items?.() || []).filter(matchItem);
        if (invMatches.length > 0) {
            const total = invMatches.reduce((s, it) => s + (it.count || 1), 0);
            return {
                ok: true,
                message: `У меня уже есть ${ruLabel(blockOrFamily)} (${total} шт.) в инвентаре! Напиши «скинь ${ruLabel(blockOrFamily)}», чтобы передать.`,
            };
        }

        const storageIds = ['chest', 'barrel', 'trapped_chest']
            .map(n => bot.registry?.blocksByName?.[n]?.id)
            .filter(id => id != null);
        if (storageIds.length > 0 && typeof bot.findBlocks === 'function' && typeof bot.openContainer === 'function') {
            const chests = bot.findBlocks({
                matching: storageIds,
                maxDistance: Math.min(16, Number(maxRange) || 24),
                count: 4,
            });
            for (const chestPos of chests) {
                if (bot.interrupt_code) break;
                const chestBlk = bot.blockAt?.(chestPos);
                if (!chestBlk) continue;
                try {
                    await walkToNear(bot, chestPos, 3.2, 3000);
                    const win = await withTimeout(
                        bot.openContainer(chestBlk),
                        3000
                    );
                    snapshotContainerToWorldMemory(bot, chestBlk, win);
                    const found = (win?.containerItems?.() || []).find(matchItem);
                    try { win?.close?.(); } catch { /* ignore */ }
                    if (found) {
                        return {
                            ok: true,
                            pos: chestPos,
                            message: `Нашёл ${ruLabel(found.name)} в сундуке на [${chestPos.x}, ${chestPos.y}, ${chestPos.z}]!`,
                        };
                    }
                } catch {
                    // ignore chest open failure
                }
            }
        }

        if (lootHint) {
            const curDim = String(bot.game?.dimension || '');
            const dimNote = (lootHint.dimension && curDim && !curDim.includes(lootHint.dimension.replace('the_', '')))
                ? ` Сейчас я в другом измерении (${curDim}), не там.`
                : '';
            return {
                ok: false,
                message: `${ruLabel(blockOrFamily)} не генерируется как блок/руда в земле — его можно найти только ${lootHint.whereRu}. В ближайших сундуках его нет.${dimNote} Можешь написать «${lootHint.structureCmd}» или «выдай 1 ${ruLabel(blockOrFamily)}».`,
            };
        }
        return {
            ok: false,
            message: `${ruLabel(blockOrFamily)} — это предмет, а не блок в мире, поэтому его нельзя найти сканером блоков. В ближайших сундуках его нет. Можешь попросить скрафтить или написать «выдай 1 ${ruLabel(blockOrFamily)}».`,
        };
    }
    if (ids.length === 0) {
        return { ok: false, message: `Не могу искать «${ruLabel(blockOrFamily)}»: такого блока нет в игре.` };
    }

    if (!skipPrevious || !bot._horizonLastBlockSearch || bot._horizonLastBlockSearch.key !== blockOrFamily) {
        bot._horizonLastBlockSearch = { key: blockOrFamily, seen: new Set() };
    }
    const seen = bot._horizonLastBlockSearch.seen;
    const range = Math.max(8, Math.min(256, Number(maxRange) || 64));

    let foundPositions = isBaritoneOreTarget(blockOrFamily)
        ? scanOresXRay(bot, ids, { nearDist: Math.min(48, range), maxDistance: range, blacklist: seen }).map(x => x.pos)
        : bot.findBlocks({
            matching: ids,
            maxDistance: range,
            count: 32,
        }).filter(p => !seen.has(`${p.x},${p.y},${p.z}`));
    if (foundPositions.length === 0 && isBaritoneOreTarget(blockOrFamily)) {
        foundPositions = bot.findBlocks({
            matching: ids,
            maxDistance: range,
            count: 16,
        }).filter(p => !seen.has(`${p.x},${p.y},${p.z}`));
    }
    if (foundPositions.length === 0) {
        if (skipPrevious) {
            return { ok: false, message: `Другого блока (${ruLabel(blockOrFamily)}) в радиусе ${maxRange} бл. больше не найдено.` };
        }
        const targetY = ORE_TARGET_Y[names[0]];
        if (targetY != null && bot.entity?.position?.y > targetY + 14) {
            const deepRes = await mineDeepOreSafe(bot, blockOrFamily, 80, null, true);
            if (!deepRes.ok) return deepRes;
            foundPositions = bot.findBlocks({ matching: ids, maxDistance: 32, count: 12 })
                .filter(p => !seen.has(`${p.x},${p.y},${p.z}`));
        }
        if (foundPositions.length === 0) {
            return { ok: false, message: `В радиусе ${maxRange} бл. не найдено: ${ruLabel(blockOrFamily)}.` };
        }
    }

    // Приоритетно выбираем блок, рядом с которым НЕТ воды и лавы
    const safePositions = foundPositions.filter(p => !hasAdjacentFluid(bot, p));
    if (safePositions.length === 0) {
        const riskyPos = foundPositions[0];
        const riskyBlock = bot.blockAt(riskyPos);
        return {
            ok: false,
            message: `Вижу ${ruLabel(riskyBlock?.name || blockOrFamily)} на [${riskyPos.x}, ${riskyPos.y}, ${riskyPos.z}], но рядом вода или лава — копать напрямую опасно.`,
        };
    }

    await equipBestToolForBlock(bot, { name: 'stone' });
    const movements = createSafeMovements(bot, {
        canDig: true,
        allow1by1towers: false,
        allowParkour: true,
        allowSprinting: false,
        maxDropDown: 2,
        liquidCost: 60,
    });
    movements.digCost = 6;

    const candidates = safePositions.slice(0, 3);
    for (const targetPos of candidates) {
        if (bot.interrupt_code) break;
        const targetBlock = bot.blockAt(targetPos);
        bot.pathfinder.setMovements(movements);
        try {
            await withTimeout(
                bot.pathfinder.goto(new GoalNear(targetPos.x, targetPos.y, targetPos.z, 3)),
                25000
            );
            const dist = Math.round(bot.entity.position.distanceTo(targetPos));
            if (dist <= 6) {
                const foundBlock = targetBlock?.name || blockOrFamily;
                seen.add(`${targetPos.x},${targetPos.y},${targetPos.z}`);
                while (seen.size > 128) {
                    seen.delete(seen.values().next().value);
                }
                bot._horizonWorkingMemory?.updateFocus?.({
                    lastFoundPos: targetPos,
                    lastMinedBlock: foundBlock,
                });
                if (isStationBlock(foundBlock)) {
                    getWorldMemory(bot).recordStation(bot, targetPos, foundBlock);
                }
                return makeSkillResult({
                    ok: true,
                    code: SKILL_CODES.OK,
                    pos: targetPos,
                    foundBlock,
                    message: `${skipPrevious ? 'Нашёл другой' : 'Нашёл'} ${ruLabel(foundBlock)} на [${targetPos.x}, ${targetPos.y}, ${targetPos.z}] (дистанция ${dist}м). Напиши «добудь» (или «ищи алмазы 10 штук»), чтобы выкопать!`,
                });
            }
        } catch {
            bot.pathfinder.setGoal(null);
        }
    }

    const fallbackPos = candidates[0];
    seen.add(`${fallbackPos.x},${fallbackPos.y},${fallbackPos.z}`);
    const fallbackBlock = bot.blockAt(fallbackPos);
    const dist = Math.round(bot.entity.position.distanceTo(fallbackPos));
    return {
        ok: false,
        blockedTarget: {
            block: fallbackBlock?.name || blockOrFamily,
            pos: { x: fallbackPos.x, y: fallbackPos.y, z: fallbackPos.z },
        },
        message: `Вижу ${ruLabel(fallbackBlock?.name || blockOrFamily)} на [${fallbackPos.x}, ${fallbackPos.y}, ${fallbackPos.z}] (${dist}м), но прямой путь перекрыт водой/пропастью — напиши «копай безопасно», чтобы я прокопал обход.`,
    };
}

/**
 * Сбор выпавших предметов с земли (с фильтром по имени/семейству).
 */
export async function pickupItems(bot, itemFilter = null, radius = 16, opts = {}) {
    if (typeof bot?.nearestEntity !== 'function') {
        return opts.returnDetail ? makeSkillResult({ ok: false, code: SKILL_CODES.FAILED, message: 'Поиск предметов недоступен.' }) : true;
    }
    const deadline = Date.now() + 6500;
    let attempts = 0;
    let pickedCount = 0;
    const pickedNames = new Set();
    const isGearFilter = Boolean(itemFilter && GEAR_CATEGORIES.has(itemFilter));
    const ignoreSet = opts.ignoreItems
        ? new Set(Array.isArray(opts.ignoreItems) ? opts.ignoreItems : [...opts.ignoreItems])
        : null;
    const countMatchingInInv = () => {
        const items = bot.inventory?.items?.() || [];
        return items.reduce((s, i) => {
            if (!itemFilter) return s + (i.count || 1);
            const ok = matchesFamily(itemFilter, i.name) || (!isGearFilter && i.name.includes(itemFilter));
            return ok ? s + (i.count || 1) : s;
        }, 0);
    };
    const startInv = countMatchingInInv();
    const skippedIds = new Set();
    while (Date.now() < deadline && !bot.interrupt_code && attempts < 14) {
        attempts++;
        const drop = bot.nearestEntity(e => {
            if (!e || e.name !== 'item' || !e.position) return false;
            if (skippedIds.has(e.id)) return false;
            if (bot.entity.position.distanceTo(e.position) > radius) return false;
            if (typeof bot.blockAt === 'function' && isFluidBlock(bot.blockAt(e.position))) return false;
            let droppedName = null;
            try {
                const stack = typeof e.getDroppedItem === 'function' ? e.getDroppedItem() : (e.item || null);
                droppedName = stack?.name || null;
            } catch {
                droppedName = null;
            }
            if (isInsideTrashedDropZone(bot, e.position, droppedName)) return false;
            if (ignoreSet && droppedName && ignoreSet.has(droppedName)) return false;
            // Анти-Тарзан: не лезть на крону за дропом, застревшим высоко / на листве
            if (e.position.y > bot.entity.position.y + 1.5) return false;
            try {
                const under = bot.blockAt(e.position.offset(0, -0.5, 0));
                if (under?.name && under.name.endsWith('_leaves') && e.position.y > bot.entity.position.y + 0.6) return false;
            } catch {
                // ignore
            }
            return !itemFilter || !droppedName || matchesFamily(itemFilter, droppedName) || (!isGearFilter && droppedName.includes(itemFilter));
        });
        if (!drop) break;
        let matchedDropName = null;
        try {
            const stack = typeof drop.getDroppedItem === 'function' ? drop.getDroppedItem() : (drop.item || null);
            matchedDropName = stack?.name || null;
        } catch {
            matchedDropName = null;
        }
        // Если инвентарь полон, а на земле лежит важный предмет (или нужный по фильтру) — выкидываем мусор взамен!
        const emptySlotsNow = typeof bot.inventory?.emptySlotCount === 'function'
            ? bot.inventory.emptySlotCount()
            : Math.max(0, 36 - (bot.inventory?.items?.()?.length ?? 0));
        if (emptySlotsNow <= 0) {
            const dropImportant = Boolean(
                (matchedDropName && isProtectedImportantItem({ name: matchedDropName })) ||
                itemFilter
            );
            const hasFreeableStack = matchedDropName
                ? (bot.inventory?.items?.() || []).some(i => i.name === matchedDropName && (i.count || 1) < (i.stackSize || 64))
                : false;
            if (dropImportant && !hasFreeableStack) {
                await ensureInventorySpaceForMining(bot, matchedDropName || itemFilter, { minFreeSlots: 1 }).catch(() => {});
            }
        }
        const beforeStep = countMatchingInInv();
        try {
            bot.pathfinder.setMovements(createSafeMovements(bot, { canDig: false, allowSprinting: false, allowParkour: false }));
            await withTimeout(
                bot.pathfinder.goto(new GoalNear(drop.position.x, drop.position.y, drop.position.z, 0.9)),
                2500,
                () => null
            );
        } catch {
            break;
        }
        await new Promise(r => setTimeout(r, 180));
        const afterStep = countMatchingInInv();
        if (afterStep > beforeStep || drop.isValid === false) {
            pickedCount += Math.max(1, afterStep - beforeStep);
            if (matchedDropName) pickedNames.add(ruLabel(matchedDropName) || matchedDropName);
        } else if (drop.id != null) {
            skippedIds.add(drop.id);
        }
    }
    bot.pathfinder?.setGoal?.(null);
    const totalDelta = Math.max(pickedCount, countMatchingInInv() - startInv);
    if (!opts.returnDetail) return true;
    if (totalDelta > 0) {
        const namesTxt = [...pickedNames].slice(0, 4).join(', ');
        return makeSkillResult({
            ok: true,
            code: SKILL_CODES.OK,
            count: totalDelta,
            message: namesTxt ? `Подобрал: ${namesTxt} (${totalDelta} шт.).` : `Подобрал предметов: ${totalDelta} шт.`,
        });
    }
    const targetTxt = itemFilter ? ruLabel(itemFilter) : 'предметов';
    return makeSkillResult({
        ok: false,
        code: SKILL_CODES.NOT_FOUND,
        count: 0,
        message: `Рядом (в радиусе ${radius} бл.) не нашёл ${targetTxt} на земле.`,
    });
}

/**
 * Надёжная передача предмета / категории / ВСЕГО инвентаря игроку:
 * подходит к игроку на 2.5–3.5м, смотрит в глаза, выбрасывает точное количество и отходит на 2.8м назад.
 */
export async function giveToPlayerSafe(bot, playerName, itemOrAll, count = -1, fallbackPos = null) {
    let player = bot.players?.[playerName]?.entity;
    const allItems = bot.inventory?.items() || [];
    if (allItems.length === 0) {
        return { ok: false, message: 'Мой инвентарь пуст.' };
    }

    if (!player && fallbackPos) {
        try {
            bot.pathfinder.setMovements(createSafeMovements(bot, { canDig: false, allowSprinting: true }));
            await withTimeout(
                bot.pathfinder.goto(new GoalNear(fallbackPos.x, fallbackPos.y, fallbackPos.z, 3)),
                10000
            );
        } catch {
            try {
                bot.pathfinder.setMovements(createSafeMovements(bot, {
                    canDig: true,
                    allow1by1towers: false,
                    allowParkour: true,
                    allowSprinting: false,
                    liquidCost: 30,
                }));
                await withTimeout(
                    bot.pathfinder.goto(new GoalNear(fallbackPos.x, fallbackPos.y, fallbackPos.z, 3)),
                    12000,
                    () => null
                );
            } catch {
                // ignore
            }
        }
        bot.pathfinder.setGoal(null);
        player = bot.players?.[playerName]?.entity;
    }

    if (!player) {
        return { ok: false, message: `Не вижу игрока ${playerName} поблизости.` };
    }

    // Подходим к игроку на удобную дистанцию броска (2.6–3.4м)
    const dist = bot.entity.position.distanceTo(player.position);
    if (dist > 3.6) {
        try {
            bot.pathfinder.setMovements(createSafeMovements(bot, { canDig: false, allowSprinting: dist > 8 }));
            await withTimeout(
                bot.pathfinder.goto(new GoalNear(player.position.x, player.position.y, player.position.z, 2.6)),
                10000
            );
        } catch {
            // Если бот оказался в яме/шахте — разрешаем выбраться к игроку аккуратной копкой/подъёмом
            try {
                bot.pathfinder.setMovements(createSafeMovements(bot, {
                    canDig: true,
                    allow1by1towers: false,
                    allowParkour: true,
                    allowSprinting: false,
                    liquidCost: 30,
                }));
                await withTimeout(
                    bot.pathfinder.goto(new GoalNear(player.position.x, player.position.y, player.position.z, 2.6)),
                    12000,
                    () => null
                );
            } catch {
                // попробуем бросить с текущей позиции, если уже рядом
            }
        }
        bot.pathfinder.setGoal(null);
    } else if (dist < 1.6) {
        await stepBackFromEntity(bot, player, 2.5, 450);
    }

    const livePlayer = bot.players?.[playerName]?.entity;
    if (!livePlayer?.position) {
        return { ok: false, message: `Игрок ${playerName} пропал из зоны видимости — не выбрасываю вещи в пустоту.` };
    }
    player = livePlayer;
    if (bot.entity.position.distanceTo(player.position) > 7.5) {
        return { ok: false, message: `Не смог подойти к ${playerName} для передачи предметов.` };
    }

    const eyeY = player.eyeHeight ?? 1.62;
    await bot.lookAt(player.position.offset(0, eyeY, 0), true);

    if (itemOrAll === '__all__') {
        let totalTossed = 0;
        for (const stack of [...(bot.inventory?.items() || [])]) {
            if (bot.interrupt_code) break;
            try {
                await bot.tossStack(stack);
                totalTossed += stack.count;
            } catch {
                // ignore
            }
        }
        await new Promise(r => setTimeout(r, 250));
        if (bot.players?.[playerName]?.entity) {
            await stepBackFromEntity(bot, bot.players[playerName].entity, 3.0, 550);
        }
        return { ok: totalTossed > 0, count: totalTossed, message: `Скинул все вещи (${totalTossed} шт.) игроку ${playerName}.` };
    }

    const matches = findMatchingInventoryItems(bot, itemOrAll);
    if (matches.length === 0) {
        const avail = [...new Set((bot.inventory?.items() || []).map(i => ruLabel(i.name)))].slice(0, 8);
        const availNote = avail.length > 0 ? ` Есть только: ${avail.join(', ')}.` : '';
        return { ok: false, message: `У меня нет в инвентаре: ${ruLabel(itemOrAll)}.${availNote}` };
    }

    // Если это одиночный инструмент/оружие (например "скинь свой меч"), отдаём 1 лучший экземпляр, если число не задано явно
    const isSingleGear = matches[0].maxStackSize === 1 && (count === -1 || count === 64);
    const totalAvailable = matches.reduce((s, i) => s + i.count, 0);
    let remaining = isSingleGear
        ? 1
        : (count === -1 ? totalAvailable : Math.min(totalAvailable, Math.max(1, Number(count) || totalAvailable)));

    let tossed = 0;
    let mainName = matches[0].name;
    for (const stack of matches) {
        if (remaining <= 0 || bot.interrupt_code) break;
        const take = Math.min(stack.count, remaining);
        try {
            if (take === stack.count) {
                await bot.tossStack(stack);
            } else {
                await bot.toss(stack.type, stack.metadata, take);
            }
            tossed += take;
            remaining -= take;
        } catch {
            // ignore
        }
    }

    await new Promise(r => setTimeout(r, 300));
    if (bot.players?.[playerName]?.entity) {
        await stepBackFromEntity(bot, bot.players[playerName].entity, 2.9, 550);
    }

    if (tossed > 0) {
        return { ok: true, count: tossed, message: `Скинул ${ruLabel(mainName)} (${tossed} шт.) для ${playerName}.` };
    }
    return { ok: false, message: `Не удалось выбросить ${ruLabel(itemOrAll)}.` };
}

/**
 * Комбо-навык: добыть N блоков/ресурсов, собрать дроп (включая raw_iron с iron_ore!), вернуться к игроку и скинуть ему!
 */
export async function collectAndDeliver(bot, playerName, blockOrFamily, count = 8, opts = {}) {
    const goal = Math.max(1, Math.min(640, Number(count) || 8));
    const fallbackPos = bot.players?.[playerName]?.entity?.position?.clone?.() || null;

    const isMineable = blockOrFamily === 'log' || blockOrFamily === 'wood' ||
        blockOrFamily === 'stone' || blockOrFamily === 'dirt' || blockOrFamily === 'sand' ||
        blockOrFamily === 'gravel' || blockOrFamily === 'ancient_debris' || blockOrFamily === 'obsidian' ||
        blockOrFamily === 'netherrack' || blockOrFamily === 'blackstone' || blockOrFamily === 'basalt' ||
        blockOrFamily === 'soul_sand' || blockOrFamily === 'soul_soil' || blockOrFamily === 'glowstone' ||
        String(blockOrFamily).endsWith('_ore') || String(blockOrFamily).endsWith('_log') ||
        String(blockOrFamily).endsWith('_stem');

    if (!isMineable && getRecipeIngredients(blockOrFamily)) {
        const craftRes = await craftSmart(bot, blockOrFamily, goal, playerName, true);
        if (!craftRes.ok) return craftRes;
        const giveRes = await giveToPlayerSafe(bot, playerName, blockOrFamily, goal, fallbackPos);
        return {
            ok: giveRes.ok,
            message: giveRes.ok ? giveRes.message : `${craftRes.message} ${giveRes.message}`,
        };
    }

    const mineRes = await collectResourceSmart(bot, blockOrFamily, goal, playerName, false, opts);
    if (mineRes?.status === 'need_ingredients') {
        return mineRes;
    }
    await pickupItems(bot, null, 10);

    // Ищем в инвентаре реально выпавшие предметы (например raw_iron после копки iron_ore, cobblestone после stone, birch_log после log)
    const dropCandidates = getDropCandidatesForBlock(blockOrFamily);
    let chosenDrop = null;
    for (const cand of dropCandidates) {
        const found = findMatchingInventoryItems(bot, cand);
        if (found.length > 0) {
            chosenDrop = cand;
            break;
        }
    }

    if (!chosenDrop) {
        return {
            ok: false,
            message: mineRes.ok
                ? `Добыл блоки, но в инвентаре нет дропа ${ruLabel(blockOrFamily)} (возможно, нужна кирка получше).`
                : mineRes.message,
        };
    }

    const giveRes = await giveToPlayerSafe(bot, playerName, chosenDrop, goal, fallbackPos);
    if (mineRes.partial) {
        const delivered = giveRes.count ?? mineRes.count ?? 0;
        return {
            ok: false,
            partial: true,
            count: mineRes.count,
            message: giveRes.ok
                ? `Не удалось добыть полностью (${mineRes.count}/${goal}): скинул ${ruLabel(chosenDrop)} (${delivered} шт.) для ${playerName}.`
                : `${mineRes.message} ${giveRes.message}`,
        };
    }
    return {
        ok: giveRes.ok,
        message: giveRes.ok ? giveRes.message : `${mineRes.message} ${giveRes.message}`,
    };
}

/**
 * Выкопать яму ("сделай дырку 5 на 5") или комнату/землянку в стене ("в стене сделай хату").
 */
export async function excavateSpace(bot, width = 5, length = 5, height = 3, mode = 'pit', checkpoint = null) {
    const w = Math.max(2, Math.min(9, Number(width) || 5));
    const l = Math.max(2, Math.min(9, Number(length) || 5));
    const h = Math.max(2, Math.min(5, Number(height) || 3));
    const activeCp = checkpoint || bot._horizonExcavateCheckpoint;
    const reuseCp = Boolean(
        activeCp &&
        activeCp.mode === mode &&
        activeCp.w === w &&
        activeCp.l === l &&
        activeCp.h === h &&
        activeCp.origin &&
        Array.isArray(activeCp.remainingKeys) &&
        activeCp.remainingKeys.length > 0
    );

    const origin = reuseCp
        ? new Vec3(activeCp.origin.x, activeCp.origin.y, activeCp.origin.z)
        : bot.entity.position.floored();
    const yaw = bot.entity.yaw || 0;
    const rawX = -Math.sin(yaw);
    const rawZ = -Math.cos(yaw);
    const fx = reuseCp ? activeCp.fx : (Math.abs(rawX) >= Math.abs(rawZ) ? (rawX >= 0 ? 1 : -1) : 0);
    const fz = reuseCp ? activeCp.fz : (fx === 0 ? (rawZ >= 0 ? 1 : -1) : 0);

    let dug = 0;
    let targets = [];

    if (mode === 'room') {
        // Копаем комнату W x L высотой H вперёд от бота (в скалу/стену)
        const baseY = origin.y;
        for (let dist = 1; dist <= l; dist++) {
            for (let side = -Math.floor(w / 2); side <= Math.floor((w - 1) / 2); side++) {
                for (let dy = h - 1; dy >= 0; dy--) {
                    const bx = origin.x + fx * dist + (fz !== 0 ? side : 0);
                    const bz = origin.z + fz * dist + (fx !== 0 ? side : 0);
                    targets.push(new Vec3(bx, baseY + dy, bz));
                }
            }
        }
    } else {
        // Копаем яму W x L глубиной H перед ботом (центр сдвинут дальше от ног бота, чтобы он копал с края)
        const startX = origin.x + fx * (Math.floor(w / 2) + 2);
        const startZ = origin.z + fz * (Math.floor(l / 2) + 2);
        for (let depth = 0; depth < h; depth++) {
            for (let dx = -Math.floor(w / 2); dx <= Math.floor((w - 1) / 2); dx++) {
                for (let dz = -Math.floor(l / 2); dz <= Math.floor((l - 1) / 2); dz++) {
                    targets.push(new Vec3(startX + dx, origin.y - 1 - depth, startZ + dz));
                }
            }
        }
    }

    const posKey = (p) => `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;
    const remainingSet = reuseCp
        ? new Set(activeCp.remainingKeys)
        : new Set(targets.map(posKey));
    if (reuseCp) {
        targets = targets.filter(p => remainingSet.has(posKey(p)));
    }
    const syncCheckpoint = () => {
        bot._horizonExcavateCheckpoint = {
            mode,
            w,
            l,
            h,
            origin: { x: origin.x, y: origin.y, z: origin.z },
            fx,
            fz,
            remainingKeys: [...remainingSet],
        };
    };
    syncCheckpoint();

    const passes = mode === 'pit' ? 2 : 1;
    for (let pass = 0; pass < passes && !bot.interrupt_code; pass++) {
        let dugInPass = 0;
        for (const pos of targets) {
            if (bot.interrupt_code) break;
            const k = posKey(pos);
            if (!remainingSet.has(k)) continue;
            const blk = bot.blockAt(pos);
            if (!blk || blk.name === 'air' || blk.name === 'cave_air' || blk.name === 'bedrock' || isFluidBlock(blk)) {
                remainingSet.delete(k);
                syncCheckpoint();
                continue;
            }
            if (hasAdjacentFluid(bot, pos)) {
                remainingSet.delete(k);
                syncCheckpoint();
                continue;
            }
            // Не ломаем блок прямо под собственными ногами бота; на 2-м проходе сдвигаемся в сторону, чтобы докопать!
            let feet = bot.entity.position.floored();
            if (pos.x === feet.x && pos.z === feet.z && pos.y === feet.y - 1) {
                if (mode === 'pit' && pass > 0) {
                    const sideX = pos.x !== origin.x ? origin.x : pos.x + 1;
                    const sideZ = pos.z !== origin.z ? origin.z : pos.z + 1;
                    try {
                        bot.pathfinder.setMovements(createSafeMovements(bot, { canDig: false, allowSprinting: false }));
                        await withTimeout(
                            bot.pathfinder.goto(new GoalNear(sideX, origin.y, sideZ, 0.9)),
                            2000,
                            () => null
                        );
                    } catch {
                        // ignore step-aside failure
                    }
                    feet = bot.entity.position.floored();
                }
                if (pos.x === feet.x && pos.z === feet.z && pos.y === feet.y - 1) continue;
            }

            if (bot.entity.position.offset(0, 1.62, 0).distanceTo(pos.offset(0.5, 0.5, 0.5)) > 4.6) {
                try {
                    const approachX = mode === 'pit' && pos.x !== origin.x ? pos.x + Math.sign(origin.x - pos.x) : pos.x;
                    const approachZ = mode === 'pit' && pos.z !== origin.z ? pos.z + Math.sign(origin.z - pos.z) : pos.z;
                    bot.pathfinder.setMovements(createSafeMovements(bot, { canDig: true, allow1by1towers: true, allowSprinting: false, maxDropDown: 2 }));
                    await withTimeout(
                        bot.pathfinder.goto(new GoalNear(approachX, Math.max(pos.y, origin.y - 1), approachZ, 2.2)),
                        3500,
                        () => null
                    );
                } catch {
                    continue;
                }
            }
            const fresh = bot.blockAt(pos);
            if (!fresh || fresh.name === 'air' || fresh.name === 'cave_air' || isFluidBlock(fresh)) {
                remainingSet.delete(k);
                syncCheckpoint();
                continue;
            }
            if (bot.entity.position.offset(0, 1.62, 0).distanceTo(pos.offset(0.5, 0.5, 0.5)) > 4.8) continue;

            const dugOk = await safeFastDig(bot, pos, { equipForBlock: equipBestToolForBlock, maxReach: 4.85 });
            if (dugOk) {
                dug++;
                dugInPass++;
                remainingSet.delete(k);
                syncCheckpoint();
            }
        }
        if (dugInPass === 0) break;
    }

    bot.pathfinder?.setGoal?.(null);
    await pickupItems(bot, null, 8);
    if (mode === 'pit' && bot.entity.position.y < origin.y - 0.5) {
        await escapePit(bot, origin.y, origin);
    }
    if (mode === 'room' && dug > 0) {
        await furnishShelter(bot, origin.offset(fx * 2, 0, fz * 2), origin.offset(fx, 0, fz));
    }
    const interrupted = Boolean(bot.interrupt_code && remainingSet.size > 0);
    if (!interrupted) {
        bot._horizonExcavateCheckpoint = null;
    } else {
        syncCheckpoint();
    }
    return makeSkillResult({
        ok: dug > 0 || (reuseCp && remainingSet.size === 0),
        code: interrupted ? SKILL_CODES.PARTIAL : (dug > 0 ? SKILL_CODES.OK : SKILL_CODES.NOT_FOUND),
        count: dug,
        remainingCount: remainingSet.size,
        message: mode === 'room'
            ? (dug > 0 ? `Выкопал комнату в стене (${w}x${l}x${h}, убрано ${dug} бл.).` : 'Рядом впереди нет стены для копки комнаты — подойди к горе/стене и повтори.')
            : (dug > 0 ? `Выкопал яму ${w}x${l} (убрано ${dug} бл.).` : 'Не удалось выкопать яму на этом месте.'),
    });
}

async function furnishShelter(bot, interiorPos, doorPos = null) {
    const inv = bot.inventory?.items?.() || [];
    const torch = inv.find(i => i.name === 'torch');
    if (torch && interiorPos) {
        try {
            await skills.placeBlock(bot, 'torch', interiorPos.x, interiorPos.y, interiorPos.z, 'bottom', true);
        } catch {
            // ignore
        }
    }
    const door = inv.find(i => i.name.endsWith('_door'));
    if (door && doorPos) {
        try {
            await skills.placeBlock(bot, door.name, doorPos.x, doorPos.y, doorPos.z, 'bottom', true);
        } catch {
            // ignore
        }
    }
}

async function placeBlockAdjacentFast(bot, blockItem, pos) {
    if (!bot?.blockAt || !bot?.placeBlock || !blockItem) return false;
    const cur = bot.blockAt(pos);
    if (!cur || (cur.name !== 'air' && cur.name !== 'cave_air' && !cur.name.includes('grass'))) return false;
    const bp = bot.entity?.position;
    if (!bp) return false;
    // Не ставим блок прямо в свои ноги/голову
    const f = bp.floored();
    if (pos.x === f.x && pos.z === f.z && (pos.y === f.y || pos.y === f.y + 1)) return false;

    const faces = [
        [0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0],
    ];
    for (const [fx, fy, fz] of faces) {
        const refPos = pos.offset(fx, fy, fz);
        const ref = bot.blockAt(refPos);
        if (!ref || ref.boundingBox !== 'block') continue;
        if (bot.heldItem?.name !== blockItem.name && typeof bot.equip === 'function') {
            try { await bot.equip(blockItem, 'hand'); } catch { return false; }
        }
        try {
            await bot.lookAt?.(refPos.offset(0.5 - fx * 0.5, 0.5 - fy * 0.5, 0.5 - fz * 0.5), true);
            const pr = await withTimeout(Promise.resolve(bot.placeBlock(ref, new Vec3(-fx, -fy, -fz))), 2500, () => '__TIMEOUT__');
            if (pr === '__TIMEOUT__') continue;
            return true;
        } catch {
            // try next face
        }
    }
    return false;
}

function matchesShelterMaterial(itemName, preferredBlock) {
    if (!itemName) return false;
    if (!preferredBlock) return BUILDING_BLOCKS.has(itemName);
    if (preferredBlock === 'planks' || preferredBlock === 'oak_planks') {
        return itemName.endsWith('_planks');
    }
    if (preferredBlock === 'log' || preferredBlock === 'oak_log') {
        return itemName.endsWith('_log') || itemName.endsWith('_stem');
    }
    return itemName === preferredBlock;
}

function countShelterMaterial(bot, preferredBlock) {
    return (bot?.inventory?.items?.() || [])
        .filter(i => matchesShelterMaterial(i.name, preferredBlock))
        .reduce((acc, i) => acc + (Number(i.count) || 0), 0);
}

export async function buildQuickShelter(bot, size = 5, autoGather = false, preferredBlock = null) {
    const mat = preferredBlock ? String(preferredBlock).trim() : null;
    let have = countShelterMaterial(bot, mat);
    if (have < 72 && autoGather) {
        const need = Math.max(16, 76 - have);
        if (mat === 'planks' || (mat && mat.endsWith('_planks'))) {
            const logsNeed = Math.max(4, Math.ceil(need / 4));
            const targetLog = mat === 'planks' ? 'oak_log' : mat.replace(/_planks$/, '_log');
            const craftMat = mat === 'planks' ? 'oak_planks' : mat;
            await collectResourceSmart(bot, targetLog, logsNeed, null, true, { radius: 32, returnDetail: true }).catch(() => {});
            await pickupItems(bot, null, 8).catch(() => {});
            if (typeof skills.craftRecipe === 'function') {
                await skills.craftRecipe(bot, craftMat, Math.ceil(need / 4)).catch(() => {});
            }
        } else if (mat === 'cobblestone' || mat === 'stone') {
            await collectResourceSmart(bot, 'stone', need, null, true, { radius: 28, returnDetail: true }).catch(() => {});
            await pickupItems(bot, null, 8).catch(() => {});
        } else {
            await collectResourceSmart(bot, mat || 'dirt', need, null, true, { radius: 28, returnDetail: true }).catch(() => {});
            await pickupItems(bot, null, 8).catch(() => {});
        }
        have = countShelterMaterial(bot, mat);
    }
    const s = Math.max(4, Math.min(7, Number(size) || 5));
    const half = Math.floor(s / 2);
    const center = bot.entity.position.floored();
    const isReplaceablePlant = (name) => name === 'air' || name === 'cave_air' || name === 'void_air'
        || name === 'short_grass' || name === 'tall_grass' || name === 'grass'
        || name === 'fern' || name === 'large_fern' || name === 'dead_bush'
        || name === 'leaf_litter' || name === 'snow' || name === 'dandelion' || name === 'poppy';

    // Считаем сколько дыр в полу, чтобы не требовать лишние 25 блоков на уже твёрдый пол
    let floorHoles = 0;
    for (let dx = -half; dx <= half; dx++) {
        for (let dz = -half; dz <= half; dz++) {
            const fblk = bot.blockAt?.(center.offset(dx, -1, dz));
            if (!fblk || fblk.boundingBox !== 'block' || isReplaceablePlant(fblk.name)) {
                floorHoles++;
            }
        }
    }
    const minNeeded = floorHoles <= 6 ? 30 : 45;
    if (have < minNeeded) {
        bot._horizonLastShelterNeed = { size: s, material: mat || 'oak_planks', have, at: Date.now() };
        const matNote = mat ? ` (${mat})` : '';
        return {
            ok: false,
            message: `Для постройки дома нужно минимум ${minNeeded} строительных блоков${matNote} (сейчас ${have}). Дай мне блоки или напиши «выдай» / «сделай хату в стене».`,
        };
    }
    bot._horizonLastShelterNeed = null;
    let placed = 0;

    // Собираем позиции: сначала латаем дыры в полу (dy = -1), затем стены (dy 0..2), затем крышу (dy = 2) от края к центру
    const targets = [];
    for (let dx = -half; dx <= half; dx++) {
        for (let dz = -half; dz <= half; dz++) {
            const p = center.offset(dx, -1, dz);
            const fblk = bot.blockAt?.(p);
            if (!fblk || fblk.boundingBox !== 'block' || isReplaceablePlant(fblk.name)) {
                targets.push({ pos: p, isFloor: true });
            }
        }
    }
    for (let dy = 0; dy < 3; dy++) {
        for (let dx = -half; dx <= half; dx++) {
            for (let dz = -half; dz <= half; dz++) {
                const isWall = Math.abs(dx) === half || Math.abs(dz) === half;
                const isDoor = dx === 0 && dz === half && dy < 2;
                if (!isWall || isDoor) continue;
                targets.push({ pos: center.offset(dx, dy, dz), isFloor: false });
            }
        }
    }
    const roofCells = [];
    for (let dx = -half + 1; dx <= half - 1; dx++) {
        for (let dz = -half + 1; dz <= half - 1; dz++) {
            roofCells.push({
                pos: center.offset(dx, 2, dz),
                ring: Math.max(Math.abs(dx), Math.abs(dz)),
            });
        }
    }
    roofCells.sort((a, b) => b.ring - a.ring);
    for (const rc of roofCells) targets.push({ pos: rc.pos, isFloor: false });

    bot.modes?.pause?.('cowardice');
    bot.modes?.pause?.('self_defense');
    try {
        for (let pass = 0; pass < 2; pass++) {
            let passPlaced = 0;
            for (const { pos, isFloor } of targets) {
                if (bot.interrupt_code) break;
                const invNow = bot.inventory?.items() || [];
                const blockItem = (mat ? invNow.find(i => matchesShelterMaterial(i.name, mat)) : null)
                    || invNow.find(i => BUILDING_BLOCKS.has(i.name));
                if (!blockItem) break;
                const cur = bot.blockAt(pos);
                if (!cur) continue;
                if (isFloor) {
                    if (cur.boundingBox === 'block' && !isReplaceablePlant(cur.name)) continue;
                } else if (!isReplaceablePlant(cur.name)) {
                    continue;
                }
                if (cur.name !== 'air' && cur.name !== 'cave_air' && cur.name !== 'void_air' && !isFluidBlock(cur)) {
                    await bot.dig?.(cur).catch(() => {});
                }
                let dist = bot.entity.position.distanceTo(pos.offset(0.5, 0.5, 0.5));
                let ok = false;
                if (dist > 4.2) {
                    await walkToNear(bot, pos, 2.8, 4500).catch(() => {});
                    dist = bot.entity.position.distanceTo(pos.offset(0.5, 0.5, 0.5));
                }
                if (dist <= 4.5) {
                    ok = await placeBlockAdjacentFast(bot, blockItem, pos).catch(() => false);
                }
                if (!ok) {
                    try {
                        ok = await skills.placeBlock(bot, blockItem.name, pos.x, pos.y, pos.z);
                    } catch {
                        ok = false;
                    }
                }
                if (ok) {
                    placed++;
                    passPlaced++;
                }
            }
            if (passPlaced === 0) break;
        }

        if (placed > 0) {
            await furnishShelter(bot, center, center.offset(0, 0, half)).catch(() => {});
        }
    } finally {
        bot.modes?.unpause?.('cowardice');
        bot.modes?.unpause?.('self_defense');
    }

    const minComplete = Math.min(20, Math.ceil(targets.length * 0.4));
    const isOk = placed >= minComplete;
    return {
        ok: isOk,
        message: placed > 0
            ? (isOk
                ? `Построил укрытие (${s}x${s}, поставлено ${placed} бл.).`
                : `Построил укрытие частично (${s}x${s}, поставлено ${placed}/${targets.length} бл.).`)
            : 'Не удалось поставить блоки укрытия на этой площадке.',
    };
}

export async function clearBlocksNearby(bot, blockNamesCsv = 'torch,wall_torch', radius = 12) {
    if (!bot?.entity?.position || typeof bot.findBlocks !== 'function') {
        return makeSkillResult({ ok: false, code: SKILL_CODES.FAILED, message: 'Не могу сканировать блоки вокруг.' });
    }
    const targetNames = String(blockNamesCsv || 'torch,wall_torch')
        .split(',')
        .map(s => s.trim())
        .filter(Boolean);
    const idSet = new Set();
    for (const name of targetNames) {
        const id = mc.getBlockId?.(name);
        if (id != null) idSet.add(id);
    }
    const maxDist = Math.max(2, Math.min(24, Number(radius) || 12));
    let removed = 0;
    for (let pass = 0; pass < 2; pass++) {
        const positions = bot.findBlocks({
            matching: blk => Boolean(blk && (targetNames.includes(blk.name) || idSet.has(blk.type))),
            maxDistance: maxDist,
            count: 64,
        }) || [];
        if (positions.length === 0) {
            if (pass === 0) {
                return makeSkillResult({ ok: false, code: SKILL_CODES.NOT_FOUND, message: 'Рядом таких блоков не найдено.' });
            }
            break;
        }
        let passRemoved = 0;
        const remaining = [...positions];
        while (remaining.length > 0 && !bot.interrupt_code) {
            remaining.sort((a, b) => bot.entity.position.distanceTo(a) - bot.entity.position.distanceTo(b));
            const pos = remaining.shift();
            const blk = bot.blockAt?.(pos);
            if (!blk || (!targetNames.includes(blk.name) && !idSet.has(blk.type))) continue;
            if (bot.entity.position.distanceTo(pos.offset(0.5, 0.5, 0.5)) > 4.0) {
                await walkToNear(bot, pos, 2.5, 4000).catch(() => {});
            }
            let ok = await safeFastDig(bot, pos).catch(() => false);
            if (!ok) {
                const fresh = bot.blockAt?.(pos);
                if (fresh && (targetNames.includes(fresh.name) || idSet.has(fresh.type))) {
                    try {
                        await bot.lookAt?.(pos.offset(0.5, 0.25, 0.5), true);
                        await bot.dig?.(fresh, true, new Vec3(0, 1, 0));
                        ok = true;
                    } catch { /* ignore */ }
                }
            }
            if (ok) {
                removed++;
                passRemoved++;
            }
        }
        if (passRemoved === 0 || bot.interrupt_code) break;
    }
    if (removed > 0) {
        await pickupItems(bot, null, 6).catch(() => {});
    }
    return makeSkillResult({
        ok: removed > 0,
        code: removed > 0 ? SKILL_CODES.OK : SKILL_CODES.FAILED,
        count: removed,
        message: removed > 0 ? `Убрал блоков: ${removed} шт.` : 'Не удалось убрать блоки рядом.',
    });
}

export async function eatBestFood(bot, opts = {}) {
    const best = findBestInventoryItem(bot, 'food');
    if (best) {
        try {
            await bot.equip(best, 'hand');
            await bot.consume();
            if (!opts.silent) skills.log(bot, `Съел: ${ruLabel(best.name)}.`);
            return true;
        } catch {
            return false;
        } finally {
            if (opts.restoreWeapon !== false && bot._horizonCombatBusy) {
                await equipBestWeapon(bot).catch(() => {});
            }
        }
    }
    if (!opts.silent) skills.log(bot, 'В инвентаре нет еды.');
    return false;
}

/**
 * Умный крафт:
 * - если ресурсов не хватает и игрок рядом (<= 16м) -> подходит и спрашивает, может ли игрок скинуть;
 * - если игрок далеко или отказал / skipAsk === true -> сам добывает недостающие ресурсы и крафтит!
 */
export async function craftSmart(bot, itemName, count = 1, sender = null, skipAsk = false) {
    const goal = Math.max(1, Number(count) || 1);
    const plan = computeMissingIngredients(bot, itemName, goal);
    if (plan.unknownRecipe) {
        const ok = await skills.craftRecipe(bot, itemName, goal);
        return { ok, itemName, count: goal, message: ok ? `Скрафтил: ${ruLabel(itemName)}.` : `Не знаю рецепт крафта: ${ruLabel(itemName)}.` };
    }

    if (!plan.canCraftNow) {
        const senderEnt = sender ? bot.players?.[sender]?.entity : null;
        const dist = senderEnt?.position && bot.entity?.position
            ? bot.entity.position.distanceTo(senderEnt.position)
            : Infinity;
        const playerIsNear = Boolean(senderEnt && dist <= 16);

        if (playerIsNear && !skipAsk) {
            if (dist > 5 && bot.pathfinder) {
                try {
                    bot.pathfinder.setMovements(createSafeMovements(bot, { canDig: false, allowSprinting: false }));
                    await withTimeout(
                        bot.pathfinder.goto(new GoalNear(senderEnt.position.x, senderEnt.position.y, senderEnt.position.z, 3.5)),
                        6000,
                        () => null
                    );
                } catch {
                    // ignore
                }
                bot.pathfinder.setGoal(null);
            }
            return makeSkillResult({
                ok: false,
                code: SKILL_CODES.MISSING_INGREDIENTS,
                status: 'need_ingredients',
                itemName,
                count: goal,
                missing: plan.missing,
                sender,
                message: `Для крафта ${ruLabel(itemName)} не хватает: ${formatMissingRu(plan.missing)}. Есть у тебя? Напиши «есть» и скидывай, или «нет» — я сам добуду!`,
            });
        }

        // Игрок далеко или сказал "нет" -> сначала проверяем известные сундуки в WorldMemory (48 бл.), затем добываем сами!
        const wm = getWorldMemory(bot);
        const dim = getDimensionName(bot);
        let currentPlan = plan;
        for (const miss of currentPlan.missing) {
            if (bot.interrupt_code) break;
            const knownChests = wm.findContainersWithItem(miss.item, dim, bot.entity?.position || null, 48);
            if (knownChests.length > 0) {
                await takeCategoryFromChest(bot, miss.item, miss.count).catch(() => {});
            }
        }
        currentPlan = computeMissingIngredients(bot, itemName, goal);
        if (!currentPlan.canCraftNow) {
            for (const miss of currentPlan.missing) {
                if (bot.interrupt_code) break;
                const gather = getGatherPlanForIngredient(miss.item, miss.count);
                if (gather.action === 'mine') {
                    await collectResourceSmart(bot, gather.block, gather.count, sender, true);
                } else if (gather.action === 'mine_and_smelt') {
                    await collectResourceSmart(bot, gather.block, gather.count, sender, true);
                    await smeltAllOres(bot);
                }
            }
        }

        const recheck = computeMissingIngredients(bot, itemName, goal);
        if (!recheck.canCraftNow) {
            return {
                ok: false,
                itemName,
                count: goal,
                missing: recheck.missing,
                message: `Не удалось добыть всё для крафта ${ruLabel(itemName)} (не хватает: ${formatMissingRu(recheck.missing)}).`,
            };
        }
    }

    // Докрафчиваем промежуточные (доски из доминирующего бревна, палки, верстак) с проверкой радиуса 20 бл.
    const dominantLog = pickDominantFamilyItem(bot, n => n.endsWith('_log') || n.endsWith('_stem'));
    let effectiveTarget = itemName;
    if (itemName === 'oak_planks' && dominantLog) {
        const invHasOakLog = (bot.inventory?.items?.() || []).some(i => i.name === 'oak_log');
        if (!invHasOakLog) {
            effectiveTarget = planksForLog(dominantLog.name);
        }
    }

    const batches = Math.max(1, Math.ceil(goal / (plan.recipe?.craftedCount || 1)));
    try {
        const items = bot.inventory?.items?.() || [];
        const needStick = Number(plan.recipe?.ingredients?.stick || 0) * batches;
        const stickCountPre = items.filter(i => i.name === 'stick').reduce((s, i) => s + i.count, 0);
        const extraPlanksForSticks = needStick > stickCountPre ? Math.ceil((needStick - stickCountPre) / 4) * 2 : 0;
        const nearbyTablePre = findNearbyWorkstation(bot, 'crafting_table', 20);
        const hasTablePre = items.some(i => i.name === 'crafting_table') || Boolean(nearbyTablePre);
        const extraPlanksForTable = (plan.needsTable && !hasTablePre && effectiveTarget !== 'crafting_table') ? 4 : 0;
        const needPlanks = Number(plan.recipe?.ingredients?.oak_planks || plan.recipe?.ingredients?.planks || 0) * batches + extraPlanksForSticks + extraPlanksForTable;
        const plankCount = items.filter(i => i.name.endsWith('_planks')).reduce((s, i) => s + i.count, 0);
        if (dominantLog && !effectiveTarget.endsWith('_planks') && needPlanks > plankCount) {
            const plankBatches = Math.max(1, Math.ceil((needPlanks - plankCount) / 4));
            await skills.craftRecipe(bot, planksForLog(dominantLog.name), plankBatches);
        } else if (!items.some(i => i.name.endsWith('_planks')) && dominantLog && !effectiveTarget.endsWith('_planks')) {
            await skills.craftRecipe(bot, planksForLog(dominantLog.name), 2);
        }
        const stickCount = (bot.inventory?.items?.() || []).filter(i => i.name === 'stick').reduce((s, i) => s + i.count, 0);
        if (needStick > 0 && stickCount < needStick) {
            const stickBatches = Math.max(1, Math.ceil((needStick - stickCount) / 4));
            await skills.craftRecipe(bot, 'stick', stickBatches);
        }
        const nearbyTable = nearbyTablePre || findNearbyWorkstation(bot, 'crafting_table', 20);
        if (nearbyTable?.position) {
            getWorldMemory(bot).recordStation(bot, nearbyTable.position, 'crafting_table');
        }
        const hasTable = (bot.inventory?.items?.() || []).some(i => i.name === 'crafting_table') ||
            Boolean(nearbyTable);
        if (plan.needsTable && !hasTable && effectiveTarget !== 'crafting_table') {
            await skills.craftRecipe(bot, 'crafting_table', 1);
        }
    } catch {
        // если промежуточный крафт не нужен или уже сделан — продолжаем к финальному
    }

    const crafted = await skills.craftRecipe(bot, effectiveTarget, batches);
    if (crafted) {
        bot._horizonWorkingMemory?.updateFocus?.({ lastCraftedItem: effectiveTarget });
    }
    return makeSkillResult({
        ok: Boolean(crafted),
        code: crafted ? SKILL_CODES.OK : SKILL_CODES.MISSING_INGREDIENTS,
        itemName: effectiveTarget,
        count: goal,
        message: crafted
            ? `Скрафтил: ${ruLabel(effectiveTarget)} (x${goal}).`
            : `Не удалось скрафтить ${ruLabel(effectiveTarget)}.`,
    });
}

/**
 * Ждёт, пока игрок скинет недостающие ресурсы (до waitMs), подбирает их и крафтит предмет.
 * Если игрок скинул не всё — оставшееся бот додобудет сам.
 */
export async function waitPickupAndCraft(bot, sender, itemName, count = 1, waitMs = 15000) {
    const senderEnt = sender ? bot.players?.[sender]?.entity : null;
    if (senderEnt?.position && bot.entity?.position && bot.entity.position.distanceTo(senderEnt.position) > 4.2) {
        try {
            bot.pathfinder.setMovements(createSafeMovements(bot, { canDig: false, allowSprinting: false }));
            await withTimeout(
                bot.pathfinder.goto(new GoalNear(senderEnt.position.x, senderEnt.position.y, senderEnt.position.z, 2.5)),
                6000,
                () => null
            );
        } catch {
            // ignore
        }
        bot.pathfinder.setGoal(null);
    }

    const deadline = Date.now() + waitMs;
    while (Date.now() < deadline && !bot.interrupt_code) {
        await pickupItems(bot, null, 7);
        const check = computeMissingIngredients(bot, itemName, count);
        if (check.canCraftNow) break;
        await new Promise(r => setTimeout(r, 500));
    }

    return await craftSmart(bot, itemName, count, sender, true);
}

/**
 * Возврат к сохранённым координатам смерти и сбор выпавшего лута.
 */
export async function recoverDeathLoot(bot, deathPos) {
    if (!deathPos) {
        return { ok: false, message: 'Координаты последней смерти не сохранены.' };
    }
    const tx = Math.round(deathPos.x);
    const ty = Math.round(deathPos.y);
    const tz = Math.round(deathPos.z);

    let navOk = !bot.entity?.position || bot.entity.position.distanceTo(new Vec3(tx, ty, tz)) <= 8;
    try {
        bot.pathfinder.setMovements(createSafeMovements(bot, { canDig: false, allowSprinting: true }));
        const navRes = await withTimeout(
            bot.pathfinder.goto(new GoalNear(tx, ty, tz, 2.5)),
            15000,
            () => '__TIMEOUT__'
        );
        navOk = navRes !== '__TIMEOUT__';
    } catch {
        navOk = false;
    }
    if (!navOk) {
        try {
            bot.pathfinder.setMovements(createSafeMovements(bot, { canDig: true, allow1by1towers: false, allowParkour: true, allowSprinting: false, liquidCost: 35 }));
            const navRes2 = await withTimeout(
                bot.pathfinder.goto(new GoalNear(tx, ty, tz, 2.5)),
                15000,
                () => '__TIMEOUT__'
            );
            navOk = navRes2 !== '__TIMEOUT__';
        } catch {
            // попробуем собрать в текущем радиусе
        }
    }
    bot.pathfinder?.setGoal?.(null);
    await pickupItems(bot, null, 14);
    const reached = navOk || !bot.entity?.position || bot.entity.position.distanceTo(new Vec3(tx, ty, tz)) <= 8;
    return {
        ok: reached,
        message: reached
            ? `Добежал до места гибели [${tx}, ${ty}, ${tz}] и собрал выпавшие вещи.`
            : `Не удалось добраться до места гибели [${tx}, ${ty}, ${tz}].`,
    };
}

// depositAllToChest, takeCategoryFromChest, collectAndStore, smeltAllOres, isProtectedUtilityItem, findNearestStorage перенесены в ./skills/storage_skills.js

export function formatInventorySummary(bot) {
    const pos = bot.entity?.position;
    const coords = pos ? `${Math.round(pos.x)} ${Math.round(pos.y)} ${Math.round(pos.z)}` : '?';
    const hp = Math.round(bot.health ?? 20);
    const food = Math.round(bot.food ?? 20);
    const counts = new Map();
    for (const item of bot.inventory?.items() || []) {
        const lbl = ruLabel(item.name);
        counts.set(lbl, (counts.get(lbl) || 0) + item.count);
    }
    const offhand = bot.inventory?.slots?.[45];
    if (offhand?.name) {
        const offLbl = `${ruLabel(offhand.name)}(лев)`;
        counts.set(offLbl, (counts.get(offLbl) || 0) + offhand.count);
    }
    const top = [...counts.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 10)
        .map(([lbl, c]) => `${lbl}:${c}`)
        .join(', ');
    return `ХП:${hp}/20 Сытость:${food}/20 Поз:[${coords}] | ${top || 'инвентарь пуст'}`;
}

/**
 * Безопасный отход от игрока на заданное количество блоков (без падения в лаву/обрыв).
 */
export async function moveAwayFromPlayerSafe(bot, playerName, distance = 6) {
    const distGoal = Math.max(1, Math.min(32, Number(distance) || 6));
    if (!bot?.entity?.position) return { ok: false, message: 'Не вижу мир.' };

    const playerEnt = playerName ? bot.players?.[playerName]?.entity : null;
    const rawDx = playerEnt?.position
        ? bot.entity.position.x - playerEnt.position.x
        : Math.sin(bot.entity.yaw || 0);
    const rawDz = playerEnt?.position
        ? bot.entity.position.z - playerEnt.position.z
        : Math.cos(bot.entity.yaw || 0);

    const safeDir = chooseSafeCombatDir(bot, rawDx, rawDz);
    if (!safeDir) {
        return { ok: false, message: 'Позади и по бокам обрыв или лава — не могу безопасно отойти.' };
    }

    const tx = Math.round(bot.entity.position.x + safeDir.dx * distGoal);
    const ty = Math.round(bot.entity.position.y);
    const tz = Math.round(bot.entity.position.z + safeDir.dz * distGoal);

    try {
        bot.pathfinder.setMovements(createSafeMovements(bot, { canDig: false, allowSprinting: distGoal >= 5, liquidCost: 60 }));
        await withTimeout(
            bot.pathfinder.goto(new GoalNear(tx, ty, tz, 1.5)),
            6000
        );
    } catch {
        await safeCombatMove(bot, safeDir, Math.min(1800, distGoal * 240), setCtrl);
    } finally {
        bot.pathfinder?.setGoal?.(null);
    }
    return { ok: true, distance: distGoal, message: `Отошёл на ${distGoal} бл.` };
}

/**
 * Безопасный поиск ближайшего моба точного вида в мире (без провокации/атаки).
 * При skipPrevious=true пропускает уже найденных по id и координатам, а при необходимости
 * делает безопасный разведывательный обход в сторону.
 */
export async function searchEntitySafe(bot, mobName, maxRange = 256, skipPrevious = false, opts = {}) {
    if (!bot?.entity?.position) return { ok: false, message: 'Не вижу мир.' };
    const want = String(mobName || '').toLowerCase().trim();
    if (!skipPrevious || !bot._horizonLastEntitySearch || bot._horizonLastEntitySearch.mobName !== want) {
        bot._horizonLastEntitySearch = { mobName: want, maxRange, seenIds: new Set(), seenPositions: [] };
    }
    const { seenIds, seenPositions } = bot._horizonLastEntitySearch;

    const findCandidates = () => Object.values(bot.entities || {})
        .filter(e => e && e.id !== bot.entity.id && e.type !== 'player' && e.position && e.isValid !== false)
        .filter(e => String(e.name || '').toLowerCase() === want)
        .filter(e => !seenIds.has(e.id) && !seenPositions.some(p => p.distanceTo(e.position) <= 3.5))
        .map(e => ({ entity: e, dist: bot.entity.position.distanceTo(e.position) }))
        .filter(x => x.dist <= maxRange)
        .sort((a, b) => a.dist - b.dist);

    let list = findCandidates();

    // Если при поиске «другого» рядом никого нет — пробуем безопасно пройти в другую сторону и осмотреть окрестности
    if (skipPrevious && list.length === 0 && !opts.noExplore &&
        typeof bot.pathfinder?.goto === 'function' && typeof bot.blockAt === 'function') {
        const lastPos = seenPositions[seenPositions.length - 1];
        const awayBase = lastPos
            ? Math.atan2(bot.entity.position.z - lastPos.z, bot.entity.position.x - lastPos.x)
            : (bot.entity.yaw || 0);
        for (let step = 0; step < 2 && !bot.interrupt_code; step++) {
            const angle = awayBase + (step === 1 ? Math.PI / 2 : 0);
            const dx = Math.cos(angle);
            const dz = Math.sin(angle);
            if (hasGapAhead(bot, dx, dz)) continue;
            const rx = Math.round(bot.entity.position.x + dx * 20);
            const rz = Math.round(bot.entity.position.z + dz * 20);
            try {
                bot.pathfinder.setMovements(createSafeMovements(bot, {
                    canDig: false,
                    allow1by1towers: false,
                    allowParkour: true,
                    allowSprinting: true,
                }));
                const exploreGoal = GoalXZ
                    ? new GoalXZ(rx, rz)
                    : new GoalNear(rx, Math.round(bot.entity.position.y), rz, 3);
                await withTimeout(
                    bot.pathfinder.goto(exploreGoal),
                    4500
                );
            } catch {
                // обрыв/преграда — пробуем другое направление
            } finally {
                bot.pathfinder?.setGoal?.(null);
            }
            list = findCandidates();
            if (list.length > 0) break;
        }
    }

    if (list.length === 0) {
        return {
            ok: false,
            message: skipPrevious
                ? `Другого ${ruLabel(mobName)} поблизости больше не найдено.`
                : `В радиусе ${maxRange} бл. не найдено: ${ruLabel(mobName)}.`,
        };
    }

    const target = list[0].entity;
    seenIds.add(target.id);
    while (seenIds.size > 128) {
        seenIds.delete(seenIds.values().next().value);
    }
    seenPositions.push(
        typeof target.position.clone === 'function'
            ? target.position.clone()
            : new Vec3(target.position.x, target.position.y, target.position.z)
    );
    if (seenPositions.length > 128) {
        seenPositions.splice(0, seenPositions.length - 128);
    }
    const tx = Math.round(target.position.x);
    const ty = Math.round(target.position.y);
    const tz = Math.round(target.position.z);

    if (list[0].dist > 6) {
        try {
            bot.pathfinder.setMovements(createSafeMovements(bot, {
                canDig: false,
                allow1by1towers: false,
                allowParkour: true,
                maxDropDown: 3,
                allowSprinting: list[0].dist > 10,
                liquidCost: 60,
            }));
            await withTimeout(
                bot.pathfinder.goto(new GoalNear(tx, ty, tz, 4.5)),
                8000
            );
        } catch {
            if (bot.entity.position.distanceTo(target.position) > 10 && GoalXZ) {
                try {
                    await withTimeout(
                        bot.pathfinder.goto(new GoalXZ(tx, tz)),
                        5000
                    );
                } catch {
                    // прямой путь перекрыт — честно сообщим об этом ниже
                }
            }
        } finally {
            bot.pathfinder?.setGoal?.(null);
        }
    }

    const finalDist = Math.round(bot.entity.position.distanceTo(target.position));
    const kindWord = skipPrevious ? 'другого' : 'ближайшего';
    bot._horizonWorkingMemory?.updateFocus?.({ lastFoundPos: { x: tx, y: ty, z: tz } });
    if (finalDist > 10) {
        return {
            ok: true,
            id: target.id,
            pos: { x: tx, y: ty, z: tz },
            reachable: false,
            message: `Вижу ${kindWord} ${ruLabel(target.name || mobName)} на [${tx}, ${ty}, ${tz}] (${finalDist}м), но прямой путь перекрыт.`,
        };
    }
    return {
        ok: true,
        id: target.id,
        pos: { x: tx, y: ty, z: tz },
        message: `Нашёл ${kindWord} ${ruLabel(target.name || mobName)} на [${tx}, ${ty}, ${tz}] (дистанция ${finalDist}м).`,
    };
}

export function lookAroundSummary(bot) {
    const pos = bot.entity?.position;
    if (!pos) return 'Не вижу мир.';
    const players = Object.values(bot.players || {})
        .filter(p => p.username !== bot.username && p.entity)
        .map(p => `${p.username}(${Math.round(pos.distanceTo(p.entity.position))}м)`);
    const hostiles = world.getNearbyEntities(bot, 20)
        .filter(e => mc.isHostile(e))
        .slice(0, 4)
        .map(e => `${ruLabel(e.name)}(${Math.round(pos.distanceTo(e.position))}м)`);
    const poiLabels = [];
    for (const [label, family] of [['дерево', 'log'], ['руда', 'ore'], ['верстак', 'crafting_table'], ['печь', 'furnace'], ['сундук', 'chest'], ['кровать', 'bed']]) {
        const ids = expandFamily(family)
            .map(n => bot.registry?.blocksByName?.[n]?.id)
            .filter(Boolean);
        if (ids.length > 0 && typeof bot.findBlock === 'function') {
            const b = bot.findBlock({ matching: ids, maxDistance: 24 });
            if (b) poiLabels.push(`${label}(${Math.round(pos.distanceTo(b.position))}м)`);
        }
    }
    const parts = [
        `Поз:[${Math.round(pos.x)},${Math.round(pos.y)},${Math.round(pos.z)}]`,
        players.length ? `Игроки: ${players.join(', ')}` : null,
        hostiles.length ? `Враги: ${hostiles.join(', ')}` : 'Врагов нет',
        poiLabels.length ? `Рядом: ${poiLabels.join(', ')}` : null,
    ].filter(Boolean);
    return parts.join(' | ');
}

/**
 * После разовой добычи: вернуться к хозяину на 2.6–3.0 м и повернуться лицом к глазам.
 * Хозяин в радиусе 3.5..24 м, без прерывания и без других задач.
 */
export async function returnToOwnerAfterTask(agent, opts = {}) {
    const bot = agent?.bot;
    if (!bot?.entity?.position || bot.interrupt_code) return false;
    const ownerName = agent._horizonOwner || agent._horizonLastSender || null;
    let ownerEnt = ownerName ? bot.players?.[ownerName]?.entity : null;
    if (!ownerEnt?.position) return false;
    const st = agent._horizonTaskState;
    if (st && (st.activeFiniteTask || st.activeFiniteLabel || (Array.isArray(st.stack) && st.stack.length > 1))) return false;
    const d = bot.entity.position.distanceTo(ownerEnt.position);
    if (d < 3.5 || d > 24) return false;
    const stand = opts.standDist ?? 2.8;
    await walkToNear(bot, ownerEnt.position, stand, opts.timeoutMs ?? 10_000);
    if (bot.interrupt_code) return false;
    ownerEnt = bot.players?.[ownerName]?.entity || ownerEnt;
    try {
        await bot.lookAt?.(ownerEnt.position.offset(0, ownerEnt.eyeHeight ?? 1.62, 0), false);
    } catch {
        // ignore look error
    }
    return true;
}

export async function walkToNear(bot, pos, dist = 2.2, timeoutMs = 10000) {
    if (!bot?.entity?.position || !pos || typeof bot.pathfinder?.goto !== 'function') return;
    if (bot.entity.position.distanceTo(pos) <= dist + 0.8) return;
    try {
        bot.pathfinder.setMovements(createSafeMovements(bot, { canDig: false, allowSprinting: false }));
        await withTimeout(
            bot.pathfinder.goto(new GoalNear(pos.x, pos.y, pos.z, dist)),
            timeoutMs,
            () => null
        );
    } catch {
        // ignore nav timeout
    } finally {
        bot.pathfinder?.setGoal?.(null);
    }
}

// buildBridge, lightUpArea, harvestAndReplant, breedAnimals, gatherFoodAndDeliver, sealHazards перенесены в ./skills/utility_skills.js

/**
 * Безопасная лестничная шахта строго до указанной высоты Y.
 */
export async function mineToTargetY(bot, targetY = -54, sender = null) {
    if (!bot?.entity?.position) return { ok: false, message: 'Не вижу мир.' };
    const parsedY = Number(targetY);
    const clampedY = Math.max(-59, Math.min(250, Number.isFinite(parsedY) ? Math.round(parsedY) : -54));
    const curY = Math.floor(bot.entity.position.y);
    if (Math.abs(curY - clampedY) <= 2) {
        return { ok: true, message: `Я уже на высоте Y=${curY} (цель Y=${clampedY}).` };
    }
    if (curY < clampedY) {
        const upRes = await tunnelDirectToTarget(bot, bot.entity.position.floored().offset(12, clampedY - curY, 0), {
            reach: 2.5,
            maxSteps: Math.min(96, Math.abs(clampedY - curY) * 2 + 12),
            equipForBlock: equipBestToolForBlock,
        });
        return {
            ok: Math.floor(bot.entity.position.y) >= clampedY - 3,
            steps: upRes.steps,
            message: `Поднялся до Y=${Math.floor(bot.entity.position.y)} (цель Y=${clampedY}).`,
        };
    }

    const toolCheck = await ensureToolForBlock(bot, 'stone', sender, true);
    if (!toolCheck.ok) return toolCheck;
    if (curY - clampedY > 25) {
        await ensurePickaxeDurabilityBudget(bot, {
            minTier: 1,
            goal: Math.max(8, Math.round((curY - clampedY) / 4)),
            craftSparePickaxe: (b, spare) => craftSmart(b, spare, 1, sender, true),
        });
    }
    const goalPos = new Vec3(
        Math.floor(bot.entity.position.x) + Math.max(8, curY - clampedY),
        clampedY,
        Math.floor(bot.entity.position.z)
    );
    const res = await tunnelDirectToTarget(bot, goalPos, {
        reach: 2.5,
        maxSteps: Math.min(120, (curY - clampedY) * 2 + 16),
        equipForBlock: equipBestToolForBlock,
    });
    const endY = Math.floor(bot.entity.position.y);
    return {
        ok: endY <= clampedY + 3,
        steps: res.steps,
        message: `Спустился до высоты Y=${endY} (цель Y=${clampedY}).`,
    };
}

// fishSmart и farmMobs перенесены в ./skills/utility_skills.js

/**
 * Скрафтить и/или надеть лучший комплект брони или набор инструментов.
 */
export async function craftGearSet(bot, kind = 'armor', material = null, sender = null) {
    const items = bot.inventory?.items?.() || [];
    const pickMaterial = () => {
        if (material) return material;
        const countOf = (name) => items.filter(i => i.name === name).reduce((s, i) => s + i.count, 0);
        if (countOf('diamond') >= 4) return 'diamond';
        if (countOf('iron_ingot') >= 4) return 'iron';
        if (countOf('copper_ingot') >= 4) return 'copper';
        if (countOf('gold_ingot') >= 4) return 'golden';
        if (countOf('leather') >= 4) return 'leather';
        if (kind === 'tools' && countOf('cobblestone') >= 4) return 'stone';
        return kind === 'armor' ? 'iron' : 'stone';
    };

    const mat = pickMaterial();
    const targets = kind === 'tools'
        ? [`${mat}_pickaxe`, `${mat}_sword`, `${mat}_axe`, `${mat}_shovel`]
        : [`${mat}_helmet`, `${mat}_chestplate`, `${mat}_leggings`, `${mat}_boots`];

    const crafted = [];
    for (const itemName of targets) {
        if (bot.interrupt_code) break;
        if (items.some(i => i.name === itemName)) continue;
        const res = await craftSmart(bot, itemName, 1, sender, true);
        if (res?.ok) crafted.push(ruLabel(itemName));
    }

    let equipMsg = '';
    if (kind === 'armor') {
        const eq = await equipSmart(bot, 'armor', 'hand');
        if (eq?.ok) equipMsg = eq.message;
    }

    if (crafted.length > 0) {
        return {
            ok: true,
            crafted,
            message: `Скрафтил (${crafted.join(', ')}).${equipMsg ? ` ${equipMsg}` : ''}`,
        };
    }
    if (equipMsg) {
        return { ok: true, message: `Улучшил экипировку: ${equipMsg}` };
    }
    return {
        ok: false,
        message: `Не хватает ресурсов для крафта комплекта (${kind === 'tools' ? 'инструментов' : 'брони'} из ${mat}).`,
    };
}

/**
 * Снять надетую броню обратно в инвентарь.
 */
export async function unequipArmor(bot) {
    if (!bot?.unequip) return { ok: false, message: 'Не могу снять броню в этом окружении.' };
    let removed = 0;
    for (const slot of ['head', 'torso', 'legs', 'feet']) {
        try {
            await bot.unequip(slot);
            removed++;
        } catch {
            // slot was empty or inventory full
        }
    }
    return {
        ok: removed > 0,
        count: removed,
        message: removed > 0 ? `Снял броню (${removed} эл.).` : 'На мне сейчас нет брони (или инвентарь переполнен).',
    };
}

// takeAllFromChest перенесён в ./skills/storage_skills.js, healSelf в ./skills/utility_skills.js

/**
 * Отформатировать список запомненных координат/точек из MemoryBank на русском.
 */
export function formatSavedPlaces(memoryBank) {
    const mem = memoryBank?.getJson?.() || memoryBank?.memory || {};
    const entries = Object.entries(mem).filter(([, v]) => Array.isArray(v) && v.length >= 3);
    if (entries.length === 0) {
        return 'Запомненных точек пока нет. Напиши «это дом» или «запомни ферма».';
    }
    const list = entries.slice(0, 12).map(([k, v]) => `${k}: [${Math.round(v[0])}, ${Math.round(v[1])}, ${Math.round(v[2])}]`);
    return `Запомненные точки: ${list.join(', ')}.`;
}

/**
 * Физические рефлексы каждого тика:
 * 1) Плавание в воде/лаве + выпрыгивание на берег + экстренное спасение от утопления (ломает потолок над головой).
 * 2) Ассист перепрыгивания 1 блока на гранях/углах блоков (чтобы бот никогда не залипал на краю).
 * 3) Авто-тотем в левую руку, если тотем лежит в инвентаре и левая рука свободна.
 */
/**
 * Легальная 360° PvE боевая аура (без чит-пакетов):
 * автоматически атакует ближайшего враждебного моба в ванильном радиусе удара (<=3.4 м)
 * честными критическими ударами на падении по кулдауну оружия.
 */
/**
 * Периодическая очистка кэшей рефлексов, трекера и поисков (против утечек RAM за долгие сессии).
 */
export function sweepHorizonRuntimeCaches(agent, now = Date.now()) {
    const bot = agent?.bot;
    if (agent?._playerLastPos instanceof Map) {
        const players = bot?.players || {};
        for (const [uname, entry] of agent._playerLastPos.entries()) {
            const online = Boolean(players[uname]);
            if (!online && (!entry?.at || now - entry.at > 600_000)) {
                agent._playerLastPos.delete(uname);
            }
        }
    }
    if (bot?._playerHurtAt instanceof Map) {
        const entities = bot?.entities || {};
        for (const [eid, hurtAt] of bot._playerHurtAt.entries()) {
            if (!entities[eid] && now - hurtAt > 600_000) {
                bot._playerHurtAt.delete(eid);
            }
        }
    }
    if (bot?._horizonMotionTracker instanceof Map) {
        const players = bot?.players || {};
        for (const [uname, entry] of bot._horizonMotionTracker.entries()) {
            const online = Boolean(players[uname]);
            if (!online && (!entry?.lastSampleAt || now - entry.lastSampleAt > 600_000 || !entry.breadcrumbs?.length)) {
                bot._horizonMotionTracker.delete(uname);
            }
        }
    }
    const blockSeen = bot?._horizonLastBlockSearch?.seen;
    if (blockSeen instanceof Set && blockSeen.size > 128) {
        while (blockSeen.size > 128) {
            blockSeen.delete(blockSeen.values().next().value);
        }
    }
    const entSearch = bot?._horizonLastEntitySearch;
    if (entSearch?.seenIds instanceof Set && entSearch.seenIds.size > 128) {
        while (entSearch.seenIds.size > 128) {
            entSearch.seenIds.delete(entSearch.seenIds.values().next().value);
        }
    }
    if (Array.isArray(entSearch?.seenPositions) && entSearch.seenPositions.length > 128) {
        entSearch.seenPositions.splice(0, entSearch.seenPositions.length - 128);
    }
    if (Array.isArray(bot?._trashedDropZones)) {
        bot._trashedDropZones = bot._trashedDropZones.filter(z => z && z.expiresAt > now);
    }
}

export async function tickPvECombatAura(agent) {
    const bot = agent?.bot;
    if (!agent?._horizonCombatAura || !bot?.entity?.position || bot.interrupt_code) return false;
    if (bot._horizonAuraBusy || bot._horizonCombatBusy || bot.targetDigBlock || bot.currentWindow || bot.usingHeldItem) {
        return false;
    }

    const pos = bot.entity.position;
    const selfId = bot.entity.id;
    let nearest = null;
    let bestDist = Infinity;
    for (const id in bot.entities) {
        const e = bot.entities[id];
        if (!e || e.id === selfId || !e.position || e.name === 'creeper') continue;
        if (['allay', 'enderman', 'piglin', 'zombified_piglin'].includes(e.name)) continue;
        if (!isEntityAlive(bot, e) || !mc.isHostile(e)) continue;
        const d = pos.distanceTo(e.position);
        if (d <= 3.4 && d < bestDist) {
            bestDist = d;
            nearest = e;
        }
    }
    if (!nearest) return false;

    const now = Date.now();
    const leadMs = Math.max(250, getWeaponCooldownMs(bot) - 340);
    if (now - (bot._lastAttackAt || 0) < leadMs) return false;

    bot._horizonAuraBusy = true;
    try {
        await equipBestWeapon(bot);
        return await performCriticalHit(bot, nearest, setCtrl, { lastAttackAt: bot._lastAttackAt || 0 });
    } catch {
        return false;
    } finally {
        bot._horizonAuraBusy = false;
    }
}

/**
 * Реакция на получение урона хозяином:
 * - если ударил ЛЮБОЙ моб (включая волка, пчелу, голема, паука и т.д.) -> мгновенная защита хозяина;
 * - если ударил другой игрок -> счётчик ударов в окне 15 с: на 1–3 ударах НЕ убивает (предупреждает),
 *   на 4-м ударе понимает, что это намеренно, и атакует игрока-агрессора.
 */
export function handleOwnerHurtEvent(agent, ownerEntity, now = Date.now(), opts = {}) {
    const bot = agent?.bot;
    if (!bot?.entity?.position || !ownerEntity?.position) return null;
    const ownerName = ownerEntity.username || agent?._horizonOwner || null;
    if (agent?._horizonOwner && ownerName && ownerName !== agent._horizonOwner) return null;
    if (ownerEntity.id === bot.entity.id) return null;

    const ownerPos = ownerEntity.position;
    if (bot.entity.position.distanceTo(ownerPos) > 28) return null;

    // 1. Сначала проверяем, не ударил ли другой ИГРОК (с приоритетом недавно взмахнувшему рукой)
    let attackerPlayer = null;
    let attackerPlayerName = '';
    let bestPlayerScore = Infinity;
    for (const [uname, prec] of Object.entries(bot.players || {})) {
        if (!uname || uname === bot.username || uname === ownerName) continue;
        const pe = prec?.entity;
        if (!pe?.position || pe.id === ownerEntity.id || pe.id === bot.entity.id) continue;
        const pd = ownerPos.distanceTo(pe.position);
        if (pd > 5.5) continue;
        const swungRecently = (now - (bot._playerSwingAt?.get?.(pe.id) ?? -Infinity)) <= 700;
        const score = swungRecently ? pd - 4.0 : pd;
        if ((swungRecently || pd <= 4.2) && score < bestPlayerScore) {
            bestPlayerScore = score;
            attackerPlayer = pe;
            attackerPlayerName = uname;
        }
    }

    // 2. Ищем ближайшего агрессивного/нейтрального моба (исключая мирных/питомцев/жителей!)
    const PASSIVE_SKIP = new Set([
        'cow', 'pig', 'sheep', 'chicken', 'rabbit', 'horse', 'donkey', 'mule', 'cat', 'ocelot',
        'villager', 'wandering_trader', 'squid', 'glow_squid', 'bat', 'cod', 'salmon', 'tropical_fish',
        'pufferfish', 'turtle', 'fox', 'panda', 'parrot', 'axolotl', 'allay', 'sniffer', 'camel',
        'armadillo', 'frog', 'tadpole', 'strider', 'mooshroom', 'armor_stand', 'boat', 'minecart',
    ]);
    let attackerMob = null;
    let bestMobDist = Infinity;
    for (const ent of Object.values(bot.entities || {})) {
        if (!ent || ent.id === bot.entity.id || ent.id === ownerEntity.id || !ent.position) continue;
        if (ent.type === 'player' || ent.name === 'item' || ent.type === 'object' || ent.type === 'orb') continue;
        if (!isEntityAlive(bot, ent)) continue;
        if (PASSIVE_SKIP.has(ent.name) || ent.name?.endsWith('_boat')) continue;
        if (ent.name === 'wolf' && ent.metadata?.[18] != null) continue; // прирученный волк
        const md = ownerPos.distanceTo(ent.position);
        if (md <= 5.5 && md < bestMobDist) {
            bestMobDist = md;
            attackerMob = ent;
        }
    }

    // Если рядом есть и моб, и игрок — выбираем того, кто взмахнул рукой или ближе
    const playerSwung = attackerPlayer && (now - (bot._playerSwingAt?.get?.(attackerPlayer.id) ?? -Infinity)) <= 700;
    if (attackerPlayer && (!attackerMob || playerSwung || bestPlayerScore < bestMobDist)) {
        if (!bot._horizonPlayerAggroHits) bot._horizonPlayerAggroHits = new Map();
        const prev = bot._horizonPlayerAggroHits.get(attackerPlayerName);
        const count = (prev && now - prev.lastHitAt <= 15_000) ? prev.count + 1 : 1;
        bot._horizonPlayerAggroHits.set(attackerPlayerName, { count, lastHitAt: now });

        if (count < 4) {
            if (count >= 2 && now - (bot._lastPlayerWarnAt || 0) >= 2500) {
                bot._lastPlayerWarnAt = now;
                agent?.openChat?.(`Эй, ${attackerPlayerName}, осторожнее — не бей хозяина (${count}/4)!`);
            }
            return { kind: 'player_warn', attackerName: attackerPlayerName, hits: count, attacked: false };
        }

        // 4+ ударов -> намеренное нападение, атакуем игрока-агрессора!
        bot._horizonPlayerAggroHits.delete(attackerPlayerName);
        bot._horizonOwnerAttacker = { entity: attackerPlayer, mobName: attackerPlayerName, at: now, isPlayer: true };
        agent?.openChat?.(`${attackerPlayerName} ударил хозяина ${count} раза — это не случайно, защищаю!`);
        if (!opts.dryRun && !bot._horizonCombatBusy && !bot._horizonInSosBunker) {
            Promise.resolve(fightMobSmart(bot, attackerPlayerName, 1, 20, { targetEntity: attackerPlayer, silent: true })).catch(() => {});
        }
        return { kind: 'player_attack', attackerName: attackerPlayerName, hits: count, attacked: true };
    }

    if (attackerMob) {
        bot._horizonOwnerAttacker = { entity: attackerMob, mobName: attackerMob.name, at: now, isPlayer: false };
        if (now - (bot._lastOwnerDefendSayAt || 0) >= 4000) {
            bot._lastOwnerDefendSayAt = now;
            agent?.openChat?.(`Вижу, тебя бьёт ${ruLabel(attackerMob.name)} — защищаю!`);
        }
        if (!opts.dryRun && !bot._horizonCombatBusy && !bot._horizonInSosBunker) {
            Promise.resolve(fightMobSmart(bot, attackerMob.name, 1, 18, { targetEntity: attackerMob, silent: true })).catch(() => {});
        }
        return { kind: 'mob_defend', mobName: attackerMob.name, attacked: true };
    }

    return null;
}

/**
 * Самозащита бота от другого игрока (не хозяина) после 4+ ударов:
 * - хозяина никогда не атакует (только живая реплика);
 * - другого игрока на 1–3 ударах предупреждает, на 4+ ударах в окне 15 с атакует в полную силу!
 */
export function handleBotHurtByPlayerEvent(agent, attackerEntity, attackerName, now = Date.now(), opts = {}) {
    const bot = agent?.bot;
    if (!bot || !attackerEntity || !attackerName) return null;
    const ownerName = agent?._horizonOwner || null;
    if (ownerName && attackerName === ownerName) {
        reactToPlayerHit(agent, attackerEntity, attackerName, now);
        return { kind: 'owner_hit', attackerName, attacked: false };
    }
    if (!bot._horizonSelfPlayerAggro) bot._horizonSelfPlayerAggro = new Map();
    const prev = bot._horizonSelfPlayerAggro.get(attackerName);
    const count = (prev && now - prev.lastHitAt <= 15_000) ? prev.count + 1 : 1;
    bot._horizonSelfPlayerAggro.set(attackerName, { count, lastHitAt: now });

    if (count < 4) {
        reactToPlayerHit(agent, attackerEntity, attackerName, now);
        return { kind: 'player_warn', attackerName, hits: count, attacked: false };
    }

    bot._horizonSelfPlayerAggro.delete(attackerName);
    agent?.openChat?.(`${attackerName}, это уже ${count}-й удар — включаю боевую защиту!`);
    if (!opts.dryRun && !bot._horizonCombatBusy && !bot._horizonInSosBunker) {
        Promise.resolve(fightMobSmart(bot, attackerName, 1, 20, { targetEntity: attackerEntity, silent: true })).catch(() => {});
    }
    return { kind: 'player_counterattack', attackerName, hits: count, attacked: true };
}

/**
 * Мгновенный блок щитом на 500 мс по перехвату взмаха руки атакующего (entitySwingArm).
 */
export function tryInstantShieldParry(bot, attackerEntity, now = Date.now()) {
    if (!bot?.entity?.position || !attackerEntity?.position) return false;
    if (attackerEntity.id === bot.entity.id) return false;
    if (!canRaiseShield(bot, now)) return false;
    if (bot.currentWindow || bot.targetDigBlock || bot._horizonMendingActive || bot.usingHeldItem || bot._horizonAutoEating) return false;

    const dist = bot.entity.position.distanceTo(attackerEntity.position);
    if (dist > 4.6) return false;

    if (typeof attackerEntity.yaw === 'number') {
        const fx = -Math.sin(attackerEntity.yaw);
        const fz = -Math.cos(attackerEntity.yaw);
        const tx = bot.entity.position.x - attackerEntity.position.x;
        const tz = bot.entity.position.z - attackerEntity.position.z;
        const len = Math.hypot(tx, tz) || 1;
        const dot = (fx * tx + fz * tz) / len;
        if (dot < 0.55) return false;
    }

    if (now - (bot._lastInstantParryAt || 0) < 550) return false;
    bot._lastInstantParryAt = now;

    try {
        bot.lookAt?.(attackerEntity.position.offset(0, 1.3, 0), true)?.catch?.(() => {});
        bot.activateItem?.(true);
        if (bot._instantParryTimer) clearTimeout(bot._instantParryTimer);
        bot._instantParryTimer = setTimeout(() => {
            bot._instantParryTimer = null;
            try { bot.deactivateItem?.(); } catch { /* ignore */ }
        }, 500);
        bot._instantParryTimer.unref?.();
        return true;
    } catch {
        return false;
    }
}

/**
 * Умное чередование щита и тотема бессмертия + OP-спасение при 0 тотемов / лаве / бездне.
 * - >= 2 тотемов -> авто-тотем всегда в off-hand;
 * - 1 тотем + щит -> в бою щит, а тотем берётся в критической ситуации (<= 6 ХП без еды, <= 2.5 ХП, лава, шипящий крипер);
 * - 0 тотемов при <= 6 ХП -> OP /effect instant_health + /give totem_of_undying;
 * - безвыходная лава/бездна -> /tp к хозяину + fire_resistance, а при отсутствии OP и <= 3 ХП -> экстренный выход.
 */
export async function manageSmartOffhandAndEmergency(agent, now = Date.now(), opts = {}) {
    const bot = agent?.bot;
    if (!bot?.entity?.position || bot._horizonMendingActive || bot.currentWindow) {
        return { action: 'skip' };
    }

    const inLava = Boolean(opts.inLava ?? bot.entity.isInLava);
    const drowning = Boolean(opts.drowning);
    const dimName = getDimensionName(bot);
    const inVoid = dimName.includes('end') ? bot.entity.position.y < -5 : bot.entity.position.y < -60;
    const isUrgentHazard = inLava || drowning || inVoid;
    if (bot.targetDigBlock) {
        if (!isUrgentHazard) return { action: 'skip' };
        try { bot.stopDigging?.(); } catch { /* ignore */ }
    }

    const hp = Number(bot.health ?? 20);
    const invItems = bot.inventory?.items?.() || [];
    const curOffhand = bot.inventory?.slots?.[45] || null;
    const totemsInInv = invItems.filter(i => i.name === 'totem_of_undying');
    const totalTotems = totemsInInv.reduce((s, i) => s + (i.count || 1), 0) + (curOffhand?.name === 'totem_of_undying' ? 1 : 0);
    const shieldInInv = invItems.find(i => i.name === 'shield') || (curOffhand?.name === 'shield' ? curOffhand : null);
    const hasFood = Boolean(findBestInventoryItem(bot, 'food'));
    const creeperNear = Boolean(anyCreeperIgnitedNear(bot, 4.0));
    const isCritical = (hp <= 6 && !hasFood) || hp <= 2.5 || isUrgentHazard || creeperNear;

    // 1. Авто-выбор off-hand (тотем vs щит)
    if (totalTotems >= 2) {
        if (curOffhand?.name !== 'totem_of_undying' && totemsInInv[0]) {
            try { await bot.equip?.(totemsInInv[0], 'off-hand'); } catch { /* ignore */ }
            if (!isUrgentHazard) return { action: 'equip_totem_abundant', totalTotems };
        }
    } else if (totalTotems === 1) {
        if (isCritical || !shieldInInv) {
            if (curOffhand?.name !== 'totem_of_undying' && totemsInInv[0]) {
                try { await bot.equip?.(totemsInInv[0], 'off-hand'); } catch { /* ignore */ }
                if (!isUrgentHazard) return { action: 'equip_totem_critical', totalTotems };
            }
        } else if (curOffhand?.name !== 'shield' && shieldInInv && !isCritical) {
            try { await bot.equip?.(shieldInInv, 'off-hand'); } catch { /* ignore */ }
            return { action: 'equip_shield_normal', totalTotems };
        }
    } else if (!curOffhand && shieldInInv) {
        try { await bot.equip?.(shieldInInv, 'off-hand'); } catch { /* ignore */ }
        if (!isUrgentHazard) return { action: 'equip_shield_fallback', totalTotems: 0 };
    }

    const slashRunner = opts.runSlash || ((cmd) => runServerSlashCommand(bot, cmd, { timeoutMs: 2000 }));
    const botName = bot.username || 'HorizonBot';

    // 2. Безвыходная ситуация: упал в лаву (сначала зелье огнестойкости, если нет/мало ХП -> огнестойкость + ТП к хозяину),
    //    задыхается под водой (water_breathing + ТП) или падает в бездну (slow_falling + ТП к хозяину)
    if (inLava) {
        const hasFireResEffect = Object.values(bot.entity?.effects || {}).some(ef => Number(ef?.id) === 12);
        const potRes = !hasFireResEffect ? await useEmergencyPotion(bot, { inFire: true }).catch(() => null) : null;
        if (potRes?.ok && hp > 10) {
            return { action: 'lava_fire_res_potion' };
        }
    }
    if (inLava || drowning || inVoid) {
        if (now - (bot._lastEmergencyTpAt || 0) >= 4500) {
            bot._lastEmergencyTpAt = now;
            const owner = agent?._horizonOwner || Object.keys(bot.players || {}).find(u => u !== botName);
            if (inLava) {
                await slashRunner(`/effect give ${botName} minecraft:fire_resistance 30 0`);
            } else if (drowning) {
                await slashRunner(`/effect give ${botName} minecraft:water_breathing 30 0`);
            } else if (inVoid) {
                await slashRunner(`/effect give ${botName} minecraft:slow_falling 10 0`);
            }
            const healRes = await slashRunner(`/effect give ${botName} minecraft:instant_health 1 2`);
            let tpRes = null;
            if (owner && (inVoid || drowning || hp <= 14 || inLava)) {
                tpRes = await slashRunner(`/tp ${botName} ${owner}`);
            }
            const noOp = (healRes?.code === SKILL_CODES.NO_PERMISSION || healRes?.noPermission) ||
                (tpRes && (tpRes.code === SKILL_CODES.NO_PERMISSION || tpRes.noPermission));
            if (noOp && hp <= 3 && totalTotems === 0) {
                agent?.openChat?.('критическая ситуация, нет доступа к командам, выхожу с сервера');
                if (opts.allowQuit !== false) {
                    try { bot.quit?.('Critical emergency'); } catch { /* ignore */ }
                }
                return { action: 'emergency_quit', noOp: true };
            }
            if (!noOp) {
                agent?.openChat?.(owner
                    ? (inVoid ? `чуть в бездну не улетел, тпнулся к ${owner})` : (inLava ? `свалился в лаву, кинул огнестойкость и тпнулся к ${owner})` : `задыхался под водой, вынырнул к ${owner})`))
                    : 'экстренно подхилился и спасся)');
                return { action: 'emergency_tp_saved', owner };
            }
        }
    }

    // 3. Тотемы кончились (0) при критическом ХП (<= 6) -> мгновенный OP-хил + выдача запаса тотемов
    if (totalTotems === 0 && hp <= 6 && now - (bot._lastEmergencyTotemCmdAt || 0) >= 5000) {
        bot._lastEmergencyTotemCmdAt = now;
        const healRes = await slashRunner(`/effect give ${botName} minecraft:instant_health 1 2`);
        const giveRes = await slashRunner(`/give ${botName} minecraft:totem_of_undying 3`);
        const noOp = healRes?.code === SKILL_CODES.NO_PERMISSION || giveRes?.code === SKILL_CODES.NO_PERMISSION;
        if (!noOp) {
            const newTotem = (bot.inventory?.items?.() || []).find(i => i.name === 'totem_of_undying');
            if (newTotem) {
                try { await bot.equip?.(newTotem, 'off-hand'); } catch { /* ignore */ }
            }
            return { action: 'emergency_op_refill', noOp: false };
        }
    }

    return { action: 'ok', totalTotems };
}

export function installHorizonReflexes(agent) {
    if (!agent?.bot || (agent._horizonReflexesInstalled && agent.bot._horizonReflexesBound)) return;
    agent._horizonReflexesInstalled = true;
    agent.bot._horizonReflexesBound = true;
    agent.bot._horizonNoSneak = true;
    applyHorizonPhysics263(agent.bot);
    installNonOverworldDigGuard(agent.bot);
    if (!agent.bot._horizonSay && agent.openChat) {
        agent.bot._horizonSay = (msg) => agent.openChat(msg);
    }
    if (!agent.bot._memoryBank && agent.memory_bank) {
        agent.bot._memoryBank = agent.memory_bank;
    }

    if (!agent.bot._horizonForcedMoveBound) {
        agent.bot._horizonForcedMoveBound = true;
        agent.bot.on?.('forcedMove', () => {
            const bot = agent.bot;
            if (!bot?.entity?.position) return;
            const now = Date.now();
            const pos = bot.entity.position;
            if (!bot.entity.isInWater) {
                setCtrl(bot, 'forward', false);
                setCtrl(bot, 'sprint', false);
                setCtrl(bot, 'jump', false);
            }
            const logger = getDecisionLogger(agent);
            const groundBlk = bot.blockAt?.(pos.offset(0, -1, 0))?.name || 'unknown';
            logger.log(FLIGHT_EVENT_TYPES.RUBBERBAND, {
                pos: { x: pos.x, y: pos.y, z: pos.z },
                groundBlock: groundBlk,
            });
            const lastMod = bot._lastModifiedBlock;
            if (lastMod && now - lastMod.at <= 450 && lastMod.pos) {
                const dMod = Math.hypot(
                    (lastMod.pos.x + 0.5) - pos.x,
                    (lastMod.pos.y + 0.5) - pos.y,
                    (lastMod.pos.z + 0.5) - pos.z
                );
                if (dMod <= 1.8) {
                    getEdgeBlacklist(bot).recordFailure(pos, lastMod.pos, 'ghost_block', now);
                    logger.log(FLIGHT_EVENT_TYPES.GHOST_BLOCK, {
                        pos: { x: lastMod.pos.x, y: lastMod.pos.y, z: lastMod.pos.z },
                        action: lastMod.action,
                        botPos: { x: pos.x, y: pos.y, z: pos.z },
                    });
                    const gk = `${Math.floor(lastMod.pos.x)},${Math.floor(lastMod.pos.y)},${Math.floor(lastMod.pos.z)}`;
                    if (!bot._ghostRefreshMap) bot._ghostRefreshMap = new Map();
                    const prevRef = bot._ghostRefreshMap.get(gk) || 0;
                    if (now - prevRef >= 1500) {
                        bot._ghostRefreshMap.set(gk, now);
                        const blk = bot.blockAt?.(lastMod.pos);
                        if (blk && typeof bot.activateBlock === 'function' && lastMod.action === 'place') {
                            Promise.resolve(bot.activateBlock(blk)).catch(() => {});
                        }
                    }
                }
            }
        });
    }

    const scratchVec = new Vec3(0, 0, 0);
    let lastInWaterAt = 0;
    let reflexWaterJump = false;
    let reflexEdgeJump = false;
    let reflexEdgeLeft = false;
    let edgeCollideTicks = 0;
    let emergencyDigging = false;
    let autoEating = false;
    let lastAutoEatAt = 0;
    let autoPotioning = false;
    let lastAutoPotionAt = 0;
    let lastSlowCheckAt = 0;
    let lastAuraTickAt = 0;
    let lastCacheSweepAt = 0;
    if (!agent._playerLastPos) agent._playerLastPos = new Map();
    if (!agent.bot._playerHurtAt) agent.bot._playerHurtAt = new Map();
    if (!agent.bot._playerSwingAt) agent.bot._playerSwingAt = new Map();

    agent.bot.on?.('entitySwingArm', (entity) => {
        if (!entity || entity.id == null || entity.id === agent.bot?.entity?.id) return;
        const nowSwing = Date.now();
        if (entity.type === 'player') {
            if (!agent.bot._playerSwingAt) agent.bot._playerSwingAt = new Map();
            agent.bot._playerSwingAt.set(entity.id, nowSwing);
        }
        // Мгновенный перехват взмаха руки -> блок щитом на 500 мс (для враждебных игроков и мобов в упор)
        const isOwner = entity.type === 'player' && entity.username && entity.username === agent._horizonOwner;
        if (!isOwner && (entity.type === 'player' || mc.isHostile(entity))) {
            tryInstantShieldParry(agent.bot, entity, nowSwing);
        }
    });

    if (!agent.bot._horizonChestWatchBound && typeof agent.bot._client?.on === 'function') {
        agent.bot._horizonChestWatchBound = true;
        agent.bot._client.on('block_action', (pkt) => {
            const bot = agent.bot;
            if (!bot?.entity?.position || !pkt?.location) return;
            // byte1 === 1 && byte2 > 0: открытие крышки сундука/эндер-сундука/шалкера
            if (pkt.byte1 === 1 && pkt.byte2 > 0) {
                const ownerName = agent._horizonOwner || Object.keys(bot.players || {}).find(u => u !== bot.username);
                const ownerPos = ownerName ? bot.players?.[ownerName]?.entity?.position : null;
                if (ownerPos) {
                    const d = Math.hypot(ownerPos.x - pkt.location.x, ownerPos.y - pkt.location.y, ownerPos.z - pkt.location.z);
                    if (d <= 6.5) {
                        observeOwnerActivityEvent(agent, 'chest_open', { owner: ownerName, detail: 'сундук' });
                    }
                }
            }
        });
    }

    agent.bot.on?.('entityHurt', (entity, source) => {
        const bot = agent.bot;
        if (!bot?.entity || !entity) return;
        const hurtTs = Date.now();
        if (entity.type === 'player' && entity.id != null) {
            if (!bot._playerHurtAt) bot._playerHurtAt = new Map();
            bot._playerHurtAt.set(entity.id, hurtTs);
            if (entity.id !== bot.entity.id) {
                if (source?.id && source.id !== bot.entity.id && source.type !== 'player') {
                    bot._horizonOwnerAttacker = { entity: source, mobName: source.name, at: hurtTs, isPlayer: false };
                }
                handleOwnerHurtEvent(agent, entity, hurtTs);
                if (!agent._horizonOwner || entity.username === agent._horizonOwner) {
                    observeOwnerActivityEvent(agent, 'owner_hurt', { owner: entity.username || agent._horizonOwner, detail: source?.name || 'урон' }, hurtTs);
                }
            }
        } else if (entity.type !== 'player' && entity.position) {
            const ownerName = agent._horizonOwner || Object.keys(bot.players || {}).find(u => u !== bot.username);
            const ownerEnt = ownerName ? bot.players?.[ownerName]?.entity : null;
            if (ownerEnt?.position && ownerEnt.position.distanceTo(entity.position) <= 5.5) {
                observeOwnerActivityEvent(agent, 'attack_mob', { owner: ownerName, mobId: entity.id, mobName: entity.name }, hurtTs);
            }
        }
        if (entity.id !== bot.entity.id) return;
        const hurtNow = Date.now();
        const justTeleported = hurtNow - (bot._lastTeleportAt || 0) < 1300;
        let closestAttacker = null;
        let closestDist = Infinity;
        for (const id in bot.entities) {
            const e = bot.entities[id];
            if (!e || e.id === bot.entity.id || !e.position || !isEntityAlive(bot, e)) continue;
            const held = String(e.heldItem?.name || e.equipment?.[0]?.name || '');
            // Нейтральных мобов (enderman/piglin/zombified_piglin) НЕ записываем в атакующие, если они не заагрены!
            if (e.name === 'enderman') {
                const aggroEm = e.metadata?.[17] === true || e.metadata?.[18] === true;
                if (!aggroEm) continue;
            } else if (e.name === 'piglin' || e.name === 'zombified_piglin') {
                const mobFlags = Number(e.metadata?.[15] ?? 0);
                if ((mobFlags & 4) === 0 && bot._lastAttackerId !== e.id) continue;
            } else if (!(mc.isHostile(e) || e.name === 'vindicator' || e.name === 'piglin_brute' || held.endsWith('_axe'))) {
                continue;
            }
            const d = bot.entity.position.distanceTo(e.position);
            if (d <= 6.5 && d < closestDist) {
                closestDist = d;
                closestAttacker = e;
            }
        }
        // Если только что телепортировались и рядом нет реально заагренного моба в упор — это урон от падения/ТП
        if (!justTeleported || (closestAttacker && closestDist <= 4.0)) {
            bot._lastHurtAt = hurtNow;
        }
        if (closestAttacker) {
            bot._lastAttackerId = closestAttacker.id;
            const heldName = String(closestAttacker.heldItem?.name || closestAttacker.equipment?.[0]?.name || '');
            const axeUser = closestAttacker.name === 'vindicator' || closestAttacker.name === 'piglin_brute' || heldName.endsWith('_axe');
            const hadShield = Boolean(bot.isUsingHeldItem || bot.usingHeldItem || bot.inventory?.slots?.[45]?.name === 'shield');
            if (axeUser && hadShield && closestDist <= 4.5) {
                bot._shieldDisabledUntil = hurtNow + 5000;
                try { bot.deactivateItem?.(); } catch { /* ignore */ }
            }
        }
        // Реакция на удар от игрока/хозяина: игнорируем тики иссушения/яда/огня и требуем реальный недавний взмах руки в сторону бота
        const activeEffects = bot.entity?.effects ? Object.values(bot.entity.effects) : [];
        const hasDotEffect = activeEffects.some(ef => {
            const eid = Number(ef?.id ?? 0);
            const ename = String(ef?.name || '').toLowerCase();
            return eid === 19 || eid === 20 || ename.includes('wither') || ename.includes('poison');
        }) || Boolean(bot.entity?.onFire || bot.entity?.isInLava);
        const swingWindowMs = hasDotEffect ? 300 : 480;
        if (bot.players && (!closestAttacker || closestDist > 4.2)) {
            let bestPlayer = null;
            let bestPlayerName = '';
            let bestScore = Infinity;
            for (const uname in bot.players) {
                if (!uname || uname === bot.username) continue;
                const pe = bot.players[uname]?.entity;
                if (!pe?.position) continue;
                const pd = bot.entity.position.distanceTo(pe.position);
                if (pd > 4.8) continue;
                const swungRecently = (hurtNow - (bot._playerSwingAt?.get?.(pe.id) ?? -Infinity)) <= swingWindowMs;
                if (!swungRecently) continue;
                if (typeof pe.yaw === 'number') {
                    const fx = -Math.sin(pe.yaw);
                    const fz = -Math.cos(pe.yaw);
                    const tx = bot.entity.position.x - pe.position.x;
                    const tz = bot.entity.position.z - pe.position.z;
                    const len = Math.hypot(tx, tz) || 1;
                    const dot = (fx * tx + fz * tz) / len;
                    if (dot < (hasDotEffect ? 0.65 : 0.35)) continue;
                }
                const score = pd - 3.0;
                if (score < bestScore) {
                    bestScore = score;
                    bestPlayer = pe;
                    bestPlayerName = uname;
                }
            }
            if (bestPlayer) {
                handleBotHurtByPlayerEvent(agent, bestPlayer, bestPlayerName, hurtNow);
            }
        }
        // Мгновенный авто-тотем при получении урона (если тотем сработал или ХП стало критическим!)
        manageSmartOffhandAndEmergency(agent, hurtNow).catch(() => {});
    });

    agent.bot.on?.('entityDead', (entity) => {
        const bot = agent.bot;
        if (!bot?.entity || !entity || entity.type !== 'player') return;
        const uname = entity.username;
        if (!uname || uname === bot.username) return;
        const deathPos = entity.position?.clone?.() || agent._playerLastPos?.get?.(uname);
        if (!deathPos) return;
        const lastOfferedAt = agent._lastDeathOfferAt?.get?.(uname) ?? 0;
        const nowDead = Date.now();
        if (nowDead - lastOfferedAt < 10_000) return;
        if (!agent._lastDeathOfferAt) agent._lastDeathOfferAt = new Map();
        agent._lastDeathOfferAt.set(uname, nowDead);
        const rx = Math.round(deathPos.x);
        const ry = Math.round(deathPos.y);
        const rz = Math.round(deathPos.z);
        agent._horizonPendingDeathTp = {
            playerName: uname,
            pos: { x: rx, y: ry, z: rz },
            expiresAt: nowDead + 180_000,
        };
        agent.openChat?.(`${uname} погиб у [${rx}, ${ry}, ${rz}]! Телепортировать тебя обратно на место смерти? Напиши «да» или «нет».`);
    });

    agent.bot.on?.('soundEffectHeard', (soundName) => {
        if (String(soundName || '').includes('shield.break')) {
            agent.bot._shieldDisabledUntil = Date.now() + 5000;
        }
    });

    agent.bot.on?.('entityGone', (entity) => {
        const bot = agent.bot;
        if (!bot?.vehicle || !entity) return;
        if (entity === bot.vehicle || (entity.id != null && entity.id === bot.vehicle.id)) {
            bot.vehicle = null;
            bot._horizonExplicitBoat = false;
        }
    });

    const isVehicleStillValid = (bot, pos) => {
        const v = bot?.vehicle;
        if (!v) return false;
        const gone = v.isValid === false ||
            (v.id != null && bot.entities && !bot.entities[v.id]) ||
            (v.position && pos && pos.distanceTo(v.position) > 4.5);
        if (gone) {
            bot.vehicle = null;
            bot._horizonExplicitBoat = false;
            return false;
        }
        return true;
    };

    agent.bot.on('physicsTick', () => {
        const bot = agent.bot;
        if (!bot?.entity?.position) return;

        const now = Date.now();
        recordPlayerMotionTick(bot, now);
        const pos = bot.entity.position;
        const feetBlock = bot.blockAt(pos);
        scratchVec.x = pos.x;
        scratchVec.y = pos.y + 1.55;
        scratchVec.z = pos.z;
        const headBlock = bot.blockAt(scratchVec);

        const inWater = Boolean(bot.entity.isInWater || isWaterLike(feetBlock) || isWaterLike(headBlock));
        const inLava = Boolean(bot.entity.isInLava || feetBlock?.name === 'lava' || headBlock?.name === 'lava');

        // 0. Жёсткая защита транспорта: в лодке/вагонетке (даже на воде!) запрещены sneak и jump (кроме явного dismount)
        if (isVehicleStillValid(bot, pos)) {
            if (!bot._horizonDismounting && bot.controlState?.sneak) {
                setCtrl(bot, 'sneak', false);
            }
            if (bot.controlState?.jump) {
                setCtrl(bot, 'jump', false);
            }
            reflexWaterJump = false;
            reflexEdgeJump = false;
            edgeCollideTicks = 0;
            return;
        }

        // 1. Плавание и выход из воды на 1 блок берега
        if (inWater || inLava) {
            lastInWaterAt = now;
            reflexWaterJump = true;
            setCtrl(bot, 'jump', true);
            setCtrl(bot, 'sprint', false);
            if (reflexEdgeLeft) {
                setCtrl(bot, 'left', false);
                reflexEdgeLeft = false;
            }
            reflexEdgeJump = false;

            if (inLava) {
                if (!bot._horizonMendingActive && !bot.currentWindow && now - lastSlowCheckAt > 1200) {
                    lastSlowCheckAt = now;
                    manageSmartOffhandAndEmergency(agent, now, { inLava: true }).catch(() => {});
                }
                if (!autoPotioning && !emergencyDigging && now - lastAutoPotionAt > 3500 && !bot.currentWindow && !bot.targetDigBlock) {
                    autoPotioning = true;
                    lastAutoPotionAt = now;
                    useEmergencyPotion(bot, { inFire: true })
                        .catch(() => {})
                        .finally(() => { autoPotioning = false; });
                }
            }
            if (inLava && !emergencyDigging && countBuildingBlocks(bot) > 0 && now - (bot._lastAutoLavaSealAt || 0) >= 2500) {
                sealDangerLavaNear(bot, pos, {
                    radius: 2.5,
                    maxBlocks: 1,
                    cooldownMs: 2500,
                    restoreWeapon: false,
                }).catch(() => {});
            }

            // Анти-утопление: если голова под водой — поднимаем взгляд, всплываем;
            // при заканчивающемся воздухе сбрасываем маршрут, ломаем потолок или спасаемся через OP!
            if (isWaterLike(headBlock)) {
                setCtrl(bot, 'jump', true);
                if (!bot.targetDigBlock && !bot._horizonCombatBusy && Number(bot.entity.pitch ?? 0) < -0.25) {
                    bot.look?.(bot.entity.yaw ?? 0, 0.3, true)?.catch?.(() => {});
                }
            }
            if (isWaterLike(headBlock) && (bot.oxygenLevel ?? 20) <= 14) {
                bot.pathfinder?.setGoal?.(null);
                setCtrl(bot, 'jump', true);
                if (((bot.oxygenLevel ?? 20) <= 4 || (bot.health ?? 20) <= 8) && now - lastSlowCheckAt > 1200) {
                    lastSlowCheckAt = now;
                    manageSmartOffhandAndEmergency(agent, now, { drowning: true }).catch(() => {});
                }
                if (!emergencyDigging) {
                    scratchVec.x = pos.x;
                    scratchVec.y = pos.y + 2;
                    scratchVec.z = pos.z;
                    const ceiling = bot.blockAt(scratchVec);
                    if (ceiling && ceiling.boundingBox === 'block' && ceiling.name !== 'bedrock') {
                        emergencyDigging = true;
                        equipBestToolForBlock(bot, ceiling)
                            .then(() => bot.dig(ceiling))
                            .catch(() => {})
                            .finally(() => { emergencyDigging = false; });
                    } else if (ceiling && ceiling.name === 'bedrock') {
                        // Если над головой бедрок — плывём в ближайшую открытую сторону
                        for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
                            const side = bot.blockAt(pos.offset(dx, 1, dz));
                            if (!side || side.boundingBox !== 'block') {
                                bot.look?.(Math.atan2(-dx, -dz), 0, true)?.catch?.(() => {});
                                setCtrl(bot, 'forward', true);
                                break;
                            }
                        }
                    }
                }
            }
            return;
        }

        // Выход из воды на берег (держим прыжок ещё 500мс при упоре в край берега)
        if (now - lastInWaterAt < 550 && (bot.entity.isCollidedHorizontally || Boolean(bot.pathfinder?.goal))) {
            reflexWaterJump = true;
            setCtrl(bot, 'jump', true);
            return;
        }
        if (reflexWaterJump) {
            setCtrl(bot, 'jump', false);
            reflexWaterJump = false;
        }

        // 1.5. Если в голову осыпался гравий/песок — мгновенно откапываем без отмены текущей задачи
        if (headBlock?.name && (headBlock.name === 'gravel' || headBlock.name === 'sand' ||
            headBlock.name === 'red_sand' || headBlock.name.endsWith('_concrete_powder')) &&
            !emergencyDigging && !bot.targetDigBlock) {
            emergencyDigging = true;
            equipBestToolForBlock(bot, headBlock)
                .then(() => bot.dig?.(headBlock))
                .catch(() => {})
                .finally(() => { emergencyDigging = false; });
        }

        // 1.5. Жёсткая защита транспорта: в лодке/вагонетке запрещены sneak и jump (кроме явного dismount),
        // чтобы бот никогда не выпрыгнул посреди океана!
        if (bot.vehicle) {
            if (!bot._horizonDismounting && bot.controlState?.sneak) {
                setCtrl(bot, 'sneak', false);
            }
            if (bot.controlState?.jump) {
                setCtrl(bot, 'jump', false);
            }
            reflexEdgeJump = false;
            edgeCollideTicks = 0;
        }

        // 2. Ассист прыжка на гранях блоков ТОЛЬКО при ручном движении без pathfinder.goal,
        // чтобы не конфликтовать с маршрутом и никогда не оставлять jump/left залипшими!
        const hasPathGoal = Boolean(bot.pathfinder?.goal);
        const wantsManualMove = !hasPathGoal && Boolean(
            bot.controlState?.forward ||
            bot.controlState?.back ||
            bot.controlState?.left ||
            bot.controlState?.right
        );

        if (wantsManualMove && !bot.vehicle && !bot._horizonStealthMode && !bot._horizonIdleOrbit && !bot.targetDigBlock && bot.entity.onGround && bot.entity.isCollidedHorizontally) {
            edgeCollideTicks++;
            scratchVec.x = pos.x;
            scratchVec.y = pos.y + 2.1;
            scratchVec.z = pos.z;
            const aboveHead = bot.blockAt(scratchVec);
            const headClear = !aboveHead || aboveHead.boundingBox !== 'block';
            if (headClear && edgeCollideTicks >= 2 && edgeCollideTicks <= 6) {
                setCtrl(bot, 'sprint', false);
                setCtrl(bot, 'jump', true);
                reflexEdgeJump = true;
            } else if (reflexEdgeJump) {
                setCtrl(bot, 'jump', false);
                reflexEdgeJump = false;
            }
            // Однократный мягкий сдвиг в сторону при зацепе углом хитбокса
            if (edgeCollideTicks === 14) {
                setCtrl(bot, 'left', true);
                reflexEdgeLeft = true;
            } else if (edgeCollideTicks >= 17) {
                setCtrl(bot, 'left', false);
                reflexEdgeLeft = false;
                edgeCollideTicks = 0;
            }
        } else {
            if (reflexEdgeJump) {
                setCtrl(bot, 'jump', false);
                reflexEdgeJump = false;
            }
            if (reflexEdgeLeft) {
                setCtrl(bot, 'left', false);
                reflexEdgeLeft = false;
            }
            edgeCollideTicks = 0;
        }

        // Удержание стелс-режима и автосброс случайно залипшего Ctrl (sneak)
        if (bot._horizonStealthMode && !bot.vehicle) {
            bot._horizonAllowSneak = true;
            if (bot.controlState?.sprint) setCtrl(bot, 'sprint', false);
            if (!bot.controlState?.sneak) setCtrl(bot, 'sneak', true);
        } else if (bot.controlState?.sneak && !bot._horizonAllowSneak && !bot._horizonDismounting) {
            setCtrl(bot, 'sneak', false);
        }

        // 3. Легальная 360° PvE-аура (если включена) — не чаще 1 раза в 180 мс
        if (agent._horizonCombatAura && now - lastAuraTickAt >= 180) {
            lastAuraTickAt = now;
            tickPvECombatAura(agent).catch(() => {});
        }

        // 3.5. Поддержание живого взгляда и зеркальное повторение приседаний (Mirror Crouch Mimic)
        if (!bot._horizonCombatBusy && !bot._horizonMiningProgress && !bot.targetDigBlock && !bot.currentWindow) {
            tickMirrorCrouchMimic(agent, now).catch(() => {});
            tickIdleEyeContact(agent, now);
        }

        // 3.9. Экстренная защита от бездны в Энде в быстром цикле
        // Анти-бездна в любом измерении (в Энде ниже Y=-5, в остальных мирах ниже Y=-62): мгновенный ТП к хозяину + slow_falling
        const dimNow = getDimensionName(bot);
        const fallingInVoid = bot.entity?.position && Number(bot.entity.velocity?.y ?? 0) < -0.5 &&
            (dimNow.includes('end') ? bot.entity.position.y < -5 : bot.entity.position.y < -62);
        if (fallingInVoid) {
            manageSmartOffhandAndEmergency(agent, now, { inLava: Boolean(bot.entity.isInLava) }).catch(() => {});
        }

        // 4. Раз в 2 сек: координаты игроков, авто-тотем/щит, авто-еда и экстренные зелья
        if (now - lastSlowCheckAt > 2000) {
            lastSlowCheckAt = now;
            for (const uname in bot.players) {
                if (uname === bot.username) continue;
                const ppos = bot.players[uname]?.entity?.position;
                if (ppos) {
                    agent._playerLastPos.set(uname, {
                        x: ppos.x,
                        y: ppos.y,
                        z: ppos.z,
                        at: now,
                    });
                }
            }
            if (!bot._horizonMendingActive && !bot.currentWindow && !bot.targetDigBlock) {
                manageSmartOffhandAndEmergency(agent, now, { inLava }).catch(() => {});
            }
            const lowFood = (bot.food ?? 20) <= 14;
            const lowHealthHungry = (bot.health ?? 20) <= 12 && (bot.food ?? 20) < 20;
            const foodItem = findBestInventoryItem(bot, 'food');
            if ((lowFood || lowHealthHungry) && !autoEating && !bot._horizonCombatBusy && !bot.usingHeldItem &&
                now - lastAutoEatAt > 4000 && !bot.currentWindow && !bot.targetDigBlock && foodItem) {
                autoEating = true;
                bot._horizonAutoEating = true;
                lastAutoEatAt = now;
                eatBestFood(bot, { silent: true })
                    .catch(() => {})
                    .finally(() => { autoEating = false; bot._horizonAutoEating = false; });
            } else if (((bot.health ?? 20) <= 10 && !foodItem) || (bot.health ?? 20) <= 7 || inLava) {
                if (!autoPotioning && !emergencyDigging && now - lastAutoPotionAt > 3500 && !bot.currentWindow && !bot.targetDigBlock) {
                    autoPotioning = true;
                    lastAutoPotionAt = now;
                    useEmergencyPotion(bot, { inFire: inLava })
                        .catch(() => {})
                        .finally(() => { autoPotioning = false; });
                }
            }
            // Авто-мониторинг критической прочности инструментов и брони -> сообщение в чат + автопочинка
            if (!bot._horizonMendingActive && !bot._horizonCombatBusy && !bot.currentWindow && !bot.targetDigBlock &&
                now - (bot._horizonLastAutoRepairAt || 0) >= 60_000) {
                const slotsToCheck = [
                    ...(bot.inventory?.items?.() || []),
                    ...[5, 6, 7, 8, 45].map(s => bot.inventory?.slots?.[s]).filter(Boolean),
                ];
                let critItem = null;
                for (const it of slotsToCheck) {
                    if (!it?.name) continue;
                    const isGear = /_(sword|pickaxe|axe|shovel|hoe|helmet|chestplate|leggings|boots)$/.test(it.name) ||
                        it.name === 'shield' || it.name === 'bow' || it.name === 'crossbow' || it.name === 'trident' || it.name === 'mace';
                    if (!isGear) continue;
                    const maxD = Number(it.maxDurability || bot.registry?.itemsByName?.[it.name]?.maxDurability || 0);
                    if (maxD <= 0) continue;
                    const used = Number(it.durabilityUsed ?? 0);
                    const rem = maxD - used;
                    if (rem <= Math.max(8, Math.round(maxD * 0.05))) {
                        critItem = it;
                        break;
                    }
                }
                if (critItem) {
                    bot._horizonLastAutoRepairAt = now;
                    agent.openChat?.(`Прочность снаряжения (${ruLabel(critItem.name)}) почти на нуле — нужна починка! Чиню сам.`);
                    repairSelfGearSmart(bot, critItem.name, {
                        runSlash: typeof agent._runServerSlash === 'function' ? (cmd) => agent._runServerSlash(cmd) : null,
                    }).catch(() => {});
                }
            }
            // Раз в 5 минут выбрасываем мусор в выкопанную яму на 2 блока в стороне от игрока
            if (!bot._horizonLastPitTrashAt) bot._horizonLastPitTrashAt = now;
            if (now - bot._horizonLastPitTrashAt >= 300_000 &&
                !isBotBusyForBackgroundAction(agent) && !bot._horizonCombatBusy &&
                !bot._horizonMiningProgress && !bot.currentWindow && !bot.targetDigBlock &&
                !inLava && !inWater) {
                bot._horizonLastPitTrashAt = now;
                disposeTrashInPit(bot).catch(() => {});
            }
            // Если инвентарь полон, а рядом (<= 4.5 м) лежит важный предмет от игрока — выкинуть мусор и подобрать!
            const emptyNow = typeof bot.inventory?.emptySlotCount === 'function'
                ? bot.inventory.emptySlotCount()
                : Math.max(0, 36 - (bot.inventory?.items?.()?.length ?? 0));
            if (emptyNow <= 0 && !bot._horizonCombatBusy && !bot._horizonMiningProgress &&
                !bot.currentWindow && !bot.targetDigBlock && !inLava &&
                now - (bot._horizonLastImportantPickupAt || 0) >= 3000 &&
                typeof bot.nearestEntity === 'function') {
                const importantDrop = bot.nearestEntity(e => {
                    if (!e || e.name !== 'item' || !e.position) return false;
                    if (bot.entity.position.distanceTo(e.position) > 4.5) return false;
                    let dn = null;
                    try {
                        const st = typeof e.getDroppedItem === 'function' ? e.getDroppedItem() : (e.item || null);
                        dn = st?.name || null;
                    } catch { dn = null; }
                    if (!dn || isInsideTrashedDropZone(bot, e.position, dn)) return false;
                    return isProtectedImportantItem({ name: dn });
                });
                if (importantDrop) {
                    bot._horizonLastImportantPickupAt = now;
                    pickupItems(bot, null, 5).catch(() => {});
                }
            }
            if (!isBotBusyForBackgroundAction(agent) && agent._horizonTriggersState?.rules?.length) {
                evaluateEventTriggers(agent, agent._horizonRunCommand || null, now).catch(() => {});
            }
            if (!bot._horizonCombatBusy && !bot._horizonMiningProgress) {
                checkSculkStealthAuto(bot);
                ensureGoldArmorForPiglins(bot).catch(() => {});
                if (bot.entity?.onFire && !bot.vehicle) {
                    extinguishFireWithBucket(bot).catch(() => {});
                }
                tickSixthSenseRadar(agent, now);
                if (!isBotBusyForBackgroundAction(agent)) {
                    tickCompanionUtilityAI(agent, now).catch(() => {});
                }
                if (!isBotBusyForBackgroundAction(agent, { allowStanding: true })) {
                    tickIdlePlayerPersona(agent, now).catch(() => {});
                }
            }
            if (now - lastCacheSweepAt >= 60_000) {
                lastCacheSweepAt = now;
                if (typeof agent._horizonSweepCaches === 'function') {
                    agent._horizonSweepCaches(now);
                } else {
                    sweepHorizonRuntimeCaches(agent, now);
                }
            }
        }
    });
}
